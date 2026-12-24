import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, Playthrough } from "../../src/schemas";
import * as api from "../../src/client/api";
import type { ProviderRegistry, TokenUsage } from "../../src/client/api";
import { InfoPanel } from "../../src/client/components/views/PlayView/InfoPanel/InfoPanel";
import { JournalCurrentChapterCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalCurrentChapterCard";
import { JournalTab } from "../../src/client/components/views/PlayView/InfoPanel/JournalTab";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

// Mock leaf API modules before store/component evaluation so module-load-time
// references (e.g. preferencesStore's DEFAULT_DEPS.getViewPreferences and
// CharsTab's direct api/providers import) all share the same spy instances.
vi.mock("../../src/client/api/settings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/settings")>();
  return {
    ...actual,
    getViewPreferences: vi.fn(),
  };
});

vi.mock("../../src/client/api/providers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/providers")>();
  return {
    ...actual,
    listProviderConnections: vi.fn(),
    listPresets: vi.fn(),
    getPromptConfig: vi.fn(),
  };
});

vi.mock("../../src/client/api/lorebooks", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/lorebooks")>();
  return {
    ...actual,
    listLorebooks: vi.fn(),
  };
});

vi.mock("../../src/client/api/characters", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/characters")>();
  return {
    ...actual,
    listCharacters: vi.fn(),
  };
});

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

const MINIMAL_REGISTRY: ProviderRegistry = {
  activeTextProviderId: "prov-1",
  activeImageProviderId: "",
  connections: [
    {
      id: "prov-1",
      kind: "text",
      label: "Primary Text",
      baseUrl: "http://localhost:1234/v1",
      model: "test-model",
      temperature: 0.7,
      maxTokens: 1024,
      contextWindow: 8192,
      hasApiKey: true,
      apiKeyMasked: "sk-...1234",
    },
  ],
  warnings: [],
};

function makeMessage(
  id: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role: overrides.role ?? "user",
    content: overrides.content ?? `Message ${id}`,
    createdAt: TIMESTAMP,
    ...overrides,
  };
}

function makePlaythrough(
  id: string,
  overrides: Partial<Playthrough> = {},
): Playthrough {
  return {
    schemaVersion: 2,
    id,
    name: `Playthrough ${id}`,
    branchId: "main",
    turn: 4,
    worldState: [],
    playerCharacter: {
      name: "Rowan",
      description: "Traveler",
      bodyType: "average",
      appearance: "Weathered cloak",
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
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    ...overrides,
  };
}

function makeTokenUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return {
    estimated: 5000,
    contextWindow: 8192,
    reserveOutputTokens: 1024,
    droppedHistoryMessages: 2,
    droppedHistoryChars: 400,
    breakdown: {
      modules: 500,
      outputFormat: 200,
      lorebook: 300,
      storySoFar: 400,
      stateSummary: 200,
      chatHistory: 3200,
      memoryEvents: 100,
      lorebookDepth: 0,
      userInput: 100,
    },
    ...overrides,
  };
}

function makeSharedHandlers() {
  return {
    onPlaythroughChange: vi.fn(),
    onViewChapter: vi.fn(),
    onCloseChapterComplete: vi.fn(),
    onRevertToChapter: vi.fn(),
    onResummarizeChapter: vi.fn(),
    resummarizingChapterId: null,
    onStartNewWithSameScenario: vi.fn(),
  };
}

