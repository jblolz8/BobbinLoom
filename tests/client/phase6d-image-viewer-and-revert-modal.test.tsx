import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageViewer } from "../../src/client/components/common/ImageViewer/ImageViewer";
import { RevertConfirmModal } from "../../src/client/components/common/RevertConfirmModal/RevertConfirmModal";
import {
  popDialog,
  pushDialog,
  resetDialogStack,
  topDialogId,
} from "../../src/client/engine/dialogStack";
import type { RevertTarget } from "../../src/engine/chapterRevert";
import type {
  Chapter,
  ChatMessage,
  Playthrough,
  TurnSnapshot,
} from "../../src/schemas";

const BASE_TIMESTAMP = "2026-01-01T00:00:00.000Z";

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  turn: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role,
    content: `${role} content ${id}`,
    createdAt: BASE_TIMESTAMP,
    turn,
    ...extra,
  };
}

function makeChapter(
  id: string,
  name: string,
  start: number,
  end: number,
  messageIds: string[],
): Chapter {
  return {
    id,
    name,
    shortDescription: `${name} summary`,
    fullSummary: `${name} full summary`,
    turnRange: { start, end },
    messageIds,
    memoryEventIds: [],
    createdAt: BASE_TIMESTAMP,
  };
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  return {
    schemaVersion: 2,
    id: "pt-1",
    name: "Test Playthrough",
    branchId: "main",
    turn: 1,
    worldState: [],
    playerCharacter: {
      name: "Rowan",
      description: "A wandering cartographer.",
      bodyType: "Lean",
      appearance: "Weather-worn cloak",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    memoryEvents: [],
    messages: [],
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
    ...overrides,
  };
}

function makeSnapshot(
  playthrough: Playthrough,
  overrides: Partial<TurnSnapshot> = {},
): TurnSnapshot {
  return {
    turn: playthrough.turn,
    activeCharacters: playthrough.activeCharacters,
    worldState: playthrough.worldState,
    playerCharacter: playthrough.playerCharacter,
    characters: playthrough.characters,
    characterTemplates: playthrough.characterTemplates,
    inventory: playthrough.inventory,
    memoryEvents: playthrough.memoryEvents,
    lorebookIds: playthrough.lorebookIds,
    chapters: playthrough.chapters,
    storyMetaSummaries: playthrough.storyMetaSummaries,
    currentChapterStartedAtTurn: playthrough.currentChapterStartedAtTurn,
    ...overrides,
  };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  resetDialogStack();
});

afterEach(() => {
  resetDialogStack();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ImageViewer", () => {
  it("ImageViewer_DialogStackFocusFooterAndBackdropIsolation", () => {
    const onClose = vi.fn();
    const baseImage = {
      src: "/api/images/scene.png",
      alt: "Sunlit conservatory",
    };

    const { container, rerender } = render(
      <ImageViewer image={null} onClose={onClose} />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(topDialogId()).toBeNull();

    // Opening pushes to the dialog stack, focuses the close button, and omits footer when all footer props are absent
    rerender(<ImageViewer image={baseImage} onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Image viewer" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(topDialogId()).not.toBeNull();

    const closeButton = screen.getByRole("button", {
      name: "Close the image viewer",
    });
    expect(closeButton).toHaveFocus();
    expect(dialog.children).toHaveLength(1);

    // Footer toggles on individually for caption, title, indexLabel, and actions
    rerender(
      <ImageViewer
        image={{ ...baseImage, caption: "Glass dome at noon" }}
        onClose={onClose}
      />,
    );
    expect(dialog.children).toHaveLength(2);
    expect(screen.getByText("Glass dome at noon")).toBeInTheDocument();

    rerender(
      <ImageViewer
        image={{ ...baseImage, title: "Prompt: sunlit conservatory" }}
        onClose={onClose}
      />,
    );
    expect(dialog.children).toHaveLength(2);
    expect(screen.getByText("Prompt: sunlit conservatory")).toBeInTheDocument();

    rerender(
      <ImageViewer
        image={baseImage}
        indexLabel="3 / 18"
        onClose={onClose}
      />,
    );
    expect(dialog.children).toHaveLength(2);
    expect(screen.getByText("3 / 18")).toBeInTheDocument();

    rerender(
      <ImageViewer
        image={baseImage}
        actions={<button type="button">Use as cover</button>}
        onClose={onClose}
      />,
    );
    expect(dialog.children).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Use as cover" }),
    ).toBeInTheDocument();

    // Clicking or mouseDowning the <img> itself must not dismiss the viewer
    const img = screen.getByRole("img", { name: "Sunlit conservatory" });
    fireEvent.mouseDown(img);
    fireEvent.click(img);
    expect(onClose).not.toHaveBeenCalled();

    // mouseDown directly on the backdrop dismisses the viewer
    const backdrop = dialog.parentElement;
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Closing back to image={null} pops the dialog stack cleanly
    rerender(<ImageViewer image={null} onClose={onClose} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(topDialogId()).toBeNull();
  });

  it("ImageViewer_KeyboardNavigationBuriedDialogGatingAndUnmountCleanup", () => {
    const onClose = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const image = {
      src: "/api/images/gallery-2.png",
      alt: "Harbor lantern",
    };

    const { rerender, unmount } = render(
      <ImageViewer
        image={image}
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
        hasPrev={false}
        hasNext={false}
      />,
    );

    const viewerDialogId = topDialogId();
    expect(viewerDialogId).not.toBeNull();

    // Arrows are gated by hasPrev / hasNext
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onPrev).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();

    rerender(
      <ImageViewer
        image={image}
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
        hasPrev={true}
        hasNext={false}
      />,
    );
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();

    rerender(
      <ImageViewer
        image={image}
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
        hasPrev={false}
        hasNext={true}
      />,
    );
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);

    // Escape closes when on top
    rerender(
      <ImageViewer
        image={image}
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
        hasPrev={true}
        hasNext={true}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Burying ImageViewer behind another dialog blocks Escape, arrows, and backdrop mouseDown
    const dialog = screen.getByRole("dialog", { name: "Image viewer" });
    const backdrop = dialog.parentElement!;
    pushDialog("modal-on-top");
    expect(topDialogId()).toBe("modal-on-top");

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.mouseDown(backdrop);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);

    // Popping the top dialog restores ImageViewer's top-dialog handlers
    popDialog("modal-on-top");
    expect(topDialogId()).toBe(viewerDialogId);

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.mouseDown(backdrop);

    expect(onPrev).toHaveBeenCalledTimes(2);
    expect(onNext).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(3);

    // Unmounting removes the window keydown listener and pops dialogStack
    unmount();
    expect(topDialogId()).toBeNull();

    vi.clearAllMocks();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });

    expect(onClose).not.toHaveBeenCalled();
    expect(onPrev).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();
  });
});

