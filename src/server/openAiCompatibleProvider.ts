import { parseBrainstormReply } from "../engine/brainstorm";
import { toJsonExampleContent } from "../engine/characterSections";
import {
  buildFormatExample,
  buildFormatRules,
  resolveCharacterFormat,
} from "../engine/characterFormat";
import { expandUserMacro } from "../engine/macros";
import {
  AssistantTurnSchema,
  CharacterFormat,
  ClothingItem,
  LorebookFile,
  ParsedUserInput,
  Playthrough,
  PromptConfig,
  ScenarioPreferences,
  ScenarioSeed,
  ScenarioSeedSchema,
} from "../schemas";
import type {
  ChapterCompactionInput,
  CharacterBrainstormInput,
  CharacterBrainstormOutput,
  MeasuredUsage,
  PromptUsage,
  ProposedSectionChange,
  ProviderTurn,
  SuggestPlaythroughTagsInput,
} from "./provider";
import {
  createSseFrameParser,
  createTurnStreamParser,
  type TurnStreamEvent,
} from "../engine/turnStreamParser";
import { SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY } from "../engine/playthroughTagTaxonomy";
import {
  buildTextSamplingParams,
  type ResolvedProviderConfig,
} from "./providerConfig";
import { buildLorebookContext, lorebookBudgetChars } from "./lorebookContext";
import {
  completionValidator,
  extractJsonPayload,
  parseStrictOrRepaired,
  repairRawControlChars,
  stripThinkBlocks,
} from "./provider/patchParser";
import {
  assembleTurnPrompt,
  CONTEXT_SAFETY_RESERVE,
  estimateTokens,
  renderModules,
  selectMessagesForBudget,
} from "./provider/promptBuilder";
import {
  NonRetryableHttpError,
  requestStreamWithRetry,
  requestWithRetry,
  StreamUnsupportedError,
  TimeoutError,
} from "./provider/openaiClient";

export {
  extractJsonPayload,
  repairRawControlChars,
} from "./provider/patchParser";
export {
  assembleTurnPrompt,
  summarizePlaythrough,
  renderModules,
  buildSystemPrompt,
} from "./provider/promptBuilder";

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/**
 * Extract a character sheet string from a model response.
 * Supports:
 * 1. Canonical JSON `{ "content": "..." }` (plus common alias keys like `sheetContent` / `sheet`).
 * 2. Section-keyed JSON objects (e.g. `{ "Species": "Fox", "Body": ["- Height: 5'5\""] }`).
 * 3. JSON envelopes whose inner string had unescaped quotes (e.g. `Height: 5'7"`).
 * 4. Direct or code-fenced `[Section]` markdown when at least 2 section headers are present.
 */
