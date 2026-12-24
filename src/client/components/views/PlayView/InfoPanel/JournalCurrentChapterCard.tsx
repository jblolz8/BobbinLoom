import { useEffect, useMemo, useRef, useState } from "react";
import type { Playthrough } from "../../../../../schemas";
import {
  closeChapter,
  getPlaythrough,
  type CloseChapterBody,
  type ProviderRegistry,
  type TokenUsage,
} from "../../../../api";
import { usePreferencesStore } from "../../../../stores/preferencesStore";
import {
  deriveChapterCoverage,
  deriveChapterVerdict,
  deriveMeterTotals,
  formatTokens,
  MIN_CHAPTER_MESSAGES,
  resolveChapterSummarizerPreflight,
  willTriggerCompaction,
} from "../../../../utils/meterTotals";
import {
  Accordion,
  Badge,
  Button,
  Card,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";
import { CloseChapterModal } from "../../../modals/CloseChapterModal";

export type JournalCurrentChapterCardProps = {
  playthrough: Playthrough;
  tokenUsage?: TokenUsage | null;
  /** Monotonic focus request sequence (from Context Meter, Memory Horizon, or Journal warning re-select). */
  focusRequestSeq?: number;
  /** True while the enclosing `Story` sub-tab is visible so `scrollIntoView` never fires on `display: none`. */
  isSubTabActive?: boolean;
  providerRegistry?: ProviderRegistry | null;
  providersLoaded?: boolean;
  actionLoading?: boolean;
  externalBusy?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onPlaythroughChange: (
    updated: Playthrough,
    options?: { skipContextRefresh?: boolean },
  ) => void;
  onCloseChapterComplete: (tokenUsage: TokenUsage) => void;
};

export function JournalCurrentChapterCard({
  playthrough,
  tokenUsage,
  focusRequestSeq = 0,
  isSubTabActive = true,
  providerRegistry,
  providersLoaded = false,
  actionLoading,
  externalBusy = false,
  onBusyChange,
  onPlaythroughChange,
  onCloseChapterComplete,
}: JournalCurrentChapterCardProps) {
  const mountedRef = useRef(true);
  const closeAbortRef = useRef<AbortController | null>(null);
  const currentChapterRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledFocusRef = useRef(0);
  const choicesEnabled = usePreferencesStore((s) => s.chat.choicesEnabled);

  const [currentChapterOpen, setCurrentChapterOpen] = useState(true);
  const [highlightCurrentChapter, setHighlightCurrentChapter] = useState(false);
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeWarnings, setCloseWarnings] = useState<string[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      closeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(closing);
  }, [closing, onBusyChange]);

  useEffect(() => {
    if (!isSubTabActive) return;
    if (
      focusRequestSeq <= 0 ||
      focusRequestSeq === lastScrolledFocusRef.current
    ) {
      return;
    }
    lastScrolledFocusRef.current = focusRequestSeq;
    setCurrentChapterOpen(true);
    setHighlightCurrentChapter(true);
    const rafId =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => {
            currentChapterRef.current?.scrollIntoView?.({
              behavior: "smooth",
              block: "nearest",
            });
          })
        : null;
    if (rafId === null) {
      currentChapterRef.current?.scrollIntoView?.({
        behavior: "smooth",
        block: "nearest",
      });
    }
    const timer = setTimeout(() => {
      setHighlightCurrentChapter(false);
    }, 1100);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      clearTimeout(timer);
      setHighlightCurrentChapter(false);
    };
  }, [focusRequestSeq, isSubTabActive]);

  const chapters = playthrough.chapters ?? [];
  const currentChapterNumber = chapters.length + 1;
  const metas = playthrough.storyMetaSummaries ?? [];

  const busy = Boolean(actionLoading || externalBusy || closing);

  const visibleMessages = useMemo(
    () => playthrough.messages.filter((m) => !m.hidden && !m.chapterId),
    [playthrough.messages],
  );
  const canClose = visibleMessages.length >= MIN_CHAPTER_MESSAGES;
  const meterTotals = useMemo(
    () => (tokenUsage ? deriveMeterTotals(tokenUsage) : null),
    [tokenUsage],
  );
  const droppedMessages = meterTotals?.droppedMessages ?? 0;
  const droppedTokensEst = meterTotals?.droppedTokens ?? 0;
  const preDropWarning = meterTotals?.preDropWarning ?? false;
  const coverage = useMemo(
    () => deriveChapterCoverage(visibleMessages.length, droppedMessages),
    [visibleMessages.length, droppedMessages],
  );
  const chapterVerdict = useMemo(
    () =>
      tokenUsage
        ? deriveChapterVerdict({
            visibleCount: visibleMessages.length,
            tokenUsage,
            totals: meterTotals ?? undefined,
          })
        : null,
    [visibleMessages.length, tokenUsage, meterTotals],
  );
  const uncompactedChapterCount = useMemo(() => {
    const foldedIds = new Set(metas.flatMap((m) => m.chapterIds));
    return chapters.filter((ch) => !foldedIds.has(ch.id)).length;
  }, [chapters, metas]);
  const compactionWillRun = willTriggerCompaction(uncompactedChapterCount);
  const visibleChars = useMemo(
    () => visibleMessages.reduce((sum, m) => sum + m.content.length, 0),
    [visibleMessages],
  );
  const summarizerPreflight = useMemo(
    () =>
      resolveChapterSummarizerPreflight({
        registry: providerRegistry,
        playthroughTextProviderId: playthrough.textProviderId,
        visibleChars,
        storyCalibration: meterTotals?.calibration ?? 1,
      }),
    [
      providerRegistry,
      playthrough.textProviderId,
      visibleChars,
      meterTotals?.calibration,
    ],
  );

  async function handleCloseChapter(body: CloseChapterBody) {
    if (busy) return;
    closeAbortRef.current?.abort();
    const controller = new AbortController();
    closeAbortRef.current = controller;
    setClosing(true);
    setCloseError(null);
    setCloseWarnings([]);
    try {
      const { state, tokenUsage: nextUsage, warnings } = await closeChapter(
        playthrough.id,
        { ...body, choicesEnabled },
        controller.signal,
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      onPlaythroughChange(state, { skipContextRefresh: true });
      onCloseChapterComplete(nextUsage);
      setCloseWarnings(warnings ?? []);
      setCloseModalOpen(false);
    } catch (e) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setCloseError(
        e instanceof Error ? e.message : "Closing the chapter failed",
      );
    } finally {
      if (closeAbortRef.current === controller) {
        closeAbortRef.current = null;
      }
      if (mountedRef.current) setClosing(false);
    }
  }

  function handleCancelCloseChapter() {
    const wasInFlight = closing || Boolean(closeAbortRef.current);
    closeAbortRef.current?.abort();
    closeAbortRef.current = null;
    setClosing(false);
    setCloseModalOpen(false);
    setCloseError(null);
    if (wasInFlight) {
      const targetId = playthrough.id;
      void getPlaythrough(targetId)
        .then((fresh) => {
          if (!mountedRef.current) return;
          onPlaythroughChange(fresh);
        })
        .catch(() => {});
    }
  }

  return (
    <>
      <div
        ref={currentChapterRef}
        className={
          highlightCurrentChapter
            ? "rounded-lg ring-2 ring-warning/60 transition-shadow duration-300"
            : "rounded-lg transition-shadow duration-300"
        }
      >
        <Card
          as="section"
          variant="elevated"
          padding="sm"
          layout="column"
          fullWidth
        >
          {closeWarnings.length > 0 ? (
            <StatusMessage
              variant="banner"
              tone="warn"
              onDismiss={() => setCloseWarnings([])}
            >
              {closeWarnings.join(" ")}
            </StatusMessage>
          ) : null}

          <Accordion
            variant="ghost"
            size="sm"
            icon="BookOpen"
            title={`Chapter ${currentChapterNumber}`}
            open={currentChapterOpen}
            onOpenChange={setCurrentChapterOpen}
            badge={
              <Stack direction="row" align="center" gap="2xs">
                <Badge variant="success" size="xs" pill>
                  ● Ongoing
                </Badge>
                {droppedMessages > 0 ? (
                  <Badge
                    variant="warning"
                    size="xs"
                    pill
                    title="Earlier messages in this Chapter are outside the active prompt window"
                  >
                    {droppedMessages} outside prompt
                  </Badge>
                ) : preDropWarning ? (
                  <Badge
                    variant="warning"
                    size="xs"
                    pill
                    title="Prompt runway is nearly full — older messages will start slipping out soon"
                  >
                    Nearly full
                  </Badge>
                ) : null}
              </Stack>
            }
          >
            <Stack direction="column" align="stretch" gap="sm" fullWidth>
              {visibleMessages.length > 0 && tokenUsage ? (
                <div
                  data-testid="chapter-coverage-strip"
                  className="space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 text-muted">
                    <span>
                      {coverage.inside} of {coverage.visible}{" "}
                      {coverage.visible === 1 ? "message" : "messages"} in
                      active prompt
                    </span>
                    <span className="font-mono tabular-nums">
                      {coverage.outside > 0
                        ? `${coverage.outside} outside${droppedTokensEst > 0 ? ` (~${formatTokens(droppedTokensEst)} tok)` : ""}`
                        : "All visible"}
                    </span>
                  </div>
                  <div className="flex h-[6px] rounded-full overflow-hidden bg-border-subtle">
                    {coverage.outsidePct > 0 ? (
                      <div
                        className="h-full bg-warning transition-[width] duration-200"
                        style={{ width: `${coverage.outsidePct}%` }}
                      />
                    ) : null}
                    {coverage.insidePct > 0 ? (
                      <div
                        className="h-full transition-[width] duration-200"
                        style={{
                          width: `${coverage.insidePct}%`,
                          backgroundColor: "#f59e0b",
                          opacity: 0.7,
                        }}
                      />
                    ) : null}
                  </div>
                </div>
              ) : null}

              {chapterVerdict && chapterVerdict.tone === "warn" ? (
                <StatusMessage
                  variant="banner"
                  tone="warn"
                  icon="TriangleAlert"
                >
                  <strong>{chapterVerdict.title}.</strong> {chapterVerdict.body}
                </StatusMessage>
              ) : chapterVerdict ? (
                <Text size="xs" tone="muted">
                  {chapterVerdict.body}
                </Text>
              ) : null}

              {summarizerPreflight?.tight ? (
                <StatusMessage
                  variant="banner"
                  tone="warn"
                  icon="TriangleAlert"
                >
                  Chapter transcript (~
                  {formatTokens(summarizerPreflight.transcriptTokens)} tok) is
                  approaching the chapter summarizer&apos;s window (
                  {formatTokens(summarizerPreflight.ceiling)} tok). Consider
                  closing soon.
                </StatusMessage>
              ) : null}

              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="sm"
                wrap
                fullWidth
              >
                <Text size="xs" tone="muted">
                  {visibleMessages.length} message
                  {visibleMessages.length === 1 ? "" : "s"} in session
                  {!canClose
                    ? ` (need ${MIN_CHAPTER_MESSAGES - visibleMessages.length} more to close)`
                    : " · Ready to summarize"}
                </Text>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon="BookmarkCheck"
                  disabled={!canClose || busy}
                  isLoading={closing}
                  onClick={() => setCloseModalOpen(true)}
                  title={
                    !canClose
                      ? "Play a bit longer before closing this chapter"
                      : "Close and summarize this chapter into an archived chapter"
                  }
                >
                  {closing ? "Closing…" : "Close Chapter"}
                </Button>
              </Stack>
            </Stack>
          </Accordion>
        </Card>
      </div>

      {closeModalOpen ? (
        <CloseChapterModal
          visibleMessageCount={visibleMessages.length}
          visibleChars={visibleChars}
          playthroughTextProviderId={playthrough.textProviderId}
          storyCalibration={meterTotals?.calibration ?? 1}
          isLoading={closing}
          errorMessage={closeError}
          providerRegistry={providerRegistry}
          providersLoaded={providersLoaded}
          willCompact={compactionWillRun}
          uncompactedChapterCount={uncompactedChapterCount}
          onConfirm={(body) => {
            void handleCloseChapter(body);
          }}
          onCancel={handleCancelCloseChapter}
        />
      ) : null}
    </>
  );
}
