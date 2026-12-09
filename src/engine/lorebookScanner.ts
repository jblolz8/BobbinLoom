import type {
  ActivatedLorebookEntryInfo,
  EntryTimingState,
  LorebookEntry,
  LorebookFile,
} from "../schemas";

export const DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH = 3;
export const MAX_LOREBOOK_RECURSION_DEPTH = 10;

export type LorebookActivationSource =
  | "keyword"
  | "constant"
  | "sticky"
  | "recursion";

export interface LorebookInput {
  id: string;
  lorebook: LorebookFile;
}

export interface CollectedLorebookEntry {
  entry: LorebookEntry;
  timingKey: string;
  lorebookId: string;
  lorebookName: string;
  recursiveScanning: boolean;
  maxRecursionSteps?: number;
  /** True when per-book `scanDepth`/`caseSensitive`/`matchWholeWords` were already folded. */
  defaultsApplied?: boolean;
}

export interface ActivatedEntry {
  entry: LorebookEntry;
  matchedKeys: string[];
  activationSource: LorebookActivationSource;
  recursionDepth?: number;
  timingKey?: string;
  lorebookId?: string;
  lorebookName?: string;
}

export type TimingStateLookup =
  | Map<number, EntryTimingState>
  | Map<string, EntryTimingState>
  | Record<string, EntryTimingState>;

export interface LorebookScanOptions {
  messages: Array<{ role: string; content: string }>;
  /** Flat entry list (legacy/single-book callers). Ignored when `books` or `collectedEntries` is provided. */
  entries?: LorebookEntry[];
  /** Multi-book input with canonical `${lorebookId}:${uid}` identity and per-book defaults. */
  books?: LorebookInput[];
  /** Pre-collected entries from `collectLorebookEntries` (avoids re-flattening). */
  collectedEntries?: CollectedLorebookEntry[];
  lorebookDefaults?: {
    scanDepth: number;
    caseSensitive: boolean;
    matchWholeWords: boolean;
  };
  timingStates?: TimingStateLookup;
  /** Maximum recursion hops (default 3, clamped to 0..10). Pass 0 to disable recursion. */
  maxRecursionDepth?: number;
  /** Injectable PRNG returning `[0, 1)` for deterministic probability & groupWeight tests. */
  rng?: () => number;
}

const DEFAULT_LOREBOOK_DEFAULTS = {
  scanDepth: 2,
  caseSensitive: false,
  matchWholeWords: false,
};

/** Canonical composite timing key `${lorebookId}:${uid}` (falls back to bare `String(uid)` when unbookmarked). */
export function makeLorebookTimingKey(
  lorebookId: string | undefined,
  uid: number,
): string {
  return lorebookId ? `${lorebookId}:${uid}` : String(uid);
}

/**
 * Compile a lorebook regex key with non-stateful flags (`""` or `"i"` — never `"g"`).
 * Returns `null` when empty or syntactically invalid (no silent substring fallback).
 */
export function compileLorebookRegexKey(
  key: string,
  caseSensitive: boolean,
): RegExp | null {
  const trimmed = key.trim();
  if (!trimmed) return null;
  try {
    return new RegExp(trimmed, caseSensitive ? "" : "i");
  } catch {
    return null;
  }
}

/**
 * Validate a lorebook regex key for UI/diagnostics feedback.
 * Returns `null` when empty or valid, or the `RegExp` syntax error message when invalid.
 */
export function validateLorebookRegexKey(key: string): string | null {
  const trimmed = key.trim();
  if (!trimmed) return null;
  try {
    new RegExp(trimmed, "i");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid regular expression";
  }
}

function clampRecursionDepth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH;
  return Math.max(0, Math.min(MAX_LOREBOOK_RECURSION_DEPTH, Math.trunc(value)));
}

function readBookRecursionConfig(lorebook: LorebookFile): {
  recursiveScanning: boolean;
  maxRecursionSteps?: number;
} {
  const raw = lorebook as Record<string, unknown>;
  const recursiveScanning =
    raw.recursiveScanning === false || raw.recursiveScan === false
      ? false
      : true;
  const rawSteps = raw.maxRecursionSteps;
  const maxRecursionSteps =
    typeof rawSteps === "number" && Number.isFinite(rawSteps)
      ? clampRecursionDepth(rawSteps)
      : undefined;
  return { recursiveScanning, maxRecursionSteps };
}

