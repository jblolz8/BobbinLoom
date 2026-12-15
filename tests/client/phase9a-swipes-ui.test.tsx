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
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import { formatDuration } from "../../src/client/engine/displayFormat";
import {
  createPlaythroughStore,
  playthroughStore,
  resetPlaythroughStore,
  type PlaythroughStoreDeps,
} from "../../src/client/stores/playthroughStore";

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

function makeTwoTurnPlaythrough(id = "play_swipes_ui"): Playthrough {
  const base = createInitialPlaythrough("Swipe UI Story");
  const u1 = makeMessage("msg_u1", "user", "First move", { turn: 1 });
  const a1 = makeMessage("msg_a1", "assistant", "First response", {
    turn: 1,
    durationMs: 1100,
  });
  const u2 = makeMessage("msg_u2", "user", "Second move", { turn: 2 });
  const a2 = makeMessage("msg_a2", "assistant", "Head response take 1", {
    turn: 2,
    durationMs: 1200,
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

describe("Phase 9A: Swipes UI & Streaming Retry Store", () => {
  it("renders < 1 / N > controls only on head assistant message, triggers select & generate-next callbacks, disables when busy, and preserves React.memo on older cards", () => {
    const base = makeTwoTurnPlaythrough();
    const headMsg = base.messages[3];
    const withSwipes: Playthrough = {
      ...base,
      headSwipeState: {
        messageId: headMsg.id,
        activeIndex: 1,
        candidates: [
          {
            message: { ...headMsg, content: "Head response take 1" },
            turn: 2,
          },
          {
            message: { ...headMsg, content: "Head response take 2" },
            turn: 2,
          },
        ],
      },
      messages: [
        base.messages[0],
        base.messages[1],
        base.messages[2],
        { ...headMsg, content: "Head response take 2" },
      ],
    };

    const onSelectSwipe = vi.fn();
    const onGenerateNextSwipe = vi.fn();
    const baseProps = makeChatPanelProps(withSwipes, {
      showGenerationTime: true,
      onSelectSwipe,
      onGenerateNextSwipe,
    });

    const { rerender } = render(<ChatPanel {...baseProps} />);

    // Only one swipe counter rendered (on head assistant message, never on older msg_a1)
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    const prevBtn = screen.getByRole("button", { name: "Previous swipe" });
    const nextGenBtn = screen.getByRole("button", {
      name: "Generate new swipe",
    });
    expect(prevBtn).not.toBeDisabled();
    expect(nextGenBtn).not.toBeDisabled();

    fireEvent.click(prevBtn);
    expect(onSelectSwipe).toHaveBeenCalledWith("msg_a2", 0);

    fireEvent.click(nextGenBtn);
    expect(onGenerateNextSwipe).toHaveBeenCalledWith(
      expect.objectContaining({ id: "msg_a2" }),
    );

    // Record formatDuration calls for older message msg_a1 (1100ms) vs head msg_a2 (1200ms)
    vi.mocked(formatDuration).mockClear();

    // Switch activeIndex to 0 with fresh characters/activeCharacters arrays (simulating server JSON) ->
    // ONLY head card should re-render (1200ms), NOT older msg_a1 (1100ms)!
    const switchedTo0: Playthrough = {
      ...withSwipes,
      characters: [...withSwipes.characters],
      activeCharacters: [...withSwipes.activeCharacters],
      headSwipeState: {
        ...withSwipes.headSwipeState!,
        activeIndex: 0,
      },
      messages: [
        withSwipes.messages[0],
        withSwipes.messages[1],
        withSwipes.messages[2],
        { ...headMsg, content: "Head response take 1" },
      ],
    };

    rerender(<ChatPanel {...baseProps} playthrough={switchedTo0} />);

    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous swipe" })).toBeDisabled();
    const nextExistingBtn = screen.getByRole("button", { name: "Next swipe" });
    fireEvent.click(nextExistingBtn);
    expect(onSelectSwipe).toHaveBeenCalledWith("msg_a2", 1);

    const calledDurations = vi
      .mocked(formatDuration)
      .mock.calls.map((args) => args[0]);
    expect(calledDurations).not.toContain(1100);

    // Busy state disables swipe controls
    rerender(
      <ChatPanel {...baseProps} playthrough={switchedTo0} loading={true} />,
    );
    expect(screen.getByRole("button", { name: "Previous swipe" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next swipe" })).toBeDisabled();
  });

  it("store: head retry streams non-destructively via retryTurnStream(mode='swipe'), older retry uses confirm modal + retryTurnStream(mode='replace'), and handleSelectSwipe fences session epoch and refreshes ContextMeter", async () => {
    const pt = makeTwoTurnPlaythrough("play_store_swipe");
    const headMsg = pt.messages[3];
    const olderMsg = pt.messages[1];

    const swipedPt: Playthrough = {
      ...pt,
      messages: [
        pt.messages[0],
        pt.messages[1],
        pt.messages[2],
        { ...headMsg, content: "Take 2 streamed" },
      ],
      headSwipeState: {
        messageId: headMsg.id,
        activeIndex: 1,
        candidates: [
          { message: { ...headMsg }, choices: ["Choice A"], turn: 2 },
          {
            message: { ...headMsg, content: "Take 2 streamed" },
            choices: ["Choice B"],
            turn: 2,
          },
        ],
      },
    };

    const retryTurnStreamMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["retryTurnStream"]>
    >(
      async (_id, msgId, _choicesEnabled, onStreamEvent, _signal, mode) => {
        onStreamEvent({ type: "thinking" });
        onStreamEvent({ type: "narrative", delta: "Streamed delta" });
        if (mode === "swipe") {
          const response: TurnResponse = {
            narrative: "Take 2 streamed",
            choices: ["Choice B"],
            state: swipedPt,
            applied: ["mood set"],
            rejected: [],
            warnings: [],
            tokenUsage: makeTokenUsage(410),
          };
          return response;
        }
        const replacedPt: Playthrough = {
          ...pt,
          turn: 1,
          messages: [
            pt.messages[0],
            makeMessage("msg_a1_new", "assistant", "Older retried", { turn: 1 }),
          ],
        };
        return {
          narrative: "Older retried",
          choices: ["Choice Old"],
          state: replacedPt,
          applied: [],
          rejected: [],
          warnings: [],
          tokenUsage: makeTokenUsage(210),
        };
      },
    );

    const selectHeadSwipeMock = vi.fn<
      NonNullable<PlaythroughStoreDeps["selectHeadSwipe"]>
    >(
      async (_id, _msgId, index) => ({
        state: {
          ...swipedPt,
          headSwipeState: {
            ...swipedPt.headSwipeState!,
            activeIndex: index,
          },
          messages: [
            swipedPt.messages[0],
            swipedPt.messages[1],
            swipedPt.messages[2],
            swipedPt.headSwipeState!.candidates[index].message,
          ],
        },
        choices: swipedPt.headSwipeState!.candidates[index].choices,
      }),
    );

    const getContextUsageMock = vi.fn<PlaythroughStoreDeps["getContextUsage"]>(
      async () => makeTokenUsage(390),
    );

    const store = createPlaythroughStore({
      retryTurnStream: retryTurnStreamMock,
      selectHeadSwipe: selectHeadSwipeMock,
      getContextUsage: getContextUsageMock,
      getPlaythrough: vi.fn(async () => pt),
      saveDraft: vi.fn(async () => ({
        ok: true,
        draftUpdatedAt: "2026-01-01T00:00:00.000Z",
      })),
      listProviderConnections: vi.fn(async () => ({
        activeTextProviderId: "txt_stub",
        activeImageProviderId: "",
        connections: [],
        warnings: [],
      })),
    });

    store.getState().resetTurnState(pt);

    // 1. Retrying head assistant message -> streams non-destructively WITHOUT setting retryTarget modal
    await store.getState().handleRetryRequest(headMsg);
    expect(store.getState().retryTarget).toBeNull();
    expect(retryTurnStreamMock).toHaveBeenCalledWith(
      pt.id,
      headMsg.id,
      expect.any(Boolean),
      expect.any(Function),
      expect.any(AbortSignal),
      "swipe",
    );
    expect(store.getState().playthrough?.headSwipeState?.activeIndex).toBe(1);
    expect(store.getState().choices).toEqual(["Choice B"]);
    expect(store.getState().streamingTurn).toBeNull();
    expect(store.getState().loading).toBe(false);

    // 2. Selecting swipe 0 updates playthrough, choices, and refreshes ContextMeter
    getContextUsageMock.mockClear();
    await store.getState().handleSelectSwipe(headMsg.id, 0);
    expect(selectHeadSwipeMock).toHaveBeenCalledWith(pt.id, headMsg.id, 0);
    expect(store.getState().playthrough?.headSwipeState?.activeIndex).toBe(0);
    expect(store.getState().choices).toEqual(["Choice A"]);
    expect(getContextUsageMock).toHaveBeenCalledWith(pt.id, expect.any(Boolean));

    // 3. Session-epoch fencing: switching playthrough mid-swipe drops stale swipe result
    let resolveDelayed!: (val: { state: Playthrough; choices?: string[] }) => void;
    selectHeadSwipeMock.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveDelayed = res;
        }),
    );
    const inFlightSwipe = store.getState().handleSelectSwipe(headMsg.id, 1);
    const otherPt = makeTwoTurnPlaythrough("play_other");
    store.getState().resetTurnState(otherPt);
    resolveDelayed({ state: swipedPt, choices: ["Stale Choice"] });
    await inFlightSwipe;
    expect(store.getState().playthrough?.id).toBe("play_other");
    expect(store.getState().choices).toEqual([]);

    // 4. Retrying older assistant message sets retryTarget first, then startRetry streams with mode='replace'
    store.getState().resetTurnState(pt);
    await store.getState().handleRetryRequest(olderMsg);
    expect(store.getState().retryTarget?.id).toBe(olderMsg.id);

    await store.getState().startRetry();
    expect(retryTurnStreamMock).toHaveBeenLastCalledWith(
      pt.id,
      olderMsg.id,
      expect.any(Boolean),
      expect.any(Function),
      expect.any(AbortSignal),
      "replace",
    );
    expect(store.getState().playthrough?.turn).toBe(1);
    expect(store.getState().playthrough?.messages).toHaveLength(2);
  });
});
