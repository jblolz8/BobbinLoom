import type { Chapter, MemoryEvent, Playthrough } from "../schemas";
import { getAllMemoryEvents } from "./contextBudgeting";

function nowIso(): string {
  return new Date().toISOString();
}

function cloneEvent(event: MemoryEvent): MemoryEvent {
  return {
    ...event,
    tags: [...event.tags],
    ...(event.embedding ? { embedding: [...event.embedding] } : {}),
  };
}

function clampImportance(value: number): number {
  if (!Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(5, Math.round(value)));
}

function normalizeTags(tags?: readonly string[]): string[] {
  if (!tags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Find the archived chapter whose `turnRange` contains `turn`, or `undefined`
 * if `turn` belongs to the active (unarchived) chapter.
 */
function resolveChapterIdForTurn(
  chapters: readonly Chapter[] | undefined,
  turn: number,
): string | undefined {
  if (!chapters || chapters.length === 0) return undefined;
  for (const ch of chapters) {
    if (turn >= ch.turnRange.start && turn <= ch.turnRange.end) {
      return ch.id;
    }
  }
  return undefined;
}

function syncChaptersEventMembership(
  chapters: readonly Chapter[],
  eventId: string,
  targetChapterId: string | undefined,
): Chapter[] {
  let changed = false;
  const nextChapters = chapters.map((ch) => {
    const hasId = ch.memoryEventIds.includes(eventId);
    const shouldHave = targetChapterId !== undefined && ch.id === targetChapterId;
    if (hasId === shouldHave) return ch;
    changed = true;
    return {
      ...ch,
      memoryEventIds: shouldHave
        ? [...ch.memoryEventIds, eventId]
        : ch.memoryEventIds.filter((id) => id !== eventId),
    };
  });
  return changed ? nextChapters : (chapters as Chapter[]);
}

export interface CreateMemoryEventInput {
  id?: string;
  summary: string;
  turn?: number;
  type?: string;
  importance?: number;
  tags?: string[];
  pinned?: boolean;
  characterInstanceId?: string;
  chapterId?: string;
  embedding?: number[];
  embeddingModel?: string;
  createdAt?: string;
}

export interface UpdateMemoryEventPatch {
  summary?: string;
  turn?: number;
  type?: string;
  importance?: number;
  tags?: string[];
  pinned?: boolean;
  characterInstanceId?: string | null;
  embedding?: number[] | null;
  embeddingModel?: string | null;
}

export interface MemoryEmbeddingUpdate {
  embedding: number[];
  embeddingModel?: string;
  /** Optional summary guard: when provided, `applyMemoryEmbeddings` skips
   *  stamping if the event's summary changed while embedding was in flight. */
  expectedSummary?: string;
}

/**
 * Look up a memory event by ID across all active and archived layers
 * using the same precedence as `getAllMemoryEvents`.
 */
export function findMemoryEventById(
  state: Pick<Playthrough, "memoryEvents" | "memoryLayers">,
  eventId: string,
): MemoryEvent | null {
  for (const event of getAllMemoryEvents(state)) {
    if (event.id === eventId) return event;
  }
  return null;
}

/**
 * Purely append a new memory event to `playthrough.memoryEvents` using
 * structural sharing (never cloning `snapshots` or `messages`). Automatically
 * attributes historical turns to their enclosing archived chapter and syncs
 * `chapters[].memoryEventIds`.
 */
export function addMemoryEvent(
  playthrough: Playthrough,
  input: CreateMemoryEventInput,
): { playthrough: Playthrough; event: MemoryEvent } {
  const timestamp = input.createdAt ?? nowIso();
  const resolvedTurn =
    typeof input.turn === "number" && Number.isFinite(input.turn)
      ? Math.max(0, Math.floor(input.turn))
      : playthrough.turn;
  const resolvedChapterId =
    input.chapterId ?? resolveChapterIdForTurn(playthrough.chapters, resolvedTurn);

  const event: MemoryEvent = {
    id: input.id ?? crypto.randomUUID(),
    playthroughId: playthrough.id,
    branchId: playthrough.branchId,
    ...(input.characterInstanceId
      ? { characterInstanceId: input.characterInstanceId }
      : {}),
    turn: resolvedTurn,
    type: input.type?.trim() || "manual",
    summary: input.summary.trim(),
    importance: clampImportance(input.importance ?? 3),
    tags: normalizeTags(input.tags),
    ...(resolvedChapterId ? { chapterId: resolvedChapterId } : {}),
    ...(input.embedding && input.embedding.length > 0
      ? { embedding: [...input.embedding] }
      : {}),
    ...(input.embeddingModel ? { embeddingModel: input.embeddingModel } : {}),
    ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
    turnCurated: true,
    createdAt: timestamp,
  };

  const nextChapters = resolvedChapterId
    ? syncChaptersEventMembership(
        playthrough.chapters ?? [],
        event.id,
        resolvedChapterId,
      )
    : playthrough.chapters;

  const next: Playthrough = {
    ...playthrough,
    memoryEvents: [...playthrough.memoryEvents, event],
    ...(nextChapters !== playthrough.chapters ? { chapters: nextChapters } : {}),
    updatedAt: nowIso(),
  };
  return { playthrough: next, event: cloneEvent(event) };
}

/**
 * Purely update a memory event across all layers (`memoryEvents`,
 * `memoryLayers.compressed`, `memoryLayers.recent`) using structural sharing.
 * - Clears stale `embedding` & `embeddingModel` if `summary` changes without a
 *   replacement vector.
 * - Marks `turnCurated: true` and reconciles `chapterId` + `chapters[].memoryEventIds`
 *   when `turn` is explicitly edited.
 */
export function updateMemoryEvent(
  playthrough: Playthrough,
  eventId: string,
  patch: UpdateMemoryEventPatch,
): { playthrough: Playthrough; event: MemoryEvent } | null {
  let matched: MemoryEvent | null = null;
  let chapterTargetForSync: string | undefined;
  let shouldSyncChapters = false;

  const applyToEvent = (event: MemoryEvent): MemoryEvent => {
    const nextSummary =
      patch.summary !== undefined ? patch.summary.trim() : event.summary;
    const summaryChanged = nextSummary !== event.summary;
    const turnEdited = patch.turn !== undefined && Number.isFinite(patch.turn);
    const nextTurn = turnEdited
      ? Math.max(0, Math.floor(patch.turn!))
      : event.turn;

    const updated: MemoryEvent = {
      ...cloneEvent(event),
      summary: nextSummary,
      turn: nextTurn,
      ...(patch.type !== undefined
        ? { type: patch.type.trim() || event.type }
        : {}),
      ...(patch.importance !== undefined
        ? { importance: clampImportance(patch.importance) }
        : {}),
      ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(turnEdited ? { turnCurated: true } : {}),
    };

    if (turnEdited) {
      const resolvedChapterId = resolveChapterIdForTurn(
        playthrough.chapters,
        nextTurn,
      );
      if (resolvedChapterId) {
        updated.chapterId = resolvedChapterId;
      } else {
        delete updated.chapterId;
      }
      chapterTargetForSync = resolvedChapterId;
      shouldSyncChapters = true;
    }

    if (patch.characterInstanceId === null) {
      delete updated.characterInstanceId;
    } else if (patch.characterInstanceId !== undefined) {
      updated.characterInstanceId = patch.characterInstanceId;
    }

    if (patch.embedding === null) {
      delete updated.embedding;
      delete updated.embeddingModel;
    } else if (patch.embedding !== undefined) {
      if (patch.embedding.length > 0) {
        updated.embedding = [...patch.embedding];
        if (patch.embeddingModel) {
          updated.embeddingModel = patch.embeddingModel;
        } else {
          delete updated.embeddingModel;
        }
      } else {
        delete updated.embedding;
        delete updated.embeddingModel;
      }
    } else if (summaryChanged) {
      delete updated.embedding;
      delete updated.embeddingModel;
    }

    return updated;
  };

  const patchLayer = (
    layer: readonly MemoryEvent[] | undefined,
  ): { items: MemoryEvent[] | undefined; changed: boolean } => {
    if (!layer) return { items: undefined, changed: false };
    let layerChanged = false;
    const items = layer.map((ev) => {
      if (ev.id !== eventId) return ev;
      layerChanged = true;
      const nextEv = applyToEvent(ev);
      matched = nextEv;
      return nextEv;
    });
    return { items: layerChanged ? items : (layer as MemoryEvent[]), changed: layerChanged };
  };

  // Match `getAllMemoryEvents` precedence so `matched` reflects the winning copy.
  const compRes = patchLayer(playthrough.memoryLayers?.compressed);
  const recentRes = patchLayer(playthrough.memoryLayers?.recent);
  const liveRes = patchLayer(playthrough.memoryEvents);

  if (!matched) return null;

  const nextMemoryLayers =
    playthrough.memoryLayers && (compRes.changed || recentRes.changed)
      ? {
          recent: recentRes.items ?? playthrough.memoryLayers.recent,
          compressed: compRes.items ?? playthrough.memoryLayers.compressed,
        }
      : playthrough.memoryLayers;

  const nextChapters = shouldSyncChapters
    ? syncChaptersEventMembership(
        playthrough.chapters ?? [],
        eventId,
        chapterTargetForSync,
      )
    : playthrough.chapters;

  const next: Playthrough = {
    ...playthrough,
    memoryEvents: liveRes.items ?? playthrough.memoryEvents,
    ...(nextMemoryLayers !== playthrough.memoryLayers
      ? { memoryLayers: nextMemoryLayers }
      : {}),
    ...(nextChapters !== playthrough.chapters ? { chapters: nextChapters } : {}),
    updatedAt: nowIso(),
  };

  return { playthrough: next, event: cloneEvent(matched) };
}

/**
 * Purely remove a memory event across all layers (`memoryEvents`,
 * `memoryLayers.compressed`, `memoryLayers.recent`) and scrub its ID from every
 * `chapters[].memoryEventIds` using structural sharing.
 */
export function deleteMemoryEvent(
  playthrough: Playthrough,
  eventId: string,
): { playthrough: Playthrough; deleted: boolean } {
  const filterLayer = (
    layer: readonly MemoryEvent[],
  ): { items: MemoryEvent[]; removed: boolean } => {
    const items = layer.filter((e) => e.id !== eventId);
    return {
      items: items.length !== layer.length ? items : (layer as MemoryEvent[]),
      removed: items.length !== layer.length,
    };
  };

  const liveRes = filterLayer(playthrough.memoryEvents);
  const compRes = playthrough.memoryLayers
    ? filterLayer(playthrough.memoryLayers.compressed)
    : { items: [], removed: false };
  const recentRes = playthrough.memoryLayers
    ? filterLayer(playthrough.memoryLayers.recent)
    : { items: [], removed: false };

  const deleted = liveRes.removed || compRes.removed || recentRes.removed;
  if (!deleted) return { playthrough, deleted: false };

  const nextMemoryLayers =
    playthrough.memoryLayers && (compRes.removed || recentRes.removed)
      ? {
          recent: recentRes.items,
          compressed: compRes.items,
        }
      : playthrough.memoryLayers;

  const nextChapters = syncChaptersEventMembership(
    playthrough.chapters ?? [],
    eventId,
    undefined,
  );

  const next: Playthrough = {
    ...playthrough,
    memoryEvents: liveRes.items,
    ...(nextMemoryLayers !== playthrough.memoryLayers
      ? { memoryLayers: nextMemoryLayers }
      : {}),
    ...(nextChapters !== playthrough.chapters ? { chapters: nextChapters } : {}),
    updatedAt: nowIso(),
  };

  return { playthrough: next, deleted: true };
}

/**
 * Purely stamp embedding vectors & model provenance onto events across all
 * layers using structural sharing. When `update.expectedSummary` is set, skips
 * any event whose `summary` changed concurrently while embedding was in flight.
 */
export function applyMemoryEmbeddings(
  playthrough: Playthrough,
  updates: ReadonlyMap<string, MemoryEmbeddingUpdate>,
  appliedIds?: Set<string>,
): Playthrough {
  if (updates.size === 0) return playthrough;

  const stampLayer = (
    layer: readonly MemoryEvent[] | undefined,
  ): { items: MemoryEvent[] | undefined; changed: boolean } => {
    if (!layer) return { items: undefined, changed: false };
    let layerChanged = false;
    const items = layer.map((event) => {
      const update = updates.get(event.id);
      if (!update || update.embedding.length === 0) return event;
      if (
        update.expectedSummary !== undefined &&
        event.summary !== update.expectedSummary
      ) {
        return event;
      }
      layerChanged = true;
      appliedIds?.add(event.id);
      const nextEvent: MemoryEvent = {
        ...cloneEvent(event),
        embedding: [...update.embedding],
      };
      if (update.embeddingModel) {
        nextEvent.embeddingModel = update.embeddingModel;
      } else {
        delete nextEvent.embeddingModel;
      }
      return nextEvent;
    });
    return { items: layerChanged ? items : (layer as MemoryEvent[]), changed: layerChanged };
  };

  const compRes = stampLayer(playthrough.memoryLayers?.compressed);
  const recentRes = stampLayer(playthrough.memoryLayers?.recent);
  const liveRes = stampLayer(playthrough.memoryEvents);

  let swipeArtifactsChanged = false;
  let nextHeadSwipeState = playthrough.headSwipeState;
  if (playthrough.headSwipeState) {
    const nextCandidates = playthrough.headSwipeState.candidates.map(
      (candidate) => {
        if (
          !candidate.newEventArtifacts ||
          candidate.newEventArtifacts.length === 0
        ) {
          return candidate;
        }
        const artRes = stampLayer(candidate.newEventArtifacts);
        if (!artRes.changed) return candidate;
        swipeArtifactsChanged = true;
        return {
          ...candidate,
          newEventArtifacts: artRes.items ?? candidate.newEventArtifacts,
        };
      },
    );
    if (swipeArtifactsChanged) {
      nextHeadSwipeState = {
        ...playthrough.headSwipeState,
        candidates: nextCandidates,
      };
    }
  }

  if (
    !compRes.changed &&
    !recentRes.changed &&
    !liveRes.changed &&
    !swipeArtifactsChanged
  ) {
    return playthrough;
  }

  const nextMemoryLayers =
    playthrough.memoryLayers && (compRes.changed || recentRes.changed)
      ? {
          recent: recentRes.items ?? playthrough.memoryLayers.recent,
          compressed: compRes.items ?? playthrough.memoryLayers.compressed,
        }
      : playthrough.memoryLayers;

  return {
    ...playthrough,
    memoryEvents: liveRes.items ?? playthrough.memoryEvents,
    ...(nextMemoryLayers !== playthrough.memoryLayers
      ? { memoryLayers: nextMemoryLayers }
      : {}),
    ...(swipeArtifactsChanged && nextHeadSwipeState
      ? { headSwipeState: nextHeadSwipeState }
      : {}),
    updatedAt: nowIso(),
  };
}
