import {
  canonicalizePlaythroughTag,
  SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY,
} from "../../engine/playthroughTagTaxonomy";
import type { ResolvedProviderConfig } from "../providerConfig";
import {
  type CompletionChatMessage,
  formatLengthTruncationHint,
  runStructuredCompletion,
} from "./structuredCompletion";
import { parseTagsFromModelOutput } from "./tagParser";

export type SuggestScenarioTagsInput = {
  name: string;
  summary?: string;
  content: string;
  creatorNotes?: string;
  currentTags?: string[];
  guidance?: string;
  existingTags?: string[];
};

export type SuggestScenarioTagsOutput = {
  tags: string[];
  durationMs: number;
  model?: string;
};

function makeAbortError(): Error {
  const err = new Error("Request aborted by the client");
  err.name = "AbortError";
  return err;
}

function dedupeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = canonicalizePlaythroughTag(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Deterministic offline tag suggestions for mock mode (`config === null`),
 * grounded in `currentTags`, `existingTags`, and the built-in scenario/playthrough taxonomy.
 */
export function buildMockScenarioTags(
  input: SuggestScenarioTagsInput,
): string[] {
  const corpus = [
    input.name,
    input.summary ?? "",
    input.content,
    input.creatorNotes ?? "",
    input.guidance ?? "",
  ]
    .join(" ")
    .toLowerCase();

  const candidates = dedupeTags([
    ...(input.existingTags ?? []),
    ...SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.theme,
    ...SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.setting,
    ...SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.trope,
  ]);

  const selected: string[] = [];
  const seen = new Set<string>();
  const add = (tag: string) => {
    const clean = tag.trim().toLowerCase();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    selected.push(clean);
  };

  for (const tag of input.currentTags ?? []) {
    add(tag);
  }

  for (const candidate of candidates) {
    if (selected.length >= 8) break;
    const bare = candidate.includes(":")
      ? candidate.slice(candidate.indexOf(":") + 1)
      : candidate;
    const phrase = bare.replace(/[_-]+/g, " ").trim();
    if (phrase.length >= 3 && corpus.includes(phrase)) {
      add(candidate);
    }
  }

  if (selected.length < 3) {
    for (const fallback of [
      ...(input.existingTags ?? []).slice(0, 2),
      "theme:adventure",
      "setting:frontier",
      "trope:slow_burn",
    ]) {
      add(fallback);
      if (selected.length >= 3) break;
    }
  }

  return selected;
}

/**
 * Standalone Scenario Tag Suggestion helper over `ResolvedProviderConfig` +
 * `runStructuredCompletion` per ADR-0003 (never a method on `TurnProvider`).
 */
export async function suggestScenarioTags(
  input: SuggestScenarioTagsInput,
  config: ResolvedProviderConfig | null,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<SuggestScenarioTagsOutput> {
  const start = Date.now();
  if (signal?.aborted) {
    throw makeAbortError();
  }

  if (!config) {
    return {
      tags: buildMockScenarioTags(input),
      durationMs: Date.now() - start,
      model: "mock",
    };
  }

  const builtInTheme = SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.theme;
  const builtInSetting = SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.setting;
  const builtInTrope = SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.trope;
  const builtInSet = new Set([
    ...builtInTheme,
    ...builtInSetting,
    ...builtInTrope,
  ]);

  const existingLibraryTags = dedupeTags(input.existingTags ?? []).filter(
    (t) => !builtInSet.has(t),
  );

  const systemPrompt =
    "You are an expert worldbuilding archivist and VNDB-style tagger for Scenario Cards in BobbinLoom RPG. You must output a valid JSON object containing a 'tags' array.";

  const userPrompt = [
    "Given the scenario card's details, current tags, and the built-in + library tag taxonomy, generate a comprehensive, accurate list of recommended tags.",
    "",
    "Return ONLY a JSON object with this exact shape:",
    "{",
    '  "tags": ["theme:dark_fantasy", "setting:dungeon", "trope:slow_burn", "setting:underground"]',
    "}",
    "",
    "TAGGING RULES & INSTRUCTIONS:",
    "1. COMPREHENSIVE COVERAGE: Suggest between 6 and 16 accurate tags covering:",
    "   - Theme & Genre (e.g. theme:dark_fantasy, theme:steampunk, theme:mystery, theme:cyberpunk, theme:romance)",
    "   - Setting & Backdrop (e.g. setting:academy, setting:medieval, setting:space_station, setting:underwater)",
    "   - Tropes, Dynamics & Premise Hooks (e.g. trope:slow_burn, trope:role_reversal, trope:forced_proximity, trope:secret_identity)",
    "2. TAXONOMY GROUNDING: Reuse exact canonical tags from the BUILT-IN TAXONOMY and EXISTING LIBRARY TAGS whenever a concept matches. Introduce concise new namespaced tags (`theme:...`, `setting:...`, `trope:...`) only when distinct elements are not yet covered.",
    "3. EVALUATE CURRENT TAGS: Retain accurate current tags, add missing descriptive tags, and omit inaccurate ones.",
    "4. FORMAT: Lowercase, concise (1-4 words max). Output ONLY the JSON object with no markdown or commentary.",
    ...(input.guidance?.trim()
      ? ["", `USER GUIDANCE: ${input.guidance.trim()}`]
      : []),
    "",
    `SCENARIO NAME: ${input.name || "Untitled Scenario"}`,
    input.summary?.trim() ? `SUMMARY: ${input.summary.trim()}` : "",
    input.creatorNotes?.trim()
      ? `CREATOR'S NOTES: ${input.creatorNotes.trim()}`
      : "",
    input.currentTags && input.currentTags.length > 0
      ? `CURRENT SCENARIO TAGS: ${input.currentTags.join(", ")}`
      : "CURRENT SCENARIO TAGS: (none assigned yet)",
    "",
    "--- SCENARIO CONTENT ---",
    input.content || "(no content provided)",
    "",
    "--- BUILT-IN TAXONOMY: THEME & GENRE ---",
    builtInTheme.join(", "),
    "",
    "--- BUILT-IN TAXONOMY: SETTING & BACKDROP ---",
    builtInSetting.join(", "),
    "",
    "--- BUILT-IN TAXONOMY: TROPES & DYNAMICS ---",
    builtInTrope.join(", "),
    ...(existingLibraryTags.length > 0
      ? [
          "",
          "--- EXISTING LIBRARY TAGS (FOR CONSISTENCY) ---",
          existingLibraryTags.join(", "),
        ]
      : []),
    "",
    "Return ONLY the JSON object. No markdown, no explanation.",
  ]
    .filter(Boolean)
    .join("\n");

  const messages: CompletionChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  const maxTokens = Math.max(4000, config.maxTokens || 4000);

  const tags = await runStructuredCompletion(config, fetchImpl, {
    messages,
    temperature: 0.5,
    maxTokens,
    includeStop: true,
    jsonObject: true,
    rejectOnLength:
      "Scenario tag suggestion was truncated due to max_tokens (finish_reason='length'). Increase Max Tokens in Settings and try again.",
    validateContent: (content) =>
      parseTagsFromModelOutput(content).length > 0
        ? null
        : "Model response did not contain recognized tags.",
    signal,
    parse: ({ content, finishReason }) => {
      const parsed = parseTagsFromModelOutput(content);
      if (parsed.length > 0) return parsed;
      const snippet = content ? content.slice(0, 300) : "(empty response)";
      throw new Error(
        `The model did not return any recognized tags. Raw model output: "${snippet}"${formatLengthTruncationHint(finishReason, "paren")}`,
      );
    },
  });

  if (signal?.aborted) {
    throw makeAbortError();
  }

  return {
    tags,
    durationMs: Date.now() - start,
    model: config.model,
  };
}
