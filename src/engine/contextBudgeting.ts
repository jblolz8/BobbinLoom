import type { MemoryEvent, MemoryLayers, Playthrough } from "../schemas";

export {
  DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH,
  MAX_LOREBOOK_RECURSION_DEPTH,
  collectLorebookEntries,
  compileLorebookRegexKey,
  makeLorebookTimingKey,
  pruneLorebookTimingStates,
  scanLorebooks,
  toActivatedLorebookEntryInfo,
  updateLorebookTimingRecord,
  updateTimingStates,
  validateLorebookRegexKey,
} from "./lorebookScanner";
export type {
  ActivatedEntry,
  CollectedLorebookEntry,
  LorebookActivationSource,
  LorebookInput,
  LorebookScanOptions,
  TimingStateLookup,
} from "./lorebookScanner";

function nowIso(): string {
  return new Date().toISOString();
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

const MEMORY_RETRIEVAL_BUDGET = 800;
/** Live memory events retained before older ones rotate into the compressed
 *  layer. Counted in events, never in chat messages — message count is not a
 *  proxy for memory pressure. */
export const MEMORY_ROTATION_THRESHOLD = 60;
/** Compressed-layer retention ceiling; older low-importance events are dropped first. */
export const COMPRESSED_EVENT_CAP = 50;
/** Minimum importance rating treated as a milestone preserved ahead of routine events on rotation. */
export const MILESTONE_IMPORTANCE_FLOOR = 4;
/** Moderate retrieval ranking bonus granted to pinned events within the memory budget. */
export const PINNED_EVENT_SCORE_BONUS = 5;

const QUERY_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "from",
  "your",
  "you",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "what",
  "when",
  "where",
  "who",
  "will",
  "would",
  "could",
  "should",
  "they",
  "them",
  "their",
  "she",
  "her",
  "him",
  "his",
  "its",
  "into",
  "out",
  "about",
  "just",
  "then",
  "than",
  "there",
  "here",
]);

/**
 * Build the shared memory query text from the player's current input and the
 * most recent visible chat messages. Used both for `/embeddings` queries (when
 * enabled) and for keyword-fallback scoring (when disabled or offline).
 */
export function buildMemoryQueryText(
  inputRaw: string,
  visibleMessages: readonly { content: string }[],
): string {
  const recent = visibleMessages
    .slice(-4)
    .map((m) => m.content.trim())
    .filter(Boolean);
  const trimmedInput = inputRaw.trim();
  const parts = trimmedInput ? [...recent, trimmedInput] : recent;
  return parts.join("\n");
}

function tokenizeQueryText(queryText?: string): Set<string> {
  const tokens = new Set<string>();
  if (!queryText) return tokens;
  const matches = queryText
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{3,}/gu);
  if (!matches) return tokens;
  for (const word of matches) {
    if (!QUERY_STOPWORDS.has(word)) {
      tokens.add(word);
    }
  }
  return tokens;
}

/**
 * Collect all memory events across active and archived layers, deduplicated by id.
 * Later layers win on id collisions: compressed -> recent (legacy) -> live memoryEvents.
 */
export function getAllMemoryEvents(
  state: Pick<Playthrough, "memoryEvents" | "memoryLayers">,
): MemoryEvent[] {
  const eventMap = new Map<string, MemoryEvent>();
  for (const layer of [
    state.memoryLayers?.compressed ?? [],
    state.memoryLayers?.recent ?? [],
    state.memoryEvents ?? [],
  ]) {
    for (const e of layer) {
      eventMap.set(e.id, e);
    }
  }
  return [...eventMap.values()];
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let maxA = 0;
  let maxB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0;
    const absA = Math.abs(va);
    const absB = Math.abs(vb);
    if (absA > maxA) maxA = absA;
    if (absB > maxB) maxB = absB;
  }
  if (maxA === 0 || maxB === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const sa = a[i] / maxA;
    const sb = b[i] / maxB;
    dot += sa * sb;
    normA += sa * sa;
    normB += sb * sb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!Number.isFinite(dot) || !Number.isFinite(denom) || denom === 0) {
    return 0;
  }
  const sim = dot / denom;
  return Number.isFinite(sim) ? sim : 0;
}

interface ScoredEvent {
  event: MemoryEvent;
  score: number;
}

interface KeywordScoringIndex {
  characterIds: Set<string>;
  characterNames: Set<string>;
  activeIds: Set<string>;
  questIds: Set<string>;
  flagSet: Set<string>;
  queryTokens: Set<string>;
}

function buildKeywordScoringIndex(
  state: Playthrough,
  queryText?: string,
): KeywordScoringIndex {
  const worldState = state.worldState ?? [];
  return {
    characterIds: new Set(state.characters.map((c) => c.id)),
    characterNames: new Set(state.characters.map((c) => c.name.toLowerCase())),
    activeIds: new Set(state.activeCharacters ?? []),
    questIds: new Set(worldState.map((q) => q.id)),
    flagSet: new Set(worldState.map((q) => q.name.toLowerCase())),
    queryTokens: tokenizeQueryText(queryText),
  };
}

