import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/client/api/client";
import {
  retryTurnStream,
  selectHeadSwipe,
} from "../src/client/api/playthroughs";
import {
  applyHeadSwipe,
  captureRetroactiveSwipeCandidate,
  commitHeadSwipeState,
  createInitialPlaythrough,
  createPlaythroughFromSeed,
  isHeadAssistantMessage,
} from "../src/engine/engine";
import type { TurnStreamEvent } from "../src/engine/turnStreamParser";
import {
  PlaythroughSchema,
  type ChatMessage,
  type LorebookFile,
  type Playthrough,
  type ScenarioSeed,
} from "../src/schemas";
import {
  saveImageBytes,
  sweepOrphansInDataDir,
} from "../src/server/imageStore";
import {
  createMemoryEventAction,
  deleteMemoryEventAction,
  updateMemoryEventAction,
} from "../src/server/memoryEventActions";
import {
  addCharacterFromLibraryAction,
  inventoryAction,
} from "../src/server/midStoryActions";
import {
  MockProvider,
  type EmbeddingProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import type { ProviderManager } from "../src/server/providerManager";
import { characterRoutes } from "../src/server/routes/characters";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  fleshOutCharacterAction,
  revertToSimpleCharacterAction,
  worldStateAction,
} from "../src/server/stateActions";
import {
  branchPlaythroughRecord,
  createCharacterTemplateRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  editChatMessage,
  executeTurn,
  revertAction,
  truncateChat,
} from "../src/server/turnActions";

const ORIGINAL_FETCH = globalThis.fetch;
const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStubTurnProvider(overrides: Partial<TurnProvider>): TurnProvider {
  return Object.assign(new MockProvider(), overrides);
}

function makeStubManager(
  provider: TurnProvider,
  embedder: EmbeddingProvider | null = null,
  charProvider?: TurnProvider,
): ProviderManager {
  const stub = {
    getProvider: (id?: string) =>
      id === "char-stub" && charProvider ? charProvider : provider,
    getContextWindow: () => 32768,
    getMaxTokens: () => 2048,
    characterTextProviderId: () => (charProvider ? "char-stub" : null),
    getEmbeddingProvider: () => embedder,
    activeEmbeddingModel: () => embedder?.model ?? null,
    imageConnection: () => null,
    imageConnectionById: () => null,
    resolveImagePromptConfig: () => null,
  };
  return stub as unknown as ProviderManager;
}

async function createServer(
  manager: ProviderManager,
  options?: { lorebook?: { id: string; file: LorebookFile } },
) {
  const root = mkdtempSync(join(tmpdir(), "bl-phase9a-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const settingsDir = join(root, "data");
  const charactersDir = join(root, "characters");
  const lorebooksDir = join(root, "lorebooks");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });
  mkdirSync(charactersDir, { recursive: true });
  mkdirSync(lorebooksDir, { recursive: true });

  if (options?.lorebook) {
    writeFileSync(
      join(lorebooksDir, `${options.lorebook.id}.json`),
      JSON.stringify(options.lorebook.file, null, 2),
      "utf8",
    );
  }

  const app = Fastify({ forceCloseConnections: true });
  apps.push(app);
  await app.register(turnRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    lorebooksDir,
    manager,
  });
  await app.register(playthroughRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    lorebooksDir,
    manager,
  });
  await app.register(characterRoutes, {
    dataDir,
    imagesDir,
    charactersDir,
    settingsDir,
    providerManager: manager,
  });
  await app.register(imageRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    lorebooksDir,
    manager,
  });
  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    app,
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    lorebooksDir,
    baseUrl,
  };
}

