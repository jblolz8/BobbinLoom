import { useEffect, useMemo, useRef, useState } from "react";
import type { Chapter, Playthrough } from "../../../../../schemas";
import {
  closeChapter,
  getPlaythrough,
  getViewPreferences,
  recompactMetaSummary,
  updateChapter,
  updateMetaSummary,
  updateViewPreferences,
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
  chapterSummaryStamp,
  metaSummaryIsStale,
  pendingCompactionChapters,
} from "../../../../../engine/chapterLifecycle";
import {
  Accordion,
  Badge,
  Button,
  Card,
  Icon,
  Separator,
  Stack,
  StatusMessage,
  Text,
  TextArea,
  TextInput,
} from "../../../base";
import { CloseChapterModal } from "../../../modals/CloseChapterModal";

export type JournalChaptersCardProps = {
  playthrough: Playthrough;
  tokenUsage?: TokenUsage | null;
  journalFocusNonce?: number;
  providerRegistry?: ProviderRegistry | null;
  providersLoaded?: boolean;
  actionLoading?: boolean;
  onPlaythroughChange: (
    updated: Playthrough,
    options?: { skipContextRefresh?: boolean },
  ) => void;
  onViewChapter: (chapterId: string) => void;
  onCloseChapterComplete: (tokenUsage: TokenUsage) => void;
  onResummarizeChapter: (chapterId: string) => void;
  resummarizingChapterId: string | null;
  onRevertToChapter: (chapterId: string, chapterName: string) => void;
};

