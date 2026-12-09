import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../../src/engine/engine";
import { buildStoryExportFileName } from "../../src/engine/storyExport";
import type { EditPlayerPayload } from "../../src/client/api/playthroughs";
import type {
  CharacterInstance,
  CharacterTemplate,
  LorebookSummary,
  Playthrough,
  ViewPreferences,
} from "../../src/schemas";

vi.mock("../../src/client/utils/download", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/utils/download")>();
  return {
    ...actual,
    downloadBlob: vi.fn(),
  };
});

vi.mock("../../src/client/api/characters", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/characters")>();
  return {
    ...actual,
    listCharacters: vi.fn(async () => []),
  };
});

vi.mock("../../src/client/api/lorebooks", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/lorebooks")>();
  return {
    ...actual,
    listLorebooks: vi.fn(async () => []),
  };
});

vi.mock("../../src/client/api/providers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/providers")>();
  return {
    ...actual,
    listProviderConnections: vi.fn(async () => ({
      activeTextProviderId: "",
      activeImageProviderId: "",
      connections: [],
    })),
  };
});

vi.mock("../../src/client/api/settingsAdoption", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/client/api/settingsAdoption")
    >();
  return {
    ...actual,
    adoptLocalPreferences: vi.fn(async () => ({
      preferences: {},
      changed: false,
    })),
  };
});

vi.mock("../../src/client/api/settings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/settings")>();
  return {
    ...actual,
    getViewPreferences: vi.fn(async () => ({})),
    updateViewPreferences: vi.fn(async (patch: ViewPreferences) => patch),
    getTagTaxonomy: vi.fn(async () => ({
      tagTaxonomy: { customCategories: [], tagOverrides: {} },
    })),
  };
});

import { listCharacters } from "../../src/client/api/characters";
import { listLorebooks } from "../../src/client/api/lorebooks";
import { listProviderConnections } from "../../src/client/api/providers";
import { adoptLocalPreferences } from "../../src/client/api/settingsAdoption";
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import { AddFromLibraryModal } from "../../src/client/components/views/PlayView/InfoPanel/AddFromLibraryModal";
import {
  InfoPanel,
  type InfoPanelProps,
} from "../../src/client/components/views/PlayView/InfoPanel/InfoPanel";
import { PlayerProfileModal } from "../../src/client/components/views/PlayView/InfoPanel/PlayerProfileModal";
import { StorySearchBar } from "../../src/client/components/views/PlayView/StorySearchBar";
import { resetPlaythroughStore } from "../../src/client/stores/playthroughStore";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import { downloadBlob } from "../../src/client/utils/download";

let scrollIntoViewSpy: ReturnType<typeof vi.fn>;
let scrollToSpy: ReturnType<typeof vi.fn>;
let rafSpy: ReturnType<typeof vi.fn>;

const originalScrollIntoView = Element.prototype.scrollIntoView;
const originalScrollTo = Element.prototype.scrollTo;
const originalRequestAnimationFrame = window.requestAnimationFrame;

function makeChatPanelProps(
  playthrough: Playthrough,
  overrides: Partial<ChatPanelProps> = {},
): ChatPanelProps {
  return {
    playthrough,
    onSend: vi.fn(),
    loading: false,
    actionLoading: false,
    choices: [],
    choicesEnabled: true,
    showDebug: false,
    showContextUsage: false,
    canContinue: false,
    onChoiceSelect: vi.fn(),
    editingMessageId: null,
    onStartEdit: vi.fn(),
    onSaveEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onRetryRequest: vi.fn(),
    onRequestTruncate: vi.fn(),
    onRevertRequest: vi.fn(),
    lastPatchInfo: { applied: [], rejected: [], warnings: [] },
    sendingMessage: null,
    cancelledNotice: null,
    onDismissNotice: vi.fn(),
    onCancel: vi.fn(),
    tokenUsage: null,
    viewingChapterId: null,
    onSelectChapter: vi.fn(),
    onReturnToCurrentChapter: vi.fn(),
    onResummarizeChapter: vi.fn(),
    resummarizingChapterId: null,
    rawInput: null,
    rawOutput: null,
    ...overrides,
  };
}

