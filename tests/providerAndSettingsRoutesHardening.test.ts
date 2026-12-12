import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderManager } from "../src/server/providerManager";
import {
  createConnection,
  ProviderRegistryError,
  type PublicProviderRegistry,
} from "../src/server/providerRegistry";
import { providerRoutes } from "../src/server/routes/providers";
import { settingsRoutes } from "../src/server/routes/settings";

type HttpMethod = "POST" | "PUT" | "PATCH";
type RouteCase = [method: HttpMethod, url: string, payload: object];

const activeHarnesses: Array<{ app?: FastifyInstance; dir: string }> = [];

async function buildTestHarness() {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-routes-hardening-"));
  const app = Fastify();
  activeHarnesses.push({ app, dir });

  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );

  const manager = new ProviderManager(dir, {}, fetchMock);
  manager.createConnection({
    label: "Existing",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "gpt-4o-mini",
  });

  await app.register(providerRoutes, { manager });
  await app.register(settingsRoutes, {
    settingsDir: dir,
    dataDir: dir,
    manager,
  });
  await app.ready();

  return { app, dir, fetchMock };
}

function readProvidersSnapshot(dir: string): string {
  return readFileSync(join(dir, "providers.json"), "utf8");
}

function expectNonEmptyErrorBody(body: { error?: unknown }): void {
  expect(typeof body.error).toBe("string");
  if (typeof body.error === "string") {
    expect(body.error.length).toBeGreaterThan(0);
  }
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const harness = activeHarnesses.pop();
    if (!harness) continue;
    try {
      await harness.app?.close();
    } finally {
      rmSync(harness.dir, { recursive: true, force: true });
    }
  }
});

describe("providerRoutes_MalformedRequestBodies_Return400InsteadOf500", () => {
  const cases: RouteCase[] = [
    ["POST", "/api/settings/providers", { label: "", baseUrl: "", model: "" }],
    [
      "POST",
      "/api/settings/providers",
      {
        label: "Bad",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "m",
        topP: 2,
      },
    ],
    [
      "POST",
      "/api/settings/providers",
      {
        label: "Bad",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "m",
        topK: 0,
      },
    ],
    [
      "POST",
      "/api/settings/providers",
      { label: 123, baseUrl: "http://127.0.0.1:1234/v1", model: "m" },
    ],
    [
      "PUT",
      "/api/settings/providers/existing",
      { label: "", baseUrl: "", temperature: "hot" },
    ],
    [
      "PUT",
      "/api/settings/providers/existing",
      {
        label: "Ok",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "m",
        topK: 0,
      },
    ],
    ["POST", "/api/settings/providers/test", { baseUrl: 123 }],
    [
      "POST",
      "/api/settings/providers/test",
      { baseUrl: "http://127.0.0.1:1234", apiStyle: "bogus" },
    ],
    ["POST", "/api/settings/providers/test-response", { topP: 1.5 }],
    ["POST", "/api/settings/providers/test-response", { temperature: "hot" }],
    ["POST", "/api/settings/providers/models", { baseUrl: 123 }],
    [
      "POST",
      "/api/settings/providers/models",
      { baseUrl: "http://127.0.0.1:1234", apiStyle: "bogus" },
    ],
    ["POST", "/api/settings/providers/image-styles", { baseUrl: 123 }],
    ["POST", "/api/settings/providers/image-styles", { id: 99 }],
  ];

  it.each(cases)(
    "BUG-141: providerRoutes returns HTTP 400 on malformed body: %s %s (%j)",
    async (method, url, payload) => {
      // Arrange
      const { app, dir, fetchMock } = await buildTestHarness();
      const before = readProvidersSnapshot(dir);

      // Act
      const res = await app.inject({ method, url, payload });

      // Assert
      expect(res.statusCode).toBe(400);
      expectNonEmptyErrorBody(res.json<{ error?: unknown }>());
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(readProvidersSnapshot(dir)).toBe(before);
    },
  );
});