export function JournalChaptersCard({
  playthrough,
  tokenUsage,
  journalFocusNonce,
  providerRegistry,
  providersLoaded = false,
  actionLoading,
  onPlaythroughChange,
  onViewChapter,
  onCloseChapterComplete,
  onResummarizeChapter,
  resummarizingChapterId,
  onRevertToChapter,
}: JournalChaptersCardProps) {
  const mountedRef = useRef(true);
  const closeAbortRef = useRef<AbortController | null>(null);
  const recompactAbortRef = useRef<AbortController | null>(null);
  const currentChapterRef = useRef<HTMLDivElement | null>(null);
  const choicesEnabled = usePreferencesStore((s) => s.chat.choicesEnabled);
  const [currentChapterOpen, setCurrentChapterOpen] = useState(true);
  const [highlightCurrentChapter, setHighlightCurrentChapter] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      closeAbortRef.current?.abort();
      recompactAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!journalFocusNonce || journalFocusNonce <= 0) return;
    setCurrentChapterOpen(true);
    setHighlightCurrentChapter(true);
    currentChapterRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "nearest",
    });
    const timer = setTimeout(() => {
      setHighlightCurrentChapter(false);
    }, 1100);
    return () => clearTimeout(timer);
  }, [journalFocusNonce]);
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeWarnings, setCloseWarnings] = useState<string[]>([]);
  const [expandedChapters, setExpandedChapters] = useState<Set<string>>(
    new Set(),
  );
  const [staleDismissals, setStaleDismissals] = useState<
    Record<string, string>
  >({});

  // Inline chapter editing state
  const [editingChapterId, setEditingChapterId] = useState<string | null>(null);
  const [chapterDraftName, setChapterDraftName] = useState("");
  const [chapterDraftShort, setChapterDraftShort] = useState("");
  const [chapterDraftFull, setChapterDraftFull] = useState("");
  const [chapterSaving, setChapterSaving] = useState(false);
  const [chapterEditError, setChapterEditError] = useState<string | null>(null);

  // Earlier Story (meta-summary) editing & re-compaction state
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaDraft, setMetaDraft] = useState("");
  const [metaSaving, setMetaSaving] = useState(false);
  const [metaRecompacting, setMetaRecompacting] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const preferences = await getViewPreferences();
      if (cancelled) return;
      setStaleDismissals((current) => ({
        ...(preferences.staleNoteDismissals ?? {}),
        ...current,
      }));
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const chapters = playthrough.chapters ?? [];
  const metas = playthrough.storyMetaSummaries ?? [];
  const latestMeta = metas.length > 0 ? metas[metas.length - 1] : undefined;
  const pendingOverflow = pendingCompactionChapters(chapters, metas);
  const isMetaStale = latestMeta
    ? metaSummaryIsStale(latestMeta, chapters)
    : false;
  const showEarlierStory = Boolean(latestMeta) || pendingOverflow.length > 0;

  const busy = Boolean(
    actionLoading ||
      closing ||
      chapterSaving ||
      metaSaving ||
      metaRecompacting ||
      resummarizingChapterId,
  );

  // Single O(messages) pass for per-chapter staleness lookups (P2 perf fix)
  const latestEditedByChapter = useMemo(() => {
    const map = new Map<string, string>();
    for (const msg of playthrough.messages) {
      if (!msg.chapterId || typeof msg.editedAt !== "string") continue;
      const prev = map.get(msg.chapterId);
      if (!prev || msg.editedAt > prev) {
        map.set(msg.chapterId, msg.editedAt);
      }
    }
    return map;
  }, [playthrough.messages]);

  const reversedChapters = useMemo(() => [...chapters].reverse(), [chapters]);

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

  function setChapterExpanded(chapterId: string, open: boolean) {
    setExpandedChapters((prev) => {
      const next = new Set(prev);
      if (open) next.add(chapterId);
      else next.delete(chapterId);
      return next;
    });
  }

  function dismissStaleNote(chapterId: string, signature: string) {
    const next = { ...staleDismissals, [chapterId]: signature };
    setStaleDismissals(next);
    void updateViewPreferences({ staleNoteDismissals: next }).catch(() => {});
  }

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

  function startEditChapter(ch: Chapter) {
    if (busy) return;
    setEditingChapterId(ch.id);
    setChapterDraftName(ch.name);
    setChapterDraftShort(ch.shortDescription ?? "");
    setChapterDraftFull(ch.fullSummary);
    setChapterEditError(null);
    setChapterExpanded(ch.id, true);
  }

  function cancelEditChapter() {
    setEditingChapterId(null);
    setChapterEditError(null);
  }

  async function saveEditChapter(chapterId: string) {
    if (busy) return;
    setChapterSaving(true);
    setChapterEditError(null);
    try {
      const updated = await updateChapter(playthrough.id, chapterId, {
        name: chapterDraftName,
        shortDescription: chapterDraftShort,
        fullSummary: chapterDraftFull,
      });
      if (!mountedRef.current) return;
      onPlaythroughChange(updated);
      setEditingChapterId(null);
    } catch (e) {
      if (!mountedRef.current) return;
      setChapterEditError(
        e instanceof Error ? e.message : "Failed to save chapter summary",
      );
    } finally {
      if (mountedRef.current) setChapterSaving(false);
    }
  }

  function startEditMeta() {
    if (!latestMeta || busy) return;
    setEditingMeta(true);
    setMetaDraft(latestMeta.summary);
    setMetaError(null);
  }

  function cancelEditMeta() {
    setEditingMeta(false);
    setMetaError(null);
  }

  async function saveEditMeta() {
    if (busy) return;
    setMetaSaving(true);
    setMetaError(null);
    try {
      const updated = await updateMetaSummary(playthrough.id, metaDraft);
      if (!mountedRef.current) return;
      onPlaythroughChange(updated);
      setEditingMeta(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setMetaError(
        e instanceof Error ? e.message : "Failed to save Earlier Story summary",
      );
    } finally {
      if (mountedRef.current) setMetaSaving(false);
    }
  }

  async function handleRecompactMeta() {
    if (busy) return;
    recompactAbortRef.current?.abort();
    const controller = new AbortController();
    recompactAbortRef.current = controller;
    setMetaRecompacting(true);
    setMetaError(null);
    try {
      const updated = await recompactMetaSummary(
        playthrough.id,
        controller.signal,
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      onPlaythroughChange(updated);
      setEditingMeta(false);
    } catch (e) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setMetaError(
        e instanceof Error ? e.message : "Failed to re-compact Earlier Story",
      );
    } finally {
      if (recompactAbortRef.current === controller) {
        recompactAbortRef.current = null;
      }
      if (mountedRef.current) setMetaRecompacting(false);
    }
  }

  const totalChapters = chapters.length + 1;

  return (
    <>
      <Card
        as="section"
        variant="elevated"
        padding="md"
        layout="column"
        fullWidth
      >
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs">
            <Icon name="Scroll" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Chapters
            </Text>
          </Stack>
          <Badge variant="neutral" size="xs" pill>
            {totalChapters} {totalChapters === 1 ? "chapter" : "chapters"}
          </Badge>
        </Stack>

        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          {closeWarnings.length > 0 ? (
            <StatusMessage
              variant="banner"
              tone="warn"
              onDismiss={() => setCloseWarnings([])}
            >
              {closeWarnings.join(" ")}
            </StatusMessage>
          ) : null}

          {/* Active / Current Chapter */}
          <div
            ref={currentChapterRef}
            className={
              highlightCurrentChapter
                ? "rounded-lg ring-2 ring-warning/60 transition-shadow duration-300"
                : "rounded-lg transition-shadow duration-300"
            }
          >
            <Accordion
              variant="panel"
              size="sm"
              icon="BookOpen"
              title="Current Chapter"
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
                    <strong>{chapterVerdict.title}.</strong>{" "}
                    {chapterVerdict.body}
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
          </div>

          {/* Earlier Story (Rolling Meta-Summary) */}
          {showEarlierStory ? (
            <Accordion
              variant="panel"
              size="sm"
              icon="Layers"
              title="Earlier Story"
              defaultOpen={isMetaStale || pendingOverflow.length > 0}
              badge={
                <Stack direction="row" align="center" gap="2xs">
                  {latestMeta ? (
                    <Badge variant="neutral" size="xs">
                      T{latestMeta.turnRange.start} – T
                      {latestMeta.turnRange.end}
                    </Badge>
                  ) : null}
                  {pendingOverflow.length > 0 ? (
                    <Badge variant="warning" size="xs" pill>
                      {pendingOverflow.length} pending
                    </Badge>
                  ) : isMetaStale ? (
                    <Badge variant="warning" size="xs" pill>
                      Stale
                    </Badge>
                  ) : null}
                </Stack>
              }
            >
              <Stack direction="column" align="stretch" gap="sm" fullWidth>
                {pendingOverflow.length > 0 ? (
                  <StatusMessage
                    variant="banner"
                    tone="warn"
                    icon="TriangleAlert"
                  >
                    {pendingOverflow.length} older{" "}
                    {pendingOverflow.length === 1 ? "chapter" : "chapters"} did
                    not finish compacting into Earlier Story yet. Use Re-compact
                    Earlier Story to consolidate them.
                  </StatusMessage>
                ) : isMetaStale ? (
                  <StatusMessage
                    variant="banner"
                    tone="warn"
                    icon="TriangleAlert"
                  >
                    A folded chapter&apos;s summary changed since Earlier Story
                    was last compacted. Edit it directly or re-compact to
                    refresh.
                  </StatusMessage>
                ) : null}

                {metaError ? (
                  <StatusMessage variant="banner" tone="err" icon="XCircle">
                    {metaError}
                  </StatusMessage>
                ) : null}

                {editingMeta && latestMeta ? (
                  <Stack direction="column" align="stretch" gap="xs" fullWidth>
                    <TextArea
                      label="Earlier Story summary"
                      size="sm"
                      rows={6}
                      value={metaDraft}
                      onChange={(e) => setMetaDraft(e.target.value)}
                      disabled={metaSaving}
                      fullWidth
                    />
                    <Stack direction="row" justify="end" gap="xs" fullWidth>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={cancelEditMeta}
                        disabled={metaSaving}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        leftIcon="Check"
                        isLoading={metaSaving}
                        disabled={metaSaving || !metaDraft.trim()}
                        onClick={() => void saveEditMeta()}
                      >
                        Save
                      </Button>
                    </Stack>
                  </Stack>
                ) : latestMeta ? (
                  <Text
                    as="p"
                    size="xs"
                    tone="secondary"
                    leading="relaxed"
                    preWrap
                  >
                    {latestMeta.summary}
                  </Text>
                ) : (
                  <Text as="p" size="xs" tone="muted">
                    No Earlier Story summary has been compacted yet.
                  </Text>
                )}

                <Separator spacing="none" />

                <Stack
                  direction="row"
                  align="center"
                  justify="between"
                  gap="xs"
                  wrap
                  fullWidth
                >
                  <Text size="xs" tone="muted">
                    {latestMeta
                      ? `Covers ${latestMeta.chapterIds.length} folded ${latestMeta.chapterIds.length === 1 ? "chapter" : "chapters"}`
                      : `${pendingOverflow.length} chapters ready to compact`}
                  </Text>
                  <Stack direction="row" align="center" gap="xs" wrap>
                    {latestMeta && !editingMeta ? (
                      <Button
                        variant="outline"
                        size="xs"
                        leftIcon="Pencil"
                        disabled={busy}
                        onClick={startEditMeta}
                      >
                        Edit
                      </Button>
                    ) : null}
                    <Button
                      variant="outline"
                      size="xs"
                      leftIcon="RefreshCw"
                      disabled={busy}
                      isLoading={metaRecompacting}
                      title="Rebuild Earlier Story from the current folded and overflow chapter summaries"
                      onClick={() => void handleRecompactMeta()}
                    >
                      {metaRecompacting
                        ? "Compacting…"
                        : "Re-compact Earlier Story"}
                    </Button>
                  </Stack>
                </Stack>
              </Stack>
            </Accordion>
          ) : null}

          {/* Archived Chapters */}
          {chapters.length > 0 ? (
            <Stack direction="column" align="stretch" gap="xs" fullWidth>
              {reversedChapters.map((ch) => {
                const isExpanded = expandedChapters.has(ch.id);
                const isEditing = editingChapterId === ch.id;
                const latestEdited = latestEditedByChapter.get(ch.id);
                const staleSignature =
                  latestEdited && latestEdited > chapterSummaryStamp(ch)
                    ? `${ch.id}:${latestEdited}`
                    : null;
                const staleNoteShown =
                  staleSignature !== null &&
                  staleDismissals[ch.id] !== staleSignature;
                return (
                  <Accordion
                    key={ch.id}
                    variant="panel"
                    size="sm"
                    icon="BookOpen"
                    title={ch.name}
                    open={isExpanded}
                    onOpenChange={(open) => setChapterExpanded(ch.id, open)}
                    badge={
                      <Stack direction="row" align="center" gap="2xs">
                        {staleNoteShown ? (
                          <Badge
                            variant="warning"
                            size="xs"
                            pill
                            title="Messages in this chapter were edited after its summary was written"
                          >
                            Stale
                          </Badge>
                        ) : null}
                        <Badge variant="neutral" size="xs">
                          T{ch.turnRange.start} – T{ch.turnRange.end}
                        </Badge>
                      </Stack>
                    }
                    summary={
                      !isExpanded && ch.shortDescription ? (
                        <Text size="xs" tone="muted" italic>
                          {ch.shortDescription}
                        </Text>
                      ) : undefined
                    }
                  >
                    <Stack
                      direction="column"
                      align="stretch"
                      gap="sm"
                      fullWidth
                    >
                      {staleNoteShown ? (
                        <StatusMessage
                          variant="banner"
                          tone="warn"
                          icon="TriangleAlert"
                          onDismiss={() =>
                            dismissStaleNote(ch.id, staleSignature)
                          }
                        >
                          This summary was written before a later edit to this
                          chapter&apos;s messages, so it may no longer match
                          them.
                        </StatusMessage>
                      ) : null}

                      {isEditing ? (
                        <Stack
                          direction="column"
                          align="stretch"
                          gap="xs"
                          fullWidth
                        >
                          {chapterEditError ? (
                            <StatusMessage
                              variant="banner"
                              tone="err"
                              icon="XCircle"
                            >
                              {chapterEditError}
                            </StatusMessage>
                          ) : null}
                          <TextInput
                            label="Chapter title"
                            size="sm"
                            value={chapterDraftName}
                            onChange={(e) =>
                              setChapterDraftName(e.target.value)
                            }
                            disabled={chapterSaving}
                            fullWidth
                          />
                          <TextInput
                            label="Short description"
                            size="sm"
                            value={chapterDraftShort}
                            onChange={(e) =>
                              setChapterDraftShort(e.target.value)
                            }
                            disabled={chapterSaving}
                            fullWidth
                          />
                          <TextArea
                            label="Full summary"
                            size="sm"
                            rows={6}
                            value={chapterDraftFull}
                            onChange={(e) =>
                              setChapterDraftFull(e.target.value)
                            }
                            disabled={chapterSaving}
                            fullWidth
                          />
                          <Stack
                            direction="row"
                            justify="end"
                            gap="xs"
                            fullWidth
                          >
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={cancelEditChapter}
                              disabled={chapterSaving}
                            >
                              Cancel
                            </Button>
                            <Button
                              variant="primary"
                              size="xs"
                              leftIcon="Check"
                              isLoading={chapterSaving}
                              disabled={
                                chapterSaving ||
                                !chapterDraftName.trim() ||
                                !chapterDraftFull.trim()
                              }
                              onClick={() => void saveEditChapter(ch.id)}
                            >
                              Save
                            </Button>
                          </Stack>
                        </Stack>
                      ) : (
                        <>
                          {ch.shortDescription ? (
                            <Text as="p" size="xs" tone="muted" italic>
                              {ch.shortDescription}
                            </Text>
                          ) : null}
                          <Text
                            as="p"
                            size="xs"
                            tone="secondary"
                            leading="relaxed"
                            preWrap
                          >
                            {ch.fullSummary}
                          </Text>
                        </>
                      )}

                      <Separator spacing="none" />

                      <Stack
                        direction="row"
                        align="center"
                        justify="between"
                        gap="xs"
                        wrap
                        fullWidth
                      >
                        <Text
                          size="xs"
                          tone="muted"
                          title={`Archived: ${ch.createdAt ? new Date(ch.createdAt).toLocaleString() : "Unknown"}${ch.summaryDurationMs ? ` (summarized in ${(ch.summaryDurationMs / 1000).toFixed(1)}s)` : ""}`}
                        >
                          {ch.createdAt
                            ? new Date(ch.createdAt).toLocaleDateString(
                                undefined,
                                {
                                  month: "short",
                                  day: "numeric",
                                  year: "numeric",
                                },
                              )
                            : ""}
                        </Text>

                        <Stack direction="row" align="center" gap="xs" wrap>
                          {!isEditing ? (
                            <Button
                              variant="outline"
                              size="xs"
                              leftIcon="Pencil"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditChapter(ch);
                              }}
                            >
                              Edit
                            </Button>
                          ) : null}
                          <Button
                            variant="outline"
                            size="xs"
                            leftIcon="RefreshCw"
                            disabled={busy || isEditing}
                            isLoading={resummarizingChapterId === ch.id}
                            title="Rewrite this chapter's summary from its messages"
                            onClick={(e) => {
                              e.stopPropagation();
                              onResummarizeChapter(ch.id);
                            }}
                          >
                            {resummarizingChapterId === ch.id
                              ? "Summarizing…"
                              : "Re-summarize"}
                          </Button>
                          <Button
                            variant="outline"
                            size="xs"
                            leftIcon="FileText"
                            onClick={(e) => {
                              e.stopPropagation();
                              onViewChapter(ch.id);
                            }}
                          >
                            View Transcript
                          </Button>
                          <Button
                            variant="danger"
                            size="xs"
                            leftIcon="Undo2"
                            disabled={busy}
                            title="Discard every chapter after this one and make it the running chapter again"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRevertToChapter(ch.id, ch.name);
                            }}
                          >
                            Revert to this Chapter
                          </Button>
                        </Stack>
                      </Stack>
                    </Stack>
                  </Accordion>
                );
              })}
            </Stack>
          ) : (
            <StatusMessage variant="inline" tone="neutral" icon="Layers">
              No archived chapters yet. When you close a chapter, its transcript
              and summary will be saved here.
            </StatusMessage>
          )}
        </Stack>
      </Card>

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