/**
 * Single source of truth for folding per-lorebook header defaults (`scanDepth`,
 * `caseSensitive`, `matchWholeWords`) and composite `${lorebookId}:${uid}` identity
 * across attached lorebooks (deduplicating repeated IDs).
 */
export function collectLorebookEntries(
  books: readonly LorebookInput[],
): CollectedLorebookEntry[] {
  const seenIds = new Set<string>();
  const collected: CollectedLorebookEntry[] = [];

  for (const { id, lorebook } of books) {
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    if (!lorebook || !lorebook.entries || typeof lorebook.entries !== "object") {
      continue;
    }

    const lbScanDepth = lorebook.scanDepth ?? 2;
    const lbCaseSensitive = Boolean(lorebook.caseSensitive);
    const lbMatchWholeWords = Boolean(lorebook.matchWholeWords);
    const { recursiveScanning, maxRecursionSteps } =
      readBookRecursionConfig(lorebook);

    for (const entry of Object.values(lorebook.entries)) {
      if (!entry || typeof entry !== "object") continue;
      collected.push({
        entry: {
          ...entry,
          scanDepth: entry.scanDepth ?? lbScanDepth,
          caseSensitive: Boolean(entry.caseSensitive || lbCaseSensitive),
          matchWholeWords: Boolean(entry.matchWholeWords || lbMatchWholeWords),
        },
        timingKey: makeLorebookTimingKey(id, entry.uid),
        lorebookId: id,
        lorebookName: typeof lorebook.name === "string" ? lorebook.name : "",
        recursiveScanning,
        defaultsApplied: true,
        ...(maxRecursionSteps !== undefined ? { maxRecursionSteps } : {}),
      });
    }
  }

  return collected;
}

interface ScanSurface {
  raw: string;
  lower?: string;
}

function getLowerSurface(surface: ScanSurface): string {
  if (surface.lower === undefined) {
    surface.lower = surface.raw.toLowerCase();
  }
  return surface.lower;
}

function buildScanText(
  messages: Array<{ role: string; content: string }>,
  scanDepth: number,
): string {
  if (scanDepth <= 0) return messages.map((m) => m.content ?? "").join("\n");
  return messages
    .slice(-scanDepth)
    .map((m) => m.content ?? "")
    .join("\n");
}

function checkTiming(entry: LorebookEntry, timing?: EntryTimingState): boolean {
  if (timing && timing.stickyCount > 0) return true;
  const delay = entry.delay ?? 0;
  const cooldown = entry.cooldown ?? 0;
  if (!timing) return !(delay > 0);
  if (delay > 0 && timing.delayRemaining > 0) return false;
  if (cooldown > 0 && timing.cooldownRemaining > 0) return false;
  return true;
}

function sampleUnit(rng: () => number): number {
  const raw = rng();
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (raw >= 1) return 1 - Number.EPSILON;
  return raw;
}

function passesProbability(entry: LorebookEntry, rng: () => number): boolean {
  const prob = entry.probability ?? 100;
  if (!entry.useProbability || prob >= 100) return true;
  if (prob <= 0) return false;
  return sampleUnit(rng) * 100 < prob;
}

interface MatchOptions {
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useRegex: boolean;
}

function matchSingleKey(
  key: string,
  surface: ScanSurface,
  options: MatchOptions,
  regexCache: Map<string, RegExp | null>,
): boolean {
  if (typeof key !== "string") return false;
  const trimmed = key.trim();
  if (!trimmed) return false;

  if (options.useRegex) {
    const cacheKey = `r:${options.caseSensitive ? 1 : 0}:${trimmed}`;
    let regex = regexCache.get(cacheKey);
    if (regex === undefined) {
      regex = compileLorebookRegexKey(trimmed, options.caseSensitive);
      regexCache.set(cacheKey, regex);
    }
    return regex ? regex.test(surface.raw) : false;
  }

  const needle = options.caseSensitive ? trimmed : trimmed.toLowerCase();
  const haystack = options.caseSensitive
    ? surface.raw
    : getLowerSurface(surface);

  if (options.matchWholeWords) {
    const cacheKey = `w:${options.caseSensitive ? 1 : 0}:${needle}`;
    let boundaryRegex = regexCache.get(cacheKey);
    if (boundaryRegex === undefined) {
      try {
        const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        boundaryRegex = new RegExp(
          `(?<!\\p{L}|\\p{N}|_)${escaped}(?!\\p{L}|\\p{N}|_)`,
          "u",
        );
      } catch {
        boundaryRegex = null;
      }
      regexCache.set(cacheKey, boundaryRegex);
    }
    return boundaryRegex
      ? boundaryRegex.test(haystack)
      : haystack.includes(needle);
  }

  return haystack.includes(needle);
}

