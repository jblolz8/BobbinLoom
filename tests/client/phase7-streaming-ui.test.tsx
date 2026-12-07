import { act, cleanup, render, screen } from "@testing-library/react";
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

import { GeneratingResponse } from "../../src/client/components/common/ChatMessageCard/ChatMessageCard";
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import { formatDuration } from "../../src/client/engine/displayFormat";
import {
  playthroughStore,
  resetPlaythroughStore,
} from "../../src/client/stores/playthroughStore";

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
  vi.useRealTimers();
  resetPlaythroughStore();
});

describe("Phase 7 streaming UI", () => {
  it("GeneratingResponse: data-streaming-state transitions (waiting -> thinking -> narrative), elapsed interval timer & cleanup, and allowHtml={false} XSS safety", () => {
    vi.useFakeTimers();

    const { container, rerender, unmount } = render(
      <GeneratingResponse showGenerationTime={true} />,
    );

    const waitingBubble = container.querySelector(
      'article[data-streaming-state="waiting"]',
    );
    expect(waitingBubble).not.toBeNull();
    expect(screen.getByText("Generating response…")).toBeInTheDocument();
    expect(screen.getByText("0.0s")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByText("0.5s")).toBeInTheDocument();

    rerender(
      <GeneratingResponse showGenerationTime={true} isThinking={true} />,
    );
    expect(
      container.querySelector('article[data-streaming-state="thinking"]'),
    ).not.toBeNull();
    expect(screen.getByText("Thinking…")).toBeInTheDocument();

    const xssPayload =
      'Safe prose <script>window.__xss=1</script><img src=x onerror="window.__xss=2" />';
    rerender(
      <GeneratingResponse
        showGenerationTime={true}
        isThinking={false}
        streamingNarrative={xssPayload}
      />,
    );

    const narrativeBubble = container.querySelector(
      'article[data-streaming-state="narrative"]',
    );
    expect(narrativeBubble).not.toBeNull();
    expect(container.querySelectorAll("script")).toHaveLength(0);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(narrativeBubble?.textContent).toContain("Safe prose");

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ChatPanel + LiveGeneratingResponse: leaf-only subscription prevents sibling ChatMessageCard re-renders across SSE updates", () => {
    const messages: ChatMessage[] = [
      {
        id: "msg-user-1",
        role: "user",
        content: "I knock on the workshop door.",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "msg-assistant-1",
        role: "assistant",
        content: "A lantern flickers inside.",
        createdAt: "2026-01-01T00:00:02.000Z",
        durationMs: 1400,
      },
    ];
    const pt: Playthrough = {
      ...createInitialPlaythrough("Leaf Isolation Story"),
      messages,
    };

    render(
      <ChatPanel
        {...makeChatPanelProps(pt, {
          loading: true,
          showGenerationTime: true,
        })}
      />,
    );

    const initialFormatCalls = vi.mocked(formatDuration).mock.calls.length;
    expect(initialFormatCalls).toBeGreaterThanOrEqual(1);

    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: pt.id,
          sessionEpoch: 1,
          thinking: true,
          narrative: "",
        },
      });
    });
    expect(screen.getByText("Thinking…")).toBeInTheDocument();

    for (let i = 1; i <= 5; i += 1) {
      act(() => {
        playthroughStore.setState({
          streamingTurn: {
            targetPlaythroughId: pt.id,
            sessionEpoch: 1,
            thinking: false,
            narrative: `Chunk ${i}`,
          },
        });
      });
    }

    expect(screen.getByText("Chunk 5")).toBeInTheDocument();
    expect(vi.mocked(formatDuration).mock.calls.length).toBe(
      initialFormatCalls,
    );
  });

  it("ChatPanel + LiveGeneratingResponse: playthroughId isolation prevents foreign stream leakage", () => {
    const ptActive = createInitialPlaythrough("Active Story");

    const { container } = render(
      <ChatPanel {...makeChatPanelProps(ptActive, { loading: true })} />,
    );

    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: "pt_other",
          sessionEpoch: 1,
          thinking: false,
          narrative: "LEAKED SECRET",
        },
      });
    });

    expect(
      container.querySelector("article[data-streaming-state]"),
    ).toHaveAttribute("data-streaming-state", "waiting");
    expect(screen.queryByText("LEAKED SECRET")).toBeNull();
    expect(screen.getByText("Generating response…")).toBeInTheDocument();

    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: "pt_other",
          sessionEpoch: 1,
          thinking: true,
          narrative: "",
        },
      });
    });

    expect(
      container.querySelector("article[data-streaming-state]"),
    ).toHaveAttribute("data-streaming-state", "waiting");
    expect(screen.queryByText("Thinking…")).toBeNull();
    expect(screen.getByText("Generating response…")).toBeInTheDocument();
  });

  it('ChatPanel + LiveGeneratingResponse: 160px smart auto-scroll boundary in "bottom" mode vs disabled in "start" and "none" modes', () => {
    const pt = createInitialPlaythrough("Smart Scroll Story");

    const { container, rerender } = render(
      <ChatPanel
        {...makeChatPanelProps(pt, {
          loading: true,
          autoScrollBehavior: "bottom",
        })}
      />,
    );

    const el = container.querySelector<HTMLDivElement>(".messages");
    expect(el).not.toBeNull();
    if (!el) {
      throw new Error("Expected .messages scroll container");
    }

    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    Object.defineProperty(el, "clientHeight", {
      configurable: true,
      value: 400,
    });

    // distanceFromBottom = 1000 - 440 - 400 = 160 (exact boundary -> follows)
    el.scrollTop = 440;
    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: pt.id,
          sessionEpoch: 1,
          thinking: false,
          narrative: "Delta 1",
        },
      });
    });
    expect(el.scrollTop).toBe(1000);

    // distanceFromBottom = 1000 - 439 - 400 = 161 (1px past threshold -> paused)
    el.scrollTop = 439;
    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: pt.id,
          sessionEpoch: 1,
          thinking: false,
          narrative: "Delta 1 Delta 2",
        },
      });
    });
    expect(el.scrollTop).toBe(439);

    rerender(
      <ChatPanel
        {...makeChatPanelProps(pt, {
          loading: true,
          autoScrollBehavior: "start",
        })}
      />,
    );
    el.scrollTop = 600;
    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: pt.id,
          sessionEpoch: 1,
          thinking: false,
          narrative: "Delta 3",
        },
      });
    });
    expect(el.scrollTop).toBe(600);

    rerender(
      <ChatPanel
        {...makeChatPanelProps(pt, {
          loading: true,
          autoScrollBehavior: "none",
        })}
      />,
    );
    el.scrollTop = 600;
    act(() => {
      playthroughStore.setState({
        streamingTurn: {
          targetPlaythroughId: pt.id,
          sessionEpoch: 1,
          thinking: false,
          narrative: "Delta 4",
        },
      });
    });
    expect(el.scrollTop).toBe(600);
  });
});
