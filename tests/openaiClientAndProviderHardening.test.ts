import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough, parseUserInput } from "../src/engine/engine";
import type { TurnStreamEvent } from "../src/engine/turnStreamParser";
import type { PromptConfig } from "../src/schemas";
import {
  TEXT_PROVIDER_SOURCES,
  TEXT_SAMPLING_PARAMS,
} from "../src/schemas/textProviderSources";
import {
  extractSheetContentFromOutput,
  OpenAICompatibleProvider,
} from "../src/server/openAiCompatibleProvider";
import {
  requestStreamWithRetry,
  requestWithRetry,
  TimeoutError,
} from "../src/server/provider/openaiClient";
import { completionValidator } from "../src/server/provider/patchParser";
import {
  buildTextSamplingParams,
  type ResolvedProviderConfig,
} from "../src/server/providerConfig";
import {
  fetchProviderImageStyles,
  testProviderResponse,
} from "../src/server/providerRegistry";

const EMPTY_PROMPT_CONFIG: PromptConfig = { modules: { turn: [] } };

function makeConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test-provider",
    label: "Test Provider",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "test-model",
    temperature: 0.7,
    maxTokens: 1024,
    contextWindow: 32768,
    maxRetries: 1,
    timeoutMs: 30_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseRequestBody(init?: RequestInit): Record<string, unknown> {
  const raw =
    typeof init?.body === "string" ? init.body : String(init?.body ?? "");
  return JSON.parse(raw) as Record<string, unknown>;
}

