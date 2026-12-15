import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenUsage, TurnResponse } from "../../src/client/api";
import { ApiError } from "../../src/client/api/client";
import { retryTurnStream } from "../../src/client/api/playthroughs";
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import {
  createPlaythroughStore,
  type PlaythroughStoreDeps,
  resetPlaythroughStore,
} from "../../src/client/stores/playthroughStore";
import { EMPTY_PATCH_INFO } from "../../src/client/stores/playthroughTypes";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type { ChatMessage, Playthrough } from "../../src/schemas";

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

function makeTwoTurnPlaythrough(id = "play_swipes_hardening"): Playthrough {
  const base = createInitialPlaythrough("Swipes Hardening Story");
  const u1 = makeMessage("msg_u1", "user", "First move", { turn: 1 });
  const a1 = makeMessage("msg_a1", "assistant", "First response", {
    turn: 1,
    durationMs: 900,
  });
  const u2 = makeMessage("msg_u2", "user", "Second move", { turn: 2 });
  const a2 = makeMessage("msg_a2", "assistant", "Head response take 1", {
    turn: 2,
    durationMs: 1100,
  });
  return {
    ...base,
    id,
    turn: 2,
    messages: [u1, a1, u2, a2],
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
    lastPatchInfo: EMPTY_PATCH_INFO,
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

function createHeadlessStoreDeps(
  overrides: Partial<PlaythroughStoreDeps> = {},
): Partial<PlaythroughStoreDeps> {
  return {
    getPlaythrough: vi.fn<PlaythroughStoreDeps["getPlaythrough"]>(async () =>
      makeTwoTurnPlaythrough(),
    ),
    sendTurn: vi.fn<PlaythroughStoreDeps["sendTurn"]>(),
    retryTurn: vi.fn<PlaythroughStoreDeps["retryTurn"]>(),
    retryTurnStream:
      vi.fn<NonNullable<PlaythroughStoreDeps["retryTurnStream"]>>(),
    selectHeadSwipe:
      vi.fn<NonNullable<PlaythroughStoreDeps["selectHeadSwipe"]>>(),
    editMessage: vi.fn<PlaythroughStoreDeps["editMessage"]>(),
    getContextUsage: vi.fn<PlaythroughStoreDeps["getContextUsage"]>(async () =>
      makeTokenUsage(350),
    ),
    saveDraft: vi.fn<PlaythroughStoreDeps["saveDraft"]>(async () => ({
      ok: true,
      draftUpdatedAt: "2026-01-01T00:00:00.000Z",
    })),
    listProviderConnections: vi.fn<
      PlaythroughStoreDeps["listProviderConnections"]
    >(async () => ({
      activeTextProviderId: "txt_stub",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    })),
    getDraftStorage: () => null,
    draftDebounceMs: 0,
    now: () => 1_767_225_600_000,
    ...overrides,
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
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
  vi.unstubAllGlobals();
});

describe("Phase 9A: Swipes Hardening", () => {
  it("chatPanel_turn0OpeningEditingArchiveTrailingUserAndHidden_enforcesSwipeControlBoundaries", () => {
    // 1. Turn-0 opening message with 2 candidates and no preceding user message
    const opening = makeMessage("msg_open", "assistant", "Opening take 1", {
      turn: 0,
    });
    const openingBase = createInitialPlaythrough("Turn 0 Opening");
    const turn0AtIndex0: Playthrough = {
      ...openingBase,
      id: "play_turn0_ui",
      turn: 0,
      messages: [opening],
      headSwipeState: {
        messageId: opening.id,
        activeIndex: 0,
        candidates: [
          {
            message: { ...opening, content: "Opening take 1" },
            turn: 0,
          },
          {
            message: { ...opening, content: "Opening take 2" },
            turn: 0,
          },
        ],
      },
    };

    const onSelectSwipe = vi.fn();
    const onGenerateNextSwipe = vi.fn();
    const baseProps = makeChatPanelProps(turn0AtIndex0, {
      onSelectSwipe,
      onGenerateNextSwipe,
    });

    const { rerender } = render(<ChatPanel {...baseProps} />);

    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    const prevAt0 = screen.getByRole("button", { name: "Previous swipe" });
    const nextAt0 = screen.getByRole("button", { name: "Next swipe" });
    expect(prevAt0).toBeDisabled();
    expect(nextAt0).not.toBeDisabled();

    fireEvent.click(nextAt0);
    expect(onSelectSwipe).toHaveBeenCalledWith(opening.id, 1);

    // Rerender at activeIndex: 1 -> canGenerateSwipe is false on Turn 0 opening
    const turn0AtIndex1: Playthrough = {
      ...turn0AtIndex0,
      messages: [{ ...opening, content: "Opening take 2" }],
      headSwipeState: {
        ...turn0AtIndex0.headSwipeState!,
        activeIndex: 1,
      },
    };

    rerender(<ChatPanel {...baseProps} playthrough={turn0AtIndex1} />);

    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Previous swipe" }),
    ).not.toBeDisabled();
    const genBtn = screen.getByRole("button", { name: "Generate new swipe" });
    expect(genBtn).toBeDisabled();

    fireEvent.click(genBtn);
    expect(onGenerateNextSwipe).not.toHaveBeenCalled();

    // Rerender with editingMessageId -> swipeBusy disables both controls
    rerender(
      <ChatPanel
        {...baseProps}
        playthrough={turn0AtIndex1}
        editingMessageId={opening.id}
      />,
    );

    expect(screen.getByRole("button", { name: "Previous swipe" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Generate new swipe" }),
    ).toBeDisabled();

    // 2. Hidden / un-swipeable boundaries
    const twoTurn = makeTwoTurnPlaythrough("play_boundaries");
    const headMsg = twoTurn.messages[3];

    // 2a. Viewing archived chapter on a 2-turn playthrough with active swipes
    const archivedWithSwipes: Playthrough = {
      ...twoTurn,
      chapters: [
        {
          id: "ch_1",
          name: "Chapter 1",
          shortDescription: "First chapter",
          fullSummary: "Summary of chapter 1",
          turnRange: { start: 1, end: 1 },
          messageIds: [twoTurn.messages[0].id, twoTurn.messages[1].id],
          memoryEventIds: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      messages: [
        { ...twoTurn.messages[0], chapterId: "ch_1" },
        { ...twoTurn.messages[1], chapterId: "ch_1" },
        twoTurn.messages[2],
        twoTurn.messages[3],
      ],
      headSwipeState: {
        messageId: headMsg.id,
        activeIndex: 0,
        candidates: [
          { message: headMsg, turn: 2 },
          {
            message: { ...headMsg, content: "Head response take 2" },
            turn: 2,
          },
        ],
      },
    };
    rerender(
      <ChatPanel
        {...makeChatPanelProps(archivedWithSwipes, {
          viewingChapterId: "ch_1",
          onSelectSwipe,
          onGenerateNextSwipe,
        })}
      />,
    );
    expect(
      screen.queryByRole("group", { name: "Response swipes" }),
    ).toBeNull();

    // 2b. Empty messages: [] with dangling headSwipeState
    const emptyWithDanglingSwipes: Playthrough = {
      ...createInitialPlaythrough("Empty Swipes"),
      id: "play_empty_swipes",
      messages: [],
      headSwipeState: {
        messageId: "msg_dangling",
        activeIndex: 0,
        candidates: [
          {
            message: makeMessage("msg_dangling", "assistant", "Ghost take 1"),
            turn: 1,
          },
          {
            message: makeMessage("msg_dangling", "assistant", "Ghost take 2"),
            turn: 1,
          },
        ],
      },
    };
    rerender(
      <ChatPanel
        {...makeChatPanelProps(emptyWithDanglingSwipes, {
          onSelectSwipe,
          onGenerateNextSwipe,
        })}
      />,
    );
    expect(
      screen.queryByRole("group", { name: "Response swipes" }),
    ).toBeNull();

    // 2c. Playthrough ending with a user message while headSwipeState is stale
    const trailingUserPt: Playthrough = {
      ...twoTurn,
      messages: [twoTurn.messages[0], twoTurn.messages[1], twoTurn.messages[2]],
      headSwipeState: {
        messageId: twoTurn.messages[1].id,
        activeIndex: 0,
        candidates: [
          { message: twoTurn.messages[1], turn: 1 },
          {
            message: { ...twoTurn.messages[1], content: "Stale take 2" },
            turn: 1,
          },
        ],
      },
    };
    rerender(
      <ChatPanel
        {...makeChatPanelProps(trailingUserPt, {
          onSelectSwipe,
          onGenerateNextSwipe,
        })}
      />,
    );
    expect(
      screen.queryByRole("group", { name: "Response swipes" }),
    ).toBeNull();

    // 2d. Trailing assistant message with hidden: true
    const hiddenTailMsg = makeMessage(
      "msg_hidden_tail",
      "assistant",
      "Hidden tail response",
      { turn: 2, hidden: true },
    );
    const trailingHiddenPt: Playthrough = {
      ...twoTurn,
      messages: [twoTurn.messages[0], twoTurn.messages[1], hiddenTailMsg],
      headSwipeState: {
        messageId: hiddenTailMsg.id,
        activeIndex: 0,
        candidates: [
          { message: hiddenTailMsg, turn: 2 },
          {
            message: { ...hiddenTailMsg, content: "Hidden take 2" },
            turn: 2,
          },
        ],
      },
    };
    rerender(
      <ChatPanel
        {...makeChatPanelProps(trailingHiddenPt, {
          onSelectSwipe,
          onGenerateNextSwipe,
        })}
      />,
    );
    expect(
      screen.queryByRole("group", { name: "Response swipes" }),
    ).toBeNull();
  });

  it("swipeStore_patchInfoSyncBusyNoOpsErrorHandlingAndTurn0Guards", async () => {
    const base = makeTwoTurnPlaythrough("play_store_guards");
    const headBase = base.messages[3];
    const candidate0Msg: ChatMessage = {
      ...headBase,
      content: "Candidate 0 text",
      patchInfo: { applied: ["flag A"], rejected: [], warnings: [] },
    };
    const candidate1Msg: ChatMessage = {
      ...headBase,
      content: "Candidate 1 text",
      patchInfo: undefined,
    };

    const ptWithSwipes: Playthrough = {
      ...base,
      messages: [base.messages[0], base.messages[1], base.messages[2], candidate1Msg],
      headSwipeState: {
        messageId: headBase.id,
        activeIndex: 1,
        candidates: [
          {
            message: candidate0Msg,
            choices: ["Take 1 Choice"],
            turn: 2,
          },
          {
            message: candidate1Msg,
            choices: ["Take 2 Choice"],
            turn: 2,
          },
        ],
      },
    };

    const selectHeadSwipeMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["selectHeadSwipe"]>
    >(async (_id, _msgId, index) => {
      const candidate = ptWithSwipes.headSwipeState!.candidates[index];
      return {
        state: {
          ...ptWithSwipes,
          headSwipeState: {
            ...ptWithSwipes.headSwipeState!,
            activeIndex: index,
          },
          messages: [
            ptWithSwipes.messages[0],
            ptWithSwipes.messages[1],
            ptWithSwipes.messages[2],
            candidate.message,
          ],
        },
        choices: candidate.choices,
      };
    });

    const retryTurnStreamMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["retryTurnStream"]>
    >();

    const store = createPlaythroughStore(
      createHeadlessStoreDeps({
        selectHeadSwipe: selectHeadSwipeMock,
        retryTurnStream: retryTurnStreamMock,
      }),
    );

    store.getState().resetTurnState(ptWithSwipes);

    // 1. Selecting Candidate 0 syncs lastPatchInfo to Candidate 0's patchInfo
    await store.getState().handleSelectSwipe(headBase.id, 0);
    expect(store.getState().lastPatchInfo).toEqual({
      applied: ["flag A"],
      rejected: [],
      warnings: [],
    });

    // 2. Selecting Candidate 1 (patchInfo: undefined) resets lastPatchInfo to EMPTY_PATCH_INFO
    await store.getState().handleSelectSwipe(headBase.id, 1);
    expect(store.getState().lastPatchInfo).toEqual(EMPTY_PATCH_INFO);

    // 3. Busy guard: loading === true causes handleSelectSwipe to no-op
    selectHeadSwipeMock.mockClear();
    store.setState({ loading: true });
    await store.getState().handleSelectSwipe(headBase.id, 0);
    expect(selectHeadSwipeMock).not.toHaveBeenCalled();
    store.setState({ loading: false });

    // 4. Out-of-bounds ApiError resets actionLoading, sets error, leaves playthrough & choices untouched
    const prevPlaythrough = store.getState().playthrough;
    const prevChoices = store.getState().choices;
    selectHeadSwipeMock.mockRejectedValueOnce(
      new ApiError("Swipe index out of bounds", 400, ""),
    );
    await store.getState().handleSelectSwipe(headBase.id, 99);
    expect(store.getState().actionLoading).toBe(false);
    expect(store.getState().error).toContain("Swipe index out of bounds");
    expect(store.getState().playthrough).toEqual(prevPlaythrough);
    expect(store.getState().choices).toEqual(prevChoices);

    // 5. Turn-0 opening guard: no user anchor -> handleGenerateNextSwipe no-ops
    const opening = makeMessage("msg_open", "assistant", "Opening", {
      turn: 0,
    });
    const turn0Pt: Playthrough = {
      ...createInitialPlaythrough("Turn 0 Guard"),
      id: "play_turn0_guard",
      turn: 0,
      messages: [opening],
    };
    retryTurnStreamMock.mockClear();
    store.getState().resetTurnState(turn0Pt);
    await store.getState().handleGenerateNextSwipe(opening);
    expect(retryTurnStreamMock).not.toHaveBeenCalled();
    expect(store.getState().loading).toBe(false);

    // 6. Older assistant guard: non-head message -> handleGenerateNextSwipe no-ops
    const twoTurnPt = makeTwoTurnPlaythrough("play_older_guard");
    const olderAssistant = twoTurnPt.messages[1];
    retryTurnStreamMock.mockClear();
    store.getState().resetTurnState(twoTurnPt);
    await store.getState().handleGenerateNextSwipe(olderAssistant);
    expect(retryTurnStreamMock).not.toHaveBeenCalled();
    expect(store.getState().loading).toBe(false);
  });

  it("swipeStore_cleanAbortEditPreservationAndSendCommit_enforcesContracts", async () => {
    const base = createInitialPlaythrough("Cancel Race Story");
    const u1 = makeMessage("msg_u1", "user", "First move", { turn: 1 });
    const a1 = makeMessage("msg_a1", "assistant", "Take 1 content", {
      turn: 1,
      patchInfo: { applied: ["Take 1 Op"], rejected: [], warnings: [] },
    });
    const turn1Pt: Playthrough = {
      ...base,
      id: "play_cancel_race",
      turn: 1,
      messages: [u1, a1],
    };

    const a1Take2: ChatMessage = {
      ...a1,
      content: "Take 2 content",
      patchInfo: { applied: ["Take 2 Op"], rejected: [], warnings: [] },
    };
    const committedPt: Playthrough = {
      ...turn1Pt,
      messages: [u1, a1Take2],
      headSwipeState: {
        messageId: a1.id,
        activeIndex: 1,
        candidates: [
          {
            message: a1,
            choices: ["Take 1 Choice"],
            turn: 1,
          },
          {
            message: a1Take2,
            choices: ["Take 2 Choice"],
            turn: 1,
          },
        ],
      },
    };

    const getPlaythroughMock = vi.fn<PlaythroughStoreDeps["getPlaythrough"]>();
    const retryTurnStreamMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["retryTurnStream"]>
    >();
    const getContextUsageMock = vi.fn<PlaythroughStoreDeps["getContextUsage"]>(
      async () => makeTokenUsage(420),
    );
    const editMessageMock = vi.fn<PlaythroughStoreDeps["editMessage"]>();
    const sendTurnMock = vi.fn<PlaythroughStoreDeps["sendTurn"]>();

    const store = createPlaythroughStore(
      createHeadlessStoreDeps({
        getPlaythrough: getPlaythroughMock,
        retryTurnStream: retryTurnStreamMock,
        getContextUsage: getContextUsageMock,
        editMessage: editMessageMock,
        sendTurn: sendTurnMock,
      }),
    );

    store.getState().resetTurnState(turn1Pt, ["Take 1 Choice"]);

    // Sub-case A: Clean cancel before server commit
    getPlaythroughMock.mockResolvedValueOnce(turn1Pt);
    retryTurnStreamMock.mockImplementationOnce(
      async (_id, _msgId, _choicesEnabled, onStreamEvent, signal) => {
        onStreamEvent({ type: "thinking" });
        onStreamEvent({ type: "narrative", delta: "Partial" });
        return await new Promise<TurnResponse>((_resolve, reject) => {
          const rejectAbort = () =>
            reject(new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) {
            rejectAbort();
            return;
          }
          signal?.addEventListener("abort", rejectAbort, { once: true });
        });
      },
    );

    const cleanCancelPromise = store.getState().handleGenerateNextSwipe(a1);
    store.getState().handleCancel();
    await cleanCancelPromise;

    expect(store.getState().cancelledNotice).toBe(
      "Swipe cancelled — existing takes are unchanged.",
    );
    expect(store.getState().streamingTurn).toBeNull();
    expect(store.getState().loading).toBe(false);
    expect(store.getState().retryingTarget).toBeNull();
    expect(store.getState().choices).toEqual(["Take 1 Choice"]);
    expect(store.getState().lastPatchInfo.applied).toEqual(["Take 1 Op"]);

    // Sub-case C: Edit preserves headSwipeState, then Send clears headSwipeState
    store.getState().resetTurnState(committedPt, ["Take 2 Choice"]);
    const editedA1Take2: ChatMessage = {
      ...a1Take2,
      content: "Take 2 edited",
      editedAt: "2026-01-01T00:01:00.000Z",
    };
    const editedCommittedPt: Playthrough = {
      ...committedPt,
      messages: [u1, editedA1Take2],
      headSwipeState: {
        ...committedPt.headSwipeState!,
        candidates: [
          committedPt.headSwipeState!.candidates[0],
          {
            ...committedPt.headSwipeState!.candidates[1],
            message: editedA1Take2,
          },
        ],
      },
    };
    editMessageMock.mockResolvedValueOnce(editedCommittedPt);

    store.getState().startEdit(a1Take2);
    store.getState().setEditDraft("Take 2 edited");
    await store.getState().saveEdit();

    expect(editMessageMock).toHaveBeenCalledWith(
      committedPt.id,
      a1Take2.id,
      "Take 2 edited",
    );
    expect(store.getState().playthrough?.headSwipeState?.activeIndex).toBe(1);
    expect(
      store.getState().playthrough?.headSwipeState?.candidates,
    ).toHaveLength(2);
    expect(
      store.getState().playthrough?.headSwipeState?.candidates[1].message
        .content,
    ).toBe("Take 2 edited");

    const u2 = makeMessage("msg_u2", "user", "Next move", { turn: 2 });
    const a2 = makeMessage("msg_a2", "assistant", "Turn 2 response", {
      turn: 2,
    });
    const nextTurnPt: Playthrough = {
      ...editedCommittedPt,
      turn: 2,
      messages: [u1, editedA1Take2, u2, a2],
      headSwipeState: undefined,
    };
    sendTurnMock.mockResolvedValueOnce({
      narrative: "Turn 2 response",
      choices: ["Next choice"],
      state: nextTurnPt,
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(510),
    });

    store.getState().setInput("Next move");
    await store.getState().handleSend();

    expect(store.getState().playthrough?.headSwipeState).toBeUndefined();
    expect(store.getState().playthrough?.turn).toBe(2);
  });

  it("BUG-172: swipeStore_lateAbortCancelRaceRecovery_hydratesChoicesPatchInfoAndContextUsage", async () => {
    const base = createInitialPlaythrough("Cancel Race Bug Story");
    const u1 = makeMessage("msg_u1", "user", "First move", { turn: 1 });
    const a1 = makeMessage("msg_a1", "assistant", "Take 1 content", {
      turn: 1,
      patchInfo: { applied: ["Take 1 Op"], rejected: [], warnings: [] },
    });
    const turn1Pt: Playthrough = {
      ...base,
      id: "play_cancel_race_b172",
      turn: 1,
      messages: [u1, a1],
    };

    const a1Take2: ChatMessage = {
      ...a1,
      content: "Take 2 content",
      patchInfo: { applied: ["Take 2 Op"], rejected: [], warnings: [] },
    };
    const committedPt: Playthrough = {
      ...turn1Pt,
      messages: [u1, a1Take2],
      headSwipeState: {
        messageId: a1.id,
        activeIndex: 1,
        candidates: [
          {
            message: a1,
            choices: ["Take 1 Choice"],
            turn: 1,
          },
          {
            message: a1Take2,
            choices: ["Take 2 Choice"],
            turn: 1,
          },
        ],
      },
    };

    const getPlaythroughMock = vi.fn<PlaythroughStoreDeps["getPlaythrough"]>();
    const retryTurnStreamMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["retryTurnStream"]>
    >();
    const getContextUsageMock = vi.fn<PlaythroughStoreDeps["getContextUsage"]>(
      async () => makeTokenUsage(420),
    );

    const store = createPlaythroughStore(
      createHeadlessStoreDeps({
        getPlaythrough: getPlaythroughMock,
        retryTurnStream: retryTurnStreamMock,
        getContextUsage: getContextUsageMock,
      }),
    );

    store.getState().resetTurnState(turn1Pt, ["Take 1 Choice"]);
    getContextUsageMock.mockClear();
    getPlaythroughMock.mockResolvedValueOnce(committedPt);
    retryTurnStreamMock.mockImplementationOnce(
      async (_id, _msgId, _choicesEnabled, _onStreamEvent, signal) => {
        return await new Promise<TurnResponse>((_resolve, reject) => {
          const rejectAbort = () =>
            reject(new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) {
            rejectAbort();
            return;
          }
          signal?.addEventListener("abort", rejectAbort, { once: true });
        });
      },
    );

    const lateAbortPromise = store.getState().handleGenerateNextSwipe(a1);
    store.getState().handleCancel();
    await lateAbortPromise;

    expect(store.getState().playthrough?.headSwipeState?.activeIndex).toBe(1);
    expect(store.getState().cancelledNotice).toBe(
      "The retry finished before the cancel landed — the story already has the new response.",
    );
    expect(store.getState().choices).toEqual(["Take 2 Choice"]);
    expect(store.getState().lastPatchInfo).toEqual({
      applied: ["Take 2 Op"],
      rejected: [],
      warnings: [],
    });
    expect(getContextUsageMock).toHaveBeenCalledWith(
      committedPt.id,
      expect.any(Boolean),
    );
  });

  it("retryTurnStream_400ChunkRafCoalescedStream_preservesUtf8OrderAndBoundedStoreCommits", async () => {
    const rng = mulberry32(0x709a);
    const base = createInitialPlaythrough("RAF Coalesced Stream");
    const u1 = makeMessage("msg_u1", "user", "Peer into the crystal", {
      turn: 1,
    });
    const headMsg = makeMessage("msg_a1", "assistant", "Initial take", {
      turn: 1,
    });
    const initialPt: Playthrough = {
      ...base,
      id: "play_raf_stream",
      turn: 1,
      messages: [u1, headMsg],
    };

    const deltas: string[] = [];
    for (let i = 0; i < 400; i += 1) {
      const includeEmoji = i % 6 === 0 || rng() < 0.25;
      deltas.push(includeEmoji ? `🔮rune-${i} ` : `step-${i} `);
    }
    const expectedNarrative = deltas.join("");

    const candidates = Array.from({ length: 15 }, (_, idx) => {
      const isLast = idx === 14;
      const content = isLast ? expectedNarrative : `Swipe take ${idx + 1}`;
      return {
        message: makeMessage("msg_a1", "assistant", content, { turn: 1 }),
        choices: [`Choice ${idx + 1}`],
        turn: 1,
      };
    });

    const finalPt: Playthrough = {
      ...initialPt,
      messages: [u1, candidates[14].message],
      headSwipeState: {
        messageId: headMsg.id,
        activeIndex: 14,
        candidates,
      },
    };

    const finalResponse: TurnResponse = {
      narrative: expectedNarrative,
      choices: candidates[14].choices,
      state: finalPt,
      applied: ["crystal resonated"],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(640),
    };

    const sseFrames: string[] = ["event: thinking\ndata: {}\n\n"];
    for (const delta of deltas) {
      sseFrames.push(
        `event: narrative\ndata: ${JSON.stringify({ delta })}\n\n`,
      );
    }
    const narrativePartText = sseFrames.join("");
    const doneFrameText = `event: done\ndata: ${JSON.stringify(finalResponse)}\n\n`;

    const encoder = new TextEncoder();
    const narrativeByteLength = encoder.encode(narrativePartText).length;
    const fullBytes = encoder.encode(narrativePartText + doneFrameText);

    // Slice into irregular byte chunks, forcing multi-byte "🔮" (F0 9F 94 AE)
    // codepoints to split across adjacent chunk boundaries.
    const chunks: Uint8Array[] = [];
    let offset = 0;
    let forcedSplits = 0;

    while (offset < fullBytes.length) {
      const inNarrative = offset < narrativeByteLength;
      const step = inNarrative
        ? 18 + Math.floor(rng() * 34)
        : 240 + Math.floor(rng() * 240);
      let nextOffset = Math.min(fullBytes.length, offset + step);

      if (inNarrative && nextOffset < narrativeByteLength) {
        for (let pos = offset + 1; pos + 3 < nextOffset; pos += 1) {
          if (
            fullBytes[pos] === 0xf0 &&
            fullBytes[pos + 1] === 0x9f &&
            fullBytes[pos + 2] === 0x94 &&
            fullBytes[pos + 3] === 0xae
          ) {
            if (forcedSplits % 2 === 0 || forcedSplits < 8) {
              nextOffset = pos + 1 + (forcedSplits % 3);
            }
            forcedSplits += 1;
            break;
          }
        }
      }

      chunks.push(fullBytes.slice(offset, nextOffset));
      offset = nextOffset;
    }

    let splitUtf8Boundaries = 0;
    for (let i = 1; i < chunks.length; i += 1) {
      if ((chunks[i][0] & 0xc0) === 0x80) {
        splitUtf8Boundaries += 1;
      }
    }
    expect(splitUtf8Boundaries).toBeGreaterThanOrEqual(5);

    // Deterministic manual RAF queue flushed every ~16 yielded chunks
    let nextRafId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    let rafFlushes = 0;

    const flushRaf = () => {
      if (rafQueue.size === 0) return;
      const batch = Array.from(rafQueue.entries());
      rafQueue.clear();
      rafFlushes += 1;
      for (const [, cb] of batch) {
        cb(rafFlushes * 16.6);
      }
    };

    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      }),
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => {
        rafQueue.delete(id);
      }),
    );

    let chunkCursor = 0;
    const readableStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (
          chunkCursor > 0 &&
          (chunkCursor % 16 === 0 || chunkCursor === chunks.length - 1)
        ) {
          flushRaf();
        }
        if (chunkCursor >= chunks.length) {
          flushRaf();
          controller.close();
          return;
        }
        controller.enqueue(chunks[chunkCursor]);
        chunkCursor += 1;
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(readableStream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          }),
      ),
    );

    const store = createPlaythroughStore(
      createHeadlessStoreDeps({
        retryTurnStream,
        getPlaythrough: vi.fn(async () => initialPt),
      }),
    );
    store.getState().resetTurnState(initialPt);

    let prevNarrative = "";
    let sawThinking = false;
    let streamNotifications = 0;
    const observedNarratives: string[] = [];

    const unsubscribe = store.subscribe((state) => {
      streamNotifications += 1;
      if (state.streamingTurn !== null) {
        if (state.streamingTurn.thinking) {
          sawThinking = true;
        }
        const text = state.streamingTurn.narrative;
        expect(text).not.toContain("\uFFFD");
        expect(text.length).toBeGreaterThanOrEqual(prevNarrative.length);
        expect(text.startsWith(prevNarrative)).toBe(true);
        prevNarrative = text;
        if (text.length > 0) {
          observedNarratives.push(text);
        }
      }
    });

    await store.getState().handleRetryRequest(headMsg);
    flushRaf();
    unsubscribe();

    expect(sawThinking).toBe(true);
    expect(observedNarratives.length).toBeGreaterThan(5);
    expect(observedNarratives[observedNarratives.length - 1]).toBe(
      expectedNarrative,
    );
    expect(streamNotifications).toBeLessThan(80);

    expect(store.getState().streamingTurn).toBeNull();
    expect(store.getState().loading).toBe(false);
    expect(store.getState().retryingTarget).toBeNull();
    expect(
      store.getState().playthrough?.headSwipeState?.candidates,
    ).toHaveLength(15);
    expect(store.getState().playthrough?.headSwipeState?.activeIndex).toBe(14);
    expect(store.getState().playthrough?.messages.at(-1)?.content).toBe(
      expectedNarrative,
    );
  });

  it("imageBusyGuardsAndDeserializedJsonMemo_blocksSwipeDuringImageOpAndPreservesOlderMessageRefs", async () => {
    const base = makeTwoTurnPlaythrough("play_img_busy_memo");
    const headMsg = base.messages[3];
    const withSwipes: Playthrough = {
      ...base,
      messages: [
        base.messages[0],
        base.messages[1],
        base.messages[2],
        { ...headMsg, content: "Take 2" },
      ],
      headSwipeState: {
        messageId: headMsg.id,
        activeIndex: 1,
        candidates: [
          { message: { ...headMsg, content: "Take 1" }, choices: ["C1"], turn: 2 },
          { message: { ...headMsg, content: "Take 2" }, choices: ["C2"], turn: 2 },
        ],
      },
    };

    // 1. UI: imageGeneratingId disables Previous swipe, Generate new swipe, and Retry on head card
    const { rerender } = render(
      <ChatPanel
        {...makeChatPanelProps(withSwipes, {
          imageGeneratingId: headMsg.id,
          onSelectSwipe: vi.fn(),
          onGenerateNextSwipe: vi.fn(),
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Previous swipe" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Generate new swipe" }),
    ).toBeDisabled();

    // 2. Store: imageGeneratingId blocks handleSelectSwipe / handleGenerateNextSwipe / handleRetryRequest
    const selectHeadSwipeMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["selectHeadSwipe"]>
    >(async (_id, _msgId, index) => {
      // Return freshly deserialized JSON (brand new object references for every message!)
      const raw = JSON.parse(JSON.stringify(withSwipes)) as Playthrough;
      raw.headSwipeState!.activeIndex = index;
      raw.messages[3] = JSON.parse(
        JSON.stringify(raw.headSwipeState!.candidates[index].message),
      );
      return { state: raw, choices: raw.headSwipeState!.candidates[index].choices };
    });
    const retryTurnStreamMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["retryTurnStream"]>
    >();

    const store = createPlaythroughStore(
      createHeadlessStoreDeps({
        selectHeadSwipe: selectHeadSwipeMock,
        retryTurnStream: retryTurnStreamMock,
      }),
    );
    store.getState().resetTurnState(withSwipes);
    // Reload hydration: resetTurnState restores active swipe choices automatically
    expect(store.getState().choices).toEqual(["C2"]);

    store.setState({ imageGeneratingId: headMsg.id });
    await store.getState().handleSelectSwipe(headMsg.id, 0);
    await store.getState().handleGenerateNextSwipe(headMsg);
    await store.getState().handleRetryRequest(headMsg);
    expect(selectHeadSwipeMock).not.toHaveBeenCalled();
    expect(retryTurnStreamMock).not.toHaveBeenCalled();

    // 3. Clearing imageGeneratingId allows selectHeadSwipe and preserves older message refs
    store.setState({ imageGeneratingId: null });
    const prevOlderMsgRef = store.getState().playthrough!.messages[1];
    await store.getState().handleSelectSwipe(headMsg.id, 0);
    expect(selectHeadSwipeMock).toHaveBeenCalledTimes(1);
    expect(store.getState().playthrough!.messages[1]).toBe(prevOlderMsgRef);
    expect(store.getState().playthrough!.messages[3].content).toBe("Take 1");

    // Verify ChatPanel rerender with store's updated playthrough doesn't remount older card
    rerender(
      <ChatPanel
        {...makeChatPanelProps(store.getState().playthrough!, {
          onSelectSwipe: vi.fn(),
          onGenerateNextSwipe: vi.fn(),
        })}
      />,
    );
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
  });
});