function makeInfoPanelProps(
  playthrough: Playthrough,
  overrides: Partial<InfoPanelProps> = {},
): InfoPanelProps {
  return {
    playthrough,
    tokenUsage: null,
    onPlaythroughChange: vi.fn(),
    onViewChapter: vi.fn(),
    onCloseChapterComplete: vi.fn(),
    onRevertToChapter: vi.fn(),
    onResummarizeChapter: vi.fn(),
    resummarizingChapterId: null,
    onStartNewWithSameScenario: vi.fn(),
    actionLoading: false,
    isBusy: false,
    ...overrides,
  };
}

beforeEach(() => {
  resetPlaythroughStore();
  resetPreferencesStore();
  vi.clearAllMocks();

  scrollIntoViewSpy = vi.fn();
  scrollToSpy = vi.fn();
  rafSpy = vi.fn((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });

  Element.prototype.scrollIntoView = scrollIntoViewSpy;
  Element.prototype.scrollTo =
    scrollToSpy as unknown as typeof Element.prototype.scrollTo;
  window.requestAnimationFrame =
    rafSpy as unknown as typeof window.requestAnimationFrame;

  vi.mocked(listCharacters).mockResolvedValue([]);
  vi.mocked(listLorebooks).mockResolvedValue([]);
  vi.mocked(listProviderConnections).mockResolvedValue({
    activeTextProviderId: "",
    activeImageProviderId: "",
    connections: [],
    warnings: [],
  });
  vi.mocked(adoptLocalPreferences).mockResolvedValue({
    preferences: {},
    changed: false,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetPlaythroughStore();
  resetPreferencesStore();
  vi.clearAllMocks();

  Element.prototype.scrollIntoView = originalScrollIntoView;
  Element.prototype.scrollTo = originalScrollTo;
  window.requestAnimationFrame = originalRequestAnimationFrame;
});

describe("Phase 8b PlayView UI", () => {
  it("StorySearchBar: search filtering, wrap-around stepping, playthrough-switch reset, and story export", async () => {
    const ptA: Playthrough = {
      ...createInitialPlaythrough("Lantern Harbor Chronicle"),
      chapters: [
        {
          id: "ch_1",
          name: "Arrival at Cove",
          shortDescription: "Dockside mist and old debts.",
          fullSummary: "The crew landed under mist.",
          turnRange: { start: 1, end: 1 },
          messageIds: ["msg_c1_a1"],
          memoryEventIds: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      messages: [
        {
          id: "msg_c1_a1",
          role: "assistant",
          content: "A brass lantern swings above the pier.",
          createdAt: "2026-01-01T00:01:00.000Z",
          hidden: true,
          chapterId: "ch_1",
          turn: 1,
        },
        {
          id: "msg_live_u1",
          role: "user",
          content: "I raise my lantern toward the archway.",
          createdAt: "2026-01-01T00:02:00.000Z",
          turn: 2,
        },
        {
          id: "msg_live_a1",
          role: "assistant",
          content: "Blue flame answers inside the lantern glass.",
          createdAt: "2026-01-01T00:03:00.000Z",
          turn: 2,
        },
        {
          id: "msg_live_sys1",
          role: "system",
          content: "The harbor lantern curfew begins at dusk.",
          createdAt: "2026-01-01T00:04:00.000Z",
          turn: 2,
        },
        {
          id: "msg_hidden_synth",
          role: "user",
          content: "Synthetic hidden lantern continuation prompt.",
          createdAt: "2026-01-01T00:05:00.000Z",
          hidden: true,
          turn: 2,
        },
      ],
    };

    const ptB = createInitialPlaythrough("Other Voyage");
    const onJumpToMessage = vi.fn();

    const { rerender } = render(
      <StorySearchBar playthrough={ptA} onJumpToMessage={onJumpToMessage} />,
    );

    // Open search bar and test min-query hint.
    fireEvent.click(screen.getByRole("button", { name: "Search Story" }));
    const searchInput = screen.getByPlaceholderText(
      "Search story transcript across all chapters…",
    );
    fireEvent.change(searchInput, { target: { value: "a" } });
    expect(
      screen.getByText("Type at least 2 characters to search."),
    ).toBeInTheDocument();

    // Query matching 4 visible messages across archived + live, excluding synthetic hidden prompt.
    fireEvent.change(searchInput, { target: { value: "lantern" } });
    expect(screen.getByText("1/4 (4 hits)")).toBeInTheDocument();
    expect(
      screen.queryByText(/Synthetic hidden lantern continuation prompt/),
    ).toBeNull();

    // Step forward through all 4 hits and wrap around back to index 0.
    const nextBtn = screen.getByRole("button", { name: "Next search hit" });
    const prevBtn = screen.getByRole("button", { name: "Previous search hit" });

    fireEvent.click(nextBtn);
    expect(onJumpToMessage).toHaveBeenLastCalledWith("msg_live_u1", null);
    expect(screen.getByText("2/4 (4 hits)")).toBeInTheDocument();

    fireEvent.click(nextBtn);
    expect(onJumpToMessage).toHaveBeenLastCalledWith("msg_live_a1", null);
    expect(screen.getByText("3/4 (4 hits)")).toBeInTheDocument();

    fireEvent.click(nextBtn);
    expect(onJumpToMessage).toHaveBeenLastCalledWith("msg_live_sys1", null);
    expect(screen.getByText("4/4 (4 hits)")).toBeInTheDocument();

    fireEvent.click(nextBtn);
    expect(onJumpToMessage).toHaveBeenLastCalledWith("msg_c1_a1", "ch_1");
    expect(screen.getByText("1/4 (4 hits)")).toBeInTheDocument();

    // Wrap backward from index 0 to index 3.
    fireEvent.click(prevBtn);
    expect(onJumpToMessage).toHaveBeenLastCalledWith("msg_live_sys1", null);
    expect(screen.getByText("4/4 (4 hits)")).toBeInTheDocument();

    // Export Story (.md) via dropdown menu.
    const exportBtn = screen.getByRole("button", { name: "Export Story" });
    fireEvent.pointerDown(exportBtn, { button: 0, ctrlKey: false });
    const mdItem = await screen.findByRole("menuitem", {
      name: "Export Story (.md)",
    });
    fireEvent.click(mdItem);

    expect(downloadBlob).toHaveBeenCalledTimes(1);
    const [mdBlob, mdFileName] = vi.mocked(downloadBlob).mock.calls[0];
    expect(mdFileName).toBe(buildStoryExportFileName(ptA.name, "md"));
    const mdText = await mdBlob.text();
    expect(mdText).toContain("A brass lantern swings above the pier.");
    expect(mdText).toContain("I raise my lantern toward the archway.");
    expect(mdText).toContain("Blue flame answers inside the lantern glass.");
    expect(mdText).toContain("The harbor lantern curfew begins at dusk.");
    expect(mdText).not.toContain(
      "Synthetic hidden lantern continuation prompt.",
    );

    // Export Story (.txt) via dropdown menu.
    fireEvent.pointerDown(exportBtn, { button: 0, ctrlKey: false });
    const txtItem = await screen.findByRole("menuitem", {
      name: "Export Story (.txt)",
    });
    fireEvent.click(txtItem);

    expect(downloadBlob).toHaveBeenCalledTimes(2);
    const [txtBlob, txtFileName] = vi.mocked(downloadBlob).mock.calls[1];
    expect(txtFileName).toBe(buildStoryExportFileName(ptA.name, "txt"));
    const txtText = await txtBlob.text();
    expect(txtText).toContain("A brass lantern swings above the pier.");
    expect(txtText).toContain("I raise my lantern toward the archway.");
    expect(txtText).toContain("Blue flame answers inside the lantern glass.");
    expect(txtText).toContain("The harbor lantern curfew begins at dusk.");
    expect(txtText).not.toContain(
      "Synthetic hidden lantern continuation prompt.",
    );

    // Switching playthroughs collapses search bar and clears query.
    rerender(
      <StorySearchBar playthrough={ptB} onJumpToMessage={onJumpToMessage} />,
    );
    expect(
      screen.queryByPlaceholderText(
        "Search story transcript across all chapters…",
      ),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Search Story" }));
    expect(
      screen.getByPlaceholderText(
        "Search story transcript across all chapters…",
      ),
    ).toHaveValue("");
  });

  it('BUG-104: StorySearchBar labels visible role="system" search hits as "System"', () => {
    const pt: Playthrough = {
      ...createInitialPlaythrough("System Badge Story"),
      messages: [
        {
          id: "msg_sys_beacon",
          role: "system",
          content: "The coastal beacon flares amber across the bay.",
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: 1,
        },
      ],
    };

    render(<StorySearchBar playthrough={pt} onJumpToMessage={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Search Story" }));
    fireEvent.change(
      screen.getByPlaceholderText(
        "Search story transcript across all chapters…",
      ),
      { target: { value: "beacon" } },
    );

    expect(screen.getByText("1/1 (1 hit)")).toBeInTheDocument();
    expect(screen.getByText("System")).toBeInTheDocument();
    expect(screen.queryByText("Narrator")).toBeNull();
  });

  it("ChatPanel + StorySearchBar: cross-chapter search jump ordering (pendingJumpMsgIdRef) and manual chapter scroll", () => {
    const ptA: Playthrough = {
      ...createInitialPlaythrough("Cross Chapter Jump Story"),
      chapters: [
        {
          id: "ch_1",
          name: "Chapter One",
          shortDescription: "First stop",
          fullSummary: "Summary one",
          turnRange: { start: 1, end: 1 },
          messageIds: ["msg_c1_a1"],
          memoryEventIds: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "ch_2",
          name: "Chapter Two",
          shortDescription: "Second stop",
          fullSummary: "Summary two",
          turnRange: { start: 2, end: 2 },
          messageIds: ["msg_c2_a1"],
          memoryEventIds: [],
          createdAt: "2026-01-01T00:05:00.000Z",
        },
      ],
      messages: [
        {
          id: "msg_c1_a1",
          role: "assistant",
          content: "Chapter one holds a silver lantern.",
          createdAt: "2026-01-01T00:01:00.000Z",
          hidden: true,
          chapterId: "ch_1",
          turn: 1,
        },
        {
          id: "msg_c2_a1",
          role: "assistant",
          content: "Chapter two holds a copper lantern.",
          createdAt: "2026-01-01T00:06:00.000Z",
          hidden: true,
          chapterId: "ch_2",
          turn: 2,
        },
        {
          id: "msg_live_a1",
          role: "assistant",
          content: "Live chapter holds an iron lantern.",
          createdAt: "2026-01-01T00:10:00.000Z",
          turn: 3,
        },
        {
          id: "msg_hidden_synth",
          role: "user",
          content: "Synthetic hidden lantern continuation instruction.",
          createdAt: "2026-01-01T00:11:00.000Z",
          hidden: true,
          turn: 3,
        },
      ],
    };

    const ptB = createInitialPlaythrough("Second Chronicle");

    function ChatPanelHarness({ playthrough }: { playthrough: Playthrough }) {
      const [viewingChapterId, setViewingChapterId] = useState<string | null>(
        null,
      );
      return (
        <>
          <button
            type="button"
            data-testid="manual-jump-ch1"
            onClick={() => setViewingChapterId("ch_1")}
          >
            Manual Ch1
          </button>
          <span data-testid="viewing-chapter">
            {viewingChapterId ?? "current"}
          </span>
          <ChatPanel
            {...makeChatPanelProps(playthrough, {
              viewingChapterId,
              onSelectChapter: setViewingChapterId,
              onReturnToCurrentChapter: () => setViewingChapterId(null),
            })}
          />
        </>
      );
    }

    const { container, rerender } = render(
      <ChatPanelHarness playthrough={ptA} />,
    );

    const messagesContainer =
      container.querySelector<HTMLDivElement>(".messages");
    expect(messagesContainer).not.toBeNull();

    // Clear initial mount scrollIntoView call before testing jumps.
    scrollIntoViewSpy.mockClear();
    scrollToSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Search Story" }));
    fireEvent.change(
      screen.getByPlaceholderText(
        "Search story transcript across all chapters…",
      ),
      { target: { value: "lantern" } },
    );

    expect(screen.getByText("1/3 (3 hits)")).toBeInTheDocument();

    // Click the ch_1 search hit card -> switches to ch_1, scrolls to message via scrollTo, suppresses top-of-chapter scrollIntoView.
    const ch1HitCard = screen
      .getByText(/Chapter one holds a silver lantern/)
      .closest("button");
    expect(ch1HitCard).not.toBeNull();
    fireEvent.click(ch1HitCard!);

    expect(screen.getByTestId("viewing-chapter")).toHaveTextContent("ch_1");
    expect(document.getElementById("message-msg_c1_a1")).not.toBeNull();
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({
      top: expect.any(Number),
      behavior: "smooth",
    });
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Step to ch_2 via Next hit.
    scrollIntoViewSpy.mockClear();
    scrollToSpy.mockClear();
    const nextBtn = screen.getByRole("button", { name: "Next search hit" });
    fireEvent.click(nextBtn);

    expect(screen.getByTestId("viewing-chapter")).toHaveTextContent("ch_2");
    expect(document.getElementById("message-msg_c2_a1")).not.toBeNull();
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Step back to current chapter (viewingChapterId === null).
    scrollIntoViewSpy.mockClear();
    scrollToSpy.mockClear();
    fireEvent.click(nextBtn);

    expect(screen.getByTestId("viewing-chapter")).toHaveTextContent("current");
    expect(document.getElementById("message-msg_live_a1")).not.toBeNull();
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Clear scrollIntoView calls and trigger a manual chapter switch outside search.
    // Because pendingJumpMsgIdRef cleared on jump arrival, top-of-chapter scrollIntoView IS called.
    scrollIntoViewSpy.mockClear();
    fireEvent.click(screen.getByTestId("manual-jump-ch1"));

    expect(screen.getByTestId("viewing-chapter")).toHaveTextContent("ch_1");
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "start" });

    // Switching playthrough collapses and resets Search Story state.
    rerender(<ChatPanelHarness playthrough={ptB} />);
    expect(
      screen.queryByPlaceholderText(
        "Search story transcript across all chapters…",
      ),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Search Story" }));
    expect(
      screen.getByPlaceholderText(
        "Search story transcript across all chapters…",
      ),
    ).toHaveValue("");
  });

  it("InfoPanel key={playthrough.id} isolation + JournalStoryContextCard empty-state Manage & lorebooksRevision sync", async () => {
    const initialLorebooks: LorebookSummary[] = [
      { id: "lb_1", name: "Realm Atlas", entryCount: 3, scanDepth: 2 },
    ];
    const updatedLorebooks: LorebookSummary[] = [
      { id: "lb_1", name: "Realm Atlas", entryCount: 3, scanDepth: 2 },
      { id: "lb_2", name: "Guild Codex", entryCount: 5, scanDepth: 4 },
    ];

    vi.mocked(listLorebooks).mockResolvedValue(initialLorebooks);

    const ptA: Playthrough = {
      ...createInitialPlaythrough("Journal Context A"),
      lorebookIds: [],
    };
    const ptB: Playthrough = {
      ...createInitialPlaythrough("Journal Context B"),
      lorebookIds: [],
    };

    const { rerender } = render(<InfoPanel {...makeInfoPanelProps(ptA)} />);

    // Switch to Journal tab and confirm Manage is visible even with 0 attached lorebooks.
    fireEvent.click(screen.getByRole("tab", { name: /Journal/i }));

    await waitFor(() => {
      expect(listLorebooks).toHaveBeenCalledTimes(1);
    });

    const manageBtn = screen.getByRole("button", { name: "Manage" });
    expect(manageBtn).toBeVisible();
    expect(
      screen.getByText("No lorebooks attached to this playthrough"),
    ).toBeInTheDocument();

    // Enter lorebooks edit mode.
    fireEvent.click(manageBtn);
    expect(screen.getByText("Realm Atlas")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save Lorebooks" }),
    ).toBeVisible();

    // Update mock & bump lorebooksRevision without remounting.
    vi.mocked(listLorebooks).mockResolvedValue(updatedLorebooks);
    act(() => {
      preferencesStore.getState().bumpLorebooksRevision();
    });

    await waitFor(() => {
      expect(listLorebooks).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Guild Codex")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "Save Lorebooks" }),
    ).toBeVisible();

    // Rerendering with ptB remounts JournalTab cleanly via key={playthrough.id}.
    rerender(<InfoPanel {...makeInfoPanelProps(ptB)} />);

    await waitFor(() => {
      expect(listLorebooks).toHaveBeenCalledTimes(3);
    });
    expect(
      screen.queryByRole("button", { name: "Save Lorebooks" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Manage" })).toBeVisible();
  });

  it("InfoPanel Chars tab: charactersRevision re-fetch synchronization without remounting", async () => {
    vi.mocked(listCharacters).mockResolvedValue([]);

    const ptA = createInitialPlaythrough("Chars Revision Story");
    render(<InfoPanel {...makeInfoPanelProps(ptA)} />);

    fireEvent.click(screen.getByRole("tab", { name: /Chars/i }));

    await waitFor(() => {
      expect(listCharacters).toHaveBeenCalledTimes(1);
      expect(listProviderConnections).toHaveBeenCalledTimes(2);
    });

    const syncedTemplate: CharacterTemplate = {
      id: "tpl_sable",
      name: "Sable",
      version: 1,
      content: "[Identity]\nSable",
      summary: "Library scout",
      startingClothing: [],
    };
    vi.mocked(listCharacters).mockResolvedValue([syncedTemplate]);

    act(() => {
      preferencesStore.getState().bumpCharactersRevision();
    });

    await waitFor(() => {
      expect(listCharacters).toHaveBeenCalledTimes(2);
    });
    // Provider connections effect runs once on mount ([]), proving CharsTab did not remount.
    expect(listProviderConnections).toHaveBeenCalledTimes(2);

    // Opening Add from Library shows the refreshed template list.
    fireEvent.click(screen.getByRole("button", { name: "Add from Library" }));
    expect(screen.getByText("Sable")).toBeInTheDocument();
  });

  it("PlayerProfileModal: blank-name disabled guard, trimmed submission & clothing parsing", async () => {
    const onSave = vi.fn<(payload: EditPlayerPayload) => Promise<void>>(
      async () => {},
    );
    const onCancel = vi.fn();

    render(
      <PlayerProfileModal
        player={{
          name: "Lyra",
          description: "Traveller",
          bodyType: "- Height: 5'6\"",
          appearance: "- Hair: Auburn",
          clothing: [],
          conditions: [],
          flags: [],
        }}
        saving={false}
        error={null}
        onSave={onSave}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("Edit Player Profile")).toBeInTheDocument();

    const nameInput = screen.getByLabelText("Name");
    const saveBtn = screen.getByRole("button", { name: "Save Profile" });

    // Whitespace-only name disables Save Profile.
    fireEvent.change(nameInput, { target: { value: "   " } });
    expect(saveBtn).toBeDisabled();

    // Valid trimmed fields + parsed clothing re-enable Save Profile and submit normalized payload.
    fireEvent.change(nameInput, { target: { value: "  Captain Lyra  " } });
    expect(saveBtn).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "  Scout  " },
    });
    fireEvent.change(screen.getByLabelText(/^Clothing/i), {
      target: { value: "- Top: Tunic" },
    });

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith({
      name: "Captain Lyra",
      description: "Scout",
      bodyType: "- Height: 5'6\"",
      appearance: "- Hair: Auburn",
      clothing: [{ slot: "Top", name: "Tunic" }],
    });
  });

  it("AddFromLibraryModal: CCv2 & existing-cast exclusion, search filtering & inScene submission", async () => {
    const onAdd = vi.fn<(templateId: string, inScene: boolean) => Promise<void>>(
      async () => {},
    );
    const onCancel = vi.fn();

    const ccv2Card: CharacterTemplate = {
      id: "tpl_ccv2",
      name: "Unconverted CCv2 Hero",
      version: 1,
      content: "Raw CCv2 card",
      summary: "Needs conversion",
      startingClothing: [],
      format: "ccv2",
    };
    const existingCard: CharacterTemplate = {
      id: "tpl_existing",
      name: "Existing Companion",
      version: 1,
      content: "Already in cast",
      summary: "Already in story",
      startingClothing: [],
    };
    const kaelCard: CharacterTemplate = {
      id: "tpl_kael",
      name: "Kael",
      version: 1,
      content: "[Identity]\nKael",
      summary: "Northern tracker",
      startingClothing: [],
      creator: "Atelier",
      tags: ["ranger"],
    };
    const miraCard: CharacterTemplate = {
      id: "tpl_mira",
      name: "Mira",
      version: 1,
      content: "[Identity]\nMira",
      summary: "District apothecary",
      startingClothing: [],
      creator: "Atelier",
      tags: ["alchemist"],
    };

    const existingInstance: CharacterInstance = {
      id: "inst_existing",
      templateId: existingCard.id,
      playthroughId: "pt_test",
      branchId: "br_test",
      name: existingCard.name,
      storyRole: "Ally",
      mood: "calm",
      towardPlayer: "friendly",
      memorySummary: "Longtime friend",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    render(
      <AddFromLibraryModal
        libraryTemplates={[ccv2Card, existingCard, kaelCard, miraCard]}
        playthroughCharacters={[existingInstance]}
        saving={false}
        error={null}
        onAdd={onAdd}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("Add Character from Library")).toBeInTheDocument();
    expect(screen.queryByText("Unconverted CCv2 Hero")).toBeNull();
    expect(screen.queryByText("Existing Companion")).toBeNull();
    expect(screen.getByText("Kael")).toBeInTheDocument();
    expect(screen.getByText("Mira")).toBeInTheDocument();

    const addBtn = screen.getByRole("button", { name: "Add to Story" });
    expect(addBtn).toBeDisabled();

    // Filter down to Kael.
    fireEvent.change(
      screen.getByPlaceholderText(
        "Search library characters by name, tag, or creator…",
      ),
      { target: { value: "kael" } },
    );
    expect(screen.getByText("Kael")).toBeInTheDocument();
    expect(screen.queryByText("Mira")).toBeNull();

    // Select Kael -> enables Add to Story.
    fireEvent.click(screen.getByRole("button", { name: /Kael/i }));
    expect(addBtn).toBeEnabled();

    // Uncheck Place Active (In Scene) and submit.
    const inSceneCheckbox = screen.getByRole("checkbox", {
      name: /Place Active \(In Scene\)/i,
    });
    expect(inSceneCheckbox).toBeChecked();
    fireEvent.click(inSceneCheckbox);
    expect(inSceneCheckbox).not.toBeChecked();

    fireEvent.click(addBtn);

    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
    });
    expect(onAdd).toHaveBeenCalledWith("tpl_kael", false);
  });
});