describe("providerRoutes_EmptyOrNonHttpBaseUrls_Return400WithoutFetching", () => {
  const cases: RouteCase[] = [
    [
      "POST",
      "/api/settings/providers",
      { label: "FileUrl", baseUrl: "file:///etc/passwd", model: "m" },
    ],
    ["POST", "/api/settings/providers/test", { baseUrl: "   " }],
    ["POST", "/api/settings/providers/test", { baseUrl: "///" }],
    ["POST", "/api/settings/providers/test", { baseUrl: "file:///etc/passwd" }],
    [
      "POST",
      "/api/settings/providers/models",
      { baseUrl: "ftp://127.0.0.1/v1" },
    ],
    [
      "POST",
      "/api/settings/providers/test-response",
      { baseUrl: "javascript:alert(1)", model: "m" },
    ],
    [
      "POST",
      "/api/settings/providers/image-styles",
      { baseUrl: "file:///etc/passwd" },
    ],
  ];

  it.each(cases)(
    "BUG-142: providerRoutes rejects empty/slash-only and non-HTTP(S) baseUrl schemes with HTTP 400: %s %s (%j)",
    async (method, url, payload) => {
      // Arrange
      const { app, dir, fetchMock } = await buildTestHarness();
      const before = readProvidersSnapshot(dir);

      // Act
      const res = await app.inject({ method, url, payload });

      // Assert
      expect(res.statusCode).toBe(400);
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(readProvidersSnapshot(dir)).toBe(before);
    },
  );
});

describe("settingsRoutes_MalformedPayloads_Return400WithoutMutatingDisk", () => {
  const cases: RouteCase[] = [
    ["PATCH", "/api/settings", []],
    ["PATCH", "/api/settings", { workspaceWidthPercent: 49 }],
    ["PATCH", "/api/settings", { workspaceWidthPercent: 101 }],
    [
      "POST",
      "/api/settings/regex-scripts/import",
      { contents: "not-an-array" },
    ],
  ];

  it.each(cases)(
    "returns 400 without persisting user-settings.json: %s %s (%j)",
    async (method, url, payload) => {
      // Arrange
      const { app, dir } = await buildTestHarness();

      // Act
      const res = await app.inject({ method, url, payload });

      // Assert
      expect(res.statusCode).toBe(400);
      expectNonEmptyErrorBody(res.json<{ error?: unknown }>());
      expect(existsSync(join(dir, "user-settings.json"))).toBe(false);
    },
  );
});

describe("providerRoutes_EmptyProbesAndTestResponseSecretGuard", () => {
  it.each<RouteCase>([
    ["POST", "/api/settings/providers/test", {}],
    ["POST", "/api/settings/providers/test", { id: "   " }],
    ["POST", "/api/settings/providers/models", {}],
    ["POST", "/api/settings/providers/test-response", {}],
    [
      "POST",
      "/api/settings/providers/test-response",
      { prompt: "hello", model: "gpt-4o" },
    ],
  ])(
    "returns HTTP 400 with zero fetch calls and untouched testPrompt when both id and baseUrl are absent: %s %s (%j)",
    async (method, url, payload) => {
      const { app, dir, fetchMock } = await buildTestHarness();
      const before = readProvidersSnapshot(dir);

      const res = await app.inject({ method, url, payload });

      expect(res.statusCode).toBe(400);
      expectNonEmptyErrorBody(res.json<{ error?: unknown }>());
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(readProvidersSnapshot(dir)).toBe(before);
    },
  );

  it("testResponse does not forward a saved connection's decrypted apiKey to an overridden baseUrl", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-routes-secret-guard-"));
    const app = Fastify();
    activeHarnesses.push({ app, dir });

    const seenHeaders: Array<Record<string, string>> = [];
    const seenUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      seenUrls.push(String(url));
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "ok" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const manager = new ProviderManager(dir, {}, fetchMock);
    manager.createConnection({
      label: "Prod",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      apiKey: "sk-secret-prod",
    });

    await app.register(providerRoutes, { manager });
    await app.ready();

    // Cross-host override must NOT inherit saved apiKey
    const crossHostRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "prod",
        baseUrl: "https://other.example/v1",
        model: "gpt-4o",
      },
    });
    expect(crossHostRes.statusCode).toBe(200);
    expect(seenUrls[0]).toBe("https://other.example/v1/chat/completions");
    expect(seenHeaders[0].Authorization).toBeUndefined();

    // Same normalized host still inherits saved apiKey
    const sameHostRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "prod",
        baseUrl: "https://api.openai.com",
        model: "gpt-4o",
      },
    });
    expect(sameHostRes.statusCode).toBe(200);
    expect(seenUrls[1]).toBe("https://api.openai.com/v1/chat/completions");
    expect(seenHeaders[1].Authorization).toBe("Bearer sk-secret-prod");

    // Unknown id must fail BEFORE mutating persisted testPrompt
    const beforeUnknown = readProvidersSnapshot(dir);
    await expect(
      manager.testResponse({
        id: "missing-id",
        model: "gpt-4o",
        prompt: "should-not-persist",
      }),
    ).rejects.toThrow(/Provider not found: missing-id/);
    expect(readProvidersSnapshot(dir)).toBe(beforeUnknown);
  });
});

