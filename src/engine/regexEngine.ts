/**
 * Pure, synchronous SillyTavern-compatible Regex Script engine.
 * Supports Global and Preset scopes, Prompt-Only vs Display-Only execution modes,
 * depth bounds, trimStrings, `{{match}}`, `$1` / `$<named>` captures,
 * substituteRegex (NONE / RAW / ESCAPED), LRU RegExp caching, and synchronous
 * length/time ReDoS safety bounds.
 */
import type { RegexScript } from "../schemas";
import { expandMacros } from "./macros";

export const REGEX_PLACEMENT = {
  MD_DISPLAY: 0,
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
} as const;

export const SUBSTITUTE_FIND_REGEX = {
  NONE: 0,
  RAW: 1,
  ESCAPED: 2,
} as const;

export const MAX_REGEX_PATTERN_LENGTH = 2000;
export const MAX_REGEX_INPUT_LENGTH = 100_000;
export const DEFAULT_REGEX_BUDGET_MS = 50;
const REGEX_CACHE_LIMIT = 500;

const regexCache = new Map<string, RegExp>();

/**
 * Parse a SillyTavern `/pattern/flags` string (or plain pattern) into a `RegExp`.
 * Returns `null` on oversized patterns or invalid syntax/flags.
 */
export function parseRegexFromString(raw: string): RegExp | null {
  if (!raw || raw.length > MAX_REGEX_PATTERN_LENGTH) return null;

  const cached = regexCache.get(raw);
  if (cached) {
    regexCache.delete(raw);
    regexCache.set(raw, cached);
    if (cached.global || cached.sticky) cached.lastIndex = 0;
    return cached;
  }

  let pattern = raw;
  let flags = "";
  const slashMatch = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(raw);
  if (slashMatch) {
    pattern = slashMatch[1] ?? "";
    flags = slashMatch[2] ?? "";
  }

  try {
    const compiled = new RegExp(pattern, flags);
    if (regexCache.size >= REGEX_CACHE_LIMIT) {
      const oldest = regexCache.keys().next().value;
      if (oldest !== undefined) regexCache.delete(oldest);
    }
    regexCache.set(raw, compiled);
    return compiled;
  } catch {
    return null;
  }
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, (ch) => {
    switch (ch) {
      case "\n":
        return "\\n";
      case "\r":
        return "\\r";
      case "\t":
        return "\\t";
      case "\v":
        return "\\v";
      case "\f":
        return "\\f";
      case "\0":
        return "\\0";
      default:
        return `\\${ch}`;
    }
  });
}

function substituteSimpleMacros(
  text: string,
  macroContext?: { userName?: string; charName?: string },
): string {
  if (!macroContext || !text.includes("{{")) return text;
  const charName = macroContext.charName ?? "";
  const userName = macroContext.userName ?? "";
  let out = text;
  if (charName && userName) {
    out = expandMacros(out, charName, userName);
  } else {
    if (userName) out = out.replace(/\{\{\s*user\s*\}\}/gi, userName);
    if (charName) out = out.replace(/\{\{\s*char\s*\}\}/gi, charName);
  }
  return out;
}

function applyTrimStrings(
  value: string,
  trimStrings: readonly string[],
  macroContext?: { userName?: string; charName?: string },
): string {
  let out = value;
  for (const rawTrim of trimStrings) {
    if (!rawTrim) continue;
    const expanded = substituteSimpleMacros(rawTrim, macroContext);
    if (expanded) {
      out = out.split(expanded).join("");
    }
  }
  return out;
}

export type RegexApplyMode = "prompt" | "display" | "raw";

export type ApplyRegexOptions = {
  placement: number;
  mode: RegexApplyMode;
  /** Message depth from the newest message (0 = newest). */
  depth?: number;
  isEdit?: boolean;
  /** Maximum cumulative execution budget in milliseconds before skipping remaining scripts. */
  budgetMs?: number;
  macroContext?: { userName?: string; charName?: string };
};

