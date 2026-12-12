import { THINK_TAG_NAMES } from "./jsonRepair";

/**
 * Pure, zero-I/O SSE frame parser and incremental JSON `"narrative"` extractor
 * shared across server providers, client fetch streams, and headless tests.
 */

export type SseFrame = {
  event: string;
  data: string;
};

export type TurnStreamEvent =
  | { type: "thinking" }
  | { type: "narrative"; delta: string };

const THINK_TAG_LIST = THINK_TAG_NAMES.split("|");
const SELF_CLOSING_THINK_TAG_RE = new RegExp(
  `^<(${THINK_TAG_NAMES})(?:\\s[^>]*)?\\s*\\/>$`,
  "i",
);
const OPEN_THINK_TAG_RE = new RegExp(
  `^<(${THINK_TAG_NAMES})(?:\\s[^>]*)?>$`,
  "i",
);
const CLOSE_THINK_TAG_RE = new RegExp(`^<\\/(${THINK_TAG_NAMES})\\s*>$`, "i");
const SINGLE_LINE_FENCE_JSON_RE = /^```(?:[a-zA-Z0-9_-]+)?[ \t]*(?=\{)/;
const LEADING_FENCE_HEADER_RE = /^```(?:[a-zA-Z0-9_-]+)?[ \t]*/;
const MAX_OPEN_TAG_BUFFER = 96;

/**
 * Stateful O(M) WHATWG-compliant SSE frame parser.
 * Scans only incoming chunks via native `indexOf` (no quadratic rescanning on
 * large multi-chunk `done` payloads), handles `\r\n`, `\n`, and `\r` line
 * endings (including `\r` split from `\n` across chunk boundaries), comment
 * lines (`:`), optional single leading space after `:`, and multi-line `data:`
 * concatenation.
 */