function createStalledFetchHelper(status = 200) {
  const openControllers = new Set<
    ReadableStreamDefaultController<Uint8Array>
  >();
  const unlinkListeners: Array<() => void> = [];
  let disposed = false;

  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (disposed) {
      throw new DOMException("Aborted", "AbortError");
    }

    const reqSignal = init?.signal;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    let onAbort: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        openControllers.add(controller);

        const abortStream = () => {
          openControllers.delete(controller);
          try {
            controller.error(new DOMException("Aborted", "AbortError"));
          } catch {
            // Controller already closed or errored
          }
        };

        if (reqSignal?.aborted) {
          abortStream();
          return;
        }
        if (reqSignal) {
          onAbort = abortStream;
          reqSignal.addEventListener("abort", onAbort, { once: true });
          unlinkListeners.push(() => {
            if (onAbort) {
              reqSignal.removeEventListener("abort", onAbort);
            }
          });
        }
      },
      cancel() {
        if (streamController) {
          openControllers.delete(streamController);
        }
        if (reqSignal && onAbort) {
          reqSignal.removeEventListener("abort", onAbort);
        }
      },
    });

    return new Response(stream, {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });

  const forceCloseAll = () => {
    disposed = true;
    for (const controller of openControllers) {
      try {
        controller.error(new DOMException("Aborted", "AbortError"));
      } catch {
        // Controller already closed or errored
      }
    }
    openControllers.clear();
    for (const unlink of unlinkListeners) {
      unlink();
    }
    unlinkListeners.length = 0;
  };

  return { fetchMock, forceCloseAll };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function partitionIntoCodePointChunks(text: string, parts: number): string[] {
  const codePoints = Array.from(text);
  const chunks: string[] = [];
  const baseSize = Math.floor(codePoints.length / parts);
  const remainder = codePoints.length % parts;
  let cursor = 0;
  for (let i = 0; i < parts; i += 1) {
    const size = baseSize + (i < remainder ? 1 : 0);
    chunks.push(codePoints.slice(cursor, cursor + size).join(""));
    cursor += size;
  }
  return chunks;
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OpenAI client, streaming, capability downgrade, and provider hardening", () => {
  it("BUG-143: OPTIONAL_CAPABILITY_KEYS in openaiClient.ts strips top_a during 400/422 capability downgrade", async () => {
    const openaiSupported = new Set(
      TEXT_PROVIDER_SOURCES.openai.supportedParams,
    );
    const extendedWireKeys =
      TEXT_PROVIDER_SOURCES.openai_compatible.supportedParams
        .filter((k) => !openaiSupported.has(k))
        .map((k) => TEXT_SAMPLING_PARAMS[k].wireKey);
    const expectedStrippedKeys = [...extendedWireKeys, "response_format"];

    expect(expectedStrippedKeys).toContain("min_p");
    expect(expectedStrippedKeys).toContain("top_k");
    expect(expectedStrippedKeys).toContain("top_a");
    expect(expectedStrippedKeys).toContain("repetition_penalty");
    expect(expectedStrippedKeys).toContain("response_format");

    const config = makeConfig({
      textSource: "openai_compatible",
      maxRetries: 0,
      topP: 0.9,
      topK: 40,
      minP: 0.05,
      topA: 0.15,
      repetitionPenalty: 1.15,
      jsonMode: "auto",
    });

    const body: Record<string, unknown> = {
      model: config.model,
      messages: [{ role: "user", content: "hi" }],
      ...buildTextSamplingParams(config, {
        includeStop: true,
        jsonObject: true,
      }),
    };

    // Part A: requestWithRetry strips every extended sampler key including top_a
    const sentBodiesA: Array<Record<string, unknown>> = [];
    let callsA = 0;
    const fetchMockA = vi.fn(async (_url: unknown, init?: RequestInit) => {
      callsA += 1;
      sentBodiesA.push(parseRequestBody(init));
      if (callsA === 1) {
        return new Response("Unsupported parameter", { status: 400 });
      }
      return jsonResponse({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      });
    });

    const responseA = await requestWithRetry(
      config,
      fetchMockA as unknown as typeof fetch,
      body,
      "/chat/completions",
    );
    expect(responseA.ok).toBe(true);
    await responseA.body?.cancel().catch(() => {});
    expect(sentBodiesA).toHaveLength(2);
    for (const key of expectedStrippedKeys) {
      expect(key in sentBodiesA[0]).toBe(true);
      expect(key in sentBodiesA[1]).toBe(false);
    }
    expect(sentBodiesA[0].top_p).toBe(0.9);
    expect(sentBodiesA[1].model).toBe(config.model);
    expect(sentBodiesA[1].messages).toEqual(body.messages);
    expect(sentBodiesA[1].top_p).toBe(0.9);

    // Part B: requestStreamWithRetry strips stream_options + every extended key including top_a
    const streamBody: Record<string, unknown> = {
      ...body,
      stream: true,
      stream_options: { include_usage: true },
    };
    const sentBodiesB: Array<Record<string, unknown>> = [];
    let callsB = 0;
    const fetchMockB = vi.fn(async (_url: unknown, init?: RequestInit) => {
      callsB += 1;
      sentBodiesB.push(parseRequestBody(init));
      if (callsB === 1) {
        return new Response("Unsupported stream_options", { status: 400 });
      }
      if (callsB === 2) {
        return new Response("Unprocessable sampler", { status: 422 });
      }
      return new Response("data: [DONE]\n\n", {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const handle = await requestStreamWithRetry(
      config,
      fetchMockB as unknown as typeof fetch,
      streamBody,
      "/chat/completions",
    );
    try {
      expect(sentBodiesB).toHaveLength(3);
      expect("stream_options" in sentBodiesB[0]).toBe(true);
      expect("stream_options" in sentBodiesB[1]).toBe(false);
      expect("stream_options" in sentBodiesB[2]).toBe(false);
      for (const key of expectedStrippedKeys) {
        expect(key in sentBodiesB[0]).toBe(true);
        expect(key in sentBodiesB[2]).toBe(false);
      }
      expect(sentBodiesB[2].model).toBe(config.model);
      expect(sentBodiesB[2].messages).toEqual(body.messages);
      expect(sentBodiesB[2].top_p).toBe(0.9);
    } finally {
      await handle.response.body?.cancel().catch(() => {});
      handle.cleanup();
    }
  });

  it("BUG-144: requestWithRetry keeps timeout and external abort armed through response.text() on post-header stalled bodies", async () => {
    vi.useFakeTimers();

    // Subtest A: post-header stalled body timeout
    {
      const { fetchMock, forceCloseAll } = createStalledFetchHelper();
      const externalController = new AbortController();
      const addSpy = vi.spyOn(externalController.signal, "addEventListener");
      const removeSpy = vi.spyOn(
        externalController.signal,
        "removeEventListener",
      );
      const config = makeConfig({ timeoutMs: 100, maxRetries: 1 });
      let settled = false;
      let caughtError: unknown = null;

      const pending = requestWithRetry(
        config,
        fetchMock as unknown as typeof fetch,
        {
          model: config.model,
          messages: [{ role: "user", content: "hi" }],
        },
        "/chat/completions",
        completionValidator,
        externalController.signal,
      ).then(
        () => {
          settled = true;
        },
        (error: unknown) => {
          settled = true;
          caughtError = error;
        },
      );

      try {
        await vi.advanceTimersByTimeAsync(120);
        expect(settled).toBe(true);
        expect(caughtError).toBeInstanceOf(TimeoutError);
        expect((caughtError as TimeoutError).timeoutMs).toBe(100);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy.mock.calls.length).toBe(addSpy.mock.calls.length);
      } finally {
        forceCloseAll();
        await pending;
        addSpy.mockRestore();
        removeSpy.mockRestore();
      }
    }

    // Subtest B: mid-body external abort
    {
      const { fetchMock, forceCloseAll } = createStalledFetchHelper();
      const externalController = new AbortController();
      const addSpy = vi.spyOn(externalController.signal, "addEventListener");
      const removeSpy = vi.spyOn(
        externalController.signal,
        "removeEventListener",
      );
      const config = makeConfig({ timeoutMs: 10_000, maxRetries: 1 });
      let settled = false;
      let caughtError: unknown = null;

      const pending = requestWithRetry(
        config,
        fetchMock as unknown as typeof fetch,
        {
          model: config.model,
          messages: [{ role: "user", content: "hi" }],
        },
        "/chat/completions",
        completionValidator,
        externalController.signal,
      ).then(
        () => {
          settled = true;
        },
        (error: unknown) => {
          settled = true;
          caughtError = error;
        },
      );

      try {
        await vi.advanceTimersByTimeAsync(0);
        externalController.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(true);
        expect(caughtError).not.toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy.mock.calls.length).toBe(addSpy.mock.calls.length);
      } finally {
        forceCloseAll();
        await pending;
        addSpy.mockRestore();
        removeSpy.mockRestore();
      }
    }
  });

  it("BUG-145: non-string message.content (content-part arrays or invalid primitives) is handled safely in completionValidator, finalizeBufferedResponse, and testProviderResponse", async () => {
    const turnPartsPayload = [
      { type: "text", text: '{"narrative":"Lanterns glow."}' },
    ];

    // 1. completionValidator
    expect(
      completionValidator(
        JSON.stringify({
          choices: [{ message: { content: turnPartsPayload } }],
        }),
      ),
    ).toBeNull();
    const numericValidationError = completionValidator(
      JSON.stringify({ choices: [{ message: { content: 123 } }] }),
    );
    expect(typeof numericValidationError).toBe("string");
    expect((numericValidationError ?? "").length).toBeGreaterThan(0);

    // 2. Buffered OpenAICompatibleProvider.generateTurn
    {
      const fetchParts = vi.fn(async () =>
        jsonResponse({ choices: [{ message: { content: turnPartsPayload } }] }),
      );
      const providerParts = new OpenAICompatibleProvider(
        makeConfig({ maxRetries: 0 }),
        fetchParts as unknown as typeof fetch,
      );
      const partsTurn = await providerParts.generateTurn(
        parseUserInput("Look around."),
        createInitialPlaythrough("Parts Buffered Test"),
        true,
        EMPTY_PROMPT_CONFIG,
      );
      expect(fetchParts).toHaveBeenCalledTimes(1);
      expect(partsTurn.turn.narrative).toBe("Lanterns glow.");

      const fetchNumeric = vi.fn(async () =>
        jsonResponse({ choices: [{ message: { content: 123 } }] }),
      );
      const providerNumeric = new OpenAICompatibleProvider(
        makeConfig({ maxRetries: 0 }),
        fetchNumeric as unknown as typeof fetch,
      );
      const numericTurn = await providerNumeric.generateTurn(
        parseUserInput("Look around."),
        createInitialPlaythrough("Numeric Buffered Test"),
        true,
        EMPTY_PROMPT_CONFIG,
      );
      expect(numericTurn.turn.narrative).toBe(
        "The provider returned an empty response.",
      );
    }

    // 3. Streaming generateTurn receiving 200 application/json fallback
    {
      const fetchPartsFallback = vi.fn(async () =>
        jsonResponse({ choices: [{ message: { content: turnPartsPayload } }] }),
      );
      const providerParts = new OpenAICompatibleProvider(
        makeConfig({ maxRetries: 0 }),
        fetchPartsFallback as unknown as typeof fetch,
      );
      const eventsA: TurnStreamEvent[] = [];
      const partsTurn = await providerParts.generateTurn(
        parseUserInput("Look around."),
        createInitialPlaythrough("Parts Stream Fallback Test"),
        true,
        EMPTY_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        (event) => eventsA.push(event),
      );
      expect(partsTurn.turn.narrative).toBe("Lanterns glow.");
      expect(eventsA).toEqual([]);

      const fetchNumericFallback = vi.fn(async () =>
        jsonResponse({ choices: [{ message: { content: 123 } }] }),
      );
      const providerNumeric = new OpenAICompatibleProvider(
        makeConfig({ maxRetries: 0 }),
        fetchNumericFallback as unknown as typeof fetch,
      );
      const eventsB: TurnStreamEvent[] = [];
      const numericTurn = await providerNumeric.generateTurn(
        parseUserInput("Look around."),
        createInitialPlaythrough("Numeric Stream Fallback Test"),
        true,
        EMPTY_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        (event) => eventsB.push(event),
      );
      expect(numericTurn.turn.narrative).toBe(
        "The provider returned an empty response.",
      );
      expect(eventsB).toEqual([]);
    }

    // 4. testProviderResponse
    {
      const fetchTestParts = vi.fn(async () =>
        jsonResponse({
          choices: [
            { message: { content: [{ type: "text", text: "Online!" }] } },
          ],
        }),
      );
      const partsProbe = await testProviderResponse(
        {
          baseUrl: "http://localhost:1234/v1",
          apiKey: "test-key",
          model: "test-model",
        },
        fetchTestParts as unknown as typeof fetch,
      );
      expect(partsProbe.ok).toBe(true);
      expect(partsProbe.reply).toBe("Online!");

      const fetchTestNumeric = vi.fn(async () =>
        jsonResponse({
          choices: [{ message: { content: 123 } }],
        }),
      );
      const numericProbe = await testProviderResponse(
        {
          baseUrl: "http://localhost:1234/v1",
          apiKey: "test-key",
          model: "test-model",
        },
        fetchTestNumeric as unknown as typeof fetch,
      );
      expect(numericProbe.ok).toBe(true);
      expect(numericProbe.reply).toBe("(Empty reply)");
    }
  });

  it("BUG-146: SSE streaming preserves valid usage when trailing empty, null-field, or array usage chunks arrive", async () => {
    const trailingVariants: Array<{ label: string; usage: unknown }> = [
      { label: "empty object", usage: {} },
      {
        label: "null token fields",
        usage: { prompt_tokens: null, completion_tokens: null },
      },
      { label: "empty array", usage: [] },
    ];

    for (const variant of trailingVariants) {
      const sseWire = [
        `data: ${JSON.stringify({
          choices: [{ delta: { content: '{"narrative":"Hi"}' } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: {} }],
          usage: { prompt_tokens: 150, completion_tokens: 40 },
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: variant.usage,
        })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");

      const fetchImpl = vi.fn(
        async () =>
          new Response(sseWire, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
      );
      const provider = new OpenAICompatibleProvider(
        makeConfig(),
        fetchImpl as unknown as typeof fetch,
      );
      const events: TurnStreamEvent[] = [];

      const result = await provider.generateTurn(
        parseUserInput("Hello"),
        createInitialPlaythrough(`Usage Variant: ${variant.label}`),
        true,
        EMPTY_PROMPT_CONFIG,
        undefined,
        undefined,
        [],
        undefined,
        (event) => events.push(event),
      );

      expect(result.turn.narrative).toBe("Hi");
      expect(events).toEqual([{ type: "narrative", delta: "Hi" }]);
      expect(result.measuredUsage).toEqual({
        promptTokens: 150,
        completionTokens: 40,
      });
    }
  });

  it("BUG-147: suggestCharacterTags skips Attempt 2 after requestWithRetry already stripped optional keys on 400", async () => {
    const config = makeConfig({
      textSource: "openai_compatible",
      jsonMode: "auto",
      minP: 0.05,
      topK: 40,
      maxRetries: 1,
    });

    // Sequence A: stripped Call 2 returns "{}" (no recognized tags) -> rejects without re-issuing rejected params
    {
      const sentBodies: Array<Record<string, unknown>> = [];
      const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = parseRequestBody(init);
        sentBodies.push(body);
        if ("response_format" in body || "min_p" in body || "top_k" in body) {
          return new Response("Unsupported parameter", { status: 400 });
        }
        return jsonResponse({
          choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
        });
      });

      const provider = new OpenAICompatibleProvider(
        config,
        fetchImpl as unknown as typeof fetch,
      );

      await expect(
        provider.suggestCharacterTags(
          { name: "Mira", content: "[Species]: Fox" },
          [],
        ),
      ).rejects.toThrow(/did not return any recognized tags/i);

      expect(sentBodies).toHaveLength(2);
      expect("response_format" in sentBodies[0]).toBe(true);
      expect(sentBodies[0].min_p).toBe(0.05);
      expect(sentBodies[0].top_k).toBe(40);
      expect("response_format" in sentBodies[1]).toBe(false);
      expect("min_p" in sentBodies[1]).toBe(false);
      expect("top_k" in sentBodies[1]).toBe(false);
    }

    // Sequence B: stripped Call 2 returns recognized tags in exactly 2 calls
    {
      const sentBodies: Array<Record<string, unknown>> = [];
      const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = parseRequestBody(init);
        sentBodies.push(body);
        if ("response_format" in body || "min_p" in body || "top_k" in body) {
          return new Response("Unsupported parameter", { status: 400 });
        }
        return jsonResponse({
          choices: [
            {
              message: { content: '["species:fox", "mage"]' },
              finish_reason: "stop",
            },
          ],
        });
      });

      const provider = new OpenAICompatibleProvider(
        config,
        fetchImpl as unknown as typeof fetch,
      );

      const tags = await provider.suggestCharacterTags(
        { name: "Mira", content: "[Species]: Fox" },
        [],
      );

      expect(tags).toEqual(["species:fox", "mage"]);
      expect(sentBodies).toHaveLength(2);
      expect("response_format" in sentBodies[1]).toBe(false);
      expect("min_p" in sentBodies[1]).toBe(false);
      expect("top_k" in sentBodies[1]).toBe(false);
    }
  });

  it("openAiCompatibleProvider_ByteSplitUtf8AndSurrogateSseStream_MatchesBufferedBitForBit", async () => {
    const narrativeCore =
      "Lanterns glow 🚀 𐍈 € İ __SURROGATE_ESCAPE__ <thought>inner</thought> across the misty harbor. ";
    const narrativePad =
      "Waves lap against weathered pilings 🚀, gulls wheel past € signs and Turkish İstanbul bells, while runes 𐍈 glimmer in the spray. ";
    const turnPayload = {
      narrative: narrativeCore + narrativePad.repeat(15),
      choices: ["Inspect", "Retreat"],
      statePatch: {
        worldStateAdd: [
          {
            name: "Harbor Beacon",
            description: "The iron lantern burns with steady blue flame.",
          },
        ],
        memoryEvents: [
          {
            type: "discovery",
            summary: "Found the brass astrolabe beside the harbor pier.",
            importance: 3,
            tags: ["harbor", "relic"],
          },
        ],
        playerFlagsAdd: ["beacon_lit"],
      },
    };
    const rawTurnJson = JSON.stringify(turnPayload).replace(
      "__SURROGATE_ESCAPE__",
      "\\uD83D\\uDE80",
    );
    expect(Buffer.byteLength(rawTurnJson, "utf8")).toBeGreaterThanOrEqual(2400);

    const contentChunks = partitionIntoCodePointChunks(rawTurnJson, 60);
    const sseFrames: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      sseFrames.push(
        `data: ${JSON.stringify({
          choices: [{ delta: { reasoning_content: `reasoning step ${i}; ` } }],
        })}\r\n\r\n`,
      );
    }
    for (const chunk of contentChunks) {
      sseFrames.push(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: chunk } }],
        })}\r\n\r\n`,
      );
    }
    sseFrames.push(
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 321, completion_tokens: 99 },
      })}\r\n\r\n`,
    );
    sseFrames.push("data: [DONE]\r\n\r\n");

    const encodedBytes = new TextEncoder().encode(sseFrames.join(""));
    const rng = mulberry32(7711);
    const byteSlices: Uint8Array[] = [];
    let offset = 0;
    const singleByteCap = Math.min(300, encodedBytes.length);
    while (offset < singleByteCap) {
      byteSlices.push(encodedBytes.subarray(offset, offset + 1));
      offset += 1;
    }
    while (offset < encodedBytes.length) {
      const size = 1 + Math.floor(rng() * 5);
      const end = Math.min(offset + size, encodedBytes.length);
      byteSlices.push(encodedBytes.subarray(offset, end));
      offset = end;
    }

    const config = makeConfig({ maxRetries: 0 });
    const playthrough = createInitialPlaythrough("Byte-Split UTF8 Parity");
    const input = parseUserInput("Inspect the harbor lantern.");

    const streamFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const slice of byteSlices) {
            controller.enqueue(slice);
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const bufferedFetch = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: rawTurnJson },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 321, completion_tokens: 99 },
      }),
    );

    const streamProvider = new OpenAICompatibleProvider(
      config,
      streamFetch as unknown as typeof fetch,
    );
    const bufferedProvider = new OpenAICompatibleProvider(
      config,
      bufferedFetch as unknown as typeof fetch,
    );

    const streamEvents: TurnStreamEvent[] = [];
    const startMs = performance.now();
    const streamResult = await streamProvider.generateTurn(
      input,
      playthrough,
      true,
      EMPTY_PROMPT_CONFIG,
      undefined,
      undefined,
      [],
      undefined,
      (event) => streamEvents.push(event),
    );
    const bufferedResult = await bufferedProvider.generateTurn(
      input,
      playthrough,
      true,
      EMPTY_PROMPT_CONFIG,
    );
    const elapsedMs = performance.now() - startMs;

    expect(streamEvents[0]).toEqual({ type: "thinking" });
    expect(streamEvents.filter((e) => e.type === "thinking")).toHaveLength(1);

    const narrativeDeltas = streamEvents
      .filter(
        (e): e is Extract<TurnStreamEvent, { type: "narrative" }> =>
          e.type === "narrative",
      )
      .map((e) => e.delta);
    expect(narrativeDeltas.length).toBeGreaterThan(0);
    for (const delta of narrativeDeltas) {
      expect(delta).not.toContain("\uFFFD");
      expect(hasLoneSurrogate(delta)).toBe(false);
    }
    expect(streamResult.turn.narrative).not.toContain("\uFFFD");
    expect(hasLoneSurrogate(streamResult.turn.narrative)).toBe(false);
    expect(narrativeDeltas.join("")).toBe(streamResult.turn.narrative);

    expect(streamResult.turn.narrative).toContain("🚀");
    expect(streamResult.turn.narrative).toContain("𐍈");
    expect(streamResult.turn.narrative).toContain("€");
    expect(streamResult.turn.narrative).toContain("İ");
    expect(streamResult.turn.narrative).toContain("<thought>inner</thought>");

    expect(streamResult.turn).toEqual(bufferedResult.turn);
    expect(streamResult.measuredUsage).toEqual(bufferedResult.measuredUsage);
    expect(streamResult.finishReason).toEqual(bufferedResult.finishReason);
    expect(streamResult.promptUsage).toEqual(bufferedResult.promptUsage);
    expect(streamResult.warnings).toEqual(bufferedResult.warnings);
    expect(streamResult.model).toEqual(bufferedResult.model);
    expect(streamResult.rawInput).toEqual(bufferedResult.rawInput);

    expect(elapsedMs).toBeLessThan(1000);
  });

  it("requestStreamWithRetry_StalledNonOkErrorBodies_SurfaceTimeoutErrorWithoutLeakingTimers", async () => {
    vi.useFakeTimers();

    for (const status of [400, 401, 500]) {
      const { fetchMock, forceCloseAll } = createStalledFetchHelper(status);
      const externalController = new AbortController();
      const addSpy = vi.spyOn(externalController.signal, "addEventListener");
      const removeSpy = vi.spyOn(
        externalController.signal,
        "removeEventListener",
      );
      const config = makeConfig({ timeoutMs: 100, maxRetries: 0 });
      let settled = false;
      let caughtError: unknown = null;

      const pending = requestStreamWithRetry(
        config,
        fetchMock as unknown as typeof fetch,
        {
          model: config.model,
          messages: [{ role: "user", content: "hi" }],
          stream: true,
        },
        "/chat/completions",
        externalController.signal,
      ).then(
        () => {
          settled = true;
        },
        (error: unknown) => {
          settled = true;
          caughtError = error;
        },
      );

      try {
        await vi.advanceTimersByTimeAsync(120);
        expect(settled).toBe(true);
        expect(caughtError).toBeInstanceOf(TimeoutError);
        expect((caughtError as TimeoutError).timeoutMs).toBe(100);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(removeSpy.mock.calls.length).toBe(addSpy.mock.calls.length);
      } finally {
        forceCloseAll();
        await pending;
        addSpy.mockRestore();
        removeSpy.mockRestore();
      }
    }
  });

  it("keylessAndWhitespaceApiKeys_OmitAuthorizationHeaderInClientAndImageStyles", async () => {
    for (const blankKey of ["", "   \t "]) {
      const sentHeaders: Array<Record<string, string>> = [];
      const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
        sentHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return jsonResponse({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          data: [{ embedding: [0.1, 0.2], index: 0 }],
        });
      });

      const config = makeConfig({ apiKey: blankKey, maxRetries: 0 });
      const resChat = await requestWithRetry(
        config,
        fetchMock as unknown as typeof fetch,
        { model: config.model, messages: [{ role: "user", content: "hi" }] },
        "/chat/completions",
      );
      await resChat.body?.cancel().catch(() => {});

      const resEmbed = await requestWithRetry(
        config,
        fetchMock as unknown as typeof fetch,
        { model: config.model, input: ["hello"] },
        "/embeddings",
      );
      await resEmbed.body?.cancel().catch(() => {});

      const styleHeaders: Array<Record<string, string>> = [];
      const styleFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
        styleHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return jsonResponse({ data: ["Anime"] });
      });
      await fetchProviderImageStyles(
        { baseUrl: "http://127.0.0.1:1234/v1", apiKey: blankKey },
        styleFetch as unknown as typeof fetch,
      );

      for (const headers of [...sentHeaders, ...styleHeaders]) {
        expect("Authorization" in headers).toBe(false);
        expect("authorization" in headers).toBe(false);
      }
    }
  });

  it("extractSheetContentFromOutput_PreservesThoughtTagsInsideValidJson", () => {
    const closedThought = JSON.stringify({
      content: "[Voice]\nUses <thought>inner thought</thought> tags.",
    });
    expect(extractSheetContentFromOutput(closedThought)).toBe(
      "[Voice]\nUses <thought>inner thought</thought> tags.",
    );

    const unclosedThought = JSON.stringify({
      content: "[Voice]\nUses <thought> tags",
    });
    expect(extractSheetContentFromOutput(unclosedThought)).toBe(
      "[Voice]\nUses <thought> tags",
    );

    const wrappedWithOuterThink =
      '<think>planning sheet</think>\n{"content":"[Voice]\\nUses <thought> tags"}';
    expect(extractSheetContentFromOutput(wrappedWithOuterThink)).toBe(
      "[Voice]\nUses <thought> tags",
    );
  });

  it("requestTagsFromMessages_PreservesStopOnAttempt2AndSingleFetchesWhenJsonModeOff", async () => {
    // Part A: jsonMode: "auto" -> Attempt 1 returns non-tag prose, Attempt 2 omits response_format but keeps stop
    {
      const sentBodies: Array<Record<string, unknown>> = [];
      let callCount = 0;
      const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
        callCount += 1;
        sentBodies.push(parseRequestBody(init));
        if (callCount === 1) {
          return jsonResponse({
            choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
          });
        }
        return jsonResponse({
          choices: [
            {
              message: { content: '["species:fox", "mage"]' },
              finish_reason: "stop",
            },
          ],
        });
      });

      const provider = new OpenAICompatibleProvider(
        makeConfig({
          jsonMode: "auto",
          stop: ["</tags>"],
          maxRetries: 0,
        }),
        fetchMock as unknown as typeof fetch,
      );

      const tags = await provider.suggestCharacterTags(
        { name: "Mira", content: "[Species]: Fox" },
        [],
      );
      expect(tags).toEqual(["species:fox", "mage"]);
      expect(sentBodies).toHaveLength(2);
      expect("response_format" in sentBodies[0]).toBe(true);
      expect(sentBodies[0].stop).toEqual(["</tags>"]);
      expect("response_format" in sentBodies[1]).toBe(false);
      expect(sentBodies[1].stop).toEqual(["</tags>"]);
    }

    // Part B: jsonMode: "off" -> Attempt 1 omits response_format and does not fire Attempt 2
    {
      const sentBodies: Array<Record<string, unknown>> = [];
      const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
        sentBodies.push(parseRequestBody(init));
        return jsonResponse({
          choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
        });
      });

      const provider = new OpenAICompatibleProvider(
        makeConfig({
          jsonMode: "off",
          stop: ["</tags>"],
          maxRetries: 0,
        }),
        fetchMock as unknown as typeof fetch,
      );

      await expect(
        provider.suggestCharacterTags(
          { name: "Mira", content: "[Species]: Fox" },
          [],
        ),
      ).rejects.toThrow(/did not return any recognized tags/i);
      expect(sentBodies).toHaveLength(1);
      expect("response_format" in sentBodies[0]).toBe(false);
      expect(sentBodies[0].stop).toEqual(["</tags>"]);
    }
  });
});
