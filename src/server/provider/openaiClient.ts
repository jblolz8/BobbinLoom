import type { ResolvedProviderConfig } from "../providerConfig";

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const OPTIONAL_CAPABILITY_KEYS = [
  "response_format",
  "min_p",
  "top_k",
  "repetition_penalty",
] as const;

function hasAnyKey(
  body: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return keys.some((key) => key in body);
}

function stripBodyKeys(
  body: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...body };
  for (const key of keys) {
    delete next[key];
  }
  return next;
}

export class TimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Provider request timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = "TimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class NonRetryableHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "NonRetryableHttpError";
    this.status = status;
  }
}

export class StreamUnsupportedError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "StreamUnsupportedError";
    this.status = status;
  }
}

export type StreamResponseHandle = {
  response: Response;
  /** Resets the idle-chunk timeout; call whenever stream data arrives. */
  touch: () => void;
  /** Clears the timeout and unlinks the external AbortSignal; always call in `finally`. */
  cleanup: () => void;
  didTimeout: () => boolean;
  timeoutMs: number;
};

export function linkExternalAbort(
  external: AbortSignal | undefined,
  internal: AbortController,
): () => void {
  if (!external) return () => {};
  if (external.aborted) {
    internal.abort();
    return () => {};
  }
  const onAbort = () => internal.abort();
  external.addEventListener("abort", onAbort, { once: true });
  return () => external.removeEventListener("abort", onAbort);
}

