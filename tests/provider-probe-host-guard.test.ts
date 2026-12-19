import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderRegistry } from "../src/client/api";
import {
  AI_TASK_OVERRIDE_DESCRIPTORS,
  getTaskOverrideId,
} from "../src/client/components/settings/providers/providerOverrideDescriptors";
import {
  IMAGE_API_STYLE_IDS,
  IMAGE_DIALECTS,
  IMAGE_DIALECT_LIST,
  type ImageApiStyle,
  isImageFeatureSupported,
  resolveImageDialect,
} from "../src/schemas/imageDialects";
import { TaskProvidersSchema } from "../src/schemas/settings";
import { AI_TASK_KEYS } from "../src/schemas/settingsDefaults";
import { ProviderManager } from "../src/server/providerManager";
import {
  deleteConnection,
  duplicateConnection,
  getRegistry,
  setEmbeddingTextProvider,
  setTaskProviderOverrides,
} from "../src/server/providerRegistry";
import { providerRoutes } from "../src/server/routes/providers";

const activeHarnesses: Array<{ app?: FastifyInstance; dir: string }> = [];

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (!h) continue;
    try {
      await h.app?.close();
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  }
});

describe("Layer-0 IMAGE_DIALECTS (zod-free)", () => {
  it("imports zero runtime zod so the browser bundle stays zod-free", () => {
    const src = readFileSync(
      join(process.cwd(), "src", "schemas", "imageDialects.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/from\s+["']zod["']/);
    expect(IMAGE_API_STYLE_IDS).toEqual(["openai", "venice", "a1111"]);
    expect(IMAGE_DIALECT_LIST.map((d) => d.id)).toEqual([
      "openai",
      "venice",
      "a1111",
    ]);
  });

  it("gates dialect features strictly so openai hides aspectRatio, variants, and seed", () => {
    expect(isImageFeatureSupported("openai", "aspectRatio")).toBe(false);
    expect(isImageFeatureSupported("openai", "variants")).toBe(false);
    expect(isImageFeatureSupported("openai", "seed")).toBe(false);
    expect(isImageFeatureSupported("openai", "stylePreset")).toBe(false);
    expect(isImageFeatureSupported("openai", "hideWatermark")).toBe(false);
    expect(isImageFeatureSupported("openai", "safeMode")).toBe(true);
    expect(isImageFeatureSupported("openai", "stepsCfg")).toBe(false);
    expect(isImageFeatureSupported("openai", "samplerScheduler")).toBe(false);
    expect(isImageFeatureSupported("openai", "timeout")).toBe(false);
    expect(isImageFeatureSupported("openai", "regions")).toBe(false);

    expect(isImageFeatureSupported("venice", "aspectRatio")).toBe(true);
    expect(isImageFeatureSupported("venice", "variants")).toBe(true);
    expect(isImageFeatureSupported("venice", "seed")).toBe(true);
    expect(isImageFeatureSupported("venice", "stylePreset")).toBe(true);
    expect(isImageFeatureSupported("venice", "hideWatermark")).toBe(true);
    expect(isImageFeatureSupported("venice", "safeMode")).toBe(true);
    expect(isImageFeatureSupported("venice", "regions")).toBe(false);

    expect(isImageFeatureSupported("a1111", "aspectRatio")).toBe(false);
    expect(isImageFeatureSupported("a1111", "variants")).toBe(true);
    expect(isImageFeatureSupported("a1111", "seed")).toBe(true);
    expect(isImageFeatureSupported("a1111", "stylePreset")).toBe(false);
    expect(isImageFeatureSupported("a1111", "hideWatermark")).toBe(false);
    expect(isImageFeatureSupported("a1111", "safeMode")).toBe(false);
    expect(isImageFeatureSupported("a1111", "stepsCfg")).toBe(true);
    expect(isImageFeatureSupported("a1111", "samplerScheduler")).toBe(true);
    expect(isImageFeatureSupported("a1111", "timeout")).toBe(true);
    expect(isImageFeatureSupported("a1111", "regions")).toBe(true);

    expect(resolveImageDialect(undefined)).toBe("openai");
    expect(resolveImageDialect(null)).toBe("openai");
    expect(resolveImageDialect("venice")).toBe("venice");
    expect(IMAGE_DIALECTS.a1111.modelLabel).toBe("Checkpoint");
  });
});

