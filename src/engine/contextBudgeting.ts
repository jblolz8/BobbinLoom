import type {
  EntryTimingState,
  LorebookEntry,
  MemoryEvent,
  MemoryLayers,
  Playthrough,
} from "../schemas";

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

export interface ActivatedEntry {
  entry: LorebookEntry;
  matchedKeys: string[];
  activationSource: "keyword" | "constant" | "sticky";
}

export interface LorebookScanOptions {
  messages: Array<{ role: string; content: string }>;
  entries: LorebookEntry[];
  lorebookDefaults: {
    scanDepth: number;
    caseSensitive: boolean;
    matchWholeWords: boolean;
  };
  timingStates?: Map<number, EntryTimingState>;
  currentMessageIndex?: number;
}

function buildScanText(
  messages: Array<{ role: string; content: string }>,
  scanDepth: number,
): string {
  if (scanDepth <= 0) return messages.map((m) => m.content).join("\n");
  return messages
    .slice(-scanDepth)
    .map((m) => m.content)
    .join("\n");
}

function checkTiming(entry: LorebookEntry, timing?: EntryTimingState): boolean {
  if (!timing) return !(entry.delay > 0);
  if (entry.delay > 0 && timing.delayRemaining > 0) return false;
  if (entry.cooldown > 0 && timing.cooldownRemaining > 0) return false;
  return true;
}

function passesProbability(entry: LorebookEntry): boolean {
  if (!entry.useProbability || entry.probability >= 100) return true;
  return Math.random() * 100 < entry.probability;
}

function matchSingleKey(
  key: string,
  text: string,
  options: {
    caseSensitive: boolean;
    matchWholeWords: boolean;
    useRegex: boolean;
  },
): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;

  try {
    if (options.useRegex) {
      const flags = options.caseSensitive ? "g" : "gi";
      return new RegExp(trimmed, flags).test(text);
    }

    const needle = options.caseSensitive ? trimmed : trimmed.toLowerCase();
    const haystack = options.caseSensitive ? text : text.toLowerCase();

    if (options.matchWholeWords) {
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const boundaryRegex = new RegExp(
        `(?<!\\p{L}|\\p{N}|_)${escaped}(?!\\p{L}|\\p{N}|_)`,
        "u",
      );
      return boundaryRegex.test(haystack);
    }

    return haystack.includes(needle);
  } catch {
    return text.toLowerCase().includes(trimmed.toLowerCase());
  }
}

function matchPrimaryKeys(
  keys: string[],
  text: string,
  options: {
    caseSensitive: boolean;
    matchWholeWords: boolean;
    useRegex: boolean;
  },
): { matched: boolean; matchedKeys: string[] } {
  const matchedKeys: string[] = [];
  for (const key of keys) {
    if (matchSingleKey(key, text, options)) {
      matchedKeys.push(key);
    }
  }
  return { matched: matchedKeys.length > 0, matchedKeys };
}

function matchSecondaryKeys(
  secondaryKeys: string[],
  text: string,
  logic: number,
  options: {
    caseSensitive: boolean;
    matchWholeWords: boolean;
    useRegex: boolean;
  },
): boolean {
  if (secondaryKeys.length === 0) return true;

  const results = secondaryKeys.map((k) => matchSingleKey(k, text, options));
  const hasAny = results.some(Boolean);
  const hasAll = results.every(Boolean);

  switch (logic) {
    case 0:
      return hasAny;
    case 1:
      return !hasAll;
    case 2:
      return !hasAny;
    case 3:
      return hasAll;
    default:
      return hasAny;
  }
}

export function scanLorebooks(options: LorebookScanOptions): ActivatedEntry[] {
  const { messages, entries, lorebookDefaults, timingStates } = options;
  const activated: ActivatedEntry[] = [];

  const sorted = [...entries]
    .filter((e) => !e.disable)
    .sort((a, b) => a.order - b.order);

  for (const entry of sorted) {
    const timing = timingStates?.get(entry.uid);
    if (!checkTiming(entry, timing)) continue;

    if (timing && timing.stickyCount > 0) {
      activated.push({
        entry,
        matchedKeys: ["[sticky]"],
        activationSource: "sticky",
      });
      continue;
    }

    if (entry.constant) {
      if (!passesProbability(entry)) continue;
      activated.push({
        entry,
        matchedKeys: ["[constant]"],
        activationSource: "constant",
      });
      continue;
    }

    if (!entry.key || entry.key.length === 0) continue;

    const scanDepth = entry.scanDepth ?? lorebookDefaults.scanDepth;
    const scanText = buildScanText(messages, scanDepth);

    const matchOpts = {
      caseSensitive: Boolean(
        entry.caseSensitive || lorebookDefaults.caseSensitive,
      ),
      matchWholeWords: Boolean(
        entry.matchWholeWords || lorebookDefaults.matchWholeWords,
      ),
      useRegex: entry.useRegex,
    };

    const { matched, matchedKeys } = matchPrimaryKeys(
      entry.key,
      scanText,
      matchOpts,
    );
    if (!matched) continue;

    if (entry.selective && entry.keysecondary.length > 0) {
      if (
        !matchSecondaryKeys(
          entry.keysecondary,
          scanText,
          entry.selectiveLogic,
          matchOpts,
        )
      )
        continue;
    }

    if (!passesProbability(entry)) continue;

    activated.push({
      entry,
      matchedKeys,
      activationSource: "keyword",
    });
  }

  return activated.sort((a, b) => a.entry.order - b.entry.order);
}

export function updateTimingStates(
  entries: LorebookEntry[],
  activatedEntries: ActivatedEntry[],
  previousStates: Map<number, EntryTimingState>,
  currentMessageIndex: number,
): Map<number, EntryTimingState> {
  const nextStates = new Map<number, EntryTimingState>();
  const activatedUids = new Set(activatedEntries.map((a) => a.entry.uid));

  for (const entry of entries) {
    if (entry.sticky <= 0 && entry.cooldown <= 0 && entry.delay <= 0) continue;

    const prev = previousStates.get(entry.uid);
    const state: EntryTimingState = prev
      ? { ...prev }
      : {
          lastActivatedAt: null,
          stickyCount: 0,
          cooldownRemaining: 0,
          delayRemaining: entry.delay > 0 ? entry.delay : 0,
        };

    const wasActivated =
      activatedUids.has(entry.uid) &&
      !activatedEntries.find(
        (a) => a.entry.uid === entry.uid && a.activationSource === "sticky",
      );

    if (wasActivated) {
      state.lastActivatedAt = currentMessageIndex;
      state.stickyCount = entry.sticky > 0 ? entry.sticky : 0;
      state.cooldownRemaining = entry.cooldown > 0 ? entry.cooldown : 0;
      state.delayRemaining = 0;
    } else {
      if (state.delayRemaining > 0) state.delayRemaining--;
      if (state.stickyCount > 0) {
        state.stickyCount--;
      } else if (state.cooldownRemaining > 0) {
        state.cooldownRemaining--;
      }
    }

    if (
      state.stickyCount > 0 ||
      state.cooldownRemaining > 0 ||
      state.delayRemaining > 0
    ) {
      nextStates.set(entry.uid, state);
    }
  }

  return nextStates;
}
