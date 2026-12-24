import { useEffect, useMemo, useState } from "react";
import { resolveActiveEmbeddingModel } from "../../../../../engine/embeddingModel";
import type { MemoryEvent, Playthrough } from "../../../../../schemas";
import {
  backfillMemoryEvents,
  createMemoryEvent,
  deleteMemoryEvent,
  updateMemoryEvent,
  type ProviderRegistry,
} from "../../../../api";
import {
  computeVectorCoverage,
  filterChapterEventGroups,
  groupEventsByChapter,
  normalizeEventDraftPayload,
  type MemoryEventDraft,
} from "../../../../engine/journalEvents";
import {
  Accordion,
  Badge,
  Button,
  Card,
  Icon,
  SearchBar,
  SimpleSelect,
  Stack,
  StatusMessage,
  SwitchRow,
  TagInput,
  Text,
  TextArea,
  TextInput,
  type SimpleSelectOption,
} from "../../../base";

const IMPORTANCE_OPTIONS: SimpleSelectOption[] = [
  { value: "1", label: "1★ — Minor detail" },
  { value: "2", label: "2★ — Routine beat" },
  { value: "3", label: "3★ — Notable event" },
  { value: "4", label: "4★ — Milestone (preserved)" },
  { value: "5", label: "5★ — Critical turning point" },
];

const IMPORTANCE_FILTER_OPTIONS: SimpleSelectOption[] = [
  { value: "0", label: "All" },
  { value: "1", label: "1★+" },
  { value: "2", label: "2★+" },
  { value: "3", label: "3★+" },
  { value: "4", label: "4★+" },
  { value: "5", label: "5★" },
];

function emptyDraft(turn: number): MemoryEventDraft {
  return {
    summary: "",
    turn: String(turn),
    type: "manual",
    importance: 3,
    tags: [],
    pinned: false,
  };
}

function draftFromEvent(event: MemoryEvent): MemoryEventDraft {
  return {
    summary: event.summary,
    turn: String(event.turn),
    type: event.type,
    importance: Math.max(1, Math.min(5, Math.round(event.importance))),
    tags: [...(event.tags ?? [])],
    pinned: Boolean(event.pinned),
  };
}

export type JournalEventLogCardProps = {
  playthrough: Playthrough;
  actionLoading?: boolean;
  onPlaythroughChange: (updated: Playthrough) => void;
  /** Shared provider registry from JournalTab (null when unloaded/failed). */
  providerRegistry: ProviderRegistry | null;
};

