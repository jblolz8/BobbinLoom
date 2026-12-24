import { useEffect, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Playthrough } from "../../src/schemas";
import * as api from "../../src/client/api";
import * as providersApi from "../../src/client/api/providers";
import type { ProviderRegistry, TokenUsage } from "../../src/client/api";
import { InfoPanel } from "../../src/client/components/views/PlayView/InfoPanel/InfoPanel";
import { JournalTab } from "../../src/client/components/views/PlayView/InfoPanel/JournalTab";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import { deriveMeterTotals } from "../../src/client/utils/meterTotals";

const EMPTY_REGISTRY: ProviderRegistry = {
  activeTextProviderId: "",
  activeImageProviderId: "",
  connections: [],
  warnings: [],
};

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  return {
    schemaVersion: 2,
    id: "pt_a",
    name: "Harbor Mystery",
    branchId: "branch_main",
    turn: 1,
    worldState: [],
    playerCharacter: {
      name: "Det. Hale",
      description: "Tired investigator",
      bodyType: "Average",
      appearance: "Trench coat",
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
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeWarningUsage(): TokenUsage {
  return {
    estimated: 29000,
    contextWindow: 32768,
    reserveOutputTokens: 4096,
    droppedHistoryMessages: 2,
    droppedHistoryTokens: 900,
    breakdown: {
      modules: 2000,
      outputFormat: 2000,
      lorebook: 1000,
      storySoFar: 500,
      stateSummary: 1500,
      chatHistory: 21500,
      memoryEvents: 300,
      lorebookDepth: 100,
      userInput: 100,
    },
  };
}

function makeBudgetUsage(overrides: Partial<TokenUsage>): TokenUsage {
  return {
    estimated: 0,
    contextWindow: 4096,
    reserveOutputTokens: 0,
    droppedHistoryMessages: 0,
    droppedHistoryTokens: 0,
    breakdown: {
      modules: 0,
      outputFormat: 0,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 0,
      chatHistory: 0,
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 0,
    },
    ...overrides,
  };
}

function StatefulJournalHarness({
  initialPlaythrough,
  switchRef,
}: {
  initialPlaythrough: Playthrough;
  switchRef: { current: ((next: Playthrough) => void) | null };
}) {
  const [playthrough, setPlaythrough] =
    useState<Playthrough>(initialPlaythrough);

  useEffect(() => {
    switchRef.current = setPlaythrough;
    return () => {
      switchRef.current = null;
    };
  }, [switchRef]);

  return (
    <JournalTab
      key={playthrough.id}
      playthrough={playthrough}
      onPlaythroughChange={(updated) => setPlaythrough(updated)}
      onViewChapter={vi.fn()}
      onCloseChapterComplete={vi.fn()}
      onResummarizeChapter={vi.fn()}
      resummarizingChapterId={null}
      onRevertToChapter={vi.fn()}
      onStartNewWithSameScenario={vi.fn()}
    />
  );
}

describe("Journal 2-tab layout (Story | Setup), Timeline bar, and keep-mounted drafts", () => {
  beforeEach(() => {
    resetPreferencesStore();
    vi.spyOn(api, "listProviderConnections").mockResolvedValue(EMPTY_REGISTRY);
    vi.spyOn(api, "listPresets").mockResolvedValue([]);
    vi.spyOn(api, "getPromptConfig").mockResolvedValue({
      activePresetId: "default",
    } as api.PromptConfigState);
    vi.spyOn(api, "listLorebooks").mockResolvedValue([]);
    vi.spyOn(api, "getViewPreferences").mockResolvedValue({});
    vi.spyOn(
      preferencesStore.getState(),
      "hydratePreferences",
    ).mockResolvedValue();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetPreferencesStore();
  });

  it("JournalTab_KeepMountedSubTabs_PreservesDraftsAcrossStoryAndSetupAndResetsOnPlaythroughSwitch", () => {
    const ptA = makePlaythrough({
      id: "pt_a",
      chapters: [
        {
          id: "ch_1",
          name: "Chapter 1",
          shortDescription: "Harbor mystery",
          fullSummary: "A fog rolled over the docks.",
          turnRange: { start: 1, end: 5 },
          messageIds: [],
          memoryEventIds: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      scenarioDescription: "Foggy harbor",
    });
    const ptB = makePlaythrough({
      id: "pt_b",
      name: "Desert Outpost",
      chapters: [],
      scenarioDescription: "Desert outpost",
    });
    const switchRef: { current: ((next: Playthrough) => void) | null } = {
      current: null,
    };

    render(
      <StatefulJournalHarness initialPlaythrough={ptA} switchRef={switchRef} />,
    );

    // Author's Note UI is removed, and only Story + Setup sub-tabs exist
    expect(screen.queryByText(/Author's Note/i)).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: /^Story/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Enter unsaved draft on Story (archived chapter edit)
    fireEvent.click(screen.getByRole("button", { name: /Chapter 1/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Edit$/i }));
    fireEvent.change(screen.getByLabelText("Chapter title"), {
      target: { value: "Unsaved Chapter Title" },
    });

    // Switch to Setup and enter unsaved draft (Setting & Scenario)
    fireEvent.click(screen.getByRole("tab", { name: /^Setup$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Edit$/i }));
    fireEvent.change(screen.getByLabelText("Setting and Scenario"), {
      target: { value: "Unsaved harbor scenario" },
    });

    // Cycle Story -> Setup -> Story and confirm both drafts survive intact
    fireEvent.click(screen.getByRole("tab", { name: /^Story/i }));
    expect(screen.getByLabelText("Chapter title")).toHaveValue(
      "Unsaved Chapter Title",
    );

    fireEvent.click(screen.getByRole("tab", { name: /^Setup$/i }));
    expect(screen.getByLabelText("Setting and Scenario")).toHaveValue(
      "Unsaved harbor scenario",
    );

    // Switch playthroughs -> both inline editors reset cleanly
    act(() => {
      switchRef.current!(ptB);
    });
    expect(screen.queryByLabelText("Chapter title")).toBeNull();
    expect(screen.queryByLabelText("Setting and Scenario")).toBeNull();
  });

  it("JournalTab_TimelineBarAndStoryWarningDot_RendersMainVsBranchAndTriggersOnOpenTimelines", () => {
    const onOpenTimelines = vi.fn();
    const rootPt = makePlaythrough({
      id: "pt_root",
      name: "Harbor Mystery",
    });

    const { rerender } = render(
      <JournalTab
        playthrough={rootPt}
        tokenUsage={null}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onRevertToChapter={vi.fn()}
        onStartNewWithSameScenario={vi.fn()}
        onOpenTimelines={onOpenTimelines}
      />,
    );

    // Root playthrough renders "Main Timeline", no branch badge, no warning dot, and no Heartbeat bar
    const timelineBar = screen.getByTestId("journal-timeline-bar");
    expect(screen.queryByTestId("journal-heartbeat")).toBeNull();
    expect(within(timelineBar).getByText("Main Timeline")).toBeInTheDocument();
    expect(within(timelineBar).queryByText(/From T/i)).toBeNull();
    expect(screen.queryByTestId("journal-story-warning-dot")).toBeNull();

    // Clicking Timelines invokes onOpenTimelines
    fireEvent.click(
      within(timelineBar).getByRole("button", { name: /View Timelines/i }),
    );
    expect(onOpenTimelines).toHaveBeenCalledTimes(1);

    // Branch created from Turn 0 renders branch name + "From T0" badge + Story warning dot
    const branchT0 = makePlaythrough({
      id: "pt_branch_0",
      name: "What if Hale stayed?",
      isTimelineBranch: true,
      parentBranchId: "branch_main",
      rootPlaythroughId: "pt_root",
      createdFromTurn: 0,
    });
    rerender(
      <JournalTab
        playthrough={branchT0}
        tokenUsage={makeWarningUsage()}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onRevertToChapter={vi.fn()}
        onStartNewWithSameScenario={vi.fn()}
        onOpenTimelines={onOpenTimelines}
      />,
    );

    expect(
      within(timelineBar).getByText("What if Hale stayed?"),
    ).toBeInTheDocument();
    expect(within(timelineBar).getByText("From T0")).toBeInTheDocument();
    expect(screen.getByTestId("journal-story-warning-dot")).toBeInTheDocument();

    // Branch identified only via rootPlaythroughId with createdFromTurn=7
    const branchT7 = makePlaythrough({
      id: "pt_branch_7",
      name: "Midnight Docks Fork",
      rootPlaythroughId: "pt_root",
      createdFromTurn: 7,
    });
    rerender(
      <JournalTab
        playthrough={branchT7}
        tokenUsage={null}
        onPlaythroughChange={vi.fn()}
        onViewChapter={vi.fn()}
        onCloseChapterComplete={vi.fn()}
        onResummarizeChapter={vi.fn()}
        resummarizingChapterId={null}
        onRevertToChapter={vi.fn()}
        onStartNewWithSameScenario={vi.fn()}
        onOpenTimelines={onOpenTimelines}
      />,
    );

    expect(
      within(timelineBar).getByText("Midnight Docks Fork"),
    ).toBeInTheDocument();
    expect(within(timelineBar).getByText("From T7")).toBeInTheDocument();

    // Story tab card order places Media above Chapter 1 and Earlier Story & Archived Chapters
    const mediaHeading = screen.getByRole("heading", { name: /Media/i });
    const chapterTrigger = screen.getByText("Chapter 1");
    const archivedHeading = screen.getByRole("heading", {
      name: /Earlier Story & Archived Chapters/i,
    });
    expect(
      Boolean(
        mediaHeading.compareDocumentPosition(chapterTrigger) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        chapterTrigger.compareDocumentPosition(archivedHeading) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  it("JournalTab_TimelineBar_HandlesSelfRootedImportsEmptyFieldsAndBranchesWithoutCreatedFromTurn", () => {
    const sharedProps = {
      tokenUsage: null,
      onPlaythroughChange: vi.fn(),
      onViewChapter: vi.fn(),
      onCloseChapterComplete: vi.fn(),
      onResummarizeChapter: vi.fn(),
      resummarizingChapterId: null,
      onRevertToChapter: vi.fn(),
      onStartNewWithSameScenario: vi.fn(),
      onOpenTimelines: vi.fn(),
    };

    const variants: ReadonlyArray<{
      label: string;
      playthrough: Playthrough;
      expectedTimelineLabel: string;
      forbiddenLabel: string;
    }> = [
      {
        label: "self-rooted imported archive with leftover createdFromTurn",
        playthrough: makePlaythrough({
          id: "pt_self",
          name: "Imported Harbor",
          rootPlaythroughId: "pt_self",
          isTimelineBranch: false,
          parentBranchId: undefined,
          createdFromTurn: 3,
        }),
        expectedTimelineLabel: "Main Timeline",
        forbiddenLabel: "Imported Harbor",
      },
      {
        label:
          "explicit empty-string branch fields with leftover createdFromTurn",
        playthrough: makePlaythrough({
          id: "pt_empty",
          name: "Legacy Import",
          rootPlaythroughId: "",
          parentBranchId: "",
          isTimelineBranch: false,
          createdFromTurn: 2,
        }),
        expectedTimelineLabel: "Main Timeline",
        forbiddenLabel: "Legacy Import",
      },
      {
        label: "true branch without createdFromTurn",
        playthrough: makePlaythrough({
          id: "pt_branch_noturn",
          name: "Untitled Fork",
          isTimelineBranch: true,
          parentBranchId: "branch_main",
          createdFromTurn: undefined,
        }),
        expectedTimelineLabel: "Untitled Fork",
        forbiddenLabel: "Main Timeline",
      },
      {
        label:
          "branch inferred solely via parentBranchId without createdFromTurn",
        playthrough: makePlaythrough({
          id: "pt_parent_only",
          name: "Side Detour",
          parentBranchId: "branch_main",
          isTimelineBranch: false,
          rootPlaythroughId: undefined,
          createdFromTurn: undefined,
        }),
        expectedTimelineLabel: "Side Detour",
        forbiddenLabel: "Main Timeline",
      },
    ];

    const { rerender } = render(
      <JournalTab playthrough={variants[0].playthrough} {...sharedProps} />,
    );

    for (const [index, variant] of variants.entries()) {
      if (index > 0) {
        rerender(
          <JournalTab playthrough={variant.playthrough} {...sharedProps} />,
        );
      }

      const timelineBar = screen.getByTestId("journal-timeline-bar");
      expect(
        within(timelineBar).getByText(variant.expectedTimelineLabel),
        variant.label,
      ).toBeInTheDocument();
      expect(
        within(timelineBar).queryByText(variant.forbiddenLabel),
        variant.label,
      ).toBeNull();
      expect(
        within(timelineBar).queryByText(/From T/i),
        variant.label,
      ).toBeNull();
    }
  });

  it("InfoPanelAndJournalTab_WarningDotParity_TracksDeriveMeterTotalsAcrossBudgetBoundaries", () => {
    vi.spyOn(api, "listCharacters").mockResolvedValue([]);
    vi.spyOn(providersApi, "listProviderConnections").mockResolvedValue(
      EMPTY_REGISTRY,
    );

    const sharedInfoPanelProps = {
      playthrough: makePlaythrough({ id: "pt_parity" }),
      onPlaythroughChange: vi.fn(),
      onViewChapter: vi.fn(),
      onCloseChapterComplete: vi.fn(),
      onRevertToChapter: vi.fn(),
      onResummarizeChapter: vi.fn(),
      resummarizingChapterId: null,
      onStartNewWithSameScenario: vi.fn(),
      actionLoading: false,
    };

    const cases: ReadonlyArray<{
      label: string;
      usage: TokenUsage | null;
      expectedShow: boolean;
    }> = [
      {
        label: "exact zero usable budget with total > 0 (danger)",
        usage: makeBudgetUsage({
          contextWindow: 4096,
          reserveOutputTokens: 3584,
          estimated: 500,
        }),
        expectedShow: true,
      },
      {
        label: "exact zero usable budget with total === 0 (normal)",
        usage: makeBudgetUsage({
          contextWindow: 4096,
          reserveOutputTokens: 3584,
          estimated: 0,
        }),
        expectedShow: false,
      },
      {
        label: "over-reserved zero-clamped budget with total > 0 (danger)",
        usage: makeBudgetUsage({
          contextWindow: 2048,
          reserveOutputTokens: 4096,
          estimated: 250,
        }),
        expectedShow: true,
      },
      {
        label: "just below 85% warning threshold (usableBudget === 2000)",
        usage: makeBudgetUsage({
          contextWindow: 3512,
          reserveOutputTokens: 1000,
          estimated: 1699,
        }),
        expectedShow: false,
      },
      {
        label: "exact 85% warning threshold (usableBudget === 2000)",
        usage: makeBudgetUsage({
          contextWindow: 3512,
          reserveOutputTokens: 1000,
          estimated: 1700,
        }),
        expectedShow: true,
      },
      {
        label:
          "absolute headroom threshold (usableBudget === 4000, remaining === 2000)",
        usage: makeBudgetUsage({
          contextWindow: 5512,
          reserveOutputTokens: 1000,
          estimated: 2000,
        }),
        expectedShow: true,
      },
      {
        label: "null tokenUsage",
        usage: null,
        expectedShow: false,
      },
    ];

    const { rerender } = render(
      <InfoPanel {...sharedInfoPanelProps} tokenUsage={null} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Journal/i }));

    for (const testCase of cases) {
      rerender(
        <InfoPanel {...sharedInfoPanelProps} tokenUsage={testCase.usage} />,
      );

      if (testCase.usage !== null) {
        expect(
          deriveMeterTotals(testCase.usage).statusTone !== "normal",
          testCase.label,
        ).toBe(testCase.expectedShow);
      }

      const tabDot = screen.queryByTestId("journal-tab-warning-dot");
      const storyDot = screen.queryByTestId("journal-story-warning-dot");

      if (testCase.expectedShow) {
        expect(tabDot, testCase.label).toBeInTheDocument();
        expect(storyDot, testCase.label).toBeInTheDocument();
      } else {
        expect(tabDot, testCase.label).toBeNull();
        expect(storyDot, testCase.label).toBeNull();
      }
      expect(Boolean(tabDot), testCase.label).toBe(Boolean(storyDot));
    }
  });
});
