import { validateLorebookRegexKey } from "../../engine/lorebookScanner";
import type { LorebookEntry, LorebookFile } from "../../schemas";

export function blankLorebookEntry(uid: number): LorebookEntry {
  return {
    uid,
    key: [],
    keysecondary: [],
    content: "",
    comment: "",
    constant: false,
    selective: false,
    selectiveLogic: 0,
    scanDepth: null,
    caseSensitive: false,
    matchWholeWords: false,
    useRegex: false,
    useProbability: false,
    probability: 100,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    order: 100,
    position: 0,
    depth: 4,
    disable: false,
    group: "",
    groupWeight: 100,
    preventRecursion: false,
    excludeRecursion: false,
    delayUntilRecursion: false,
  };
}

export function nextLorebookEntryUid(
  entries: Record<string, LorebookEntry>,
): number {
  let max = 0;
  for (const key of Object.keys(entries)) {
    const n = Number(key);
    if (n > max) max = n;
  }
  return max + 1;
}

export function sortLorebookEntries(
  entries: Record<string, LorebookEntry>,
): LorebookEntry[] {
  return Object.values(entries).sort(
    (a, b) => a.order - b.order || a.uid - b.uid,
  );
}

/**
 * Split raw key input into trimmed non-empty keys.
 * Plain keyword entries split on commas and/or line breaks (SillyTavern-style);
 * regex entries split on line breaks only so quantifiers like `\d{1,3}` stay intact.
 */
const PLAIN_KEY_SEPARATOR = /[\n,]/;
const REGEX_KEY_SEPARATOR = /\r?\n/;
export function splitLorebookKeys(raw: string, useRegex = false): string[] {
  const sep = useRegex ? REGEX_KEY_SEPARATOR : PLAIN_KEY_SEPARATOR;
  return raw
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Format stored keys back into editable textarea text.
 * Uses newlines when `useRegex` is enabled or any key itself contains a comma.
 */
export function joinLorebookKeys(
  keys: readonly string[],
  useRegex: boolean,
): string {
  if (keys.length === 0) return "";
  const needsNewlines = useRegex || keys.some((k) => k.includes(","));
  return keys.join(needsNewlines ? "\n" : ", ");
}

/** Return syntax errors for any invalid regular expressions in a lorebook key list. */
export function findInvalidLorebookRegexKeys(
  keys: readonly string[],
): Array<{ key: string; error: string }> {
  const invalid: Array<{ key: string; error: string }> = [];
  for (const key of keys) {
    const error = validateLorebookRegexKey(key);
    if (error) invalid.push({ key, error });
  }
  return invalid;
}

/** Merge the currently open entry draft into a lorebook copy for save, export, and scan testing. */
export function mergeLorebookEntryDraft(
  lorebook: LorebookFile,
  entryForm: LorebookEntry | null,
  editingUid: number | null,
): LorebookFile {
  if (entryForm === null || editingUid === null) return lorebook;
  return {
    ...lorebook,
    entries: {
      ...lorebook.entries,
      [String(entryForm.uid)]: entryForm,
    },
  };
}

/**
 * Parse a non-negative integer from a numeric text input without treating `"0"`
 * as falsy. Empty or non-finite input falls back to `fallback`.
 */
export function parseNonNegativeInt(
  raw: string,
  fallback: number,
  max?: number,
): number {
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  const clamped = Math.max(0, Math.floor(parsed));
  return max !== undefined ? Math.min(max, clamped) : clamped;
}

/** Parse an optional non-negative integer where blank means `null` (inherit). */
export function parseNullableNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor(parsed));
}

export type LorebookPositionOption = {
  value: string;
  label: string;
};

export const LOREBOOK_POSITION_OPTIONS: readonly LorebookPositionOption[] = [
  {
    value: "0",
    label: "Before — system prompt preamble",
  },
  {
    value: "1",
    label: "After — after character definitions",
  },
  {
    value: "2",
    label: "Depth — at message depth from bottom",
  },
  {
    value: "4",
    label: "@Depth — in-chat at depth (SillyTavern)",
  },
];

const EXTRA_ST_POSITION_LABELS: Record<number, string> = {
  3: "Before Example Messages (SillyTavern #3)",
  5: "Top of Author's Note (SillyTavern #5)",
  6: "Bottom of Author's Note (SillyTavern #6)",
  7: "Outlet / After (SillyTavern #7)",
};

/**
 * Returns the standard position options plus a preserved option if an imported
 * SillyTavern entry uses position 3, 5, 6, or 7.
 */
export function getLorebookPositionOptions(
  currentPosition: number,
): LorebookPositionOption[] {
  const base = [...LOREBOOK_POSITION_OPTIONS];
  const currentStr = String(currentPosition);
  if (!base.some((o) => o.value === currentStr)) {
    const label =
      EXTRA_ST_POSITION_LABELS[currentPosition] ??
      `SillyTavern Position #${currentPosition}`;
    base.push({ value: currentStr, label });
  }
  return base;
}

export function isLorebookEntryModified(
  entryForm: LorebookEntry | null,
  editingUid: number | null,
  lorebook: LorebookFile | null,
): boolean {
  if (entryForm === null || editingUid === null || !lorebook) return false;
  const stored = lorebook.entries[String(editingUid)];
  if (!stored) return true;
  return (
    entryForm.key.join("\n") !== stored.key.join("\n") ||
    entryForm.keysecondary.join("\n") !== stored.keysecondary.join("\n") ||
    entryForm.content !== stored.content ||
    entryForm.comment !== stored.comment ||
    entryForm.constant !== stored.constant ||
    entryForm.disable !== stored.disable ||
    entryForm.selective !== stored.selective ||
    entryForm.selectiveLogic !== stored.selectiveLogic ||
    entryForm.caseSensitive !== stored.caseSensitive ||
    entryForm.matchWholeWords !== stored.matchWholeWords ||
    entryForm.useRegex !== stored.useRegex ||
    entryForm.order !== stored.order ||
    entryForm.position !== stored.position ||
    entryForm.depth !== stored.depth ||
    entryForm.scanDepth !== stored.scanDepth ||
    entryForm.sticky !== stored.sticky ||
    entryForm.cooldown !== stored.cooldown ||
    entryForm.delay !== stored.delay ||
    entryForm.probability !== stored.probability ||
    entryForm.useProbability !== stored.useProbability ||
    entryForm.group !== stored.group ||
    entryForm.groupWeight !== stored.groupWeight ||
    entryForm.preventRecursion !== stored.preventRecursion ||
    entryForm.excludeRecursion !== stored.excludeRecursion ||
    entryForm.delayUntilRecursion !== stored.delayUntilRecursion
  );
}
