/** Runtime-only macro expansion (D10) and sequential ST-compatible prompt macro bus.
 *  Source data is never modified. */
import { sortPlaythroughTags } from "./playthroughTagTaxonomy";

/**
 * These carry `/g`, so `String.replace` resets `lastIndex` on every call and reuse
 * here is safe. Anything reaching for `.test()` or `.exec()` must build its own
 * regex rather than use these.
 */
const CHAR_RE = /\{\{\s*char\s*\}\}/gi;
const USER_RE = /\{\{\s*user\s*\}\}/gi;
const PLAYTHROUGH_TAGS_RE = /\{\{\s*playthroughTags\s*\}\}/gi;
const TRIM_MACRO_RE = /(?:\r?\n)*\{\{\s*trim\s*\}\}(?:\r?\n)*/gi;

export const EMPTY_PLAYTHROUGH_TAGS_FALLBACK =
  "determined by the scenario and story so far";

/** Both macros. Use only where `{{char}}` has an unambiguous owner — a character's
 *  sheet, that character's own runtime block, or their absent one-liner. */
export function expandMacros(
  text: string,
  charName: string,
  playerName: string,
): string {
  return text
    .replace(CHAR_RE, () => charName)
    .replace(USER_RE, () => playerName);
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

function splitMacroParts(inner: string): { name: string; args: string[] } {
  const trimmed = inner.trim();
  if (trimmed.includes("::")) {
    const [rawName, ...rest] = trimmed.split("::");
    return { name: (rawName ?? "").trim().toLowerCase(), args: rest };
  }
  const spaceIdx = trimmed.search(/\s/);
  if (spaceIdx > 0) {
    return {
      name: trimmed.slice(0, spaceIdx).trim().toLowerCase(),
      args: [trimmed.slice(spaceIdx + 1).trim()],
    };
  }
  return { name: trimmed.toLowerCase(), args: [] };
}

function evaluateSingleMacro(
  inner: string,
  ctx: PromptMacroContext,
  vars: Map<string, string>,
  emittedSurfaces: Set<EmittedSurface>,
  unknownMacros: Set<string>,
  rng: () => number,
  unshield: (value: string) => string,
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

  const { name, args } = splitMacroParts(inner);

  switch (name) {
    case "user":
      return ctx.userName ?? "{{user}}";
    case "char":
      return ctx.charName !== undefined ? ctx.charName : "{{char}}";
    case "group":
    case "charifnotgroup":
      return ctx.groupNames ?? ctx.charName ?? "";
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
      return value;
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
      return ctx.lastMessage ?? "";
    case "lastcharmessage":
      return ctx.lastCharMessage ?? "";
    case "lastusermessage":
      return ctx.lastUserMessage ?? "";
    case "lastmessageid":
      return ctx.lastMessageId !== undefined ? String(ctx.lastMessageId) : "";
    case "firstincludedmessageid":
      return ctx.firstIncludedMessageId !== undefined
        ? String(ctx.firstIncludedMessageId)
        : "";
    case "setvar": {
      const key = (args[0] ?? "").trim();
      const val = unshield(args.slice(1).join("::"));
      if (key) vars.set(key, val);
      return "";
    }
    case "getvar": {
      const key = (args[0] ?? "").trim();
      return key ? (vars.get(key) ?? "") : "";
    }
    case "addvar": {
      const key = (args[0] ?? "").trim();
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
      const key = (args[0] ?? "").trim();
      if (!key) return "0";
      const prev = Number(vars.get(key) ?? "0");
      const next = (Number.isFinite(prev) ? prev : 0) + 1;
      vars.set(key, String(next));
      return String(next);
    }
    case "decvar": {
      const key = (args[0] ?? "").trim();
      if (!key) return "0";
      const prev = Number(vars.get(key) ?? "0");
      const next = (Number.isFinite(prev) ? prev : 0) - 1;
      vars.set(key, String(next));
      return String(next);
    }
    case "hasvar":
    case "varexists": {
      const key = (args[0] ?? "").trim();
      return key && vars.has(key) ? "true" : "false";
    }
    case "deletevar":
    case "flushvar": {
      const key = (args[0] ?? "").trim();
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
      if (name) {
        unknownMacros.add(`{{${name}}}`);
      }
      return null; // Leave unknown macros literal
    }
  }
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
  if (!text || !text.includes("{{")) return text;

  let current = text;
  // Iteratively resolve innermost `{{...}}` spans (no nested `{{` or `}}` inside).
  // Unknown macros are temporarily shielded with placeholders so they stay literal
  // without stalling outer loops.
  const shielded: string[] = [];
  const unshield = (value: string): string =>
    shielded.length === 0 || !value.includes("\uE000")
      ? value
      : value.replace(
          /\uE000MACRO_(\d+)\uE001/g,
          (_m, idx) => shielded[Number(idx)] ?? "",
        );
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
        unshield,
      );
      if (evaluated === null) {
        const token = `\uE000MACRO_${shielded.length}\uE001`;
        shielded.push(full);
        changed = true;
        return token;
      }
      if (evaluated === "{{trim}}") {
        const token = `\uE000MACRO_${shielded.length}\uE001`;
        shielded.push("{{trim}}");
        changed = true;
        return token;
      }
      changed = true;
      return evaluated;
    });
    if (!changed) break;
  }

  // Restore shielded literal/trim tokens.
  current = unshield(current);

  // Collapse `{{trim}}` and any adjacent newlines (mirrors ST MacroEngine.js:L313-L315).
  if (current.includes("{{")) {
    current = current.replace(TRIM_MACRO_RE, "");
  }

  return current;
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

  for (const entry of entries) {
    if (!entry.enabled) continue;
    if (entry.marker) {
      // Record Engine Marker surface emission when its compiled content is non-empty.
      if (
        entry.id === "charDescription" &&
        (ctx.charDescription ?? "").trim()
      ) {
        emittedSurfaces.add("charDescription");
      } else if (
        entry.id === "personaDescription" &&
        (ctx.personaDescription ?? "").trim()
      ) {
        emittedSurfaces.add("personaDescription");
      } else if (
        entry.id === "charPersonality" &&
        (ctx.charPersonality ?? "").trim()
      ) {
        emittedSurfaces.add("charPersonality");
      } else if (
        entry.id === "dialogueExamples" &&
        (ctx.mesExamples ?? "").trim()
      ) {
        emittedSurfaces.add("mesExamples");
      } else if (entry.id === "scenario" && (ctx.scenario ?? "").trim()) {
        emittedSurfaces.add("scenario");
      } else if (
        entry.id === "worldInfoBefore" &&
        (ctx.worldInfoBefore ?? "").trim()
      ) {
        emittedSurfaces.add("worldInfoBefore");
      } else if (
        entry.id === "worldInfoAfter" &&
        (ctx.worldInfoAfter ?? "").trim()
      ) {
        emittedSurfaces.add("worldInfoAfter");
      }
      continue;
    }

    const resolved = expandPromptMacrosInText(
      entry.content,
      ctx,
      vars,
      emittedSurfaces,
      unknownMacros,
      rng,
    );
    resolvedContentById.set(entry.id, resolved);
  }

  return {
    resolvedContentById,
    emittedSurfaces,
    unknownMacros: [...unknownMacros],
    variables: vars,
  };
}