function stubFetchToBaseUrl(baseUrl: string) {
  const spy = vi.fn<typeof fetch>(async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const resolved = rawUrl.startsWith("/") ? `${baseUrl}${rawUrl}` : rawUrl;
    if (input instanceof Request) {
      return ORIGINAL_FETCH(new Request(resolved, input), init);
    }
    return ORIGINAL_FETCH(resolved, init);
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function makeTinyPngBase64(seedByte: number): string {
  // Minimal deterministic payload with a distinct byte so SHA-256 differs per image.
  const buf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, seedByte & 0xff,
  ]);
  return buf.toString("base64");
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 9A: Head-Turn Swipes (< 1 / N >) & Streaming Retry", () => {
  it("keeps pre-Phase-9 playthroughs backward-compatible with optional headSwipeState", () => {
    const legacy = createInitialPlaythrough("Legacy Save");
    const raw = JSON.parse(JSON.stringify(legacy)) as Record<string, unknown>;
    expect("headSwipeState" in raw).toBe(false);

    const parsed = PlaythroughSchema.parse(raw);
    expect(parsed.headSwipeState).toBeUndefined();
  });

  it("supports turn-0 opening message swipes without requiring a preceding user message or full snapshot clones", () => {
    const seed: ScenarioSeed = {
      character: { name: "Lyra", content: "[Species]: Human\n\n[Appearance]\nTall." },
      startingWorldState: [{ name: "Dawn", description: "First light over the docks." }],
      items: [],
      additionalCharacters: [],
      openingText: "Greeting A: The harbor bells ring at dawn.",
    };
    const pt = createPlaythroughFromSeed("Opening Swipes", seed);
    expect(pt.turn).toBe(0);
    expect(pt.messages).toHaveLength(1);
    const opening = pt.messages[0];
    expect(isHeadAssistantMessage(pt, opening.id)).toBe(true);

    pt.headSwipeState = {
      messageId: opening.id,
      activeIndex: 0,
      candidates: [
        {
          message: structuredClone(opening),
          choices: ["Walk the pier"],
          turn: 0,
        },
        {
          message: {
            ...structuredClone(opening),
            content: "Greeting B: Rain hammers the warehouse roof.",
          },
          choices: ["Duck inside"],
          turn: 0,
        },
      ],
    };

    const switched1 = applyHeadSwipe(pt, opening.id, 1);
    expect(switched1.ok).toBe(true);
    if (!switched1.ok) return;
    expect(switched1.state.messages[0].id).toBe(opening.id);
    expect(switched1.state.messages[0].content).toBe(
      "Greeting B: Rain hammers the warehouse roof.",
    );
    expect(switched1.state.turn).toBe(0);
    expect(switched1.state.worldState).toEqual(pt.worldState);
    expect(switched1.choices).toEqual(["Duck inside"]);

    const switched0 = applyHeadSwipe(switched1.state, opening.id, 0);
    expect(switched0.ok).toBe(true);
    if (!switched0.ok) return;
    expect(switched0.state.messages[0].content).toBe(
      "Greeting A: The harbor bells ring at dawn.",
    );
    expect(switched0.choices).toEqual(["Walk the pier"]);
  });

  it("streams head-turn swipes over SSE, retroactively captures Candidate 0, and cycles < 1 / N > deterministically without re-calling LLM/embeddings or cloning TurnSnapshots", async () => {
    const lorebookId = "lb_swipe";
    const lorebook: LorebookFile = {
      name: "Swipe Lore",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "1": {
          uid: 1,
          key: ["lantern", "clocktower"],
          keysecondary: [],
          content: "The harbor lantern guards the reef.",
          comment: "Lantern lore",
          disable: false,
          constant: false,
          selective: false,
          selectiveLogic: 0,
          scanDepth: null,
          group: "",
          groupWeight: 100,
          order: 100,
          position: 0,
          depth: 4,
          role: 0,
          probability: 100,
          useProbability: false,
          caseSensitive: false,
          matchWholeWords: false,
          useRegex: false,
          sticky: 2,
          cooldown: 0,
          delay: 0,
          excludeRecursion: false,
          preventRecursion: false,
          delayUntilRecursion: false,
        },
      },
    };

    let callIndex = 0;
    const generateCharacterSheet = vi.fn<TurnProvider["generateCharacterSheet"]>(
      async (char) =>
        `[Species]: Human\n\n[Appearance]\n${char.name} wears a brass badge.\n\n[Personality]\n- Sharp-eyed`,
    );
    const embedTexts = vi.fn<EmbeddingProvider["embedTexts"]>(async (texts) =>
      texts.map((t, i) => [0.25 + callIndex * 0.1 + i * 0.01, t.length / 100]),
    );
    const embedder: EmbeddingProvider = {
      providerId: "embed-stub",
      model: "embed-swipe-v1",
      embedTexts,
    };

    const provider = makeStubTurnProvider({
      generateCharacterSheet,
      async generateTurn(
        _input,
        state,
        _choicesEnabled,
        _promptConfig,
        _signal,
        _globalRegex,
        _queryEmb,
        _embedModel,
        onStreamEvent,
      ): Promise<ProviderTurn> {
        callIndex += 1;
        const unfleshed = state.characters.find((c) => !c.templateId);
        if (callIndex === 1) {
          return {
            turn: {
              narrative: "Take 1: The brass lantern flares bright.",
              choices: ["Inspect the lantern", "Call out"],
              statePatch: {
                worldStateAdd: [{ name: "Lantern Lit", description: "Bright glow." }],
                characterAddSimple: [
                  {
                    name: "Dockhand Pete",
                    description: "Carries a coil of rope.",
                    storyRole: "Dockhand",
                  },
                ],
                characterFleshOut: unfleshed
                  ? { characterId: unfleshed.id }
                  : undefined,
                itemAdd: [
                  {
                    id: "item_brass_key",
                    name: "Brass Key",
                    type: "key",
                    description: "Opens the lantern room.",
                    quantity: 1,
                  },
                ],
                memoryEvents: [
                  {
                    type: "event",
                    summary: "The brass lantern flared bright at the pier.",
                    importance: 3,
                    tags: ["lantern"],
                  },
                ],
              },
            },
            model: "test-model-a",
            finishReason: "stop",
          };
        }

        // Candidate 2 (streamed!)
        onStreamEvent?.({ type: "thinking" });
        onStreamEvent?.({ type: "narrative", delta: "Take 2: " });
        onStreamEvent?.({
          type: "narrative",
          delta: "The clocktower chimes in the fog.",
        });
        return {
          turn: {
            narrative: "Take 2: The clocktower chimes in the fog.",
            choices: ["Climb the clocktower"],
            statePatch: {
              worldStateAdd: [{ name: "Fog Rising", description: "Thick sea fog." }],
              characterAddSimple: [
                {
                  name: "Watchman Vera",
                  description: "Holds a spyglass.",
                  storyRole: "Watchman",
                },
              ],
              memoryEvents: [
                {
                  type: "event",
                  summary: "The clocktower chimed in thick fog.",
                  importance: 4,
                  tags: ["clocktower"],
                },
              ],
            },
          },
          model: "test-model-b",
          finishReason: "stop",
        };
      },
    });

    const manager = makeStubManager(provider, embedder, provider);
    const server = await createServer(manager, {
      lorebook: { id: lorebookId, file: lorebook },
    });
    stubFetchToBaseUrl(server.baseUrl);

    // Prepare playthrough with an unfleshed simple character and attached lorebook
    let pt = createPlaythroughRecord(server.dataDir, "Deterministic Swipe Story");
    pt.lorebookIds = [lorebookId];
    pt.characters.push({
      id: "inst_simple_kestrel",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Kestrel",
      description: "A quiet courier.",
      storyRole: "Courier",
      mood: "calm",
      towardPlayer: "neutral",
      memorySummary: "Kestrel waits by the gate.",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    pt.activeCharacters.push("inst_simple_kestrel");
    updatePlaythroughRecord(server.dataDir, pt);

    // Run Turn 1 normally -> no headSwipeState yet!
    const turn1Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "I check the lantern by the clocktower.",
        suggestedChoicesEnabled: true,
      },
    });
    expect(turn1Res.statusCode).toBe(200);
    const afterTurn1 = (turn1Res.json() as { state: Playthrough }).state;
    expect(afterTurn1.headSwipeState).toBeUndefined();
    const headMsg = afterTurn1.messages[afterTurn1.messages.length - 1];
    expect(headMsg.role).toBe("assistant");
    expect(headMsg.content).toBe("Take 1: The brass lantern flares bright.");

    // Capture exact Turn 1 artifacts to assert exact restoration later
    const t1WorldIds = afterTurn1.worldState.map((w) => w.id);
    const t1SimpleChar = afterTurn1.characters.find((c) => c.name === "Dockhand Pete")!;
    const t1FleshedChar = afterTurn1.characters.find((c) => c.id === "inst_simple_kestrel")!;
    const t1FleshedTpl = afterTurn1.characterTemplates.find(
      (t) => t.id === t1FleshedChar.templateId,
    )!;
    const t1MemEvent = afterTurn1.memoryEvents.find((e) =>
      e.summary.includes("brass lantern"),
    )!;
    expect(t1SimpleChar).toBeDefined();
    expect(t1FleshedChar.templateId).toBeDefined();
    expect(t1FleshedChar.preFleshOutState).toBeDefined();
    expect(t1FleshedTpl).toBeDefined();
    expect(t1MemEvent.embedding?.length).toBeGreaterThan(0);
    expect(t1MemEvent.embeddingModel).toBe("embed-swipe-v1");
    const t1LorebookTiming = structuredClone(afterTurn1.lorebookTimingStates);

    // Now stream a head-turn swipe via retryTurnStream (POST /api/playthroughs/:id/retry/stream)
    const streamEvents: TurnStreamEvent[] = [];
    const swipeRes = await retryTurnStream(
      pt.id,
      headMsg.id,
      true,
      (ev) => streamEvents.push(ev),
    );

    expect(streamEvents[0]).toEqual({ type: "thinking" });
    expect(
      streamEvents
        .filter((e) => e.type === "narrative")
        .map((e) => e.delta)
        .join(""),
    ).toBe("Take 2: The clocktower chimes in the fog.");

    const afterSwipe = swipeRes.state;
    expect(afterSwipe.messages[afterSwipe.messages.length - 1].id).toBe(headMsg.id);
    expect(afterSwipe.messages[afterSwipe.messages.length - 1].content).toBe(
      "Take 2: The clocktower chimes in the fog.",
    );
    expect(afterSwipe.headSwipeState?.messageId).toBe(headMsg.id);
    expect(afterSwipe.headSwipeState?.activeIndex).toBe(1);
    expect(afterSwipe.headSwipeState?.candidates).toHaveLength(2);
    // ADR-0002: single pre-head TurnSnapshot key, zero TurnSnapshot clones in candidates!
    expect(Object.keys(afterSwipe.snapshots ?? {})).toEqual([headMsg.id]);
    for (const cand of afterSwipe.headSwipeState!.candidates) {
      expect("snapshot" in cand).toBe(false);
    }

    const t2WorldIds = afterSwipe.worldState.map((w) => w.id);
    const t2Watchman = afterSwipe.characters.find((c) => c.name === "Watchman Vera")!;
    const t2MemEvent = afterSwipe.memoryEvents.find((e) =>
      e.summary.includes("clocktower chimed"),
    )!;
    expect(t2Watchman).toBeDefined();
    expect(t2MemEvent.embedding?.length).toBeGreaterThan(0);
    expect(afterSwipe.characters.some((c) => c.name === "Dockhand Pete")).toBe(false);
    expect(
      afterSwipe.characters.find((c) => c.id === "inst_simple_kestrel")?.templateId,
    ).toBeUndefined();

    // Clear provider/embedder spies — cycling < 1 / 2 > MUST NOT call any LLM or embedding API!
    const sheetCallsBefore = generateCharacterSheet.mock.calls.length;
    const embedCallsBefore = embedTexts.mock.calls.length;

    // Cycle back to Candidate 0 (< 1 / 2 >)
    const backTo0 = await selectHeadSwipe(pt.id, headMsg.id, 0);
    expect(backTo0.state.headSwipeState?.activeIndex).toBe(0);
    expect(backTo0.state.messages[backTo0.state.messages.length - 1].content).toBe(
      "Take 1: The brass lantern flares bright.",
    );
    expect(backTo0.state.worldState.map((w) => w.id)).toEqual(t1WorldIds);
    expect(backTo0.state.characters.find((c) => c.id === t1SimpleChar.id)).toBeDefined();
    expect(backTo0.state.characters.some((c) => c.name === "Watchman Vera")).toBe(false);
    const restoredKestrel = backTo0.state.characters.find(
      (c) => c.id === "inst_simple_kestrel",
    )!;
    expect(restoredKestrel.templateId).toBe(t1FleshedChar.templateId);
    expect(restoredKestrel.preFleshOutState).toEqual(t1FleshedChar.preFleshOutState);
    expect(
      backTo0.state.characterTemplates.find((t) => t.id === t1FleshedTpl.id)?.content,
    ).toBe(t1FleshedTpl.content);
    expect(
      backTo0.state.inventory.some((i) => i.itemId === "item_brass_key"),
    ).toBe(true);
    const restoredMem1 = backTo0.state.memoryEvents.find((e) => e.id === t1MemEvent.id);
    expect(restoredMem1).toBeDefined();
    expect(restoredMem1?.embedding).toEqual(t1MemEvent.embedding);
    expect(restoredMem1?.embeddingModel).toBe("embed-swipe-v1");
    expect(backTo0.state.lorebookTimingStates).toEqual(t1LorebookTiming);

    // Cycle forward to Candidate 1 (< 2 / 2 >) — pinned IDs & embeddings preserved!
    const backTo1 = await selectHeadSwipe(pt.id, headMsg.id, 1);
    expect(backTo1.state.headSwipeState?.activeIndex).toBe(1);
    expect(backTo1.choices).toEqual(["Climb the clocktower"]);
    expect(backTo1.state.worldState.map((w) => w.id)).toEqual(t2WorldIds);
    expect(backTo1.state.characters.find((c) => c.id === t2Watchman.id)).toBeDefined();
    const restoredMem2 = backTo1.state.memoryEvents.find((e) => e.id === t2MemEvent.id);
    expect(restoredMem2).toBeDefined();
    expect(restoredMem2?.embedding).toEqual(t2MemEvent.embedding);

    // Zero LLM or embedding calls during swipe switching!
    expect(generateCharacterSheet.mock.calls.length).toBe(sheetCallsBefore);
    expect(embedTexts.mock.calls.length).toBe(embedCallsBefore);

    // Out-of-bounds swipe index returns 400
    await expect(selectHeadSwipe(pt.id, headMsg.id, 2)).rejects.toThrow(ApiError);
    await expect(selectHeadSwipe(pt.id, headMsg.id, -1)).rejects.toThrow(ApiError);
  });

  it("streams older (non-head) assistant retries via /retry/stream with rewind/truncate semantics and clears stale headSwipeState", async () => {
    let turnNum = 0;
    const provider = makeStubTurnProvider({
      async generateTurn(
        _input,
        _state,
        _choicesEnabled,
        _promptConfig,
        _signal,
        _globalRegex,
        _queryEmb,
        _embedModel,
        onStreamEvent,
      ): Promise<ProviderTurn> {
        turnNum += 1;
        onStreamEvent?.({ type: "narrative", delta: `Reply #${turnNum}` });
        return {
          turn: { narrative: `Reply #${turnNum}` },
        };
      },
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(server.dataDir, "Older Retry Stream");
    const r1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Turn 1 action" },
    });
    const pt1 = (r1.json() as { state: Playthrough }).state;
    const firstAssistantId = pt1.messages[1].id;

    const r2 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Turn 2 action" },
    });
    const pt2 = (r2.json() as { state: Playthrough }).state;
    const secondAssistantId = pt2.messages[3].id;

    // Create a head swipe on Turn 2 first
    await retryTurnStream(pt.id, secondAssistantId, false, () => {});
    expect(
      getPlaythroughRecord(server.dataDir, pt.id)?.headSwipeState?.candidates,
    ).toHaveLength(2);

    // Now stream-retry the OLDER (Turn 1) assistant message
    const streamed: string[] = [];
    const olderRetry = await retryTurnStream(
      pt.id,
      firstAssistantId,
      false,
      (ev) => {
        if (ev.type === "narrative") streamed.push(ev.delta);
      },
    );

    expect(streamed.join("")).toBe("Reply #4");
    expect(olderRetry.state.turn).toBe(1);
    expect(olderRetry.state.messages).toHaveLength(2);
    expect(olderRetry.state.messages[1].content).toBe("Reply #4");
    expect(olderRetry.state.messages[1].id).not.toBe(firstAssistantId);
    expect(olderRetry.state.headSwipeState).toBeUndefined();
  });

  it("enforces 409 conflict safety on concurrent head swipes and leaves on-disk record byte-identical on abort", async () => {
    const gate1 = createDeferred<void>();
    const gate2 = createDeferred<void>();
    const enteredBoth = createDeferred<void>();
    const enteredAbortCall = createDeferred<void>();
    let calls = 0;

    const provider = makeStubTurnProvider({
      async generateTurn(
        _input,
        _state,
        _choicesEnabled,
        _promptConfig,
        signal,
        _globalRegex,
        _queryEmb,
        _embedModel,
        onStreamEvent,
      ): Promise<ProviderTurn> {
        calls += 1;
        const myCall = calls;
        if (myCall === 1) return { turn: { narrative: "Base take" } };
        if (myCall === 2) {
          onStreamEvent?.({ type: "narrative", delta: "Concurrent A" });
          await gate1.promise;
          return { turn: { narrative: "Concurrent A" } };
        }
        if (myCall === 3) {
          onStreamEvent?.({ type: "narrative", delta: "Concurrent B" });
          enteredBoth.resolve();
          await gate2.promise;
          return { turn: { narrative: "Concurrent B" } };
        }
        // Call 4: abort test
        enteredAbortCall.resolve();
        await new Promise<void>((_, reject) => {
          if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
        return { turn: { narrative: "Never" } };
      },
    });

    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(server.dataDir, "Concurrency Swipe");
    const t1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Open door" },
    });
    const headId = (t1.json() as { state: Playthrough }).state.messages[1].id;

    // Launch two concurrent head swipes and wait deterministically until BOTH hold the same baseline
    const reqA = retryTurnStream(pt.id, headId, false, () => {});
    const reqB = retryTurnStream(pt.id, headId, false, () => {});

    await enteredBoth.promise;
    gate1.resolve();
    const winner = await Promise.race([
      reqA.then((res) => ({ which: "A" as const, res })),
      reqB.then((res) => ({ which: "B" as const, res })),
    ]);
    expect(winner.res.state.headSwipeState?.candidates).toHaveLength(2);

    gate2.resolve();
    const loser = winner.which === "A" ? reqB : reqA;
    await expect(loser).rejects.toMatchObject({ status: 409 });

    // Abort leaves on-disk file byte-identical
    const file = join(server.dataDir, pt.id, `${pt.id}.json`);
    const bytesBefore = readFileSync(file, "utf8");
    const ac = new AbortController();
    const abortedPromise = retryTurnStream(
      pt.id,
      headId,
      false,
      () => {},
      ac.signal,
    );
    await enteredAbortCall.promise;
    ac.abort();
    await expect(abortedPromise).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 30));
    expect(readFileSync(file, "utf8")).toBe(bytesBefore);
  });

  it("handles text edits, per-candidate images, orphan sweep protection, and commit-on-next-turn / Continue AI", async () => {
    let n = 0;
    const provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        n += 1;
        return { turn: { narrative: `Draft ${n}` } };
      },
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(server.dataDir, "Images & Edits Swipe");
    const t1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Enter hall" },
    });
    const headId = (t1.json() as { state: Playthrough }).state.messages[1].id;

    // Attach image A on Candidate 0 (via direct store write of content-addressed file)
    const ptImgDir = playthroughImagesDir(server.dataDir, pt.id);
    const { file: imgA } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(1), "base64"),
      "image/png",
      ptImgDir,
    );
    const { file: imgB } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(2), "base64"),
      "image/png",
      ptImgDir,
    );

    const attachA = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/images/attach`,
      payload: { file: imgA, label: "Candidate 0 scene" },
    });
    expect(attachA.statusCode).toBe(200);

    // Swipe to create Candidate 1
    await retryTurnStream(pt.id, headId, false, () => {});

    // Attach image B on Candidate 1
    const attachB = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/images/attach`,
      payload: { file: imgB, label: "Candidate 1 scene" },
    });
    expect(attachB.statusCode).toBe(200);

    // Edit Candidate 1 text -> must update ONLY Candidate 1
    const editRes = editChatMessage(
      server.dataDir,
      pt.id,
      headId,
      "Draft 2 (edited by player)",
    );
    expect(editRes.ok).toBe(true);

    // Orphan sweep while both candidates are live MUST protect BOTH imgA and imgB!
    const sweptWhileLive = sweepOrphansInDataDir(server.dataDir, server.imagesDir);
    expect(sweptWhileLive).toBe(0);
    expect(existsSync(join(ptImgDir, imgA))).toBe(true);
    expect(existsSync(join(ptImgDir, imgB))).toBe(true);

    // Switch back to Candidate 0 -> sees Draft 1 & imgA (NOT imgB, NOT edited text)
    const on0 = await selectHeadSwipe(pt.id, headId, 0);
    const msg0 = on0.state.messages[on0.state.messages.length - 1];
    expect(msg0.content).toBe("Draft 1");
    expect(msg0.images?.map((i) => i.file)).toEqual([imgA]);

    // Switch to Candidate 1 -> sees edited Draft 2 & imgB
    const on1 = await selectHeadSwipe(pt.id, headId, 1);
    const msg1 = on1.state.messages[on1.state.messages.length - 1];
    expect(msg1.content).toBe("Draft 2 (edited by player)");
    expect(msg1.images?.map((i) => i.file)).toEqual([imgB]);

    // Send Continue AI (`hideUserMessage: true`) -> commits Candidate 1, clears headSwipeState,
    // and allows orphan sweep to delete imgA (which belonged only to discarded Candidate 0)!
    const contRes = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Continue the scene.",
        hideUserMessage: true,
      },
    });
    expect(contRes.statusCode).toBe(200);
    const afterCont = (contRes.json() as { state: Playthrough }).state;
    expect(afterCont.headSwipeState).toBeUndefined();
    expect(
      afterCont.messages.find((m) => m.id === headId)?.content,
    ).toBe("Draft 2 (edited by player)");

    sweepOrphansInDataDir(server.dataDir, server.imagesDir);
    expect(existsSync(join(ptImgDir, imgA))).toBe(false);
    expect(existsSync(join(ptImgDir, imgB))).toBe(true);
  });

  it("collapses headSwipeState on manual mid-story edits (worldState, inventory, player, cast, memoryEvents, truncate, branch)", async () => {
    const provider = new MockProvider();
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const seedWithSwipes = async (name: string) => {
      const pt = createPlaythroughRecord(server.dataDir, name);
      pt.characters.push({
        id: "inst_simple_1",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Bram",
        description: "Blacksmith",
        storyRole: "Smith",
        mood: "neutral",
        towardPlayer: "neutral",
        memorySummary: "Bram hammers steel.",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      updatePlaythroughRecord(server.dataDir, pt);

      const t1 = await server.app.inject({
        method: "POST",
        url: "/api/turn",
        payload: { playthroughId: pt.id, input: "Greet Bram" },
      });
      const headId = (t1.json() as { state: Playthrough }).state.messages[1].id;
      await retryTurnStream(pt.id, headId, false, () => {});
      expect(
        getPlaythroughRecord(server.dataDir, pt.id)?.headSwipeState?.candidates,
      ).toHaveLength(2);
      return { ptId: pt.id, headId };
    };

    // 1. World state edit collapses headSwipeState
    {
      const { ptId } = await seedWithSwipes("WS Collapse");
      const res = worldStateAction(server.dataDir, ptId, undefined, "add", "Manual Flag", "Desc");
      expect(res.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }

    // 2. Inventory edit collapses headSwipeState
    {
      const { ptId } = await seedWithSwipes("Inv Collapse");
      const res = await inventoryAction(server.dataDir, ptId, {
        action: "add",
        name: "Silver Coin",
        quantity: 3,
      });
      expect(res.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }

    // 3. Player profile edit collapses headSwipeState
    {
      const { ptId } = await seedWithSwipes("Player Collapse");
      const res = await server.app.inject({
        method: "PUT",
        url: `/api/playthroughs/${ptId}/player`,
        payload: { conditions: ["Focused"] },
      });
      expect(res.statusCode).toBe(200);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }

    // 4. Cast edit, add-from-library, flesh-out & revert-to-simple collapse headSwipeState
    {
      const { ptId } = await seedWithSwipes("Cast Edit Collapse");
      const res = await server.app.inject({
        method: "PUT",
        url: `/api/playthroughs/${ptId}/characters/inst_simple_1`,
        payload: { mood: "cheerful" },
      });
      expect(res.statusCode).toBe(200);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }
    {
      const { ptId } = await seedWithSwipes("Library Cast Collapse");
      const tpl = createCharacterTemplateRecord("Library Ally", server.charactersDir, {
        content: "[Species]: Elf",
      });
      const res = await addCharacterFromLibraryAction(
        server.dataDir,
        ptId,
        { templateId: tpl.id },
        { charactersDir: server.charactersDir },
      );
      expect(res.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }
    {
      const { ptId } = await seedWithSwipes("FleshOut Collapse");
      const res = await fleshOutCharacterAction(
        server.dataDir,
        ptId,
        "inst_simple_1",
        provider,
        "[Species]: Human\n\n[Appearance]\nStout.",
      );
      expect(res.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();

      // Re-attach synthetic headSwipeState to test revertToSimple collapse too
      const loaded = getPlaythroughRecord(server.dataDir, ptId)!;
      const head = loaded.messages[loaded.messages.length - 1];
      loaded.headSwipeState = {
        messageId: head.id,
        activeIndex: 0,
        candidates: [{ message: structuredClone(head), turn: loaded.turn }],
      };
      updatePlaythroughRecord(server.dataDir, loaded);

      const rev = revertToSimpleCharacterAction(
        server.dataDir,
        ptId,
        "inst_simple_1",
        server.imagesDir,
      );
      expect(rev.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }

    // 5. Memory event CRUD collapses headSwipeState
    {
      const { ptId } = await seedWithSwipes("Mem Create Collapse");
      const created = await createMemoryEventAction(server.dataDir, ptId, {
        summary: "Manual memory",
      });
      expect(created.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
      if (!created.ok) return;

      const loaded = getPlaythroughRecord(server.dataDir, ptId)!;
      const head = loaded.messages[loaded.messages.length - 1];
      loaded.headSwipeState = {
        messageId: head.id,
        activeIndex: 0,
        candidates: [{ message: structuredClone(head), turn: loaded.turn }],
      };
      updatePlaythroughRecord(server.dataDir, loaded);

      const upd = await updateMemoryEventAction(
        server.dataDir,
        ptId,
        created.event.id,
        { summary: "Edited manual memory" },
      );
      expect(upd.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();

      const loaded2 = getPlaythroughRecord(server.dataDir, ptId)!;
      loaded2.headSwipeState = {
        messageId: head.id,
        activeIndex: 0,
        candidates: [{ message: structuredClone(head), turn: loaded2.turn }],
      };
      updatePlaythroughRecord(server.dataDir, loaded2);

      const del = deleteMemoryEventAction(server.dataDir, ptId, created.event.id);
      expect(del.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }

    // 6. Truncate and Branch strip/clear headSwipeState
    {
      const { ptId, headId } = await seedWithSwipes("Truncate & Branch Collapse");
      const branched = branchPlaythroughRecord(server.dataDir, ptId, headId, "Clean Branch");
      expect(branched).not.toBeNull();
      expect(branched?.headSwipeState).toBeUndefined();

      const trunc = truncateChat(server.dataDir, ptId, headId, server.imagesDir);
      expect(trunc.ok).toBe(true);
      expect(getPlaythroughRecord(server.dataDir, ptId)?.headSwipeState).toBeUndefined();
    }
  }, 20_000);
});
