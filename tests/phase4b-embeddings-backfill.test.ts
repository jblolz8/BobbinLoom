import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { computeVectorCoverage } from "../src/client/engine/journalEvents";
import { findMemoryEventById, getAllMemoryEvents } from "../src/engine/engine";
import type { MemoryEvent, Playthrough } from "../src/schemas";
import {
  backfillMemoryEventsAction,
  deleteMemoryEventAction,
  updateMemoryEventAction,
} from "../src/server/memoryEventActions";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import type { EmbeddingProvider } from "../src/server/provider";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import { memoryEventRoutes } from "../src/server/routes/memoryEvents";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDirs(): {
  root: string;
  providersDir: string;
  playthroughsDir: string;
} {
  const root = mkdtempSync(join(tmpdir(), "bobbinloom-phase4b-"));
  tempRoots.push(root);
  return {
    root,
    providersDir: join(root, "providers"),
    playthroughsDir: join(root, "playthroughs"),
  };
}

function makeProviderConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test-emb",
    label: "Test Embeddings",
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "test-key",
    model: "embed-test",
    temperature: 0,
    maxTokens: 256,
    contextWindow: 4096,
    maxRetries: 0,
    timeoutMs: 5_000,
    ...overrides,
  };
}

function makeMemoryEvent(
  pt: Playthrough,
  id: string,
  turn: number,
  summary: string,
  overrides: Partial<MemoryEvent> = {},
): MemoryEvent {
  return {
    id,
    playthroughId: pt.id,
    branchId: pt.branchId,
    turn,
    type: "manual",
    summary,
    importance: 3,
    tags: [],
    turnCurated: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Phase 4b embeddings & backfill contracts", () => {
  it("providerManager_embeddingOverrideBoundariesAndDeletionDecoupling", () => {
    const { providersDir } = createTempDirs();
    const manager = new ProviderManager(providersDir, {
      BOBBINLOOM_MAX_RETRIES: "0",
    });

    const chatConn = manager.createConnection({
      id: "chat-conn",
      label: "Chat Connection",
      baseUrl: "http://127.0.0.1:9991",
      model: "chat-v1",
      kind: "text",
    });
    const embConn = manager.createConnection({
      id: "emb-conn",
      label: "Embedding Connection",
      baseUrl: "http://127.0.0.1:9992",
      model: "embed-base",
      kind: "text",
    });
    const imgConn = manager.createConnection({
      id: "img-conn",
      label: "Image Connection",
      baseUrl: "http://127.0.0.1:9993",
      model: "sdxl",
      kind: "image",
      apiStyle: "openai",
    });

    // Image connection cannot be resolved as an embedding text provider.
    manager.setEmbeddingTextProvider(imgConn.id);
    expect(manager.activeEmbeddingModel()).toBeNull();
    expect(manager.getEmbeddingProvider()).toBeNull();

    // Dangling and empty IDs disable embeddings cleanly.
    manager.setEmbeddingTextProvider("conn-does-not-exist");
    expect(manager.activeEmbeddingModel()).toBeNull();
    expect(manager.getEmbeddingProvider()).toBeNull();

    manager.setEmbeddingTextProvider("");
    expect(manager.activeEmbeddingModel()).toBeNull();
    expect(manager.getEmbeddingProvider()).toBeNull();

    // Whitespace-only model override falls back to the selected connection's model.
    manager.setEmbeddingTextProvider(embConn.id, "   ");
    expect(manager.activeEmbeddingModel()).toBe("embed-base");
    const resolved = manager.getEmbeddingProvider();
    expect(resolved).not.toBeNull();
    expect(resolved?.providerId).toBe(embConn.id);
    expect(resolved?.model).toBe("embed-base");

    // Deleting the embedding connection disables embeddings without falling back to active chatConn.
    manager.deleteConnection(embConn.id);
    expect(manager.textConnection()?.id).toBe(chatConn.id);
    expect(manager.activeEmbeddingModel()).toBeNull();
    expect(manager.getEmbeddingProvider()).toBeNull();
  });

  it("openAiCompatibleProvider_embedTexts_malformedAndHttpErrorsWithThrowOnError", async () => {
    const errorMatrix: Array<{
      label: string;
      createResponse: () => Response;
    }> = [
      {
        label: "HTTP 400",
        createResponse: () =>
          new Response(JSON.stringify({ error: "bad request" }), {
            status: 400,
          }),
      },
      {
        label: "HTTP 404",
        createResponse: () => new Response("Not Found", { status: 404 }),
      },
      {
        label: "HTTP 500",
        createResponse: () =>
          new Response("Internal Server Error", { status: 500 }),
      },
      {
        label: "truncated JSON",
        createResponse: () =>
          new Response("{broken", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
      {
        label: "missing data array",
        createResponse: () =>
          new Response(JSON.stringify({}), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
      {
        label: "null item in data array",
        createResponse: () =>
          new Response(JSON.stringify({ data: [null] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
    ];

    for (const testCase of errorMatrix) {
      const provider = new OpenAICompatibleProvider(
        makeProviderConfig({ maxRetries: 0 }),
        async () => testCase.createResponse(),
      );

      await expect(
        provider.embedTexts(["hello"], undefined, { throwOnError: true }),
        `${testCase.label} should reject when throwOnError=true`,
      ).rejects.toThrow();

      await expect(
        provider.embedTexts(["hello"]),
        `${testCase.label} should return [] when throwOnError is omitted`,
      ).resolves.toEqual([]);

      await expect(
        provider.embedTexts(["hello"], undefined, { throwOnError: false }),
        `${testCase.label} should return [] when throwOnError=false`,
      ).resolves.toEqual([]);
    }

    // ProviderManager.getEmbeddingProvider() must enable throwOnError so backfill surfaces 502.
    const { providersDir, playthroughsDir } = createTempDirs();
    const manager = new ProviderManager(
      providersDir,
      { BOBBINLOOM_MAX_RETRIES: "0" },
      async () => new Response("Upstream 500", { status: 500 }),
    );
    const conn = manager.createConnection({
      id: "emb-500",
      label: "Embeddings 500",
      baseUrl: "http://127.0.0.1:9994",
      model: "embed-test",
      kind: "text",
    });
    manager.setEmbeddingTextProvider(conn.id);

    const pt = createPlaythroughRecord(playthroughsDir, "HTTP 500 Backfill");
    pt.memoryEvents = [makeMemoryEvent(pt, "ev-500", 1, "Event needing vector")];
    updatePlaythroughRecord(playthroughsDir, pt);

    const backfillRes = await backfillMemoryEventsAction(
      playthroughsDir,
      pt.id,
      manager.getEmbeddingProvider(),
    );
    expect(backfillRes).toMatchObject({ ok: false, status: 502 });
  });

  it("BUG-027: corrupt /embeddings vector payloads reject with 502 without persisting or quarantining", async () => {
    const cases: Array<{ label: string; payload: unknown }> = [
      {
        label: "null element inside embedding array",
        payload: { data: [{ embedding: [null, 0.5] }] },
      },
      {
        label: "string instead of numeric embedding array",
        payload: { data: [{ embedding: "not-a-vector" }] },
      },
    ];

    for (const [idx, testCase] of cases.entries()) {
      const { providersDir, playthroughsDir } = createTempDirs();
      const manager = new ProviderManager(
        providersDir,
        { BOBBINLOOM_MAX_RETRIES: "0" },
        async () =>
          new Response(JSON.stringify(testCase.payload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      );
      const conn = manager.createConnection({
        id: `corrupt-emb-${idx}`,
        label: `Corrupt Emb ${idx}`,
        baseUrl: "http://127.0.0.1:9995",
        model: "embed-test",
        kind: "text",
      });
      manager.setEmbeddingTextProvider(conn.id);

      const pt = createPlaythroughRecord(
        playthroughsDir,
        `Corrupt Vector Probe ${idx}`,
      );
      pt.memoryEvents = [
        makeMemoryEvent(pt, "ev-1", 1, `Probe event: ${testCase.label}`),
      ];
      updatePlaythroughRecord(playthroughsDir, pt);

      const result = await backfillMemoryEventsAction(
        playthroughsDir,
        pt.id,
        manager.getEmbeddingProvider(),
      );

      expect(result).toMatchObject({ ok: false, status: 502 });

      const reloaded = getPlaythroughRecord(playthroughsDir, pt.id);
      expect(reloaded).not.toBeNull();
      expect(findMemoryEventById(reloaded!, "ev-1")?.embedding).toBeUndefined();
    }
  });

  it("backfillMemoryEventsAction_chunked135EventsPartialFailureConcurrentEditsAndRecovery", async () => {
    const { playthroughsDir } = createTempDirs();
    const pt = createPlaythroughRecord(playthroughsDir, "Chunked Backfill 135");

    // Seed 135 unique events across all 3 layers:
    // - compressed: 45 (5 embedded + 40 unembedded -> targets[0..39])
    // - recent: 15 (5 embedded + 10 unembedded -> targets[40..49])
    // - memoryEvents: 75 (5 embedded + 70 unembedded -> targets[50..119])
    const compressed: MemoryEvent[] = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeMemoryEvent(pt, `comp-emb-${i}`, i + 1, `Compressed embedded ${i}`, {
          embedding: [0.1, 0.2],
          embeddingModel: "embed-v2",
        }),
      ),
      ...Array.from({ length: 40 }, (_, i) =>
        makeMemoryEvent(pt, `comp-${i}`, i + 6, `Compressed target ${i}`),
      ),
    ];

    const recent: MemoryEvent[] = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeMemoryEvent(pt, `rec-emb-${i}`, i + 50, `Recent embedded ${i}`, {
          embedding: [0.2, 0.3],
          embeddingModel: "embed-v2",
        }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        makeMemoryEvent(pt, `rec-${i}`, i + 55, `Recent target ${i}`),
      ),
    ];

    const memoryEvents: MemoryEvent[] = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeMemoryEvent(pt, `live-emb-${i}`, i + 70, `Live embedded ${i}`, {
          embedding: [0.3, 0.4],
          embeddingModel: "embed-v2",
        }),
      ),
      ...Array.from({ length: 70 }, (_, i) =>
        makeMemoryEvent(pt, `live-${i}`, i + 75, `Live target ${i}`),
      ),
    ];

    pt.memoryLayers = { compressed, recent };
    pt.memoryEvents = memoryEvents;
    updatePlaythroughRecord(playthroughsDir, pt);

    const target0Id = "comp-0";
    const target1Id = "comp-1";
    const target119Id = "live-69";

    const pass1BatchSizes: number[] = [];
    let pass1ChunkIndex = 0;

    const pass1Provider: EmbeddingProvider = {
      providerId: "stub-emb",
      model: "embed-v2",
      async embedTexts(texts) {
        pass1BatchSizes.push(texts.length);
        const chunkIndex = pass1ChunkIndex;
        pass1ChunkIndex += 1;

        if (chunkIndex === 0) {
          return texts.map((_, idx) => [idx + 1, 0.25]);
        }
        if (chunkIndex === 1) {
          throw new Error("HTTP 503 overloaded");
        }

        // Chunk 3: mutate disk concurrently before returning vectors.
        const editRes = await updateMemoryEventAction(
          playthroughsDir,
          pt.id,
          target0Id,
          { summary: "Edited summary during chunk 3" },
        );
        expect(editRes.ok).toBe(true);

        const pinRes = await updateMemoryEventAction(
          playthroughsDir,
          pt.id,
          target1Id,
          { pinned: true },
        );
        expect(pinRes.ok).toBe(true);

        const delRes = deleteMemoryEventAction(
          playthroughsDir,
          pt.id,
          target119Id,
        );
        expect(delRes.ok).toBe(true);

        return texts.map((_, idx) => [idx + 100, 0.5]);
      },
    };

    const res1 = await backfillMemoryEventsAction(
      playthroughsDir,
      pt.id,
      pass1Provider,
    );

    expect(pass1BatchSizes).toEqual([50, 50, 20]);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.embeddedCount).toBe(68);
      expect(res1.skippedCount).toBe(17);
      expect(res1.failedCount).toBe(50);
      expect(res1.error).toContain("503");
    }

    const diskAfterPass1 = getPlaythroughRecord(playthroughsDir, pt.id);
    expect(diskAfterPass1).not.toBeNull();

    const target0AfterPass1 = findMemoryEventById(diskAfterPass1!, target0Id);
    expect(target0AfterPass1?.summary).toBe("Edited summary during chunk 3");
    expect(target0AfterPass1?.embedding).toBeUndefined();
    expect(target0AfterPass1?.embeddingModel).toBeUndefined();

    const target1AfterPass1 = findMemoryEventById(diskAfterPass1!, target1Id);
    expect(target1AfterPass1?.pinned).toBe(true);
    expect(target1AfterPass1?.embeddingModel).toBe("embed-v2");
    expect(target1AfterPass1?.embedding?.length).toBeGreaterThan(0);

    expect(findMemoryEventById(diskAfterPass1!, target119Id)).toBeNull();

    // Pass 2: recovery smart backfill picks up 50 failed + target #0 = 51 targets ([50, 1]).
    const pass2BatchSizes: number[] = [];
    const pass2Provider: EmbeddingProvider = {
      providerId: "stub-emb",
      model: "embed-v2",
      async embedTexts(texts) {
        pass2BatchSizes.push(texts.length);
        return texts.map((_, idx) => [idx + 200, 0.75]);
      },
    };

    const res2 = await backfillMemoryEventsAction(
      playthroughsDir,
      pt.id,
      pass2Provider,
    );

    expect(pass2BatchSizes).toEqual([50, 1]);
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.embeddedCount).toBe(51);
      expect(res2.skippedCount).toBe(83);
      expect(res2.failedCount).toBe(0);
      expect(
        computeVectorCoverage(getAllMemoryEvents(res2.state), "embed-v2").mode,
      ).toBe("ready");
    }

    // Pass 3: force=true across all remaining 134 events with always-throwing provider -> 502.
    const pass3BatchSizes: number[] = [];
    const alwaysThrowingProvider: EmbeddingProvider = {
      providerId: "stub-emb",
      model: "embed-v2",
      async embedTexts(texts) {
        pass3BatchSizes.push(texts.length);
        throw new Error("HTTP 502 upstream down");
      },
    };

    const res3 = await backfillMemoryEventsAction(
      playthroughsDir,
      pt.id,
      alwaysThrowingProvider,
      { force: true },
    );

    expect(pass3BatchSizes).toEqual([50, 50, 34]);
    expect(res3).toMatchObject({ ok: false, status: 502 });
  });

  it("memoryEventRoutes_boundaryValidationAndUrlEncodedIds", async () => {
    const { providersDir, playthroughsDir } = createTempDirs();
    const manager = new ProviderManager(providersDir, {
      BOBBINLOOM_MAX_RETRIES: "0",
    });

    const pt = createPlaythroughRecord(
      playthroughsDir,
      "Memory Event Route Boundaries",
    );
    pt.memoryEvents = [
      makeMemoryEvent(pt, "ev:1", 2, "Colon ID memory event"),
    ];
    updatePlaythroughRecord(playthroughsDir, pt);

    const app = Fastify();
    try {
      await app.register(memoryEventRoutes, {
        dataDir: playthroughsDir,
        manager,
      });

      const blankSummaryRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events`,
        payload: { summary: "   " },
      });
      expect(blankSummaryRes.statusCode).toBe(400);

      const floatImportanceRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events`,
        payload: { summary: "Float imp", importance: 3.7 },
      });
      expect(floatImportanceRes.statusCode).toBe(201);
      const createdBody = floatImportanceRes.json() as {
        event: MemoryEvent;
      };
      expect(createdBody.event.importance).toBe(4);

      const emptyPatchRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/memory-events/ev%3A1`,
        payload: {},
      });
      expect(emptyPatchRes.statusCode).toBe(400);

      const pinRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/memory-events/ev%3A1`,
        payload: { pinned: true },
      });
      expect(pinRes.statusCode).toBe(200);
      const pinBody = pinRes.json() as { event: MemoryEvent };
      expect(pinBody.event.id).toBe("ev:1");
      expect(pinBody.event.pinned).toBe(true);

      const invalidBackfillRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events/backfill`,
        payload: { force: "yes" },
      });
      expect(invalidBackfillRes.statusCode).toBe(400);

      const deleteRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${pt.id}/memory-events/ev%3A1`,
      });
      expect(deleteRes.statusCode).toBe(200);

      const reloaded = getPlaythroughRecord(playthroughsDir, pt.id);
      expect(reloaded).not.toBeNull();
      expect(findMemoryEventById(reloaded!, "ev:1")).toBeNull();
    } finally {
      await app.close();
    }
  });
});