export function createSseFrameParser(): {
  push(chunk: string): SseFrame[];
  flush(): SseFrame[];
} {
  let pendingFragments: string[] = [];
  let pendingCr = false;
  let eventName = "";
  let dataLines: string[] = [];

  function dispatchIfReady(out: SseFrame[]) {
    if (dataLines.length > 0) {
      out.push({
        event: eventName || "message",
        data: dataLines.join("\n"),
      });
    }
    eventName = "";
    dataLines = [];
  }

  function processLine(line: string, out: SseFrame[]) {
    if (line === "") {
      dispatchIfReady(out);
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      eventName = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  function emitPendingLine(tail: string, out: SseFrame[]) {
    if (pendingFragments.length === 0) {
      processLine(tail, out);
      return;
    }
    if (tail.length > 0) {
      pendingFragments.push(tail);
    }
    const fullLine = pendingFragments.join("");
    pendingFragments = [];
    processLine(fullLine, out);
  }

  return {
    push(chunk: string): SseFrame[] {
      if (!chunk) return [];
      const out: SseFrame[] = [];
      let pos = 0;

      if (pendingCr) {
        pendingCr = false;
        emitPendingLine("", out);
        if (chunk.charCodeAt(0) === 0x0a) {
          pos = 1;
        }
      }

      while (pos < chunk.length) {
        const nlIdx = chunk.indexOf("\n", pos);
        const crIdx = chunk.indexOf("\r", pos);

        let eolIdx: number;
        let isCr = false;
        if (nlIdx === -1 && crIdx === -1) {
          pendingFragments.push(pos === 0 ? chunk : chunk.slice(pos));
          break;
        } else if (nlIdx === -1) {
          eolIdx = crIdx;
          isCr = true;
        } else if (crIdx === -1) {
          eolIdx = nlIdx;
        } else if (crIdx < nlIdx) {
          eolIdx = crIdx;
          isCr = true;
        } else {
          eolIdx = nlIdx;
        }

        const segment = chunk.slice(pos, eolIdx);
        if (isCr && eolIdx + 1 === chunk.length) {
          if (segment.length > 0) {
            pendingFragments.push(segment);
          }
          pendingCr = true;
          break;
        }

        emitPendingLine(segment, out);
        if (isCr && chunk.charCodeAt(eolIdx + 1) === 0x0a) {
          pos = eolIdx + 2;
        } else {
          pos = eolIdx + 1;
        }
      }

      return out;
    },
    flush(): SseFrame[] {
      const out: SseFrame[] = [];
      if (pendingCr) {
        pendingCr = false;
        emitPendingLine("", out);
      } else if (pendingFragments.length > 0) {
        const fullLine = pendingFragments.join("");
        pendingFragments = [];
        processLine(fullLine, out);
      }
      dispatchIfReady(out);
      return out;
    },
  };
}

function couldBeLeadingThinkTagPrefix(candidate: string): boolean {
  if (!candidate.startsWith("<") || candidate.length > MAX_OPEN_TAG_BUFFER) {
    return false;
  }
  const rest = candidate.slice(1).toLowerCase();
  if (rest === "" || rest === "/") return true;
  const isClose = rest.startsWith("/");
  const afterSlash = isClose ? rest.slice(1) : rest;
  if (afterSlash === "") return true;

  // Match either a partial tag name ("thi" -> "think"), an opening tag with
  // trailing "/" before ">" ("<think/"), a closing tag with trailing spaces
  // ("</think "), or an opening tag followed by attributes.
  const spaceIdx = afterSlash.search(/\s/);
  if (spaceIdx === -1) {
    if (!isClose && afterSlash.endsWith("/")) {
      return THINK_TAG_LIST.includes(afterSlash.slice(0, -1));
    }
    return THINK_TAG_LIST.some((tag) => tag.startsWith(afterSlash));
  }
  const tagName = afterSlash.slice(0, spaceIdx);
  if (!THINK_TAG_LIST.includes(tagName)) return false;
  if (isClose) {
    return afterSlash.slice(spaceIdx).trim() === "";
  }
  return true;
}

/**
 * Incremental parser for streaming OpenAI-compatible turn content.
 *
 * - Leading outer `<think|thinking|thought|thoughts|reasoning|internal_monologue>`
 *   wrapper blocks (before the root JSON `{`) emit `{ type: "thinking" }` and
 *   are suppressed.
 * - Optional markdown code fences (```` ```json ````) before `{` are skipped.
 * - Once root `{` opens, the top-level (`depth === 1`) `"narrative"` string
 *   value is incrementally unescaped (including `\uXXXX` + UTF-16 surrogate
 *   pairs and malformed escapes like `\'`) and emitted as `{ type: "narrative", delta }`.
 * - `<thought>` tags inside the `"narrative"` string value are preserved
 *   verbatim as story prose (matching `patchParser.ts`).
 * - Non-JSON plain-text responses fall back cleanly to raw narrative streaming.
 */
export function createTurnStreamParser(): {
  push(chunk: string): TurnStreamEvent[];
  flush(): TurnStreamEvent[];
} {
  type Mode = "preamble" | "outer_think" | "json" | "json_done" | "plain_text";
  type StringRole = "key" | "narrative" | "other";

  let mode: Mode = "preamble";
  let preambleBuf = "";
  let thinkBuf = "";
  let outerThinkCloseRe: RegExp | null = null;
  let outerThinkTailCap = 0;

  let emittedThinking = false;
  let emittedNarrative = false;

  // JSON depth-1 `"narrative"` scanner state
  let braceDepth = 0;
  let bracketDepth = 0;
  let expectKey = false;
  let awaitingColon = false;
  let awaitingNarrativeValue = false;
  let lastDepth1Key = "";
  let inString = false;
  let stringRole: StringRole = "other";
  let keyBuf = "";
  let keyUnicodeDigits: string | null = null;
  let escaped = false;
  let unicodeDigits: string | null = null;
  let pendingHighSurrogate: number | null = null;

  function emitThinkingOnce(out: TurnStreamEvent[]) {
    if (!emittedThinking && !emittedNarrative) {
      emittedThinking = true;
      out.push({ type: "thinking" });
    }
  }

  function appendNarrativeChar(ch: string, narrativeChunk: string[]) {
    if (ch.length === 1) {
      const code = ch.charCodeAt(0);
      if (code >= 0xd800 && code <= 0xdfff) {
        handleUnicodeCodeUnit(code, narrativeChunk);
        return;
      }
    }
    if (pendingHighSurrogate !== null) {
      narrativeChunk.push(String.fromCharCode(pendingHighSurrogate));
      pendingHighSurrogate = null;
    }
    narrativeChunk.push(ch);
  }

  function flushNarrativeChunk(
    narrativeChunk: string[],
    out: TurnStreamEvent[],
  ) {
    if (narrativeChunk.length === 0) return;
    emittedNarrative = true;
    out.push({ type: "narrative", delta: narrativeChunk.join("") });
    narrativeChunk.length = 0;
  }

  function handleUnicodeCodeUnit(code: number, narrativeChunk: string[]) {
    if (pendingHighSurrogate !== null) {
      if (code >= 0xdc00 && code <= 0xdfff) {
        narrativeChunk.push(String.fromCharCode(pendingHighSurrogate, code));
        pendingHighSurrogate = null;
        return;
      }
      narrativeChunk.push(String.fromCharCode(pendingHighSurrogate));
      pendingHighSurrogate = null;
    }

    if (code >= 0xd800 && code <= 0xdbff) {
      pendingHighSurrogate = code;
      return;
    }
    narrativeChunk.push(String.fromCharCode(code));
  }

  function decodeEscapedNarrativeChar(ch: string, narrativeChunk: string[]) {
    switch (ch) {
      case '"':
      case "\\":
      case "/":
        appendNarrativeChar(ch, narrativeChunk);
        return;
      case "b":
        appendNarrativeChar("\b", narrativeChunk);
        return;
      case "f":
        appendNarrativeChar("\f", narrativeChunk);
        return;
      case "n":
        appendNarrativeChar("\n", narrativeChunk);
        return;
      case "r":
        appendNarrativeChar("\r", narrativeChunk);
        return;
      case "t":
        appendNarrativeChar("\t", narrativeChunk);
        return;
      case "u":
        unicodeDigits = "";
        return;
      default:
        // Match `repairRawControlChars`: drop invalid backslash (e.g. `\'` -> `'`).
        appendNarrativeChar(ch, narrativeChunk);
    }
  }

  function feedJson(text: string, out: TurnStreamEvent[]) {
    const narrativeChunk: string[] = [];

    for (let i = 0; i < text.length; i += 1) {
      if (mode === "json_done") break;
      const ch = text[i];

      if (inString) {
        if (stringRole === "narrative") {
          if (unicodeDigits !== null) {
            if (/^[0-9a-fA-F]$/.test(ch)) {
              unicodeDigits += ch;
              if (unicodeDigits.length === 4) {
                const code = Number.parseInt(unicodeDigits, 16);
                unicodeDigits = null;
                handleUnicodeCodeUnit(code, narrativeChunk);
              }
              continue;
            }
            // Malformed `\u` sequence: emit literal and re-process `ch`.
            appendNarrativeChar(`\\u${unicodeDigits}`, narrativeChunk);
            unicodeDigits = null;
          }

          if (escaped) {
            escaped = false;
            decodeEscapedNarrativeChar(ch, narrativeChunk);
            continue;
          }
          if (ch === "\\") {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            if (pendingHighSurrogate !== null) {
              narrativeChunk.push(String.fromCharCode(pendingHighSurrogate));
              pendingHighSurrogate = null;
            }
            inString = false;
            stringRole = "other";
            mode = "json_done";
            break;
          }
          appendNarrativeChar(ch, narrativeChunk);
          continue;
        }

        if (stringRole === "key") {
          if (keyUnicodeDigits !== null) {
            if (/^[0-9a-fA-F]$/.test(ch)) {
              keyUnicodeDigits += ch;
              if (keyUnicodeDigits.length === 4) {
                keyBuf += String.fromCharCode(
                  Number.parseInt(keyUnicodeDigits, 16),
                );
                keyUnicodeDigits = null;
              }
              continue;
            }
            keyBuf += `\\u${keyUnicodeDigits}`;
            keyUnicodeDigits = null;
          }
          if (escaped) {
            escaped = false;
            switch (ch) {
              case '"':
              case "\\":
              case "/":
                keyBuf += ch;
                break;
              case "b":
                keyBuf += "\b";
                break;
              case "f":
                keyBuf += "\f";
                break;
              case "n":
                keyBuf += "\n";
                break;
              case "r":
                keyBuf += "\r";
                break;
              case "t":
                keyBuf += "\t";
                break;
              case "u":
                keyUnicodeDigits = "";
                break;
              default:
                keyBuf += ch;
            }
            continue;
          }
          if (ch === "\\") {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            if (keyUnicodeDigits !== null) {
              keyBuf += `\\u${keyUnicodeDigits}`;
              keyUnicodeDigits = null;
            }
            inString = false;
            lastDepth1Key = keyBuf;
            awaitingColon = true;
            stringRole = "other";
            continue;
          }
          keyBuf += ch;
          continue;
        }

        // Non-narrative, non-key JSON string (`other`).
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === "\\") {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inString = false;
          stringRole = "other";
          continue;
        }
        continue;
      }

      // Outside JSON string literals.
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        continue;
      }

      if (awaitingNarrativeValue) {
        awaitingNarrativeValue = false;
        if (ch === '"') {
          inString = true;
          stringRole = "narrative";
          continue;
        }
        // Non-string value for "narrative" (e.g. null); fall through to track structure.
      }

      if (ch === '"') {
        inString = true;
        if (braceDepth === 1 && bracketDepth === 0 && expectKey) {
          stringRole = "key";
          keyBuf = "";
          keyUnicodeDigits = null;
          expectKey = false;
        } else {
          stringRole = "other";
        }
        continue;
      }

      if (
        ch === ":" &&
        braceDepth === 1 &&
        bracketDepth === 0 &&
        awaitingColon
      ) {
        awaitingColon = false;
        awaitingNarrativeValue = lastDepth1Key === "narrative";
        continue;
      }

      if (ch === "," && braceDepth === 1 && bracketDepth === 0) {
        expectKey = true;
        awaitingColon = false;
        awaitingNarrativeValue = false;
        continue;
      }

      if (ch === "{") {
        braceDepth += 1;
        awaitingColon = false;
        continue;
      }
      if (ch === "}") {
        braceDepth -= 1;
        if (braceDepth <= 0) {
          mode = "json_done";
          break;
        }
        continue;
      }
      if (ch === "[") {
        bracketDepth += 1;
        awaitingColon = false;
        continue;
      }
      if (ch === "]") {
        bracketDepth = Math.max(0, bracketDepth - 1);
      }
    }

    flushNarrativeChunk(narrativeChunk, out);
  }

  function drainPreambleAndThink(out: TurnStreamEvent[], flushing: boolean) {
    while (true) {
      if (mode === "outer_think") {
        const closeMatch = outerThinkCloseRe?.exec(thinkBuf);
        if (closeMatch && closeMatch.index !== undefined) {
          const rest = thinkBuf.slice(closeMatch.index + closeMatch[0].length);
          thinkBuf = "";
          outerThinkCloseRe = null;
          outerThinkTailCap = 0;
          mode = "preamble";
          preambleBuf = rest;
          continue;
        }
        // Retain only the tail that could hold a split closing tag (with optional
        // whitespace before `>`), without mutating via `.toLowerCase()`.
        const lastLt = thinkBuf.lastIndexOf("<");
        if (lastLt !== -1 && thinkBuf.length - lastLt <= MAX_OPEN_TAG_BUFFER) {
          thinkBuf = thinkBuf.slice(lastLt);
        } else if (thinkBuf.length > outerThinkTailCap) {
          thinkBuf = thinkBuf.slice(thinkBuf.length - outerThinkTailCap);
        }
        return;
      }

      if (mode !== "preamble") return;

      const trimmedLeading = preambleBuf.replace(/^[\s\uFEFF]+/, "");
      preambleBuf = trimmedLeading;
      if (preambleBuf.length === 0) return;

      // 1. Optional markdown code fence (```json\n, ```\n, or single-line ```json {"narrative":...}```)
      if (preambleBuf.startsWith("`")) {
        if (preambleBuf.startsWith("```")) {
          const singleLineMatch = SINGLE_LINE_FENCE_JSON_RE.exec(preambleBuf);
          if (singleLineMatch) {
            preambleBuf = preambleBuf.slice(singleLineMatch[0].length);
            continue;
          }
          const nlIdx = preambleBuf.indexOf("\n");
          const crIdx = preambleBuf.indexOf("\r");
          const eolIdx =
            nlIdx !== -1 && crIdx !== -1
              ? Math.min(nlIdx, crIdx)
              : nlIdx !== -1
                ? nlIdx
                : crIdx;
          if (eolIdx !== -1) {
            preambleBuf = preambleBuf.slice(eolIdx + 1);
            continue;
          }
          if (!flushing) return;
          // At EOF with no newline or `{`, strip only the leading fence header and optional closing ```
          preambleBuf = preambleBuf
            .replace(LEADING_FENCE_HEADER_RE, "")
            .replace(/```\s*$/, "");
          if (preambleBuf.length === 0) return;
          continue;
        }
        if (!flushing && (preambleBuf === "`" || preambleBuf === "``")) {
          return;
        }
      }

      // 2. Leading outer reasoning block (<think/>, <think>...</think>, or orphan </think>)
      if (preambleBuf.startsWith("<")) {
        const gtIdx = preambleBuf.indexOf(">");
        if (gtIdx === -1) {
          if (!flushing && couldBeLeadingThinkTagPrefix(preambleBuf)) {
            return;
          }
        } else {
          const tag = preambleBuf.slice(0, gtIdx + 1);
          if (SELF_CLOSING_THINK_TAG_RE.test(tag)) {
            preambleBuf = preambleBuf.slice(gtIdx + 1);
            emitThinkingOnce(out);
            continue;
          }
          const openMatch = OPEN_THINK_TAG_RE.exec(tag);
          if (openMatch) {
            const tagName = openMatch[1];
            outerThinkCloseRe = new RegExp(`<\\/${tagName}\\s*>`, "i");
            outerThinkTailCap = tagName.length + 16;
            thinkBuf = preambleBuf.slice(gtIdx + 1);
            preambleBuf = "";
            mode = "outer_think";
            emitThinkingOnce(out);
            continue;
          }
          if (CLOSE_THINK_TAG_RE.test(tag)) {
            preambleBuf = preambleBuf.slice(gtIdx + 1);
            continue;
          }
        }
      }

      // 3. Root JSON object start
      if (preambleBuf.startsWith("{")) {
        const rest = preambleBuf.slice(1);
        preambleBuf = "";
        mode = "json";
        braceDepth = 1;
        bracketDepth = 0;
        expectKey = true;
        awaitingColon = false;
        awaitingNarrativeValue = false;
        feedJson(rest, out);
        return;
      }

      // 4. Plain-text non-JSON fallback
      const text = preambleBuf;
      preambleBuf = "";
      mode = "plain_text";
      emittedNarrative = true;
      out.push({ type: "narrative", delta: text });
      return;
    }
  }

  return {
    push(chunk: string): TurnStreamEvent[] {
      if (!chunk || mode === "json_done") return [];
      const out: TurnStreamEvent[] = [];

      if (mode === "plain_text") {
        emittedNarrative = true;
        out.push({ type: "narrative", delta: chunk });
        return out;
      }
      if (mode === "json") {
        feedJson(chunk, out);
        return out;
      }
      if (mode === "outer_think") {
        thinkBuf += chunk;
        drainPreambleAndThink(out, false);
        return out;
      }

      preambleBuf += chunk;
      drainPreambleAndThink(out, false);
      return out;
    },

    flush(): TurnStreamEvent[] {
      const out: TurnStreamEvent[] = [];
      if (mode === "preamble") {
        drainPreambleAndThink(out, true);
      } else if (mode === "json" && inString && stringRole === "narrative") {
        const tail: string[] = [];
        if (unicodeDigits !== null) {
          appendNarrativeChar(`\\u${unicodeDigits}`, tail);
          unicodeDigits = null;
        }
        if (pendingHighSurrogate !== null) {
          tail.push(String.fromCharCode(pendingHighSurrogate));
          pendingHighSurrogate = null;
        }
        flushNarrativeChunk(tail, out);
      }
      return out;
    },
  };
}