export function JournalEventLogCard({
  playthrough,
  actionLoading,
  onPlaythroughChange,
  providerRegistry,
}: JournalEventLogCardProps) {
  // Independent Event Log accordion state (all groups default collapsed; active filters
  // auto-expand matching groups while still allowing users to collapse individual groups).
  const [expandedEventGroups, setExpandedEventGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const [collapsedDuringFilter, setCollapsedDuringFilter] = useState<
    Set<string>
  >(() => new Set());
  const [eventSearch, setEventSearch] = useState("");
  const [minImportance, setMinImportance] = useState<number>(0);

  const trimmedSearch = eventSearch.trim();
  const hasActiveFilter = trimmedSearch.length > 0 || minImportance > 0;

  const [backfilling, setBackfilling] = useState(false);

  // Add / Edit / Delete / Pin state
  const [addingEvent, setAddingEvent] = useState(false);
  const [addDraft, setAddDraft] = useState<MemoryEventDraft>(() =>
    emptyDraft(playthrough.turn),
  );
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<MemoryEventDraft>(() =>
    emptyDraft(playthrough.turn),
  );
  const [busyEventId, setBusyEventId] = useState<string | null>(null);
  const [savingAdd, setSavingAdd] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [status, setStatus] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  // Clear per-filter manual collapses whenever the active filter criteria change.
  useEffect(() => {
    setCollapsedDuringFilter(new Set());
  }, [trimmedSearch, minImportance]);

  // Reset inline forms, filters, and accordion state when switching playthroughs.
  useEffect(() => {
    setAddingEvent(false);
    setAddDraft(emptyDraft(playthrough.turn));
    setEditingEventId(null);
    setConfirmDeleteId(null);
    setStatus(null);
    setEventSearch("");
    setMinImportance(0);
    setExpandedEventGroups(new Set());
    setCollapsedDuringFilter(new Set());
  }, [playthrough.id]);

  const chapterGroups = useMemo(
    () =>
      groupEventsByChapter({
        memoryEvents: playthrough.memoryEvents,
        memoryLayers: playthrough.memoryLayers,
        chapters: playthrough.chapters,
        storyMetaSummaries: playthrough.storyMetaSummaries,
      }),
    [
      playthrough.memoryEvents,
      playthrough.memoryLayers,
      playthrough.chapters,
      playthrough.storyMetaSummaries,
    ],
  );
  const events = useMemo(
    () => chapterGroups.flatMap((g) => g.events),
    [chapterGroups],
  );
  const filteredChapterGroups = useMemo(
    () => filterChapterEventGroups(chapterGroups, eventSearch, minImportance),
    [chapterGroups, eventSearch, minImportance],
  );

  const activeEmbeddingModel = useMemo(
    () => resolveActiveEmbeddingModel(providerRegistry),
    [providerRegistry],
  );
  const coverage = useMemo(
    () => computeVectorCoverage(events, activeEmbeddingModel),
    [events, activeEmbeddingModel],
  );

  function setEventGroupExpanded(groupKey: string, open: boolean) {
    setExpandedEventGroups((prev) => {
      const next = new Set(prev);
      if (open) next.add(groupKey);
      else next.delete(groupKey);
      return next;
    });
  }

  async function handleCreateEvent() {
    const normalized = normalizeEventDraftPayload(addDraft, playthrough.turn);
    if (!normalized.ok) {
      setStatus({ kind: "err", text: normalized.error });
      return;
    }
    setSavingAdd(true);
    setStatus(null);
    try {
      const res = await createMemoryEvent(playthrough.id, normalized.payload);
      onPlaythroughChange(res.state);
      setAddingEvent(false);
      setAddDraft(emptyDraft(res.state.turn));
      const metas = res.state.storyMetaSummaries ?? [];
      const latestMeta = metas.length > 0 ? metas[metas.length - 1] : undefined;
      const compactedChapterIds = new Set(latestMeta?.chapterIds ?? []);
      const targetGroupKey =
        res.event.chapterId && compactedChapterIds.has(res.event.chapterId)
          ? "compacted"
          : (res.event.chapterId ?? "current");
      setEventGroupExpanded(targetGroupKey, true);
      setCollapsedDuringFilter((prev) => {
        if (!prev.has(targetGroupKey)) return prev;
        const next = new Set(prev);
        next.delete(targetGroupKey);
        return next;
      });
    } catch (e) {
      setStatus({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSavingAdd(false);
    }
  }

  async function handleSaveEdit(eventId: string) {
    const normalized = normalizeEventDraftPayload(editDraft, playthrough.turn);
    if (!normalized.ok) {
      setStatus({ kind: "err", text: normalized.error });
      return;
    }
    setBusyEventId(eventId);
    setStatus(null);
    try {
      const res = await updateMemoryEvent(
        playthrough.id,
        eventId,
        normalized.payload,
      );
      onPlaythroughChange(res.state);
      setEditingEventId(null);
    } catch (e) {
      setStatus({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusyEventId(null);
    }
  }

  async function handleTogglePin(event: MemoryEvent) {
    setBusyEventId(event.id);
    setStatus(null);
    try {
      const res = await updateMemoryEvent(playthrough.id, event.id, {
        pinned: !event.pinned,
      });
      onPlaythroughChange(res.state);
    } catch (e) {
      setStatus({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusyEventId(null);
    }
  }

  async function handleDeleteEvent(eventId: string) {
    setBusyEventId(eventId);
    setStatus(null);
    try {
      const res = await deleteMemoryEvent(playthrough.id, eventId);
      onPlaythroughChange(res.state);
      setConfirmDeleteId(null);
      if (editingEventId === eventId) setEditingEventId(null);
    } catch (e) {
      setStatus({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusyEventId(null);
    }
  }

  async function handleBackfill(force = false) {
    setBackfilling(true);
    setStatus(null);
    try {
      const res = await backfillMemoryEvents(playthrough.id, { force });
      onPlaythroughChange(res.state);
      if (res.failedCount > 0) {
        setStatus({
          kind: "err",
          text: `Embedded ${res.embeddedCount} event${res.embeddedCount === 1 ? "" : "s"}, ${res.failedCount} failed (skipped ${res.skippedCount})${res.error ? ` — ${res.error}` : "."}`,
        });
      } else if (res.embeddedCount === 0) {
        setStatus({
          kind: "ok",
          text: "All events are already vectorized with the current embedding model.",
        });
      } else {
        setStatus({
          kind: "ok",
          text: `Vectorized ${res.embeddedCount} event${res.embeddedCount === 1 ? "" : "s"}${res.skippedCount > 0 ? ` (${res.skippedCount} already up to date)` : ""}.`,
        });
      }
    } catch (e) {
      setStatus({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBackfilling(false);
    }
  }

  function renderStars(importance: number) {
    const count = Math.max(1, Math.min(5, Math.round(importance)));
    return (
      <Stack
        direction="row"
        align="center"
        gap="2xs"
        title={`Importance: ${importance.toFixed(1)}/5`}
      >
        {Array.from({ length: 5 }).map((_, i) => (
          <Icon
            key={i}
            name="Star"
            size={11}
            style={{
              opacity: i < count ? 1 : 0.2,
              color: "var(--status-warning)",
              fill: i < count ? "currentColor" : "none",
            }}
          />
        ))}
      </Stack>
    );
  }

  function renderVectorPill() {
    if (coverage.mode === "keyword-only") {
      return null;
    }
    if (coverage.total === 0) {
      return (
        <Badge
          variant="info"
          size="xs"
          pill
          leftIcon="Database"
          title={`Embeddings active (${activeEmbeddingModel})`}
        >
          Vectors ready
        </Badge>
      );
    }
    if (coverage.mode === "ready") {
      return (
        <Badge
          variant="info"
          size="xs"
          pill
          leftIcon="Database"
          title={`All ${coverage.total} events vectorized with ${activeEmbeddingModel}`}
        >
          {coverage.embedded}/{coverage.total} vectorized
        </Badge>
      );
    }
    return (
      <Badge
        variant="warning"
        size="xs"
        pill
        leftIcon="Database"
        title={`${coverage.missing} unembedded, ${coverage.outdated} from a different model (active: ${activeEmbeddingModel})`}
      >
        {coverage.embedded}/{coverage.total} vectorized
      </Badge>
    );
  }

  function renderDraftFields(
    draft: MemoryEventDraft,
    setDraft: (updater: (prev: MemoryEventDraft) => MemoryEventDraft) => void,
    disabled: boolean,
  ) {
    return (
      <Stack direction="column" align="stretch" gap="xs" fullWidth>
        <TextArea
          size="sm"
          rows={3}
          value={draft.summary}
          onChange={(e) =>
            setDraft((prev) => ({ ...prev, summary: e.target.value }))
          }
          placeholder="Concise summary of what happened or should be remembered…"
          aria-label="Event Summary"
          disabled={disabled}
        />
        <Stack direction="row" align="end" gap="xs" wrap fullWidth>
          <Stack style={{ width: "5.5rem" }}>
            <TextInput
              size="sm"
              type="number"
              min={0}
              step={1}
              label="Turn"
              value={draft.turn}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, turn: e.target.value }))
              }
              disabled={disabled}
            />
          </Stack>
          <Stack flex1>
            <TextInput
              size="sm"
              label="Type"
              value={draft.type}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, type: e.target.value }))
              }
              placeholder="manual, plot, relation…"
              disabled={disabled}
            />
          </Stack>
          <Stack flex1>
            <SimpleSelect
              size="sm"
              variant="filled"
              fullWidth
              label="Importance"
              value={String(draft.importance)}
              options={IMPORTANCE_OPTIONS}
              onChange={(val) =>
                setDraft((prev) => ({ ...prev, importance: Number(val) || 3 }))
              }
              disabled={disabled}
              aria-label="Event Importance"
            />
          </Stack>
        </Stack>
        <TagInput
          label="Tags"
          value={draft.tags}
          onChange={(tags) => setDraft((prev) => ({ ...prev, tags }))}
          placeholder="Add tag and press Enter…"
          chipSize="xs"
          disabled={disabled}
        />
        <SwitchRow
          icon="Pin"
          title="Pin event"
          description="Exempt from rotation eviction and prioritized in memory recall."
          checked={draft.pinned}
          disabled={disabled}
          onChange={(e) =>
            setDraft((prev) => ({ ...prev, pinned: e.target.checked }))
          }
        />
      </Stack>
    );
  }

  return (
    <Card
      as="section"
      variant="elevated"
      padding="sm"
      layout="column"
      fullWidth
    >
      {/* Section Header + Vector Status + Actions */}
      <Stack
        direction="row"
        align="center"
        justify="between"
        gap="xs"
        wrap
        fullWidth
      >
        <Stack direction="row" align="center" gap="xs" wrap>
          <Icon name="Clock" size={15} />
          <Text
            as="h3"
            variant="label"
            size="xs"
            weight="semibold"
            tone="secondary"
            uppercase
          >
            Event Log
          </Text>
          <Badge variant="neutral" size="xs" pill>
            {events.length} event{events.length === 1 ? "" : "s"}
          </Badge>
          {renderVectorPill()}
        </Stack>
        <Stack direction="row" align="center" gap="2xs" wrap>
          {activeEmbeddingModel && events.length > 0 && (
            <Button
              variant={coverage.mode === "needs-backfill" ? "secondary" : "ghost"}
              size="xs"
              leftIcon="RefreshCw"
              disabled={backfilling || actionLoading}
              onClick={() =>
                void handleBackfill(coverage.mode === "ready")
              }
              title={
                coverage.mode === "needs-backfill"
                  ? `Embed ${coverage.missing + coverage.outdated} missing or outdated event(s) with ${activeEmbeddingModel}`
                  : `Force re-embed all ${coverage.total} event(s) with ${activeEmbeddingModel}`
              }
            >
              {backfilling
                ? "Embedding…"
                : coverage.mode === "needs-backfill"
                  ? `Backfill (${coverage.missing + coverage.outdated})`
                  : "Re-embed All"}
            </Button>
          )}
          <Button
            variant="secondary"
            size="xs"
            leftIcon="Plus"
            disabled={actionLoading || addingEvent}
            onClick={() => {
              setAddDraft(emptyDraft(playthrough.turn));
              setEditingEventId(null);
              setStatus(null);
              setAddingEvent(true);
            }}
          >
            Add Event
          </Button>
        </Stack>
      </Stack>

      {status && (
        <StatusMessage
          variant="banner"
          tone={status.kind}
          onDismiss={() => setStatus(null)}
        >
          {status.text}
        </StatusMessage>
      )}

      {/* Inline Add Event Form */}
      {addingEvent && (
        <Card variant="panel" padding="sm" layout="column" fullWidth>
          <Text as="h4" size="xs" weight="semibold" tone="primary">
            Add Memory Event
          </Text>
          {renderDraftFields(addDraft, setAddDraft, savingAdd)}
          <Stack direction="row" align="center" justify="end" gap="xs">
            <Button
              variant="ghost"
              size="xs"
              disabled={savingAdd}
              onClick={() => setAddingEvent(false)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="xs"
              leftIcon="Check"
              disabled={savingAdd}
              onClick={() => void handleCreateEvent()}
            >
              {savingAdd ? "Saving…" : "Save Event"}
            </Button>
          </Stack>
        </Card>
      )}

      {/* Filter Toolbar */}
      <Stack direction="row" align="center" gap="xs" fullWidth>
        <Stack flex1 className="min-w-0">
          <SearchBar
            value={eventSearch}
            onChange={setEventSearch}
            placeholder="Search events (turn, type, tag, text)…"
            size="sm"
          />
        </Stack>
        <div className="w-[74px] shrink-0">
          <SimpleSelect
            size="sm"
            variant="filled"
            fullWidth
            value={String(minImportance)}
            options={IMPORTANCE_FILTER_OPTIONS}
            onChange={(val) => setMinImportance(Number(val) || 0)}
            aria-label="Filter events by minimum importance"
          />
        </div>
      </Stack>

      {events.length === 0 ? (
        <StatusMessage variant="inline" tone="neutral" icon="CalendarX">
          No recorded events yet
        </StatusMessage>
      ) : filteredChapterGroups.length === 0 ? (
        <StatusMessage variant="inline" tone="neutral" icon="Search">
          No events match current filter criteria
        </StatusMessage>
      ) : (
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          {filteredChapterGroups.map((group) => {
            const groupKey = group.chapterId ?? "current";
            const isExpanded = hasActiveFilter
              ? !collapsedDuringFilter.has(groupKey)
              : expandedEventGroups.has(groupKey);
            return (
              <Accordion
                key={groupKey}
                variant="ghost"
                size="sm"
                icon={group.chapterId ? "BookOpen" : "Bookmark"}
                title={group.chapterName}
                open={isExpanded}
                onOpenChange={(open) => {
                  if (hasActiveFilter) {
                    setCollapsedDuringFilter((prev) => {
                      const next = new Set(prev);
                      if (open) next.delete(groupKey);
                      else next.add(groupKey);
                      return next;
                    });
                  } else {
                    setEventGroupExpanded(groupKey, open);
                  }
                }}
                badge={
                  <Stack direction="row" align="center" gap="2xs">
                    <Badge variant="neutral" size="xs" pill>
                      {group.events.length} event
                      {group.events.length !== 1 ? "s" : ""}
                    </Badge>
                    {group.turnRange ? (
                      <Badge variant="outline" size="xs">
                        T{group.turnRange.start} – T{group.turnRange.end}
                      </Badge>
                    ) : null}
                  </Stack>
                }
              >
                {isExpanded ? (
                  <Stack direction="column" align="stretch" gap="xs" fullWidth>
                    {group.events.map((e) => {
                    const isHigh = e.importance >= 4 && e.importance < 5;
                    const isCritical = e.importance >= 5;
                    const isEditing = editingEventId === e.id;
                    const isBusy = busyEventId === e.id;

                    return (
                      <Card
                        key={e.id}
                        variant="panel"
                        padding="xs"
                        layout="column"
                        fullWidth
                      >
                        {isEditing ? (
                          <Stack
                            direction="column"
                            align="stretch"
                            gap="xs"
                            fullWidth
                          >
                            {renderDraftFields(
                              editDraft,
                              setEditDraft,
                              isBusy,
                            )}
                            <Stack
                              direction="row"
                              align="center"
                              justify="end"
                              gap="xs"
                            >
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={isBusy}
                                onClick={() => setEditingEventId(null)}
                              >
                                Cancel
                              </Button>
                              <Button
                                variant="primary"
                                size="xs"
                                leftIcon="Check"
                                disabled={isBusy}
                                onClick={() => void handleSaveEdit(e.id)}
                              >
                                {isBusy ? "Saving…" : "Save"}
                              </Button>
                            </Stack>
                          </Stack>
                        ) : (
                          <>
                            <Stack
                              direction="row"
                              align="center"
                              justify="between"
                              gap="xs"
                              wrap
                              fullWidth
                            >
                              <Stack
                                direction="row"
                                align="center"
                                gap="xs"
                                wrap
                              >
                                <Badge
                                  variant={
                                    isCritical
                                      ? "danger"
                                      : isHigh
                                        ? "warning"
                                        : "accent"
                                  }
                                  size="xs"
                                >
                                  T{e.turn}
                                </Badge>
                                <Badge variant="outline" size="xs">
                                  {e.type}
                                </Badge>
                                {e.pinned && (
                                  <Badge
                                    variant="accent"
                                    size="xs"
                                    pill
                                    leftIcon="Pin"
                                  >
                                    Pinned
                                  </Badge>
                                )}
                              </Stack>
                              <Stack direction="row" align="center" gap="2xs">
                                {renderStars(e.importance)}
                                <Button
                                  variant={e.pinned ? "secondary" : "ghost"}
                                  size="xs"
                                  iconOnly
                                  disabled={isBusy || actionLoading}
                                  onClick={() => void handleTogglePin(e)}
                                  title={
                                    e.pinned
                                      ? "Unpin event"
                                      : "Pin event (immune to rotation eviction)"
                                  }
                                  aria-label={
                                    e.pinned ? "Unpin event" : "Pin event"
                                  }
                                >
                                  <Icon name="Pin" size={12} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  iconOnly
                                  disabled={isBusy || actionLoading}
                                  onClick={() => {
                                    setEditDraft(draftFromEvent(e));
                                    setEditingEventId(e.id);
                                    setConfirmDeleteId(null);
                                    setAddingEvent(false);
                                    setStatus(null);
                                  }}
                                  title="Edit event"
                                  aria-label="Edit event"
                                >
                                  <Icon name="Pencil" size={12} />
                                </Button>
                                {confirmDeleteId === e.id ? (
                                  <Stack
                                    direction="row"
                                    align="center"
                                    gap="2xs"
                                  >
                                    <Button
                                      variant="danger"
                                      size="xs"
                                      disabled={isBusy}
                                      onClick={() =>
                                        void handleDeleteEvent(e.id)
                                      }
                                    >
                                      Delete
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      disabled={isBusy}
                                      onClick={() => setConfirmDeleteId(null)}
                                    >
                                      Cancel
                                    </Button>
                                  </Stack>
                                ) : (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    iconOnly
                                    disabled={isBusy || actionLoading}
                                    onClick={() => setConfirmDeleteId(e.id)}
                                    title="Delete event"
                                    aria-label="Delete event"
                                  >
                                    <Icon name="Trash2" size={12} />
                                  </Button>
                                )}
                              </Stack>
                            </Stack>
                            <Text
                              as="p"
                              size="xs"
                              tone="secondary"
                              leading="snug"
                            >
                              {e.summary}
                            </Text>
                            {e.tags && e.tags.length > 0 ? (
                              <Stack
                                direction="row"
                                align="center"
                                gap="2xs"
                                wrap
                              >
                                {e.tags.map((tag) => (
                                  <Badge
                                    key={tag}
                                    variant="neutral"
                                    size="xs"
                                    pill
                                    style={{ cursor: "pointer" }}
                                    onClick={() => setEventSearch(tag)}
                                    title={`Filter Event Log by "${tag}"`}
                                  >
                                    {tag}
                                  </Badge>
                                ))}
                              </Stack>
                            ) : null}
                          </>
                        )}
                      </Card>
                    );
                  })}
                  </Stack>
                ) : null}
              </Accordion>
            );
          })}
        </Stack>
      )}
    </Card>
  );
}
