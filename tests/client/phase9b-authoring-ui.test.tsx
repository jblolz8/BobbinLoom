import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type { ChatMessage, Playthrough } from "../../src/schemas";

vi.mock("../../src/client/engine/displayFormat", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/client/engine/displayFormat")
    >();
  return {
    ...actual,
    formatDuration: vi.fn(actual.formatDuration),
  };
});

import type { TokenUsage, TurnResponse } from "../../src/client/api";
import { PromptComposer } from "../../src/client/components/common/PromptComposer/PromptComposer";
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import { formatDuration } from "../../src/client/engine/displayFormat";
import {
  createPlaythroughStore,
  resetPlaythroughStore,
  type PlaythroughStoreDeps,
} from "../../src/client/stores/playthroughStore";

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

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTokenUsage(estimated: number): TokenUsage {
  return {
    estimated,
    contextWindow: 32000,
    breakdown: {
      modules: 100,
      outputFormat: 50,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 50,
      chatHistory: Math.max(0, estimated - 200),
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 0,
    },
  };
}

function makePlaythrough(id = "play_9b_ui"): Playthrough {
  const base = createInitialPlaythrough("Authoring UI Story");
  return {
    ...base,
    id,
    turn: 1,
    messages: [
      makeMessage("msg_u1", "user", "Hello there.", { turn: 1 }),
      makeMessage("msg_a1", "assistant", "Mira greets you warmly.", {
        turn: 1,
        durationMs: 1150,
      }),
    ],
  };
}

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
    onReturnToCurrentChapter: vi.fn(),
    onResummarizeChapter: vi.fn(),
    resummarizingChapterId: null,
    rawInput: null,
    rawOutput: null,
    ...overrides,
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  resetPlaythroughStore();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  resetPlaythroughStore();
});

