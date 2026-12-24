/** Runtime-only macro expansion (D10) and sequential ST-compatible prompt macro bus.
 *  Source data is never modified. */
import { sortPlaythroughTags } from "./playthroughTagTaxonomy";
import { ENGINE_MARKER_IDS } from "./promptTimeline";

/**
 * These carry `/g`, so `String.replace` resets `lastIndex` on every call and reuse
 * here is safe. Anything reaching for `.test()` or `.exec()` must build its own
 * regex rather than use these.
 */
const CHAR_OR_USER_RE = /\{\{\s*(char|user)\s*\}\}/gi;
const USER_RE = /\{\{\s*user\s*\}\}/gi;
const PLAYTHROUGH_TAGS_RE = /\{\{\s*playthroughTags\s*\}\}/gi;

export const EMPTY_PLAYTHROUGH_TAGS_FALLBACK =
  "determined by the scenario and story so far";

/** Both macros. Use only where `{{char}}` has an unambiguous owner — a character's
 *  sheet, that character's own runtime block, or their absent one-liner. */
export function expandMacros(
  text: string,
  charName: string,
  playerName: string,
): string {
  return text.replace(CHAR_OR_USER_RE, (_match, name: string) =>
    name.toLowerCase() === "char" ? charName : playerName,
  );
}

/** `{{user}}` only; `{{char}}` is deliberately left literal. For shared or ownerless
 *  text — a lorebook entry belongs to no single character, and neither does a block
 *  covering several of them. Guessing an owner would substitute the wrong name. */
export function expandUserMacro(text: string, playerName: string): string {
  return text.replace(USER_RE, () => playerName);
}

/**
 * Formats a playthrough's assigned tags into a natural, human-readable list
 * preserving category prefixes with spaces (e.g.
 * `"theme: dark romance, setting: modern day, trope: femdom, and trope: power play"`),
 * or returns `"determined by the scenario and story so far"` when no tags are assigned.
 */
