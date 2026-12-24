import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Playthrough } from "../../src/schemas";
import type {
  ProviderConnection,
  ProviderRegistry,
  TokenUsage,
} from "../../src/client/api";
import { CloseChapterModal } from "../../src/client/components/modals/CloseChapterModal";
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import { JournalCurrentChapterCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalCurrentChapterCard";
import { InfoPanel } from "../../src/client/components/views/PlayView/InfoPanel/InfoPanel";
import * as api from "../../src/client/api";

afterEach(() => {
  vi.restoreAllMocks();
});

function makePlaythrough(messageCount: number, chapterCount = 0): Playthrough {
  const now = "2026-12-19T00:00:00.000Z";
  return {
    schemaVersion: 1,
    id: "pt_test",
    name: "Dockside Mystery",
    branchId: "main",
    turn: Math.ceil(messageCount / 2),
    playerCharacter: {
      name: "Rowan",
      description: "Investigator",
      bodyType: "average",
      appearance: "weathered coat",
      conditions: [],
      flags: [],
      clothing: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    itemCatalog: [],
    worldState: [],
    lorebookIds: [],
    currentChapterStartedAtTurn: 1,
    memoryEvents: [],
    chapters: Array.from({ length: chapterCount }, (_, idx) => ({
      id: `ch_${idx + 1}`,
      name: `Chapter ${idx + 1}`,
      shortDescription: `Summary ${idx + 1}`,
      fullSummary: `Full summary ${idx + 1}`,
      turnRange: { start: idx * 5 + 1, end: (idx + 1) * 5 },
      messageIds: [],
      memoryEventIds: [],
      createdAt: now,
    })),
    storyMetaSummaries: [],
    messages: Array.from({ length: messageCount }, (_, idx) => ({
      id: `msg_${idx + 1}`,
      role: idx % 2 === 0 ? "user" : "assistant",
      content: `Message content #${idx + 1} with enough narrative detail.`,
      createdAt: now,
      turn: Math.floor(idx / 2) + 1,
    })),
    createdAt: now,
    updatedAt: now,
  };
}

function makeUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return {
    estimated: 12000,
    contextWindow: 32768,
    reserveOutputTokens: 4096,
    calibration: 1.5,
    breakdown: {
      modules: 2000,
      outputFormat: 2000,
      lorebook: 1000,
      storySoFar: 500,
      stateSummary: 1500,
      chatHistory: 4500,
      memoryEvents: 300,
      lorebookDepth: 100,
      userInput: 100,
    },
    ...overrides,
  };
}

const REGISTRY: ProviderRegistry = {
  activeTextProviderId: "conn_story",
  activeImageProviderId: "",
  chapterTextProviderId: "conn_chapter",
  taskProviders: { chapter: "conn_chapter" },
  warnings: [],
  connections: [
    {
      id: "conn_story",
      label: "Story Model",
      kind: "text",
      baseUrl: "http://127.0.0.1:4000/v1",
      model: "story-v1",
      temperature: 0.7,
      contextWindow: 32768,
      maxTokens: 4096,
      hasApiKey: false,
      apiKeyMasked: null,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
    {
      id: "conn_chapter",
      label: "Chapter Model",
      kind: "text",
      baseUrl: "http://127.0.0.1:4000/v1",
      model: "chapter-v1",
      temperature: 0.7,
      contextWindow: 65536,
      maxTokens: 2048,
      hasApiKey: false,
      apiKeyMasked: null,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
  ],
};

describe("JournalCurrentChapterCard, InfoPanel, and CloseChapterModal", () => {
  it("renders unified calibrated dropped tokens, singular grammar, and cause-aware verdict in JournalCurrentChapterCard", () => {
    const { rerender } = render(
      <JournalCurrentChapterCard
        playthrough={makePlaythrough(10)}
        tokenUsage={makeUsage({
          droppedHistoryMessages: 1,
          droppedHistoryChars: 1200,
          droppedHistoryTokens: 460,
        })}
        providerRegistry={REGISTRY}
        onPlaythroughChange={vi.fn()}
        onCloseChapterComplete={vi.fn()}
      />,
    );

    expect(screen.getByTestId("chapter-coverage-strip")).toHaveTextContent(
      "9 of 10 messages in active prompt",
    );
    expect(screen.getByTestId("chapter-coverage-strip")).toHaveTextContent(
      "1 outside (~460 tok)",
    );
    expect(
      screen.getByText(/1 earlier message \(~460 tok\) is outside/i),
    ).toBeInTheDocument();

    // < 6 messages gate suppresses close advice and keeps button disabled
    rerender(
      <JournalCurrentChapterCard
        playthrough={makePlaythrough(4)}
        tokenUsage={makeUsage({
          droppedHistoryMessages: 2,
          droppedHistoryTokens: 1300,
        })}
        providerRegistry={REGISTRY}
        onPlaythroughChange={vi.fn()}
        onCloseChapterComplete={vi.fn()}
      />,
    );
    expect(screen.getByText(/unlocks at 6 messages/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Close Chapter/i })).toBeDisabled();
  });

  it("switches InfoPanel to Journal on journalFocusNonce bump and shows warning dot", () => {
    vi.spyOn(api, "getViewPreferences").mockResolvedValue({});
    vi.spyOn(api, "listProviderConnections").mockResolvedValue(REGISTRY);
    vi.spyOn(api, "listPresets").mockResolvedValue([]);
    vi.spyOn(api, "listLorebooks").mockResolvedValue([]);

    const { rerender } = render(
      <InfoPanel
        playthrough={makePlaythrough(10)}
        tokenUsage={makeUsage({
          droppedHistoryMessages: 3,
          droppedHistoryTokens: 1500,
        })}
        journalFocusNonce={0}
        actionLoading={false}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onRevertToChapter={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    expect(screen.getByTestId("journal-tab-warning-dot")).toBeInTheDocument();

    rerender(
      <InfoPanel
        playthrough={makePlaythrough(10)}
        tokenUsage={makeUsage({
          droppedHistoryMessages: 3,
          droppedHistoryTokens: 1500,
        })}
        journalFocusNonce={1}
        actionLoading={false}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onRevertToChapter={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    expect(screen.getByText("Chapter 1")).toBeInTheDocument();
    expect(screen.getByText(/3 outside prompt/i)).toBeInTheDocument();
  });

  it("2-tab Journal: journalFocusNonce & warning-reselect jump from Setup back to Story and never replay pulse on playthrough switch", async () => {
    vi.spyOn(api, "getViewPreferences").mockResolvedValue({});
    vi.spyOn(api, "listProviderConnections").mockResolvedValue(REGISTRY);
    vi.spyOn(api, "listPresets").mockResolvedValue([]);
    vi.spyOn(api, "getPromptConfig").mockResolvedValue({
      activePresetId: "default",
      promptConfig: { modules: { turn: [] }, regexScripts: [] },
    } as Awaited<ReturnType<typeof api.getPromptConfig>>);
    vi.spyOn(api, "listLorebooks").mockResolvedValue([]);

    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const ptA = makePlaythrough(10);
    const ptB = { ...makePlaythrough(10), id: "pt_other", name: "Other Run" };
    const warnUsage = makeUsage({
      droppedHistoryMessages: 3,
      droppedHistoryTokens: 1500,
    });

    const { rerender } = render(
      <InfoPanel
        playthrough={ptA}
        tokenUsage={warnUsage}
        journalFocusNonce={0}
        actionLoading={false}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onRevertToChapter={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    // 1. Open Journal -> Setup sub-tab, then re-select Journal parent tab (with warning dot) -> jumps back to Story & scrolls
    fireEvent.click(screen.getByRole("tab", { name: /Journal/i }));
    fireEvent.click(screen.getByRole("tab", { name: /^Setup$/i }));
    expect(screen.getByRole("tab", { name: /^Setup$/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    scrollSpy.mockClear();
    fireEvent.click(screen.getByRole("tab", { name: /Journal/i }));

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /^Story/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(scrollSpy).toHaveBeenCalled();
    });

    // 2. Switch to Setup, bump journalFocusNonce -> switches back to Story
    fireEvent.click(screen.getByRole("tab", { name: /^Setup$/i }));
    expect(screen.getByRole("tab", { name: /^Setup$/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    scrollSpy.mockClear();
    rerender(
      <InfoPanel
        playthrough={ptA}
        tokenUsage={warnUsage}
        journalFocusNonce={1}
        actionLoading={false}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onRevertToChapter={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /^Story/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(scrollSpy).toHaveBeenCalled();
    });

    // 3. Switch playthrough.id while journalFocusNonce stays 1 -> must NOT replay scroll/pulse
    scrollSpy.mockClear();
    rerender(
      <InfoPanel
        playthrough={ptB}
        tokenUsage={warnUsage}
        journalFocusNonce={1}
        actionLoading={false}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onRevertToChapter={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it("CloseChapterModal reuses passed providerRegistry without duplicate fetch and shows Earlier Story compaction pre-flight", () => {
    vi.spyOn(api, "getChapterOpeningMode").mockResolvedValue({
      chapterOpeningMode: "continuation",
    });
    const listSpy = vi.spyOn(api, "listProviderConnections");
    const onConfirm = vi.fn();

    render(
      <CloseChapterModal
        visibleMessageCount={12}
        visibleChars={16800}
        playthroughTextProviderId="conn_story"
        storyCalibration={2.5}
        isLoading={false}
        providerRegistry={REGISTRY}
        providersLoaded
        willCompact
        uncompactedChapterCount={3}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );

    expect(listSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/Earlier Story compaction:/i)).toBeInTheDocument();
    // Chapter summarizer (`conn_chapter`, 65536 ctx, 2048 max -> 62976 ceiling) differs
    // from story connection (`conn_story`), so storyCalibration 2.5 MUST NOT leak (16800/4 = 4.2k)!
    expect(screen.getByText(/~4\.2k \/ 63\.0k tok/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Confirm & Close/i }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        openingMode: "continuation",
        providerId: "conn_chapter",
      }),
    );
  });
});

function makeHorizonPlaythrough(): Playthrough {
  const now = "2026-12-19T00:00:00.000Z";
  return {
    ...makePlaythrough(0, 1),
    turn: 3,
    chapters: [
      {
        id: "ch_1",
        name: "Chapter 1",
        shortDescription: "Archived opening",
        fullSummary: "Summary of chapter 1",
        turnRange: { start: 1, end: 1 },
        messageIds: ["arch_1", "arch_2"],
        memoryEventIds: [],
        createdAt: now,
      },
    ],
    messages: [
      {
        id: "arch_1",
        role: "user",
        content: "Archived user line.",
        createdAt: now,
        turn: 1,
        hidden: true,
        chapterId: "ch_1",
      },
      {
        id: "arch_2",
        role: "assistant",
        content: "Archived assistant line.",
        createdAt: now,
        turn: 1,
        hidden: true,
        chapterId: "ch_1",
      },
      {
        id: "sys_hidden",
        role: "system",
        content: "Hidden synthetic note.",
        createdAt: now,
        turn: 2,
        hidden: true,
      },
      {
        id: "msg_1",
        role: "user",
        content: "Visible message 1.",
        createdAt: now,
        turn: 2,
      },
      {
        id: "msg_2",
        role: "assistant",
        content: "Visible message 2.",
        createdAt: now,
        turn: 2,
      },
      {
        id: "msg_3",
        role: "user",
        content: "Visible message 3.",
        createdAt: now,
        turn: 3,
      },
      {
        id: "msg_4",
        role: "assistant",
        content: "Visible message 4.",
        createdAt: now,
        turn: 3,
      },
    ],
  };
}

function makeChatPanelProps(
  overrides: Partial<ChatPanelProps> = {},
): ChatPanelProps {
  return {
    playthrough: makeHorizonPlaythrough(),
    onSend: vi.fn(),
    loading: false,
    actionLoading: false,
    choices: [],
    choicesEnabled: false,
    showDebug: false,
    showContextUsage: false,
    canContinue: true,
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

function makeTextConnection(
  id: string,
  label: string,
  model: string,
  contextWindow: number,
  maxTokens: number,
): ProviderConnection {
  const now = "2026-12-19T00:00:00.000Z";
  return {
    id,
    label,
    kind: "text",
    baseUrl: "http://127.0.0.1:4000/v1",
    model,
    temperature: 0.7,
    contextWindow,
    maxTokens,
    hasApiKey: false,
    apiKeyMasked: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("ChatPanel memory horizon and CloseChapterModal provider selection", () => {
  const protoCleanups: Array<() => void> = [];

  beforeAll(() => {
    const patchIfMissing = <
      K extends
        | "scrollIntoView"
        | "hasPointerCapture"
        | "releasePointerCapture",
    >(
      method: K,
      fallback: HTMLElement[K],
    ) => {
      if (typeof HTMLElement.prototype[method] === "function") return;
      const hadOwn = Object.hasOwn(
        HTMLElement.prototype,
        method,
      );
      const prevDescriptor = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        method,
      );
      Object.defineProperty(HTMLElement.prototype, method, {
        configurable: true,
        writable: true,
        value: fallback,
      });
      protoCleanups.push(() => {
        if (hadOwn && prevDescriptor) {
          Object.defineProperty(HTMLElement.prototype, method, prevDescriptor);
        } else {
          Reflect.deleteProperty(HTMLElement.prototype, method);
        }
      });
    };

    patchIfMissing("scrollIntoView", () => {});
    patchIfMissing("hasPointerCapture", () => false);
    patchIfMissing("releasePointerCapture", () => {});
  });

  afterAll(() => {
    for (const restore of protoCleanups.splice(0).reverse()) {
      restore();
    }
  });

  it("ChatPanel_MemoryHorizon_MatchesDropBoundsHiddenFilterAndArchiveSuppression", () => {
    // Arrange
    const playthrough = makeHorizonPlaythrough();
    const onJumpToCurrentChapter = vi.fn();
    const { container, rerender } = render(
      <ChatPanel
        {...makeChatPanelProps({
          playthrough,
          onJumpToCurrentChapter,
          tokenUsage: makeUsage({ droppedHistoryMessages: 0 }),
        })}
      />,
    );

    // Act & Assert: non-positive, fractional < 1, NaN, and Infinity hide the horizon
    const suppressedValues: Array<number | undefined> = [
      0,
      undefined,
      -2,
      0.9,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ];
    for (const droppedHistoryMessages of suppressedValues) {
      rerender(
        <ChatPanel
          {...makeChatPanelProps({
            playthrough,
            onJumpToCurrentChapter,
            tokenUsage: makeUsage({ droppedHistoryMessages }),
          })}
        />,
      );
      expect(screen.queryByTestId("memory-horizon-divider")).toBeNull();
      expect(
        container.querySelectorAll(".message-outside-context"),
      ).toHaveLength(0);
    }

    // Act & Assert: singular boundary (1 dropped visible message, hidden msgs excluded)
    rerender(
      <ChatPanel
        {...makeChatPanelProps({
          playthrough,
          onJumpToCurrentChapter,
          tokenUsage: makeUsage({ droppedHistoryMessages: 1 }),
        })}
      />,
    );
    const singleDivider = screen.getByTestId("memory-horizon-divider");
    const msg1 = container.querySelector("#message-msg_1");
    const msg2 = container.querySelector("#message-msg_2");
    const msg3 = container.querySelector("#message-msg_3");
    const msg4 = container.querySelector("#message-msg_4");
    expect(msg1).not.toBeNull();
    expect(msg2).not.toBeNull();
    expect(msg3).not.toBeNull();
    expect(msg4).not.toBeNull();
    expect(singleDivider.previousElementSibling).toBe(msg1);
    expect(singleDivider.nextElementSibling).toBe(msg2);
    expect(msg1).toHaveClass("message-outside-context");
    expect(msg2).not.toHaveClass("message-outside-context");
    expect(msg3).not.toHaveClass("message-outside-context");
    expect(msg4).not.toHaveClass("message-outside-context");
    expect(
      container.querySelectorAll(".message-outside-context"),
    ).toHaveLength(1);
    const singlePill = singleDivider.querySelector(".messages-horizon-pill");
    expect(singlePill).not.toBeNull();
    expect(singlePill?.tagName).toBe("BUTTON");
    expect(singlePill).toHaveTextContent(
      /^Above: outside next prompt \(est\.\) · 1 msg$/,
    );
    fireEvent.click(singlePill!);
    expect(onJumpToCurrentChapter).toHaveBeenCalledTimes(1);

    // Act & Assert: plural + Math.floor(2.9) -> 2, rendered as <span> without callback
    rerender(
      <ChatPanel
        {...makeChatPanelProps({
          playthrough,
          onJumpToCurrentChapter: undefined,
          tokenUsage: makeUsage({ droppedHistoryMessages: 2.9 }),
        })}
      />,
    );
    const pluralDivider = screen.getByTestId("memory-horizon-divider");
    expect(pluralDivider.previousElementSibling).toBe(
      container.querySelector("#message-msg_2"),
    );
    expect(pluralDivider.nextElementSibling).toBe(
      container.querySelector("#message-msg_3"),
    );
    expect(container.querySelector("#message-msg_1")).toHaveClass(
      "message-outside-context",
    );
    expect(container.querySelector("#message-msg_2")).toHaveClass(
      "message-outside-context",
    );
    expect(container.querySelector("#message-msg_3")).not.toHaveClass(
      "message-outside-context",
    );
    expect(container.querySelector("#message-msg_4")).not.toHaveClass(
      "message-outside-context",
    );
    expect(
      container.querySelectorAll(".message-outside-context"),
    ).toHaveLength(2);
    const pluralPill = pluralDivider.querySelector(".messages-horizon-pill");
    expect(pluralPill).not.toBeNull();
    expect(pluralPill?.tagName).toBe("SPAN");
    expect(pluralPill).toHaveTextContent(
      /^Above: outside next prompt \(est\.\) · 2 msgs$/,
    );

    // Act & Assert: archive view suppresses horizon and dimming on archived messages
    rerender(
      <ChatPanel
        {...makeChatPanelProps({
          playthrough,
          viewingChapterId: "ch_1",
          onJumpToCurrentChapter,
          tokenUsage: makeUsage({ droppedHistoryMessages: 2 }),
        })}
      />,
    );
    expect(screen.queryByTestId("memory-horizon-divider")).toBeNull();
    expect(
      container.querySelectorAll(".message-outside-context"),
    ).toHaveLength(0);
    const arch1 = container.querySelector("#message-arch_1");
    const arch2 = container.querySelector("#message-arch_2");
    expect(arch1).not.toBeNull();
    expect(arch2).not.toBeNull();
    expect(arch1).not.toHaveClass("message-outside-context");
    expect(arch2).not.toHaveClass("message-outside-context");

    // Act & Assert: live view with dropped === visible (4) and dropped > visible (10)
    for (const droppedHistoryMessages of [4, 10]) {
      rerender(
        <ChatPanel
          {...makeChatPanelProps({
            playthrough,
            viewingChapterId: null,
            onJumpToCurrentChapter,
            tokenUsage: makeUsage({ droppedHistoryMessages }),
          })}
        />,
      );
      expect(screen.queryByTestId("memory-horizon-divider")).toBeNull();
      expect(
        container.querySelectorAll(".message-outside-context"),
      ).toHaveLength(0);
    }
  });

  it("CloseChapterModal_LiveProviderSwitch_UpdatesCalibrationIsolationAndGuardsDirtySelection", async () => {
    // Arrange
    const getOpeningModeSpy = vi
      .spyOn(api, "getChapterOpeningMode")
      .mockResolvedValue({ chapterOpeningMode: "continuation" });
    const regV1: ProviderRegistry = {
      activeTextProviderId: "conn_active",
      activeImageProviderId: "",
      taskProviders: { chapter: "conn_chapter" },
      warnings: [],
      connections: [
        makeTextConnection("conn_active", "Active Model", "active-v1", 8192, 1024),
        makeTextConnection("conn_story", "Story Model", "story-v1", 32768, 4096),
        makeTextConnection("conn_mirror", "Mirror Story", "story-v1", 32768, 4096),
        makeTextConnection("conn_chapter", "Chapter Model", "chapter-v1", 65536, 2048),
      ],
    };
    const regV2: ProviderRegistry = {
      ...regV1,
      taskProviders: { chapter: "conn_chapter" },
      connections: [
        makeTextConnection("conn_active", "Active Model", "active-v1", 8192, 1024),
        makeTextConnection("conn_story", "Story Model", "story-v1", 14000, 4096),
        makeTextConnection("conn_mirror", "Mirror Story", "story-v1", 32768, 4096),
        makeTextConnection("conn_chapter", "Chapter Model", "chapter-v1", 65536, 2048),
      ],
    };
    const setChapterSpy = vi
      .spyOn(api, "setChapterTextProvider")
      .mockResolvedValue(regV1);
    const onConfirm = vi.fn();

    const { rerender } = render(
      <CloseChapterModal
        visibleMessageCount={12}
        visibleChars={16800}
        playthroughTextProviderId="conn_story"
        storyCalibration={2.5}
        providerRegistry={regV1}
        providersLoaded
        isLoading={false}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );

    await waitFor(() => expect(getOpeningModeSpy).toHaveBeenCalledTimes(1));

    // 1. Initial (`conn_chapter`): uncalibrated 4.2k / 63.0k ceiling
    expect(screen.getByText(/~4\.2k \/ 63\.0k tok/i)).toBeInTheDocument();

    // 2. Switch to `conn_story`: calibration 2.5 engages (10.5k / 28.2k)
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Text provider" }), {
      key: "ArrowDown",
    });
    fireEvent.click(
      await screen.findByRole("option", { name: "Story Model — story-v1" }),
    );
    expect(setChapterSpy).toHaveBeenCalledWith("conn_story");
    const storyPreflight = await screen.findByText(/~10\.5k \/ 28\.2k tok/i);
    expect(storyPreflight).not.toHaveClass("text-warning");

    // 3. Stale registry refresh keeps dirty `conn_story` selection and flags tight ceiling
    rerender(
      <CloseChapterModal
        visibleMessageCount={12}
        visibleChars={16800}
        playthroughTextProviderId="conn_story"
        storyCalibration={2.5}
        providerRegistry={regV2}
        providersLoaded
        isLoading={false}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Text provider" }),
    ).toHaveTextContent("Story Model — story-v1");
    const tightPreflight = await screen.findByText(/~10\.5k \/ 9\.4k tok/i);
    expect(tightPreflight).toHaveClass("text-warning");

    // 4. Switch to `conn_mirror` (same model, different id): calibration resets to 1
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Text provider" }), {
      key: "ArrowDown",
    });
    fireEvent.click(
      await screen.findByRole("option", { name: "Mirror Story — story-v1" }),
    );
    expect(setChapterSpy).toHaveBeenLastCalledWith("conn_mirror");
    expect(setChapterSpy).toHaveBeenCalledTimes(2);
    const mirrorPreflight = await screen.findByText(/~4\.2k \/ 28\.2k tok/i);
    expect(mirrorPreflight).not.toHaveClass("text-warning");

    // 5. Confirm passes the newly selected `conn_mirror` providerId
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Close/i }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        openingMode: "continuation",
        providerId: "conn_mirror",
      }),
    );
  });

  it("CloseChapterModal_EmptyOverrideSelectionWithPinnedStoryProvider_MatchesServerContract", async () => {
    // Arrange
    const getOpeningModeSpy = vi
      .spyOn(api, "getChapterOpeningMode")
      .mockResolvedValue({ chapterOpeningMode: "continuation" });
    const registry: ProviderRegistry = {
      activeTextProviderId: "conn_active",
      activeImageProviderId: "",
      taskProviders: { chapter: null },
      warnings: [],
      connections: [
        makeTextConnection("conn_active", "Active Model", "active-v1", 8192, 1024),
        makeTextConnection("conn_story", "Story Model", "story-v1", 32768, 4096),
      ],
    };

    // Act
    const { rerender } = render(
      <CloseChapterModal
        visibleMessageCount={12}
        visibleChars={16800}
        playthroughTextProviderId="conn_story"
        storyCalibration={2.5}
        providerRegistry={registry}
        providersLoaded
        isLoading={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await waitFor(() => expect(getOpeningModeSpy).toHaveBeenCalledTimes(1));

    // Assert: empty chapter override falls back to pinned story provider (`conn_story`),
    // matching JournalChaptersCard and server `resolvePlaythroughTaskConn`, and uses
    // the clarified "Story / Active connection" label when a valid story pin exists.
    expect(screen.getByText(/~10\.5k \/ 28\.2k tok/i)).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Text provider" }),
    ).toHaveTextContent("Story / Active connection");

    // When unpinned or pointing at a deleted connection, label reverts to "Active connection".
    rerender(
      <CloseChapterModal
        visibleMessageCount={12}
        visibleChars={16800}
        playthroughTextProviderId={undefined}
        storyCalibration={2.5}
        providerRegistry={registry}
        providersLoaded
        isLoading={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Text provider" }),
    ).toHaveTextContent("Active connection");

    rerender(
      <CloseChapterModal
        visibleMessageCount={12}
        visibleChars={16800}
        playthroughTextProviderId="conn_deleted"
        storyCalibration={2.5}
        providerRegistry={registry}
        providersLoaded
        isLoading={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Text provider" }),
    ).toHaveTextContent("Active connection");
  });
});
