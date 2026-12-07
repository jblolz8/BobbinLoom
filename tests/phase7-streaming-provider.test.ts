import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough, parseUserInput } from "../src/engine/engine";
import type { TurnStreamEvent } from "../src/engine/turnStreamParser";
import type { PromptConfig } from "../src/schemas";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import {
  NonRetryableHttpError,
  requestStreamWithRetry,
  StreamUnsupportedError,
  TimeoutError,
} from "../src/server/provider/openaiClient";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";

const DEFAULT_PROMPT_CONFIG: PromptConfig = { modules: { turn: [] } };

function makeConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "custom",
    label: "Test Provider",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "local-model",
    temperature: 0.8,
    maxTokens: 800,
    contextWindow: 32768,
    maxRetries: 1,
    timeoutMs: 120_000,
    ...overrides,
  };
}

function makeSseResponse(
  chunks: string[],
  headers: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      ...headers,
    },
  });
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected promise to reject, but it resolved");
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("phase7 streaming provider", () => {
  it("requestStreamWithRetry: capability downgrade chain (400 strip stream_options -> 422 strip optional caps -> 200 SSE), 501 immediate unsupported, 401 immediate non-retryable", async () => {
    const initialBody: Record<string, unknown> = {
      model: "local-model",
      messages: [{ role: "user", content: "Hello" }],
      stream: true,
      stream_options: { include_usage: true },
      min_p: 0.05,
      response_format: { type: "json_object" },
    };

    // Chain 1: 400 -> 422 -> 200 SSE
    const acceptHeaders: string[] = [];
    const sentBodies: Array<Record<string, unknown>> = [];
    let callCount = 0;
    const downgradeFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      callCount += 1;
      acceptHeaders.push(new Headers(init?.headers).get("accept") ?? "");
      sentBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (callCount === 1) {
        return new Response("stream_options unsupported", { status: 400 });
      }
      if (callCount === 2) {
        return new Response("optional capabilities unsupported", {
          status: 422,
        });
      }
      return makeSseResponse(["data: [DONE]\n\n"]);
    });

    const handle = await requestStreamWithRetry(
      makeConfig({ maxRetries: 0 }),
      downgradeFetch as unknown as typeof fetch,
      initialBody,
    );
    try {
      expect(downgradeFetch).toHaveBeenCalledTimes(3);
      expect(acceptHeaders[0]).toBe("text/event-stream, application/json");

      expect(sentBodies[0].stream_options).toEqual({ include_usage: true });
      expect(sentBodies[0].min_p).toBe(0.05);
      expect(sentBodies[0].response_format).toEqual({ type: "json_object" });

      expect("stream_options" in sentBodies[1]).toBe(false);
      expect(sentBodies[1].min_p).toBe(0.05);
      expect(sentBodies[1].response_format).toEqual({ type: "json_object" });

      expect("stream_options" in sentBodies[2]).toBe(false);
      expect("min_p" in sentBodies[2]).toBe(false);
      expect("response_format" in sentBodies[2]).toBe(false);
      expect(sentBodies[2].stream).toBe(true);
    } finally {
      handle.cleanup();
      await handle.response.body?.cancel().catch(() => {});
    }

    // Chain 2: 400 x3 -> StreamUnsupportedError(400)
    const triple400Fetch = vi.fn(
      async () => new Response("bad request", { status: 400 }),
    );
    const err400 = await captureError(
      requestStreamWithRetry(
        makeConfig({ maxRetries: 1 }),
        triple400Fetch as unknown as typeof fetch,
        initialBody,
      ),
    );
    expect(triple400Fetch).toHaveBeenCalledTimes(3);
    expect(err400).toBeInstanceOf(StreamUnsupportedError);
    expect((err400 as StreamUnsupportedError).status).toBe(400);

    // Chain 3: 501 -> StreamUnsupportedError(501) in 1 call (never strips)
    const fetch501 = vi.fn(
      async () => new Response("not implemented", { status: 501 }),
    );
    const err501 = await captureError(
      requestStreamWithRetry(
        makeConfig({ maxRetries: 1 }),
        fetch501 as unknown as typeof fetch,
        initialBody,
      ),
    );
    expect(fetch501).toHaveBeenCalledTimes(1);
    expect(err501).toBeInstanceOf(StreamUnsupportedError);
    expect((err501 as StreamUnsupportedError).status).toBe(501);

    // Chain 4: 401 -> NonRetryableHttpError(401) in 1 call
    const fetch401 = vi.fn(
      async () => new Response("unauthorized", { status: 401 }),
    );
    const err401 = await captureError(
      requestStreamWithRetry(
        makeConfig({ maxRetries: 1 }),
        fetch401 as unknown as typeof fetch,
        initialBody,
      ),
    );
    expect(fetch401).toHaveBeenCalledTimes(1);
    expect(err401).toBeInstanceOf(NonRetryableHttpError);
    expect((err401 as NonRetryableHttpError).status).toBe(401);
  });

  it("requestStreamWithRetry & OpenAICompatibleProvider: idle-chunk timeout reset via handle.touch(), mid-stream stall TimeoutError, and zero timer/listener leaks", async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();

    // Subtest A: 400 -> 422 -> 200 SSE with 4 chunks spaced 55ms apart (220ms > 2 * 100ms)
    const externalControllerA = new AbortController();
    const addSpyA = vi.spyOn(externalControllerA.signal, "addEventListener");
    const removeSpyA = vi.spyOn(
      externalControllerA.signal,
      "removeEventListener",
    );

    const streamRefA: {
      controller: ReadableStreamDefaultController<Uint8Array> | null;
    } = { controller: null };
    let callCountA = 0;
    const fetchImplA = vi.fn(async () => {
      callCountA += 1;
      if (callCountA === 1) {
        return new Response("no stream_options", { status: 400 });
      }
      if (callCountA === 2) {
        return new Response("no min_p", { status: 422 });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamRefA.controller = controller;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    });

    const providerA = new OpenAICompatibleProvider(
      makeConfig({ timeoutMs: 100, maxRetries: 0, minP: 0.05 }),
      fetchImplA as unknown as typeof fetch,
    );
    const eventsA: TurnStreamEvent[] = [];
    const turnPromiseA = providerA.generateTurn(
      parseUserInput("Look around"),
      createInitialPlaythrough("Timer Reset Test"),
      true,
      DEFAULT_PROMPT_CONFIG,
      externalControllerA.signal,
      undefined,
      [],
      undefined,
      (ev) => eventsA.push(ev),
    );

    for (let i = 0; i < 20 && !streamRefA.controller; i += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (!streamRefA.controller) {
      throw new Error("Expected streamRefA.controller to be initialized");
    }
    const controllerA = streamRefA.controller;

    const spacedChunks = [
      'data: {"choices":[{"delta":{"content":"{\\"narrative\\":\\"First "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"second "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"third.\\"}"}}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n',
      "data: [DONE]\n\n",
    ];

    for (let i = 0; i < spacedChunks.length; i += 1) {
      await vi.advanceTimersByTimeAsync(55);
      controllerA.enqueue(encoder.encode(spacedChunks[i]));
      if (i === spacedChunks.length - 1) {
        controllerA.close();
      }
      await vi.advanceTimersByTimeAsync(0);
    }

    const resultA = await turnPromiseA;
    expect(resultA.turn.narrative).toBe("First second third.");
    expect(resultA.measuredUsage).toEqual({
      promptTokens: 12,
      completionTokens: 3,
    });
    expect(fetchImplA).toHaveBeenCalledTimes(3);
    expect(eventsA).toEqual([
      { type: "narrative", delta: "First " },
      { type: "narrative", delta: "second " },
      { type: "narrative", delta: "third." },
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(addSpyA.mock.calls.length).toBe(3);
    expect(removeSpyA.mock.calls.length).toBe(addSpyA.mock.calls.length);

    // Subtest B: 200 SSE emits 1 chunk then stalls forever -> TimeoutError(100) with zero fallback
    const externalControllerB = new AbortController();
    const addSpyB = vi.spyOn(externalControllerB.signal, "addEventListener");
    const removeSpyB = vi.spyOn(
      externalControllerB.signal,
      "removeEventListener",
    );

    const fetchImplB = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"content":"{\\"narrative\\":\\"Stalled "}}]}\n\n',
            ),
          );
          init?.signal?.addEventListener(
            "abort",
            () => {
              controller.error(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            },
            { once: true },
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    });

    const providerB = new OpenAICompatibleProvider(
      makeConfig({ timeoutMs: 100, maxRetries: 0 }),
      fetchImplB as unknown as typeof fetch,
    );
    const eventsB: TurnStreamEvent[] = [];
    const outcomePromiseB = providerB
      .generateTurn(
        parseUserInput("Wait"),
        createInitialPlaythrough("Stall Timeout Test"),
        true,
        DEFAULT_PROMPT_CONFIG,
        externalControllerB.signal,
        undefined,
        [],
        undefined,
        (ev) => eventsB.push(ev),
      )
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );

    await vi.advanceTimersByTimeAsync(120);
    const outcomeB = await outcomePromiseB;

    expect(eventsB).toEqual([{ type: "narrative", delta: "Stalled " }]);
    expect(outcomeB.ok).toBe(false);
    if (!outcomeB.ok) {
      expect(outcomeB.error).toBeInstanceOf(TimeoutError);
      expect((outcomeB.error as TimeoutError).timeoutMs).toBe(100);
    }
    expect(fetchImplB).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(addSpyB.mock.calls.length).toBe(1);
    expect(removeSpyB.mock.calls.length).toBe(addSpyB.mock.calls.length);
  });

  it("OpenAICompatibleProvider.generateTurn: SSE malformed/primitive frames, [DONE] boundary, pre/mid-stream error flushing, and 200 application/json envelope", async () => {
    const playthrough = createInitialPlaythrough("Frame Edge Cases");
    const input = parseUserInput("Inspect");

    // 1. Malformed / primitive frames + [DONE] boundary + post-[DONE] ignored
    const events1: TurnStreamEvent[] = [];
    const fetchMalformed = vi.fn(async () =>
      makeSseResponse([
        "data: null\n\n",
        "data: []\n\n",
        'data: "str"\n\n',
        "data: {broken\n\n",
        'data: {"choices":[{"delta":{"content":"{\\"narrative\\":\\"Clean "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"stream!\\"}"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":42,"completion_tokens":7}}\n\n',
        'data: [DONE]\n\ndata: {"choices":[{"delta":{"content":"POST_DONE_GARBAGE"}}],"usage":{"prompt_tokens":999,"completion_tokens":999}}\n\n',
        'event: error\ndata: {"error":{"message":"Post-DONE error","status":429}}\n\n',
      ]),
    );
    const provider1 = new OpenAICompatibleProvider(
      makeConfig(),
      fetchMalformed as unknown as typeof fetch,
    );
    const res1 = await provider1.generateTurn(
      input,
      playthrough,
      true,
      DEFAULT_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      (ev) => events1.push(ev),
    );
    expect(res1.turn.narrative).toBe("Clean stream!");
    expect(res1.measuredUsage).toEqual({
      promptTokens: 42,
      completionTokens: 7,
    });
    expect(res1.finishReason).toBe("stop");
    expect(res1.rawOutput).not.toContain("POST_DONE_GARBAGE");
    expect(
      events1
        .filter((e) => e.type === "narrative")
        .map((e) => e.delta)
        .join(""),
    ).toBe("Clean stream!");

    // 2. Mid-stream event: error flushes pending narrative BEFORE rejecting NonRetryableHttpError(429)
    const timeline2: string[] = [];
    const fetchMidError = vi.fn(async () =>
      makeSseResponse([
        'data: {"choices":[{"delta":{"content":"{\\"narrative\\":\\"Before rate limit"}}]}\n\n' +
          'event: error\ndata: {"error":{"message":"Rate limit","status":429}}\n\n',
      ]),
    );
    const provider2 = new OpenAICompatibleProvider(
      makeConfig(),
      fetchMidError as unknown as typeof fetch,
    );
    let caughtMid: unknown;
    try {
      await provider2.generateTurn(
        input,
        playthrough,
        true,
        DEFAULT_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        (ev) => {
          if (ev.type === "narrative") {
            timeline2.push(`delta:${ev.delta}`);
          }
        },
      );
    } catch (error) {
      caughtMid = error;
      if (error instanceof NonRetryableHttpError) {
        timeline2.push(`error:${error.status}`);
      }
    }
    expect(caughtMid).toBeInstanceOf(NonRetryableHttpError);
    expect((caughtMid as NonRetryableHttpError).status).toBe(429);
    expect(timeline2).toEqual(["delta:Before rate limit", "error:429"]);
    expect(fetchMidError).toHaveBeenCalledTimes(1);

    // 3. Pre-delta plain-text event: error -> Error containing "upstream exploded"
    const events3: TurnStreamEvent[] = [];
    const fetchPlainError = vi.fn(async () =>
      makeSseResponse(["event: error\ndata: upstream exploded\n\n"]),
    );
    const provider3 = new OpenAICompatibleProvider(
      makeConfig(),
      fetchPlainError as unknown as typeof fetch,
    );
    const err3 = await captureError(
      provider3.generateTurn(
        input,
        playthrough,
        true,
        DEFAULT_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        (ev) => events3.push(ev),
      ),
    );
    expect(err3).toBeInstanceOf(Error);
    expect((err3 as Error).message).toContain("upstream exploded");
    expect(events3).toEqual([]);
    expect(fetchPlainError).toHaveBeenCalledTimes(1);

    // 4a. 200 application/json valid completion
    const fetchJsonValid = vi.fn(async () =>
      makeJsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                narrative: "JSON envelope response",
                choices: ["Proceed"],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 18, completion_tokens: 6 },
      }),
    );
    const provider4a = new OpenAICompatibleProvider(
      makeConfig(),
      fetchJsonValid as unknown as typeof fetch,
    );
    const res4a = await provider4a.generateTurn(
      input,
      playthrough,
      true,
      DEFAULT_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      () => {},
    );
    expect(res4a.turn).toEqual({
      narrative: "JSON envelope response",
      choices: ["Proceed"],
    });
    expect(res4a.measuredUsage).toEqual({
      promptTokens: 18,
      completionTokens: 6,
    });
    expect(res4a.finishReason).toBe("stop");
    expect(fetchJsonValid).toHaveBeenCalledTimes(1);

    // 4b. 200 application/json error envelope -> NonRetryableHttpError(401) with zero fallback
    const fetchJsonErr = vi.fn(async () =>
      makeJsonResponse({ error: { message: "Bad key", code: 401 } }),
    );
    const provider4b = new OpenAICompatibleProvider(
      makeConfig(),
      fetchJsonErr as unknown as typeof fetch,
    );
    const err4b = await captureError(
      provider4b.generateTurn(
        input,
        playthrough,
        true,
        DEFAULT_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        () => {},
      ),
    );
    expect(err4b).toBeInstanceOf(NonRetryableHttpError);
    expect((err4b as NonRetryableHttpError).status).toBe(401);
    expect(fetchJsonErr).toHaveBeenCalledTimes(1);
  });

  it("OpenAICompatibleProvider.generateTurn: empty SSE fallback vs reasoning-only no-fallback, 400x3/501 fallback, and 401 zero-fallback", async () => {
    const playthrough = createInitialPlaythrough("Fallback Matrix");
    const input = parseUserInput("Proceed");

    // 1. Empty SSE -> falls back to buffered turn (fetch called 2 times, 2nd body has no stream: true)
    const emptyBodies: Array<Record<string, unknown>> = [];
    let emptyCalls = 0;
    const emptyFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      emptyCalls += 1;
      emptyBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (emptyCalls === 1) {
        return makeSseResponse(["data: [DONE]\n\n"]);
      }
      return makeJsonResponse({
        choices: [
          {
            message: { content: JSON.stringify({ narrative: "Buffered ok" }) },
            finish_reason: "stop",
          },
        ],
      });
    });
    const emptyProvider = new OpenAICompatibleProvider(
      makeConfig(),
      emptyFetch as unknown as typeof fetch,
    );
    const emptyResult = await emptyProvider.generateTurn(
      input,
      playthrough,
      true,
      DEFAULT_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      () => {},
    );
    expect(emptyFetch).toHaveBeenCalledTimes(2);
    expect(emptyBodies[0].stream).toBe(true);
    expect(emptyBodies[1].stream).toBeUndefined();
    expect(emptyResult.turn.narrative).toBe("Buffered ok");

    // 2. Reasoning-only SSE -> emits thinking, no fallback (fetch called 1 time), returns empty-response fallback
    const reasoningEvents: TurnStreamEvent[] = [];
    const reasoningFetch = vi.fn(async () =>
      makeSseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const reasoningProvider = new OpenAICompatibleProvider(
      makeConfig(),
      reasoningFetch as unknown as typeof fetch,
    );
    const reasoningResult = await reasoningProvider.generateTurn(
      input,
      playthrough,
      true,
      DEFAULT_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      (ev) => reasoningEvents.push(ev),
    );
    expect(reasoningFetch).toHaveBeenCalledTimes(1);
    expect(reasoningEvents).toEqual([{ type: "thinking" }]);
    expect(reasoningResult.turn.narrative).toBe(
      "The provider returned an empty response.",
    );

    // 3. 501 on stream -> immediate fallback to buffered (fetch called 2 times)
    let calls501 = 0;
    const bodies501: Array<Record<string, unknown>> = [];
    const fetch501 = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls501 += 1;
      bodies501.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (calls501 === 1) {
        return new Response("Not Implemented", { status: 501 });
      }
      return makeJsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({ narrative: "501 fallback ok" }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });
    const provider501 = new OpenAICompatibleProvider(
      makeConfig(),
      fetch501 as unknown as typeof fetch,
    );
    const res501 = await provider501.generateTurn(
      input,
      playthrough,
      true,
      DEFAULT_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      () => {},
    );
    expect(fetch501).toHaveBeenCalledTimes(2);
    expect(bodies501[0].stream).toBe(true);
    expect(bodies501[1].stream).toBeUndefined();
    expect(res501.turn.narrative).toBe("501 fallback ok");

    // 4. 400 x3 on stream -> falls back to buffered (fetch called 4 times)
    let calls400 = 0;
    const bodies400: Array<Record<string, unknown>> = [];
    const fetch400 = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls400 += 1;
      bodies400.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (calls400 <= 3) {
        return new Response("Unsupported streaming request", { status: 400 });
      }
      return makeJsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({ narrative: "400x3 fallback ok" }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });
    const provider400 = new OpenAICompatibleProvider(
      makeConfig({ minP: 0.05 }),
      fetch400 as unknown as typeof fetch,
    );
    const res400 = await provider400.generateTurn(
      input,
      playthrough,
      true,
      DEFAULT_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      () => {},
    );
    expect(fetch400).toHaveBeenCalledTimes(4);
    expect(bodies400[3].stream).toBeUndefined();
    expect(res400.turn.narrative).toBe("400x3 fallback ok");

    // 5. 401 on stream -> rejects NonRetryableHttpError(401) immediately (fetch called 1 time)
    const fetch401 = vi.fn(
      async () => new Response("Unauthorized", { status: 401 }),
    );
    const provider401 = new OpenAICompatibleProvider(
      makeConfig(),
      fetch401 as unknown as typeof fetch,
    );
    const err401 = await captureError(
      provider401.generateTurn(
        input,
        playthrough,
        true,
        DEFAULT_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        () => {},
      ),
    );
    expect(fetch401).toHaveBeenCalledTimes(1);
    expect(err401).toBeInstanceOf(NonRetryableHttpError);
    expect((err401 as NonRetryableHttpError).status).toBe(401);
  });

  // [EXPECT_PROD_BUG]
  it("OpenAICompatibleProvider: invalid numeric error.status (0) must not shadow valid HTTP error.code (401)", async () => {
    const playthrough = createInitialPlaythrough("Error Status Precedence");
    const input = parseUserInput("Speak");
    const errorPayload = {
      error: { message: "Invalid API key", status: 0, code: 401 },
    };

    // 1. 200 application/json envelope
    const jsonFetch = vi.fn(async () => makeJsonResponse(errorPayload));
    const jsonProvider = new OpenAICompatibleProvider(
      makeConfig(),
      jsonFetch as unknown as typeof fetch,
    );
    const jsonErr = await captureError(
      jsonProvider.generateTurn(
        input,
        playthrough,
        true,
        DEFAULT_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        () => {},
      ),
    );
    expect(jsonFetch).toHaveBeenCalledTimes(1);
    expect(jsonErr).toBeInstanceOf(NonRetryableHttpError);
    expect((jsonErr as NonRetryableHttpError).status).toBe(401);

    // 2. SSE event: error with identical body
    const sseFetch = vi.fn(async () =>
      makeSseResponse([
        `event: error\ndata: ${JSON.stringify(errorPayload)}\n\n`,
      ]),
    );
    const sseProvider = new OpenAICompatibleProvider(
      makeConfig(),
      sseFetch as unknown as typeof fetch,
    );
    const sseErr = await captureError(
      sseProvider.generateTurn(
        input,
        playthrough,
        true,
        DEFAULT_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        () => {},
      ),
    );
    expect(sseFetch).toHaveBeenCalledTimes(1);
    expect(sseErr).toBeInstanceOf(NonRetryableHttpError);
    expect((sseErr as NonRetryableHttpError).status).toBe(401);
  });

  it("Scale: 200-chunk SSE stream vs buffered turn bit-exact parity (turn, measuredUsage, finishReason, warnings, promptUsage, model, rawInput)", async () => {
    const playthrough = createInitialPlaythrough("Scale Parity Test");
    const input = parseUserInput("Check the iron latch on the harbor door");
    const promptConfig: PromptConfig = {
      modules: {
        turn: [
          {
            id: "mod_warn_macro",
            name: "Warning Macro Module",
            description: "Produces a deterministic prompt warning",
            content: "Stay attentive {{unknown_parity_macro}}.",
            order: 1,
            enabled: true,
          },
        ],
      },
      assistantPrefill: "{",
    };

    const fullPayload = {
      narrative:
        "The lantern flickers across the wet cobblestones as Mira tests the iron latch. Rain drums steadily on the slate roof while distant footsteps echo down the narrow alley toward the harbor gate.",
      choices: ["Open the iron latch quietly", "Wait in the doorway shadow"],
      statePatch: {
        worldStateAdd: [
          {
            name: "Harbor Rain",
            description: "Steady rain dampens the cobblestones.",
          },
        ],
        memoryEvents: [
          {
            type: "discovery",
            summary: "Heard footsteps approaching the harbor gate.",
            importance: 3,
            tags: ["Mira", "Harbor"],
          },
        ],
      },
    };
    const fullContent = JSON.stringify(fullPayload);
    const CONTENT_TOKEN_COUNT = 178;
    const REASONING_COUNT = 20;

    const sseChunks: string[] = [];
    for (let i = 0; i < REASONING_COUNT; i += 1) {
      sseChunks.push(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: `thought_${i} ` } }] })}\n\n`,
      );
    }
    for (let i = 0; i < CONTENT_TOKEN_COUNT; i += 1) {
      const start = Math.floor((i * fullContent.length) / CONTENT_TOKEN_COUNT);
      const end = Math.floor(
        ((i + 1) * fullContent.length) / CONTENT_TOKEN_COUNT,
      );
      const token = fullContent.slice(start, end);
      sseChunks.push(
        `data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`,
      );
    }
    sseChunks.push(
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
    );
    sseChunks.push(
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 321, completion_tokens: 178 } })}\n\ndata: [DONE]\n\n`,
    );
    expect(sseChunks).toHaveLength(200);

    const config = makeConfig({ jsonMode: "auto" });

    const streamFetch = vi.fn(async () => makeSseResponse(sseChunks));
    const streamProvider = new OpenAICompatibleProvider(
      config,
      streamFetch as unknown as typeof fetch,
    );
    const narrativeDeltas: string[] = [];
    let thinkingCount = 0;
    const streamResult = await streamProvider.generateTurn(
      input,
      playthrough,
      true,
      promptConfig,
      undefined,
      undefined,
      [],
      undefined,
      (ev) => {
        if (ev.type === "thinking") {
          thinkingCount += 1;
        } else {
          narrativeDeltas.push(ev.delta);
        }
      },
    );

    const bufferedFetch = vi.fn(async () =>
      makeJsonResponse({
        choices: [
          {
            message: { content: fullContent },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 321, completion_tokens: 178 },
      }),
    );
    const bufferedProvider = new OpenAICompatibleProvider(
      config,
      bufferedFetch as unknown as typeof fetch,
    );
    const bufferedResult = await bufferedProvider.generateTurn(
      input,
      playthrough,
      true,
      promptConfig,
    );

    expect(thinkingCount).toBe(1);
    expect(narrativeDeltas.join("")).toBe(streamResult.turn.narrative);
    expect(streamResult.warnings).toBeDefined();
    expect(streamResult.warnings?.length).toBeGreaterThan(0);

    expect(streamResult.turn).toEqual(bufferedResult.turn);
    expect(streamResult.measuredUsage).toEqual(bufferedResult.measuredUsage);
    expect(streamResult.measuredUsage).toEqual({
      promptTokens: 321,
      completionTokens: 178,
    });
    expect(streamResult.finishReason).toBe(bufferedResult.finishReason);
    expect(streamResult.finishReason).toBe("stop");
    expect(streamResult.warnings).toEqual(bufferedResult.warnings);
    expect(streamResult.promptUsage).toEqual(bufferedResult.promptUsage);
    expect(streamResult.model).toBe(bufferedResult.model);
    expect(streamResult.rawInput).toBe(bufferedResult.rawInput);
  });
});