export function formatPlaythroughTagsMacro(
  tags?: readonly string[] | null,
): string {
  const sorted = sortPlaythroughTags(tags ? [...tags] : []);
  if (sorted.length === 0) return EMPTY_PLAYTHROUGH_TAGS_FALLBACK;

  const formatted = sorted.map((tag) => {
    const colonIdx = tag.indexOf(":");
    if (colonIdx > 0) {
      const prefix = tag.slice(0, colonIdx).trim();
      const value = tag
        .slice(colonIdx + 1)
        .replace(/_/g, " ")
        .trim();
      return `${prefix}: ${value}`;
    }
    return tag.replace(/_/g, " ").trim();
  });

  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(", ")}, and ${formatted[formatted.length - 1]}`;
}

/**
 * Expands `{{playthroughTags}}` in turn prompt modules at prompt-build time.
 */
export function expandPlaythroughTagsMacro(
  text: string,
  tags?: readonly string[] | null,
): string {
  if (!text.includes("{{")) return text;
  return text.replace(PLAYTHROUGH_TAGS_RE, () =>
    formatPlaythroughTagsMacro(tags),
  );
}

// ── Sequential ST-compatible Macro Bus ──

export type EmittedSurface =
  | "charDescription"
  | "personaDescription"
  | "charPersonality"
  | "mesExamples"
  | "scenario"
  | "worldInfoBefore"
  | "worldInfoAfter";

export type PromptMacroContext = {
  userName?: string;
  /** Compiled active cast name(s) at turn level (single char name, comma-joined group, or fallback). */
  charName?: string;
  groupNames?: string;
  playthroughTags?: readonly string[] | null;
  charDescription?: string;
  charPersonality?: string;
  personaDescription?: string;
  scenario?: string;
  worldInfoBefore?: string;
  worldInfoAfter?: string;
  mesExamples?: string;
  maxContext?: number;
  maxResponse?: number;
  lastMessage?: string;
  lastCharMessage?: string;
  lastUserMessage?: string;
  lastMessageId?: number;
  firstIncludedMessageId?: number;
  /** Deterministic RNG seam for unit tests (`0 <= rng() < 1`). Defaults to `Math.random`. */
  rng?: () => number;
};

export type MacroEntryInput = {
  id: string;
  content: string;
  enabled: boolean;
  marker?: boolean;
};

export type PromptMacroEvaluationResult = {
  resolvedContentById: Map<string, string>;
  emittedSurfaces: Set<EmittedSurface>;
  unknownMacros: string[];
  variables: Map<string, string>;
};

function rollDice(spec: string, rng: () => number): string {
  const trimmed = spec.trim();
  if (!trimmed) return "0";
  // Supports `NdM`, `dM`, `NdM+K`, `NdM-K`, or plain `N` (1..N)
  const diceMatch = /^(\d*)d(\d+)(?:\s*([+-])\s*(\d+))?$/i.exec(trimmed);
  if (diceMatch) {
    const count = Math.min(100, Math.max(1, Number(diceMatch[1] || "1")));
    const sides = Math.min(100_000, Math.max(1, Number(diceMatch[2])));
    const modSign = diceMatch[3];
    const modVal = diceMatch[4] ? Number(diceMatch[4]) : 0;
    let total = 0;
    for (let i = 0; i < count; i++) {
      total += Math.floor(rng() * sides) + 1;
    }
    if (modSign === "+") total += modVal;
    if (modSign === "-") total -= modVal;
    return String(total);
  }
  const plainMax = Number(trimmed);
  if (Number.isInteger(plainMax) && plainMax >= 1) {
    return String(Math.floor(rng() * Math.min(100_000, plainMax)) + 1);
  }
  return "0";
}

function splitMacroParts(inner: string): {
  name: string;
  rawName: string;
  args: string[];
} {
  const trimmed = inner.trim();
  if (trimmed.includes("::")) {
    const [rawPart, ...rest] = trimmed.split("::");
    const rawName = (rawPart ?? "").trim();
    return { name: rawName.toLowerCase(), rawName, args: rest };
  }
  const spaceIdx = trimmed.search(/\s/);
  if (spaceIdx > 0) {
    const rawName = trimmed.slice(0, spaceIdx).trim();
    return {
      name: rawName.toLowerCase(),
      rawName,
      args: [trimmed.slice(spaceIdx + 1).trim()],
    };
  }
  return { name: trimmed.toLowerCase(), rawName: trimmed, args: [] };
}

function evaluateSingleMacro(
  inner: string,
  ctx: PromptMacroContext,
  vars: Map<string, string>,
  emittedSurfaces: Set<EmittedSurface>,
  unknownMacros: Set<string>,
  rng: () => number,
  shield: (value: string) => string,
  unshield: (value: string) => string,
  sentinelStart: string,
): string | null {
  const rawTrimmed = inner.trim();
  // Comments: `{{// ...}}`
  if (rawTrimmed.startsWith("//")) {
    return "";
  }
  // Keep `{{trim}}` for the dedicated newline-collapsing pass after expansion.
  if (rawTrimmed.toLowerCase() === "trim") {
    return "{{trim}}";
  }

  const { name, rawName, args } = splitMacroParts(inner);
  const shieldIfNeeded = (val: string): string =>
    val.includes("{{") || val.includes(sentinelStart) ? shield(val) : val;

  switch (name) {
    case "user":
      return shieldIfNeeded(ctx.userName ?? "{{user}}");
    case "char":
      return shieldIfNeeded(
        ctx.charName !== undefined ? ctx.charName : "{{char}}",
      );
    case "group":
    case "charifnotgroup":
      return shieldIfNeeded(ctx.groupNames ?? ctx.charName ?? "");
    case "playthroughtags":
      return formatPlaythroughTagsMacro(ctx.playthroughTags);
    case "description":
    case "chardescription": {
      const value = ctx.charDescription ?? "";
      if (value.trim()) emittedSurfaces.add("charDescription");
      return value;
    }
    case "persona":
    case "personadescription": {
      const value = ctx.personaDescription ?? "";
      if (value.trim()) emittedSurfaces.add("personaDescription");
      return value;
    }
    case "personality":
    case "charpersonality": {
      const value = ctx.charPersonality ?? "";
      if (value.trim()) emittedSurfaces.add("charPersonality");
      return value;
    }
    case "scenario": {
      const value = ctx.scenario ?? "";
      if (value.trim()) emittedSurfaces.add("scenario");
      return value ? shield(value) : "";
    }
    case "wibefore":
    case "worldinfobefore": {
      const value = ctx.worldInfoBefore ?? "";
      if (value.trim()) emittedSurfaces.add("worldInfoBefore");
      return value;
    }
    case "wiafter":
    case "worldinfoafter": {
      const value = ctx.worldInfoAfter ?? "";
      if (value.trim()) emittedSurfaces.add("worldInfoAfter");
      return value;
    }
    case "mesexamples":
    case "dialogueexamples": {
      const value = ctx.mesExamples ?? "";
      if (value.trim()) emittedSurfaces.add("mesExamples");
      return value;
    }
    case "maxcontext":
    case "maxprompt":
      return ctx.maxContext !== undefined ? String(ctx.maxContext) : "";
    case "maxresponse":
      return ctx.maxResponse !== undefined ? String(ctx.maxResponse) : "";
    case "lastmessage":
      return shieldIfNeeded(ctx.lastMessage ?? "");
    case "lastcharmessage":
      return shieldIfNeeded(ctx.lastCharMessage ?? "");
    case "lastusermessage":
      return shieldIfNeeded(ctx.lastUserMessage ?? "");
    case "lastmessageid":
      return ctx.lastMessageId !== undefined ? String(ctx.lastMessageId) : "";
    case "firstincludedmessageid":
      return ctx.firstIncludedMessageId !== undefined
        ? String(ctx.firstIncludedMessageId)
        : "";
    case "setvar": {
      const key = unshield(args[0] ?? "").trim();
      const val = unshield(args.slice(1).join("::"));
      if (key) vars.set(key, val);
      return "";
    }
    case "getvar": {
      const key = unshield(args[0] ?? "").trim();
      const val = key ? (vars.get(key) ?? "") : "";
      return shieldIfNeeded(val);
    }
    case "addvar": {
      const key = unshield(args[0] ?? "").trim();
      const delta = unshield(args.slice(1).join("::"));
      if (key) {
        const prev = vars.get(key) ?? "";
        const prevNum = Number(prev);
        const deltaNum = Number(delta);
        if (
          prev !== "" &&
          delta !== "" &&
          Number.isFinite(prevNum) &&
          Number.isFinite(deltaNum)
        ) {
          vars.set(key, String(prevNum + deltaNum));
        } else {
          vars.set(key, prev + delta);
        }
      }
      return "";
    }
    case "incvar": {
      const key = unshield(args[0] ?? "").trim();
      if (!key) return "0";
      const prev = Number(vars.get(key) ?? "0");
      const next = (Number.isFinite(prev) ? prev : 0) + 1;
      vars.set(key, String(next));
      return String(next);
    }
    case "decvar": {
      const key = unshield(args[0] ?? "").trim();
      if (!key) return "0";
      const prev = Number(vars.get(key) ?? "0");
      const next = (Number.isFinite(prev) ? prev : 0) - 1;
      vars.set(key, String(next));
      return String(next);
    }
    case "hasvar":
    case "varexists": {
      const key = unshield(args[0] ?? "").trim();
      return key && vars.has(key) ? "true" : "false";
    }
    case "deletevar":
    case "flushvar": {
      const key = unshield(args[0] ?? "").trim();
      if (key) vars.delete(key);
      return "";
    }
    case "random": {
      if (args.length === 0) return "";
      const idx = Math.min(args.length - 1, Math.floor(rng() * args.length));
      return args[idx] ?? "";
    }
    case "roll":
      return rollDice(args.join(" "), rng);
    default: {
      const displayName = unshield(rawName).trim().toLowerCase();
      if (displayName) {
        unknownMacros.add(`{{${displayName}}}`);
      }
      return null; // Leave unknown macros literal
    }
  }
}

const PUA_BASE = 0xe000;
const PUA_SPAN = 256;

function markPuaChars(text: string | undefined, used: Uint8Array): void {
  if (!text) return;
  for (let i = 0; i < text.length; i += 1) {
    const offset = text.charCodeAt(i) - PUA_BASE;
    if (offset >= 0 && offset < PUA_SPAN) {
      used[offset] = 1;
    }
  }
}

function buildContextPuaBitmap(ctx: PromptMacroContext): Uint8Array {
  const used = new Uint8Array(PUA_SPAN);
  markPuaChars(ctx.userName, used);
  markPuaChars(ctx.charName, used);
  markPuaChars(ctx.groupNames, used);
  markPuaChars(ctx.charDescription, used);
  markPuaChars(ctx.charPersonality, used);
  markPuaChars(ctx.personaDescription, used);
  markPuaChars(ctx.scenario, used);
  markPuaChars(ctx.worldInfoBefore, used);
  markPuaChars(ctx.worldInfoAfter, used);
  markPuaChars(ctx.mesExamples, used);
  markPuaChars(ctx.lastMessage, used);
  markPuaChars(ctx.lastCharMessage, used);
  markPuaChars(ctx.lastUserMessage, used);
  if (ctx.playthroughTags) {
    for (const tag of ctx.playthroughTags) {
      markPuaChars(tag, used);
    }
  }
  return used;
}

function stringSourceContains(
  needle: string,
  text: string,
  ctx: PromptMacroContext,
  vars: Map<string, string>,
): boolean {
  if (text.includes(needle)) return true;
  if (ctx.userName?.includes(needle)) return true;
  if (ctx.charName?.includes(needle)) return true;
  if (ctx.groupNames?.includes(needle)) return true;
  if (ctx.charDescription?.includes(needle)) return true;
  if (ctx.charPersonality?.includes(needle)) return true;
  if (ctx.personaDescription?.includes(needle)) return true;
  if (ctx.scenario?.includes(needle)) return true;
  if (ctx.worldInfoBefore?.includes(needle)) return true;
  if (ctx.worldInfoAfter?.includes(needle)) return true;
  if (ctx.mesExamples?.includes(needle)) return true;
  if (ctx.lastMessage?.includes(needle)) return true;
  if (ctx.lastCharMessage?.includes(needle)) return true;
  if (ctx.lastUserMessage?.includes(needle)) return true;
  if (ctx.playthroughTags) {
    for (const tag of ctx.playthroughTags) {
      if (tag.includes(needle)) return true;
    }
  }
  for (const val of vars.values()) {
    if (val.includes(needle)) return true;
  }
  return false;
}

/**
 * Pick per-call unforgeable sentinel delimiters absent from `text`, `ctx`, and `vars`
 * using a single-pass `Uint8Array(256)` PUA occupancy bitmap (preferring a single
 * unused code unit that cannot be forged via split concatenation).
 */
function chooseSentinelDelimiters(
  text: string,
  ctx: PromptMacroContext,
  vars: Map<string, string>,
  precomputedCtxUsed?: Uint8Array,
): { start: string; end: string } {
  const used = precomputedCtxUsed
    ? new Uint8Array(precomputedCtxUsed)
    : buildContextPuaBitmap(ctx);
  markPuaChars(text, used);
  for (const val of vars.values()) {
    markPuaChars(val, used);
  }
  for (let offset = 0; offset < PUA_SPAN; offset += 1) {
    if (used[offset] === 0) {
      const ch = String.fromCharCode(PUA_BASE + offset);
      return { start: ch, end: ch };
    }
  }
  let nonce = 0;
  while (true) {
    const start = `\uE000BL${nonce}_`;
    const end = `_${nonce}LB\uE001`;
    if (
      !stringSourceContains(start, text, ctx, vars) &&
      !stringSourceContains(end, text, ctx, vars)
    ) {
      return { start, end };
    }
    nonce += 1;
  }
}

function expandPromptMacrosInTextInternal(
  text: string,
  ctx: PromptMacroContext,
  vars: Map<string, string>,
  emittedSurfaces: Set<EmittedSurface>,
  unknownMacros: Set<string>,
  rng: () => number,
  precomputedCtxUsed?: Uint8Array,
): string {
  if (!text || !text.includes("{{")) return text;

  let current = text;
  const { start: sentinelStart, end: sentinelEnd } = chooseSentinelDelimiters(
    text,
    ctx,
    vars,
    precomputedCtxUsed,
  );
  const trimSentinel = `${sentinelStart}T${sentinelEnd}`;
  let sentinelRe: RegExp | null = null;

  // Iteratively resolve innermost `{{...}}` spans (no nested `{{` or `}}` inside).
  // Unknown macros and pre-expanded surfaces like `{{scenario}}` are shielded with
  // per-call unforgeable placeholders so they stay literal without 8-pass
  // double-evaluation, stalling outer loops, or colliding with literal PUA text.
  const shielded: string[] = [];
  const shield = (value: string): string => {
    const token = `${sentinelStart}M${shielded.length}${sentinelEnd}`;
    shielded.push(value);
    return token;
  };
  const unshield = (value: string): string => {
    if (!value.includes(sentinelStart)) return value;
    if (!sentinelRe) {
      sentinelRe = new RegExp(
        `${sentinelStart}(T|M(\\d+))${sentinelEnd}`,
        "g",
      );
    }
    return value.replace(sentinelRe, (_m, kind: string, idx?: string) => {
      if (kind === "T") return "{{trim}}";
      return shielded[Number(idx)] ?? "";
    });
  };
  const INNERMOST_RE = /\{\{((?:(?!\{\{|\}\})[\s\S])*)\}\}/g;

  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false;
    current = current.replace(INNERMOST_RE, (full, inner: string) => {
      const evaluated = evaluateSingleMacro(
        inner,
        ctx,
        vars,
        emittedSurfaces,
        unknownMacros,
        rng,
        shield,
        unshield,
        sentinelStart,
      );
      if (evaluated === null) {
        changed = true;
        return shield(unshield(full));
      }
      if (evaluated === "{{trim}}") {
        changed = true;
        return trimSentinel;
      }
      changed = true;
      return evaluated;
    });
    if (!changed) break;
  }

  // Collapse template `{{trim}}` markers and adjacent newlines BEFORE restoring
  // shielded surfaces so literal `{{trim}}` inside `{{scenario}}` stays byte-identical.
  if (current.includes(trimSentinel)) {
    const trimSentinelRe = new RegExp(
      `(?:\\r?\\n)*${trimSentinel}(?:\\r?\\n)*`,
      "g",
    );
    current = current.replace(trimSentinelRe, "");
  }

  // Restore shielded literal/pre-expanded tokens in a single non-re-scanning pass.
  if (shielded.length > 0 || current.includes(sentinelStart)) {
    current = unshield(current);
  }

  return current;
}

