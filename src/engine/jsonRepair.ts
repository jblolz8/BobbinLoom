/**
 * Pure string-level JSON repair and reasoning-block stripping helpers shared
 * across both the headless engine (client + server) and provider parsers.
 */

export const THINK_TAG_NAMES =
  "think|thinking|thought|thoughts|reasoning|internal_monologue";
const SELF_CLOSING_THINK_RE = new RegExp(
  `<(?:${THINK_TAG_NAMES})(?:\\s[^>]*)?\\s*\\/>`,
  "gi",
);
const CLOSED_THINK_RE = new RegExp(
  `<(${THINK_TAG_NAMES})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`,
  "gi",
);
const LEADING_CLOSED_THINK_RE = new RegExp(
  `^(?:\\s*(?:<(?:${THINK_TAG_NAMES})(?:\\s[^>]*)?\\s*\\/>|<(${THINK_TAG_NAMES})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>|<\\/(?:${THINK_TAG_NAMES})\\s*>))+\\s*`,
  "i",
);
const LEADING_ORPHAN_CLOSE_RE = new RegExp(
  `^[\\s\\S]*?<\\/(?:${THINK_TAG_NAMES})\\s*>`,
  "i",
);
const UNCLOSED_THINK_RE = new RegExp(
  `<(?:${THINK_TAG_NAMES})(?:\\s[^>]*)?>[\\s\\S]*$`,
  "i",
);

/**
 * Remove only leading closed reasoning wrapper blocks (`<think>...</think>` or
 * `<think />`) at the start of a response without touching `<thought>` tags
 * that may appear inside a subsequent JSON string literal.
 */
export function stripLeadingThinkBlocks(text: string): string {
  if (!text) return "";
  return text.replace(LEADING_CLOSED_THINK_RE, "").trim();
}

/**
 * Remove reasoning blocks (`<think>`, `<thinking>`, `<thought>`, `<thoughts>`,
 * `<reasoning>`, `<internal_monologue>`) emitted by thinking models or ST CoT prompts.
 * Handles self-closing tags, closed blocks, leading orphan closing tags (when an
 * opening tag was in a prefill/prompt), and unclosed trailing blocks truncated at
 * `max_tokens`.
 */
export function stripThinkBlocks(text: string): string {
  if (!text) return "";
  let cleaned = text.replace(SELF_CLOSING_THINK_RE, "");
  cleaned = cleaned.replace(CLOSED_THINK_RE, "");
  cleaned = cleaned.replace(LEADING_ORPHAN_CLOSE_RE, "");
  cleaned = cleaned.replace(UNCLOSED_THINK_RE, "");
  return cleaned.trim();
}

/**
 * Escape raw control characters (U+0000–U+001F) that appear inside double-quoted
 * string literals, and drop backslashes before characters that are not valid JSON
 * escapes (models habitually emit `\'` for apostrophes — invalid JSON). Strict JSON
 * forbids both; some models emit them in prose fields (character sheets, summaries)
 * despite valid examples. The scanner tracks in-string and escape state so valid
 * sequences like \\n or \\" are never double-escaped, and control chars only used
 * as whitespace between tokens are left untouched.
 */
export function repairRawControlChars(text: string): string {
  const VALID_ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t", "u"]);

  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = ch.charCodeAt(0);

    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      continue;
    }

    if (escaped) {
      escaped = false;
      if (code < 0x20) {
        out += escapeControlChar(code);
        continue;
      }
      if (VALID_ESCAPES.has(ch)) {
        out += "\\" + ch;
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }
    if (code < 0x20) {
      out += escapeControlChar(code);
      continue;
    }

    out += ch;
  }

  return out;
}

function escapeControlChar(code: number): string {
  switch (code) {
    case 0x08:
      return "\\b";
    case 0x09:
      return "\\t";
    case 0x0a:
      return "\\n";
    case 0x0c:
      return "\\f";
    case 0x0d:
      return "\\r";
    default:
      return "\\u" + code.toString(16).padStart(4, "0");
  }
}

/**
 * Strip trailing commas before `}` or `]` outside double-quoted strings.
 */
export function stripTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

export function parseStrictOrRepaired(text: string): unknown | null {
  try {
    return JSON.parse(text);
  } catch {
    const repaired = stripTrailingCommas(repairRawControlChars(text));
    if (repaired === text) return null;
    try {
      return JSON.parse(repaired);
    } catch {
      return null;
    }
  }
}
