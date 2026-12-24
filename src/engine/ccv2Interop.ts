/**
 * Pure CCv2/CCv3 card interop utilities:
 * - `character_book` <-> `LorebookFile` bidirectional conversion
 * - Card greeting collection, macro expansion, and turn-0 swipe construction
 * - Standard `chara_card_v2` export payload builder
 *
 * Strictly Layer 1 (zero I/O, zero Node imports, zero runtime Zod).
 */
import type {
  CharacterTemplate,
  ChatMessage,
  HeadSwipeState,
  LorebookEntry,
  LorebookFile,
} from "../schemas";
import { expandMacros } from "./macros";

export type RawCharacterBookEntry = {
  keys?: unknown;
  key?: unknown;
  secondary_keys?: unknown;
  keysecondary?: unknown;
  content?: unknown;
  comment?: unknown;
  name?: unknown;
  enabled?: unknown;
  disable?: unknown;
  constant?: unknown;
  selective?: unknown;
  selectiveLogic?: unknown;
  selective_logic?: unknown;
  case_sensitive?: unknown;
  caseSensitive?: unknown;
  insertion_order?: unknown;
  order?: unknown;
  position?: unknown;
  priority?: unknown;
  id?: unknown;
  uid?: unknown;
  use_regex?: unknown;
  useRegex?: unknown;
  extensions?: Record<string, unknown>;
};

export type RawCharacterBook = {
  name?: unknown;
  description?: unknown;
  scan_depth?: unknown;
  scanDepth?: unknown;
  token_budget?: unknown;
  recursive_scanning?: unknown;
  extensions?: Record<string, unknown>;
  entries?: unknown;
};

export type Ccv2CardV2Payload = {
  spec: "chara_card_v2";
  spec_version: "2.0";
  data: {
    name: string;
    description: string;
    personality: string;
    scenario: string;
    first_mes: string;
    mes_example: string;
    creator_notes: string;
    system_prompt: "";
    post_history_instructions: "";
    alternate_greetings: string[];
    tags: string[];
    creator: string;
    character_version: string;
    extensions: Record<string, unknown>;
    character_book?: RawCharacterBook;
  };
};

export function normalizeStringList(
  values: readonly string[] | undefined,
): string[] | undefined {
  if (!values) return undefined;
  const cleaned = values.map((v) => v.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function normalizeIdList(
  values: readonly string[] | undefined,
): string[] | undefined {
  if (!values) return undefined;
  const cleaned = Array.from(
    new Set(values.map((v) => v.trim()).filter(Boolean)),
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function toFiniteInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.floor(value);
  }
  return fallback;
}

function toNonNegInt(value: unknown, fallback: number): number {
  return Math.max(0, toFiniteInt(value, fallback));
}

function toClampedInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = toFiniteInt(value, fallback);
  return Math.min(max, Math.max(min, n));
}

function toOptionalNonNegInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return null;
}

function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  return fallback;
}

function resolveCharacterBookPosition(
  entryPos: unknown,
  extPos: unknown,
): number {
  if (typeof extPos === "number" && Number.isFinite(extPos)) {
    return Math.min(7, Math.max(0, Math.floor(extPos)));
  }
  if (typeof entryPos === "number" && Number.isFinite(entryPos)) {
    return Math.min(7, Math.max(0, Math.floor(entryPos)));
  }
  if (entryPos === "after_char") return 1;
  if (entryPos === "before_char") return 0;
  return 0;
}

/**
 * Convert a CCv2/CCv3 `character_book` (supporting both array and keyed-object
 * `entries`) into a valid BobbinLoom `LorebookFile`.
 * Returns `null` when the book has zero valid entries.
 */