function matchPrimaryKeys(
  keys: readonly string[],
  surface: ScanSurface,
  options: MatchOptions,
  regexCache: Map<string, RegExp | null>,
): { matched: boolean; matchedKeys: string[] } {
  const matchedKeys: string[] = [];
  for (const key of keys) {
    if (matchSingleKey(key, surface, options, regexCache)) {
      matchedKeys.push(key);
    }
  }
  return { matched: matchedKeys.length > 0, matchedKeys };
}

function matchSecondaryKeys(
  secondaryKeys: readonly string[],
  surface: ScanSurface,
  logic: number,
  options: MatchOptions,
  regexCache: Map<string, RegExp | null>,
): boolean {
  if (secondaryKeys.length === 0) return true;

  switch (logic) {
    case 1: {
      // NOT ALL: true as soon as any secondary key misses.
      for (const k of secondaryKeys) {
        if (!matchSingleKey(k, surface, options, regexCache)) return true;
      }
      return false;
    }
    case 2: {
      // NOT ANY: false as soon as any secondary key matches.
      for (const k of secondaryKeys) {
        if (matchSingleKey(k, surface, options, regexCache)) return false;
      }
      return true;
    }
    case 3: {
      // AND ALL: false as soon as any secondary key misses.
      for (const k of secondaryKeys) {
        if (!matchSingleKey(k, surface, options, regexCache)) return false;
      }
      return true;
    }
    default: {
      // 0 (AND ANY): true as soon as any secondary key matches.
      for (const k of secondaryKeys) {
        if (matchSingleKey(k, surface, options, regexCache)) return true;
      }
      return false;
    }
  }
}

function lookupTiming(
  timingStates: TimingStateLookup | undefined,
  timingKey: string,
  uid: number,
): EntryTimingState | undefined {
  if (!timingStates) return undefined;
  const bareKey = String(uid);
  if (timingStates instanceof Map) {
    const asAnyMap = timingStates as Map<string | number, EntryTimingState>;
    return (
      asAnyMap.get(timingKey) ??
      asAnyMap.get(uid) ??
      (timingKey !== bareKey ? asAnyMap.get(bareKey) : undefined)
    );
  }
  if (Object.hasOwn(timingStates, timingKey)) {
    return timingStates[timingKey];
  }
  if (timingKey !== bareKey && Object.hasOwn(timingStates, bareKey)) {
    return timingStates[bareKey];
  }
  return undefined;
}

function readGroupName(entry: LorebookEntry): string {
  return typeof entry.group === "string" ? entry.group.trim() : "";
}

function resolveInclusionGroups(
  candidates: ActivatedEntry[],
  wonGroups: Set<string>,
  rng: () => number,
): ActivatedEntry[] {
  const winners: ActivatedEntry[] = [];
  const grouped = new Map<string, ActivatedEntry[]>();

  for (const candidate of candidates) {
    const groupName = readGroupName(candidate.entry);
    if (!groupName) {
      winners.push(candidate);
      continue;
    }
    if (wonGroups.has(groupName)) continue;
    const bucket = grouped.get(groupName);
    if (bucket) {
      bucket.push(candidate);
    } else {
      grouped.set(groupName, [candidate]);
    }
  }

  for (const [groupName, contenders] of grouped) {
    // Sticky entries retain deterministic group priority; constants beat keyword/recursion.
    const stickyTier = contenders.filter(
      (c) => c.activationSource === "sticky",
    );
    const constantTier = contenders.filter(
      (c) => c.activationSource === "constant",
    );
    const pool =
      stickyTier.length > 0
        ? stickyTier
        : constantTier.length > 0
          ? constantTier
          : contenders;

    let chosen: ActivatedEntry;
    if (pool.length === 1) {
      chosen = pool[0];
    } else {
      const weights = pool.map((c) => {
        const w = c.entry.groupWeight;
        return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 0;
      });
      const totalWeight = weights.reduce((sum, w) => sum + w, 0);
      if (totalWeight <= 0) {
        const idx = Math.floor(sampleUnit(rng) * pool.length);
        chosen = pool[Math.min(idx, pool.length - 1)];
      } else {
        const target = sampleUnit(rng) * totalWeight;
        let acc = 0;
        chosen = pool[pool.length - 1];
        for (let i = 0; i < pool.length; i += 1) {
          acc += weights[i];
          if (target < acc) {
            chosen = pool[i];
            break;
          }
        }
      }
    }

    wonGroups.add(groupName);
    winners.push(chosen);
  }

  return winners;
}

