import {
  parseStrictOrRepaired,
  repairRawControlChars,
  stripLeadingThinkBlocks,
  stripThinkBlocks,
} from "../../engine/jsonRepair";

export { parseStrictOrRepaired, repairRawControlChars, stripThinkBlocks };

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

  // Strip only leading outer reasoning blocks first so `<think>...</think>\n{...}`
  // preserves any `<thought>` tags inside the JSON `"narrative"` field.
  const afterLeading = stripLeadingThinkBlocks(rawTrimmed);
  if (afterLeading && afterLeading !== rawTrimmed) {
    if (afterLeading.startsWith("{") && afterLeading.endsWith("}")) {
      const parsed = parseStrictOrRepaired(afterLeading);
      if (parsed !== null) return parsed;
    }
    const leadFence = afterLeading.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (leadFence?.[1]) {
      const parsed = parseStrictOrRepaired(leadFence[1].trim());
      if (parsed !== null) return parsed;
    }
  }

  const trimmed = stripThinkBlocks(content);
  if (!trimmed) return null;

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const parsed = parseStrictOrRepaired(trimmed);
    if (parsed !== null) return parsed;
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const parsed = parseStrictOrRepaired(fenceMatch[1].trim());
    if (parsed !== null) return parsed;
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const parsed = parseStrictOrRepaired(
      trimmed.slice(firstBrace, lastBrace + 1),
    );
    if (parsed !== null) return parsed;
  }

  return null;
}

export function completionValidator(text: string): string | null {
  try {
    const payload = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = payload.choices?.[0]?.message?.content?.trim() ?? "";
    return content ? null : "Provider returned an empty completion";
  } catch {
    return "Provider returned a non-JSON response";
  }
}