async function buildHarness() {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-probe-guard-"));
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
        data: [{ id: "m1" }],
        choices: [{ message: { content: "ok" } }],
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  });

  const manager = new ProviderManager(dir, {}, fetchMock);
  manager.createConnection({
    label: "Prod",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
    apiKey: "sk-vault-secret",
  });

  await app.register(providerRoutes, { manager });
  await app.ready();

  return { app, manager, calls };
}

describe("Unified ProviderManager.resolveProbeTarget secret isolation & host guard", () => {
  it("enforces same-host secret guard on /test-response and pins saved id strictly on /test and /models", async () => {
    const { app, calls } = await buildHarness();

    // 1. Cross-host override on /test-response must NEVER forward saved secret
    const crossResp = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "prod",
        baseUrl: "https://attacker.example/v1",
        model: "gpt-4o",
      },
    });
    expect(crossResp.statusCode).toBe(200);
    expect(calls[0]?.url).toBe("https://attacker.example/v1/chat/completions");
    expect(calls[0]?.headers.Authorization).toBeUndefined();

    // 2. Same normalized host on /test-response reuses saved secret server-side
    const sameResp = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "prod",
        baseUrl: "https://api.openai.com",
        model: "gpt-4o",
      },
    });
    expect(sameResp.statusCode).toBe(200);
    expect(calls[1]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(calls[1]?.headers.Authorization).toBe("Bearer sk-vault-secret");

    // 3. Explicit apiKey: null suppresses saved secret even on same host
    const clearedResp = await app.inject({
      method: "POST",
      url: "/api/settings/providers/test-response",
      payload: {
        id: "prod",
        baseUrl: "https://api.openai.com/v1",
        apiKey: null,
        model: "gpt-4o",
      },
    });
    expect(clearedResp.statusCode).toBe(200);
    expect(calls[2]?.headers.Authorization).toBeUndefined();

    // 4. Saved id on /models pins strictly to saved host (never leaks to attacker host)
    const pinnedModels = await app.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: {
        id: "prod",
        baseUrl: "https://attacker.example/v1",
      },
    });
    expect(pinnedModels.statusCode).toBe(200);
    expect(calls[3]?.url).toBe("https://api.openai.com/v1/models");
    expect(calls[3]?.headers.Authorization).toBe("Bearer sk-vault-secret");

    // 5. Draft probe with apiKey: null omits auth cleanly on /models
    const draftClearedModels = await app.inject({
      method: "POST",
      url: "/api/settings/providers/models",
      payload: {
        baseUrl: "https://other.example/v1",
        apiKey: null,
      },
    });
    expect(draftClearedModels.statusCode).toBe(200);
    expect(calls[4]?.url).toBe("https://other.example/v1/models");
    expect(calls[4]?.headers.Authorization).toBeUndefined();
  });
});