function normalizeCollectedEntries(
  options: LorebookScanOptions,
): CollectedLorebookEntry[] {
  if (options.collectedEntries) return options.collectedEntries;
  if (options.books) return collectLorebookEntries(options.books);
  const flatEntries = options.entries ?? [];
  return flatEntries
    .filter((entry): entry is LorebookEntry =>
      Boolean(entry && typeof entry === "object"),
    )
    .map((entry) => ({
      entry,
      timingKey: String(entry.uid),
      lorebookId: "",
      lorebookName: "",
      recursiveScanning: true,
      defaultsApplied: false,
    }));
}

function resolveMatchOptions(
  item: CollectedLorebookEntry,
  lorebookDefaults: {
    scanDepth: number;
    caseSensitive: boolean;
    matchWholeWords: boolean;
  },
): MatchOptions {
  const { entry } = item;
  if (item.defaultsApplied) {
    return {
      caseSensitive: Boolean(entry.caseSensitive),
      matchWholeWords: Boolean(entry.matchWholeWords),
      useRegex: Boolean(entry.useRegex),
    };
  }
  return {
    caseSensitive: Boolean(entry.caseSensitive || lorebookDefaults.caseSensitive),
    matchWholeWords: Boolean(
      entry.matchWholeWords || lorebookDefaults.matchWholeWords,
    ),
    useRegex: Boolean(entry.useRegex),
  };
}