export type ApplyRegexResult = {
  text: string;
  appliedCount: number;
  warnings: string[];
};

export function runSingleRegexScript(
  script: RegexScript,
  rawString: string,
  macroContext?: { userName?: string; charName?: string },
): string {
  if (!script || script.disabled || !script.findRegex || !rawString) {
    return rawString;
  }

  let findPattern = script.findRegex;
  if (script.substituteRegex === SUBSTITUTE_FIND_REGEX.RAW) {
    findPattern = substituteSimpleMacros(findPattern, macroContext);
  } else if (script.substituteRegex === SUBSTITUTE_FIND_REGEX.ESCAPED) {
    const escapedCtx = macroContext
      ? {
          userName: macroContext.userName
            ? escapeRegexLiteral(macroContext.userName)
            : undefined,
          charName: macroContext.charName
            ? escapeRegexLiteral(macroContext.charName)
            : undefined,
        }
      : undefined;
    findPattern = substituteSimpleMacros(findPattern, escapedCtx);
  }

  const regex = parseRegexFromString(findPattern);
  if (!regex) return rawString;
  if (regex.global || regex.sticky) regex.lastIndex = 0;

  const replaceTemplate = (script.replaceString ?? "").replace(
    /\{\{match\}\}/gi,
    "$0",
  );
  const trims = script.trimStrings ?? [];

  return rawString.replace(regex, (...args: unknown[]) => {
    const fullMatch = String(args[0] ?? "");
    const lastArg = args[args.length - 1];
    const groups =
      typeof lastArg === "object" && lastArg !== null
        ? (lastArg as Record<string, string | undefined>)
        : undefined;
    // `args` is `[match, p1..pK, offset, wholeInputString, groups?]`.
    // Exclude trailing `offset`, `wholeInputString`, and optional `groups` so
    // out-of-range `$N` never reads `wholeInputString` at `args[K + 2]`.
    const captureLimit = groups !== undefined ? args.length - 3 : args.length - 2;

    const replaced = replaceTemplate.replace(
      /\$(\d+)|\$<([^>]+)>/g,
      (_token, numStr?: string, groupName?: string) => {
        let captured: string | undefined;
        if (numStr !== undefined) {
          const idx = Number(numStr);
          captured =
            idx === 0
              ? fullMatch
              : idx > 0 && idx < captureLimit && typeof args[idx] === "string"
                ? (args[idx] as string)
                : "";
        } else if (groupName !== undefined) {
          captured = groups?.[groupName] ?? "";
        }
        if (!captured) return "";
        return applyTrimStrings(captured, trims, macroContext);
      },
    );

    return substituteSimpleMacros(replaced, macroContext);
  });
}

/**
 * Execute an ordered list of Regex Scripts against a string with depth, placement,
 * execution-mode filtering, and synchronous ReDoS bounds.
 */