describe("providerRoutes_WhitespaceIdsReadOnlyTestResponseAndStatusMapping", () => {
  it("BUG-151: whitespace-only id falls back to baseUrl on /test & /models and default Venice host on /image-styles", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-routes-ws-id-"));
    const app = Fastify();
    activeHarnesses.push({ app, dir });

    const seenUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      seenUrls.push(String(url));
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const manager = new ProviderManager(dir, {}, fetchMock);
    manager.createConnection({
      label: "Existing",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "gpt-4o-mini",
    });

    await app.register(providerRoutes, { manager });
    await app.ready();

    const testRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test",
      payload: { id: "   ", baseUrl: "http://127.0.0.1:4321/v1" },
    });
    expect(testRes.statusCode).toBe(200);
    expect(seenUrls[0]).toBe("http://127.0.0.1:4321/v1/models");

    const modelsRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: { id: "   ", baseUrl: "http://127.0.0.1:4321/v1" },
    });
    expect(modelsRes.statusCode).toBe(200);
    expect(seenUrls[1]).toBe("http://127.0.0.1:4321/v1/models");

    const stylesRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/image-styles",
      payload: { id: "   " },
    });
    expect(stylesRes.statusCode).toBe(200);
    expect(seenUrls[2]).toBe("https://api.venice.ai/api/v1/image/styles");

    // Padded valid id trims and resolves the saved connection
    const paddedRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: { id: "  existing  " },
    });
    expect(paddedRes.statusCode).toBe(200);
    expect(seenUrls[3]).toBe("http://127.0.0.1:1234/v1/models");
  });

  it("DEC-001: POST /api/settings/providers/test-response is strictly read-only and never mutates persisted testPrompt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-routes-ro-testresp-"));
    const app = Fastify();
    activeHarnesses.push({ app, dir });

    const seenPromptBodies: Array<{ messages?: Array<{ content?: string }> }> =
      [];
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      if (typeof init?.body === "string") {
        seenPromptBodies.push(
          JSON.parse(init.body) as { messages?: Array<{ content?: string }> },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "pong" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const manager = new ProviderManager(dir, {}, fetchMock);
    manager.createConnection({
      label: "Existing",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "gpt-4o-mini",
    });

    await app.register(providerRoutes, { manager });
    await app.ready();

    // Persist an explicit baseline prompt via PUT /test-prompt
    const putPromptRes = await app.inject({
      method: "PUT",
      url: "/api/settings/providers/test-prompt",
      payload: { testPrompt: "Baseline saved prompt" },
    });
    expect(putPromptRes.statusCode).toBe(200);
    const snapshotBefore = readProvidersSnapshot(dir);

    // Ad-hoc prompt override evaluates for the probe without mutating providers.json
    const overrideRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "existing",
        model: "gpt-4o-mini",
        prompt: "One-off override prompt",
      },
    });
    expect(overrideRes.statusCode).toBe(200);
    expect(seenPromptBodies[0]?.messages?.[0]?.content).toBe(
      "One-off override prompt",
    );
    expect(readProvidersSnapshot(dir)).toBe(snapshotBefore);

    // Explicit null evaluates default prompt without clearing saved testPrompt
    const nullRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "existing",
        model: "gpt-4o-mini",
        prompt: null,
      },
    });
    expect(nullRes.statusCode).toBe(200);
    expect(seenPromptBodies[1]?.messages?.[0]?.content).not.toBe(
      "Baseline saved prompt",
    );
    expect(readProvidersSnapshot(dir)).toBe(snapshotBefore);

    // Omitting prompt uses the persisted saved testPrompt without mutating disk
    const fallbackRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "existing",
        model: "gpt-4o-mini",
      },
    });
    expect(fallbackRes.statusCode).toBe(200);
    expect(seenPromptBodies[2]?.messages?.[0]?.content).toBe(
      "Baseline saved prompt",
    );
    expect(readProvidersSnapshot(dir)).toBe(snapshotBefore);
  });

  it("DEC-002: unknown provider IDs return HTTP 404 and duplicate IDs return HTTP 409 with { error }", async () => {
    const { app, dir, fetchMock } = await buildTestHarness();
    const before = readProvidersSnapshot(dir);

    // Duplicate ID on POST /api/settings/providers -> 409
    const dupRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        label: "Existing",
        baseUrl: "http://127.0.0.1:9999/v1",
        model: "gpt-4o-mini",
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json()).toEqual({
      error: "Provider id already exists: existing",
    });

    // Unknown ID on every provider endpoint -> 404
    const notFoundCases: Array<{
      method: "GET" | "POST" | "PUT" | "DELETE";
      url: string;
      payload?: object;
    }> = [
      {
        method: "PUT",
        url: "/api/settings/providers/missing-id",
        payload: {
          label: "Ghost",
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "gpt-4o-mini",
        },
      },
      { method: "DELETE", url: "/api/settings/providers/missing-id" },
      { method: "PUT", url: "/api/settings/providers/missing-id/active" },
      { method: "POST", url: "/api/settings/providers/missing-id/duplicate" },
      { method: "GET", url: "/api/settings/providers/missing-id/key" },
      {
        method: "POST",
        url: "/api/settings/providers/test",
        payload: { id: "missing-id" },
      },
      {
        method: "POST",
        url: "/api/settings/providers/test-response",
        payload: { id: "missing-id", model: "gpt-4o-mini" },
      },
      {
        method: "POST",
        url: "/api/settings/providers/models",
        payload: { id: "missing-id" },
      },
      {
        method: "POST",
        url: "/api/settings/providers/image-styles",
        payload: { id: "missing-id" },
      },
    ];

    for (const c of notFoundCases) {
      const res = await app.inject({
        method: c.method,
        url: c.url,
        ...(c.payload ? { payload: c.payload } : {}),
      });
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(404);
      expect(res.json(), `${c.method} ${c.url}`).toEqual({
        error: "Provider not found: missing-id",
      });
    }

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(readProvidersSnapshot(dir)).toBe(before);
  });
});