/**
 * Evaluate `{{...}}` macros inside a single string, resolving nested braces
 * innermost-first (capped to prevent runaway recursion), then collapsing `{{trim}}`.
 */
export function expandPromptMacrosInText(
  text: string,
  ctx: PromptMacroContext,
  vars: Map<string, string>,
  emittedSurfaces: Set<EmittedSurface>,
  unknownMacros: Set<string>,
  rng: () => number = ctx.rng ?? Math.random,
): string {
  return expandPromptMacrosInTextInternal(
    text,
    ctx,
    vars,
    emittedSurfaces,
    unknownMacros,
    rng,
  );
}

/**
 * Evaluate macros sequentially across all enabled timeline entries in `prompt_order`
 * BEFORE splitting relative vs. in-chat depth entries, matching SillyTavern's
 * `getPromptCollection` evaluation order so `{{setvar}}` feeds downstream `{{getvar}}`.
 */
export function evaluatePromptMacros(
  entries: readonly MacroEntryInput[],
  ctx: PromptMacroContext,
): PromptMacroEvaluationResult {
  const vars = new Map<string, string>();
  const emittedSurfaces = new Set<EmittedSurface>();
  const unknownMacros = new Set<string>();
  const resolvedContentById = new Map<string, string>();
  const rng = ctx.rng ?? Math.random;
  let ctxPuaBitmap: Uint8Array | undefined;

  for (const entry of entries) {
    if (!entry.enabled) continue;
    if (entry.marker) {
      // Record Engine Marker surface emission when its compiled content is non-empty.
      if (
        entry.id === ENGINE_MARKER_IDS.CHAR_DESCRIPTION &&
        (ctx.charDescription ?? "").trim()
      ) {
        emittedSurfaces.add("charDescription");
      } else if (
        entry.id === ENGINE_MARKER_IDS.PERSONA_DESCRIPTION &&
        (ctx.personaDescription ?? "").trim()
      ) {
        emittedSurfaces.add("personaDescription");
      } else if (
        entry.id === ENGINE_MARKER_IDS.CHAR_PERSONALITY &&
        (ctx.charPersonality ?? "").trim()
      ) {
        emittedSurfaces.add("charPersonality");
      } else if (
        entry.id === ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES &&
        (ctx.mesExamples ?? "").trim()
      ) {
        emittedSurfaces.add("mesExamples");
      } else if (
        entry.id === ENGINE_MARKER_IDS.SCENARIO &&
        (ctx.scenario ?? "").trim()
      ) {
        emittedSurfaces.add("scenario");
      } else if (
        entry.id === ENGINE_MARKER_IDS.WORLD_INFO_BEFORE &&
        (ctx.worldInfoBefore ?? "").trim()
      ) {
        emittedSurfaces.add("worldInfoBefore");
      } else if (
        entry.id === ENGINE_MARKER_IDS.WORLD_INFO_AFTER &&
        (ctx.worldInfoAfter ?? "").trim()
      ) {
        emittedSurfaces.add("worldInfoAfter");
      }
      continue;
    }

    if (entry.content.includes("{{")) {
      if (!ctxPuaBitmap) {
        ctxPuaBitmap = buildContextPuaBitmap(ctx);
      }
      const resolved = expandPromptMacrosInTextInternal(
        entry.content,
        ctx,
        vars,
        emittedSurfaces,
        unknownMacros,
        rng,
        ctxPuaBitmap,
      );
      resolvedContentById.set(entry.id, resolved);
    } else {
      resolvedContentById.set(entry.id, entry.content);
    }
  }

  return {
    resolvedContentById,
    emittedSurfaces,
    unknownMacros: [...unknownMacros],
    variables: vars,
  };
}
