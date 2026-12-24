import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Playthrough } from "../../../../../schemas";
import type { TokenUsage } from "../../../../api";
import { deriveMeterTotals } from "../../../../utils/meterTotals";
import { Badge, Tabs, type TabItem } from "../../../base";
import { PlayerTab } from "./PlayerTab";
import { CharsTab } from "./CharsTab";
import { JournalTab } from "./JournalTab";

type TabId = "player" | "chars" | "journal";

export type InfoPanelProps = {
  playthrough: Playthrough;
  tokenUsage?: TokenUsage | null;
  /** Monotonic nonce bumped by ContextMeter / Memory Horizon to jump straight to Journal -> Current Chapter. */
  journalFocusNonce?: number;
  onPlaythroughChange: (
    updated: Playthrough | ((prev: Playthrough) => Playthrough),
    options?: { skipContextRefresh?: boolean },
  ) => void;
  onViewChapter: (chapterId: string) => void;
  onCloseChapterComplete: (tokenUsage: TokenUsage) => void;
  /** Ask to revert to an archived chapter; the confirm dialog lives one level up, in PlayView. */
  onRevertToChapter: (chapterId: string, chapterName: string) => void;
  /** Re-runs the summarizer on an archived chapter, and which chapter is mid-summarize. */
  onResummarizeChapter: (chapterId: string) => void;
  resummarizingChapterId: string | null;
  onStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
    scenarioId?: string,
  ) => void;
  onOpenLibrary?: (templateId: string) => void;
  onOpenTimelines?: () => void;
  actionLoading: boolean;
  /** True while a turn is streaming or another playthrough mutation is in flight. */
  isBusy?: boolean;
  imagePromptPreview?: boolean;
  className?: string;
  style?: CSSProperties;
};

export function InfoPanel(props: InfoPanelProps) {
  const { playthrough, className, style, journalFocusNonce } = props;
  const [activeTab, setActiveTab] = useState<TabId>("player");
  const [hasOpenedJournal, setHasOpenedJournal] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{
    playthroughId: string;
    seq: number;
  }>({ playthroughId: playthrough.id, seq: 0 });
  const prevPlaythroughIdRef = useRef(playthrough.id);
  const lastSeenFocusNonceRef = useRef(journalFocusNonce ?? 0);

  // Scope focus requests to the active playthrough synchronously during render AND reset
  // state on playthrough switches so neither A->B nor A->B->A round-trips replay a stale pulse.
  const effectiveFocusRequestSeq =
    focusRequest.playthroughId === playthrough.id ? focusRequest.seq : 0;

  useEffect(() => {
    const nextNonce = journalFocusNonce ?? 0;
    if (prevPlaythroughIdRef.current !== playthrough.id) {
      prevPlaythroughIdRef.current = playthrough.id;
      lastSeenFocusNonceRef.current = nextNonce;
      setFocusRequest({ playthroughId: playthrough.id, seq: 0 });
      return;
    }
    if (nextNonce > 0 && nextNonce !== lastSeenFocusNonceRef.current) {
      lastSeenFocusNonceRef.current = nextNonce;
      setActiveTab("journal");
      setHasOpenedJournal(true);
      setFocusRequest((prev) => ({
        playthroughId: playthrough.id,
        seq: prev.seq + 1,
      }));
    }
  }, [playthrough.id, journalFocusNonce]);

  const activeCharsCount = (playthrough.activeCharacters ?? []).length;
  const journalHasWarning = useMemo(() => {
    if (!props.tokenUsage) return false;
    return deriveMeterTotals(props.tokenUsage).statusTone !== "normal";
  }, [props.tokenUsage]);

  function handleTabChange(nextTab: TabId) {
    setActiveTab(nextTab);
    if (nextTab === "journal") {
      setHasOpenedJournal(true);
      if (journalHasWarning) {
        setFocusRequest((prev) => ({
          playthroughId: playthrough.id,
          seq: prev.seq + 1,
        }));
      }
    }
  }

  const infoTabs = useMemo<TabItem<TabId>[]>(
    () => [
      { id: "player", label: "Player", icon: "User" },
      {
        id: "chars",
        label: "Chars",
        icon: "Users",
        badge:
          activeCharsCount > 0 ? (
            <Badge
              variant={activeTab === "chars" ? "accent" : "neutral"}
              size="xs"
              pill
            >
              {activeCharsCount}
            </Badge>
          ) : undefined,
      },
      {
        id: "journal",
        label: "Journal",
        icon: "BookOpen",
        badge: journalHasWarning ? (
          <span
            data-testid="journal-tab-warning-dot"
            className="inline-block w-2 h-2 rounded-full bg-warning shrink-0"
            title="Messages are approaching or outside the prompt window"
            aria-label="Chapter window warning"
          />
        ) : undefined,
      },
    ],
    [activeCharsCount, activeTab, journalHasWarning],
  );

  return (
    <aside
      className={`panel info-panel${className ? ` ${className}` : ""}`}
      style={style}
    >
      <div className="info-panel-tabs-header">
        <Tabs<TabId>
          tabs={infoTabs}
          activeTab={activeTab}
          onChange={handleTabChange}
          allowReselect
          variant="segmented"
          size="sm"
          fullWidth
          ariaLabel="Info Panel Sections"
        />
      </div>

      <div className="info-panel-body">
        <Tabs.Panel active={activeTab === "player"}>
          <PlayerTab
            key={playthrough.id}
            playthrough={playthrough}
            isBusy={props.isBusy}
            onPlaythroughChange={props.onPlaythroughChange}
          />
        </Tabs.Panel>
        <Tabs.Panel active={activeTab === "chars"}>
          <CharsTab
            key={playthrough.id}
            playthrough={playthrough}
            isBusy={props.isBusy}
            onPlaythroughChange={props.onPlaythroughChange}
            onOpenLibrary={props.onOpenLibrary}
            imagePromptPreview={props.imagePromptPreview}
          />
        </Tabs.Panel>
        <Tabs.Panel active={activeTab === "journal"}>
          <JournalTab
            key={playthrough.id}
            playthrough={playthrough}
            tokenUsage={props.tokenUsage}
            focusRequestSeq={effectiveFocusRequestSeq}
            isPanelActive={hasOpenedJournal}
            actionLoading={props.actionLoading}
            onPlaythroughChange={props.onPlaythroughChange}
            onViewChapter={props.onViewChapter}
            onCloseChapterComplete={props.onCloseChapterComplete}
            onRevertToChapter={props.onRevertToChapter}
            onResummarizeChapter={props.onResummarizeChapter}
            resummarizingChapterId={props.resummarizingChapterId}
            onStartNewWithSameScenario={props.onStartNewWithSameScenario}
            onOpenTimelines={props.onOpenTimelines}
          />
        </Tabs.Panel>
      </div>
    </aside>
  );
}
