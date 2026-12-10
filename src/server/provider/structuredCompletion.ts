import {
  buildTextSamplingParams,
  type ResolvedProviderConfig,
} from "../providerConfig";
import { requestWithRetry } from "./openaiClient";

export type CompletionChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type ChatCompletionResult = {
  /** Trimmed assistant content string (empty string if absent). */
  content: string;
  /** Untrimmed assistant content string as returned by the provider. */
  rawContent: string;
  finishReason: string | null;
  rawOutput: string;
};

export type RunChatCompletionOptions = {
  messages: CompletionChatMessage[];
  temperature?: number;
  maxTokens?: number;
  includeStop?: boolean;
  jsonObject?: boolean;
  /** Optional pre-retry validator receiving the raw HTTP response text. */
  validateRaw?: (rawText: string) => string | null;
  signal?: AbortSignal;
};

export type RunStructuredCompletionOptions<T> = RunChatCompletionOptions & {
  /** Optional pre-retry validator receiving the extracted trimmed assistant content. */
  validateContent?: (content: string) => string | null;
  /** If set and `finishReason === "length"`, throws an Error with this message before `parse`. */
  rejectOnLength?: string;
  parse: (result: ChatCompletionResult) => T;
};

function extractMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (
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

export function extractChatChoice(rawOutput: string): {
  rawContent: string;
  content: string;
  finishReason: string | null;
} {
  let payload: {
    choices?: Array<{
      message?: { content?: unknown };
      finish_reason?: unknown;
    }>;
  } = { choices: [] };
  try {
    const parsed: unknown = JSON.parse(rawOutput);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      payload = parsed as typeof payload;
    }
  } catch {
    // Non-JSON body
  }
  const firstChoice = Array.isArray(payload.choices)
    ? payload.choices[0]
    : undefined;
  const rawContent = extractMessageContent(firstChoice?.message?.content);
  const rawFinish = firstChoice?.finish_reason;
  return {
    rawContent,
    content: rawContent.trim(),
    finishReason: typeof rawFinish === "string" ? rawFinish : null,
  };
}

export function formatLengthTruncationHint(
  finishReason: string | null,
  style: "sentence" | "paren" = "sentence",
): string {
  if (finishReason !== "length") return "";
  if (style === "paren") {
    return " (Response truncated due to max_tokens: finish_reason='length'. Increase Max Tokens in Settings.)";
  }
  return ' The response was cut off at the token limit (finish_reason: "length") — raise Max Tokens for this connection in Settings and try again.';
}

/**
 * Shared standalone chat-completion runner over `ResolvedProviderConfig` + `fetchImpl`.
 * Reuses `requestWithRetry` + `buildTextSamplingParams` so auxiliary AI tasks
 * (and future standalone tasks like Phase 9 `impersonate` per ADR-0003) share
 * one retry, capability-stripping, and choice-extraction seam.
 */
export async function runChatCompletion(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  options: RunChatCompletionOptions,
): Promise<ChatCompletionResult> {
  const body: Record<string, unknown> = {
    model: config.model,
    messages: options.messages,
    temperature: options.temperature ?? config.temperature,
    max_tokens: options.maxTokens ?? config.maxTokens,
    ...buildTextSamplingParams(config, {
      ...(options.includeStop !== undefined
        ? { includeStop: options.includeStop }
        : {}),
      ...(options.jsonObject !== undefined
        ? { jsonObject: options.jsonObject }
        : {}),
    }),
  };

  const response = await requestWithRetry(
    config,
    fetchImpl,
    body,
    "/chat/completions",
    options.validateRaw,
    options.signal,
  );
  const rawOutput = await response.text();
  const { rawContent, content, finishReason } = extractChatChoice(rawOutput);
  return { content, rawContent, finishReason, rawOutput };
}

/**
 * Shared structured-output completion runner: wraps `runChatCompletion` with
 * optional pre-retry content validation, `finish_reason === "length"` rejection,
 * and caller-supplied parsing into `T`.
 */
export async function runStructuredCompletion<T>(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  options: RunStructuredCompletionOptions<T>,
): Promise<T> {
  const validateRaw =
    options.validateRaw ??
    (options.validateContent
      ? (rawText: string): string | null => {
          try {
            const parsed: unknown = JSON.parse(rawText);
            const obj =
              parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? (parsed as {
                    choices?: Array<{
                      message?: { content?: unknown };
                      finish_reason?: unknown;
                    }>;
                  })
                : null;
            const firstChoice = Array.isArray(obj?.choices)
              ? obj.choices[0]
              : undefined;
            if (
              options.rejectOnLength &&
              firstChoice?.finish_reason === "length"
            ) {
              // Deterministic max_tokens truncation: skip retries and let rejectOnLength throw.
              return null;
            }
            const content = extractMessageContent(
              firstChoice?.message?.content,
            ).trim();
            return options.validateContent!(content);
          } catch {
            return "Provider response was not valid JSON.";
          }
        }
      : undefined);

  const result = await runChatCompletion(config, fetchImpl, {
    messages: options.messages,
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    includeStop: options.includeStop,
    jsonObject: options.jsonObject,
    validateRaw,
    signal: options.signal,
  });

  if (options.rejectOnLength && result.finishReason === "length") {
    throw new Error(options.rejectOnLength);
  }

  return options.parse(result);
}
