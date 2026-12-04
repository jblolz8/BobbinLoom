import type { MemoryEvent, Playthrough } from "../../schemas";
import { getAllMemoryEvents } from "../../engine/contextBudgeting";

export type JournalEventGroup = {
  chapterId: string | null;
  chapterName: string;
  turnRange?: { start: number; end: number };
  events: MemoryEvent[];
};

/**
 * Returns all deduplicated memory events across live and compressed layers,
 * ordered newest turn first.
 */
export function getSortedMemoryEvents(
  playthrough: Pick<Playthrough, "memoryEvents" | "memoryLayers">,
): MemoryEvent[] {
  return getAllMemoryEvents(playthrough).sort((a, b) => b.turn - a.turn);
}

/**
 * Groups deduplicated memory events into:
 * 1. Current Chapter (untagged events)
 * 2. Uncompacted archived chapters (newest first, omitting chapters with 0 events)
 * 3. Compacted Earlier Story chapters (when folded chapters still have events)
 */
export function groupEventsByChapter(
  playthrough: Pick<
    Playthrough,
    "memoryEvents" | "memoryLayers" | "chapters" | "storyMetaSummaries"
  >,
): JournalEventGroup[] {
  const all = getAllMemoryEvents(playthrough);

  const currentEvents: MemoryEvent[] = [];
  const archiveMap = new Map<string, MemoryEvent[]>();

  for (const e of all) {
    if (e.chapterId) {
      const bucket = archiveMap.get(e.chapterId) ?? [];
      bucket.push(e);
      archiveMap.set(e.chapterId, bucket);
    } else {
      currentEvents.push(e);
    }
  }

  const metas = playthrough.storyMetaSummaries ?? [];
  const foldedIds = new Set<string>();
  for (const m of metas) {
    for (const id of m.chapterIds) foldedIds.add(id);
  }

  const groups: JournalEventGroup[] = [
    {
      chapterId: null,
      chapterName: "Current Chapter",
      events: currentEvents.sort((a, b) => b.turn - a.turn),
    },
  ];

  const archived = [...(playthrough.chapters ?? [])].reverse();
  for (const ch of archived) {
    if (foldedIds.has(ch.id)) continue;
    const chEvents = archiveMap.get(ch.id) ?? [];
    if (chEvents.length === 0) continue;
    groups.push({
      chapterId: ch.id,
      chapterName: ch.name,
      turnRange: ch.turnRange,
      events: chEvents.sort((a, b) => b.turn - a.turn),
    });
  }

  if (metas.length > 0) {
    const latest = metas[metas.length - 1];
    const metaEvents: MemoryEvent[] = [];
    for (const id of latest.chapterIds) {
      const evts = archiveMap.get(id) ?? [];
      for (const e of evts) metaEvents.push(e);
    }
    if (metaEvents.length > 0) {
      const count = latest.chapterIds.length;
      groups.push({
        chapterId: "compacted",
        chapterName: `Earlier Story (${count} ${count === 1 ? "chapter" : "chapters"})`,
        turnRange: latest.turnRange,
        events: metaEvents.sort((a, b) => b.turn - a.turn),
      });
    }
  }

  return groups;
}

/**
 * Filters chapter-grouped Event Log entries by minimum importance and search query
 * (matching summary, event type, turn token `T<n>`, or any event tag).
 */
export function filterChapterEventGroups(
  groups: readonly JournalEventGroup[],
  search: string,
  minImportance: number,
): JournalEventGroup[] {
  const query = search.trim().toLowerCase();
  return groups
    .map((group) => {
      const filteredEvents = group.events.filter((e) => {
        if (minImportance > 0 && e.importance < minImportance) return false;
        if (query) {
          const matchSummary = e.summary?.toLowerCase().includes(query);
          const matchType = e.type?.toLowerCase().includes(query);
          const matchTurn = `t${e.turn}`.toLowerCase().includes(query);
          const matchTag = e.tags?.some((t) =>
            t.toLowerCase().includes(query),
          );
          if (!matchSummary && !matchType && !matchTurn && !matchTag) {
            return false;
          }
        }
        return true;
      });
      return {
        ...group,
        events: filteredEvents,
      };
    })
    .filter(
      (group) =>
        group.events.length > 0 ||
        (!query && minImportance === 0 && group.chapterId === null),
    );
}

export type VectorCoverageMode = "keyword-only" | "ready" | "needs-backfill";

export type VectorCoverage = {
  total: number;
  embedded: number;
  outdated: number;
  missing: number;
  mode: VectorCoverageMode;
};

/**
 * Pure coverage summary for the Event Log vectorized status pill and
 * Re-embed / Backfill action.
 */
export function computeVectorCoverage(
  events: readonly MemoryEvent[],
  activeEmbeddingModel: string | null | undefined,
): VectorCoverage {
  const total = events.length;
  const activeModel = activeEmbeddingModel?.trim() || null;

  if (!activeModel) {
    let embedded = 0;
    let missing = 0;
    for (const e of events) {
      if (e.embedding && e.embedding.length > 0) {
        embedded += 1;
      } else {
        missing += 1;
      }
    }
    return {
      total,
      embedded,
      outdated: 0,
      missing,
      mode: "keyword-only",
    };
  }

  let embedded = 0;
  let outdated = 0;
  let missing = 0;
  for (const e of events) {
    if (!e.embedding || e.embedding.length === 0) {
      missing += 1;
    } else if (e.embeddingModel !== activeModel) {
      outdated += 1;
    } else {
      embedded += 1;
    }
  }

  return {
    total,
    embedded,
    outdated,
    missing,
    mode: outdated > 0 || missing > 0 ? "needs-backfill" : "ready",
  };
}

export type MemoryEventDraft = {
  summary: string;
  turn: string;
  type: string;
  importance: number;
  tags: string[];
  pinned: boolean;
};

export type NormalizedMemoryEventDraft =
  | {
      ok: true;
      payload: {
        summary: string;
        turn: number;
        type: string;
        importance: number;
        tags: string[];
        pinned: boolean;
      };
    }
  | { ok: false; error: string };

/**
 * Validate and normalize an Event Log Add/Edit form draft before sending to
 * the server API.
 */
export function normalizeEventDraftPayload(
  draft: MemoryEventDraft,
  fallbackTurn: number,
): NormalizedMemoryEventDraft {
  const summary = draft.summary.trim();
  if (!summary) {
    return { ok: false, error: "Event summary is required." };
  }
  const parsedTurn =
    draft.turn.trim() === "" ? fallbackTurn : Number(draft.turn.trim());
  if (
    !Number.isFinite(parsedTurn) ||
    !Number.isInteger(parsedTurn) ||
    parsedTurn < 0
  ) {
    return { ok: false, error: "Turn must be a non-negative whole number." };
  }
  const turn = parsedTurn === 0 ? 0 : parsedTurn;
  const type = draft.type.trim() || "manual";
  const importance = Number.isFinite(draft.importance)
    ? Math.max(1, Math.min(5, Math.round(draft.importance)))
    : 3;
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of draft.tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(trimmed);
  }
  return {
    ok: true,
    payload: {
      summary,
      turn,
      type,
      importance,
      tags,
      pinned: draft.pinned,
    },
  };
}
