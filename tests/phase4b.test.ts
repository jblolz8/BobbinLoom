import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPRESSED_EVENT_CAP,
  createInitialPlaythrough,
  deleteMemoryEvent,
  getAllMemoryEvents,
  MEMORY_ROTATION_THRESHOLD,
  parseUserInput,
  restoreSnapshotState,
  retrieveMemoriesVector,
  rotateMemoryEvents,
  takeTurnSnapshot,
  updateMemoryEvent,
} from "../src/engine/engine";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import {
  computeVectorCoverage,
  normalizeEventDraftPayload,
} from "../src/client/engine/journalEvents";
import { backfillMemoryEventsAction } from "../src/server/memoryEventActions";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import type { EmbeddingProvider, TurnProvider } from "../src/server/provider";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import { ProviderManager } from "../src/server/providerManager";
import { memoryEventRoutes } from "../src/server/routes/memoryEvents";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { providerRoutes } from "../src/server/routes/providers";
import { updatePlaythroughContextAction } from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { executeTurn } from "../src/server/turnActions";
import {
  LorebookFileSchema,
  type LorebookFile,
  type MemoryEvent,
  type Playthrough,
  type PromptConfig,
} from "../src/schemas";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeEvent(
  pt: Playthrough,
  overrides: Partial<MemoryEvent> & { id: string; summary: string },
): MemoryEvent {
  return {
    playthroughId: pt.id,
    branchId: pt.branchId,
    turn: 1,
    type: "plot",
    importance: 3,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Phase 4B: Embeddings override, Curatable Event Log & Live Journal Context", () => {
  describe("1. Embeddings Override default, decoupling & cross-model provenance", () => {
    it("defaults to Disabled — Keyword Only even when an active text provider is configured, and forwards fetchImpl", async () => {
      const dir = makeTempDir("bobbinloom-p4b-pm-");
      const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> =
        [];
      const fakeFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        fetchCalls.push({ url, body });
        return new Response(
          JSON.stringify({
            data: [{ index: 0, embedding: [0.25, 0.75] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      };

      const manager = new ProviderManager(dir, {}, fakeFetch);
      const conn = manager.createConnection({
        label: "Chat Server",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3-chat",
        apiKey: "sk-test",
      });

      // Active text connection exists, but embeddings override is unset -> MUST return null.
      expect(manager.textConnection()?.id).toBe(conn.id);
      expect(manager.getEmbeddingProvider()).toBeNull();

      // Enable embeddings override with an explicit model override.
      manager.setEmbeddingTextProvider(conn.id, "nomic-embed-text");
      const embedProvider = manager.getEmbeddingProvider();
      expect(embedProvider).not.toBeNull();
      expect(embedProvider?.providerId).toBe(conn.id);
      expect(embedProvider?.model).toBe("nomic-embed-text");

      const vectors = await embedProvider!.embedTexts(["hello world"]);
      expect(vectors).toEqual([[0.25, 0.75]]);
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0].url).toBe("http://127.0.0.1:11434/v1/embeddings");
      expect(fetchCalls[0].body.model).toBe("nomic-embed-text");

      // Turning it back to null disables embeddings immediately.
      manager.setEmbeddingTextProvider(null);
      expect(manager.getEmbeddingProvider()).toBeNull();
    });

    it("executeTurn issues zero /embeddings calls when disabled, and uses embeddingProvider for query + new events when enabled", async () => {
      const pt = createInitialPlaythrough("Emb Turn Test");
      pt.messages.push({
        id: "m1",
        role: "assistant",
        content: "The lantern flickers over the harbor dock.",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
      });

      const chatEmbedSpy = vi.fn(async () => [[1, 0]]);
      const generateTurnSpy = vi.fn(
        async (
          _input: Parameters<TurnProvider["generateTurn"]>[0],
          _state: Playthrough,
          _choices: boolean,
          _cfg: PromptConfig,
          _sig?: AbortSignal,
          _regex?: unknown,
          _queryEmbedding?: number[],
          _activeModel?: string | null,
        ) => ({
          turn: {
            narrative: "A dockhand waves you closer.",
            choices: [],
            statePatch: {
              memoryEvents: [
                {
                  type: "plot",
                  summary: "Met the dockhand by the lantern.",
                  importance: 4,
                  tags: ["harbor"],
                },
              ],
            },
          },
        }),
      );

      const chatProvider = {
        generateTurn: generateTurnSpy,
        embedTexts: chatEmbedSpy,
      } as unknown as TurnProvider;

      // 1) Disabled (embeddingProvider omitted/null): zero embed calls anywhere.
      const resDisabled = await executeTurn(
        pt,
        "Ask about the smuggler's ship",
        chatProvider,
        false,
        32768,
        { embeddingProvider: null },
      );
      expect(chatEmbedSpy).not.toHaveBeenCalled();
      expect(generateTurnSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        false,
        expect.anything(),
        undefined,
        undefined,
        [],
        null,
      );
      expect(resDisabled.state.memoryEvents[0]?.embedding).toBeUndefined();
      expect(resDisabled.state.memoryEvents[0]?.embeddingModel).toBeUndefined();

      // 2) Enabled: query embedding includes input.raw + recent messages, new event stamped with embeddingModel.
      const embedCalls: string[][] = [];
      const stubEmbeddingProvider: EmbeddingProvider = {
        providerId: "emb-conn",
        model: "text-embedding-3-small",
        embedTexts: async (texts) => {
          embedCalls.push(texts);
          return texts.map(() => [0.5, 0.5]);
        },
      };

      const resEnabled = await executeTurn(
        pt,
        "Ask about the smuggler's ship",
        chatProvider,
        false,
        32768,
        { embeddingProvider: stubEmbeddingProvider },
      );
      expect(chatEmbedSpy).not.toHaveBeenCalled();
      expect(embedCalls).toHaveLength(2);
      expect(embedCalls[0][0]).toContain("harbor dock");
      expect(embedCalls[0][0]).toContain("Ask about the smuggler's ship");
      expect(embedCalls[1]).toEqual(["Met the dockhand by the lantern."]);
      expect(generateTurnSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        false,
        expect.anything(),
        undefined,
        undefined,
        [0.5, 0.5],
        "text-embedding-3-small",
      );
      const createdEvent = resEnabled.state.memoryEvents[0];
      expect(createdEvent?.embedding).toEqual([0.5, 0.5]);
      expect(createdEvent?.embeddingModel).toBe("text-embedding-3-small");
    });

    it("OpenAICompatibleProvider.generateTurn never calls /embeddings directly", async () => {
      const requestedUrls: string[] = [];
      const fakeFetch: typeof fetch = async (input) => {
        requestedUrls.push(String(input));
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    narrative: "Silence fills the hallway.",
                    choices: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      };

      const provider = new OpenAICompatibleProvider(
        {
          providerId: "chat-only",
          label: "Chat Only",
          baseUrl: "http://127.0.0.1:9999/v1",
          apiKey: "sk-x",
          model: "chat-only-model",
          temperature: 0.7,
          maxTokens: 256,
          contextWindow: 16384,
          timeoutMs: 10000,
          maxRetries: 0,
        },
        fakeFetch,
      );
      const pt = createInitialPlaythrough("No Probe");
      pt.messages.push({
        id: "m1",
        role: "user",
        content: "Hello",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
      });

      await provider.generateTurn(parseUserInput("Look around"), pt, false, {
        modules: { turn: [] },
      });
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:9999/v1/chat/completions",
      ]);
    });

    it("retrieveMemoriesVector scores queryText tokens, boosts pinned events, and ignores same-dimension vectors from other models", () => {
      const pt = createInitialPlaythrough("Scoring Test");
      pt.memoryEvents = [
        makeEvent(pt, {
          id: "ev-other-model",
          turn: 1,
          importance: 2,
          summary: "Bought bread at the bakery.",
          embedding: [1, 0],
          embeddingModel: "legacy-model-a",
        }),
        makeEvent(pt, {
          id: "ev-matching-keyword",
          turn: 1,
          importance: 2,
          summary: "Discovered the obsidian compass inside the lighthouse vault.",
          tags: ["compass", "lighthouse"],
        }),
        makeEvent(pt, {
          id: "ev-pinned",
          turn: 1,
          importance: 2,
          summary: "Swore an oath to protect the harbor bell.",
          pinned: true,
        }),
      ];

      // Query text matches obsidian/compass/lighthouse -> ranks above unpinned bakery event even when bakery has a 1.0 vector from a DIFFERENT model.
      const recalled = retrieveMemoriesVector(
        pt,
        [1, 0],
        "Search the lighthouse vault for the obsidian compass",
        "new-model-b",
      );
      const lines = recalled.split("\n").slice(1);
      expect(lines[0]).toContain("obsidian compass");
      expect(lines[1]).toContain("harbor bell");
      expect(lines[2]).toContain("bakery");
    });
  });

  describe("2. 3-tier pinned rotation, multi-layer CRUD & smart backfill", () => {
    it("rotateMemoryEvents preserves 100% of pinned events even beyond COMPRESSED_EVENT_CAP", () => {
      const pt = createInitialPlaythrough("Pinned Rotation");
      const total = MEMORY_ROTATION_THRESHOLD + 10;
      const pinnedCount = COMPRESSED_EVENT_CAP + 5; // 55 pinned events > 50 cap
      pt.memoryEvents = Array.from({ length: total }, (_, idx) =>
        makeEvent(pt, {
          id: `ev-${idx + 1}`,
          turn: idx + 1,
          summary: `Event ${idx + 1}`,
          importance: idx < pinnedCount ? 2 : 5,
          pinned: idx < pinnedCount,
        }),
      );

      const rotated = rotateMemoryEvents(pt);
      expect(rotated.memoryEvents).toHaveLength(0);
      const compressed = rotated.memoryLayers?.compressed ?? [];
      expect(compressed).toHaveLength(pinnedCount);
      for (let i = 1; i <= pinnedCount; i++) {
        expect(compressed.some((e) => e.id === `ev-${i}`)).toBe(true);
      }
    });

    it("updateMemoryEvent and deleteMemoryEvent mutate compressed/recent layers, clear stale embeddings, and scrub chapter IDs", () => {
      const pt = createInitialPlaythrough("Multi Layer CRUD");
      const archivedEv = makeEvent(pt, {
        id: "ev-comp-1",
        turn: 2,
        summary: "Old summary",
        embedding: [0.1, 0.2],
        embeddingModel: "embed-v1",
        chapterId: "ch-1",
      });
      pt.memoryLayers = { recent: [], compressed: [archivedEv] };
      pt.chapters = [
        {
          id: "ch-1",
          name: "Chapter 1",
          shortDescription: "First",
          fullSummary: "First chapter",
          turnRange: { start: 1, end: 5 },
          messageIds: [],
          memoryEventIds: ["ev-comp-1", "ev-other"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ];

      const updated = updateMemoryEvent(pt, "ev-comp-1", {
        summary: "Revised summary",
        pinned: true,
        tags: ["important", "Important"],
      });
      expect(updated).not.toBeNull();
      expect(updated!.event.summary).toBe("Revised summary");
      expect(updated!.event.pinned).toBe(true);
      expect(updated!.event.tags).toEqual(["important"]);
      // Summary edit must clear stale embedding + model.
      expect(updated!.event.embedding).toBeUndefined();
      expect(updated!.event.embeddingModel).toBeUndefined();
      expect(updated!.playthrough.memoryLayers?.compressed[0].summary).toBe(
        "Revised summary",
      );

      const deleted = deleteMemoryEvent(updated!.playthrough, "ev-comp-1");
      expect(deleted.deleted).toBe(true);
      expect(getAllMemoryEvents(deleted.playthrough)).toHaveLength(0);
      expect(deleted.playthrough.chapters[0].memoryEventIds).toEqual([
        "ev-other",
      ]);
    });

    it("backfillMemoryEventsAction validates disabled state and embeds only missing/outdated events unless force=true", async () => {
      const dir = makeTempDir("bobbinloom-p4b-backfill-");
      const pt = createPlaythroughRecord(dir, "Backfill Story");
      pt.memoryEvents = [
        makeEvent(pt, {
          id: "ev-current",
          turn: 1,
          summary: "Already current",
          embedding: [1, 0],
          embeddingModel: "model-v2",
        }),
        makeEvent(pt, {
          id: "ev-stale",
          turn: 2,
          summary: "Outdated vector",
          embedding: [0, 1],
          embeddingModel: "model-v1",
        }),
      ];
      pt.memoryLayers = {
        recent: [],
        compressed: [
          makeEvent(pt, {
            id: "ev-missing",
            turn: 0,
            summary: "Missing vector",
          }),
        ],
      };
      updatePlaythroughRecord(dir, pt);

      const disabledRes = await backfillMemoryEventsAction(dir, pt.id, null);
      expect(disabledRes.ok).toBe(false);
      if (!disabledRes.ok) expect(disabledRes.status).toBe(400);

      const embeddedBatches: string[][] = [];
      const stubProvider: EmbeddingProvider = {
        providerId: "p1",
        model: "model-v2",
        embedTexts: async (texts) => {
          embeddedBatches.push(texts);
          return texts.map((_, idx) => [idx + 1, 0.5]);
        },
      };

      const smartRes = await backfillMemoryEventsAction(
        dir,
        pt.id,
        stubProvider,
      );
      expect(smartRes.ok).toBe(true);
      if (smartRes.ok) {
        expect(smartRes.embeddedCount).toBe(2);
        expect(smartRes.skippedCount).toBe(1);
        expect(smartRes.failedCount).toBe(0);
      }
      expect(embeddedBatches).toEqual([["Missing vector", "Outdated vector"]]);

      // Second smart run skips all 3.
      const noopRes = await backfillMemoryEventsAction(
        dir,
        pt.id,
        stubProvider,
      );
      expect(noopRes.ok).toBe(true);
      if (noopRes.ok) {
        expect(noopRes.embeddedCount).toBe(0);
        expect(noopRes.skippedCount).toBe(3);
      }

      // Force run re-embeds all 3.
      const forceRes = await backfillMemoryEventsAction(
        dir,
        pt.id,
        stubProvider,
        { force: true },
      );
      expect(forceRes.ok).toBe(true);
      if (forceRes.ok) {
        expect(forceRes.embeddedCount).toBe(3);
        expect(forceRes.skippedCount).toBe(0);
      }
    });
  });

  describe("3. Live Scenario fallback, Author's Note invariants & lorebook timing pruning", () => {
    it("emits scenarioDescription under Default presets without double-emitting when SCENARIO marker or {{scenario}} exists", () => {
      const pt = createInitialPlaythrough("Scenario Fallback");
      pt.scenarioDescription = "A rain-drenched orbital archive in 2184.";

      // Default legacy preset (no SCENARIO marker): emitted inside WORLD_RUNTIME_STATE and metered in stateSummary.
      const defaultRes = assembleTurnPrompt(
        parseUserInput("Inspect the terminal"),
        pt,
        false,
        [],
        { contextWindow: 16384, reserveOutputTokens: 1024 },
        { modules: { turn: [] } },
      );
      const joinedDefault = defaultRes.messages.map((m) => m.content).join("\n");
      expect(joinedDefault).toContain(
        "SCENARIO\nA rain-drenched orbital archive in 2184.",
      );
      expect(Object.keys(defaultRes.promptUsage.breakdown)).toHaveLength(9);

      // Explicit SCENARIO marker: emitted once (not duplicated into WORLD_RUNTIME_STATE).
      const markerPreset: PromptConfig = {
        modules: {
          turn: [
            {
              id: ENGINE_MARKER_IDS.SCENARIO,
              name: "Scenario",
              description: "",
              order: 1,
              content: "",
              enabled: true,
              marker: true,
            },
            {
              id: ENGINE_MARKER_IDS.CHAT_HISTORY,
              name: "Chat History",
              description: "",
              order: 2,
              content: "",
              enabled: true,
              marker: true,
            },
            {
              id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
              name: "World & Runtime State",
              description: "",
              order: 3,
              content: "",
              enabled: true,
              marker: true,
            },
            {
              id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
              name: "Output Format",
              description: "",
              order: 4,
              content: "",
              enabled: true,
              marker: true,
            },
          ],
        },
      };
      const markerRes = assembleTurnPrompt(
        parseUserInput("Inspect the terminal"),
        pt,
        false,
        [],
        { contextWindow: 16384, reserveOutputTokens: 1024 },
        markerPreset,
      );
      const joinedMarker = markerRes.messages.map((m) => m.content).join("\n");
      const occurrences = joinedMarker.split(
        "A rain-drenched orbital archive in 2184.",
      ).length - 1;
      expect(occurrences).toBe(1);
    });

    it("expands Author's Note macros, splices at depth with order 1000, keeps 9-key breakdown exact, and survives Retry/Revert snapshots", () => {
      const pt = createInitialPlaythrough("Author Note Story");
      pt.playerCharacter.name = "Avery";
      pt.messages.push(
        {
          id: "m1",
          role: "user",
          content: "First turn",
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: 1,
        },
        {
          id: "m2",
          role: "assistant",
          content: "First reply",
          createdAt: "2026-01-01T00:00:01.000Z",
          turn: 1,
        },
      );
      pt.authorNote = {
        content: "[Focus on {{user}}'s noir investigation.]",
        depth: 1,
        enabled: true,
        role: "system",
      };

      const presetWithDepthModule: PromptConfig = {
        squashSystemMessages: false,
        modules: {
          turn: [
            {
              id: "preset-depth",
              name: "Preset Depth Entry",
              description: "",
              order: 1,
              content: "Preset depth guidance",
              enabled: true,
              role: "system",
              injectionPosition: 1,
              injectionDepth: 1,
              injectionOrder: 100,
            },
          ],
        },
      };

      const assembled = assembleTurnPrompt(
        parseUserInput("Open the desk drawer"),
        pt,
        false,
        [],
        { contextWindow: 16384, reserveOutputTokens: 1024 },
        presetWithDepthModule,
      );

      // Author's Note expanded {{user}} and landed AFTER preset-depth (order 1000 > 100) right before newest user input (depth 1).
      const contents = assembled.messages.map((m) => m.content);
      const presetIdx = contents.indexOf("Preset depth guidance");
      const noteIdx = contents.indexOf(
        "[Focus on Avery's noir investigation.]",
      );
      const inputIdx = contents.indexOf("Open the desk drawer");
      expect(presetIdx).toBeGreaterThanOrEqual(0);
      expect(noteIdx).toBeGreaterThan(presetIdx);
      expect(inputIdx).toBeGreaterThan(noteIdx);

      // Exact 9-key PromptUsageBreakdown invariant + exact sum.
      const keys = Object.keys(assembled.promptUsage.breakdown);
      expect(keys).toHaveLength(9);
      const sum = (
        Object.values(assembled.promptUsage.breakdown) as number[]
      ).reduce((a, b) => a + b, 0);
      expect(assembled.promptUsage.estimated).toBe(sum);

      // Author's Note and scenarioDescription survive snapshot restore (Retry/Revert).
      const snap = takeTurnSnapshot(pt);
      pt.scenarioDescription = "Updated mid-story scenario";
      pt.authorNote = {
        content: "Updated mid-story note",
        depth: 2,
        enabled: true,
        role: "user",
      };
      restoreSnapshotState(pt, snap);
      expect(pt.scenarioDescription).toBe("Updated mid-story scenario");
      expect(pt.authorNote?.content).toBe("Updated mid-story note");
    });

    it("updatePlaythroughContextAction prunes orphaned lorebookTimingStates when lorebookIds changes", () => {
      const dir = makeTempDir("bobbinloom-p4b-lb-");
      const pt = createPlaythroughRecord(dir, "LB Context");
      pt.lorebookIds = ["lb-a", "lb-b"];
      pt.lorebookTimingStates = {
        "10": {
          lastActivatedAt: 1,
          stickyCount: 2,
          cooldownRemaining: 0,
          delayRemaining: 0,
        },
        "20": {
          lastActivatedAt: 1,
          stickyCount: 1,
          cooldownRemaining: 0,
          delayRemaining: 0,
        },
      };
      updatePlaythroughRecord(dir, pt);

      const lorebooks: Record<string, LorebookFile> = {
        "lb-a": LorebookFileSchema.parse({
          name: "Book A",
          entries: {
            "10": {
              uid: 10,
              key: ["alpha"],
              content: "Alpha",
            },
          },
        }),
      };

      const res = updatePlaythroughContextAction(
        dir,
        pt.id,
        { lorebookIds: ["lb-a"] },
        { getLorebook: (id) => lorebooks[id] ?? null },
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.state.lorebookIds).toEqual(["lb-a"]);
        expect(res.state.lorebookTimingStates).toEqual({
          "10": {
            lastActivatedAt: 1,
            stickyCount: 2,
            cooldownRemaining: 0,
            delayRemaining: 0,
          },
        });
      }
    });
  });

  describe("4. Route validation (.safeParse -> 400) & client coverage helper", () => {
    it("routes validate invalid payloads with 400 and support full CRUD/context/embedding round-trips", async () => {
      const dir = makeTempDir("bobbinloom-p4b-routes-");
      const manager = new ProviderManager(dir, {});
      const pt = createPlaythroughRecord(dir, "Route Test");

      const app = Fastify();
      await app.register(providerRoutes, { manager });
      await app.register(playthroughRoutes, { dataDir: dir, manager });
      await app.register(memoryEventRoutes, { dataDir: dir, manager });

      // Invalid embedding override -> 400
      const badEmb = await app.inject({
        method: "PUT",
        url: "/api/settings/providers/embedding-provider",
        payload: { providerId: 123 },
      });
      expect(badEmb.statusCode).toBe(400);

      // Invalid playthrough context (empty body) -> 400
      const badCtx = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/context`,
        payload: {},
      });
      expect(badCtx.statusCode).toBe(400);

      // Valid playthrough context update -> 200
      const okCtx = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/context`,
        payload: {
          scenarioDescription: "New live scenario",
          authorNote: {
            content: "Stay atmospheric",
            depth: 3,
            enabled: true,
            role: "system",
          },
        },
      });
      expect(okCtx.statusCode).toBe(200);
      expect(getPlaythroughRecord(dir, pt.id)?.scenarioDescription).toBe(
        "New live scenario",
      );

      // Invalid memory event create (empty summary) -> 400
      const badEv = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events`,
        payload: { summary: "" },
      });
      expect(badEv.statusCode).toBe(400);

      // Valid memory event create -> 201
      const createRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events`,
        payload: {
          summary: "Found the bronze key",
          importance: 4,
          tags: ["key", "vault"],
          pinned: true,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json().event as MemoryEvent;
      expect(created.pinned).toBe(true);

      // Update event -> 200
      const updateRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/memory-events/${created.id}`,
        payload: { summary: "Found the tarnished bronze key", pinned: false },
      });
      expect(updateRes.statusCode).toBe(200);
      expect(updateRes.json().event.pinned).toBe(false);

      // Backfill while embeddings disabled -> 400
      const bfRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events/backfill`,
        payload: {},
      });
      expect(bfRes.statusCode).toBe(400);

      // Delete event -> 200
      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${pt.id}/memory-events/${created.id}`,
      });
      expect(delRes.statusCode).toBe(200);
      expect(getPlaythroughRecord(dir, pt.id)?.memoryEvents).toHaveLength(0);

      await app.close();
    });

    it("computeVectorCoverage & normalizeEventDraftPayload handle keyword-only, outdated, ready, and invalid forms", () => {
      const pt = createInitialPlaythrough("Coverage");
      const events = [
        makeEvent(pt, {
          id: "1",
          summary: "a",
          embedding: [1, 0],
          embeddingModel: "m2",
        }),
        makeEvent(pt, {
          id: "2",
          summary: "b",
          embedding: [1, 0],
          embeddingModel: "m1",
        }),
        makeEvent(pt, { id: "3", summary: "c" }),
      ];

      expect(computeVectorCoverage(events, null)).toEqual({
        total: 3,
        embedded: 2,
        outdated: 0,
        missing: 1,
        mode: "keyword-only",
      });
      expect(computeVectorCoverage(events, "m2")).toEqual({
        total: 3,
        embedded: 1,
        outdated: 1,
        missing: 1,
        mode: "needs-backfill",
      });
      expect(computeVectorCoverage([events[0]], "m2")).toEqual({
        total: 1,
        embedded: 1,
        outdated: 0,
        missing: 0,
        mode: "ready",
      });

      expect(
        normalizeEventDraftPayload(
          {
            summary: "   ",
            turn: "1",
            type: "manual",
            importance: 3,
            tags: [],
            pinned: false,
          },
          5,
        ).ok,
      ).toBe(false);

      const good = normalizeEventDraftPayload(
        {
          summary: "  Met Elena  ",
          turn: "",
          type: "",
          importance: 9,
          tags: [" Elena ", "elena", "Harbor"],
          pinned: true,
        },
        7,
      );
      expect(good).toEqual({
        ok: true,
        payload: {
          summary: "Met Elena",
          turn: 7,
          type: "manual",
          importance: 5,
          tags: ["Elena", "Harbor"],
          pinned: true,
        },
      });
    });
  });
});
