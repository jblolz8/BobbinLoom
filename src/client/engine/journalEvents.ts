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