describe("Phase 9B: Store — Impersonate, Manual Insert & One-Shot OOC", () => {
  it("handleImpersonate passes current input as guidance, writes draft without auto-sending, syncs draft, and fences playthrough switches", async () => {
    const pt1 = makePlaythrough("play_imp_1");
    const pt2 = makePlaythrough("play_imp_2");
    const saveDraft = vi.fn(async () => ({
      ok: true,
      draftUpdatedAt: "2026-01-01T00:00:10.000Z",
    }));
    const sendTurn = vi.fn();
    const firstImp = createDeferred<{ draft: string; model?: string }>();
    const secondImp = createDeferred<{ draft: string; model?: string }>();
    let callCount = 0;
    const impersonateTurn = vi.fn(
      (_id: string, _guidance?: string, _signal?: AbortSignal) => {
        callCount += 1;
        return callCount === 1 ? firstImp.promise : secondImp.promise;
      },
    );

    const store = createPlaythroughStore({
      impersonateTurn,
      saveDraft,
      sendTurn: sendTurn as unknown as PlaythroughStoreDeps["sendTurn"],
      getContextUsage: vi.fn(async () => makeTokenUsage(400)),
      draftDebounceMs: 0,
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt1);
    store.getState().setInput("ask about the map");

    const pending = store.getState().handleImpersonate();
    expect(store.getState().impersonating).toBe(true);
    expect(impersonateTurn).toHaveBeenCalledWith(
      "play_imp_1",
      "ask about the map",
      expect.any(AbortSignal),
    );

    firstImp.resolve({
      draft: 'I tap the rolled parchment. "Where did this map come from?"',
      model: "mock",
    });
    await pending;

    expect(store.getState().impersonating).toBe(false);
    expect(store.getState().input).toBe(
      'I tap the rolled parchment. "Where did this map come from?"',
    );
    expect(sendTurn).not.toHaveBeenCalled();
    expect(saveDraft).toHaveBeenCalledWith(
      "play_imp_1",
      'I tap the rolled parchment. "Where did this map come from?"',
    );

    // Session epoch fence: switching playthroughs while impersonating discards stale draft
    const staleRun = store.getState().handleImpersonate();
    expect(store.getState().impersonating).toBe(true);
    store.getState().resetTurnState(pt2);
    expect(store.getState().impersonating).toBe(false);

    secondImp.resolve({ draft: "STALE_DRAFT_FROM_PT1" });
    await staleRun;
    expect(store.getState().playthrough?.id).toBe("play_imp_2");
    expect(store.getState().input).toBe("");
  });

  it("handleCancelImpersonate aborts in-flight impersonate without clobbering input or setting failedNotice", async () => {
    const pt = makePlaythrough("play_imp_cancel");
    let capturedSignal: AbortSignal | undefined;
    const impersonateTurn = vi.fn(
      (_id: string, _guidance?: string, signal?: AbortSignal) => {
        capturedSignal = signal;
        return new Promise<{ draft: string }>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      },
    );

    const store = createPlaythroughStore({
      impersonateTurn,
      saveDraft: vi.fn(async () => ({
        ok: true,
        draftUpdatedAt: "2026-01-01T00:00:10.000Z",
      })),
      getContextUsage: vi.fn(async () => makeTokenUsage(400)),
      draftDebounceMs: 0,
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt);
    store.getState().setInput("my rough note");

    const run = store.getState().handleImpersonate();
    expect(store.getState().impersonating).toBe(true);

    store.getState().handleCancelImpersonate();
    await run;

    expect(capturedSignal?.aborted).toBe(true);
    expect(store.getState().impersonating).toBe(false);
    expect(store.getState().input).toBe("my rough note");
    expect(store.getState().failedNotice).toBeNull();
  });

  it("handleInsertManualMessage posts composer text, preserves unchanged message references, clears input/draft/choices, and refreshes context usage", async () => {
    const pt = makePlaythrough("play_manual_store");
    const saveDraft = vi.fn(async () => ({
      ok: true,
      draftUpdatedAt: "2026-01-01T00:00:10.000Z",
    }));
    const getContextUsage = vi.fn(async () => makeTokenUsage(650));

    const insertedMsg = makeMessage("msg_manual_1", "assistant", "Manual beat.", {
      turn: 2,
    });
    const insertManualMessage = vi.fn(async () => ({
      state: {
        ...structuredClone(pt),
        turn: 2,
        messages: [...structuredClone(pt.messages), insertedMsg],
      },
      message: insertedMsg,
    }));

    const store = createPlaythroughStore({
      insertManualMessage,
      saveDraft,
      getContextUsage,
      draftDebounceMs: 0,
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt, ["Choice 1", "Choice 2"]);
    const originalFirstMsgRef = store.getState().playthrough!.messages[0];
    getContextUsage.mockClear();

    // Blank input is ignored
    store.getState().setInput("   ");
    await store.getState().handleInsertManualMessage("assistant");
    expect(insertManualMessage).not.toHaveBeenCalled();

    store.getState().setInput("Manual beat.");
    await store.getState().handleInsertManualMessage("assistant");

    expect(insertManualMessage).toHaveBeenCalledWith(
      "play_manual_store",
      "assistant",
      "Manual beat.",
    );
    expect(store.getState().input).toBe("");
    expect(store.getState().choices).toEqual([]);
    expect(store.getState().playthrough?.messages).toHaveLength(3);
    // preserveUnchangedMessages keeps historical ChatMessage object identity intact
    expect(store.getState().playthrough?.messages[0]).toBe(originalFirstMsgRef);
    expect(saveDraft).toHaveBeenLastCalledWith("play_manual_store", "");
    expect(getContextUsage).toHaveBeenCalledWith("play_manual_store", true);
  });

  it("oocDirective is forwarded on handleSend, auto-cleared ONLY on commit, preserved on failure/cancel, and cleared on playthrough switch", async () => {
    const pt1 = makePlaythrough("play_ooc_1");
    const pt2 = makePlaythrough("play_ooc_2");
    const sendTurn = vi.fn<PlaythroughStoreDeps["sendTurn"]>();

    const store = createPlaythroughStore({
      sendTurn,
      saveDraft: vi.fn(async () => ({
        ok: true,
        draftUpdatedAt: "2026-01-01T00:00:10.000Z",
      })),
      getContextUsage: vi.fn(async () => makeTokenUsage(400)),
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt1);
    store.getState().setInput("I open the door.");
    store.getState().setOocDirective("Introduce a sudden power outage.");

    // 1. Failure preserves oocDirective
    sendTurn.mockRejectedValueOnce(new Error("Upstream 502"));
    await store.getState().handleSend();
    expect(sendTurn).toHaveBeenLastCalledWith(
      "play_ooc_1",
      "I open the door.",
      true,
      expect.any(AbortSignal),
      expect.objectContaining({
        oocDirective: "Introduce a sudden power outage.",
      }),
    );
    expect(store.getState().oocDirective).toBe(
      "Introduce a sudden power outage.",
    );

    // 2. Abort/cancel preserves oocDirective
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    sendTurn.mockRejectedValueOnce(abortErr);
    await store.getState().handleSend();
    expect(store.getState().oocDirective).toBe(
      "Introduce a sudden power outage.",
    );

    // 3. Success auto-clears oocDirective
    const nextState: Playthrough = {
      ...structuredClone(pt1),
      turn: 2,
      messages: [
        ...structuredClone(pt1.messages),
        makeMessage("msg_u2", "user", "I open the door.", { turn: 2 }),
        makeMessage("msg_a2", "assistant", "The lights flicker and die.", {
          turn: 2,
        }),
      ],
    };
    const okResp: TurnResponse = {
      narrative: "The lights flicker and die.",
      state: nextState,
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(500),
    };
    sendTurn.mockResolvedValueOnce(okResp);
    await store.getState().handleSend();
    expect(store.getState().oocDirective).toBe("");

    // 4. Switching playthrough clears transient oocDirective
    store.getState().setOocDirective("Keep tension high.");
    store.getState().resetTurnState(pt2);
    expect(store.getState().oocDirective).toBe("");
  });
});

describe("Phase 9B: PromptComposer & ChatPanel Authoring UI", () => {
  it("PromptComposer stays reusable without authoring props (e.g. BrainstormComposer)", () => {
    render(
      <PromptComposer
        value="Drafting"
        onChange={vi.fn()}
        onSend={vi.fn()}
        loading={false}
        canContinue={false}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /impersonate/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /ooc/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /insert/i })).toBeNull();
  });

  it("renders Impersonate, OOC toggle/drawer with active badge, and Insert menu; respects busy states and keeps ChatMessageCard React.memo isolated", () => {
    const pt = makePlaythrough("play_9b_panel");
    const onImpersonate = vi.fn();
    const onCancelImpersonate = vi.fn();
    const onInsertManualMessage = vi.fn();
    const onOocDirectiveChange = vi.fn();

    const baseProps = makeChatPanelProps(pt, {
      showGenerationTime: true,
      input: "",
      onInputChange: vi.fn(),
      oocDirective: "",
      onOocDirectiveChange,
      impersonating: false,
      onImpersonate,
      onCancelImpersonate,
      onInsertManualMessage,
    });

    const { rerender } = render(<ChatPanel {...baseProps} />);

    // Impersonate button works when idle
    const impBtn = screen.getByRole("button", { name: /impersonate/i });
    expect(impBtn).not.toBeDisabled();
    fireEvent.click(impBtn);
    expect(onImpersonate).toHaveBeenCalledTimes(1);

    // Insert button disabled when composer input is empty
    const insertBtn = screen.getByRole("button", { name: /insert message/i });
    expect(insertBtn).toBeDisabled();

    // OOC toggle expands compact director note input
    const oocToggle = screen.getByRole("button", {
      name: /toggle ooc director note/i,
    });
    expect(
      screen.queryByLabelText(/director \/ ooc note/i),
    ).not.toBeInTheDocument();

    vi.mocked(formatDuration).mockClear();
    fireEvent.click(oocToggle);

    const oocInput = screen.getByLabelText(/director \/ ooc note/i);
    fireEvent.change(oocInput, { target: { value: "Drop a clue about Mira." } });
    expect(onOocDirectiveChange).toHaveBeenCalledWith("Drop a clue about Mira.");

    // Re-render with active OOC value and non-empty composer text ->
    // older ChatMessageCard (durationMs: 1150) must NOT re-render!
    rerender(
      <ChatPanel
        {...baseProps}
        input="I inspect the compass."
        oocDirective="Drop a clue about Mira."
      />,
    );

    const calledDurations = vi
      .mocked(formatDuration)
      .mock.calls.map((args) => args[0]);
    expect(calledDurations).not.toContain(1150);

    // Active badge visible on OOC toggle & Clear button works
    expect(
      screen.getByRole("button", { name: /toggle ooc director note/i }),
    ).toHaveAttribute("data-active", "true");
    fireEvent.click(screen.getByRole("button", { name: /clear ooc note/i }));
    expect(onOocDirectiveChange).toHaveBeenCalledWith("");

    // With non-empty composer text, Insert menu is enabled and exposes both roles
    const enabledInsertBtn = screen.getByRole("button", {
      name: /insert message/i,
    });
    expect(enabledInsertBtn).not.toBeDisabled();
    fireEvent.pointerDown(enabledInsertBtn);
    fireEvent.click(enabledInsertBtn);

    const insertUserItem = screen.getByRole("menuitem", {
      name: /insert as user/i,
    });
    fireEvent.click(insertUserItem);
    expect(onInsertManualMessage).toHaveBeenCalledWith("user");

    // Re-open menu for Insert as Assistant
    fireEvent.pointerDown(enabledInsertBtn);
    fireEvent.click(enabledInsertBtn);
    const insertAssistantItem = screen.getByRole("menuitem", {
      name: /insert as assistant/i,
    });
    fireEvent.click(insertAssistantItem);
    expect(onInsertManualMessage).toHaveBeenCalledWith("assistant");

    // While impersonating, shows cancel control and disables textarea / Insert
    rerender(
      <ChatPanel
        {...baseProps}
        input="I inspect the compass."
        impersonating={true}
      />,
    );
    const cancelImpBtn = screen.getByRole("button", {
      name: /cancel impersonate/i,
    });
    fireEvent.click(cancelImpBtn);
    expect(onCancelImpersonate).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();

    // While generating (`loading={true}`), Impersonate and Insert are disabled
    rerender(
      <ChatPanel
        {...baseProps}
        input="I inspect the compass."
        loading={true}
      />,
    );
    expect(screen.getByRole("button", { name: /impersonate/i })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();

    // While an image is generating, Insert is disabled while Impersonate stays usable
    rerender(
      <ChatPanel
        {...baseProps}
        input="I inspect the compass."
        imageGeneratingId="msg_a1"
      />,
    );
    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /impersonate/i }),
    ).not.toBeDisabled();
  });

  it("guards handleInsertManualMessage while image is busy and fences in-flight handleImpersonate during confirmBranch", async () => {
    const pt = makePlaythrough("play_9b_guards");
    const insertManualMessage = vi.fn();
    const saveDraft = vi.fn(async () => ({
      ok: true,
      draftUpdatedAt: "2026-01-01T00:00:10.000Z",
    }));
    const impDef = createDeferred<{ draft: string; model?: string }>();
    const branchDef = createDeferred<Playthrough>();
    let impSignal: AbortSignal | undefined;

    const store = createPlaythroughStore({
      impersonateTurn: vi.fn((_id, _guidance, signal) => {
        impSignal = signal;
        return impDef.promise;
      }),
      insertManualMessage:
        insertManualMessage as unknown as PlaythroughStoreDeps["insertManualMessage"],
      branchPlaythrough: vi.fn(() => branchDef.promise),
      saveDraft,
      getContextUsage: vi.fn(async () => makeTokenUsage(450)),
      draftDebounceMs: 0,
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt);
    store.getState().setInput("Manual line while image busy");

    // 1. Image-busy guard blocks handleInsertManualMessage
    store.setState({ imageGeneratingId: "msg_a1" });
    await store.getState().handleInsertManualMessage("user");
    expect(insertManualMessage).not.toHaveBeenCalled();

    store.setState({ imageGeneratingId: null, imageDeletingId: "msg_a1" });
    await store.getState().handleInsertManualMessage("assistant");
    expect(insertManualMessage).not.toHaveBeenCalled();
    store.setState({ imageDeletingId: null });

    // 2. confirmBranch aborts & fences in-flight handleImpersonate so late draft never saves to old playthrough
    saveDraft.mockClear();
    const pendingImp = store.getState().handleImpersonate();
    expect(store.getState().impersonating).toBe(true);

    store.getState().setBranchTarget(pt.messages[1]);
    const pendingBranch = store.getState().confirmBranch("Side Branch");
    expect(impSignal?.aborted).toBe(true);
    expect(store.getState().impersonating).toBe(false);

    // Resolve impersonate BEFORE branch settles -> fenced by "turn" slot!
    impDef.resolve({ draft: "STALE_PRE_BRANCH_DRAFT" });
    await pendingImp;
    expect(store.getState().input).toBe("Manual line while image busy");
    expect(saveDraft).not.toHaveBeenCalledWith(
      "play_9b_guards",
      "STALE_PRE_BRANCH_DRAFT",
    );

    const branched = makePlaythrough("play_9b_branched");
    branchDef.resolve(branched);
    await pendingBranch;
    expect(store.getState().playthrough?.id).toBe("play_9b_branched");
    expect(store.getState().input).toBe("");
  });

  it("blocks Retry on opening and consecutive un-retriable manual assistant messages in store & UI, and blocks Enter send while impersonating or actionLoading", async () => {
    const base = createInitialPlaythrough("Retry Guard Story");
    const openA = makeMessage("msg_open_a", "assistant", "Opening prose.", {
      turn: 0,
    });
    const u1 = makeMessage("msg_u1", "user", "Player move.", { turn: 1 });
    const a1 = makeMessage("msg_a1", "assistant", "Reply to player.", {
      turn: 1,
    });
    const consecA = makeMessage(
      "msg_consec_a",
      "assistant",
      "Consecutive manual narrator beat.",
      { turn: 2 },
    );
    const pt: Playthrough = {
      ...base,
      id: "play_retry_guard",
      turn: 2,
      messages: [openA, u1, a1, consecA],
    };

    // Store guard: handleRetryRequest is a no-op on opening & consecutive assistant messages
    const store = createPlaythroughStore({
      getContextUsage: vi.fn(async () => makeTokenUsage(400)),
      getDraftStorage: () => null,
    });
    store.getState().resetTurnState(pt);

    await store.getState().handleRetryRequest(openA);
    expect(store.getState().retryTarget).toBeNull();
    await store.getState().handleRetryRequest(consecA);
    expect(store.getState().retryTarget).toBeNull();

    // Valid non-head assistant following user opens confirmation modal cleanly
    await store.getState().handleRetryRequest(a1);
    expect(store.getState().retryTarget?.id).toBe("msg_a1");

    // UI guard: Retry buttons on opening & consecutive assistant messages are disabled with tooltip;
    // Retry on a1 (preceded by u1) remains enabled.
    const onSend = vi.fn();
    const panelProps = makeChatPanelProps(pt, {
      input: "Ready to send",
      onInputChange: vi.fn(),
      onSend,
      impersonating: false,
      actionLoading: false,
    });
    const { rerender } = render(<ChatPanel {...panelProps} />);

    const retryButtons = screen.getAllByRole("button", { name: /^retry$/i });
    expect(retryButtons).toHaveLength(3);
    expect(retryButtons[0]).toBeDisabled();
    expect(retryButtons[0]).toHaveAttribute(
      "title",
      "Requires a preceding player message to retry",
    );
    expect(retryButtons[1]).not.toBeDisabled();
    expect(retryButtons[2]).toBeDisabled();
    expect(retryButtons[2]).toHaveAttribute(
      "title",
      "Requires a preceding player message to retry",
    );

    // Keyboard Enter guard during impersonating and actionLoading
    rerender(<ChatPanel {...panelProps} impersonating={true} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    expect(onSend).not.toHaveBeenCalled();

    rerender(
      <ChatPanel {...panelProps} impersonating={false} actionLoading={true} />,
    );
    fireEvent.keyDown(screen.getByRole("textbox"), {
      key: "Enter",
      shiftKey: false,
    });
    expect(onSend).not.toHaveBeenCalled();
  });
});
