import {
  extractJsonPayload,
  parseStrictOrRepaired,
  stripThinkBlocks,
} from "./patchParser";

function sanitizeTags(rawList: unknown[]): string[] {
  return rawList
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .map((t) =>
      t
        .trim()
        .toLowerCase()
        .replace(/^[#\s]+/, ""),
    )
    .filter((t) => t.length > 0 && t.length < 50)
    .filter((t, idx, arr) => arr.indexOf(t) === idx);
}

function parseTagsFromCleanString(rawContent: string): string[] {
  if (!rawContent || !rawContent.trim()) return [];

  // Strategy 1: Standard JSON extraction
  const extracted = extractJsonPayload(rawContent);
  if (extracted) {
    if (Array.isArray(extracted)) {
      return sanitizeTags(extracted);
    }
    if (typeof extracted === "object" && extracted !== null) {
      let foundStructuredTagArray = false;
      for (const key of [
        "tags",
        "suggestedTags",
        "recommendedTags",
        "characterTags",
        "results",
        "output",
      ]) {
        if (
          key in extracted &&
          Array.isArray((extracted as Record<string, unknown>)[key])
        ) {
          foundStructuredTagArray = true;
          const sanitized = sanitizeTags(
            (extracted as Record<string, unknown>)[key] as unknown[],
          );
          if (sanitized.length > 0) return sanitized;
        }
      }
      const values = Object.values(extracted);
      for (const v of values) {
        if (Array.isArray(v)) {
          foundStructuredTagArray = true;
          const sanitized = sanitizeTags(v);
          if (sanitized.length > 0) return sanitized;
        }
      }
      if (foundStructuredTagArray) {
        return [];
      }
    }
  }

  // Strategy 2: Look for JSON array in text [ "tag1", "tag2", ... ]
  const arrayMatch = rawContent.match(
    /\[\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[\w-]+)(?:\s*,\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[\w-]+))*\s*\]/,
  );
  if (arrayMatch) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(arrayMatch[0]);
    } catch {
      parsed = parseStrictOrRepaired(arrayMatch[0]);
      if (parsed === null) {
        try {
          parsed = JSON.parse(arrayMatch[0].replace(/'/g, '"'));
        } catch {
          parsed = null;
        }
      }
    }
    if (Array.isArray(parsed)) {
      const sanitized = sanitizeTags(parsed);
      if (sanitized.length > 0) return sanitized;
    }
  }

  // Strategy 3: Line-based bullet extraction (e.g. "- female", "1. elf", "* mage")
  const lines = rawContent.split(/\r?\n/);
  const lineTags: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const bulletMatch = trimmed.match(
      /^(?:[-*•+]|\d+\.)\s*["']?([^"',\n]+)["']?/,
    );
    if (bulletMatch?.[1]) {
      const tag = bulletMatch[1].trim();
      if (tag && tag.length < 40 && !tag.toLowerCase().includes("tags:")) {
        lineTags.push(tag);
      }
    }
  }
  if (lineTags.length >= 2) {
    const sanitized = sanitizeTags(lineTags);
    if (sanitized.length > 0) return sanitized;
  }

  // Strategy 4: Comma-separated list (reject prose sentences like "Sorry, I cannot tag this.")
  const commaParts = rawContent
    .replace(/^.*tags:?\s*/i, "")
    .split(/[,;\n]/)
    .map((t) => t.trim().replace(/^["'\s]+|["'\s]+$/g, ""))
    .filter(Boolean);
  const commaSeparated = commaParts.filter(
    (t) =>
      t.length > 1 &&
      t.length < 35 &&
      !t.includes("{") &&
      !t.includes("}") &&
      !t.includes("[") &&
      !t.includes("]") &&
      !/[.!?]/.test(t) &&
      t.split(/\s+/).length <= 3,
  );
  if (
    commaSeparated.length >= 2 &&
    commaSeparated.length === commaParts.length
  ) {
    const sanitized = sanitizeTags(commaSeparated);
    if (sanitized.length > 0) return sanitized;
  }

  return [];
}

/**
 * Extract normalized tag strings from a model response after stripping any
 * `<think>` / reasoning blocks. Never re-parses stripped reasoning blocks.
 */
export function parseTagsFromModelOutput(rawContent: string): string[] {
  if (!rawContent || !rawContent.trim()) return [];

  const cleanContent = stripThinkBlocks(rawContent);
  if (!cleanContent) {
    return [];
  }
  return parseTagsFromCleanString(cleanContent);
}