describe("AI_TASK_OVERRIDE_DESCRIPTORS_MatchesAiTaskKeysAndTaskProvidersSchema_ExactParity", () => {
  it("keeps descriptor keys, schema shape, and getTaskOverrideId legacy fallback semantics in exact parity", () => {
    expect(AI_TASK_OVERRIDE_DESCRIPTORS).toHaveLength(AI_TASK_KEYS.length);
    expect(new Set(AI_TASK_OVERRIDE_DESCRIPTORS.map((d) => d.key))).toEqual(
      new Set(AI_TASK_KEYS),
    );

    for (const descriptor of AI_TASK_OVERRIDE_DESCRIPTORS) {
      expect(descriptor.label.trim().length).toBeGreaterThan(0);
      expect(descriptor.ariaLabel.trim().length).toBeGreaterThan(0);
      expect(descriptor.badgeLabel.trim().length).toBeGreaterThan(0);
      expect(descriptor.badgeTitle.trim().length).toBeGreaterThan(0);
    }

    expect(new Set(Object.keys(TaskProvidersSchema.shape))).toEqual(
      new Set(AI_TASK_KEYS),
    );
    const fullPayload = Object.fromEntries(
      AI_TASK_KEYS.map((key) => [key, "conn_1"]),
    );
    expect(TaskProvidersSchema.safeParse(fullPayload).success).toBe(true);

    const baseReg: ProviderRegistry = {
      activeTextProviderId: "",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    };

    expect(getTaskOverrideId(null, "generation")).toBe("");
    expect(getTaskOverrideId(undefined, "tag")).toBe("");
    expect(
      getTaskOverrideId(
        {
          ...baseReg,
          taskProviders: { generation: null },
          generationTextProviderId: "legacy_gen",
        },
        "generation",
      ),
    ).toBe("");
    expect(
      getTaskOverrideId(
        {
          ...baseReg,
          taskProviders: {},
          generationTextProviderId: "legacy_gen",
        },
        "generation",
      ),
    ).toBe("legacy_gen");
    expect(
      getTaskOverrideId(
        {
          ...baseReg,
          taskProviders: { brainstorm: "conn_b" },
        },
        "brainstorm",
      ),
    ).toBe("conn_b");
  });
});

describe("resolveProbeTarget_AdversarialUrlSpoofsAndImageDialectPrototypeKeys_EnforcesStrictHostIsolation", () => {
  it.each([
    {
      label: "scheme downgrade",
      baseUrl: "http://api.openai.com/v1",
      expectedStatus: 200,
      expectedAuth: undefined as string | undefined,
      expectedUrl: undefined as string | undefined,
      expectedCalls: 1,
    },
    {
      label: "suffix domain lookalike",
      baseUrl: "https://api.openai.com.evil.test/v1",
      expectedStatus: 200,
      expectedAuth: undefined,
      expectedUrl: undefined,
      expectedCalls: 1,
    },
    {
      label: "@ userinfo authority spoof",
      baseUrl: "https://api.openai.com@evil.test/v1",
      expectedStatus: 200,
      expectedAuth: undefined,
      expectedUrl: undefined,
      expectedCalls: 1,
    },
    {
      label: "port mismatch",
      baseUrl: "https://api.openai.com:8443/v1",
      expectedStatus: 200,
      expectedAuth: undefined,
      expectedUrl: undefined,
      expectedCalls: 1,
    },
    {
      label: "query-string suffix",
      baseUrl: "https://api.openai.com/v1?redirect=evil",
      expectedStatus: 200,
      expectedAuth: undefined,
      expectedUrl: undefined,
      expectedCalls: 1,
    },
    {
      label: "same-host trailing slashes",
      baseUrl: "https://api.openai.com/v1///",
      expectedStatus: 200,
      expectedAuth: "Bearer sk-vault-secret",
      expectedUrl: "https://api.openai.com/v1/chat/completions",
      expectedCalls: 1,
    },
    {
      label: "same-host whitespace without /v1",
      baseUrl: "  https://api.openai.com  ",
      expectedStatus: 200,
      expectedAuth: "Bearer sk-vault-secret",
      expectedUrl: "https://api.openai.com/v1/chat/completions",
      expectedCalls: 1,
    },
    {
      label: "invalid whitespace-only baseUrl",
      baseUrl: "   ",
      expectedStatus: 400,
      expectedAuth: undefined,
      expectedUrl: undefined,
      expectedCalls: 0,
    },
  ])(
    "enforces strict host isolation for $label",
    async ({
      baseUrl,
      expectedStatus,
      expectedAuth,
      expectedUrl,
      expectedCalls,
    }) => {
      const { app, calls } = await buildHarness();
      const res = await app.inject({
        method: "POST",
        url: "/api/settings/providers/test-response",
        payload: {
          id: "prod",
          model: "gpt-4o",
          baseUrl,
        },
      });

      expect(res.statusCode).toBe(expectedStatus);
      expect(calls).toHaveLength(expectedCalls);
      if (expectedCalls > 0) {
        expect(calls[0]?.headers.Authorization).toBe(expectedAuth);
        if (expectedUrl !== undefined) {
          expect(calls[0]?.url).toBe(expectedUrl);
        }
      }
    },
  );

  it("handles prototype-chain and unknown ImageApiStyle values safely without throwing", () => {
    for (const input of [
      "toString",
      "constructor",
      "__proto__",
      "",
      "comfyui",
    ]) {
      expect(resolveImageDialect(input as ImageApiStyle)).toBe("openai");
      expect(isImageFeatureSupported(input as ImageApiStyle, "safeMode")).toBe(
        true,
      );
      expect(
        isImageFeatureSupported(input as ImageApiStyle, "aspectRatio"),
      ).toBe(false);
    }
  });
});

