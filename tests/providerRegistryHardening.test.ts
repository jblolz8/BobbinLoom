import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskProviderOverrides } from "../src/schemas/settingsDefaults";
import { AI_TASK_KEYS } from "../src/schemas/settingsDefaults";
import { maskApiKey } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import type {
  ModelCapabilities as DirectModelCapabilities,
  ModelStepRange as DirectModelStepRange,
  ModelsProbeResult as DirectModelsProbeResult,
  ProviderModelCapabilities as DirectProviderModelCapabilities,
  StylesProbeResult as DirectStylesProbeResult,
  TestResponseProbeInput as DirectTestResponseProbeInput,
  TestResponseProbeResult as DirectTestResponseProbeResult,
} from "../src/server/providerProbes";
import * as providerProbes from "../src/server/providerProbes";
import type {
  ModelCapabilities as ReExportedModelCapabilities,
  ModelStepRange as ReExportedModelStepRange,
  ModelsProbeResult as ReExportedModelsProbeResult,
  ProviderModelCapabilities as ReExportedProviderModelCapabilities,
  StylesProbeResult as ReExportedStylesProbeResult,
  TestResponseProbeInput as ReExportedTestResponseProbeInput,
  TestResponseProbeResult as ReExportedTestResponseProbeResult,
} from "../src/server/providerRegistry";
import * as providerRegistry from "../src/server/providerRegistry";
import {
  createConnection,
  deleteConnection,
  duplicateConnection,
  fetchProviderModels,
  getRegistry,
  listConnections,
  setActiveConnection,
  setEmbeddingTextProvider,
  setTaskProviderOverrides,
  updateConnection,
} from "../src/server/providerRegistry";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-reg-hardening-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("provider registry hardening", () => {
  it("BUG-137: deleteConnection clears taskProviders, embeddingTextProviderId, and image promptProviderId references", () => {
    // Arrange
    const dir = createTempDir();
    const alpha = createConnection(dir, {
      label: "Alpha",
      baseUrl: "http://127.0.0.1:1111/v1",
      model: "alpha-model",
    });
    const writer = createConnection(dir, {
      label: "Writer",
      baseUrl: "http://127.0.0.1:2222/v1",
      model: "writer-model",
    });
    const painter = createConnection(dir, {
      label: "Painter",
      kind: "image",
      promptProviderId: "writer",
      baseUrl: "http://127.0.0.1:8188",
      model: "",
    });
    expect(alpha.id).toBe("alpha");
    expect(writer.id).toBe("writer");
    expect(painter.id).toBe("painter");

    const taskOverrides = Object.fromEntries(
      AI_TASK_KEYS.map((key) => [key, "writer"]),
    ) as TaskProviderOverrides;
    setTaskProviderOverrides(dir, taskOverrides);
    setEmbeddingTextProvider(dir, "writer", "text-embedding-3-small");

    // Act
    const afterDelete = deleteConnection(dir, "writer");
    const persistedAfterDelete = getRegistry(dir);

    // Assert
    for (const registry of [afterDelete, persistedAfterDelete]) {
      for (const key of AI_TASK_KEYS) {
        expect(registry.taskProviders[key]).toBeNull();
      }
      expect(registry.generationTextProviderId).toBeNull();
      expect(registry.chapterTextProviderId).toBeNull();
      expect(registry.characterTextProviderId).toBeNull();
      expect(registry.tagTextProviderId).toBeNull();
      expect(registry.embeddingTextProviderId).toBeNull();

      const remainingPainter = registry.connections.find(
        (c) => c.id === "painter",
      );
      expect(remainingPainter?.promptProviderId).toBeNull();
    }

    // Act: recreate a connection resolving to the same "writer" id
    const recreated = createConnection(dir, {
      label: "Writer",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "recreated",
    });
    expect(recreated.id).toBe("writer");

    // Assert: recreating "writer" must never re-bind cleared references
    const afterRecreate = getRegistry(dir);
    for (const key of AI_TASK_KEYS) {
      expect(afterRecreate.taskProviders[key]).toBeNull();
    }
    expect(new ProviderManager(dir, {}).getEmbeddingProvider()).toBeNull();
    expect(
      afterRecreate.connections.find((c) => c.id === "painter")
        ?.promptProviderId,
    ).toBeNull();
  });

  it("BUG-138: updateConnection with blank or whitespace apiKey preserves stored encrypted secret", () => {
    // Arrange
    const dir = createTempDir();
    const created = createConnection(dir, {
      label: "Prod",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m1",
      apiKey: "sk-live-9876",
    });
    const manager = new ProviderManager(dir, {});

    expect(created.id).toBe("prod");
    expect(created.hasApiKey).toBe(true);
    expect(created.apiKeyMasked).toBe("••••9876");
    expect(manager.getApiKey("prod")).toEqual({ apiKey: "sk-live-9876" });
    expect(readRawDiskConnection(dir, "prod").apiKey).toMatch(/^enc:v1:/);

    // Step A: empty string preserves stored encrypted secret
    const stepA = updateConnection(dir, "prod", {
      label: "Prod",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m2",
      apiKey: "",
    });
    expect(stepA.model).toBe("m2");
    expect(stepA.hasApiKey).toBe(true);
    expect(stepA.apiKeyMasked).toBe("••••9876");
    expect(manager.getApiKey("prod").apiKey).toBe("sk-live-9876");
    expect(readRawDiskConnection(dir, "prod").apiKey).toMatch(/^enc:v1:/);

    // Step B: whitespace-only string preserves stored encrypted secret
    const stepB = updateConnection(dir, "prod", {
      label: "Prod",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m3",
      apiKey: "   \t ",
    });
    expect(stepB.model).toBe("m3");
    expect(stepB.hasApiKey).toBe(true);
    expect(stepB.apiKeyMasked).toBe("••••9876");
    expect(manager.getApiKey("prod").apiKey).toBe("sk-live-9876");
    expect(readRawDiskConnection(dir, "prod").apiKey).toMatch(/^enc:v1:/);

    // Step C: padded replacement key trims and rotates secret
    const stepC = updateConnection(dir, "prod", {
      label: "Prod",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m3",
      apiKey: "  sk-rotated-4321  ",
    });
    expect(manager.getApiKey("prod").apiKey).toBe("sk-rotated-4321");
    expect(stepC.apiKeyMasked).toBe("••••4321");

    // Step D: explicit null clears secret from registry and disk
    const stepD = updateConnection(dir, "prod", {
      label: "Prod",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "m3",
      apiKey: null,
    });
    expect(stepD.hasApiKey).toBe(false);
    expect(stepD.apiKeyMasked).toBeNull();
    expect(manager.getApiKey("prod").apiKey).toBe("");
    expect("apiKey" in readRawDiskConnection(dir, "prod")).toBe(false);
  });

  it.each<[string | undefined, string | null]>([
    [undefined, null],
    ["", null],
    ["sk-secret-9999", "••••9999"],
  ])("maskApiKey_BaselineEmptyAndLongKeys (%j -> %j)", (input, expected) => {
    expect(maskApiKey(input)).toBe(expected);
  });

  it.each<[string | undefined, string | null]>([
    ["   ", null],
    ["x", "••••"],
    ["u:p", "••••"],
    ["1234", "••••"],
  ])(
    "BUG-139: maskApiKey hides short (<=4 char) secrets and returns null for whitespace-only keys (%j -> %j)",
    (input, expected) => {
      expect(maskApiKey(input)).toBe(expected);
    },
  );

  it("BUG-140: readRegistry salvage preserves activeImageProviderId and kind-switch clears activeTextProviderId", () => {
    // Arrange
    const dir = createTempDir();
    createConnection(dir, {
      label: "ds",
      baseUrl: "http://127.0.0.1:1111/v1",
      model: "m1",
    });
    createConnection(dir, {
      label: "img_a",
      kind: "image",
      baseUrl: "http://127.0.0.1:8188",
      model: "",
    });
    createConnection(dir, {
      label: "img_b",
      kind: "image",
      baseUrl: "http://127.0.0.1:8188",
      model: "",
    });
    setActiveConnection(dir, "img_b");

    // Corrupt providers.json while keeping active slots intact
    const registryFilePath = join(dir, "providers.json");
    const rawDisk = JSON.parse(readFileSync(registryFilePath, "utf8")) as {
      activeTextProviderId: string;
      activeImageProviderId: string;
      connections: unknown[];
    };
    rawDisk.connections.push({ id: "bad", label: "Bad", baseUrl: 42 });
    writeFileSync(registryFilePath, JSON.stringify(rawDisk, null, 2), "utf8");

    // Act
    const listed = listConnections(dir);
    const manager = new ProviderManager(dir, {});

    // Assert: salvage keeps valid rows, backup, and both active slots
    expect(listed.warnings).toHaveLength(1);
    expect(existsSync(join(dir, "providers.json.bak"))).toBe(true);
    expect(listed.connections.map((c) => c.id)).toEqual([
      "ds",
      "img_a",
      "img_b",
    ]);
    expect(listed.activeTextProviderId).toBe("ds");
    expect(listed.activeImageProviderId).toBe("img_b");
    expect(manager.imageConnection()?.id).toBe("img_b");

    // Act: switch "ds" from text to image
    updateConnection(dir, "ds", {
      label: "ds",
      baseUrl: "http://127.0.0.1:8188",
      model: "",
      kind: "image",
      apiStyle: "openai",
    });

    // Assert: activeTextProviderId must not point to an image connection
    expect(getRegistry(dir).activeTextProviderId).toBe("");
    expect(manager.textConnection()).toBeNull();

    // Act: create a new text connection
    const backupText = createConnection(dir, {
      label: "backup_text",
      baseUrl: "http://127.0.0.1:3333/v1",
      model: "m-backup",
    });
    expect(backupText.id).toBe("backup_text");

    // Assert: new text connection activates text slot without disturbing image slot
    const afterBackup = getRegistry(dir);
    expect(afterBackup.activeTextProviderId).toBe("backup_text");
    expect(afterBackup.activeImageProviderId).toBe("img_b");
  });

  it("fetchProviderModels_500CatalogAndCollectStringsDepthBoundary_OrderIndependent", async () => {
    // Arrange
    const rand = mulberry32(42);
    const primaryEntries: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 500; i += 1) {
      const id = `model-${String(i).padStart(3, "0")}`;
      if (i === 0) {
        primaryEntries.push({
          id,
          context_length: 8192.6,
          top_provider: { max_completion_tokens: 4096.4 },
          model_spec: {
            constraints: {
              resolution: { group: { sub: ["1024x1024"] } },
            },
          },
        });
      } else if (i === 1) {
        primaryEntries.push({
          id,
          model_spec: {
            constraints: {
              resolution: { group: { sub: { tooDeep: ["4096x4096"] } } },
            },
          },
        });
      } else if (i === 2) {
        primaryEntries.push({
          id,
          context_length: 0,
          max_completion_tokens: -1,
        });
      } else {
        primaryEntries.push({
          id,
          context_length: 4096 + Math.floor(rand() * 128) * 1024,
          max_completion_tokens: 1024 + Math.floor(rand() * 16) * 512,
        });
      }
    }

    // Append duplicates for entries that already carry primary capabilities (model-000, model-003..model-011)
    // so first-mention-wins is verified without clobbering the intentionally empty model-001/model-002 probes.
    const duplicateIds = [0, ...Array.from({ length: 9 }, (_, i) => i + 3)];
    const duplicateEntries = duplicateIds.map((i) => ({
      id: `model-${String(i).padStart(3, "0")}`,
      context_length: 999999,
    }));
    const shuffledEntries = shuffleWithSeed(primaryEntries, 8080);

    // Act
    const startedAt = performance.now();
    const resA = await fetchProviderModels(
      { baseUrl: "http://127.0.0.1:1234/v1" },
      jsonStubFetch({ data: [...primaryEntries, ...duplicateEntries] }),
    );
    const resB = await fetchProviderModels(
      { baseUrl: "http://127.0.0.1:1234/v1" },
      jsonStubFetch({ data: shuffledEntries }),
    );
    const elapsedMs = performance.now() - startedAt;

    // Assert
    expect(resA.ok).toBe(true);
    expect(resA.models).toHaveLength(500);
    expect(resA.modelSpecs["model-000"]?.contextLength).toBe(8193);
    expect(resA.modelSpecs["model-000"]?.maxCompletionTokens).toBe(4096);
    expect(resA.modelSpecs["model-000"]?.resolutions).toEqual(["1024x1024"]);
    expect(resA.modelSpecs["model-001"]).toBeUndefined();
    expect(resA.modelSpecs["model-002"]).toBeUndefined();
    expect(resB.models).toEqual(resA.models);
    expect(resB.modelSpecs).toEqual(resA.modelSpecs);
    expect(elapsedMs).toBeLessThan(1000);

    // Also cover null / "NaN" / 0 / -5 in serialized JSON payloads
    const nonPositiveRes = await fetchProviderModels(
      { baseUrl: "http://127.0.0.1:1234/v1" },
      jsonStubFetch({
        data: [
          { id: "m-null", context_length: null, max_completion_tokens: null },
          { id: "m-nan", context_length: "NaN", max_completion_tokens: "NaN" },
          { id: "m-zero", context_length: 0, max_completion_tokens: 0 },
          { id: "m-neg", context_length: -5, max_completion_tokens: -5 },
        ],
      }),
    );
    expect(nonPositiveRes.ok).toBe(true);
    expect(nonPositiveRes.models).toEqual([
      "m-nan",
      "m-neg",
      "m-null",
      "m-zero",
    ]);
    expect(nonPositiveRes.modelSpecs).toEqual({});
  });

  it("DEC-002: providerRegistry and ProviderManager attach statusCode 404/409 while preserving Error messages", async () => {
    const dir = createTempDir();
    createConnection(dir, {
      label: "Primary",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "gpt-4o-mini",
    });

    const expectStatusError = (
      fn: () => unknown,
      statusCode: 404 | 409,
      messagePattern: RegExp,
    ) => {
      let caught: unknown;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toMatch(messagePattern);
      expect((caught as Error & { statusCode?: number }).statusCode).toBe(
        statusCode,
      );
    };

    const expectAsyncStatusError = async (
      fn: () => Promise<unknown>,
      statusCode: 404 | 409,
      messagePattern: RegExp,
    ) => {
      let caught: unknown;
      try {
        await fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toMatch(messagePattern);
      expect((caught as Error & { statusCode?: number }).statusCode).toBe(
        statusCode,
      );
    };

    expectStatusError(
      () =>
        createConnection(dir, {
          label: "Primary",
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "gpt-4o-mini",
        }),
      409,
      /^Provider id already exists: primary$/,
    );

    const manager = new ProviderManager(dir, {});
    expectStatusError(
      () =>
        updateConnection(dir, "missing", {
          label: "Missing",
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "m",
        }),
      404,
      /^Provider not found: missing$/,
    );
    expectStatusError(
      () => duplicateConnection(dir, "missing"),
      404,
      /^Provider not found: missing$/,
    );
    expectStatusError(
      () => deleteConnection(dir, "missing"),
      404,
      /^Provider not found: missing$/,
    );
    expectStatusError(
      () => setActiveConnection(dir, "missing"),
      404,
      /^Provider not found: missing$/,
    );
    expectStatusError(
      () => manager.getApiKey("missing"),
      404,
      /^Provider not found: missing$/,
    );
    await expectAsyncStatusError(
      () => manager.testConnection({ id: "missing" }),
      404,
      /^Provider not found: missing$/,
    );
    await expectAsyncStatusError(
      () => manager.testResponse({ id: "missing", model: "m" }),
      404,
      /^Provider not found: missing$/,
    );
    await expectAsyncStatusError(
      () => manager.fetchModels({ id: "missing" }),
      404,
      /^Provider not found: missing$/,
    );
    await expectAsyncStatusError(
      () => manager.fetchImageStyles({ id: "missing" }),
      404,
      /^Provider not found: missing$/,
    );
  });

  it("DEC-003: direct providerProbes exports match providerRegistry barrel re-exports in identity, behavior, and types", async () => {
    expect(providerRegistry.A1111_API_MISSING_HINT).toBe(
      providerProbes.A1111_API_MISSING_HINT,
    );
    expect(providerRegistry.testProviderConnection).toBe(
      providerProbes.testProviderConnection,
    );
    expect(providerRegistry.testProviderResponse).toBe(
      providerProbes.testProviderResponse,
    );
    expect(providerRegistry.fetchProviderModels).toBe(
      providerProbes.fetchProviderModels,
    );
    expect(providerRegistry.fetchProviderImageStyles).toBe(
      providerProbes.fetchProviderImageStyles,
    );

    // Type-level bidirectional parity between direct and barrel type exports
    const steps: DirectModelStepRange = { default: 20, max: 50 };
    const reSteps: ReExportedModelStepRange = steps;
    const caps: DirectModelCapabilities = {
      steps: reSteps,
      contextLength: 8192,
    };
    const reCaps: ReExportedModelCapabilities = caps;
    const map: DirectProviderModelCapabilities = { "model-a": reCaps };
    const reMap: ReExportedProviderModelCapabilities = map;
    expect(reMap["model-a"].contextLength).toBe(8192);

    const modelsFetch = jsonStubFetch({
      data: [{ id: "alpha", context_length: 16384 }],
    });
    const directModels: DirectModelsProbeResult =
      await providerProbes.fetchProviderModels(
        { baseUrl: "http://127.0.0.1:1234" },
        modelsFetch,
      );
    const barrelModels: ReExportedModelsProbeResult =
      await providerRegistry.fetchProviderModels(
        { baseUrl: "http://127.0.0.1:1234" },
        modelsFetch,
      );
    expect(directModels.ok).toBe(true);
    expect(directModels.models).toEqual(["alpha"]);
    expect(directModels.modelSpecs).toEqual({
      alpha: { contextLength: 16384 },
    });
    expect(barrelModels.models).toEqual(directModels.models);
    expect(barrelModels.modelSpecs).toEqual(directModels.modelSpecs);

    const connResult = await providerProbes.testProviderConnection(
      { baseUrl: "http://127.0.0.1:1234" },
      modelsFetch,
    );
    expect(connResult.ok).toBe(true);
    expect("models" in connResult).toBe(false);

    const responseInput: DirectTestResponseProbeInput = {
      baseUrl: "http://127.0.0.1:1234",
      model: "alpha",
    };
    const reResponseInput: ReExportedTestResponseProbeInput = responseInput;
    const responseFetch = jsonStubFetch({
      model: "alpha",
      choices: [{ message: { content: "Pong" } }],
    });
    const directResp: DirectTestResponseProbeResult =
      await providerProbes.testProviderResponse(reResponseInput, responseFetch);
    const barrelResp: ReExportedTestResponseProbeResult =
      await providerRegistry.testProviderResponse(responseInput, responseFetch);
    expect(directResp.ok).toBe(true);
    expect(directResp.reply).toBe("Pong");
    expect(barrelResp.reply).toBe(directResp.reply);

    const stylesFetch = jsonStubFetch({ data: ["Anime", "Cinematic"] });
    const directStyles: DirectStylesProbeResult =
      await providerProbes.fetchProviderImageStyles(
        { baseUrl: "http://127.0.0.1:1234" },
        stylesFetch,
      );
    const barrelStyles: ReExportedStylesProbeResult =
      await providerRegistry.fetchProviderImageStyles(
        { baseUrl: "http://127.0.0.1:1234" },
        stylesFetch,
      );
    expect(directStyles.ok).toBe(true);
    expect(directStyles.styles).toEqual(["Anime", "Cinematic"]);
    expect(barrelStyles.styles).toEqual(directStyles.styles);
  });

  it("DEC-003: enforces acyclic providerProbes extraction and client type-only boundary", () => {
    const probesSrc = readFileSync(
      join(process.cwd(), "src", "server", "providerProbes.ts"),
      "utf8",
    );
    const registrySrc = readFileSync(
      join(process.cwd(), "src", "server", "providerRegistry.ts"),
      "utf8",
    );
    const managerSrc = readFileSync(
      join(process.cwd(), "src", "server", "providerManager.ts"),
      "utf8",
    );
    const clientProvidersSrc = readFileSync(
      join(process.cwd(), "src", "client", "api", "providers.ts"),
      "utf8",
    );

    // providerProbes.ts must have zero imports from providerRegistry
    expect(probesSrc).not.toMatch(/from\s+["']\.\/providerRegistry["']/);

    // providerRegistry.ts must not retain probe-only imports
    const registryImports = (
      registrySrc.match(/^import[\s\S]*?from\s+["'][^"']+["'];/gm) ?? []
    ).join("\n");
    expect(registryImports).not.toContain("./httpAuth");
    expect(registryImports).not.toContain("./imageProvider/shared");
    expect(registryImports).not.toContain("./provider/patchParser");
    expect(registryImports).not.toContain("buildTextSamplingParams");
    expect(registryImports).not.toContain("normalizeBaseUrl");
    expect(registryImports).not.toContain("DEFAULT_PROVIDER_TEST_PROMPT");
    expect(registryImports).not.toContain("resolveTextProviderSource");

    // providerManager.ts imports probes directly from ./providerProbes
    expect(managerSrc).toMatch(/from\s+["']\.\/providerProbes["']/);

    // src/client/api/providers.ts points type-only capability imports to providerProbes
    expect(clientProvidersSrc).not.toContain("../../server/providerRegistry");
    expect(clientProvidersSrc).toMatch(
      /import type\s+\{[^}]*ProviderModelCapabilities[^}]*\}\s+from\s+["']\.\.\/\.\.\/server\/providerProbes["']/,
    );
    expect(clientProvidersSrc).toMatch(
      /export type\s+\{[^}]*ModelCapabilities[^}]*\}\s+from\s+["']\.\.\/\.\.\/server\/providerProbes["']/,
    );
    // Zero non-type server imports in client/api/providers.ts
    expect(clientProvidersSrc).not.toMatch(
      /^\s*import\s+(?!type\b).*from\s+["'][^"']*server\//m,
    );
  });
});

function readRawDiskConnection(
  dir: string,
  id: string,
): Record<string, unknown> {
  const parsed = JSON.parse(
    readFileSync(join(dir, "providers.json"), "utf8"),
  ) as { connections: Array<Record<string, unknown>> };
  const row = parsed.connections.find((c) => c.id === id);
  expect(row).toBeDefined();
  return row as Record<string, unknown>;
}

function jsonStubFetch(payload: unknown): typeof fetch {
  const body = JSON.stringify(payload);
  return (async () =>
    new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  const nextRand = mulberry32(seed);
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}
