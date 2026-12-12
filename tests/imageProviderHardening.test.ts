import { existsSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import {
  CharacterPortraitSchema,
  MessageImageSchema,
  type ProviderConnection,
} from "../src/schemas";
import { A1111Provider } from "../src/server/imageProvider/a1111Provider";
import { OpenAIImagesProvider } from "../src/server/imageProvider/openaiImagesProvider";
import {
  clampChars,
  clearForgeCoupleCache,
  parseSize,
} from "../src/server/imageProvider/shared";
import { VeniceImageProvider } from "../src/server/imageProvider/veniceImageProvider";
import { generateImagePrompt } from "../src/server/provider/imagePrompt";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import { createConnection } from "../src/server/providerRegistry";
import { imageRoutes } from "../src/server/routes/images";
import {
  getPlaythroughRecord,
  playthroughImagesDir,
} from "../src/server/store";
import {
  cleanupTempDirs,
  pngBytes,
  tempDir,
  writePlaythroughWithImages,
} from "./helpers/imageFixtures";

beforeEach(() => clearForgeCoupleCache());
afterEach(cleanupTempDirs);

type ImageProviderKind = "openai" | "venice" | "a1111";

function baseConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test-provider",
    label: "Test Provider",
    baseUrl: "https://example.invalid/v1",
    apiKey: "test-key",
    model: "test-model",
    temperature: 0.7,
    maxTokens: 512,
    contextWindow: 8192,
    maxRetries: 0,
    timeoutMs: 10_000,
    ...overrides,
  };
}

function baseConn(
  overrides: Partial<ProviderConnection> = {},
): ProviderConnection {
  return {
    id: "test-image-conn",
    label: "Test Image Provider",
    baseUrl: "https://example.invalid/v1",
    model: "test-image-model",
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    kind: "image",
    ...overrides,
  };
}