export function applyRegexScripts(
  rawString: string,
  scripts: readonly RegexScript[] | undefined,
  options: ApplyRegexOptions,
): ApplyRegexResult {
  if (!rawString || !scripts || scripts.length === 0) {
    return { text: rawString, appliedCount: 0, warnings: [] };
  }
  if (rawString.length > MAX_REGEX_INPUT_LENGTH) {
    return {
      text: rawString,
      appliedCount: 0,
      warnings: [
        `Skipped regex scripts: input length (${rawString.length}) exceeded safety limit (${MAX_REGEX_INPUT_LENGTH}).`,
      ],
    };
  }

  const budgetMs = options.budgetMs ?? DEFAULT_REGEX_BUDGET_MS;
  const start = performance.now();
  let current = rawString;
  let appliedCount = 0;
  const warnings: string[] = [];

  for (const script of scripts) {
    if (!script || script.disabled || !script.findRegex) continue;

    // Mode filtering mirrors SillyTavern's engine.js:L349-L355
    const modeMatches =
      (options.mode === "display" && script.markdownOnly) ||
      (options.mode === "prompt" && script.promptOnly) ||
      (options.mode === "raw" && !script.markdownOnly && !script.promptOnly);
    if (!modeMatches) continue;

    if (options.isEdit && !script.runOnEdit) continue;
    if (!script.placement.includes(options.placement)) continue;

    if (typeof options.depth === "number") {
      if (
        script.minDepth !== null &&
        script.minDepth !== undefined &&
        script.minDepth >= -1 &&
        options.depth < script.minDepth
      ) {
        continue;
      }
      if (
        script.maxDepth !== null &&
        script.maxDepth !== undefined &&
        script.maxDepth >= 0 &&
        options.depth > script.maxDepth
      ) {
        continue;
      }
    }

    if (performance.now() - start > budgetMs) {
      warnings.push(
        `Regex execution budget (${budgetMs}ms) exceeded before "${script.scriptName}"; skipped remaining scripts.`,
      );
      break;
    }

    if (script.findRegex.length > MAX_REGEX_PATTERN_LENGTH) {
      warnings.push(
        `Skipped regex "${script.scriptName}": pattern length exceeds ${MAX_REGEX_PATTERN_LENGTH} chars.`,
      );
      continue;
    }

    const next = runSingleRegexScript(script, current, options.macroContext);
    if (next !== current) {
      current = next;
      appliedCount += 1;
    }
  }

  return { text: current, appliedCount, warnings };
}

/**
 * Parse a SillyTavern Regex JSON array (e.g. `FF5 Regex 3.0 Suite.json` or
 * `preset.extensions.regex_scripts`) into validated `RegexScript[]`.
 */
export function parseStRegexArray(
  raw: unknown,
  idGenerator: () => string = () =>
    `rx_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`,
): { scripts: RegexScript[]; skipped: number } {
  if (!Array.isArray(raw)) {
    return { scripts: [], skipped: 0 };
  }
  const scripts: RegexScript[] = [];
  let skipped = 0;

  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skipped += 1;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const candidate: RegexScript = {
      id:
        typeof obj.id === "string" && obj.id.trim().length > 0
          ? obj.id.trim()
          : idGenerator(),
      scriptName:
        typeof obj.scriptName === "string" && obj.scriptName.trim().length > 0
          ? obj.scriptName.trim()
          : "Untitled Regex",
      findRegex: typeof obj.findRegex === "string" ? obj.findRegex : "",
      replaceString:
        typeof obj.replaceString === "string" ? obj.replaceString : "",
      trimStrings: Array.isArray(obj.trimStrings)
        ? obj.trimStrings.filter((s): s is string => typeof s === "string")
        : [],
      placement: Array.isArray(obj.placement)
        ? obj.placement
            .map((n) => {
              if (typeof n === "number") return n;
              if (typeof n === "string" && n.trim().length > 0) {
                return Number(n);
              }
              return Number.NaN;
            })
            .filter((n) => Number.isSafeInteger(n))
        : [REGEX_PLACEMENT.AI_OUTPUT],
      disabled: Boolean(obj.disabled),
      markdownOnly: Boolean(obj.markdownOnly),
      promptOnly: Boolean(obj.promptOnly),
      runOnEdit: Boolean(obj.runOnEdit),
      substituteRegex:
        typeof obj.substituteRegex === "number" &&
        Number.isSafeInteger(obj.substituteRegex) &&
        obj.substituteRegex >= 0 &&
        obj.substituteRegex <= 2
          ? obj.substituteRegex
          : 0,
      minDepth:
        typeof obj.minDepth === "number" &&
        Number.isFinite(obj.minDepth) &&
        Number.isSafeInteger(Math.trunc(obj.minDepth))
          ? Math.trunc(obj.minDepth) || 0
          : null,
      maxDepth:
        typeof obj.maxDepth === "number" &&
        Number.isFinite(obj.maxDepth) &&
        Number.isSafeInteger(Math.trunc(obj.maxDepth))
          ? Math.trunc(obj.maxDepth) || 0
          : null,
    };

    scripts.push(candidate);
  }

  return { scripts, skipped };
}