export function scanLorebooks(options: LorebookScanOptions): ActivatedEntry[] {
  const { messages, timingStates } = options;
  const lorebookDefaults =
    options.lorebookDefaults ?? DEFAULT_LOREBOOK_DEFAULTS;
  const rng = options.rng ?? Math.random;

  const collected = normalizeCollectedEntries(options);
  const enabledItems = collected
    .filter((item) => item.entry && !item.entry.disable)
    .sort(
      (a, b) =>
        (a.entry.order ?? 100) - (b.entry.order ?? 100) ||
        a.lorebookId.localeCompare(b.lorebookId) ||
        a.entry.uid - b.entry.uid,
    );

  if (enabledItems.length === 0) return [];

  const explicitMaxDepth =
    options.maxRecursionDepth !== undefined
      ? clampRecursionDepth(options.maxRecursionDepth)
      : undefined;

  const itemMaxDepth = (item: CollectedLorebookEntry): number => {
    if (explicitMaxDepth === 0) return 0;
    if (!item.recursiveScanning) return 0;
    const bookDepth =
      item.maxRecursionSteps !== undefined
        ? item.maxRecursionSteps
        : (explicitMaxDepth ?? DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH);
    return explicitMaxDepth !== undefined
      ? Math.min(bookDepth, explicitMaxDepth)
      : bookDepth;
  };

  const regexCache = new Map<string, RegExp | null>();
  const scanSurfaceByDepth = new Map<number, ScanSurface>();
  const getPass0Surface = (rawDepth: number): ScanSurface => {
    const normalizedDepth =
      rawDepth <= 0 ? 0 : Math.min(rawDepth, messages.length);
    let surface = scanSurfaceByDepth.get(normalizedDepth);
    if (!surface) {
      surface = { raw: buildScanText(messages, normalizedDepth) };
      scanSurfaceByDepth.set(normalizedDepth, surface);
    }
    return surface;
  };

  const activatedByKey = new Map<string, ActivatedEntry>();
  const wonGroups = new Set<string>();

  // ── Pass 0: Direct message scan (sticky, constant, primary/secondary keywords) ──
  const pass0Candidates: ActivatedEntry[] = [];
  for (const item of enabledItems) {
    const { entry } = item;
    const timing = lookupTiming(timingStates, item.timingKey, entry.uid);
    if (!checkTiming(entry, timing)) continue;

    if (timing && timing.stickyCount > 0) {
      pass0Candidates.push({
        entry,
        matchedKeys: ["[sticky]"],
        activationSource: "sticky",
        recursionDepth: 0,
        timingKey: item.timingKey,
        lorebookId: item.lorebookId,
        lorebookName: item.lorebookName,
      });
      continue;
    }

    if (entry.constant) {
      if (!passesProbability(entry, rng)) continue;
      pass0Candidates.push({
        entry,
        matchedKeys: ["[constant]"],
        activationSource: "constant",
        recursionDepth: 0,
        timingKey: item.timingKey,
        lorebookId: item.lorebookId,
        lorebookName: item.lorebookName,
      });
      continue;
    }

    // `delayUntilRecursion` entries skip Pass 0 and only evaluate during recursive hops.
    if (entry.delayUntilRecursion) continue;

    const primaryKeys = Array.isArray(entry.key) ? entry.key : [];
    if (primaryKeys.length === 0) continue;

    const scanDepth = entry.scanDepth ?? lorebookDefaults.scanDepth;
    const scanSurface = getPass0Surface(scanDepth);
    const matchOpts = resolveMatchOptions(item, lorebookDefaults);

    const { matched, matchedKeys } = matchPrimaryKeys(
      primaryKeys,
      scanSurface,
      matchOpts,
      regexCache,
    );
    if (!matched) continue;

    const secondaryKeys = Array.isArray(entry.keysecondary)
      ? entry.keysecondary
      : [];
    if (entry.selective && secondaryKeys.length > 0) {
      if (
        !matchSecondaryKeys(
          secondaryKeys,
          scanSurface,
          entry.selectiveLogic ?? 0,
          matchOpts,
          regexCache,
        )
      ) {
        continue;
      }
    }

    if (!passesProbability(entry, rng)) continue;

    pass0Candidates.push({
      entry,
      matchedKeys,
      activationSource: "keyword",
      recursionDepth: 0,
      timingKey: item.timingKey,
      lorebookId: item.lorebookId,
      lorebookName: item.lorebookName,
    });
  }

  let lastHopWinners = resolveInclusionGroups(pass0Candidates, wonGroups, rng);
  for (const winner of lastHopWinners) {
    activatedByKey.set(winner.timingKey ?? String(winner.entry.uid), winner);
  }

  // ── Bounded Recursion Hops (1 .. overallMaxHop) ──
  const overallMaxHop = enabledItems.reduce(
    (max, item) => Math.max(max, itemMaxDepth(item)),
    0,
  );
  const itemByKey = new Map(enabledItems.map((i) => [i.timingKey, i]));

  for (
    let hop = 1;
    hop <= overallMaxHop && lastHopWinners.length > 0;
    hop += 1
  ) {
    const recursionParts: string[] = [];
    for (const prev of lastHopWinners) {
      if (prev.entry.preventRecursion) continue;
      const sourceItem = itemByKey.get(
        prev.timingKey ?? String(prev.entry.uid),
      );
      if (sourceItem && itemMaxDepth(sourceItem) < hop) continue;
      const content =
        typeof prev.entry.content === "string" ? prev.entry.content : "";
      if (content.trim().length > 0) {
        recursionParts.push(content);
      }
    }
    if (recursionParts.length === 0) break;

    const recursionSurface: ScanSurface = { raw: recursionParts.join("\n") };
    const hopCandidates: ActivatedEntry[] = [];

    for (const item of enabledItems) {
      if (activatedByKey.has(item.timingKey)) continue;
      if (itemMaxDepth(item) < hop) continue;

      const { entry } = item;
      if (entry.excludeRecursion || entry.constant) continue;

      const groupName = readGroupName(entry);
      if (groupName && wonGroups.has(groupName)) continue;

      const primaryKeys = Array.isArray(entry.key) ? entry.key : [];
      if (primaryKeys.length === 0) continue;

      const timing = lookupTiming(timingStates, item.timingKey, entry.uid);
      if (!checkTiming(entry, timing)) continue;

      const matchOpts = resolveMatchOptions(item, lorebookDefaults);

      const { matched, matchedKeys } = matchPrimaryKeys(
        primaryKeys,
        recursionSurface,
        matchOpts,
        regexCache,
      );
      if (!matched) continue;

      const secondaryKeys = Array.isArray(entry.keysecondary)
        ? entry.keysecondary
        : [];
      if (entry.selective && secondaryKeys.length > 0) {
        if (
          !matchSecondaryKeys(
            secondaryKeys,
            recursionSurface,
            entry.selectiveLogic ?? 0,
            matchOpts,
            regexCache,
          )
        ) {
          continue;
        }
      }

      if (!passesProbability(entry, rng)) continue;

      hopCandidates.push({
        entry,
        matchedKeys,
        activationSource: "recursion",
        recursionDepth: hop,
        timingKey: item.timingKey,
        lorebookId: item.lorebookId,
        lorebookName: item.lorebookName,
      });
    }

    lastHopWinners = resolveInclusionGroups(hopCandidates, wonGroups, rng);
    for (const winner of lastHopWinners) {
      activatedByKey.set(winner.timingKey ?? String(winner.entry.uid), winner);
    }
  }

  return [...activatedByKey.values()].sort(
    (a, b) =>
      (a.entry.order ?? 100) - (b.entry.order ?? 100) ||
      (a.lorebookId ?? "").localeCompare(b.lorebookId ?? "") ||
      a.entry.uid - b.entry.uid,
  );
}