function makeCardHandlers() {
  return {
    onPlaythroughChange: vi.fn(),
    onCloseChapterComplete: vi.fn(),
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  await act(async () => {
    for (let i = 0; i < ticks; i += 1) {
      await Promise.resolve();
    }
  });
}

type RafAndScrollHarness = {
  activeRafs: Map<number, FrameRequestCallback>;
  scrollIntoView: ReturnType<typeof vi.fn>;
  requestAnimationFrameMock: ReturnType<typeof vi.fn>;
  cancelAnimationFrameMock: ReturnType<typeof vi.fn>;
  flushRaf: () => void;
  restore: () => void;
};

function installRafAndScrollHarness(): RafAndScrollHarness {
  const originalScrollDescriptor = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );
  const originalRafDescriptor = Object.getOwnPropertyDescriptor(
    window,
    "requestAnimationFrame",
  );
  const originalCancelRafDescriptor = Object.getOwnPropertyDescriptor(
    window,
    "cancelAnimationFrame",
  );

  const activeRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  });

  const requestAnimationFrameMock = vi.fn((cb: FrameRequestCallback) => {
    const id = nextRafId;
    nextRafId += 1;
    activeRafs.set(id, cb);
    return id;
  });

  const cancelAnimationFrameMock = vi.fn((id: number) => {
    activeRafs.delete(id);
  });

  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: requestAnimationFrameMock,
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: cancelAnimationFrameMock,
  });

  const flushRaf = () => {
    const callbacks = Array.from(activeRafs.values());
    activeRafs.clear();
    act(() => {
      for (const cb of callbacks) {
        cb(0);
      }
    });
  };

  const restore = () => {
    activeRafs.clear();
    if (originalScrollDescriptor) {
      Object.defineProperty(
        Element.prototype,
        "scrollIntoView",
        originalScrollDescriptor,
      );
    } else {
      delete (Element.prototype as { scrollIntoView?: unknown })
        .scrollIntoView;
    }
    if (originalRafDescriptor) {
      Object.defineProperty(
        window,
        "requestAnimationFrame",
        originalRafDescriptor,
      );
    } else {
      delete (window as { requestAnimationFrame?: unknown })
        .requestAnimationFrame;
    }
    if (originalCancelRafDescriptor) {
      Object.defineProperty(
        window,
        "cancelAnimationFrame",
        originalCancelRafDescriptor,
      );
    } else {
      delete (window as { cancelAnimationFrame?: unknown })
        .cancelAnimationFrame;
    }
  };

  return {
    activeRafs,
    scrollIntoView,
    requestAnimationFrameMock,
    cancelAnimationFrameMock,
    flushRaf,
    restore,
  };
}

function getCurrentChapterWrapper(): HTMLElement {
  const wrapper = screen.getByText("Chapter 1").closest(".rounded-lg");
  expect(wrapper).not.toBeNull();
  return wrapper as HTMLElement;
}