export function extractSheetContentFromOutput(
  rawContent: string,
): string | null {
  if (!rawContent || !rawContent.trim()) return null;
  const cleaned = stripThinkBlocks(rawContent);
  if (!cleaned) return null;

  const extracted = extractJsonPayload(cleaned);
  if (extracted && typeof extracted === "object" && !Array.isArray(extracted)) {
    const obj = extracted as Record<string, unknown>;
    for (const key of [
      "content",
      "sheetContent",
      "sheet",
      "characterSheet",
      "character_sheet",
    ]) {
      const val = obj[key];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }

    // Fallback for section-keyed JSON objects (e.g. { "Species": "Fox", "Body": ["- ..."] })
    const entries = Object.entries(obj).filter(
      ([k, v]) =>
        k.trim().length > 0 &&
        (typeof v === "string" ||
          (Array.isArray(v) && v.every((item) => typeof item === "string"))),
    );
    if (entries.length >= 2) {
      const blocks = entries.map(([rawKey, val]) => {
        const header = rawKey.replace(/^\[|\]$/g, "").trim();
        if (Array.isArray(val)) {
          const lines = (val as string[])
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => (line.startsWith("-") ? line : `- ${line}`));
          return `[${header}]\n${lines.join("\n")}`;
        }
        const strVal = String(val).trim();
        const isInline =
          !strVal.includes("\n") &&
          !strVal.startsWith("-") &&
          strVal.length <= 60;
        return isInline ? `[${header}]: ${strVal}` : `[${header}]\n${strVal}`;
      });
      return blocks.join("\n\n").trim();
    }
  }

  // Strip outer markdown code fences if present
  const unfenced = cleaned
    .replace(/^```(?:json|markdown|md|text)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i, "$1")
    .trim();

  // Fallback for JSON envelope where unescaped quotes (e.g. Height: 5'7") broke JSON.parse
  const brokenEnvelopePrefix = unfenced.match(
    /^\{\s*"(?:content|sheetContent|sheet|characterSheet|character_sheet)"\s*:\s*"/,
  );
  if (brokenEnvelopePrefix) {
    const afterOpen = unfenced.slice(brokenEnvelopePrefix[0].length);
    const siblingBoundary = afterOpen.match(/"\s*,\s*"[A-Za-z_][\w-]*"\s*:/);
    let rawInner: string | null = null;
    if (siblingBoundary && siblingBoundary.index !== undefined) {
      rawInner = afterOpen.slice(0, siblingBoundary.index);
    } else {
      const closeMatch = afterOpen.match(/^([\s\S]*)"\s*\}\s*$/);
      if (closeMatch) {
        rawInner = closeMatch[1];
      }
    }
    if (rawInner !== null) {
      const inner = rawInner
        .replace(/\\r\\n/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim();
      if (/^\[[A-Za-z][^\]]*\]/m.test(inner)) {
        return inner;
      }
    }
  }

  // Fallback for raw `[Section]` sheet output without JSON wrapper
  const headerMatches = [
    ...unfenced.matchAll(/^\[([A-Za-z][^\][\r\n]{1,40})\](?::[ \t]*.*|[ \t]*)$/gm),
  ];
  if (headerMatches.length >= 2 && headerMatches[0].index !== undefined) {
    return unfenced.slice(headerMatches[0].index).trim();
  }

  return null;
}

function extractUpstreamError(
  payload: unknown,
): { message: string; status?: number } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const err = (payload as { error?: unknown }).error;
  if (!err) return null;
  if (typeof err === "string") {
    return { message: err };
  }
  if (typeof err === "object" && !Array.isArray(err)) {
    const obj = err as {
      message?: unknown;
      status?: unknown;
      code?: unknown;
    };
    const message =
      typeof obj.message === "string" && obj.message.trim()
        ? obj.message.trim()
        : JSON.stringify(err);
    const isValidHttpErrorStatus = (value: unknown): value is number =>
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 400 &&
      value <= 599;
    const status = isValidHttpErrorStatus(obj.status)
      ? obj.status
      : isValidHttpErrorStatus(obj.code)
        ? obj.code
        : undefined;
    return { message, status };
  }
  return { message: String(err) };
}

function throwUpstreamStreamError(
  info: { message: string; status?: number },
): never {
  if (info.status !== undefined && info.status >= 400 && info.status < 500) {
    throw new NonRetryableHttpError(
      info.status,
      `Provider stream error: ${info.message}`,
    );
  }
  throw new Error(`Provider stream error: ${info.message}`);
}

export class OpenAICompatibleProvider {
  constructor(
    private readonly config: ResolvedProviderConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async executeRequest(
    body: Record<string, unknown>,
    path: string = "/chat/completions",
    validate?: (text: string) => string | null,
    signal?: AbortSignal,
  ): Promise<Response> {
    return requestWithRetry(
      this.config,
      this.fetchImpl,
      body,
      path,
      validate,
      signal,
    );
  }

  private finalizeTurnContent(params: {
    content: string;
    finishReason: string | null;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    rawInput: string;
    rawOutput: string;
    promptUsage: PromptUsage;
    promptWarnings?: string[];
    choicesEnabled: boolean;
  }): ProviderTurn {
    const {
      content,
      finishReason,
      usage,
      rawInput,
      rawOutput,
      promptUsage,
      promptWarnings,
      choicesEnabled,
    } = params;

    const extracted = extractJsonPayload(content);

    // Real counts when the provider reports them. Never a fabricated 0 or NaN:
    // an absent/!numeric usage block leaves this undefined so callers keep the
    // chars/4 estimate instead of treating a fake zero as a measurement.
    const measuredUsage: MeasuredUsage | undefined =
      typeof usage?.prompt_tokens === "number" &&
      Number.isFinite(usage.prompt_tokens)
        ? {
            promptTokens: usage.prompt_tokens,
            ...(typeof usage.completion_tokens === "number" &&
            Number.isFinite(usage.completion_tokens)
              ? { completionTokens: usage.completion_tokens }
              : {}),
          }
        : undefined;

    // Every return branch below reports what the request actually cost — the
    // parser path a turn takes must not change whether usage or warnings survive.
    const withUsage = (turn: ProviderTurn): ProviderTurn => ({
      ...turn,
      ...(measuredUsage ? { measuredUsage } : {}),
      ...(promptWarnings && promptWarnings.length > 0
        ? { warnings: promptWarnings }
        : {}),
    });

    if (extracted) {
      const parsed = AssistantTurnSchema.safeParse(extracted);
      if (parsed.success && parsed.data.narrative.trim()) {
        if (!choicesEnabled) {
          delete parsed.data.choices;
        }
        return withUsage({
          turn: parsed.data,
          promptUsage,
          model: this.config.model,
          rawInput,
          rawOutput,
          finishReason,
        });
      }

      const extractedObj = extracted as Record<string, unknown>;
      const narrative =
        typeof extractedObj.narrative === "string" &&
        extractedObj.narrative.trim()
          ? extractedObj.narrative
          : "";
      const choices = Array.isArray(extractedObj.choices)
        ? extractedObj.choices.filter((c): c is string => typeof c === "string")
        : undefined;
      const statePatch =
        typeof extractedObj.statePatch === "object" &&
        extractedObj.statePatch !== null
          ? extractedObj.statePatch
          : undefined;

      if (narrative) {
        return withUsage({
          turn: {
            narrative,
            choices: choicesEnabled ? choices : undefined,
            statePatch,
          },
          promptUsage,
          model: this.config.model,
          rawInput,
          rawOutput,
          finishReason,
        });
      }

      return withUsage({
        turn: {
          narrative: "The provider returned an empty response.",
          statePatch,
        },
        promptUsage,
        model: this.config.model,
        rawInput,
        rawOutput,
        finishReason,
      });
    }

    const strippedFallback = stripThinkBlocks(content);
    return withUsage({
      turn: {
        narrative:
          strippedFallback || "The provider returned an empty response.",
      },
      promptUsage,
      model: this.config.model,
      rawInput,
      rawOutput,
      finishReason,
    });
  }

  private async finalizeBufferedResponse(
    response: Response,
    params: {
      rawInput: string;
      promptUsage: PromptUsage;
      promptWarnings?: string[];
      choicesEnabled: boolean;
      rejectUpstreamError?: boolean;
    },
  ): Promise<ProviderTurn> {
    const rawOutput = await response.text();
    let payload: {
      choices?: Array<{
        message?: { content?: string | null };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: unknown;
    } = { choices: [] };
    try {
      const parsed: unknown = JSON.parse(rawOutput);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as typeof payload;
      }
    } catch {
      // Non-JSON body survived retries
    }

    if (params.rejectUpstreamError) {
      const upstreamError = extractUpstreamError(payload);
      if (upstreamError) {
        throwUpstreamStreamError(upstreamError);
      }
    }

    return this.finalizeTurnContent({
      content: payload.choices?.[0]?.message?.content?.trim() ?? "",
      finishReason: payload.choices?.[0]?.finish_reason ?? null,
      usage: payload.usage,
      rawInput: params.rawInput,
      rawOutput,
      promptUsage: params.promptUsage,
      promptWarnings: params.promptWarnings,
      choicesEnabled: params.choicesEnabled,
    });
  }

  private async executeBufferedTurn(
    body: Record<string, unknown>,
    rawInput: string,
    promptUsage: PromptUsage,
    promptWarnings: string[] | undefined,
    choicesEnabled: boolean,
    signal?: AbortSignal,
  ): Promise<ProviderTurn> {
    const response = await this.executeRequest(
      body,
      "/chat/completions",
      completionValidator,
      signal,
    );
    return this.finalizeBufferedResponse(response, {
      rawInput,
      promptUsage,
      promptWarnings,
      choicesEnabled,
    });
  }

  private async executeStreamingTurn(
    body: Record<string, unknown>,
    rawInput: string,
    promptUsage: PromptUsage,
    promptWarnings: string[] | undefined,
    choicesEnabled: boolean,
    onStreamEvent: (event: TurnStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<ProviderTurn> {
    const streamBody: Record<string, unknown> = {
      ...body,
      stream: true,
      stream_options: { include_usage: true },
    };

    const handle = await requestStreamWithRetry(
      this.config,
      this.fetchImpl,
      streamBody,
      "/chat/completions",
      signal,
    );

    const { response } = handle;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const contentType = (
        response.headers.get("content-type") ?? ""
      ).toLowerCase();

      // Some proxies ignore `stream: true` and reply 200 with a normal JSON completion.
      if (contentType.includes("application/json") || !response.body) {
        return await this.finalizeBufferedResponse(response, {
          rawInput,
          promptUsage,
          promptWarnings,
          choicesEnabled,
          rejectUpstreamError: true,
        });
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      const sseParser = createSseFrameParser();
      const turnParser = createTurnStreamParser();

      const contentParts: string[] = [];
      let finishReason: string | null = null;
      let usage:
        | { prompt_tokens?: number; completion_tokens?: number }
        | undefined;
      let emittedAnyDelta = false;
      let emittedThinking = false;
      let emittedNarrative = false;
      let sawDone = false;

      const emitEvent = (event: TurnStreamEvent) => {
        if (event.type === "thinking") {
          if (emittedThinking || emittedNarrative) return;
          emittedThinking = true;
          emittedAnyDelta = true;
          onStreamEvent(event);
          return;
        }
        if (event.delta.length === 0) return;
        emittedNarrative = true;
        emittedAnyDelta = true;
        onStreamEvent(event);
      };

      const processFrames = (
        frames: ReturnType<typeof sseParser.push>,
      ): boolean => {
        let pendingNarrative = "";
        const flushPendingNarrative = () => {
          if (!pendingNarrative) return;
          const delta = pendingNarrative;
          pendingNarrative = "";
          emitEvent({ type: "narrative", delta });
        };

        try {
          for (const frame of frames) {
            const data = frame.data.trim();
            if (frame.event === "error") {
              flushPendingNarrative();
              let parsedErr: unknown = null;
              if (data) {
                try {
                  parsedErr = JSON.parse(data);
                } catch {
                  // Use raw SSE error text below
                }
              }
              const extracted = extractUpstreamError(parsedErr);
              throwUpstreamStreamError(
                extracted ?? { message: data || "Upstream SSE error event" },
              );
            }

            if (!data) continue;
            if (data === "[DONE]") {
              sawDone = true;
              return true;
            }
            let rawChunk: unknown;
            try {
              rawChunk = JSON.parse(data);
            } catch {
              continue;
            }
            if (
              !rawChunk ||
              typeof rawChunk !== "object" ||
              Array.isArray(rawChunk)
            ) {
              continue;
            }

            const upstreamError = extractUpstreamError(rawChunk);
            if (upstreamError) {
              flushPendingNarrative();
              throwUpstreamStreamError(upstreamError);
            }

            const chunk = rawChunk as {
              choices?: Array<{
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  reasoning?: string | null;
                };
                finish_reason?: string | null;
              }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number };
            };

            if (chunk.usage && typeof chunk.usage === "object") {
              usage = chunk.usage;
            }

            const choice = chunk.choices?.[0];
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
            }

            const delta = choice?.delta;
            if (!delta) continue;

            const reasoningDelta =
              typeof delta.reasoning_content === "string"
                ? delta.reasoning_content
                : typeof delta.reasoning === "string"
                  ? delta.reasoning
                  : "";
            if (reasoningDelta.length > 0) {
              flushPendingNarrative();
              emitEvent({ type: "thinking" });
            }

            if (typeof delta.content === "string" && delta.content.length > 0) {
              contentParts.push(delta.content);
              for (const ev of turnParser.push(delta.content)) {
                if (ev.type === "thinking") {
                  flushPendingNarrative();
                  emitEvent(ev);
                } else if (ev.delta.length > 0) {
                  pendingNarrative += ev.delta;
                }
              }
            }
          }
          return false;
        } finally {
          flushPendingNarrative();
        }
      };

      while (true) {
        if (signal?.aborted) {
          throw new Error("Request aborted by the client");
        }
        const { value, done } = await reader.read();
        if (done) break;
        handle.touch();
        const textChunk = decoder.decode(value, { stream: true });
        if (processFrames(sseParser.push(textChunk))) {
          break;
        }
      }

      if (signal?.aborted) {
        throw new Error("Request aborted by the client");
      }

      const trailingText = decoder.decode();
      if (!sawDone) {
        if (trailingText) {
          processFrames(sseParser.push(trailingText));
        }
        processFrames(sseParser.flush());
      }
      for (const ev of turnParser.flush()) {
        emitEvent(ev);
      }

      const fullContent = contentParts.join("");
      const trimmedContent = fullContent.trim();

      if (!trimmedContent && !emittedAnyDelta) {
        throw new StreamUnsupportedError(
          200,
          "Provider closed SSE stream without emitting any content",
        );
      }

      const rawOutput = JSON.stringify({
        choices: [
          {
            message: { content: fullContent },
            finish_reason: finishReason,
          },
        ],
        ...(usage ? { usage } : {}),
      });

      return this.finalizeTurnContent({
        content: trimmedContent,
        finishReason,
        usage,
        rawInput,
        rawOutput,
        promptUsage,
        promptWarnings,
        choicesEnabled,
      });
    } catch (error) {
      if (reader) {
        await reader.cancel().catch(() => {});
      }
      if (handle.didTimeout() && !signal?.aborted) {
        throw new TimeoutError(handle.timeoutMs);
      }
      throw error;
    } finally {
      if (reader) {
        try {
          reader.releaseLock();
        } catch {
          // Reader already released
        }
      }
      handle.cleanup();
    }
  }

  async generateTurn(
    input: ParsedUserInput,
    state: Playthrough,
    choicesEnabled: boolean,
    promptConfig: PromptConfig,
    signal?: AbortSignal,
    globalRegexScripts?: import("../schemas").RegexScript[],
    queryEmbedding: number[] = [],
    activeEmbeddingModel?: string | null,
    onStreamEvent?: (event: TurnStreamEvent) => void,
    lookupLorebook?: (id: string) => LorebookFile | null,
  ): Promise<ProviderTurn> {
    const {
      messages,
      promptUsage,
      warnings: promptWarnings,
      nextLorebookTimingStates,
    } = assembleTurnPrompt(
      input,
      state,
      choicesEnabled,
      queryEmbedding,
      {
        contextWindow: this.config.contextWindow ?? 65536,
        // Mirrors the `max_tokens` sent below, so the budget cannot be spent entirely on prompt.
        reserveOutputTokens: this.config.maxTokens,
        // Feed back the last measured/estimated ratio so the estimate self-corrects.
        calibration: state.tokenCalibration,
      },
      promptConfig,
      {
        ...(lookupLorebook ? { getLorebook: lookupLorebook } : {}),
        jsonMode: this.config.jsonMode,
        globalRegexScripts,
        activeEmbeddingModel,
      },
    );

    const attachLorebookTiming = (result: ProviderTurn): ProviderTurn =>
      nextLorebookTimingStates !== undefined
        ? { ...result, nextLorebookTimingStates }
        : result;

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: this.config.temperature,
      max_tokens: this.config.maxTokens,

      ...buildTextSamplingParams(this.config, {
        includeStop: true,
        jsonObject: true,
      }),
    };

    const rawInput = JSON.stringify(body);
    if (!onStreamEvent) {
      return attachLorebookTiming(
        await this.executeBufferedTurn(
          body,
          rawInput,
          promptUsage,
          promptWarnings,
          choicesEnabled,
          signal,
        ),
      );
    }

    try {
      return attachLorebookTiming(
        await this.executeStreamingTurn(
          body,
          rawInput,
          promptUsage,
          promptWarnings,
          choicesEnabled,
          onStreamEvent,
          signal,
        ),
      );
    } catch (error) {
      if (error instanceof StreamUnsupportedError && !signal?.aborted) {
        return attachLorebookTiming(
          await this.executeBufferedTurn(
            body,
            rawInput,
            promptUsage,
            promptWarnings,
            choicesEnabled,
            signal,
          ),
        );
      }
      throw error;
    }
  }

  async generateScenarioSeed(
    preferences: ScenarioPreferences,
    lorebookIds?: string[],
    signal?: AbortSignal,
    format?: CharacterFormat,
    lookupLorebook?: (id: string) => LorebookFile | null,
  ): Promise<ScenarioSeed> {
    const rawLorebookContext = buildLorebookContext(
      lorebookIds,
      preferences.setting ?? "",
      lorebookBudgetChars(this.config.maxTokens),
      lookupLorebook,
    );
    const lorebookContext = rawLorebookContext
      ? expandUserMacro(
          rawLorebookContext,
          preferences.playerName?.trim() || "Player",
        )
      : "";
    // The same resolved-format guidance the sheet/refine/reformat prompts already get:
    // without it this path saw only the sample sheet blob and wrote one-bullet sections.
    const fmt = resolveCharacterFormat(format);
    const sheetExample = toJsonExampleContent(buildFormatExample(fmt));
    const rules = buildFormatRules(fmt);
    const hasExistingCast = Boolean(
      preferences.cast && preferences.cast.length > 0,
    );
    const isSoloNoInvent =
      !hasExistingCast && preferences.allowAdditionalCharacters === false;

    const prompt = [
      "You are a scenario generator for a local RPG chat engine called BobbinLoom.",
      "Generate a starting scenario seed based on the user's preferences below.",
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      '  "character": {',
      isSoloNoInvent
        ? '    "name": "",\n    "content": ""'
        : `    "name": "Character Name",\n    "content": "${sheetExample}"`,
      "  },",
      '  "startingWorldState": [',
      '    { "name": "Objective / World Situation", "description": "Context and goal description." }',
      "  ],",
      '  "items": [',
      '    { "id": "item_id", "name": "Item Name", "type": "weapon", "description": "What it does.", "quantity": 1 }',
      "  ],",
      '  "additionalCharacters": [',
      preferences.allowAdditionalCharacters === false
        ? "  ],"
        : '    { "name": "Borg", "description": "Gruff blacksmith at the forge.", "storyRole": "Local Blacksmith" }\n  ],',
      preferences.generateOpeningChoices
        ? '  "openingText": "Setting the stage: 2-3 sentences of introduction to the situation.",\n  "choices": ["First suggested action", "Second suggested action", "Third suggested action"]'
        : '  "openingText": "Setting the stage: 2-3 sentences of introduction to the situation."',
      "}",
      "",
      "USER PREFERENCES:",
      `Title / Concept: ${preferences.name}`,
      preferences.setting ? `Setting: ${preferences.setting}` : "",
      "",
      ...(lorebookContext ? [lorebookContext, ""] : []),
      ...(hasExistingCast && preferences.cast
        ? [
            "",
            "EXISTING CAST (already chosen — do NOT create new versions of these):",
            ...preferences.cast.map(
              (c) => `- ${c.name}${c.summary ? ` — ${c.summary}` : ""}`,
            ),
            `The lead companion is ${preferences.cast[0].name}.`,
            `Set "character.name" to ${preferences.cast[0].name} and keep "character.content" minimal (the engine reuses the chosen card's existing sheet).`,
            "",
          ]
        : []),
      "Guidelines:",
      "- Write in a neutral tone; let the user's setting description carry the genre and atmosphere.",
      ...(isSoloNoInvent
        ? [
            '- The player chose a solo start with no AI-invented characters. Set "character" to { "name": "", "content": "" } and do NOT invent a companion.',
          ]
        : [
            "- Provide 1 starting companion character template with a complete character sheet in the content field. Write a compelling, detailed character sheet; these rules define its shape:",
            rules,
          ]),
      "- startingWorldState: Provide 1 to 2 clear starting world state entries (active objectives, situations, or notable world facts) with concise names and descriptions.",
      "- Provide 2 to 4 starting items with snake_case IDs (item_ prefix), unique names, type words, descriptions, and quantities (1-5).",
      preferences.allowAdditionalCharacters === false
        ? "- additionalCharacters: Keep this array empty []. Do NOT invent or create any new background characters. The story must only involve the existing cast or characters explicitly named in the setting."
        : "- additionalCharacters: Provide 0 to 2 simple characters who appear in the opening scene with names, one-line descriptions, and their storyRole (e.g. 'Town Guard', 'Tavern Keeper', 'Mysterious Stranger').",
      "- Make openingText engaging, setting up immediate atmosphere and context for the player.",
      preferences.generateOpeningChoices
        ? "- choices: Provide 3 concise, distinct suggested actions the player can take next based on openingText."
        : "",
      "- Return ONLY the JSON object. No markdown, no explanation.",
    ]
      .filter(Boolean)
      .join("\n");

    const messages: ChatMessage[] = [{ role: "user", content: prompt }];

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: this.config.temperature,
      max_tokens: Math.max(4000, this.config.maxTokens),
      ...buildTextSamplingParams(this.config, {
        includeStop: true,
        jsonObject: true,
      }),
    };

    const response = await this.executeRequest(
      body,
      "/chat/completions",
      completionValidator,
      signal,
    );
    const rawOutput = await response.text();
    let payload: {
      choices?: Array<{
        message?: { content?: string | null };
        finish_reason?: string | null;
      }>;
    } = { choices: [] };
    try {
      payload = JSON.parse(rawOutput) as typeof payload;
    } catch {
      // Non-JSON body
    }

    const content = payload.choices?.[0]?.message?.content?.trim() ?? "";
    const finishReason = payload.choices?.[0]?.finish_reason ?? null;
    const extracted = extractJsonPayload(content);

    if (extracted) {
      const parsed = ScenarioSeedSchema.safeParse(extracted);
      if (parsed.success) return parsed.data;

      if (parsed.error) {
        throw new Error(
          `Generated scenario failed validation: ${parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`,
        );
      }
    }

    const snippet = content ? content.slice(0, 300) : "(empty response)";
    const truncationHint =
      finishReason === "length"
        ? ' The response was cut off at the token limit (finish_reason: "length") — raise Max Tokens for this connection in Settings and try again.'
        : "";
    throw new Error(
      `The model did not return a valid scenario. Raw response snippet: "${snippet}"${truncationHint}`,
    );
  }

  async generateCharacterSheet(
    npc: {
      name: string;
      description: string;
      disposition?: string;
      storyRole?: string;
    },
    storyContext: string,
    signal?: AbortSignal,
    format?: CharacterFormat,
  ): Promise<string> {
    const fmt = resolveCharacterFormat(format);
    const example = toJsonExampleContent(buildFormatExample(fmt));
    const rules = buildFormatRules(fmt);
    const roleOrDisp = npc.storyRole ?? npc.disposition;
    const prompt = [
      "You are a character sheet generator for a local RPG chat engine called BobbinLoom.",
      "Given a character's basic info and the current story context, produce a detailed character sheet content blob.",
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      `  "content": "${example}"`,
      "}",
      "",
      "Rules:",
      `- The character is named "${npc.name}". Their current description is: "${npc.description}"${roleOrDisp ? ` and their story role is "${roleOrDisp}".` : "."}`,
      "- Expand this into a full character sheet. Invent compelling details that fit the story context.",
      "- Anchor their background, personality, and motivations directly to the active world state, ongoing dilemmas, and recent story events.",
      "- Embed at least 1-2 narrative secrets, personal stakes, or plot hooks that offer the player compelling interactive opportunities, leads to investigate, or relationship dynamics.",
      "- Match their communication style, vocabulary, and tone to the setting and their dialogue.",
      rules,
      "",
      "STORY CONTEXT:",
      storyContext,
      "",
      "Return ONLY the JSON object. No markdown, no explanation.",
    ].join("\n");

    return this.executeSheetJsonRequest(
      prompt,
      signal,
      "The model did not return a valid character sheet.",
    );
  }

  async generateNewCharacter(
    input: {
      prompt?: string;
      tier: "simple" | "detailed";
      storyContext: string;
      format?: CharacterFormat;
    },
    signal?: AbortSignal,
  ): Promise<{
    name: string;
    storyRole: string;
    description: string;
    mood?: string;
    towardPlayer?: string;
    clothing?: ClothingItem[];
    sheetContent?: string;
  }> {
    const isDetailed = input.tier === "detailed";
    const fmt = resolveCharacterFormat(input.format);
    const example = toJsonExampleContent(buildFormatExample(fmt));
    const rules = buildFormatRules(fmt);

    const userPromptText = input.prompt?.trim()
      ? `USER'S DESIRED CONCEPT / INSTRUCTIONS:\n"${input.prompt.trim()}"`
      : "No specific character concept provided. Invent an original character who naturally fits the current scene, world state, and unfolding narrative.";

    const shapeExample = isDetailed
      ? [
          "{",
          '  "name": "Character Name",',
          '  "storyRole": "Role (e.g. Traveling Merchant, Suspicious Guard, Arcane Scholar)",',
          '  "description": "A 1-2 sentence overview of who they are and how they appear.",',
          '  "mood": "neutral",',
          '  "towardPlayer": "neutral",',
          '  "clothing": [{ "slot": "Top", "name": "Traveler tunic", "state": "worn" }],',
          `  "sheetContent": "${example}"`,
          "}",
        ].join("\n")
      : [
          "{",
          '  "name": "Character Name",',
          '  "storyRole": "Role (e.g. Traveling Merchant, Suspicious Guard, Arcane Scholar)",',
          '  "description": "A 1-2 sentence overview of who they are and how they appear.",',
          '  "mood": "neutral",',
          '  "towardPlayer": "neutral",',
          '  "clothing": [{ "slot": "Top", "name": "Traveler tunic", "state": "worn" }]',
          "}",
        ].join("\n");

    const prompt = [
      "You are a character designer for a local RPG chat engine called BobbinLoom.",
      `Your task is to invent a brand-new ${isDetailed ? "Detailed Character" : "Simple NPC"} to be introduced into the ongoing story.`,
      "",
      userPromptText,
      "",
      "Return ONLY a JSON object with this exact shape:",
      shapeExample,
      "",
      "Rules:",
      "- The character must feel cohesive with the story context, active world state, and setting.",
      "- Anchor their presence, occupation, or purpose directly to the current events, environment, and ongoing dilemmas.",
      "- Provide a distinct name, a concise 1-2 sentence description, an appropriate storyRole, initial mood, attitude toward the player, and clothing items worn.",
      isDetailed
        ? "- For sheetContent, expand their full character sheet following the format rules below. Embed at least 1-2 narrative secrets, personal stakes, or plot hooks that offer the player new interactive opportunities or avenues to explore."
        : "",
      isDetailed ? rules : "",
      "",
      "STORY CONTEXT:",
      input.storyContext,
      "",
      "Return ONLY the JSON object. No markdown, no explanation.",
    ]
      .filter(Boolean)
      .join("\n");

    const messages = [{ role: "user" as const, content: prompt }];
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: this.config.temperature ?? 0.7,
      max_tokens: Math.max(4000, this.config.maxTokens),
      ...buildTextSamplingParams(this.config, {
        includeStop: true,
        jsonObject: true,
      }),
    };

    const response = await this.executeRequest(
      body,
      "/chat/completions",
      undefined,
      signal,
    );
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: { content?: string };
        finish_reason?: string | null;
      }>;
    };

    const rawContent = payload.choices?.[0]?.message?.content?.trim() ?? "";
    const finishReason = payload.choices?.[0]?.finish_reason ?? null;
    const extracted = extractJsonPayload(rawContent);

    if (
      extracted &&
      typeof extracted === "object" &&
      !Array.isArray(extracted)
    ) {
      const obj = extracted as Record<string, unknown>;
      const rawName = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!rawName) {
        const truncationHint =
          finishReason === "length"
            ? " (Response truncated due to max_tokens: finish_reason='length'.)"
            : "";
        throw new Error(
          `The model did not return a valid character name.${truncationHint}`,
        );
      }
      const name = rawName;
      const storyRole =
        typeof obj.storyRole === "string" && obj.storyRole.trim()
          ? obj.storyRole.trim()
          : "Stranger";
      const description =
        typeof obj.description === "string" && obj.description.trim()
          ? obj.description.trim()
          : "A newcomer in the area.";
      const mood =
        typeof obj.mood === "string" && obj.mood.trim()
          ? obj.mood.trim()
          : "neutral";
      const towardPlayer =
        typeof obj.towardPlayer === "string" && obj.towardPlayer.trim()
          ? obj.towardPlayer.trim()
          : "neutral";

      let clothing: ClothingItem[] = [];
      if (Array.isArray(obj.clothing)) {
        clothing = obj.clothing
          .filter((c): c is { slot: string; name: string; state?: string } =>
            Boolean(
              c &&
              typeof c === "object" &&
              typeof c.slot === "string" &&
              typeof c.name === "string",
            ),
          )
          .map((c) => ({
            slot: String(c.slot).trim(),
            name: String(c.name).trim(),
            state:
              typeof c.state === "string" && c.state.trim()
                ? c.state.trim()
                : undefined,
          }))
          .filter((c) => c.slot.length > 0 && c.name.length > 0);
      }

      let sheetContent: string | undefined = undefined;
      if (isDetailed) {
        if (typeof obj.sheetContent === "string" && obj.sheetContent.trim()) {
          sheetContent = obj.sheetContent.trim();
        } else if (typeof obj.content === "string" && obj.content.trim()) {
          sheetContent = obj.content.trim();
        } else {
          const truncationHint =
            finishReason === "length"
              ? " (Response truncated due to max_tokens: finish_reason='length'. Increase Max Tokens in Settings.)"
              : "";
          throw new Error(
            `Detailed character generation did not include sheetContent.${truncationHint}`,
          );
        }
      }

      return {
        name,
        storyRole,
        description,
        mood,
        towardPlayer,
        clothing,
        sheetContent,
      };
    }

    const truncationHint =
      finishReason === "length"
        ? " (Response truncated due to max_tokens: finish_reason='length'. Increase Max Tokens in Settings.)"
        : "";
    const errSnippet = rawContent
      ? rawContent.slice(0, 300)
      : "(empty response)";
    throw new Error(
      `The model did not return a valid character definition. Raw response snippet: "${errSnippet}"${truncationHint}`,
    );
  }

  async convertCharacterSheet(
    card: {
      name: string;
      content: string;
      scenario?: string;
      creatorNotes?: string;
      tags?: string[];
      feedback?: string;
    },
    format?: CharacterFormat,
    signal?: AbortSignal,
  ): Promise<string> {
    const fmt = resolveCharacterFormat(format);
    const example = toJsonExampleContent(buildFormatExample(fmt));
    const rules = buildFormatRules(fmt);

    const metadataLines: string[] = [];
    if (card.scenario?.trim()) {
      metadataLines.push(`Scenario / Setting: ${card.scenario.trim()}`);
    }
    if (card.creatorNotes?.trim()) {
      metadataLines.push(`Creator's Notes: ${card.creatorNotes.trim()}`);
    }
    if (card.tags && card.tags.length > 0) {
      metadataLines.push(`Tags: ${card.tags.join(", ")}`);
    }

    const prompt = [
      "You are an expert character card converter for a local RPG chat engine called BobbinLoom.",
      `Convert the imported Character Card (CCv2) for "${card.name}" into a structured BobbinLoom character sheet.`,
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      `  "content": "${example}"`,
      "}",
      "",
      "TARGET FORMAT:",
      rules,
      "",
      "CONVERSION RULES:",
      "1. Extract and reorganize ALL established character traits, physical appearance, body details, clothing, personality, public/private communication style, likes, dislikes, background lore, and intimacy preferences from the source card into the target sections.",
      "2. The source card may use prose paragraphs, W++ ([character(\"...\"){...}]), PList, bullet lists, or Ali:Chat dialogue examples — translate whatever notation it uses into clean, natural BobbinLoom section bullets.",
      '3. Ensure every section in the target format is present, in the exact order listed. When a section (such as Likes, Dislikes, or Communication) is only implied by their personality, backstory, or dialogue examples, derive fitting bullets that stay 100% faithful to the character. Only write "(not established)" when nothing can reasonably be inferred.',
      "4. Do NOT invent unrelated RPG plot hooks or contradict established facts from the source card.",
      "5. Preserve {{char}} and {{user}} macros where appropriate, and replace hardcoded references to the player with {{user}}.",
      "6. Sections marked inline are written as `[Name]: value` on one line; block sections use `[Name]` followed by `- ` bullet lines.",
      "7. Escape any double quotes inside the JSON `content` string (for example, write `5'7\\\"` for height).",
      "",
      ...(card.feedback?.trim()
        ? ["--- USER GUIDANCE FOR THIS CONVERSION ---", card.feedback.trim(), ""]
        : []),
      `--- SOURCE CHARACTER CARD (${card.name}) ---`,
      card.content,
      "",
      ...(metadataLines.length > 0
        ? ["--- CARD METADATA & CONTEXT ---", ...metadataLines, ""]
        : []),
      "Return ONLY the JSON object. No markdown, no explanation.",
    ].join("\n");

    return this.executeSheetJsonRequest(
      prompt,
      signal,
      "The model did not return a valid converted character sheet.",
    );
  }

  async refineCharacterSheet(
    currentContent: string,
    originalCardContent: string,
    feedback: string,
    storyContext: string,
    signal?: AbortSignal,
    format?: CharacterFormat,
  ): Promise<string> {
    const fmt = resolveCharacterFormat(format);
    const example = toJsonExampleContent(buildFormatExample(fmt));
    const rules = buildFormatRules(fmt);
    const prompt = [
      "You are an expert character sheet editor for a local RPG chat engine called BobbinLoom.",
      "Your task is to refine and revise an existing BobbinLoom character sheet draft based on user feedback.",
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      `  "content": "${example}"`,
      "}",
      "",
      "CRITICAL INSTRUCTIONS FOR TARGETED EDITING:",
      "1. Apply the USER FEEDBACK precisely to the relevant sections or lines of the character sheet.",
      "2. PRESERVE all parts, sections, and details of the CURRENT DRAFT that were not criticized or targeted by the feedback verbatim. Do NOT unnecessarily rewrite, shuffle, or delete good existing sections.",
      "3. Keep the sheet conforming to the target format below.",
      rules,
      "4. Reference the ORIGINAL SOURCE CARD if additional source lore is needed.",
      "",
      "--- CURRENT DRAFT SHEET ---",
      currentContent,
      "",
      "--- ORIGINAL SOURCE CARD (REFERENCE) ---",
      originalCardContent,
      "",
      "--- USER FEEDBACK (APPLY THIS) ---",
      feedback,
      "",
      ...(storyContext && storyContext !== "(no additional context)"
        ? ["--- ADDITIONAL CONTEXT ---", storyContext, ""]
        : []),
      "Return ONLY the JSON object. No markdown, no explanation.",
    ].join("\n");

    return this.executeSheetJsonRequest(
      prompt,
      signal,
      "The model did not return a valid revised character sheet.",
    );
  }

  async reformatCharacterSheet(
    currentContent: string,
    format: CharacterFormat,
    signal?: AbortSignal,
    feedback?: string,
  ): Promise<string> {
    const fmt = resolveCharacterFormat(format);
    const example = toJsonExampleContent(buildFormatExample(fmt));
    const rules = buildFormatRules(fmt);
    const prompt = [
      "You are an expert character sheet editor for a local RPG chat engine called BobbinLoom.",
      "Restructure an existing character sheet to match a target format.",
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      `  "content": "${example}"`,
      "}",
      "",
      "TARGET FORMAT:",
      rules,
      "",
      "RULES:",
      "- Keep every established detail from the source sheet — do not lose or invent facts.",
      '- Ensure every section in the target format is present, in the given order. For a missing section, derive fitting content from the existing sheet, or write "(not established)" when nothing is known.',
      "- Preserve additional sections that carry real information; fold clearly redundant ones into the nearest matching section.",
      "- Sections marked inline are written as `[Name]: value` on one line; the rest use block form ([Name] followed by content lines).",
      "",
      ...(feedback ? ["USER GUIDANCE FOR THIS REVISION:", feedback, ""] : []),
      "--- CURRENT SHEET ---",
      currentContent,
      "",
      "Return ONLY the JSON object. No markdown, no explanation.",
    ].join("\n");

    return this.executeSheetJsonRequest(
      prompt,
      signal,
      "The model did not return a valid restructured character sheet.",
    );
  }

  /** Shared `{ "content": "..." }` JSON request for the sheet generation,
   *  conversion, refinement, and reformatting methods. */
  private async executeSheetJsonRequest(
    prompt: string,
    signal: AbortSignal | undefined,
    errorPrefix: string,
  ): Promise<string> {
    const messages: ChatMessage[] = [{ role: "user", content: prompt }];

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: this.config.temperature ?? 0.7,
      max_tokens: Math.max(4000, this.config.maxTokens),
      ...buildTextSamplingParams(this.config, {
        includeStop: false,
        jsonObject: true,
      }),
    };

    const validateSheetPayload = (rawText: string): string | null => {
      try {
        const parsed = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const content = parsed.choices?.[0]?.message?.content?.trim() ?? "";
        if (extractSheetContentFromOutput(content)) return null;
        return "Model response did not contain a valid character sheet.";
      } catch {
        return "Provider response was not valid JSON.";
      }
    };

    const response = await this.executeRequest(
      body,
      "/chat/completions",
      validateSheetPayload,
      signal,
    );
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: { content?: string | null };
        finish_reason?: string | null;
      }>;
    };

    const rawContent = payload.choices?.[0]?.message?.content?.trim() ?? "";
    const finishReason = payload.choices?.[0]?.finish_reason ?? null;
    const sheetContent = extractSheetContentFromOutput(rawContent);
    if (sheetContent) {
      return sheetContent;
    }

    const errSnippet = rawContent
      ? rawContent.slice(0, 300)
      : "(empty response)";
    const truncationHint =
      finishReason === "length"
        ? ' The response was cut off at the token limit (finish_reason: "length") — raise Max Tokens for this connection in Settings and try again.'
        : "";
    throw new Error(
      `${errorPrefix} Raw response snippet: "${errSnippet}"${truncationHint}`,
    );
  }

  async suggestCharacterTags(
    character: {
      name: string;
      content: string;
      creatorNotes?: string;
      currentTags?: string[];
      guidance?: string;
    },
    libraryTags: string[],
    signal?: AbortSignal,
  ): Promise<string[]> {
    const systemPrompt =
      "You are an expert booru-style tagger for characters in BobbinLoom RPG. You must output a valid JSON object containing a 'tags' array.";
    const userPrompt = [
      "Given the character's details, current tags, and library taxonomy, generate a comprehensive list of recommended tags.",
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      '  "tags": ["species:elf", "rating:sfw", "female", "mage", "introvert", "fire-magic", "adventurer"]',
      "}",
      "",
      "TAGGING RULES & INSTRUCTIONS:",
      "1. COMPREHENSIVE TAGGING: Suggest between 6 and 16 strong, relevant tags capturing:",
      "   - Species/Race (e.g. species:elf, species:human, species:demon, species:cat-girl, species:android)",
      "   - Content Rating (e.g. rating:sfw, rating:nsfw, sfw, nsfw)",
      "   - Copyright / Franchise / Universe (e.g. copyright:original, copyright:<series>)",
      "   - Gender/Archetype (e.g. female, male, tomboy, tsundere, hero, villain)",
      "   - Occupation/Class (e.g. mage, knight, merchant, assassin, scholar)",
      "   - Personality Traits (e.g. stoic, cheerful, brooding, playful, sarcastic)",
      "   - Key Physical/Clothing Features (e.g. silver-hair, red-eyes, armored, cloaked)",
      "   - Abilities/Themes (e.g. pyromancy, swordsman, stealth, royalty, cyberpunk, fantasy)",
      "2. CURRENT TAGS: If current tags are provided, retain the accurate ones, but actively ADD new missing descriptive tags from the character sheet and creator notes.",
      "3. TAXONOMY REUSE: Reuse existing tags and prefixes from the LIBRARY TAXONOMY where appropriate, but feel free to introduce new specific tags when the character possesses distinct traits not in the taxonomy.",
      "4. FORMAT & NAMESPACES: Lowercase, concise (1-3 words max, kebab-case or space-separated). Use category prefixes (species:..., copyright:..., rating:...) when appropriate alongside general descriptive tags.",
      ...(character.guidance
        ? ["", `USER GUIDANCE: ${character.guidance}`]
        : []),
      "",
      `CHARACTER NAME: ${character.name || "Unnamed"}`,
      character.creatorNotes
        ? `CREATOR'S NOTES: ${character.creatorNotes}`
        : "",
      character.currentTags && character.currentTags.length > 0
        ? `CURRENT CARD TAGS: ${character.currentTags.join(", ")}`
        : "",
      "CHARACTER CONTENT / SHEET:",
      character.content || "(no content provided)",
      "",
      libraryTags.length > 0
        ? `LIBRARY TAXONOMY (FOR REFERENCE / CONSISTENCY):\n${libraryTags.join(", ")}`
        : "",
      "",
      "Return ONLY the JSON object. No markdown, no explanation.",
    ]
      .filter(Boolean)
      .join("\n");

    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ];

    return this.requestTagsFromMessages(messages, signal);
  }

  async suggestPlaythroughTags(
    playthrough: SuggestPlaythroughTagsInput,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const builtInTheme = SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.theme;
    const builtInSetting = SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.setting;
    const builtInTrope = SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.trope;
    const builtInSet = new Set([
      ...builtInTheme,
      ...builtInSetting,
      ...builtInTrope,
    ]);
    const customShelfTags = (playthrough.libraryTags ?? []).filter(
      (t) => !builtInSet.has(t.toLowerCase().trim()),
    );

    const systemPrompt =
      "You are an expert story archivist and VNDB-style tagger for interactive RPG playthroughs in BobbinLoom. You must output a valid JSON object containing a 'tags' array.";

    const userPrompt = [
      "Given the playthrough's story context, current tags, and the built-in + shelf tag taxonomy, generate an accurate, curated list of tags representing this playthrough.",
      "",
      "Return ONLY a JSON object with this exact shape:",
      "{",
      '  "tags": ["theme:dark_fantasy", "setting:dungeon", "trope:enemies_to_lovers", "trope:slow_burn", "theme:cursed_relic", "setting:underground_citadel"]',
      "}",
      "",
      "TAGGING RULES & INSTRUCTIONS:",
      "1. COMPREHENSIVE COVERAGE ACROSS 3 CORE CATEGORIES: Suggest between 6 and 16 strong, accurate tags covering:",
      "   - Theme & Genre (e.g. theme:dark_fantasy, theme:horror, theme:lovecraftian_horror, theme:cyberpunk, theme:mystery, theme:romance)",
      "   - Setting & Backdrop (e.g. setting:workplace, setting:academy, setting:medieval, setting:modern_day, setting:space_station, setting:dungeon)",
      "   - Tropes, Dynamics & Kinks (e.g. trope:slow_burn, trope:enemies_to_lovers, trope:femdom, trope:forced_proximity, trope:mind_control)",
      "2. UTILIZE PRE-CREATED BUILT-IN TAXONOMY FIRST: Whenever a concept matches a tag in the BUILT-IN TAXONOMY lists below, use that exact canonical tag (with its `theme:`, `setting:`, or `trope:` prefix).",
      "3. INVENT NEW TAGS WHEN RELEVANT: If the story features specific themes, settings, tropes, or dynamics not in the preset lists, actively create new concise tags for them prefixed with `theme:`, `setting:`, or `trope:` (e.g. `theme:heist`, `setting:arctic_research_base`, `trope:secret_identity`).",
      "4. EVALUATE & PRUNE CURRENT TAGS: Carefully evaluate `CURRENT PLAYTHROUGH TAGS` against the story context. Retain existing tags that genuinely fit the story, and OMIT any current tags that are inaccurate or irrelevant to the playthrough (omitted current tags will be proposed for removal).",
      "5. FORMAT: Lowercase, concise (1-4 words max). Do not include markdown or explanations outside the JSON object.",
      ...(playthrough.guidance
        ? ["", `USER GUIDANCE / FOCUS: ${playthrough.guidance}`]
        : []),
      "",
      `PLAYTHROUGH TITLE: ${playthrough.name || "Untitled Playthrough"}`,
      playthrough.currentTags && playthrough.currentTags.length > 0
        ? `CURRENT PLAYTHROUGH TAGS (keep relevant ones, omit irrelevant ones): ${playthrough.currentTags.join(", ")}`
        : "CURRENT PLAYTHROUGH TAGS: (none assigned yet)",
      "",
      "--- BUILT-IN TAXONOMY: THEME & GENRE ---",
      builtInTheme.join(", "),
      "",
      "--- BUILT-IN TAXONOMY: SETTING & BACKDROP ---",
      builtInSetting.join(", "),
      "",
      "--- BUILT-IN TAXONOMY: TROPES, DYNAMICS & KINKS ---",
      builtInTrope.join(", "),
      ...(customShelfTags.length > 0
        ? [
            "",
            "--- ADDITIONAL CUSTOM TAGS USED ON SHELF ---",
            customShelfTags.join(", "),
          ]
        : []),
      "",
      "--- PLAYTHROUGH STORY CONTEXT ---",
      playthrough.storyContext || "(no story context available)",
      "",
      "Return ONLY the JSON object. No markdown, no explanation.",
    ]
      .filter(Boolean)
      .join("\n");

    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ];

    return this.requestTagsFromMessages(messages, signal);
  }

  private async requestTagsFromMessages(
    messages: ChatMessage[],
    signal?: AbortSignal,
  ): Promise<string[]> {
    if (signal?.aborted) {
      throw new Error("Request aborted by the client");
    }

    const maxTokens = Math.max(4000, this.config.maxTokens || 4000);

    const extractTagContent = (
      rawText: string,
    ): { content: string; finishReason: string | null } => {
      try {
        const parsed = JSON.parse(rawText) as unknown;
        if (Array.isArray(parsed)) {
          return { content: rawText.trim(), finishReason: null };
        }
        if (parsed && typeof parsed === "object") {
          const payload = parsed as {
            choices?: Array<{
              message?: {
                content?: string | null;
                reasoning_content?: string | null;
              };
              text?: string | null;
              delta?: { content?: string | null };
              finish_reason?: string | null;
            }>;
            text?: string | null;
            content?: string | null;
          };
          if ("choices" in payload) {
            const choice = payload.choices?.[0];
            const content = (
              choice?.message?.content ??
              choice?.text ??
              choice?.delta?.content ??
              choice?.message?.reasoning_content ??
              ""
            ).trim();
            return { content, finishReason: choice?.finish_reason ?? null };
          }
          if ("content" in payload || "text" in payload) {
            const content = (
              (typeof payload.content === "string" ? payload.content : null) ??
              (typeof payload.text === "string" ? payload.text : null) ??
              ""
            ).trim();
            return { content, finishReason: null };
          }
          return { content: rawText.trim(), finishReason: null };
        }
        return { content: "", finishReason: null };
      } catch {
        // Fallback to plain text if endpoint returned non-JSON
        return { content: rawText.trim(), finishReason: null };
      }
    };

    // Attempt 1: Standard with response_format: { type: "json_object" } (when jsonMode !== "off")
    const bodyWithFormat: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: 0.5,
      max_tokens: maxTokens,

      ...buildTextSamplingParams(this.config, {
        includeStop: true,
        jsonObject: true,
      }),
    };

    const response = await this.executeRequest(
      bodyWithFormat,
      "/chat/completions",
      undefined,
      signal,
    );
    const rawText = await response.text();
    const { content: rawContent, finishReason: attempt1FinishReason } =
      extractTagContent(rawText);

    const tags = parseTagsFromModelOutput(rawContent);
    if (tags.length > 0) {
      return tags;
    }

    let finalRawContent = rawContent;
    let finishReason = attempt1FinishReason;

    // Attempt 2: Only fall back without response_format when Attempt 1 actually sent it
    // and returned HTTP 200 with zero recognized tags (requestWithRetry already handles
    // 400/422/404 stripping and transient retries).
    if ("response_format" in bodyWithFormat) {
      if (signal?.aborted) {
        throw new Error("Request aborted by the client");
      }

      const bodyFallback: Record<string, unknown> = {
        model: this.config.model,
        messages,
        temperature: 0.5,
        max_tokens: maxTokens,
        ...buildTextSamplingParams(this.config),
      };

      const fallbackResponse = await this.executeRequest(
        bodyFallback,
        "/chat/completions",
        undefined,
        signal,
      );
      const fallbackRawText = await fallbackResponse.text();
      const extractedFallback = extractTagContent(fallbackRawText);
      finalRawContent = extractedFallback.content;
      finishReason = extractedFallback.finishReason;

      const fallbackTags = parseTagsFromModelOutput(finalRawContent);
      if (fallbackTags.length > 0) {
        return fallbackTags;
      }
    }

    const truncationHint =
      finishReason === "length"
        ? " (The model response was truncated due to token limit: finish_reason='length'. Please increase Max Tokens in Settings.)"
        : "";
    const errSnippet = finalRawContent
      ? finalRawContent.slice(0, 300)
      : "(empty response)";
    throw new Error(
      `The model did not return any recognized tags. Raw model output: "${errSnippet}"${truncationHint}`,
    );
  }

  /**
   * The brainstorm turn: a markdown reply, and a proposal when — and only when — edits are on the
   * table.
   *
   * The proposal travels in ONE fenced json block rather than inside a JSON envelope around the whole
   * reply. That is not a style preference: an envelope forces the markdown through JSON escaping, and
   * every unescaped newline or quote in a long answer used to cost either the proposals or the whole
   * reply's readability. It also lets `response_format` go, which some providers reject by re-running
   * the request without it.
   */
  async brainstormCharacter(
    input: CharacterBrainstormInput,
    signal?: AbortSignal,
  ): Promise<CharacterBrainstormOutput> {
    const c = input.character;
    const fmt = resolveCharacterFormat(input.format);
    const inlineSections = fmt.sections
      .filter((s) => s.inline)
      .map((s) => s.name);
    const formatRules = [
      buildFormatRules(fmt),
      `- Sections marked inline (${inlineSections.join(", ")}) are written as [Name]: value on one line; the rest use block form ([Name] followed by content lines).`,
      "- In proposedChanges.sections, return ONLY the section body — never the [Header] itself.",
    ].join("\n");

    const contextParts: string[] = [
      "--- ACTIVE CHARACTER CARD ---",
      `Name: ${c.name || "(unnamed)"}`,
    ];
    if (c.creatorNotes) {
      contextParts.push(`Creator's Notes: ${c.creatorNotes}`);
    }
    if ((c.tags ?? []).length > 0) {
      contextParts.push(`Tags: ${c.tags!.join(", ")}`);
    }
    contextParts.push(
      `\n--- CURRENT CHARACTER SHEET CONTENT ---\n${c.content || "(empty sheet)"}`,
    );

    if (input.includeOriginalCard && c.ccv2Content) {
      contextParts.push(
        `\n--- ORIGINAL CCV2 CARD (REFERENCE) ---\n${c.ccv2Content}`,
      );
    }

    const systemPrompt = [
      "You are an expert character designer and creative co-writer for BobbinLoom, a local RPG chat engine.",
      "Your role is to brainstorm, refine, and co-create character cards with the user in a natural, multi-turn dialogue.",
      "",
      "BOBBINLOOM CHARACTER SHEET FORMAT RULES:",
      formatRules,
      "",
      "HOW TO ANSWER:",
      "1. Write the reply in Markdown. It is shown to the reader exactly as written, so headings, lists, bold and code are all welcome.",
      "2. If, and only if, edits to the card are being proposed, end the reply with ONE fenced json block holding the proposal:",
      "```json",
      '{ "proposedChanges": { "sections": [ { "header": "Personality", "body": "- Wary of strangers, warms slowly" } ] } }',
      "```",
      "3. Omit that block entirely when the reply only discusses ideas, answers questions about the card, or compares options.",
      "4. Inside the block:",
      '   - "sections" lists the sections being changed, each as { "header": "<a section name from the list above>", "body": "<that section\'s COMPLETE new body>" }.',
      "   - A body REPLACES its section as written. Never send a diff, a fragment, a note about what changed, or the [Header] line itself.",
      "   - A body of several lines is normal; escape the line breaks inside the json string.",
      input.allowNewSections === false
        ? "   - Use section names exactly as listed above. Never invent one."
        : "   - Prefer those names. When the character genuinely needs something the sheet has no section for, propose a new one with a clear name of its own (for example [Daily Life]) — it is added at the end of the sheet.",
      '   - Optional keys: "tags" (the whole updated tag list), "creatorNotes" (the whole updated notes), "name", and "fullContent" (a complete rewritten sheet, only when a rewrite is asked for).',
      "5. Edit surgically: propose only the sections a request actually touches, and leave every other section out of the block.",
      "6. If a request cannot be expressed as an edit to this sheet, say so in the reply and propose nothing.",
      "",
      "CONTEXT:",
      ...contextParts,
    ].join("\n");

    const maxTokens = this.config.maxTokens || 2048;
    const contextWindow = this.config.contextWindow ?? 65536;
    const fixedTokens =
      estimateTokens(systemPrompt.length) +
      estimateTokens(input.userMessage.length) +
      maxTokens +
      CONTEXT_SAFETY_RESERVE;
    const historyBudget = Math.max(0, contextWindow - fixedTokens);
    const { history } = selectMessagesForBudget(
      input.chatHistory.filter((m) => Boolean(m.content)),
      historyBudget,
      1,
      2,
    );
    // Strict OpenAI/Anthropic/Jinja templates reject conversations starting with `assistant` after `system`.
    const trimmedHistory = [...history];
    while (
      trimmedHistory.length > 0 &&
      trimmedHistory[0]?.role === "assistant"
    ) {
      trimmedHistory.shift();
    }

    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...trimmedHistory,
      { role: "user", content: input.userMessage },
    ];

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: this.config.temperature ?? 0.7,
      max_tokens: maxTokens,
      ...buildTextSamplingParams(this.config),
    };

    const response = await this.executeRequest(
      body,
      "/chat/completions",
      undefined,
      signal,
    );
    const payload = (await response.json()) as {
      choices?: Array<{
        finish_reason?: string | null;
        message?: { content?: string };
      }>;
    };
    const choice = payload.choices?.[0];
    const rawContent = choice?.message?.content?.trim() ?? "";
    const finishReason = choice?.finish_reason ?? null;
    const parsed = parseBrainstormReply(
      rawContent,
      fmt.sections.map((section) => section.name),
      { allowNewSections: input.allowNewSections },
    );

    let reply = parsed.reply || "No response received from the model.";
    if (finishReason === "length" && !parsed.proposedChanges) {
      reply +=
        "\n\n*(Response reached the model's max token limit and may have been truncated. Increase Max Tokens in Provider Settings or ask for fewer sections at once.)*";
    }

    return {
      reply,
      proposedChanges: parsed.proposedChanges,
      unmappedHeaders: parsed.unmappedHeaders,
      newSections: parsed.newSections,
      model: this.config.model,
    };
  }

  async summarizeChapter(
    transcript: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; shortDescription: string; fullSummary: string }> {
    const summaryPrompt = [
      "You are a story archivist. Below is the transcript of a story chapter.",
      "Produce a JSON object with:",
      "- name: a short title for the chapter (2-6 words)",
      "- shortDescription: one sentence summary",
      "- fullSummary: a narrative summary of the key events (~300 words). Focus on what actually happened — key events, character moments, location changes, quest developments. Do not speculate about unresolved threads.",
      "- Write in a clear, neutral tone. Describe events factually — what happened, who was involved, and how it changed the situation.",
      "",
      "TRANSCRIPT:",
      transcript,
      "",
      "Return ONLY the JSON object, nothing else.",
    ].join("\n");

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: [{ role: "system", content: summaryPrompt }],
      temperature: 0.3,
      max_tokens: Math.max(2048, this.config.maxTokens),

      ...buildTextSamplingParams(this.config, {
        includeStop: true,
        jsonObject: true,
      }),
    };

    const response = await this.executeRequest(
      body,
      "/chat/completions",
      undefined,
      signal,
    );
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: { content?: string };
        finish_reason?: string | null;
      }>;
    };

    const content = payload.choices?.[0]?.message?.content?.trim() ?? "";
    const finishReason = payload.choices?.[0]?.finish_reason ?? null;
    if (finishReason === "length") {
      throw new Error(
        "summarizeChapter: model response was truncated due to token limit (finish_reason='length'). Increase Max Tokens in Provider Settings and try again.",
      );
    }

    const extracted = extractJsonPayload(content);
    if (
      extracted &&
      typeof extracted === "object" &&
      !Array.isArray(extracted)
    ) {
      const obj = extracted as Record<string, unknown>;
      const rawName = typeof obj.name === "string" ? obj.name.trim() : "";
      const name = rawName || "Untitled Chapter";
      const shortDescription =
        typeof obj.shortDescription === "string"
          ? obj.shortDescription.trim()
          : "";
      const fullSummary =
        typeof obj.fullSummary === "string" ? obj.fullSummary.trim() : "";
      if (fullSummary) {
        return { name, shortDescription, fullSummary };
      }
    }

    const errSnippet = content ? content.slice(0, 300) : "(empty response)";
    throw new Error(
      `summarizeChapter: model did not return valid chapter summary JSON with fullSummary. Raw response snippet: "${errSnippet}"`,
    );
  }

  async compactStorySoFar(
    input: ChapterCompactionInput,
    signal?: AbortSignal,
  ): Promise<{ summary: string }> {
    const parts: string[] = [
      "You are a story archivist maintaining a rolling summary of an ongoing roleplay story.",
      "Below is the prior rolling summary, the endings of chapters that must now be folded in,",
      "and a list of important plot events.",
      "- Write in a clear, neutral tone. Describe events factually — what happened, who was involved, and how it changed the situation.",
      "",
      "PRIOR SUMMARY:",
      input.priorSummary || "(none yet)",
      "",
      "CHAPTERS TO FOLD IN:",
    ];
    if (
      input.chapterTranscriptions.length === 0 &&
      input.importantEvents.length === 0
    ) {
      parts.push("(none — just refresh/continue the prior summary)");
    }
    for (const ch of input.chapterTranscriptions) {
      parts.push(`- ${ch.name}: ${ch.fullSummary}`);
    }
    if (input.importantEvents.length > 0) {
      parts.push("", "IMPORTANT EVENTS (must be preserved):");
      for (const ev of input.importantEvents) {
        parts.push(`- T${ev.turn} [${ev.type}] ${ev.summary}`);
      }
    }
    parts.push(
      "",
      "Write the continuation/consolidation of the PRIOR SUMMARY that now also covers the CHAPTERS TO FOLD IN.",
      "Reflect the important events. Do not re-state what the PRIOR SUMMARY already covers in detail —",
      "only record new developments and keep continuity.",
      "Return the consolidated story-so-far as a single cohesive paragraph (~250-350 words).",
      "Return ONLY the summary text, no JSON.",
    );

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: [{ role: "system", content: parts.join("\n") }],
      temperature: 0.3,
      max_tokens: Math.max(2048, this.config.maxTokens),
      ...buildTextSamplingParams(this.config),
    };

    const response = await this.executeRequest(
      body,
      "/chat/completions",
      undefined,
      signal,
    );
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: { content?: string };
        finish_reason?: string | null;
      }>;
    };

    const finishReason = payload.choices?.[0]?.finish_reason ?? null;
    if (finishReason === "length") {
      throw new Error(
        "compactStorySoFar: model response was truncated due to token limit (finish_reason='length'). Increase Max Tokens in Provider Settings and try again.",
      );
    }

    const rawContent = payload.choices?.[0]?.message?.content ?? "";
    const content = stripThinkBlocks(rawContent).trim();
    if (content) {
      return { summary: content };
    }
    throw new Error("compactStorySoFar: empty response from provider");
  }

  async embedTexts(
    texts: string[],
    signal?: AbortSignal,
    options?: { throwOnError?: boolean },
  ): Promise<number[][]> {
    if (texts.length === 0 || signal?.aborted) return [];

    const body: Record<string, unknown> = {
      model: this.config.model,
      input: texts,
    };

    try {
      const response = await this.executeRequest(
        body,
        "/embeddings",
        undefined,
        signal,
      );
      const payload = (await response.json()) as {
        data?: Array<{ embedding?: number[] }>;
      };

      if (payload.data && Array.isArray(payload.data)) {
        return payload.data.map((item) => {
          if (!item || typeof item !== "object") {
            throw new Error(
              "Embeddings endpoint returned a malformed item in data array",
            );
          }
          const raw = item.embedding;
          const valid =
            Array.isArray(raw) &&
            raw.length > 0 &&
            raw.every((n) => typeof n === "number" && Number.isFinite(n));
          if (valid) return raw;
          if (options?.throwOnError) {
            throw new Error(
              "Embeddings endpoint returned an invalid or non-numeric embedding vector",
            );
          }
          return [];
        });
      }
      if (options?.throwOnError) {
        throw new Error(
          "Embeddings endpoint returned an unexpected response (missing data array)",
        );
      }
      return [];
    } catch (error) {
      if (!signal?.aborted) {
        console.error(
          `embedTexts failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (options?.throwOnError) {
        throw error;
      }
      return [];
    }
  }
}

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
      const sanitized = sanitizeTags(extracted);
      if (sanitized.length > 0) return sanitized;
    }
    if (typeof extracted === "object" && extracted !== null) {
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
          const sanitized = sanitizeTags(
            (extracted as Record<string, unknown>)[key] as unknown[],
          );
          if (sanitized.length > 0) return sanitized;
        }
      }
      const values = Object.values(extracted);
      for (const v of values) {
        if (Array.isArray(v)) {
          const sanitized = sanitizeTags(v);
          if (sanitized.length > 0) return sanitized;
        }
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

  // Strategy 4: Comma-separated list
  const commaSeparated = rawContent
    .replace(/^.*tags:?\s*/i, "")
    .split(/[,;\n]/)
    .map((t) => t.trim().replace(/^["'\s]+|["'\s]+$/g, ""))
    .filter(
      (t) =>
        t &&
        t.length > 1 &&
        t.length < 35 &&
        !t.includes("{") &&
        !t.includes("}"),
    );
  if (commaSeparated.length >= 2) {
    const sanitized = sanitizeTags(commaSeparated);
    if (sanitized.length > 0) return sanitized;
  }

  return [];
}

export function parseTagsFromModelOutput(rawContent: string): string[] {
  if (!rawContent || !rawContent.trim()) return [];

  // If content contains reasoning tags (<think>...</think>), test content after </think> first
  if (rawContent.includes("</think>")) {
    const afterThink = rawContent.split("</think>")[1]?.trim();
    if (afterThink) {
      const parsedAfter = parseTagsFromCleanString(afterThink);
      if (parsedAfter.length > 0) return parsedAfter;
    }
  }

  const cleanContent = stripThinkBlocks(rawContent);
  if (cleanContent) {
    const parsed = parseTagsFromCleanString(cleanContent);
    if (parsed.length > 0) return parsed;
  }

  // Fallback to original raw content
  return parseTagsFromCleanString(rawContent);
}