type RecordedFetchCall = {
  url: string;
  headers: Record<string, string>;
  body?: { messages?: Array<{ content?: string }> };
};

async function buildProviderRoutesRecordingHarness(
  dirPrefix: string,
  mockResponsePayload: Record<string, unknown> = {
    choices: [{ message: { content: "ok" } }],
  },
) {
  const dir = mkdtempSync(join(tmpdir(), dirPrefix));
  const app = Fastify();
  activeHarnesses.push({ app, dir });

  const calls: RecordedFetchCall[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as RecordedFetchCall["body"])
        : undefined;
    calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body,
    });
    return new Response(JSON.stringify(mockResponsePayload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  const manager = new ProviderManager(dir, {}, fetchMock);
  await app.register(providerRoutes, { manager });
  await app.ready();

  return { app, dir, manager, fetchMock, calls };
}

function expectProviderConflictError(
  fn: () => unknown,
  expectedId: string,
): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ProviderRegistryError);
  if (caught instanceof ProviderRegistryError) {
    expect(caught.statusCode).toBe(409);
    expect(caught.message).toBe(`Provider id already exists: ${expectedId}`);
  }
}

describe("providerRoutes_TargetResolutionAndLifecycleHardening", () => {
  it("providerRoutes_whitespaceAndPaddedIdTargetResolution_preservesReadOnlyAndSecretIsolation", async () => {
    // Arrange
    const { app, dir, manager, fetchMock, calls } =
      await buildProviderRoutesRecordingHarness(
        "bobbinloom-routes-ws-isolation-",
        {
          choices: [{ message: { content: "ok" } }],
          data: [],
        },
      );

    manager.createConnection({
      label: "Saved Text",
      id: "saved_text",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      apiKey: "sk-saved-text",
      kind: "text",
    });
    manager.createConnection({
      label: "Saved Img",
      id: "saved_img",
      baseUrl: "https://img.example/api/v1",
      model: "flux",
      apiKey: "sk-saved-img",
      kind: "image",
      apiStyle: "venice",
    });

    const promptRes = await app.inject({
      method: "PUT",
      url: "/api/settings/providers/test-prompt",
      payload: { testPrompt: "Saved baseline prompt" },
    });
    expect(promptRes.statusCode).toBe(200);
    const snapshotBefore = readProvidersSnapshot(dir);

    // Act & Assert 1: whitespace id + draft baseUrl falls back to saved testPrompt without auth
    const draftTestRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "   ",
        baseUrl: "http://127.0.0.1:4321/v1",
        model: "draft-m",
      },
    });
    expect(draftTestRes.statusCode).toBe(200);
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/v1/chat/completions");
    expect(calls[0]?.headers.Authorization).toBeUndefined();
    expect(calls[0]?.body?.messages?.[0]?.content).toBe(
      "Saved baseline prompt",
    );

    // Act & Assert 2: padded saved id trims, uses stored key, and honors ad-hoc prompt
    const adHocRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "  saved_text  ",
        model: "gpt-4o",
        prompt: "Ad-hoc probe",
      },
    });
    expect(adHocRes.statusCode).toBe(200);
    expect(calls[1]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(calls[1]?.headers.Authorization).toBe("Bearer sk-saved-text");
    expect(calls[1]?.body?.messages?.[0]?.content).toBe("Ad-hoc probe");

    // Act & Assert 3: whitespace prompt falls back to non-empty default prompt
    const wsPromptRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "  saved_text  ",
        model: "gpt-4o",
        prompt: "   ",
      },
    });
    expect(wsPromptRes.statusCode).toBe(200);
    const defaultPromptContent = calls[2]?.body?.messages?.[0]?.content;
    expect(typeof defaultPromptContent).toBe("string");
    expect(defaultPromptContent?.trim().length).toBeGreaterThan(0);
    expect(defaultPromptContent).not.toBe("Saved baseline prompt");
    expect(defaultPromptContent).not.toBe("   ");

    // Act & Assert 4: whitespace id on /image-styles preserves draft baseUrl and draft apiKey
    const draftStylesRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/image-styles",
      payload: {
        id: "   ",
        baseUrl: "http://127.0.0.1:4321/v1",
        apiKey: "draft-style-key",
      },
    });
    expect(draftStylesRes.statusCode).toBe(200);
    expect(calls[3]?.url).toBe("http://127.0.0.1:4321/v1/image/styles");
    expect(calls[3]?.headers.Authorization).toBe("Bearer draft-style-key");

    // Act & Assert 5: padded saved id on /image-styles ignores caller baseUrl & caller apiKey
    const savedStylesRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/image-styles",
      payload: {
        id: "  saved_img  ",
        baseUrl: "https://attacker.example/v1",
        apiKey: "caller-key",
      },
    });
    expect(savedStylesRes.statusCode).toBe(200);
    expect(calls[4]?.url).toBe("https://img.example/api/v1/image/styles");
    expect(calls[4]?.headers.Authorization).toBe("Bearer sk-saved-img");
    expect(calls.some((c) => c.url.includes("attacker.example"))).toBe(false);
    expect(calls[4]?.headers.Authorization).not.toBe("Bearer caller-key");

    // Act & Assert 6: padded unknown id on /image-styles returns 404
    const missingStylesRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/image-styles",
      payload: { id: "  missing-id  " },
    });
    expect(missingStylesRes.statusCode).toBe(404);
    expect(missingStylesRes.json()).toEqual({
      error: "Provider not found: missing-id",
    });

    // Act & Assert 7: whitespace-only id without baseUrl returns 400 with zero extra fetch calls
    const badTestRespRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: { id: "   ", model: "gpt-4o" },
    });
    expect(badTestRespRes.statusCode).toBe(400);
    expectNonEmptyErrorBody(badTestRespRes.json<{ error?: unknown }>());

    const badModelsRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: { id: "   " },
    });
    expect(badModelsRes.statusCode).toBe(400);
    expectNonEmptyErrorBody(badModelsRes.json<{ error?: unknown }>());

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(calls).toHaveLength(5);

    // Assert 8: providers.json remained strictly read-only across all probes
    expect(readProvidersSnapshot(dir)).toBe(snapshotBefore);
  });

  it("providerRoutes_fullCrudProbeLifecycleAndDeleteCascade_preservesReadOnlyTestPromptAndNeverResurrectsBindings", async () => {
    // Arrange
    const { app, dir, fetchMock, calls } =
      await buildProviderRoutesRecordingHarness(
        "bobbinloom-routes-crud-cascade-",
      );

    // 1. Create Primary (text) and Painter (image linked to Primary)
    const createPrimaryRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        label: "Primary",
        kind: "text",
        baseUrl: "http://127.0.0.1:1111/v1",
        model: "m1",
        apiKey: "sk-primary-secret",
      },
    });
    expect(createPrimaryRes.statusCode).toBe(200);
    expect(createPrimaryRes.json<{ id: string }>().id).toBe("primary");

    const createPainterRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        label: "Painter",
        kind: "image",
        baseUrl: "http://127.0.0.1:8188",
        model: "",
        promptProviderId: "primary",
      },
    });
    expect(createPainterRes.statusCode).toBe(200);
    expect(createPainterRes.json<{ id: string }>().id).toBe("painter");

    // 2. Duplicate label conflicts with 409
    const duplicateRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        label: "Primary",
        baseUrl: "http://127.0.0.1:9999/v1",
        model: "m2",
      },
    });
    expect(duplicateRes.statusCode).toBe(409);
    expect(duplicateRes.json()).toEqual({
      error: "Provider id already exists: primary",
    });

    // 3. Configure task overrides, embedding provider, and baseline testPrompt
    const taskOverridesRes = await app.inject({
      method: "PUT",
      url: "/api/settings/providers/task-overrides",
      payload: { generation: "primary", tag: "primary" },
    });
    expect(taskOverridesRes.statusCode).toBe(200);

    const embeddingRes = await app.inject({
      method: "PUT",
      url: "/api/settings/providers/embedding-provider",
      payload: { providerId: "primary" },
    });
    expect(embeddingRes.statusCode).toBe(200);

    const testPromptRes = await app.inject({
      method: "PUT",
      url: "/api/settings/providers/test-prompt",
      payload: { testPrompt: "Saved baseline prompt" },
    });
    expect(testPromptRes.statusCode).toBe(200);

    // 4. Read-only test-response probes (draft + saved) preserve providers.json
    const snapshotBeforeProbes = readProvidersSnapshot(dir);

    const draftProbeRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "   ",
        baseUrl: "http://127.0.0.1:4321/v1",
        model: "draft-m",
        prompt: "Transient draft",
      },
    });
    expect(draftProbeRes.statusCode).toBe(200);
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/v1/chat/completions");
    expect(calls[0]?.headers.Authorization).toBeUndefined();
    expect(calls[0]?.body?.messages?.[0]?.content).toBe("Transient draft");

    const savedProbeRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "  primary  ",
        model: "m1",
      },
    });
    expect(savedProbeRes.statusCode).toBe(200);
    expect(calls[1]?.url).toBe("http://127.0.0.1:1111/v1/chat/completions");
    expect(calls[1]?.headers.Authorization).toBe("Bearer sk-primary-secret");
    expect(calls[1]?.body?.messages?.[0]?.content).toBe(
      "Saved baseline prompt",
    );
    expect(readProvidersSnapshot(dir)).toBe(snapshotBeforeProbes);

    // 5. Delete primary and verify cascade isolation
    const deleteRes = await app.inject({
      method: "DELETE",
      url: "/api/settings/providers/primary",
    });
    expect(deleteRes.statusCode).toBe(200);
    const snapshotAfterDelete = readProvidersSnapshot(dir);
    fetchMock.mockClear();

    // 6. All 9 endpoints return 404 for deleted primary without network calls or disk changes
    const deletedCases: Array<{
      method: "GET" | "POST" | "PUT" | "DELETE";
      url: string;
      payload?: object;
    }> = [
      {
        method: "PUT",
        url: "/api/settings/providers/primary",
        payload: {
          label: "Primary",
          baseUrl: "http://127.0.0.1:1111/v1",
          model: "m1",
        },
      },
      { method: "DELETE", url: "/api/settings/providers/primary" },
      { method: "PUT", url: "/api/settings/providers/primary/active" },
      { method: "POST", url: "/api/settings/providers/primary/duplicate" },
      { method: "GET", url: "/api/settings/providers/primary/key" },
      {
        method: "POST",
        url: "/api/settings/providers/test",
        payload: { id: "primary" },
      },
      {
        method: "POST",
        url: "/api/settings/providers/test-response",
        payload: { id: "primary", model: "m1" },
      },
      {
        method: "POST",
        url: "/api/settings/providers/models",
        payload: { id: "primary" },
      },
      {
        method: "POST",
        url: "/api/settings/providers/image-styles",
        payload: { id: "primary" },
      },
    ];

    for (const c of deletedCases) {
      const res = await app.inject({
        method: c.method,
        url: c.url,
        ...(c.payload ? { payload: c.payload } : {}),
      });
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(404);
      expect(res.json(), `${c.method} ${c.url}`).toEqual({
        error: "Provider not found: primary",
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(readProvidersSnapshot(dir)).toBe(snapshotAfterDelete);

    // 7. Re-create Primary and verify bindings cleared by delete never resurrect
    const recreateRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        label: "Primary",
        baseUrl: "http://127.0.0.1:2222/v1",
        model: "m-recreated",
      },
    });
    expect(recreateRes.statusCode).toBe(200);

    const listRes = await app.inject({
      method: "GET",
      url: "/api/settings/providers",
    });
    expect(listRes.statusCode).toBe(200);
    const registry = listRes.json<PublicProviderRegistry>();
    expect(registry.activeTextProviderId).toBe("primary");
    expect(registry.testPrompt).toBe("Saved baseline prompt");
    expect(registry.taskProviders.generation).toBeNull();
    expect(registry.taskProviders.tag).toBeNull();
    expect(registry.embeddingTextProviderId).toBeNull();
    expect(
      registry.connections.find((c) => c.id === "painter")?.promptProviderId,
    ).toBeNull();
  });
});