describe("Journal focus and deferred metadata loading", () => {
  let harness: RafAndScrollHarness | null = null;

  beforeEach(() => {
    resetPreferencesStore();
    vi.mocked(api.listProviderConnections)
      .mockReset()
      .mockResolvedValue(MINIMAL_REGISTRY);
    vi.mocked(api.listPresets).mockReset().mockResolvedValue([]);
    vi.mocked(api.getPromptConfig).mockReset().mockResolvedValue({
      activePresetId: "default",
      promptConfig: { modules: { turn: [] }, regexScripts: [] } as never,
    });
    vi.mocked(api.listLorebooks).mockReset().mockResolvedValue([]);
    vi.mocked(api.getViewPreferences).mockReset().mockResolvedValue({});
    vi.mocked(api.listCharacters).mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    harness?.restore();
    harness = null;
    resetPreferencesStore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("JournalTab_DeferredMount_SkipsAllFiveMetadataFetchesUntilPanelActive", async () => {
    // Arrange
    const ptA = makePlaythrough("pt-a");
    const handlers = makeSharedHandlers();

    const { rerender } = render(
      <JournalTab
        playthrough={ptA}
        isPanelActive={false}
        actionLoading={false}
        {...handlers}
      />,
    );

    // Act: bump all three revision counters while inactive
    await act(async () => {
      for (let i = 0; i < 3; i += 1) {
        preferencesStore.getState().bumpProvidersRevision();
        preferencesStore.getState().bumpPresetsRevision();
        preferencesStore.getState().bumpLorebooksRevision();
      }
      await Promise.resolve();
    });

    // Assert: zero requests and store still unhydrated
    expect(api.listProviderConnections).toHaveBeenCalledTimes(0);
    expect(api.listPresets).toHaveBeenCalledTimes(0);
    expect(api.getPromptConfig).toHaveBeenCalledTimes(0);
    expect(api.listLorebooks).toHaveBeenCalledTimes(0);
    expect(api.getViewPreferences).toHaveBeenCalledTimes(0);
    expect(preferencesStore.getState().hydrated).toBe(false);

    // Act: activate Journal panel and settle promises
    rerender(
      <JournalTab
        playthrough={ptA}
        isPanelActive={true}
        actionLoading={false}
        {...handlers}
      />,
    );
    await flushMicrotasks();

    // Assert: exact 0 -> 1 transition across all 5 endpoints
    expect(api.listProviderConnections).toHaveBeenCalledTimes(1);
    expect(api.listPresets).toHaveBeenCalledTimes(1);
    expect(api.getPromptConfig).toHaveBeenCalledTimes(1);
    expect(api.listLorebooks).toHaveBeenCalledTimes(1);
    expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
    expect(preferencesStore.getState().hydrated).toBe(true);
  });

  it("InfoPanel_PlaythroughRoundTripAndDeferredOpen_NeverReplaysStaleFocusOrRefetches", async () => {
    // Arrange
    vi.useFakeTimers();
    harness = installRafAndScrollHarness();
    const ptA = makePlaythrough("pt-a");
    const ptB = makePlaythrough("pt-b");
    const warnUsage = makeTokenUsage({ droppedHistoryMessages: 2 });
    const handlers = makeSharedHandlers();

    const { rerender } = render(
      <InfoPanel
        playthrough={ptA}
        tokenUsage={warnUsage}
        journalFocusNonce={0}
        actionLoading={false}
        {...handlers}
      />,
    );
    await flushMicrotasks();

    // Assert: Journal metadata deferred while on Player tab
    expect(api.listPresets).toHaveBeenCalledTimes(0);
    expect(api.getPromptConfig).toHaveBeenCalledTimes(0);
    expect(api.listLorebooks).toHaveBeenCalledTimes(0);
    expect(preferencesStore.getState().hydrated).toBe(false);

    const baselineProviderCalls = vi.mocked(api.listProviderConnections).mock
      .calls.length;
    const baselinePrefsCalls = vi.mocked(api.getViewPreferences).mock.calls
      .length;

    // Act: open Journal tab for the first time
    fireEvent.click(screen.getByRole("tab", { name: /^Journal/i }));
    await flushMicrotasks();

    // Assert: Journal metadata loads exactly once and providers increments by +1
    expect(api.listPresets).toHaveBeenCalledTimes(1);
    expect(api.getPromptConfig).toHaveBeenCalledTimes(1);
    expect(api.listLorebooks).toHaveBeenCalledTimes(1);
    expect(preferencesStore.getState().hydrated).toBe(true);
    expect(api.listProviderConnections).toHaveBeenCalledTimes(
      baselineProviderCalls + 1,
    );
    const afterOpenPrefsCalls = vi.mocked(api.getViewPreferences).mock.calls
      .length;
    expect(afterOpenPrefsCalls).toBe(baselinePrefsCalls + 1);

    // Act: cycle Setup -> Story -> Player -> Journal
    fireEvent.click(screen.getByRole("tab", { name: /^Setup/i }));
    fireEvent.click(screen.getByRole("tab", { name: /^Story/i }));
    fireEvent.click(screen.getByRole("tab", { name: "Player" }));
    fireEvent.click(screen.getByRole("tab", { name: /^Journal/i }));
    await flushMicrotasks();

    // Assert: none of the 5 endpoints refetched during tab cycling
    expect(api.listProviderConnections).toHaveBeenCalledTimes(
      baselineProviderCalls + 1,
    );
    expect(api.listPresets).toHaveBeenCalledTimes(1);
    expect(api.getPromptConfig).toHaveBeenCalledTimes(1);
    expect(api.listLorebooks).toHaveBeenCalledTimes(1);
    expect(api.getViewPreferences).toHaveBeenCalledTimes(afterOpenPrefsCalls);

    // Act: switch to Setup, clear prior tab-open focus pulse, then bump journalFocusNonce=1
    fireEvent.click(screen.getByRole("tab", { name: /^Setup/i }));
    expect(screen.getByRole("tab", { name: /^Setup/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    harness.flushRaf();
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    harness.scrollIntoView.mockClear();

    rerender(
      <InfoPanel
        playthrough={ptA}
        tokenUsage={warnUsage}
        journalFocusNonce={1}
        actionLoading={false}
        {...handlers}
      />,
    );
    harness.flushRaf();
    await flushMicrotasks();

    // Assert: jumps back to Story and scrolls once
    expect(screen.getByRole("tab", { name: /^Story/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(1);

    // Reset spy and let highlight timer expire before round-trip switching
    harness.scrollIntoView.mockClear();
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.getByText("Chapter 1").closest(".ring-2")).toBeNull();

    // Act: A -> B (same nonce), B -> A (same nonce), A -> B (nonce bump), B -> A (same nonce)
    const switches: Array<{ pt: Playthrough; nonce: number }> = [
      { pt: ptB, nonce: 1 },
      { pt: ptA, nonce: 1 },
      { pt: ptB, nonce: 2 },
      { pt: ptA, nonce: 2 },
    ];
    for (const step of switches) {
      rerender(
        <InfoPanel
          playthrough={step.pt}
          tokenUsage={warnUsage}
          journalFocusNonce={step.nonce}
          actionLoading={false}
          {...handlers}
        />,
      );
      harness.flushRaf();
      await flushMicrotasks();
      expect(harness.scrollIntoView).toHaveBeenCalledTimes(0);
      expect(screen.getByText("Chapter 1").closest(".ring-2")).toBeNull();
    }

    // Act: fresh nonce bump while staying on ptA
    rerender(
      <InfoPanel
        playthrough={ptA}
        tokenUsage={warnUsage}
        journalFocusNonce={3}
        actionLoading={false}
        {...handlers}
      />,
    );
    harness.flushRaf();
    await flushMicrotasks();

    // Assert: fresh focus fires exactly once with active warning ring
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(1);
    const wrapper = getCurrentChapterWrapper();
    expect(wrapper).toHaveClass("ring-2");
    expect(wrapper).toHaveClass("ring-warning/60");
  });

  it("JournalCurrentChapterCard_FocusHighlight1100msAndEarlySubTabSwitch_CleansUpTimerAndRaf", () => {
    // Arrange
    vi.useFakeTimers();
    harness = installRafAndScrollHarness();
    const ptA = makePlaythrough("pt-a");
    const handlers = makeCardHandlers();

    const { rerender } = render(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={0}
        isSubTabActive={true}
        {...handlers}
      />,
    );

    // Assert: seq 0 and negative seq never scroll or highlight
    harness.flushRaf();
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(0);
    expect(screen.getByText("Chapter 1").closest(".ring-2")).toBeNull();

    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={-1}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(0);
    expect(screen.getByText("Chapter 1").closest(".ring-2")).toBeNull();

    // Act: seq 1 highlights for exactly 1100ms
    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={1}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(getCurrentChapterWrapper()).toHaveClass("ring-2");
    expect(getCurrentChapterWrapper()).toHaveClass("ring-warning/60");

    act(() => {
      vi.advanceTimersByTime(1099);
    });
    expect(getCurrentChapterWrapper()).toHaveClass("ring-warning/60");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(getCurrentChapterWrapper()).not.toHaveClass("ring-warning/60");
    expect(vi.getTimerCount()).toBe(0);

    // Act: early switch at 0ms before queued rAF executes
    harness.scrollIntoView.mockClear();
    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={2}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    expect(harness.activeRafs.size).toBe(1);
    const pendingRafId = Array.from(harness.activeRafs.keys())[0];
    harness.cancelAnimationFrameMock.mockClear();

    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={2}
        isSubTabActive={false}
        {...handlers}
      />,
    );
    expect(harness.activeRafs.size).toBe(0);
    expect(harness.cancelAnimationFrameMock).toHaveBeenCalledTimes(1);
    expect(harness.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingRafId);
    expect(vi.getTimerCount()).toBe(0);
    expect(getCurrentChapterWrapper()).not.toHaveClass("ring-warning/60");

    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={2}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(getCurrentChapterWrapper()).not.toHaveClass("ring-warning/60");
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(0);

    // Act: early switch at 400ms mid-pulse
    harness.scrollIntoView.mockClear();
    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={3}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(getCurrentChapterWrapper()).toHaveClass("ring-warning/60");

    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={3}
        isSubTabActive={false}
        {...handlers}
      />,
    );
    expect(getCurrentChapterWrapper()).not.toHaveClass("ring-warning/60");
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    harness.scrollIntoView.mockClear();
    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={3}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(getCurrentChapterWrapper()).not.toHaveClass("ring-warning/60");
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(0);

    // Act: focus bumped while hidden runs once the sub-tab becomes active
    harness.scrollIntoView.mockClear();
    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={4}
        isSubTabActive={false}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(0);
    expect(getCurrentChapterWrapper()).not.toHaveClass("ring-warning/60");

    rerender(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={4}
        isSubTabActive={true}
        {...handlers}
      />,
    );
    harness.flushRaf();
    expect(harness.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(getCurrentChapterWrapper()).toHaveClass("ring-2");
    expect(getCurrentChapterWrapper()).toHaveClass("ring-warning/60");
  });

  it("JournalCurrentChapterCard_RapidFocusBurst_NeverLeaksTimersOrRaf", () => {
    // Arrange
    vi.useFakeTimers();
    harness = installRafAndScrollHarness();
    const ptA = makePlaythrough("pt-a");
    const handlers = makeCardHandlers();

    const { rerender } = render(
      <JournalCurrentChapterCard
        playthrough={ptA}
        focusRequestSeq={0}
        isSubTabActive={true}
        {...handlers}
      />,
    );

    // Act: rapid burst of 50 focus requests spaced 10ms apart
    for (let seq = 1; seq <= 50; seq += 1) {
      rerender(
        <JournalCurrentChapterCard
          playthrough={ptA}
          focusRequestSeq={seq}
          isSubTabActive={true}
          {...handlers}
        />,
      );
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
      expect(harness.activeRafs.size).toBeLessThanOrEqual(1);
      act(() => {
        vi.advanceTimersByTime(10);
      });
    }

    // Assert: after flushing the final rAF and advancing 1100ms, nothing remains
    harness.flushRaf();
    act(() => {
      vi.advanceTimersByTime(1100);
    });

    const wrapper = getCurrentChapterWrapper();
    expect(wrapper).not.toHaveClass("ring-2");
    expect(wrapper).not.toHaveClass("ring-warning/60");
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.activeRafs.size).toBe(0);
  });

  it("JournalCurrentChapterCard_MinChapterGateAndOverDropClamp_IgnoresHiddenAndArchivedMessages", () => {
    // Arrange: 5 visible + 3 hidden + 2 archived = 10 total messages
    const visibleFive = Array.from({ length: 5 }, (_, idx) =>
      makeMessage(`vis-${idx + 1}`, {
        role: idx % 2 === 0 ? "user" : "assistant",
      }),
    );
    const hiddenThree = Array.from({ length: 3 }, (_, idx) =>
      makeMessage(`hid-${idx + 1}`, { hidden: true }),
    );
    const archivedTwo = Array.from({ length: 2 }, (_, idx) =>
      makeMessage(`arc-${idx + 1}`, { chapterId: "ch_1" }),
    );
    const archivedChapter = {
      id: "ch_1",
      name: "Opening",
      shortDescription: "Earlier scene",
      fullSummary: "Summary of the opening chapter.",
      turnRange: { start: 1, end: 2 },
      messageIds: ["arc-1", "arc-2"],
      memoryEventIds: [],
      createdAt: TIMESTAMP,
    };

    const ptWithFiveVisible = makePlaythrough("pt-gate", {
      chapters: [archivedChapter],
      messages: [...archivedTwo, ...hiddenThree, ...visibleFive],
    });
    const handlers = makeCardHandlers();

    const { rerender } = render(
      <JournalCurrentChapterCard
        playthrough={ptWithFiveVisible}
        {...handlers}
      />,
    );

    // Assert: gate counts only visible unarchived messages (5 < 6)
    expect(
      screen.getByText("5 messages in session (need 1 more to close)"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close Chapter" })).toBeDisabled();

    // Act: add 1 more visible message (6 visible + 5 hidden/archived) with droppedHistoryMessages > visible
    const ptWithSixVisible = makePlaythrough("pt-gate", {
      chapters: [archivedChapter],
      messages: [
        ...archivedTwo,
        ...hiddenThree,
        ...visibleFive,
        makeMessage("vis-6", { role: "assistant" }),
      ],
    });
    const overDropUsage = makeTokenUsage({
      estimated: 7000,
      contextWindow: 8192,
      reserveOutputTokens: 1024,
      droppedHistoryMessages: 10,
      droppedHistoryChars: 2400,
      droppedHistoryTokens: 600,
      breakdown: {
        modules: 500,
        outputFormat: 200,
        lorebook: 300,
        storySoFar: 400,
        stateSummary: 200,
        chatHistory: 5200,
        memoryEvents: 100,
        lorebookDepth: 0,
        userInput: 100,
      },
    });

    rerender(
      <JournalCurrentChapterCard
        playthrough={ptWithSixVisible}
        tokenUsage={overDropUsage}
        {...handlers}
      />,
    );

    // Assert: gate unlocks at 6 visible and coverage strip clamps dropped count to [0, 6]
    expect(
      screen.getByText("6 messages in session · Ready to summarize"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close Chapter" })).toBeEnabled();

    const strip = screen.getByTestId("chapter-coverage-strip");
    expect(strip).toHaveTextContent("0 of 6 messages in active prompt");
    expect(strip).toHaveTextContent("6 outside");

    const widthSegments = Array.from(
      strip.querySelectorAll<HTMLElement>('[style*="width"]'),
    );
    expect(widthSegments.length).toBeGreaterThanOrEqual(1);
    let totalPct = 0;
    for (const seg of widthSegments) {
      const pct = Number.parseFloat(seg.style.width);
      expect(Number.isFinite(pct)).toBe(true);
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThanOrEqual(100);
      totalPct += pct;
    }
    expect(totalPct).toBeLessThanOrEqual(100);
  });
});
