import {
  parseStrictOrRepaired,
  repairRawControlChars,
  stripLeadingThinkBlocks,
  stripThinkBlocks,
  THINK_TAG_NAMES,
} from "../../engine/jsonRepair";

export { parseStrictOrRepaired, repairRawControlChars, stripThinkBlocks };

const THINK_TAG_RE = new RegExp(
  `<\\/?(?:${THINK_TAG_NAMES})(?:\\s[^>]*)?\\s*\\/?>`,
  "i",
);

/**
 * Extracts plain text from an OpenAI-compatible `message.content` (or
 * `reasoning_content`) field, supporting both strings and OpenAI content-part
 * arrays (`[{ type: "text", text: "..." }]`) while safely returning `""` for
 * null, undefined, or non-string primitives.
 */
export function extractMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part);
      } else if (
        part &&
        typeof part === "object" &&
        "text" in part &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.join("");
  }
  return "";
}

function tryExtractFencedOrBraced(
  text: string,
  requireCleanPrefix: boolean,
  skipDirectCheck: boolean = false,
): unknown | null {
  if (!text) return null;

  const isWholeBraced = text.startsWith("{") && text.endsWith("}");
  if (isWholeBraced && !skipDirectCheck) {
    const parsed = parseStrictOrRepaired(text);
    if (parsed !== null) return parsed;
  }

  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1] && fenceMatch.index !== undefined) {
    const prefix = text.slice(0, fenceMatch.index);
    if (!requireCleanPrefix || !THINK_TAG_RE.test(prefix)) {
      const parsed = parseStrictOrRepaired(fenceMatch[1].trim());
      if (parsed !== null) return parsed;
    }
  }

  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (
    firstBrace >= 0 &&
    lastBrace > firstBrace &&
    !(firstBrace === 0 && lastBrace === text.length - 1)
  ) {
    const prefix = text.slice(0, firstBrace);
    if (!requireCleanPrefix || !THINK_TAG_RE.test(prefix)) {
      const parsed = parseStrictOrRepaired(
        text.slice(firstBrace, lastBrace + 1),
      );
      if (parsed !== null) return parsed;
    }
  }

  return null;
}

export function extractJsonPayload(content: string): unknown | null {
  // Attempt direct JSON parsing BEFORE stripping `<think>`/`<thought>` tags so
  // valid JSON payloads whose `"narrative"` field legitimately contains
  // `<thought>...</thought>` (or an unclosed `<thought>`) are never truncated.
  const rawTrimmed = content.trim();
  if (!rawTrimmed) return null;

  if (rawTrimmed.startsWith("{") && rawTrimmed.endsWith("}")) {
    const direct = parseStrictOrRepaired(rawTrimmed);
    if (direct !== null) return direct;
  }

  // Strip only leading outer reasoning blocks first, then attempt fenced or
  // brace-sliced extraction when no outer think tag precedes the JSON payload.
  // This preserves `<thought>` tags inside `"narrative"` even when conversational
  // prose precedes the fenced or bare JSON object, while still rejecting JSON
  // trapped inside an unclosed `<think>` block.
  const afterLeading = stripLeadingThinkBlocks(rawTrimmed);
  if (afterLeading) {
    const leadingExtracted = tryExtractFencedOrBraced(
      afterLeading,
      true,
      afterLeading === rawTrimmed,
    );
    if (leadingExtracted !== null) return leadingExtracted;
  }

  const trimmed = stripThinkBlocks(content);
  if (!trimmed) return null;
  if (trimmed === afterLeading && !THINK_TAG_RE.test(afterLeading)) {
    return null;
  }

  return tryExtractFencedOrBraced(trimmed, false, trimmed === rawTrimmed);
}

export function completionValidator(text: string): string | null {
  try {
    const payload = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = extractMessageContent(
      payload.choices?.[0]?.message?.content,
    ).trim();
    return content ? null : "Provider returned an empty completion";
  } catch {
    return "Provider returned a non-JSON response";
  }
}