export function convertCharacterBookToLorebook(
  rawBook: RawCharacterBook | undefined | null,
  fallbackName: string,
): { lorebook: LorebookFile; entryCount: number } | null {
  if (!rawBook || typeof rawBook !== "object" || Array.isArray(rawBook)) {
    return null;
  }

  const rawEntries = rawBook.entries;
  let list: Array<{ rawKey?: string; item: RawCharacterBookEntry }> = [];
  if (Array.isArray(rawEntries)) {
    list = rawEntries
      .filter(
        (item): item is RawCharacterBookEntry =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
      )
      .map((item) => ({ item }));
  } else if (rawEntries && typeof rawEntries === "object") {
    list = Object.entries(rawEntries as Record<string, unknown>)
      .filter(
        ([, item]) =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
      )
      .map(([rawKey, item]) => ({
        rawKey,
        item: item as RawCharacterBookEntry,
      }));
  }

  if (list.length === 0) return null;

  const entries: Record<string, LorebookEntry> = {};
  const usedUids = new Set<number>();
  let nextUid = 0;

  for (const { rawKey, item } of list) {
    const content = typeof item.content === "string" ? item.content : "";
    const key = toStringArray(item.keys ?? item.key);
    const keysecondary = toStringArray(
      item.secondary_keys ?? item.keysecondary,
    );
    // Skip completely empty stub entries with neither content nor keys
    if (!content.trim() && key.length === 0 && keysecondary.length === 0) {
      continue;
    }

    const ext =
      item.extensions &&
      typeof item.extensions === "object" &&
      !Array.isArray(item.extensions)
        ? item.extensions
        : {};

    const rawIdCandidate =
      typeof item.id === "number" && Number.isFinite(item.id) && item.id >= 0
        ? Math.floor(item.id)
        : typeof item.uid === "number" &&
            Number.isFinite(item.uid) &&
            item.uid >= 0
          ? Math.floor(item.uid)
          : rawKey !== undefined &&
              /^\d+$/.test(rawKey) &&
              Number.isSafeInteger(Number(rawKey))
            ? Number(rawKey)
            : null;

    let uid: number;
    if (rawIdCandidate !== null && !usedUids.has(rawIdCandidate)) {
      uid = rawIdCandidate;
    } else {
      while (usedUids.has(nextUid)) {
        nextUid += 1;
      }
      uid = nextUid;
    }
    usedUids.add(uid);
    nextUid = Math.max(nextUid, uid + 1);

    const commentStr =
      typeof item.comment === "string" && item.comment.trim()
        ? item.comment.trim()
        : typeof item.name === "string" && item.name.trim()
          ? item.name.trim()
          : "";

    const disable =
      typeof item.enabled === "boolean"
        ? !item.enabled
        : typeof item.disable === "boolean"
          ? item.disable
          : false;

    const entry: LorebookEntry = {
      uid,
      key,
      keysecondary,
      content,
      comment: commentStr,
      constant: toBool(item.constant, false),
      selective: toBool(item.selective, false),
      selectiveLogic: toClampedInt(
        ext.selectiveLogic ??
          ext.selective_logic ??
          item.selectiveLogic ??
          item.selective_logic,
        0,
        3,
        0,
      ),
      scanDepth: toOptionalNonNegInt(ext.scan_depth ?? ext.scanDepth),
      caseSensitive: toBool(
        item.case_sensitive ??
          item.caseSensitive ??
          ext.case_sensitive ??
          ext.caseSensitive,
        false,
      ),
      matchWholeWords: toBool(
        ext.match_whole_words ?? ext.matchWholeWords,
        false,
      ),
      useRegex: toBool(
        item.use_regex ?? item.useRegex ?? ext.use_regex ?? ext.useRegex,
        false,
      ),
      useProbability: toBool(
        ext.useProbability ?? ext.use_probability,
        false,
      ),
      probability: toClampedInt(ext.probability, 0, 100, 100),
      sticky: toNonNegInt(ext.sticky, 0),
      cooldown: toNonNegInt(ext.cooldown, 0),
      delay: toNonNegInt(ext.delay, 0),
      order: toFiniteInt(item.insertion_order ?? item.order, 100),
      position: resolveCharacterBookPosition(item.position, ext.position),
      depth: toNonNegInt(ext.depth, 4),
      disable,
      group: typeof ext.group === "string" ? ext.group : "",
      groupWeight: toFiniteInt(ext.group_weight ?? ext.groupWeight, 100),
      preventRecursion: toBool(
        ext.prevent_recursion ?? ext.preventRecursion,
        false,
      ),
      excludeRecursion: toBool(
        ext.exclude_recursion ?? ext.excludeRecursion,
        false,
      ),
      delayUntilRecursion: toBool(
        ext.delay_until_recursion ?? ext.delayUntilRecursion,
        false,
      ),
    };

    entries[String(uid)] = entry;
  }

  const entryCount = Object.keys(entries).length;
  if (entryCount === 0) return null;

  const bookName =
    typeof rawBook.name === "string" && rawBook.name.trim()
      ? rawBook.name.trim()
      : `${fallbackName.trim() || "Character"} Lorebook`;

  const disableRecursiveScanning =
    rawBook.recursive_scanning === false ||
    (rawBook as Record<string, unknown>).recursiveScanning === false;

  const lorebook: LorebookFile = {
    name: bookName,
    scanDepth: toNonNegInt(rawBook.scan_depth ?? rawBook.scanDepth, 2),
    caseSensitive: false,
    matchWholeWords: false,
    ...(disableRecursiveScanning ? { recursiveScanning: false } : {}),
    entries,
  };

  return { lorebook, entryCount };
}

