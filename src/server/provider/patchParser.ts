import {
  parseStrictOrRepaired,
  repairRawControlChars,
  stripThinkBlocks,
} from "../../engine/jsonRepair";

export { parseStrictOrRepaired, repairRawControlChars, stripThinkBlocks };

export function extractJsonPayload(content: string): unknown | null {
  const trimmed = content.trim();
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
