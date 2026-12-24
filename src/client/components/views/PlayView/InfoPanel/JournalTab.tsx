import { useEffect, useMemo, useState } from "react";
import { isTimelineBranchPlaythrough } from "../../../../../engine/timelineLineage";
import type { Playthrough } from "../../../../../schemas";
import type { TokenUsage } from "../../../../api";
import { useStoryOverridesData } from "../../../../hooks/useStoryOverridesData";
import { deriveMeterTotals } from "../../../../utils/meterTotals";
import {
  Badge,
  Button,
  Card,
  Icon,
  Stack,
  Tabs,
  Text,
  type TabItem,
} from "../../../base";
import { JournalArchivedChaptersCard } from "./JournalArchivedChaptersCard";
import { JournalCastCard } from "./JournalCastCard";
import { JournalCurrentChapterCard } from "./JournalCurrentChapterCard";
import { JournalEventLogCard } from "./JournalEventLogCard";
import { JournalMediaCard } from "./JournalMediaCard";
import { JournalStoryContextCard } from "./JournalStoryContextCard";
import { JournalStoryOverridesCard } from "./JournalStoryOverridesCard";

export type JournalSubTabId = "story" | "setup";

export function JournalTab({
  playthrough,
  tokenUsage,
  focusRequestSeq = 0,
  isPanelActive = true,
  actionLoading,
  onPlaythroughChange,
  onViewChapter,
  onCloseChapterComplete,
  onResummarizeChapter,
  resummarizingChapterId,
  onRevertToChapter,
  onStartNewWithSameScenario,
  onOpenTimelines,
}: {
  playthrough: Playthrough;
  tokenUsage?: TokenUsage | null;
  /** Monotonic focus request sequence from InfoPanel (ContextMeter / Memory Horizon / Journal warning re-select). */
  focusRequestSeq?: number;
  /** Defers metadata fetches until the Journal tab is first opened (defaults true for standalone renders). */
  isPanelActive?: boolean;
  actionLoading?: boolean;
  onPlaythroughChange: (
    updated: Playthrough,
    options?: { skipContextRefresh?: boolean },
  ) => void;
  onViewChapter: (chapterId: string) => void;
  onCloseChapterComplete: (tokenUsage: TokenUsage) => void;
  /** Re-runs the summarizer on an archived chapter (one implementation: the chat's own
   *  "Re-summarize previous chapter" action calls the same handler). */
  onResummarizeChapter: (chapterId: string) => void;
  resummarizingChapterId: string | null;
  /** Ask to revert to this chapter: everything after it is discarded and it becomes the running
   *  chapter again. The confirm dialog (with the counts and the backup button) lives in PlayView. */
  onRevertToChapter: (chapterId: string, chapterName: string) => void;
  onStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
    scenarioId?: string,
  ) => void;
  onOpenTimelines?: () => void;
}) {
  const [activeSubTab, setActiveSubTab] = useState<JournalSubTabId>("story");
  const [currentChapterBusy, setCurrentChapterBusy] = useState(false);
  const [archivedChaptersBusy, setArchivedChaptersBusy] = useState(false);

  // Single shared provider registry + prompt preset load & Story Overrides derivation
  // for Story Model & Preset, Current Chapter pre-flight, Event Log, and Setup warning dot.
  const { providerRegistry, providersLoaded, overrideState } =
    useStoryOverridesData(playthrough, isPanelActive);

  // Switch to `Story` whenever InfoPanel bumps focusRequestSeq so Current Chapter
  // becomes visible and runs its scroll + highlight pulse.
  useEffect(() => {
    if (focusRequestSeq > 0) {
      setActiveSubTab("story");
    }
  }, [focusRequestSeq]);

  const meterTotals = useMemo(
    () => (tokenUsage ? deriveMeterTotals(tokenUsage) : null),
    [tokenUsage],
  );
  const chapterHasWarning =
    meterTotals !== null && meterTotals.statusTone !== "normal";

  const isTimelineBranch = isTimelineBranchPlaythrough(playthrough);
  const timelineLabel = isTimelineBranch ? playthrough.name : "Main Timeline";

  const subTabs = useMemo<TabItem<JournalSubTabId>[]>(
    () => [
      {
        id: "story",
        label: "Story",
        badge: chapterHasWarning ? (
          <span
            data-testid="journal-story-warning-dot"
            className="inline-block w-2 h-2 rounded-full bg-warning shrink-0"
            title="Messages are approaching or outside the prompt window"
            aria-label="Chapter window warning"
          />
        ) : undefined,
      },
      {
        id: "setup",
        label: "Setup",
        badge: overrideState.hasDeletedPin ? (
          <span
            data-testid="journal-setup-warning-dot"
            className="inline-block w-2 h-2 rounded-full bg-warning shrink-0"
            title="A pinned provider or preset was deleted"
            aria-label="Deleted pin warning"
          />
        ) : undefined,
      },
    ],
    [chapterHasWarning, overrideState.hasDeletedPin],
  );

  return (
    <Stack direction="column" align="stretch" gap="sm" fullWidth>
      {/* Compact Pinned Timeline Indicator & Switcher */}
      <Card
        variant="panel"
        padding="xs"
        layout="row"
        fullWidth
        data-testid="journal-timeline-bar"
      >
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          fullWidth
        >
          <Stack
            direction="row"
            align="center"
            gap="xs"
            className="min-w-0 flex-1"
          >
            <Icon name="GitFork" size={14} className="shrink-0 text-muted" />
            <Text
              size="xs"
              weight="semibold"
              className="truncate min-w-0"
              title={timelineLabel}
            >
              {timelineLabel}
            </Text>
            {isTimelineBranch && playthrough.createdFromTurn !== undefined ? (
              <Badge
                variant="neutral"
                size="xs"
                pill
                className="shrink-0"
                title={`Branched from turn ${playthrough.createdFromTurn}`}
              >
                From T{playthrough.createdFromTurn}
              </Badge>
            ) : null}
          </Stack>

          {onOpenTimelines ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              leftIcon="GitFork"
              onClick={onOpenTimelines}
              title="View and switch timeline branches for this playthrough"
              aria-label="View Timelines"
              className="shrink-0"
            >
              Timelines
            </Button>
          ) : null}
        </Stack>
      </Card>

      {/* Subordinate 2-Slot Underline Tabs (Non-Overflowing & Mobile Swipe-Safe) */}
      <Tabs<JournalSubTabId>
        tabs={subTabs}
        activeTab={activeSubTab}
        onChange={setActiveSubTab}
        variant="underline"
        size="sm"
        fullWidth
        ariaLabel="Journal sections"
      />

      {/* Tab 1: Story (Media, Chapters, Dramatis Personae, Event Log) */}
      <Tabs.Panel active={activeSubTab === "story"}>
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          <JournalMediaCard
            playthrough={playthrough}
            onPlaythroughChange={onPlaythroughChange}
          />

          <JournalCurrentChapterCard
            playthrough={playthrough}
            tokenUsage={tokenUsage}
            focusRequestSeq={focusRequestSeq}
            isSubTabActive={activeSubTab === "story"}
            providerRegistry={providerRegistry}
            providersLoaded={providersLoaded}
            actionLoading={actionLoading}
            externalBusy={archivedChaptersBusy}
            onBusyChange={setCurrentChapterBusy}
            onPlaythroughChange={onPlaythroughChange}
            onCloseChapterComplete={onCloseChapterComplete}
          />

          <JournalArchivedChaptersCard
            playthrough={playthrough}
            isPanelActive={isPanelActive}
            actionLoading={actionLoading}
            externalBusy={currentChapterBusy}
            onBusyChange={setArchivedChaptersBusy}
            onPlaythroughChange={onPlaythroughChange}
            onViewChapter={onViewChapter}
            onResummarizeChapter={onResummarizeChapter}
            resummarizingChapterId={resummarizingChapterId}
            onRevertToChapter={onRevertToChapter}
          />

          <JournalCastCard playthrough={playthrough} />

          <JournalEventLogCard
            playthrough={playthrough}
            actionLoading={actionLoading}
            onPlaythroughChange={onPlaythroughChange}
            providerRegistry={providerRegistry}
          />
        </Stack>
      </Tabs.Panel>

      {/* Tab 2: Setup (Story Model & Preset, Lorebooks, Setting & Scenario) */}
      <Tabs.Panel active={activeSubTab === "setup"}>
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          <JournalStoryOverridesCard
            playthrough={playthrough}
            actionLoading={actionLoading}
            onPlaythroughChange={onPlaythroughChange}
            overrideState={overrideState}
          />

          <JournalStoryContextCard
            playthrough={playthrough}
            isPanelActive={isPanelActive}
            actionLoading={actionLoading}
            onPlaythroughChange={onPlaythroughChange}
            onStartNewWithSameScenario={onStartNewWithSameScenario}
          />
        </Stack>
      </Tabs.Panel>
    </Stack>
  );
}