function scoreEventKeyword(
  event: MemoryEvent,
  index: KeywordScoringIndex,
): number {
  const safeImportance = Number.isFinite(event.importance)
    ? event.importance
    : 3;
  let score = safeImportance * 3;
  if (event.pinned) {
    score += PINNED_EVENT_SCORE_BONUS;
  }

  if (
    event.characterInstanceId &&
    index.characterIds.has(event.characterInstanceId)
  ) {
    score += 8;
    if (index.activeIds.has(event.characterInstanceId)) score += 3;
  }
  for (const tag of event.tags) {
    const lowerTag = tag.toLowerCase();
    if (index.characterNames.has(lowerTag)) score += 6;
    if (index.questIds.has(tag)) score += 4;
    if (index.flagSet.has(lowerTag)) score += 4;
  }

  if (index.queryTokens.size > 0) {
    const eventTokens = tokenizeQueryText(
      `${event.summary} ${event.tags.join(" ")}`,
    );
    let matches = 0;
    for (const token of eventTokens) {
      if (index.queryTokens.has(token)) {
        matches++;
        if (matches >= 4) break;
      }
    }
    score += matches * 2.5;
  }

  const safeTurn = Number.isFinite(event.turn) ? Math.max(0, event.turn) : 0;
  score += Math.min(safeTurn / 5, 5);

  return score;
}

export function retrieveMemoriesVector(
  state: Playthrough,
  queryEmbedding: number[],
  queryText?: string,
  activeEmbeddingModel?: string | null,
): string {
  const allEvents = getAllMemoryEvents(state);
  if (allEvents.length === 0) return "";

  const normalizedActiveModel = activeEmbeddingModel?.trim() || null;
  const scoringIndex = buildKeywordScoringIndex(state, queryText);
  const scored: ScoredEvent[] = [];

  for (const event of allEvents) {
    let score = scoreEventKeyword(event, scoringIndex);

    const modelCompatible =
      !normalizedActiveModel ||
      !event.embeddingModel ||
      event.embeddingModel === normalizedActiveModel;

    if (
      modelCompatible &&
      event.embedding &&
      event.embedding.length > 0 &&
      queryEmbedding.length > 0 &&
      event.embedding.length === queryEmbedding.length
    ) {
      const similarity = cosineSimilarity(queryEmbedding, event.embedding);
      score += similarity * 10;
    }

    scored.push({ event, score: Number.isFinite(score) ? score : -Infinity });
  }

  scored.sort((a, b) => b.score - a.score);

  let estimatedTokens = 0;
  const selected: string[] = [];

  for (const { event } of scored) {
    const wordCount = event.summary.split(/\s+/).length;
    const eventTokens = wordCount * 4 + 10;
    if (estimatedTokens + eventTokens > MEMORY_RETRIEVAL_BUDGET) break;
    selected.push(`[T${event.turn}] ${event.summary}`);
    estimatedTokens += eventTokens;
  }

  return selected.length > 0
    ? "RELEVANT MEMORIES:\n" + selected.map((s) => `- ${s}`).join("\n")
    : "";
}

/** @deprecated Use retrieveMemoriesVector with a query embedding. */
export function retrieveMemories(
  _layers: MemoryLayers | undefined,
  state: Playthrough,
  _budget?: number,
): string {
  return retrieveMemoriesVector(state, []);
}

/**
 * Memory retention: once the live event set grows past `threshold`, older
 * events rotate into the compressed layer (capped at COMPRESSED_EVENT_CAP).
 * This is purely a memory-layer concern — messages are never hidden to make
 * room; the prompt's token budget decides what is sent.
 *
 * Returns `playthrough` unchanged (same reference) when below the threshold.
 */
export function rotateMemoryEvents(
  playthrough: Playthrough,
  threshold: number = MEMORY_ROTATION_THRESHOLD,
): Playthrough {
  if (playthrough.memoryEvents.length < threshold) return playthrough;
  const combined = getAllMemoryEvents(playthrough);
  let compressed: MemoryEvent[];
  if (combined.length <= COMPRESSED_EVENT_CAP) {
    compressed = combined;
  } else {
    const pinned = combined.filter((e) => e.pinned === true);
    const unpinnedMilestones = combined.filter(
      (e) => e.pinned !== true && e.importance >= MILESTONE_IMPORTANCE_FLOOR,
    );
    const unpinnedRoutine = combined.filter(
      (e) => e.pinned !== true && e.importance < MILESTONE_IMPORTANCE_FLOOR,
    );
    const milestoneBudget = Math.max(0, COMPRESSED_EVENT_CAP - pinned.length);
    const keptMilestones =
      milestoneBudget > 0 ? unpinnedMilestones.slice(-milestoneBudget) : [];
    const routineBudget = Math.max(
      0,
      COMPRESSED_EVENT_CAP - pinned.length - keptMilestones.length,
    );
    const keptRoutine =
      routineBudget > 0 ? unpinnedRoutine.slice(-routineBudget) : [];
    const keptIds = new Set<string>();
    for (const e of pinned) keptIds.add(e.id);
    for (const e of keptMilestones) keptIds.add(e.id);
    for (const e of keptRoutine) keptIds.add(e.id);
    compressed = combined.filter((e) => keptIds.has(e.id));
  }
  return {
    ...playthrough,
    memoryLayers: {
      recent: [],
      compressed: compressed.map((e) => clone(e)),
    },
    memoryEvents: [],
    updatedAt: nowIso(),
  };
}