/** Shared sticky/cooldown/delay state transition used by both flat and composite updaters. */
function advanceEntryTimingState(
  entry: LorebookEntry,
  prev: EntryTimingState | undefined,
  wasFreshlyActivated: boolean,
  currentMessageIndex: number,
): EntryTimingState | null {
  const sticky = entry.sticky ?? 0;
  const cooldown = entry.cooldown ?? 0;
  const delay = entry.delay ?? 0;
  if (sticky <= 0 && cooldown <= 0 && delay <= 0) return null;

  const state: EntryTimingState = prev
    ? { ...prev }
    : {
        lastActivatedAt: null,
        stickyCount: 0,
        cooldownRemaining: 0,
        delayRemaining: delay > 0 ? delay : 0,
      };

  if (wasFreshlyActivated) {
    state.lastActivatedAt = currentMessageIndex;
    state.stickyCount = sticky > 0 ? sticky : 0;
    state.cooldownRemaining = cooldown > 0 ? cooldown : 0;
    state.delayRemaining = 0;
  } else {
    if (state.delayRemaining > 0) state.delayRemaining--;
    if (state.stickyCount > 0) {
      state.stickyCount--;
    } else if (state.cooldownRemaining > 0) {
      state.cooldownRemaining--;
    }
  }

  // Retain a `delayRemaining: 0` marker once a `delay > 0` entry has finished waiting
  // so `checkTiming` does not mistake `undefined` for an unstarted delay lockout (BUG-097).
  return state.stickyCount > 0 ||
    state.cooldownRemaining > 0 ||
    state.delayRemaining > 0 ||
    delay > 0
    ? state
    : null;
}

/**
 * Legacy flat-entry timing state updater returning `Map<number, EntryTimingState>`.
 * Preserved for existing single-lorebook callers/tests; multi-lorebook server paths
 * should use `updateLorebookTimingRecord` for collision-free `${lorebookId}:${uid}` keys.
 */
export function updateTimingStates(
  entries: LorebookEntry[],
  activatedEntries: ActivatedEntry[],
  previousStates: Map<number, EntryTimingState>,
  currentMessageIndex: number,
): Map<number, EntryTimingState> {
  const nextStates = new Map<number, EntryTimingState>();
  const activatedByUid = new Map<number, ActivatedEntry>();
  for (const a of activatedEntries) {
    activatedByUid.set(a.entry.uid, a);
  }

  for (const entry of entries) {
    const match = activatedByUid.get(entry.uid);
    const next = advanceEntryTimingState(
      entry,
      previousStates.get(entry.uid),
      Boolean(match && match.activationSource !== "sticky"),
      currentMessageIndex,
    );
    if (next) nextStates.set(entry.uid, next);
  }

  return nextStates;
}

/**
 * Canonical multi-lorebook timing state updater using `${lorebookId}:${uid}` keys
 * (with automatic read fallback from legacy bare numeric UID keys).
 */