describe("RevertConfirmModal", () => {
  it("RevertConfirmModal_ModesNullPlanSingularPluralAndTruncation", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    // 1. Singular counts (1 message / 1 turn / 1 chapter) with exact snapshot on chapter revert
    const ch1 = makeChapter("ch-1", "Arrival", 1, 1, ["m1", "m2"]);
    const baseSingular = makePlaythrough({
      turn: 2,
      chapters: [ch1],
      messages: [
        makeMessage("m1", "user", 1, { chapterId: "ch-1" }),
        makeMessage("m2", "assistant", 1, { chapterId: "ch-1" }),
        makeMessage("m3", "assistant", 2),
      ],
    });
    const singularPlaythrough: Playthrough = {
      ...baseSingular,
      snapshots: { m3: makeSnapshot(baseSingular) },
    };

    const { rerender } = render(
      <RevertConfirmModal
        playthrough={singularPlaythrough}
        target={{ kind: "chapter", id: "ch-1", label: "Arrival" }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(
      screen.getByRole("heading", { name: "Revert to “Arrival”?" }),
    ).toBeInTheDocument();
    expect(dialog.querySelector("blockquote")).toBeNull();

    const singularList = screen.getByRole("list");
    expect(
      Array.from(singularList.querySelectorAll("li")).map((li) =>
        li.textContent?.trim(),
      ),
    ).toEqual([
      "1 message deleted",
      "1 turn discarded",
      "1 chapter record discarded",
    ]);
    expect(screen.queryByText(/no restore point here/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled();

    // 2. Plural counts (4 messages / 2 turns / 2 chapters) & approximate (no snapshot) warning
    const ch2 = makeChapter("ch-2", "Crossing", 2, 2, ["m3", "m4"]);
    const pluralApproxPlaythrough = makePlaythrough({
      turn: 3,
      chapters: [ch1, ch2],
      messages: [
        makeMessage("m1", "user", 1, { chapterId: "ch-1" }),
        makeMessage("m2", "assistant", 1, { chapterId: "ch-1" }),
        makeMessage("m3", "user", 2, { chapterId: "ch-2" }),
        makeMessage("m4", "assistant", 2, { chapterId: "ch-2" }),
        makeMessage("m5", "user", 3),
        makeMessage("m6", "assistant", 3),
      ],
    });

    rerender(
      <RevertConfirmModal
        playthrough={pluralApproxPlaythrough}
        target={{ kind: "chapter", id: "ch-1", label: "Arrival" }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const pluralList = screen.getByRole("list");
    expect(
      Array.from(pluralList.querySelectorAll("li")).map((li) =>
        li.textContent?.trim(),
      ),
    ).toEqual([
      "4 messages deleted",
      "2 turns discarded",
      "2 chapter records discarded",
    ]);
    expect(
      screen.getByText(
        "This story has no restore point here, so the history and the chapters revert while the current world state, the character sheets included, stays as it is.",
      ),
    ).toBeInTheDocument();

    // 3. Message revert mode: 200-char label verbatim vs 201-char label truncated to 200+"…"
    const label200 = "a".repeat(200);
    rerender(
      <RevertConfirmModal
        playthrough={pluralApproxPlaythrough}
        target={{ kind: "message", id: "m2", label: label200 }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Revert from this response?" }),
    ).toBeInTheDocument();
    const quote200 = dialog.querySelector("blockquote");
    expect(quote200).not.toBeNull();
    expect(quote200?.textContent).toBe(label200);

    const label201 = `${"b".repeat(200)}Z`;
    rerender(
      <RevertConfirmModal
        playthrough={pluralApproxPlaythrough}
        target={{ kind: "message", id: "m2", label: label201 }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const quote201 = dialog.querySelector("blockquote");
    expect(quote201).not.toBeNull();
    expect(quote201?.textContent).toBe(`${"b".repeat(200)}…`);

    // 4. Retry mode: no chapter-records line, no blockquote, retry-specific approximate warning
    rerender(
      <RevertConfirmModal
        playthrough={pluralApproxPlaythrough}
        target={{
          kind: "message",
          id: "m6",
          label: "Unused response preview text",
        }}
        mode="retry"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Retry this response?" }),
    ).toBeInTheDocument();
    expect(dialog.querySelector("blockquote")).toBeNull();
    expect(screen.queryByText("Unused response preview text")).toBeNull();

    const retryItems = Array.from(
      screen.getByRole("list").querySelectorAll("li"),
    ).map((li) => li.textContent?.trim() ?? "");
    expect(retryItems).toEqual(["2 messages deleted", "1 turn discarded"]);
    expect(
      retryItems.every((item) => !item.includes("chapter record")),
    ).toBe(true);
    expect(
      screen.getByText(
        "This story has no restore point here, so the messages go while the world state — the character sheets among it — stays as it is: the new response is written against the story as it stands now.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Retry this response" }),
    ).toBeEnabled();

    // 5. Null plan: confirmDisabled is true and no facts list renders
    rerender(
      <RevertConfirmModal
        playthrough={pluralApproxPlaythrough}
        target={{ kind: "chapter", id: "missing-chapter", label: "Missing" }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/no restore point here/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Revert" })).toBeDisabled();

    rerender(
      <RevertConfirmModal
        playthrough={pluralApproxPlaythrough}
        target={{ kind: "message", id: "missing-message", label: "Missing" }}
        mode="retry"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.queryByRole("list")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry this response" }),
    ).toBeDisabled();
  });

  it("RevertConfirmModal_BackupAsyncStateMachineAndLoadingIsolation", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    const ch1 = makeChapter("ch-1", "Arrival", 1, 1, ["m1", "m2"]);
    const playthrough = makePlaythrough({
      id: "pt-42",
      turn: 2,
      chapters: [ch1],
      messages: [
        makeMessage("m1", "user", 1, { chapterId: "ch-1" }),
        makeMessage("m2", "assistant", 1, { chapterId: "ch-1" }),
        makeMessage("m3", "assistant", 2),
      ],
    });
    const target: RevertTarget = {
      kind: "chapter",
      id: "ch-1",
      label: "Arrival",
    };

    const firstAttempt = createDeferred<Response>();
    const secondAttempt = createDeferred<Response>();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => firstAttempt.promise)
      .mockImplementationOnce(() => secondAttempt.promise);
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <RevertConfirmModal
        playthrough={playthrough}
        target={target}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    // idle state
    const idleBackupBtn = screen.getByRole("button", {
      name: "Duplicate as backup",
    });
    expect(idleBackupBtn).toBeEnabled();
    expect(screen.queryByText(/Copy failed:/)).toBeNull();
    expect(screen.queryByText(/Saved as/)).toBeNull();

    // idle -> saving
    fireEvent.click(idleBackupBtn);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/playthroughs/pt-42/duplicate",
      expect.objectContaining({ method: "POST" }),
    );
    expect(screen.getByRole("button", { name: "Copying…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    // saving -> error
    firstAttempt.resolve(
      new Response(JSON.stringify({ error: "Disk full" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const errorNote = await screen.findByText("Copy failed: Disk full");
    expect(errorNote).toBeInTheDocument();
    expect(errorNote).toHaveClass("text-danger");
    expect(
      screen.getByRole("button", { name: "Duplicate as backup" }),
    ).toBeEnabled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    // error -> saving
    fireEvent.click(
      screen.getByRole("button", { name: "Duplicate as backup" }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Copying…" })).toBeDisabled();
    expect(screen.queryByText(/Copy failed:/)).toBeNull();

    // saving -> done
    secondAttempt.resolve(
      new Response(
        JSON.stringify({
          ...playthrough,
          id: "pt-42-backup",
          name: "Backup Copy",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const doneNote = await screen.findByText(
      "Saved as “Backup Copy” — it is on the shelf.",
    );
    expect(doneNote).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Duplicate as backup" }),
    ).toBeEnabled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    // Outer isLoading={true} disables the backup button while preserving the "done" status note
    rerender(
      <RevertConfirmModal
        playthrough={playthrough}
        target={target}
        isLoading={true}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Duplicate as backup" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reverting…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(
      screen.getByText("Saved as “Backup Copy” — it is on the shelf."),
    ).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