function stubFetchReturning(body: string, status = 200): typeof fetch {
  return (async () =>
    new Response(body, {
      status,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
}

function makeImageProvider(kind: ImageProviderKind, fetchImpl: typeof fetch) {
  if (kind === "openai") {
    return new OpenAIImagesProvider(
      baseConfig(),
      baseConn({ apiStyle: "openai" }),
      fetchImpl,
    );
  }
  if (kind === "venice") {
    return new VeniceImageProvider(
      baseConfig(),
      baseConn({ apiStyle: "venice" }),
      fetchImpl,
    );
  }
  return new A1111Provider(
    baseConfig({ baseUrl: "http://127.0.0.1:7860" }),
    baseConn({ apiStyle: "a1111", baseUrl: "http://127.0.0.1:7860" }),
    fetchImpl,
  );
}

async function expectNonTypeErrorRejection(
  promise: Promise<unknown>,
  messagePattern: RegExp,
): Promise<void> {
  let settled = false;
  let caught: unknown;
  try {
    await promise;
    settled = true;
  } catch (error) {
    caught = error;
  }
  expect(settled).toBe(false);
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error;
  expect(err.name).not.toBe("TypeError");
  expect(err.message).toMatch(messagePattern);
}

describe("sharedHelpers_zeroDimensionsAndNegativeClamp_handledSafely", () => {
  it("BUG-118: rejects zero dimensions in parseSize while preserving valid controls", () => {
    // Arrange / Act / Assert
    expect(parseSize("00x00")).toBeNull();
    expect(parseSize("000x1024")).toBeNull();
    expect(parseSize("1024x000")).toBeNull();
    expect(parseSize("1024x1024")).toEqual({ width: 1024, height: 1024 });
    expect(parseSize("auto")).toBeNull();
  });

  it("BUG-118: returns empty string for non-positive limits in clampChars while preserving positive clamps", () => {
    // Arrange / Act / Assert
    expect(clampChars("abcdef", -1)).toBe("");
    expect(clampChars("abcdef", -5)).toBe("");
    expect(clampChars("abcdef", 0)).toBe("");
    expect(clampChars("abcdef ", 4)).toBe("abcd");
  });
});

describe("imageProvidersAndPrompt_nullEnvelopeAndZeroBytePayloads_failCleanlyWithoutTypeError", () => {
  it("BUG-116: Case A (imagePrompt): rejects 'null' JSON HTTP 200 envelope cleanly without TypeError", async () => {
    // Arrange
    const fetchImpl = stubFetchReturning("null");

    // Act / Assert
    await expectNonTypeErrorRejection(
      generateImagePrompt(
        baseConfig(),
        { ...DEFAULT_IMAGE_GENERATION_SETTINGS },
        { messageContent: "Rain." },
        fetchImpl,
      ),
      /no image prompt|invalid|non-object/i,
    );
  });

  it.each<ImageProviderKind>(["openai", "venice", "a1111"])(
    "BUG-116: Case A (%s): rejects 'null' JSON HTTP 200 envelope with 'no image data' instead of TypeError",
    async (kind) => {
      // Arrange
      const provider = makeImageProvider(kind, stubFetchReturning("null"));

      // Act / Assert
      await expectNonTypeErrorRejection(
        provider.generateImage({ prompt: "Rain." }),
        /no image data/i,
      );
    },
  );

  it("Case B (openai whitespace data URL): rejects HTTP 200 empty data URL payload without TypeError", async () => {
    const provider = makeImageProvider(
      "openai",
      stubFetchReturning(
        JSON.stringify({ data: [{ url: "data:image/png;base64,   " }] }),
      ),
    );
    await expectNonTypeErrorRejection(
      provider.generateImage({ prompt: "Rain." }),
      /no image data/i,
    );
  });

  it.each<{ label: string; kind: ImageProviderKind; payload: unknown }>([
    {
      label: "openai whitespace b64_json",
      kind: "openai",
      payload: { data: [{ b64_json: "   " }] },
    },
    {
      label: "openai non-base64 b64_json",
      kind: "openai",
      payload: { data: [{ b64_json: "!!!" }] },
    },
    {
      label: "venice empty string image",
      kind: "venice",
      payload: { images: [""] },
    },
    {
      label: "venice whitespace image",
      kind: "venice",
      payload: { images: ["   "] },
    },
    {
      label: "venice null element image",
      kind: "venice",
      payload: { images: [null] },
    },
    {
      label: "a1111 empty string image",
      kind: "a1111",
      payload: { images: [""] },
    },
    {
      label: "a1111 whitespace image",
      kind: "a1111",
      payload: { images: ["   "] },
    },
    {
      label: "a1111 null element image",
      kind: "a1111",
      payload: { images: [null] },
    },
  ])(
    "BUG-116: Case B ($label): rejects HTTP 200 zero-byte or null payload without TypeError",
    async ({ kind, payload }) => {
      // Arrange
      const provider = makeImageProvider(
        kind,
        stubFetchReturning(JSON.stringify(payload)),
      );

      // Act / Assert
      await expectNonTypeErrorRejection(
        provider.generateImage({ prompt: "Rain." }),
        /no image data/i,
      );
    },
  );
});

describe("openAIImagesProvider_editAndResendRawRequestOn400_doesNotStripResponseFormatOrDriftProvenance", () => {
  it("BUG-112: Part 1: route edit + rawRequest resend on 400 keeps response_format and calls upstream once", async () => {
    // Arrange
    const root = tempDir("bobbinloom-openai-hardening-");
    const settingsDir = join(root, "settings");
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const pngB64 = pngBytes("openai-route-400").toString("base64");

    let upstreamMode: "ok" | "400" = "ok";
    let resendCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const href = String(url);
      const parsedBody =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      if (href.includes("/images/generations")) {
        resendCalls.push({ url: href, body: parsedBody });
        if (upstreamMode === "400") {
          return new Response(JSON.stringify({ error: "prompt too long" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ created: 1, data: [{ b64_json: pngB64 }] }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    createConnection(settingsDir, {
      label: "Test Text",
      baseUrl: "http://localhost:1234/v1",
      model: "text-model",
      kind: "text",
    });
    const imageConn = createConnection(settingsDir, {
      label: "OpenAI Images",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-image-1",
      kind: "image",
      apiStyle: "openai",
      size: "1024x1024",
    });
    const connId = imageConn.id;

    const manager = new ProviderManager(
      settingsDir,
      { BOBBINLOOM_IMAGE_MAX_RETRIES: "0", BOBBINLOOM_MAX_RETRIES: "0" },
      fetchImpl,
    );
    const app = Fastify();
    app.register(imageRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      manager,
      fetchImpl,
    });

    const pt = writePlaythroughWithImages(dataDir, "Run", [[]]);
    const msgId = pt.messages[0]!.id;

    try {
      // Act — Step 1: initial generation stores request with response_format
      const genRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
        payload: {
          promptOverride: "short scene",
          negativeOverride: "",
          imageProviderId: connId,
        },
      });
      expect(genRes.statusCode).toBe(200);
      const genBody = genRes.json() as {
        image: { file: string; request?: string };
      };
      const file1 = genBody.image.file;
      expect(file1).toBeTruthy();
      expect(genBody.image.request).toBeDefined();
      expect(genBody.image.request).toContain('"response_format":"b64_json"');

      // Act — Step 2: PATCH stored request with oversized prompt while keeping response_format
      const storedRequest = JSON.parse(genBody.image.request ?? "{}") as Record<
        string,
        unknown
      >;
      expect(storedRequest.response_format).toBe("b64_json");
      const editedJson = JSON.stringify({
        ...storedRequest,
        prompt: "x".repeat(1600),
        response_format: "b64_json",
      });

      const patchRes = await app.inject({
        method: "PATCH",
        url: `/api/playthroughs/${pt.id}/messages/${msgId}/images/${file1}`,
        payload: { request: editedJson },
      });
      expect(patchRes.statusCode).toBe(200);

      // Act — Step 3: re-send edited rawRequest when upstream answers 400
      upstreamMode = "400";
      resendCalls = [];
      const resendRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/messages/${msgId}/image`,
        payload: {
          rawRequest: editedJson,
          replaceFile: file1,
          imageProviderId: connId,
        },
      });

      // Assert
      expect(resendCalls).toHaveLength(1);
      expect(resendCalls[0]?.body.response_format).toBe("b64_json");
      expect(resendRes.statusCode).toBe(502);
      const resendBody = resendRes.json() as { error: string };
      expect(resendBody.error).toContain("400");
      expect(resendBody.error).toContain("prompt too long");

      const persisted = getPlaythroughRecord(dataDir, pt.id);
      const persistedMsg = persisted?.messages.find((m) => m.id === msgId);
      expect(persistedMsg?.images?.some((img) => img.file === file1)).toBe(
        true,
      );
      expect(
        existsSync(join(playthroughImagesDir(dataDir, pt.id), file1)),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("BUG-112: Part 2: direct OpenAIImagesProvider rejects 400 after 1 call without stripped-retry provenance drift", async () => {
    // Arrange
    const pngB64 = pngBytes("openai-direct-provenance").toString("base64");
    const upstreamBodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const parsedBody =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      upstreamBodies.push(parsedBody);
      if (upstreamBodies.length === 1) {
        return new Response(JSON.stringify({ error: "bad request" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ created: 1, data: [{ b64_json: pngB64 }] }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }) as unknown as typeof fetch;

    const provider = new OpenAIImagesProvider(
      baseConfig({ maxRetries: 0 }),
      baseConn({ apiStyle: "openai" }),
      fetchImpl,
    );

    // Act
    let settled = false;
    let caught: unknown;
    try {
      await provider.generateImage({ prompt: "scene" });
      settled = true;
    } catch (error) {
      caught = error;
    }

    // Assert
    expect(settled).toBe(false);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/400/);
    expect((caught as Error).message).toMatch(/bad request/);
    expect(upstreamBodies).toHaveLength(1);
    expect(upstreamBodies[0]?.response_format).toBe("b64_json");
  });
});

describe("venice timing normalization, non-JSON HTTP 200 guards, and JSON-wrapped refusals", () => {
  it("veniceImageProvider_floatAndNegativeTimingTotal_normalizesToSchemaValidNonNegativeInt", async () => {
    const pngB64 = pngBytes("venice-timing-norm").toString("base64");

    // Fractional positive timing.total rounds to nearest int
    const floatProvider = makeImageProvider(
      "venice",
      stubFetchReturning(
        JSON.stringify({ images: [pngB64], timing: { total: 1842.5 } }),
      ),
    );
    const floatRes = await floatProvider.generateImage({ prompt: "lantern" });
    expect(floatRes.durationMs).toBe(1843);
    expect(Number.isInteger(floatRes.durationMs)).toBe(true);
    expect(() =>
      MessageImageSchema.parse({
        file: `${"a".repeat(64)}.png`,
        prompt: "lantern",
        providerId: floatRes.providerId,
        model: floatRes.model,
        durationMs: floatRes.durationMs,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).not.toThrow();

    // Negative timing.total falls back to non-negative integer wall-clock duration
    const negProvider = makeImageProvider(
      "venice",
      stubFetchReturning(
        JSON.stringify({ images: [pngB64], timing: { total: -50 } }),
      ),
    );
    const negRes = await negProvider.generateImage({ prompt: "lantern" });
    expect(Number.isInteger(negRes.durationMs)).toBe(true);
    expect(negRes.durationMs).toBeGreaterThanOrEqual(0);
    expect(() =>
      CharacterPortraitSchema.parse({
        file: `${"b".repeat(64)}.png`,
        prompt: "lantern",
        providerId: negRes.providerId,
        model: negRes.model,
        durationMs: negRes.durationMs,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).not.toThrow();
  });

  it.each<ImageProviderKind>(["openai", "venice", "a1111"])(
    "imageProvider (%s): rejects HTTP 200 HTML gateway body with diagnostic Error instead of SyntaxError",
    async (kind) => {
      const provider = makeImageProvider(
        kind,
        stubFetchReturning("<html>502 Bad Gateway</html>", 200),
      );
      let caught: unknown;
      try {
        await provider.generateImage({ prompt: "Rain." });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const err = caught as Error;
      expect(err.name).not.toBe("SyntaxError");
      expect(err.message).toMatch(/non-JSON/i);
      expect(err.message).toContain("502 Bad Gateway");
    },
  );

  it("generateImagePrompt_jsonWrappedRefusal_emitsRefusalWarning", async () => {
    const fetchImpl = stubFetchReturning(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                prompt: "I can't help with that request.",
                negative: "",
              }),
            },
          },
        ],
      }),
    );

    const out = await generateImagePrompt(
      baseConfig(),
      { ...DEFAULT_IMAGE_GENERATION_SETTINGS },
      { messageContent: "Rain." },
      fetchImpl,
    );

    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toMatch(/refused/i);
  });
});