export function updateLorebookTimingRecord(
  collectedEntries: readonly CollectedLorebookEntry[],
  activatedEntries: readonly ActivatedEntry[],
  previousRecord: Record<string, EntryTimingState> | undefined,
  currentMessageIndex: number,
): Record<string, EntryTimingState> {
  const nextRecord: Record<string, EntryTimingState> = {};
  const activatedByKey = new Map<string, ActivatedEntry>();
  for (const a of activatedEntries) {
    activatedByKey.set(a.timingKey ?? String(a.entry.uid), a);
  }

  for (const item of collectedEntries) {
    const { entry, timingKey } = item;
    const match = activatedByKey.get(timingKey);
    const next = advanceEntryTimingState(
      entry,
      lookupTiming(previousRecord, timingKey, entry.uid),
      Boolean(match && match.activationSource !== "sticky"),
      currentMessageIndex,
    );
    if (next) nextRecord[timingKey] = next;
  }

  return nextRecord;
}

/**
 * Prune `lorebookTimingStates` when lorebooks are detached or merged concurrently.
 * Handles both canonical `${lorebookId}:${uid}` keys and legacy bare numeric keys.
 */
export function pruneLorebookTimingStates(
  timingStates: Record<string, EntryTimingState> | undefined,
  survivingBookIds: Iterable<string>,
  lookupLorebook?: (id: string) => LorebookFile | null,
): Record<string, EntryTimingState> {
  if (!timingStates) return {};
  const survivingSet = new Set(survivingBookIds);
  if (survivingSet.size === 0) return {};

  const survivingCompositeUids = new Map<string, Set<string>>();
  const survivingLegacyUids = new Set<string>();
  if (lookupLorebook) {
    for (const lbId of survivingSet) {
      const lb = lookupLorebook(lbId);
      if (!lb || !lb.entries || typeof lb.entries !== "object") continue;
      const uids = new Set<string>();
      for (const entry of Object.values(lb.entries)) {
        if (!entry || typeof entry !== "object") continue;
        const uidStr = String(entry.uid);
        uids.add(uidStr);
        survivingLegacyUids.add(uidStr);
      }
      survivingCompositeUids.set(lbId, uids);
    }
  }

  const pruned: Record<string, EntryTimingState> = {};
  for (const [key, timing] of Object.entries(timingStates)) {
    const sep = key.lastIndexOf(":");
    if (sep > 0) {
      const bookId = key.slice(0, sep);
      const uidStr = key.slice(sep + 1);
      if (!survivingSet.has(bookId)) continue;
      if (lookupLorebook) {
        const bookUids = survivingCompositeUids.get(bookId);
        if (!bookUids || !bookUids.has(uidStr)) continue;
      }
      pruned[key] = timing;
    } else {
      if (lookupLorebook) {
        if (!survivingLegacyUids.has(key)) continue;
      }
      pruned[key] = timing;
    }
  }

  return pruned;
}

/** Convert an internal `ActivatedEntry` into a compact, schema-safe diagnostics record (never stores content). */
export function toActivatedLorebookEntryInfo(
  a: ActivatedEntry,
): ActivatedLorebookEntryInfo {
  const trimmedGroup = readGroupName(a.entry);
  const rawPos = a.entry.position;
  const position =
    typeof rawPos === "number" &&
    Number.isInteger(rawPos) &&
    rawPos >= 0 &&
    rawPos <= 7
      ? rawPos
      : 0;
  const rawDepth = a.entry.depth;
  const depth =
    typeof rawDepth === "number" && Number.isFinite(rawDepth)
      ? Math.max(0, Math.floor(rawDepth))
      : 4;
  const rawRecursionDepth = a.recursionDepth ?? 0;
  const recursionDepth =
    typeof rawRecursionDepth === "number" && Number.isFinite(rawRecursionDepth)
      ? Math.max(0, Math.floor(rawRecursionDepth))
      : 0;

  return {
    lorebookId: a.lorebookId ?? "",
    lorebookName: a.lorebookName ?? "",
    uid: a.entry.uid,
    comment: typeof a.entry.comment === "string" ? a.entry.comment : "",
    source: a.activationSource,
    matchedKeys: [...a.matchedKeys],
    position,
    ...(position === 2 || position === 4 ? { depth } : {}),
    recursionDepth,
    ...(trimmedGroup ? { group: trimmedGroup } : {}),
  };
}
