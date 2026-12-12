import { authHeaders } from "../httpAuth";
import type { ResolvedProviderConfig } from "../providerConfig";

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const OPTIONAL_CAPABILITY_KEYS = [
  "response_format",
  "min_p",
  "top_k",
  "top_a",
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
        ...authHeaders(config.apiKey),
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

async function readHandleText(
  handle: StreamResponseHandle,
  signal: AbortSignal | undefined,
): Promise<string> {
  try {
    return await handle.response.text();
  } catch (error) {
    if (handle.didTimeout() && !signal?.aborted) {
      throw new TimeoutError(handle.timeoutMs);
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
  try {
    const text = await readHandleText(handle, signal);
    return new Response(text, {
      status: handle.response.status,
      statusText: handle.response.statusText,
      headers: {
        "Content-Type":
          handle.response.headers.get("Content-Type") ?? "application/json",
      },
    });
  } finally {
    handle.cleanup();
  }
}

export async function requestWithRetry(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  body: Record<string, unknown>,
  path: string = "/chat/completions",
  validate?: (text: string) => string | null,
  signal?: AbortSignal,
  options?: {
    stripOptionalKeys?: boolean;
    onOptionalKeysStripped?: () => void;
  },
): Promise<Response> {
  const maxRetries = config.maxRetries ?? 1;
  const stripOptionalKeys =
    options?.stripOptionalKeys ?? path === "/chat/completions";
  let attempt = 0;
  let lastError: unknown = null;
  let jsonFallbackTried = false;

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
      );
      try {
        const { response } = handle;
        if (response.ok) {
          const text = await readHandleText(handle, signal);
          const reWrapped = new Response(text, {
            status: response.status,
            statusText: response.statusText,
            headers: {
              "Content-Type":
                response.headers.get("Content-Type") ?? "application/json",
            },
          });
          if (!validate) return reWrapped;
          const problem = validate(text);
          if (problem === null) return reWrapped;
          lastError = new Error(problem);
          if (attempt === maxRetries) return reWrapped;
          attempt += 1;
          continue;
        }

        if (
          !jsonFallbackTried &&
          stripOptionalKeys &&
          hasAnyKey(body, OPTIONAL_CAPABILITY_KEYS) &&
          (response.status === 400 ||
            response.status === 422 ||
            response.status === 404)
        ) {
          jsonFallbackTried = true;
          options?.onOptionalKeysStripped?.();
          await response.body?.cancel().catch(() => {});
          body = stripBodyKeys(body, OPTIONAL_CAPABILITY_KEYS);
          continue;
        }

        if (!RETRYABLE_STATUSES.has(response.status)) {
          const text = await readHandleText(handle, signal);
          throw new NonRetryableHttpError(
            response.status,
            `Provider request failed: ${response.status} ${text}`,
          );
        }

        if (attempt === maxRetries) {
          const text = await readHandleText(handle, signal);
          throw new Error(
            `Provider request failed: ${response.status} ${text}`,
          );
        }

        await response.body?.cancel().catch(() => {});
      } finally {
        handle.cleanup();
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
      let keepHandle = false;
      try {
        const { response } = handle;
        if (response.ok) {
          keepHandle = true;
          return handle;
        }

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

          let text = "";
          try {
            text = await readHandleText(handle, signal);
          } catch (readErr) {
            if (readErr instanceof TimeoutError || signal?.aborted) {
              throw readErr;
            }
          }
          throw new StreamUnsupportedError(
            response.status,
            `Streaming rejected by provider: ${response.status} ${text}`,
          );
        }

        if (!RETRYABLE_STATUSES.has(response.status)) {
          const text = await readHandleText(handle, signal);
          throw new NonRetryableHttpError(
            response.status,
            `Provider request failed: ${response.status} ${text}`,
          );
        }

        if (attempt === maxRetries) {
          const text = await readHandleText(handle, signal);
          throw new Error(
            `Provider request failed: ${response.status} ${text}`,
          );
        }
        await response.body?.cancel().catch(() => {});
      } finally {
        if (!keepHandle) {
          handle.cleanup();
        }
      }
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
