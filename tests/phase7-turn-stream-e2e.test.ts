import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/client/api/client";
import {
  sendTurn,
  type TokenUsage,
  type TurnResponse,
} from "../src/client/api/playthroughs";
import type { ProviderRegistry } from "../src/client/api/providers";
import type { DraftStorageLike } from "../src/client/engine/playthroughSession";
import {
  createPlaythroughStore,
  type PlaythroughStoreDeps,
  type PlaythroughStoreState,
} from "../src/client/stores/playthroughStore";
import { preferencesStore } from "../src/client/stores/preferencesStore";
import { createInitialPlaythrough } from "../src/engine/engine";
import type { TurnStreamEvent } from "../src/engine/turnStreamParser";
import type { ChatMessage, Playthrough } from "../src/schemas";
import { activeLockCount } from "../src/server/playthroughLock";
import {
  type EmbeddingProvider,
  MockProvider,
  type TurnProvider,
} from "../src/server/provider";
import {
  NonRetryableHttpError,
  TimeoutError,
} from "../src/server/provider/openaiClient";
import type { ProviderManager } from "../src/server/providerManager";
import { turnRoutes } from "../src/server/routes/turns";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
} from "../src/server/store";
import { executeTurn } from "../src/server/turnActions";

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

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeStubTurnProvider(overrides: Partial<TurnProvider>): TurnProvider {
  return Object.assign(new MockProvider(), overrides);
}

function makeStubManager(
  provider: TurnProvider,
  embedder: EmbeddingProvider | null = null,
  charProvider?: TurnProvider,
): ProviderManager {
  const stub: Pick<
    ProviderManager,
    | "getProvider"
    | "getContextWindow"
    | "characterTextProviderId"
    | "getEmbeddingProvider"
  > = {
    getProvider: (id?: string) =>
      id === "char-stub" && charProvider ? charProvider : provider,
    getContextWindow: () => 32768,
    characterTextProviderId: () => (charProvider ? "char-stub" : null),
    getEmbeddingProvider: () => embedder,
  };
  return stub as unknown as ProviderManager;
}