/**
 * Convert one or more linked BobbinLoom `LorebookFile`s into a spec-compliant
 * CCv2 `character_book` object for `.png`/`.json` export.
 */
export function convertLorebooksToCharacterBook(
  lorebooks: readonly LorebookFile[],
  fallbackName: string,
): RawCharacterBook | undefined {
  if (lorebooks.length === 0) return undefined;

  const combinedEntries: RawCharacterBookEntry[] = [];
  let nextId = 0;

  for (const lb of lorebooks) {
    const sorted = Object.values(lb.entries ?? {}).sort(
      (a, b) => a.uid - b.uid,
    );
    for (const e of sorted) {
      const id = nextId++;
      const posString =
        e.position === 0 || e.position === 3 ? "before_char" : "after_char";
      combinedEntries.push({
        id,
        keys: [...(e.key ?? [])],
        secondary_keys: [...(e.keysecondary ?? [])],
        comment: e.comment ?? "",
        name: e.comment ?? "",
        content: e.content ?? "",
        constant: Boolean(e.constant),
        selective: Boolean(e.selective),
        insertion_order: e.order ?? 100,
        enabled: !e.disable,
        position: posString,
        use_regex: Boolean(e.useRegex),
        case_sensitive: Boolean(e.caseSensitive),
        priority: e.order ?? 100,
        extensions: {
          position: e.position ?? 0,
          depth: e.depth ?? 4,
          sticky: e.sticky ?? 0,
          cooldown: e.cooldown ?? 0,
          delay: e.delay ?? 0,
          group: e.group ?? "",
          group_weight: e.groupWeight ?? 100,
          prevent_recursion: Boolean(e.preventRecursion),
          exclude_recursion: Boolean(e.excludeRecursion),
          delay_until_recursion: Boolean(e.delayUntilRecursion),
          match_whole_words: Boolean(e.matchWholeWords),
          selectiveLogic: e.selectiveLogic ?? 0,
          useProbability: Boolean(e.useProbability),
          probability: e.probability ?? 100,
          ...(e.scanDepth !== null && e.scanDepth !== undefined
            ? { scan_depth: e.scanDepth }
            : {}),
        },
      });
    }
  }

  if (combinedEntries.length === 0) return undefined;

  const bookName =
    lorebooks.length === 1
      ? lorebooks[0].name
      : `${fallbackName.trim() || "Character"} Lorebook`;

  const disableRecursiveScanning = lorebooks.every(
    (lb) => (lb as Record<string, unknown>).recursiveScanning === false,
  );

  return {
    name: bookName,
    scan_depth: lorebooks[0]?.scanDepth ?? 2,
    ...(disableRecursiveScanning ? { recursive_scanning: false } : {}),
    entries: combinedEntries,
  };
}

