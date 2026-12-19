import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicProviderConnection } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import type { PublicProviderRegistry } from "../src/server/providerRegistry";
import { providerRoutes } from "../src/server/routes/providers";

type RawRegistryFile = {
  schemaVersion: number;
  activeTextProviderId: string;
  activeImageProviderId: string;
  connections: Array<Record<string, unknown>>;
};

const tempDirs: string[] = [];
const openApps = new Set<FastifyInstance>();

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-provider-persistence-"));
  tempDirs.push(dir);
  return dir;
}

function createModelsFetchMock() {
  return vi.fn(
    async (
      _input: unknown,
      _init?: { method?: string; headers?: Record<string, string> },
    ) =>
      new Response(JSON.stringify({ data: [{ id: "flux-dev" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
}

async function bootServer(
  dataDir: string,
  fetchImpl: typeof fetch,
): Promise<FastifyInstance> {
  const manager = new ProviderManager(dataDir, {}, fetchImpl);
  const app = Fastify({ logger: false });
  openApps.add(app);
  await app.register(providerRoutes, { manager });
  return app;
}

async function closeServer(app: FastifyInstance): Promise<void> {
  openApps.delete(app);
  await app.close();
}

function readRawRegistry(dataDir: string): RawRegistryFile {
  return JSON.parse(
    readFileSync(join(dataDir, "providers.json"), "utf8"),
  ) as RawRegistryFile;
}

afterEach(async () => {
  const appsToClose = [...openApps];
  openApps.clear();
  try {
    for (const app of appsToClose) {
      await app.close();
    }
  } finally {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("provider persistence round-trip", () => {
  it("persists Venice and A1111 connections, duplicates encrypted secrets server-side, clears seed and timeoutMs on PUT null, and survives cold restart", async () => {
    // Arrange
    const tempDir = createTempDir();
    const fetchMock = createModelsFetchMock();
    const app1 = await bootServer(tempDir, fetchMock as unknown as typeof fetch);

    // Act: create Venice and A1111 image connections
    const venicePayload = {
      kind: "image",
      apiStyle: "venice",
      label: "Venice Studio",
      baseUrl: "https://api.venice.ai/api/v1",
      model: "flux-dev",
      apiKey: "sk-venice-secret",
      aspectRatio: "3:2",
      stylePreset: "Anime",
      hideWatermark: true,
      variants: 2,
      seed: 4242,
    };
    const a1111Payload = {
      kind: "image",
      apiStyle: "a1111",
      label: "Local Forge",
      baseUrl: "http://127.0.0.1:7860/",
      model: "sdxl.safetensors",
      steps: 30,
      cfgScale: 7.5,
      sampler: "Euler a",
      scheduler: "Karras",
      timeoutMs: 90000,
      regionsEnabled: false,
      regionDirection: "Vertical",
    };

    const createVeniceRes = await app1.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: venicePayload,
    });
    expect(createVeniceRes.statusCode).toBe(200);
    const veniceImg = createVeniceRes.json() as PublicProviderConnection;
    expect(veniceImg.hasApiKey).toBe(true);
    expect(veniceImg.seed).toBe(4242);

    const createA1111Res = await app1.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: a1111Payload,
    });
    expect(createA1111Res.statusCode).toBe(200);
    const a1111Img = createA1111Res.json() as PublicProviderConnection;
    expect(a1111Img.baseUrl).toBe("http://127.0.0.1:7860");
    expect(a1111Img.timeoutMs).toBe(90000);

    // Act: duplicate venice_img server-side and verify copy + active slot
    const duplicateRes = await app1.inject({
      method: "POST",
      url: `/api/settings/providers/${veniceImg.id}/duplicate`,
    });
    expect(duplicateRes.statusCode).toBe(200);
    const copy = duplicateRes.json() as PublicProviderConnection;
    expect(copy.id).not.toBe(veniceImg.id);
    expect(copy.seed).toBe(4242);
    expect(copy.aspectRatio).toBe("3:2");
    expect(copy.stylePreset).toBe("Anime");
    expect(copy.hasApiKey).toBe(true);

    const beforeRestartListRes = await app1.inject({
      method: "GET",
      url: "/api/settings/providers",
    });
    expect(beforeRestartListRes.statusCode).toBe(200);
    const beforeRestartReg =
      beforeRestartListRes.json() as PublicProviderRegistry;
    expect(beforeRestartReg.activeImageProviderId).toBe(veniceImg.id);

    // Act: clear seed and timeoutMs via PUT null, preserving Venice apiKey
    const putVeniceRes = await app1.inject({
      method: "PUT",
      url: `/api/settings/providers/${veniceImg.id}`,
      payload: {
        kind: "image",
        apiStyle: "venice",
        label: "Venice Studio",
        baseUrl: "https://api.venice.ai/api/v1",
        model: "flux-dev",
        aspectRatio: "3:2",
        stylePreset: "Anime",
        hideWatermark: true,
        variants: 2,
        seed: null,
      },
    });
    expect(putVeniceRes.statusCode).toBe(200);
    const veniceUpdated = putVeniceRes.json() as PublicProviderConnection;
    expect(veniceUpdated.seed).toBeUndefined();
    expect(veniceUpdated.hasApiKey).toBe(true);

    const putA1111Res = await app1.inject({
      method: "PUT",
      url: `/api/settings/providers/${a1111Img.id}`,
      payload: {
        kind: "image",
        apiStyle: "a1111",
        label: "Local Forge",
        baseUrl: "http://127.0.0.1:7860/",
        model: "sdxl.safetensors",
        steps: 30,
        cfgScale: 7.5,
        sampler: "Euler a",
        scheduler: "Karras",
        timeoutMs: null,
        regionsEnabled: false,
        regionDirection: "Vertical",
      },
    });
    expect(putA1111Res.statusCode).toBe(200);
    const a1111Updated = putA1111Res.json() as PublicProviderConnection;
    expect(a1111Updated.timeoutMs).toBeUndefined();

    // Act: cold restart with fresh Fastify + ProviderManager reading disk
    await closeServer(app1);
    const fetchMock2 = createModelsFetchMock();
    const app2 = await bootServer(
      tempDir,
      fetchMock2 as unknown as typeof fetch,
    );

    const listRes = await app2.inject({
      method: "GET",
      url: "/api/settings/providers",
    });
    expect(listRes.statusCode).toBe(200);
    const regAfter = listRes.json() as PublicProviderRegistry;
    expect(regAfter.activeImageProviderId).toBe(veniceImg.id);

    const veniceAfter = regAfter.connections.find((c) => c.id === veniceImg.id);
    const a1111After = regAfter.connections.find((c) => c.id === a1111Img.id);
    const copyAfter = regAfter.connections.find((c) => c.id === copy.id);

    expect(veniceAfter).toBeDefined();
    expect(veniceAfter?.seed).toBeUndefined();
    expect(veniceAfter?.hasApiKey).toBe(true);

    expect(a1111After).toBeDefined();
    expect(a1111After?.timeoutMs).toBeUndefined();
    expect(a1111After?.baseUrl).toBe("http://127.0.0.1:7860");
    expect(a1111After?.regionsEnabled).toBe(false);
    expect(a1111After?.regionDirection).toBe("Vertical");

    expect(copyAfter).toBeDefined();
    expect(copyAfter?.seed).toBe(4242);
    expect(copyAfter?.hasApiKey).toBe(true);

    // Assert: raw providers.json on disk has no null tombstones and keys remain sealed
    const vaultKeyText = readFileSync(
      join(tempDir, ".providers-key"),
      "utf8",
    ).trim();
    expect(vaultKeyText.length).toBeGreaterThan(0);

    const rawDisk = readRawRegistry(tempDir);
    const rawVenice = rawDisk.connections.find((c) => c.id === veniceImg.id);
    const rawA1111 = rawDisk.connections.find((c) => c.id === a1111Img.id);
    const rawCopy = rawDisk.connections.find((c) => c.id === copy.id);

    expect(rawVenice).toBeDefined();
    if (rawVenice) {
      expect("seed" in rawVenice).toBe(false);
      expect(String(rawVenice.apiKey)).toMatch(/^enc:v1:/);
      expect(String(rawVenice.apiKey)).not.toContain("sk-venice-secret");
    }

    expect(rawA1111).toBeDefined();
    if (rawA1111) {
      expect("timeoutMs" in rawA1111).toBe(false);
    }

    expect(rawCopy).toBeDefined();
    if (rawCopy) {
      expect(String(rawCopy.apiKey)).toMatch(/^enc:v1:/);
      expect(String(rawCopy.apiKey)).not.toContain("sk-venice-secret");
    }

    // Act & Assert: probe models on duplicated copy decrypts key from .providers-key
    const modelsRes = await app2.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: { id: copy.id, type: "image" },
    });
    expect(modelsRes.statusCode).toBe(200);
    expect(modelsRes.json()).toMatchObject({ ok: true, models: ["flux-dev"] });
    expect(fetchMock2).toHaveBeenCalledTimes(1);
    expect(fetchMock2).toHaveBeenCalledWith(
      "https://api.venice.ai/api/v1/models?type=image",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer sk-venice-secret",
        }),
      }),
    );
  });

  it("BUG-188: clears optional image fields (aspectRatio, stylePreset, steps, cfgScale, sampler, scheduler) on PUT null instead of resurrecting prior saved values", async () => {
    // Arrange
    const tempDir = createTempDir();
    const fetchMock = createModelsFetchMock();
    const app1 = await bootServer(tempDir, fetchMock as unknown as typeof fetch);

    const createVeniceRes = await app1.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        kind: "image",
        apiStyle: "venice",
        label: "Venice Studio",
        baseUrl: "https://api.venice.ai/api/v1",
        model: "flux-dev",
        aspectRatio: "3:2",
        stylePreset: "Anime",
      },
    });
    expect(createVeniceRes.statusCode).toBe(200);
    const veniceImg = createVeniceRes.json() as PublicProviderConnection;
    expect(veniceImg.aspectRatio).toBe("3:2");
    expect(veniceImg.stylePreset).toBe("Anime");

    const createA1111Res = await app1.inject({
      method: "POST",
      url: "/api/settings/providers",
      payload: {
        kind: "image",
        apiStyle: "a1111",
        label: "Local Forge",
        baseUrl: "http://127.0.0.1:7860",
        model: "sdxl.safetensors",
        steps: 30,
        cfgScale: 7.5,
        sampler: "Euler a",
        scheduler: "Karras",
      },
    });
    expect(createA1111Res.statusCode).toBe(200);
    const a1111Img = createA1111Res.json() as PublicProviderConnection;
    expect(a1111Img.steps).toBe(30);
    expect(a1111Img.cfgScale).toBe(7.5);
    expect(a1111Img.sampler).toBe("Euler a");
    expect(a1111Img.scheduler).toBe("Karras");

    // Act: clear optional image fields via PUT null
    const putVeniceRes = await app1.inject({
      method: "PUT",
      url: `/api/settings/providers/${veniceImg.id}`,
      payload: {
        kind: "image",
        apiStyle: "venice",
        label: "Venice Studio",
        baseUrl: "https://api.venice.ai/api/v1",
        model: "flux-dev",
        aspectRatio: null,
        stylePreset: null,
      },
    });
    expect(putVeniceRes.statusCode).toBe(200);
    const veniceUpdated = putVeniceRes.json() as PublicProviderConnection;
    expect(veniceUpdated.aspectRatio).toBeUndefined();
    expect(veniceUpdated.stylePreset).toBeUndefined();

    const putA1111Res = await app1.inject({
      method: "PUT",
      url: `/api/settings/providers/${a1111Img.id}`,
      payload: {
        kind: "image",
        apiStyle: "a1111",
        label: "Local Forge",
        baseUrl: "http://127.0.0.1:7860",
        model: "sdxl.safetensors",
        steps: null,
        cfgScale: null,
        sampler: null,
        scheduler: null,
      },
    });
    expect(putA1111Res.statusCode).toBe(200);
    const a1111Updated = putA1111Res.json() as PublicProviderConnection;
    expect(a1111Updated.steps).toBeUndefined();
    expect(a1111Updated.cfgScale).toBeUndefined();
    expect(a1111Updated.sampler).toBeUndefined();
    expect(a1111Updated.scheduler).toBeUndefined();

    // Assert: cold restart preserves cleared state instead of resurrecting prior values
    await closeServer(app1);
    const fetchMock2 = createModelsFetchMock();
    const app2 = await bootServer(
      tempDir,
      fetchMock2 as unknown as typeof fetch,
    );

    const listRes = await app2.inject({
      method: "GET",
      url: "/api/settings/providers",
    });
    expect(listRes.statusCode).toBe(200);
    const regAfter = listRes.json() as PublicProviderRegistry;

    const veniceAfter = regAfter.connections.find((c) => c.id === veniceImg.id);
    const a1111After = regAfter.connections.find((c) => c.id === a1111Img.id);

    expect(veniceAfter).toBeDefined();
    expect(veniceAfter?.aspectRatio).toBeUndefined();
    expect(veniceAfter?.stylePreset).toBeUndefined();

    expect(a1111After).toBeDefined();
    expect(a1111After?.steps).toBeUndefined();
    expect(a1111After?.cfgScale).toBeUndefined();
    expect(a1111After?.sampler).toBeUndefined();
    expect(a1111After?.scheduler).toBeUndefined();
  });
});