async function openRequestWithTimeout(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  body: Record<string, unknown>,
  path: string,
  signal: AbortSignal | undefined,
  extraHeaders?: Record<string, string>,
): Promise<StreamResponseHandle> {
  const timeoutMs = config.timeoutMs ?? 60_000;
  const controller = new AbortController();
  let timedOut = false;
  let cleanedUp = false;
  let timeout: ReturnType<typeof setTimeout> | null = null;

  const armTimeout = () => {
    if (cleanedUp) return;
    if (timeout !== null) clearTimeout(timeout);
    timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };

  const unlink = linkExternalAbort(signal, controller);
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (timeout !== null) {
      clearTimeout(timeout);
      timeout = null;
    }
    unlink();
  };

  armTimeout();

  try {
    const response = await fetchImpl(`${config.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    armTimeout();
    return {
      response,
      touch: armTimeout,
      cleanup,
      didTimeout: () => timedOut,
      timeoutMs,
    };
  } catch (error) {
    cleanup();
    if (timedOut && !signal?.aborted) {
      throw new TimeoutError(timeoutMs);
    }
    throw error;
  }
}

export async function requestOnce(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  body: Record<string, unknown>,
  path: string = "/chat/completions",
  signal?: AbortSignal,
): Promise<Response> {
  const handle = await openRequestWithTimeout(
    config,
    fetchImpl,
    body,
    path,
    signal,
  );
  handle.cleanup();
  return handle.response;
}

export async function requestWithRetry(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  body: Record<string, unknown>,
  path: string = "/chat/completions",
  validate?: (text: string) => string | null,
  signal?: AbortSignal,
): Promise<Response> {
  const maxRetries = config.maxRetries ?? 1;
  let attempt = 0;
  let lastError: unknown = null;
  let jsonFallbackTried = false;

  const inspect = async (
    response: Response,
  ): Promise<{ response: Response; acceptable: boolean }> => {
    if (!validate) return { response, acceptable: true };
    const text = await response.text();
    const problem = validate(text);
    const reWrapped = new Response(text, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    if (problem === null) return { response: reWrapped, acceptable: true };
    lastError = new Error(problem);
    return { response: reWrapped, acceptable: false };
  };

  while (attempt <= maxRetries) {
    if (signal?.aborted) {
      lastError = new Error("Request aborted by the client");
      break;
    }
    try {
      const response = await requestOnce(config, fetchImpl, body, path, signal);
      if (response.ok) {
        const inspected = await inspect(response);
        if (inspected.acceptable) return inspected.response;
        if (attempt === maxRetries) return inspected.response;
        attempt += 1;
        continue;
      }

      if (
        !jsonFallbackTried &&
        hasAnyKey(body, OPTIONAL_CAPABILITY_KEYS) &&
        (response.status === 400 ||
          response.status === 422 ||
          response.status === 404)
      ) {
        jsonFallbackTried = true;
        body = stripBodyKeys(body, OPTIONAL_CAPABILITY_KEYS);
        continue;
      }

      if (!RETRYABLE_STATUSES.has(response.status)) {
        const text = await response.text();
        throw new NonRetryableHttpError(
          response.status,
          `Provider request failed: ${response.status} ${text}`,
        );
      }

      if (attempt === maxRetries) {
        const text = await response.text();
        throw new Error(`Provider request failed: ${response.status} ${text}`);
      }
    } catch (error) {
      lastError = error;
      if (
        attempt === maxRetries ||
        signal?.aborted ||
        error instanceof TimeoutError ||
        error instanceof NonRetryableHttpError
      ) {
        break;
      }
    }

    attempt += 1;
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Opens an SSE stream against an OpenAI-compatible endpoint while keeping both
 * external abort linking and an idle-chunk timeout alive until the caller
 * invokes `handle.cleanup()`. Strips `stream_options` and optional sampling
 * parameters on `400`/`404`/`422`, and throws `StreamUnsupportedError` when
 * streaming itself is rejected so the provider can fall back cleanly.
 */
export async function requestStreamWithRetry(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  body: Record<string, unknown>,
  path: string = "/chat/completions",
  signal?: AbortSignal,
): Promise<StreamResponseHandle> {
  const maxRetries = config.maxRetries ?? 1;
  let attempt = 0;
  let lastError: unknown = null;
  let streamOptionsStripped = false;
  let optionalCapsStripped = false;

  while (attempt <= maxRetries) {
    if (signal?.aborted) {
      lastError = new Error("Request aborted by the client");
      break;
    }

    try {
      const handle = await openRequestWithTimeout(
        config,
        fetchImpl,
        body,
        path,
        signal,
        { Accept: "text/event-stream, application/json" },
      );
      const { response } = handle;
      if (response.ok) {
        return handle;
      }

      handle.cleanup();

      const isCapabilityRejection =
        response.status === 400 ||
        response.status === 404 ||
        response.status === 422 ||
        response.status === 501;

      if (isCapabilityRejection) {
        if (
          !streamOptionsStripped &&
          "stream_options" in body &&
          response.status !== 501
        ) {
          streamOptionsStripped = true;
          await response.body?.cancel().catch(() => {});
          body = stripBodyKeys(body, ["stream_options"]);
          continue;
        }

        if (
          !optionalCapsStripped &&
          hasAnyKey(body, OPTIONAL_CAPABILITY_KEYS) &&
          response.status !== 501
        ) {
          optionalCapsStripped = true;
          await response.body?.cancel().catch(() => {});
          body = stripBodyKeys(body, OPTIONAL_CAPABILITY_KEYS);
          continue;
        }

        const text = await response.text().catch(() => "");
        throw new StreamUnsupportedError(
          response.status,
          `Streaming rejected by provider: ${response.status} ${text}`,
        );
      }

      if (!RETRYABLE_STATUSES.has(response.status)) {
        const text = await response.text();
        throw new NonRetryableHttpError(
          response.status,
          `Provider request failed: ${response.status} ${text}`,
        );
      }

      if (attempt === maxRetries) {
        const text = await response.text();
        throw new Error(`Provider request failed: ${response.status} ${text}`);
      }
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      lastError = error;
      if (
        attempt === maxRetries ||
        signal?.aborted ||
        error instanceof TimeoutError ||
        error instanceof NonRetryableHttpError ||
        error instanceof StreamUnsupportedError
      ) {
        break;
      }
    }

    attempt += 1;
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