async function createStreamServer(manager: ProviderManager): Promise<{
  app: FastifyInstance;
  dataDir: string;
  settingsDir: string;
  baseUrl: string;
}> {
  const root = mkdtempSync(join(tmpdir(), "bl-phase7-stream-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const settingsDir = join(root, "data");
  const app = Fastify({ forceCloseConnections: true });
  apps.push(app);
  await app.register(turnRoutes, {
    dataDir,
    settingsDir,
    manager,
  });
  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  return { app, dataDir, settingsDir, baseUrl };
}

function stubFetchToBaseUrl(baseUrl: string) {
  const calledUrls: string[] = [];
  const spy = vi.fn<typeof fetch>(async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calledUrls.push(rawUrl);
    const resolved = rawUrl.startsWith("/") ? `${baseUrl}${rawUrl}` : rawUrl;
    if (input instanceof Request) {
      return ORIGINAL_FETCH(new Request(resolved, input), init);
    }
    return ORIGINAL_FETCH(resolved, init);
  });
  vi.stubGlobal("fetch", spy);
  return { spy, calledUrls };
}

async function expectApiErrorStatus(
  promise: Promise<unknown>,
  expectedStatus: number,
): Promise<ApiError> {
  try {
    await promise;
    throw new Error(
      `Expected ApiError(${expectedStatus}), but promise resolved`,
    );
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const apiErr = error as ApiError;
    expect(apiErr.status).toBe(expectedStatus);
    return apiErr;
  }
}

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  overrides?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTokenUsage(estimated: number): TokenUsage {
  return {
    estimated,
    contextWindow: 32000,
    breakdown: {
      modules: 100,
      outputFormat: 50,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 50,
      chatHistory: Math.max(0, estimated - 200),
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 0,
    },
  };
}

function makePlaythrough(
  id: string,
  overrides?: Partial<Playthrough>,
): Playthrough {
  const base = createInitialPlaythrough(`Story ${id}`);
  return {
    ...base,
    id,
    messages: [
      makeMessage(`${id}_m_u1`, "user", `${id} hello`, { turn: 0 }),
      makeMessage(`${id}_m_a1`, "assistant", `${id} opening`, { turn: 0 }),
    ],
    ...overrides,
  };
}

function makeTurnResponse(
  playthroughId: string,
  narrative: string,
  turn = 1,
): TurnResponse {
  const state = makePlaythrough(playthroughId, {
    turn,
    messages: [
      makeMessage(`${playthroughId}_m_u_${turn}`, "user", "Action", { turn }),
      makeMessage(`${playthroughId}_m_a_${turn}`, "assistant", narrative, {
        turn,
      }),
    ],
  });
  return {
    narrative,
    choices: ["Continue"],
    state,
    applied: [],
    rejected: [],
    warnings: [],
    tokenUsage: makeTokenUsage(320),
  };
}

function makeMemoryDraftStorage(): DraftStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeStubStoreDeps() {
  const storage = makeMemoryDraftStorage();
  const imageRegistry: ProviderRegistry = {
    activeTextProviderId: "txt_stub",
    activeImageProviderId: "img_stub",
    connections: [
      {
        id: "img_stub",
        label: "Stub Image",
        baseUrl: "http://127.0.0.1:7860",
        model: "gpt-image-1",
        temperature: 0.7,
        maxTokens: 1024,
        contextWindow: 4096,
        kind: "image",
        apiStyle: "openai",
        hasApiKey: true,
        apiKeyMasked: "sk-***",
      },
    ],
    warnings: [],
  };

  const getPlaythrough = vi.fn<PlaythroughStoreDeps["getPlaythrough"]>(
    async (id) => makePlaythrough(id),
  );
  const sendTurnMock = vi.fn<PlaythroughStoreDeps["sendTurn"]>(
    async (playthroughId, _input) =>
      makeTurnResponse(playthroughId, "Default reply"),
  );
  const retryTurn = vi.fn<PlaythroughStoreDeps["retryTurn"]>(
    async (playthroughId) => makeTurnResponse(playthroughId, "Retried reply"),
  );
  const editMessage = vi.fn<PlaythroughStoreDeps["editMessage"]>(async (id) =>
    makePlaythrough(id),
  );
  const truncatePlaythrough = vi.fn<
    PlaythroughStoreDeps["truncatePlaythrough"]
  >(async (id) => makePlaythrough(id));
  const revertToAnchor = vi.fn<PlaythroughStoreDeps["revertToAnchor"]>(
    async (id) => makePlaythrough(id),
  );
  const branchPlaythrough = vi.fn<PlaythroughStoreDeps["branchPlaythrough"]>(
    async (id) => makePlaythrough(`${id}_branch`),
  );
  const resummarizeChapter = vi.fn<PlaythroughStoreDeps["resummarizeChapter"]>(
    async (id) => makePlaythrough(id),
  );
  const worldStateAction = vi.fn<PlaythroughStoreDeps["worldStateAction"]>(
    async (id) => makePlaythrough(id),
  );
  const getContextUsage = vi.fn<PlaythroughStoreDeps["getContextUsage"]>(
    async () => makeTokenUsage(250),
  );
  const saveDraft = vi.fn<PlaythroughStoreDeps["saveDraft"]>(async () => ({
    ok: true,
    draftUpdatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const previewImagePrompt = vi.fn<PlaythroughStoreDeps["previewImagePrompt"]>(
    async () => ({
      prompt: "lantern courtyard",
      negativePrompt: "blurry",
    }),
  );
  const generateMessageImage = vi.fn<
    PlaythroughStoreDeps["generateMessageImage"]
  >(async (playthroughId) => ({
    playthrough: makePlaythrough(playthroughId),
    image: {
      file: "generated.png",
      prompt: "lantern courtyard",
      providerId: "img_stub",
      model: "gpt-image-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    promptUsed: "lantern courtyard",
    negativeUsed: "blurry",
  }));
  const deleteMessageImage = vi.fn<PlaythroughStoreDeps["deleteMessageImage"]>(
    async (playthroughId) => ({
      playthrough: makePlaythrough(playthroughId),
    }),
  );
  const saveMessageImageRequest = vi.fn<
    PlaythroughStoreDeps["saveMessageImageRequest"]
  >(async (playthroughId) => ({
    playthrough: makePlaythrough(playthroughId),
  }));
  const fetchImageProgress = vi.fn<PlaythroughStoreDeps["fetchImageProgress"]>(
    async () => ({ active: false }),
  );
  const listProviderConnections = vi.fn<
    PlaythroughStoreDeps["listProviderConnections"]
  >(async () => imageRegistry);

  const overrides: Partial<PlaythroughStoreDeps> = {
    getPlaythrough,
    sendTurn: sendTurnMock,
    retryTurn,
    editMessage,
    truncatePlaythrough,
    revertToAnchor,
    branchPlaythrough,
    resummarizeChapter,
    worldStateAction,
    getContextUsage,
    saveDraft,
    previewImagePrompt,
    generateMessageImage,
    deleteMessageImage,
    saveMessageImageRequest,
    fetchImageProgress,
    listProviderConnections,
    setAlwaysDiscardOldImage: vi.fn(),
    getDraftStorage: () => storage,
    draftDebounceMs: 0,
    imageProgressPollMs: 700,
    now: () => 1_000_000,
  };

  return {
    overrides,
    spies: {
      sendTurn: sendTurnMock,
      saveDraft,
      previewImagePrompt,
      generateMessageImage,
      listProviderConnections,
    },
  };
}

function installManualRaf() {
  let nextHandle = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const requestSpy = vi.fn((cb: FrameRequestCallback): number => {
    const handle = nextHandle++;
    callbacks.set(handle, cb);
    return handle;
  });
  const cancelSpy = vi.fn((handle: number): void => {
    callbacks.delete(handle);
  });
  vi.stubGlobal("requestAnimationFrame", requestSpy);
  vi.stubGlobal("cancelAnimationFrame", cancelSpy);
  return {
    requestSpy,
    cancelSpy,
    getCallback: (handle: number) => callbacks.get(handle),
    flushAll: () => {
      const pending = [...callbacks.entries()];
      callbacks.clear();
      for (const [, cb] of pending) {
        cb(16);
      }
    },
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  preferencesStore.getState().resetForTests();
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("phase7 turn stream end-to-end suite", () => {
  it("executeTurn: post-generateTurn abort guard skips characterFleshOut and post-turn embedTexts", async () => {
    const pt = createInitialPlaythrough("Post-Generate Abort Guard");
    const unfleshedNpc = {
      id: "inst_unfleshed_mara",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Mara",
      description: "A watchful tavern keeper.",
      storyRole: "Innkeeper",
      mood: "guarded",
      towardPlayer: "neutral",
      memorySummary: "Mara kept her eyes on the door.",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    pt.characters.push(unfleshedNpc);
    pt.activeCharacters.push(unfleshedNpc.id);

    const controller = new AbortController();
    const generateCharacterSheetMock = vi.fn<
      TurnProvider["generateCharacterSheet"]
    >(async () => "[Species]: Human");
    const embedTextsMock = vi.fn<EmbeddingProvider["embedTexts"]>(async () => [
      [0.1],
    ]);

    const provider = makeStubTurnProvider({
      generateTurn: async () => {
        // Clear pre-turn query embedding call so only post-turn embedTexts calls remain observable.
        embedTextsMock.mockClear();
        controller.abort();
        return {
          turn: {
            narrative: "Mara whispers about the cellar.",
            statePatch: {
              characterFleshOut: {
                characterId: unfleshedNpc.id,
              },
              memoryEvents: [
                {
                  type: "event",
                  summary: "Cellar secret revealed after abort",
                  importance: 4,
                  tags: ["cellar"],
                },
              ],
            },
          },
        };
      },
    });

    const charProvider = makeStubTurnProvider({
      generateCharacterSheet: generateCharacterSheetMock,
    });
    const embeddingProvider: EmbeddingProvider = {
      providerId: "emb_stub",
      model: "text-embedding-3-small",
      embedTexts: embedTextsMock,
    };

    await expect(
      executeTurn(
        pt,
        "Ask Mara about the locked cellar.",
        provider,
        true,
        32768,
        {
          signal: controller.signal,
          characterProvider: charProvider,
          embeddingProvider,
        },
      ),
    ).rejects.toThrow("Request aborted by the client");

    expect(generateCharacterSheetMock).toHaveBeenCalledTimes(0);
    expect(embedTextsMock).not.toHaveBeenCalled();
    expect(pt.turn).toBe(0);
    expect(pt.memoryEvents).toHaveLength(0);
  });

  it("POST /api/turn/stream & sendTurn: pre-hijack 400/404, SSE headers, routing with/without onStreamEvent, and 504/401/502 error preservation", async () => {
    let generateImpl: TurnProvider["generateTurn"] = async (
      _input,
      _state,
      _choices,
      _promptConfig,
      _signal,
      _regex,
      _queryEmbedding,
      _activeEmbeddingModel,
      onStreamEvent,
    ) => {
      onStreamEvent?.({ type: "thinking" });
      onStreamEvent?.({ type: "narrative", delta: "First " });
      onStreamEvent?.({ type: "narrative", delta: "Second." });
      return {
        turn: {
          narrative: "First Second.",
          choices: ["Proceed"],
        },
      };
    };

    const provider = makeStubTurnProvider({
      generateTurn: (...args) => generateImpl(...args),
    });
    const manager = makeStubManager(provider);
    const { app, dataDir, baseUrl } = await createStreamServer(manager);

    // Pre-hijack validation via app.inject()
    const badRes = await app.inject({
      method: "POST",
      url: "/api/turn/stream",
      payload: { input: 123 },
    });
    expect(badRes.statusCode).toBe(400);

    const missingRes = await app.inject({
      method: "POST",
      url: "/api/turn/stream",
      payload: { playthroughId: "play_missing", input: "Hello" },
    });
    expect(missingRes.statusCode).toBe(404);

    const pt = createPlaythroughRecord(dataDir, "Route & Header Test");

    // Verify raw HTTP SSE headers on ephemeral TCP port
    const rawSseRes = await ORIGINAL_FETCH(`${baseUrl}/api/turn/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playthroughId: pt.id, input: "Check headers" }),
    });
    expect(rawSseRes.status).toBe(200);
    expect(rawSseRes.headers.get("content-type")?.toLowerCase()).toContain(
      "text/event-stream; charset=utf-8",
    );
    expect(rawSseRes.headers.get("cache-control")).toBe(
      "no-cache, no-transform",
    );
    expect(rawSseRes.headers.get("x-accel-buffering")).toBe("no");
    await rawSseRes.text();

    // Verify sendTurn routing with and without onStreamEvent
    const { calledUrls } = stubFetchToBaseUrl(baseUrl);
    const streamedEvents: TurnStreamEvent[] = [];
    const streamRes = await sendTurn(pt.id, "hi", true, undefined, {
      onStreamEvent: (ev) => streamedEvents.push(ev),
    });
    expect(calledUrls.at(-1)).toBe("/api/turn/stream");
    expect(streamedEvents[0]).toEqual({ type: "thinking" });
    expect(streamedEvents.slice(1).every((e) => e.type === "narrative")).toBe(
      true,
    );
    const joinedDeltas = streamedEvents
      .filter(
        (e): e is { type: "narrative"; delta: string } =>
          e.type === "narrative",
      )
      .map((e) => e.delta)
      .join("");
    expect(joinedDeltas).toBe("First Second.");
    expect(streamRes.narrative).toBe("First Second.");
    expect(streamRes.state.turn).toBe(2);

    const jsonRes = await sendTurn(pt.id, "hi", true);
    expect(calledUrls).toEqual(["/api/turn/stream", "/api/turn"]);
    expect(jsonRes.narrative).toBe("First Second.");
    expect(jsonRes.state.turn).toBe(3);

    // Error preservation across SSE boundary: TimeoutError -> 504, NonRetryableHttpError(401) -> 401, Error -> 502
    generateImpl = async () => {
      throw new TimeoutError(5000);
    };
    const err504 = await expectApiErrorStatus(
      sendTurn(pt.id, "timeout", true, undefined, { onStreamEvent: () => {} }),
      504,
    );
    expect(err504.message).toContain("timed out");

    generateImpl = async () => {
      throw new NonRetryableHttpError(401, "Unauthorized");
    };
    const err401 = await expectApiErrorStatus(
      sendTurn(pt.id, "unauth", true, undefined, { onStreamEvent: () => {} }),
      401,
    );
    expect(err401.message).toBe("Unauthorized");

    generateImpl = async () => {
      throw new Error("boom");
    };
    const err502 = await expectApiErrorStatus(
      sendTurn(pt.id, "boom", true, undefined, { onStreamEvent: () => {} }),
      502,
    );
    expect(err502.message).toBe("boom");
  });

  it("Stateful concurrency: concurrent truncate yields 409 SSE error leaving truncated disk state untouched; mid-stream client disconnect aborts side effects & releases locks", async () => {
    let generateImpl: TurnProvider["generateTurn"] = async () => ({
      turn: { narrative: "Seeded narrative." },
    });
    const generateCharacterSheetMock = vi.fn<
      TurnProvider["generateCharacterSheet"]
    >(async () => "[Species]: Human");
    const embedTextsMock = vi.fn<EmbeddingProvider["embedTexts"]>(async () => [
      [0.25],
    ]);

    const provider = makeStubTurnProvider({
      generateTurn: (...args) => generateImpl(...args),
    });
    const charProvider = makeStubTurnProvider({
      generateCharacterSheet: generateCharacterSheetMock,
    });
    const embedder: EmbeddingProvider = {
      providerId: "emb_stub",
      model: "text-embedding-3-small",
      embedTexts: embedTextsMock,
    };

    const manager = makeStubManager(provider, embedder, charProvider);
    const { dataDir, baseUrl } = await createStreamServer(manager);
    stubFetchToBaseUrl(baseUrl);

    // Subtest A: concurrent truncate -> 409 SSE error & disk state untouched
    const ptA = createPlaythroughRecord(dataDir, "Concurrent Truncate Test");
    const seededTurn = await sendTurn(ptA.id, "Turn 1", true);
    const assistantMsg = seededTurn.state.messages.find(
      (m) => m.role === "assistant",
    );
    if (!assistantMsg) {
      throw new Error("Expected seeded assistant message");
    }

    const turn2Started = createDeferred<void>();
    const turn2Gate = createDeferred<void>();
    generateImpl = async () => {
      turn2Started.resolve();
      await turn2Gate.promise;
      return {
        turn: { narrative: "Conflicting turn 2 narrative" },
      };
    };

    const turn2Promise = sendTurn(ptA.id, "Turn 2", true, undefined, {
      onStreamEvent: () => {},
    });
    await turn2Started.promise;

    const truncRes = await ORIGINAL_FETCH(
      `${baseUrl}/api/playthroughs/${ptA.id}/truncate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: assistantMsg.id }),
      },
    );
    expect(truncRes.status).toBe(200);

    const diskPathA = join(dataDir, ptA.id, `${ptA.id}.json`);
    const truncatedSnapshotBytes = readFileSync(diskPathA, "utf8");

    turn2Gate.resolve();
    const conflictErr = await expectApiErrorStatus(turn2Promise, 409);
    expect(conflictErr.message).toContain("timeline changed");
    expect(readFileSync(diskPathA, "utf8")).toBe(truncatedSnapshotBytes);
    expect(activeLockCount()).toBe(0);

    // Subtest B: mid-stream client disconnect aborts side effects & releases locks
    const ptB = createPlaythroughRecord(dataDir, "Disconnect Abort Test");
    generateImpl = async () => ({
      turn: {
        narrative: "Bram appears at the pier.",
        statePatch: {
          characterAddSimple: [
            {
              name: "Bram",
              description: "A lantern-bearing dockhand.",
              storyRole: "Watchman",
            },
          ],
        },
      },
    });
    await sendTurn(ptB.id, "Walk down to the pier.", true);
    const bram = getPlaythroughRecord(dataDir, ptB.id)?.characters.find(
      (c) => c.name === "Bram",
    );
    if (!bram) {
      throw new Error("Expected simple NPC Bram");
    }
    expect(bram.templateId).toBeUndefined();

    const diskPathB = join(dataDir, ptB.id, `${ptB.id}.json`);
    const diskBeforeDisconnect = readFileSync(diskPathB, "utf8");

    const firstDeltaReceived = createDeferred<void>();
    const serverAborted = createDeferred<void>();
    let capturedServerSignal: AbortSignal | undefined;

    generateImpl = async (
      _input,
      _state,
      _choices,
      _promptConfig,
      signal,
      _regex,
      _queryEmbedding,
      _activeEmbeddingModel,
      onStreamEvent,
    ) => {
      capturedServerSignal = signal;
      embedTextsMock.mockClear();
      generateCharacterSheetMock.mockClear();
      signal?.addEventListener("abort", () => serverAborted.resolve(), {
        once: true,
      });
      onStreamEvent?.({ type: "narrative", delta: "Partial chunk " });
      await serverAborted.promise;
      return {
        turn: {
          narrative: "Should never commit after disconnect",
          statePatch: {
            characterFleshOut: { characterId: bram.id },
            memoryEvents: [
              {
                type: "event",
                summary: "Should not embed after disconnect",
                importance: 4,
                tags: [],
              },
            ],
          },
        },
      };
    };

    const clientController = new AbortController();
    const disconnectPromise = sendTurn(
      ptB.id,
      "Speak to Bram.",
      true,
      clientController.signal,
      {
        onStreamEvent: (ev) => {
          if (ev.type === "narrative") {
            firstDeltaReceived.resolve();
          }
        },
      },
    );
    // Attach rejection assertion immediately to avoid unhandled rejection before awaiting.
    const disconnectAssertion = expect(disconnectPromise).rejects.toMatchObject(
      {
        name: "AbortError",
      },
    );

    await firstDeltaReceived.promise;
    clientController.abort();

    await disconnectAssertion;
    await serverAborted.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(capturedServerSignal?.aborted).toBe(true);
    expect(generateCharacterSheetMock).toHaveBeenCalledTimes(0);
    expect(embedTextsMock).toHaveBeenCalledTimes(0);
    expect(readFileSync(diskPathB, "utf8")).toBe(diskBeforeDisconnect);
    expect(activeLockCount()).toBe(0);
  });

  it("sendTurnStream: malformed done/JSON payloads, error status clamping, premature EOF, and post-done clean EOF abort", async () => {
    const encoder = new TextEncoder();

    const stubResponse = (resFactory: () => Response) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => resFactory()),
      );
    };

    // 1. Malformed event: done JSON -> ApiError(502)
    stubResponse(
      () =>
        new Response("event: done\ndata: {bad\n\n", {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        }),
    );
    await expectApiErrorStatus(
      sendTurn("pt_wire", "hi", true, undefined, { onStreamEvent: () => {} }),
      502,
    );

    // 2. Missing/null state in SSE done -> ApiError(502)
    stubResponse(
      () =>
        new Response('event: done\ndata: {"narrative":"hi","state":null}\n\n', {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        }),
    );
    await expectApiErrorStatus(
      sendTurn("pt_wire", "hi", true, undefined, { onStreamEvent: () => {} }),
      502,
    );

    // 3. Missing state in 200 application/json fallback -> ApiError(502)
    stubResponse(
      () =>
        new Response('{"narrative":"hi"}', {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expectApiErrorStatus(
      sendTurn("pt_wire", "hi", true, undefined, { onStreamEvent: () => {} }),
      502,
    );

    // 4. event: error status clamping for invalid statuses & preserving valid 409
    const invalidErrorFrames = [
      '{"error":"zero","status":0}',
      '{"error":"too high","status":999}',
      '{"error":"string status","status":"500"}',
      '{"error":"float status","status":123.4}',
      "raw err",
    ];
    for (const dataPayload of invalidErrorFrames) {
      stubResponse(
        () =>
          new Response(`event: error\ndata: ${dataPayload}\n\n`, {
            status: 200,
            headers: { "Content-Type": "text/event-stream; charset=utf-8" },
          }),
      );
      const err = await expectApiErrorStatus(
        sendTurn("pt_wire", "hi", true, undefined, { onStreamEvent: () => {} }),
        502,
      );
      if (dataPayload === "raw err") {
        expect(err.message).toBe("raw err");
      }
    }

    stubResponse(
      () =>
        new Response(
          'event: error\ndata: {"error":"timeline conflict","status":409}\n\n',
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream; charset=utf-8" },
          },
        ),
    );
    const conflictErr = await expectApiErrorStatus(
      sendTurn("pt_wire", "hi", true, undefined, { onStreamEvent: () => {} }),
      409,
    );
    expect(conflictErr.message).toBe("timeline conflict");

    // 5a. Premature EOF (only event: narrative, un-aborted) -> ApiError(502)
    stubResponse(
      () =>
        new Response('event: narrative\ndata: {"delta":"incomplete"}\n\n', {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        }),
    );
    await expectApiErrorStatus(
      sendTurn("pt_wire", "hi", true, undefined, { onStreamEvent: () => {} }),
      502,
    );

    // 5b. Premature EOF with signal.aborted === true -> AbortError
    const abortPremature = new AbortController();
    stubResponse(() => {
      let pullStep = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(streamController) {
          pullStep += 1;
          if (pullStep === 1) {
            streamController.enqueue(
              encoder.encode('event: narrative\ndata: {"delta":"part"}\n\n'),
            );
            return;
          }
          abortPremature.abort();
          streamController.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    });
    await expect(
      sendTurn("pt_wire", "hi", true, abortPremature.signal, {
        onStreamEvent: () => {},
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    // 6. event: done lands, then controller.abort(), then clean EOF -> resolves finalResponse
    const abortPostDone = new AbortController();
    const expectedDone = makeTurnResponse("pt_wire", "Committed final prose");
    stubResponse(() => {
      let pullStep = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(streamController) {
          pullStep += 1;
          if (pullStep === 1) {
            streamController.enqueue(
              encoder.encode(
                `event: done\ndata: ${JSON.stringify(expectedDone)}\n\n`,
              ),
            );
            return;
          }
          abortPostDone.abort();
          streamController.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    });
    const resolved = await sendTurn(
      "pt_wire",
      "hi",
      true,
      abortPostDone.signal,
      {
        onStreamEvent: () => {},
      },
    );
    expect(resolved).toEqual(expectedDone);
  });

  it("sendTurnStream: reader.read() throwing AbortError AFTER event: done landed must still resolve finalResponse", async () => {
    const abortController = new AbortController();
    const encoder = new TextEncoder();
    const finalResponse = makeTurnResponse(
      "pt_done_abort",
      "Committed before socket abort",
    );
    let pullCount = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(streamController) {
        pullCount += 1;
        if (pullCount === 1) {
          streamController.enqueue(
            encoder.encode(
              `event: done\ndata: ${JSON.stringify(finalResponse)}\n\n`,
            ),
          );
          return;
        }
        abortController.abort();
        const abortErr = new Error("Aborted after done");
        abortErr.name = "AbortError";
        streamController.error(abortErr);
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }),
    );

    const result = await sendTurn(
      "pt_done_abort",
      "Commit me",
      true,
      abortController.signal,
      { onStreamEvent: () => {} },
    );
    expect(result).toEqual(finalResponse);
  });

  it("createPlaythroughStore: RAF batching, thinking dedup/latch, atomic done commit, Node sync fallback, A->B->A epoch fence, and non-AbortError cancel", async () => {
    // Subtest A: manual RAF queue, thinking dedup/latch, atomic done commit, draft clear, auto-image, stale RAF no-op
    {
      const raf = installManualRaf();
      const { overrides, spies } = makeStubStoreDeps();
      preferencesStore.setState((prev) => ({
        chat: {
          ...prev.chat,
          autoImageAfterTurn: true,
          imagePromptPreview: false,
        },
      }));
      try {
        const store = createPlaythroughStore(overrides);
        const ptA = makePlaythrough("pt_a", { turn: 0 });
        store.getState().resetTurnState(ptA);
        await flushMicrotasks();

        const turn1Def = createDeferred<TurnResponse>();
        let onStreamEvent1: ((ev: TurnStreamEvent) => void) | undefined;
        spies.sendTurn.mockImplementationOnce(
          (_id, _input, _choices, _signal, opts) => {
            onStreamEvent1 = opts?.onStreamEvent;
            return turn1Def.promise;
          },
        );

        const snapshots: Array<{
          playthroughTurn: number | null;
          streamingTurn: PlaythroughStoreState["streamingTurn"];
        }> = [];
        let notifyCount = 0;
        const unsub = store.subscribe((state) => {
          notifyCount += 1;
          snapshots.push({
            playthroughTurn: state.playthrough?.turn ?? null,
            streamingTurn: state.streamingTurn,
          });
        });

        store.getState().setInput("Open the lantern gate");
        spies.saveDraft.mockClear();
        const sendPromise1 = store.getState().handleSend();

        const countBeforeThinking = notifyCount;
        onStreamEvent1?.({ type: "thinking" });
        expect(store.getState().streamingTurn?.thinking).toBe(true);
        expect(notifyCount).toBe(countBeforeThinking + 1);

        // Duplicate thinking is deduped
        onStreamEvent1?.({ type: "thinking" });
        expect(notifyCount).toBe(countBeforeThinking + 1);

        // Pre-RAF delta queued; thinking while deltas are pending is ignored
        onStreamEvent1?.({ type: "narrative", delta: "Alpha " });
        expect(store.getState().streamingTurn?.narrative).toBe("");
        onStreamEvent1?.({ type: "thinking" });
        expect(notifyCount).toBe(countBeforeThinking + 1);

        // Flush RAF #1 -> thinking clears and narrative commits
        raf.flushAll();
        expect(store.getState().streamingTurn).toMatchObject({
          thinking: false,
          narrative: "Alpha ",
        });

        // Post-RAF thinking after narrative flushed is ignored
        const countAfterFlush1 = notifyCount;
        onStreamEvent1?.({ type: "thinking" });
        expect(store.getState().streamingTurn?.thinking).toBe(false);
        expect(notifyCount).toBe(countAfterFlush1);

        // Queue second RAF handle, capture its callback, then settle done before RAF fires
        onStreamEvent1?.({ type: "narrative", delta: "Beta" });
        const rafHandle2 = raf.requestSpy.mock.results.at(-1)?.value as number;
        const staleRafCb = raf.getCallback(rafHandle2);
        expect(staleRafCb).toBeTypeOf("function");

        const committed1 = makeTurnResponse("pt_a", "Alpha Beta", 1);
        spies.generateMessageImage.mockResolvedValueOnce({
          playthrough: committed1.state,
          image: {
            file: "generated.png",
            prompt: "lantern courtyard",
            providerId: "img_stub",
            model: "gpt-image-1",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          promptUsed: "lantern courtyard",
          negativeUsed: "blurry",
        });
        turn1Def.resolve(committed1);
        await sendPromise1;
        await flushMicrotasks(12);

        expect(raf.cancelSpy).toHaveBeenCalledWith(rafHandle2);
        expect(store.getState().playthrough?.turn).toBe(1);
        expect(store.getState().streamingTurn).toBeNull();
        expect(spies.saveDraft).toHaveBeenCalledWith("pt_a", "");
        expect(spies.generateMessageImage).toHaveBeenCalledTimes(1);

        // Atomic done commit: streamingTurn clears in the exact snapshot where turn commits to 1
        const firstCommitIdx = snapshots.findIndex(
          (s) => s.playthroughTurn === 1,
        );
        expect(firstCommitIdx).toBeGreaterThan(0);
        expect(snapshots[firstCommitIdx - 1]).toMatchObject({
          playthroughTurn: 0,
          streamingTurn: { thinking: false, narrative: "Alpha " },
        });
        expect(
          snapshots
            .slice(firstCommitIdx)
            .every((s) => s.streamingTurn === null),
        ).toBe(true);

        // Stale RAF callback post-done is a complete no-op
        const countPostDone = notifyCount;
        staleRafCb?.(32);
        expect(notifyCount).toBe(countPostDone);
        expect(store.getState().streamingTurn).toBeNull();
        expect(store.getState().playthrough?.turn).toBe(1);

        // Also verify pre-RAF thinking is ignored when thinking was NOT yet true (pendingDeltas > 0)
        preferencesStore.setState((prev) => ({
          chat: { ...prev.chat, autoImageAfterTurn: false },
        }));
        const turn2Def = createDeferred<TurnResponse>();
        let onStreamEvent2: ((ev: TurnStreamEvent) => void) | undefined;
        spies.sendTurn.mockImplementationOnce(
          (_id, _input, _choices, _signal, opts) => {
            onStreamEvent2 = opts?.onStreamEvent;
            return turn2Def.promise;
          },
        );
        store.getState().setInput("Second action");
        const sendPromise2 = store.getState().handleSend();
        onStreamEvent2?.({ type: "narrative", delta: "Direct prose" });
        onStreamEvent2?.({ type: "thinking" });
        expect(store.getState().streamingTurn).toBeNull();
        raf.flushAll();
        expect(store.getState().streamingTurn).toMatchObject({
          thinking: false,
          narrative: "Direct prose",
        });
        turn2Def.resolve(makeTurnResponse("pt_a", "Direct prose", 2));
        await sendPromise2;
        unsub();
      } finally {
        preferencesStore.getState().resetForTests();
      }
    }

    // Subtest B: Node sync fallback when requestAnimationFrame is undefined
    {
      vi.stubGlobal("requestAnimationFrame", undefined);
      vi.stubGlobal("cancelAnimationFrame", undefined);
      const { overrides, spies } = makeStubStoreDeps();
      const store = createPlaythroughStore(overrides);
      store.getState().resetTurnState(makePlaythrough("pt_sync", { turn: 0 }));
      await flushMicrotasks();

      const def = createDeferred<TurnResponse>();
      let onStreamEvent: ((ev: TurnStreamEvent) => void) | undefined;
      spies.sendTurn.mockImplementationOnce(
        (_id, _input, _choices, _signal, opts) => {
          onStreamEvent = opts?.onStreamEvent;
          return def.promise;
        },
      );

      store.getState().setInput("Sync turn");
      const sendPromise = store.getState().handleSend();
      onStreamEvent?.({ type: "narrative", delta: "Sync1 " });
      expect(store.getState().streamingTurn?.narrative).toBe("Sync1 ");
      onStreamEvent?.({ type: "narrative", delta: "Sync2" });
      expect(store.getState().streamingTurn?.narrative).toBe("Sync1 Sync2");

      def.resolve(makeTurnResponse("pt_sync", "Sync1 Sync2", 1));
      await sendPromise;
      expect(store.getState().streamingTurn).toBeNull();
      expect(store.getState().playthrough?.turn).toBe(1);
    }

    // Subtest C: A -> B -> A re-entry epoch fence ignores stale stream events & stale promise
    {
      installManualRaf();
      const { overrides, spies } = makeStubStoreDeps();
      const store = createPlaythroughStore(overrides);
      const ptA = makePlaythrough("ptA", { turn: 1 });
      const ptB = makePlaythrough("ptB", { turn: 1 });

      store.getState().resetTurnState(ptA);
      await flushMicrotasks();
      store.getState().setInput("Old A prompt");

      const oldADef = createDeferred<TurnResponse>();
      let oldAStreamEvent: ((ev: TurnStreamEvent) => void) | undefined;
      spies.sendTurn.mockImplementationOnce(
        (_id, _input, _choices, _signal, opts) => {
          oldAStreamEvent = opts?.onStreamEvent;
          return oldADef.promise;
        },
      );

      const pOldA = store.getState().handleSend();
      store.getState().resetTurnState(ptB);
      store.getState().resetTurnState(ptA);
      await flushMicrotasks();

      oldAStreamEvent?.({ type: "thinking" });
      oldAStreamEvent?.({ type: "narrative", delta: "STALE DELTA" });
      expect(store.getState().streamingTurn).toBeNull();

      oldADef.resolve(makeTurnResponse("ptA", "STALE COMMIT", 99));
      await pOldA;
      await flushMicrotasks();

      expect(store.getState().streamingTurn).toBeNull();
      expect(store.getState().playthrough?.id).toBe("ptA");
      expect(store.getState().playthrough?.turn).toBe(1);
    }

    // Subtest D: non-AbortError rejection while signal.aborted === true still resolves as cancelled
    {
      const { overrides, spies } = makeStubStoreDeps();
      const store = createPlaythroughStore(overrides);
      store.getState().resetTurnState(makePlaythrough("pt_cancel_err"));
      await flushMicrotasks();

      const def = createDeferred<TurnResponse>();
      let capturedSignal: AbortSignal | undefined;
      spies.sendTurn.mockImplementationOnce((_id, _input, _choices, signal) => {
        capturedSignal = signal;
        return def.promise;
      });

      store.getState().setInput("Restore me on cancel");
      const sendPromise = store.getState().handleSend();
      store.getState().handleCancel();
      expect(capturedSignal?.aborted).toBe(true);

      def.reject(new TypeError("network reset"));
      await sendPromise;

      expect(store.getState().input).toBe("Restore me on cancel");
      expect(store.getState().cancelledNotice).toBe(
        "Response cancelled — message restored to input.",
      );
      expect(store.getState().failedNotice).toBeNull();
      expect(store.getState().loading).toBe(false);
    }
  });

  it("Scale: 100 rapid deltas coalesce into 1 RAF flush in exact 000..099 order; mid-frame cancel drops queued deltas", async () => {
    const raf = installManualRaf();
    const { overrides, spies } = makeStubStoreDeps();
    const store = createPlaythroughStore(overrides);
    store.getState().resetTurnState(makePlaythrough("pt_scale", { turn: 0 }));
    await flushMicrotasks();

    // Part 1: 100 rapid deltas coalesce into 1 RAF flush in exact order
    const def1 = createDeferred<TurnResponse>();
    let onStreamEvent1: ((ev: TurnStreamEvent) => void) | undefined;
    spies.sendTurn.mockImplementationOnce(
      (_id, _input, _choices, _signal, opts) => {
        onStreamEvent1 = opts?.onStreamEvent;
        return def1.promise;
      },
    );

    store.getState().setInput("Burst 100 deltas");
    const sendPromise1 = store.getState().handleSend();

    let notifyCount = 0;
    const unsub1 = store.subscribe(() => {
      notifyCount += 1;
    });

    const parts: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const token = `[${String(i).padStart(3, "0")}]`;
      parts.push(token);
      onStreamEvent1?.({ type: "narrative", delta: token });
    }

    expect(raf.requestSpy).toHaveBeenCalledTimes(1);
    expect(notifyCount).toBe(0);
    expect(store.getState().streamingTurn).toBeNull();

    raf.flushAll();
    expect(notifyCount).toBe(1);
    expect(store.getState().streamingTurn?.narrative).toBe(parts.join(""));

    unsub1();
    def1.resolve(makeTurnResponse("pt_scale", parts.join(""), 1));
    await sendPromise1;

    // Part 2: 25 deltas followed by handleCancel() before RAF fires
    raf.requestSpy.mockClear();
    raf.cancelSpy.mockClear();

    let onStreamEvent2: ((ev: TurnStreamEvent) => void) | undefined;
    spies.sendTurn.mockImplementationOnce(
      (_id, _input, _choices, signal, opts) => {
        onStreamEvent2 = opts?.onStreamEvent;
        return new Promise<TurnResponse>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              const err = new Error("Request aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        });
      },
    );

    store.getState().setInput("Drop queued deltas");
    const sendPromise2 = store.getState().handleSend();

    const seenNarratives: Array<string | null> = [];
    let cancelledPhase = false;
    let postCancelUpdates = 0;
    const unsub2 = store.subscribe((state) => {
      seenNarratives.push(state.streamingTurn?.narrative ?? null);
      if (cancelledPhase) {
        postCancelUpdates += 1;
      }
    });

    for (let i = 0; i < 25; i += 1) {
      onStreamEvent2?.({
        type: "narrative",
        delta: `[drop${String(i).padStart(2, "0")}]`,
      });
    }

    expect(raf.requestSpy).toHaveBeenCalledTimes(1);
    const rafHandle = raf.requestSpy.mock.results[0]?.value as number;
    const cancelledCallback = raf.getCallback(rafHandle);
    expect(cancelledCallback).toBeTypeOf("function");

    store.getState().handleCancel();
    await sendPromise2;

    expect(raf.cancelSpy).toHaveBeenCalledWith(rafHandle);
    expect(store.getState().streamingTurn).toBeNull();
    expect(seenNarratives.some((n) => n?.includes("[drop"))).toBe(false);

    cancelledPhase = true;
    cancelledCallback?.(16);
    expect(postCancelUpdates).toBe(0);
    expect(store.getState().streamingTurn).toBeNull();
    unsub2();
  });
});