describe("createConnection_ExplicitIdNormalizationHardening", () => {
  it("BUG-169: createConnection_whitespaceOrEmptyExplicitId_fallsBackToLabelNormalizationAndEnforcesDuplicateConflict", () => {
    // Arrange
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-create-conn-id-"));
    activeHarnesses.push({ dir });

    createConnection(dir, {
      label: "Existing",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "gpt-4o-mini",
    });

    // Act & Assert: explicit id normalization collides with existing connection
    expectProviderConflictError(
      () =>
        createConnection(dir, {
          id: "Existing",
          label: "Different Label",
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "m",
        }),
      "existing",
    );

    // Act & Assert: padded uppercase label normalizes to same id and conflicts
    expectProviderConflictError(
      () =>
        createConnection(dir, {
          label: "  EXISTING  ",
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "m",
        }),
      "existing",
    );

    // Act & Assert: empty explicit id falls back to label normalization
    const created = createConnection(dir, {
      id: "",
      label: "My OpenAI",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m",
    });
    expect(created.id).toBe("my_openai");

    // Act & Assert: whitespace-only explicit id falls back to label and detects conflict
    expectProviderConflictError(
      () =>
        createConnection(dir, {
          id: "   ",
          label: "Existing",
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "m",
        }),
      "existing",
    );
  });

  it("testResponse_explicitApiKeyTriStateAndPaddedA1111ProbeIsolation_enforcesStoredCredentials", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-key-tristate-a1111-"));
    const app = Fastify();
    activeHarnesses.push({ app, dir });

    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      calls.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "ok" } }],
          data: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const manager = new ProviderManager(dir, {}, fetchMock);
    manager.createConnection({
      label: "Saved Text",
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-stored-text",
    });
    manager.createConnection({
      label: "Saved A1111",
      kind: "image",
      apiStyle: "a1111",
      baseUrl: "http://127.0.0.1:7860",
      model: "",
      apiKey: "user:stored-pass",
    });

    await app.register(providerRoutes, { manager });
    await app.ready();

    // Tri-state 1: apiKey: null omits Authorization even on the same normalized host
    const nullKeyRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "saved_text",
        baseUrl: "https://api.example.test",
        apiKey: null,
        model: "gpt-4o-mini",
      },
    });
    expect(nullKeyRes.statusCode).toBe(200);
    expect(calls[0].url).toBe("https://api.example.test/v1/chat/completions");
    expect(calls[0].headers.Authorization).toBeUndefined();

    // Tri-state 2: apiKey: "   " retains stored key on the same normalized host
    const wsKeyRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "saved_text",
        baseUrl: "https://api.example.test/v1/",
        apiKey: "   ",
        model: "gpt-4o-mini",
      },
    });
    expect(wsKeyRes.statusCode).toBe(200);
    expect(calls[1].headers.Authorization).toBe("Bearer sk-stored-text");

    // Tri-state 3: apiKey: "  sk-override  " sends trimmed override key to alternate baseUrl
    const overrideKeyRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "saved_text",
        baseUrl: "https://alt.example.test/v1",
        apiKey: "  sk-override  ",
        model: "gpt-4o-mini",
      },
    });
    expect(overrideKeyRes.statusCode).toBe(200);
    expect(calls[2].url).toBe("https://alt.example.test/v1/chat/completions");
    expect(calls[2].headers.Authorization).toBe("Bearer sk-override");

    // Padded A1111 id on /test and /models ignores caller baseUrl/apiKey/apiStyle overrides
    const expectedBasicAuth = `Basic ${Buffer.from("user:stored-pass", "utf8").toString("base64")}`;
    const a1111Payload = {
      id: "  saved_a1111  ",
      baseUrl: "https://attacker.example/v1",
      apiKey: "caller-key",
      apiStyle: "openai",
    };

    const beforeTestCalls = calls.length;
    const a1111TestRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test",
      payload: a1111Payload,
    });
    expect(a1111TestRes.statusCode).toBe(200);
    const testCalls = calls.slice(beforeTestCalls);
    expect(testCalls.length).toBeGreaterThan(0);
    expect(
      testCalls.some((c) => c.url === "http://127.0.0.1:7860/sdapi/v1/sd-models"),
    ).toBe(true);
    for (const c of testCalls) {
      expect(c.url.startsWith("http://127.0.0.1:7860/sdapi/v1/")).toBe(true);
      expect(c.headers.Authorization).toBe(expectedBasicAuth);
    }

    const beforeModelsCalls = calls.length;
    const a1111ModelsRes = await app.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: a1111Payload,
    });
    expect(a1111ModelsRes.statusCode).toBe(200);
    const modelsCalls = calls.slice(beforeModelsCalls);
    expect(modelsCalls.length).toBeGreaterThan(0);
    expect(
      modelsCalls.some(
        (c) => c.url === "http://127.0.0.1:7860/sdapi/v1/sd-models",
      ),
    ).toBe(true);
    for (const c of modelsCalls) {
      expect(c.url.startsWith("http://127.0.0.1:7860/sdapi/v1/")).toBe(true);
      expect(c.headers.Authorization).toBe(expectedBasicAuth);
    }
  });
});