/** Collect all non-empty greetings from a character template (`firstMes` + `alternateGreetings`). */
export function collectCharacterGreetings(
  template: Pick<CharacterTemplate, "firstMes" | "alternateGreetings">,
): string[] {
  const out: string[] = [];
  const primary = (template.firstMes ?? "").trim();
  if (primary) out.push(primary);
  for (const alt of template.alternateGreetings ?? []) {
    const trimmed = alt.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/** Expand `{{char}}` and `{{user}}` macros across all collected greetings for a character. */
export function expandCharacterGreetings(
  template: Pick<CharacterTemplate, "name" | "firstMes" | "alternateGreetings">,
  playerName: string,
): string[] {
  return collectCharacterGreetings(template).map((g) =>
    expandMacros(g, template.name, playerName),
  );
}

/** Clamp a candidate greeting index to `[0, count - 1]` (or `0` when `count <= 0` or `index` is `NaN`). */
export function clampGreetingIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  const normalized = Number.isNaN(index) ? 0 : Math.floor(index);
  return Math.min(count - 1, Math.max(0, normalized));
}

/**
 * Build a turn-0 assistant opening message (and optional Phase 9A `headSwipeState`
 * when 2+ greetings exist) from pre-expanded greeting strings.
 */
export function buildCardGreetingOpening(
  expandedGreetings: readonly string[],
  selectedIndex: number,
  createdAt: string,
  createMessageId: () => string,
): { message: ChatMessage; headSwipeState?: HeadSwipeState } {
  const clampedIndex = clampGreetingIndex(
    selectedIndex,
    expandedGreetings.length,
  );
  const messageId = createMessageId();
  const message: ChatMessage = {
    id: messageId,
    role: "assistant",
    content: expandedGreetings[clampedIndex] ?? "",
    createdAt,
    turn: 0,
  };

  if (expandedGreetings.length < 2) {
    return { message };
  }

  const headSwipeState: HeadSwipeState = {
    messageId,
    activeIndex: clampedIndex,
    candidates: expandedGreetings.map((content) => ({
      message: {
        id: messageId,
        role: "assistant",
        content,
        createdAt,
        turn: 0,
      },
      turn: 0,
    })),
  };

  return { message, headSwipeState };
}

export type Ccv2CardExportInput = Pick<
  CharacterTemplate,
  | "name"
  | "content"
  | "personality"
  | "scenario"
  | "firstMes"
  | "mesExample"
  | "creatorNotes"
  | "alternateGreetings"
  | "tags"
  | "creator"
  | "cardVersion"
>;

/**
 * Build a spec-compliant `chara_card_v2` payload from a `CharacterTemplate` or
 * `ScenarioCard` (via `buildScenarioCcv2Input`).
 * `system_prompt` and `post_history_instructions` are always emitted empty.
 */
export function buildCcv2CardPayload(
  template: Ccv2CardExportInput,
  options?: { lorebooks?: readonly LorebookFile[] },
): Ccv2CardV2Payload {
  const characterBook = options?.lorebooks?.length
    ? convertLorebooksToCharacterBook(options.lorebooks, template.name)
    : undefined;

  return {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: template.name,
      description: template.content,
      personality: template.personality ?? "",
      scenario: template.scenario ?? "",
      first_mes: template.firstMes ?? "",
      mes_example: template.mesExample ?? "",
      creator_notes: template.creatorNotes ?? "",
      system_prompt: "",
      post_history_instructions: "",
      alternate_greetings: (template.alternateGreetings ?? [])
        .map((g) => g.trim())
        .filter(Boolean),
      tags: [...(template.tags ?? [])],
      creator: template.creator ?? "",
      character_version: template.cardVersion ?? "",
      extensions: {},
      ...(characterBook ? { character_book: characterBook } : {}),
    },
  };
}

export type OriginalCcv2ReferenceInput = {
  ccv2Content?: string;
  scenario?: string;
  ccv2Scenario?: string;
  personality?: string;
  ccv2Personality?: string;
  mesExample?: string;
  ccv2MesExample?: string;
  firstMes?: string;
  alternateGreetings?: readonly string[];
  ccv2CreatorNotes?: string;
  ccv2Tags?: readonly string[];
};

/**
 * Format all 8 preserved original CCv2 fields cleanly for AI Brainstorm
 * reference (shared by both Character Brainstorm and Scenario Brainstorm).
 * Returns `""` when none of the 8 fields carry non-empty content.
 */
export function formatOriginalCcv2Reference(
  card: OriginalCcv2ReferenceInput,
): string {
  const sections: string[] = [];

  const description = card.ccv2Content?.trim();
  if (description) {
    sections.push(`[Original Description]\n${description}`);
  }

  const scenario = card.ccv2Scenario?.trim() || card.scenario?.trim();
  if (scenario) {
    sections.push(`[Original Scenario]\n${scenario}`);
  }

  const personality = card.ccv2Personality?.trim() || card.personality?.trim();
  if (personality) {
    sections.push(`[Original Personality]\n${personality}`);
  }

  const mesExample = card.ccv2MesExample?.trim() || card.mesExample?.trim();
  if (mesExample) {
    sections.push(`[Original Example Dialogue]\n${mesExample}`);
  }

  const firstMes = card.firstMes?.trim();
  if (firstMes) {
    sections.push(`[Original First Message]\n${firstMes}`);
  }

  const altGreetings = normalizeStringList(card.alternateGreetings);
  if (altGreetings && altGreetings.length > 0) {
    const formattedAlts = altGreetings
      .map((g, idx) => `${idx + 1}. ${g}`)
      .join("\n\n");
    sections.push(`[Original Alternate Greetings]\n${formattedAlts}`);
  }

  const creatorNotes = card.ccv2CreatorNotes?.trim();
  if (creatorNotes) {
    sections.push(`[Original Creator Notes]\n${creatorNotes}`);
  }

  const tags = normalizeStringList(card.ccv2Tags);
  if (tags && tags.length > 0) {
    sections.push(`[Original Tags]\n${tags.join(", ")}`);
  }

  return sections.join("\n\n");
}