describe("ProviderRegistryAndManager_64ConnectionDuplicateCascadeAnd200ProbeHostGuardSweep_MaintainsIsolation", () => {
  it("preserves cascade integrity across 64 connections, 25 duplicates, and 200 seeded host-guard probes", async () => {
    // Part 1: 64-connection seed, 25x duplicate cascade, and delete cascade in one temp dir
    const cascadeDir = mkdtempSync(join(tmpdir(), "bobbinloom-scale-cascade-"));
    activeHarnesses.push({ dir: cascadeDir });
    const cascadeManager = new ProviderManager(cascadeDir, {});

    const hubA = cascadeManager.createConnection({
      label: "Hub A",
      kind: "text",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      apiKey: "sk-hub-a",
    });
    const hubB = cascadeManager.createConnection({
      label: "Hub B",
      kind: "text",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      apiKey: "sk-hub-b",
    });
    expect(hubA.id).toBeTruthy();
    expect(hubB.id).toBeTruthy();
    expect(hubA.id).not.toBe(hubB.id);

    for (let i = 0; i < 30; i += 1) {
      cascadeManager.createConnection({
        label: `Text Worker ${i}`,
        kind: "text",
        baseUrl: `https://text-${i}.example/v1`,
        model: "gpt-4o-mini",
      });
    }

    const imageStyles: readonly ImageApiStyle[] = ["openai", "venice", "a1111"];
    const hubAImageIds: string[] = [];
    const hubBImageIds: string[] = [];
    for (let i = 0; i < 32; i += 1) {
      const apiStyle = imageStyles[i % imageStyles.length];
      const baseUrl =
        apiStyle === "a1111"
          ? "http://127.0.0.1:7860"
          : apiStyle === "venice"
            ? "https://api.venice.ai/api/v1"
            : "https://img.example/v1";
      const targetHubId = i < 16 ? hubA.id : hubB.id;
      const created = cascadeManager.createConnection({
        label: `Image Worker ${i}`,
        kind: "image",
        apiStyle,
        baseUrl,
        model: apiStyle === "a1111" ? "" : "flux-dev",
        promptProviderId: targetHubId,
      });
      if (i < 16) {
        hubAImageIds.push(created.id);
      } else {
        hubBImageIds.push(created.id);
      }
    }

    const taskPatch = Object.fromEntries(
      AI_TASK_KEYS.map((key) => [key, hubA.id]),
    ) as Partial<Record<(typeof AI_TASK_KEYS)[number], string | null>>;
    setTaskProviderOverrides(cascadeDir, taskPatch);
    setEmbeddingTextProvider(cascadeDir, hubA.id);

    const copyIds: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const dup = duplicateConnection(cascadeDir, hubA.id);
      const expectedId =
        i === 0 ? `${hubA.id}_copy` : `${hubA.id}_copy_${i + 1}`;
      expect(dup.id).toBe(expectedId);
      expect(dup.hasApiKey).toBe(true);
      copyIds.push(dup.id);
    }
    expect(new Set(copyIds).size).toBe(25);

    const afterDelete = deleteConnection(cascadeDir, hubA.id);
    const persisted = getRegistry(cascadeDir);
    expect(persisted.connections).toHaveLength(88);

    for (const key of AI_TASK_KEYS) {
      expect(afterDelete.taskProviders?.[key]).toBeNull();
      expect(persisted.taskProviders[key]).toBeNull();
    }
    expect(afterDelete.embeddingTextProviderId).toBeNull();
    expect(persisted.embeddingTextProviderId).toBeNull();

    for (const imgId of hubAImageIds) {
      const pub = afterDelete.connections.find((c) => c.id === imgId);
      const raw = persisted.connections.find((c) => c.id === imgId);
      expect(pub?.promptProviderId).toBeNull();
      expect(raw?.promptProviderId).toBeNull();
    }
    for (const imgId of hubBImageIds) {
      const pub = afterDelete.connections.find((c) => c.id === imgId);
      const raw = persisted.connections.find((c) => c.id === imgId);
      expect(pub?.promptProviderId).toBe(hubB.id);
      expect(raw?.promptProviderId).toBe(hubB.id);
    }

    // Part 2: Seeded (seed = 4242 LCG) 200-case sweep over testConnection, fetchModels, testResponse
    const sweepDir = mkdtempSync(join(tmpdir(), "bobbinloom-probe-sweep-"));
    activeHarnesses.push({ dir: sweepDir });

    const sweepCalls: Array<{ url: string; headers: Record<string, string> }> =
      [];
    const sweepFetch = vi.fn<typeof fetch>(async (url, init) => {
      const urlStr = String(url);
      sweepCalls.push({
        url: urlStr,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      if (urlStr.includes("/sdapi/v1/script-info")) {
        return new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (urlStr.includes("/sdapi/v1/")) {
        return new Response(
          JSON.stringify([{ title: "ckpt1", name: "Euler" }]),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ id: "m1" }],
          choices: [{ message: { content: "ok" } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const sweepManager = new ProviderManager(sweepDir, {}, sweepFetch);
    const txtConn = sweepManager.createConnection({
      label: "Sweep Text",
      kind: "text",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      apiKey: "sk-txt",
    });
    const venConn = sweepManager.createConnection({
      label: "Sweep Venice",
      kind: "image",
      apiStyle: "venice",
      baseUrl: "https://api.venice.ai/api/v1",
      model: "flux-dev",
      apiKey: "sk-ven",
    });
    const a111Conn = sweepManager.createConnection({
      label: "Sweep A1111",
      kind: "image",
      apiStyle: "a1111",
      baseUrl: "http://127.0.0.1:7860",
      model: "sd_xl_base_1.0.safetensors",
      apiKey: "sk-a11",
    });

    const targets = [
      {
        id: txtConn.id,
        kindKey: "text" as const,
        apiStyle: undefined as ImageApiStyle | undefined,
        expectedOrigin: "https://api.openai.com",
        expectedAuth: "Bearer sk-txt",
        model: "gpt-4o",
      },
      {
        id: venConn.id,
        kindKey: "venice" as const,
        apiStyle: "venice" as ImageApiStyle,
        expectedOrigin: "https://api.venice.ai",
        expectedAuth: "Bearer sk-ven",
        model: "flux-dev",
      },
      {
        id: a111Conn.id,
        kindKey: "a1111" as const,
        apiStyle: "a1111" as ImageApiStyle,
        expectedOrigin: "http://127.0.0.1:7860",
        expectedAuth: "Bearer sk-a11",
        model: "sd_xl_base_1.0.safetensors",
      },
    ];

    const urlOverrides: Array<{
      baseUrl: string | undefined;
      matchesSaved: "text" | "venice" | "a1111" | "all" | "none";
    }> = [
      { baseUrl: undefined, matchesSaved: "all" },
      { baseUrl: "https://api.openai.com/v1", matchesSaved: "text" },
      { baseUrl: "https://api.openai.com", matchesSaved: "text" },
      { baseUrl: "https://api.openai.com/v1///", matchesSaved: "text" },
      { baseUrl: "  https://api.openai.com  ", matchesSaved: "text" },
      { baseUrl: "https://api.venice.ai/api/v1", matchesSaved: "venice" },
      { baseUrl: "https://api.venice.ai/api", matchesSaved: "venice" },
      { baseUrl: "http://127.0.0.1:7860", matchesSaved: "a1111" },
      { baseUrl: "http://127.0.0.1:7860/", matchesSaved: "a1111" },
      { baseUrl: "http://127.0.0.1:7860/v1", matchesSaved: "none" },
      { baseUrl: "https://evil.example/v1", matchesSaved: "none" },
      { baseUrl: "http://api.openai.com/v1", matchesSaved: "none" },
      { baseUrl: "https://api.openai.com.evil.test/v1", matchesSaved: "none" },
      { baseUrl: "https://api.openai.com@evil.test/v1", matchesSaved: "none" },
      { baseUrl: "https://api.venice.ai:8443/api/v1", matchesSaved: "none" },
      { baseUrl: "http://127.0.0.1:7861", matchesSaved: "none" },
    ];

    const apiKeyChoices: Array<string | null | undefined> = [
      undefined,
      null,
      "",
      "  ",
      "sk-override",
    ];
    const apiStyleSwitches: Array<ImageApiStyle | undefined> = [
      undefined,
      "openai",
      "venice",
      "a1111",
    ];
    const probeMethods = [
      "testConnection",
      "fetchModels",
      "testResponse",
    ] as const;

    let seed = 4242;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };

    for (let step = 0; step < 200; step += 1) {
      const method = probeMethods[nextRand() % probeMethods.length];
      const target = targets[nextRand() % targets.length];
      const urlCase = urlOverrides[nextRand() % urlOverrides.length];
      const apiKey = apiKeyChoices[nextRand() % apiKeyChoices.length];
      const apiStyleSwitch =
        apiStyleSwitches[nextRand() % apiStyleSwitches.length];

      const beforeCalls = sweepCalls.length;
      if (method === "testConnection") {
        await sweepManager.testConnection({
          id: target.id,
          baseUrl: urlCase.baseUrl,
          apiKey,
          apiStyle: apiStyleSwitch,
        });
      } else if (method === "fetchModels") {
        await sweepManager.fetchModels({
          id: target.id,
          baseUrl: urlCase.baseUrl,
          apiKey,
          apiStyle: apiStyleSwitch,
        });
      } else {
        await sweepManager.testResponse({
          id: target.id,
          baseUrl: urlCase.baseUrl,
          apiKey,
          model: target.model,
        });
      }

      const batch = sweepCalls.slice(beforeCalls);
      expect(batch.length).toBeGreaterThan(0);

      if (method === "testConnection" || method === "fetchModels") {
        for (const call of batch) {
          const parsedUrl = new URL(call.url);
          expect(parsedUrl.origin).toBe(target.expectedOrigin);
          expect(call.headers.Authorization).toBe(target.expectedAuth);
          if (target.apiStyle === "a1111") {
            expect(parsedUrl.pathname.startsWith("/sdapi/v1/")).toBe(true);
          } else {
            expect(parsedUrl.pathname.endsWith("/models")).toBe(true);
          }
        }
      } else {
        expect(batch).toHaveLength(1);
        const call = batch[0];
        const parsedUrl = new URL(call.url);
        const expectedOrigin =
          urlCase.baseUrl !== undefined
            ? new URL(urlCase.baseUrl.trim()).origin
            : target.expectedOrigin;
        expect(parsedUrl.origin).toBe(expectedOrigin);
        expect(parsedUrl.pathname.endsWith("/chat/completions")).toBe(true);

        const isSameSavedBase =
          urlCase.matchesSaved === "all" ||
          urlCase.matchesSaved === target.kindKey;
        if (apiKey === "sk-override") {
          expect(call.headers.Authorization).toBe("Bearer sk-override");
        } else if (apiKey === null) {
          expect(call.headers.Authorization).toBeUndefined();
        } else if (isSameSavedBase) {
          expect(call.headers.Authorization).toBe(target.expectedAuth);
        } else {
          expect(call.headers.Authorization).toBeUndefined();
        }
      }
    }
  });
});
