import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveContinueTurn } from "../src/client/engine/playthroughSession";
import { takeTurnSnapshot } from "../src/engine/engine";
import { formatPlaythroughAsMarkdown } from "../src/engine/storyExport";
import type { Playthrough, PromptConfig } from "../src/schemas";
import { saveImageBytes } from "../src/server/imageStore";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import { activeLockCount } from "../src/server/playthroughLock";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import type { ProviderManager } from "../src/server/providerManager";
import { turnRoutes } from "../src/server/routes/turns";
import {
  branchPlaythroughRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  executeTurn,
  insertManualMessage,
  retryAssistantTurn,
  selectHeadSwipeAction,
  truncateChat,
  validateRetryTarget,
} from "../src/server/turnActions";

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

const MINIMAL_PROMPT_CONFIG: PromptConfig = {
  modules: {
    turn: [
      {
        id: "sys_main",
        name: "System",
        description: "Core narrator prompt",
        enabled: true,
        order: 1,
        content: "You are the narrator.",
        role: "system",
      },
    ],
  },
};

function makeResolvedConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "prov_test_9b",
    label: "Test 9B Provider",
    baseUrl: "https://mock-llm.local/v1",
    apiKey: "test-key",
    model: "test-model-9b",
    temperature: 0.7,
    maxTokens: 512,
    contextWindow: 8192,
    maxRetries: 0,
    timeoutMs: 30_000,
    ...overrides,
  };
}

function makeStubTurnProvider(overrides: Partial<TurnProvider>): TurnProvider {
  return Object.assign(new MockProvider(), overrides);
}

function makeStubManager(options: {
  provider?: TurnProvider;
  resolvedConfig?: ResolvedProviderConfig | null;
  fetchImpl?: typeof fetch;
}): ProviderManager {
  const provider = options.provider ?? new MockProvider();
  const stub = {
    getProvider: () => provider,
    resolveTaskProvider: () => provider,
    resolveTaskProviderConfig: () => options.resolvedConfig ?? null,
    getFetchImpl: () => options.fetchImpl ?? fetch,
    getContextWindow: () => options.resolvedConfig?.contextWindow ?? 32768,
    getMaxTokens: () => options.resolvedConfig?.maxTokens ?? 1200,
    characterTextProviderId: () => null,
    getEmbeddingProvider: () => null,
    activeEmbeddingModel: () => null,
    imageConnection: () => null,
    imageConnectionById: () => null,
    resolveImagePromptConfig: () => null,
  };
  return stub as unknown as ProviderManager;
}

function createTempDirs() {
  const root = mkdtempSync(join(tmpdir(), "bl-phase9b-conc-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const settingsDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });
  return { root, dataDir, imagesDir, settingsDir };
}

async function createTestApp(manager: ProviderManager) {
  const { dataDir, imagesDir, settingsDir } = createTempDirs();
  const app = Fastify({ forceCloseConnections: true });
  apps.push(app);
  await app.register(turnRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    manager,
  });
  await app.ready();
  return { app, dataDir, imagesDir, settingsDir };
}

function makeTinyPngBase64(seedByte: number): string {
  const buf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, seedByte & 0xff,
  ]);
  return buf.toString("base64");
}

function makeChatCompletionResponse(content: string, model = "test-model-9b") {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function extractDoneSsePayload<T>(sseBody: string): T {
  const frames = sseBody.split(/\r?\n\r?\n/);
  for (const frame of frames) {
    const lines = frame.split(/\r?\n/);
    const eventLine = lines.find((l) => l.startsWith("event:"));
    const dataLine = lines.find((l) => l.startsWith("data:"));
    if (eventLine?.slice(6).trim() === "done" && dataLine) {
      return JSON.parse(dataLine.slice(5).trim()) as T;
    }
  }
  throw new Error(`Expected SSE frame with event: done in:\n${sseBody}`);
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

type SequenceOp =
  | "manual_user"
  | "manual_assistant"
  | "execute_turn"
  | "retry_swipe"
  | "truncate";

async function runSeededSequence(
  seed: number,
  dirs: { dataDir: string; imagesDir: string },
) {
  const rng = mulberry32(seed);
  const pt = createPlaythroughRecord(dirs.dataDir, "Deterministic Sequence");
  const ops: SequenceOp[] = [];

  for (let step = 0; step < 12; step += 1) {
    const current = getPlaythroughRecord(dirs.dataDir, pt.id)!;
    const lastMsg = current.messages[current.messages.length - 1];
    const canRetry = Boolean(
      lastMsg &&
        lastMsg.role === "assistant" &&
        validateRetryTarget(current, lastMsg.id).ok,
    );
    const canTruncate = current.messages.length >= 3;

    const available: SequenceOp[] = [
      "manual_user",
      "manual_assistant",
      "execute_turn",
      ...(canRetry ? (["retry_swipe"] as const) : []),
      ...(canTruncate ? (["truncate"] as const) : []),
    ];
    const op = available[Math.floor(rng() * available.length)];
    ops.push(op);

    if (op === "manual_user") {
      const res = insertManualMessage(
        dirs.dataDir,
        pt.id,
        "user",
        `Manual user step ${step}`,
        dirs.imagesDir,
      );
      expect(res.ok).toBe(true);
    } else if (op === "manual_assistant") {
      const res = insertManualMessage(
        dirs.dataDir,
        pt.id,
        "assistant",
        `Manual assistant step ${step}`,
        dirs.imagesDir,
      );
      expect(res.ok).toBe(true);
    } else if (op === "execute_turn") {
      const detProvider = makeStubTurnProvider({
        async generateTurn(): Promise<ProviderTurn> {
          return {
            turn: {
              narrative: `AI narrative step ${step}`,
              statePatch: {
                worldStateAdd: [
                  { name: `Event-${step}`, description: `Desc-${step}` },
                ],
              },
            },
          };
        },
      });
      const turnRes = await executeTurn(
        current,
        `Turn input step ${step}`,
        detProvider,
        false,
        32768,
        undefined,
        MINIMAL_PROMPT_CONFIG,
      );
      updatePlaythroughRecord(dirs.dataDir, turnRes.state);
    } else if (op === "retry_swipe") {
      const swipeProvider = makeStubTurnProvider({
        async generateTurn(): Promise<ProviderTurn> {
          return {
            turn: {
              narrative: `Swiped narrative step ${step}`,
              statePatch: {
                worldStateAdd: [
                  { name: `Swipe-${step}`, description: `SwipeDesc-${step}` },
                ],
              },
            },
          };
        },
      });
      const retryRes = await retryAssistantTurn(
        dirs.dataDir,
        pt.id,
        lastMsg!.id,
        swipeProvider,
        false,
        32768,
        undefined,
        MINIMAL_PROMPT_CONFIG,
        dirs.imagesDir,
        undefined,
        undefined,
        null,
        undefined,
        { mode: "swipe" },
      );
      expect(retryRes.ok).toBe(true);
    } else {
      const recentWindow = Math.min(2, current.messages.length - 1);
      const targetIdx = Math.max(
        1,
        current.messages.length - 1 - Math.floor(rng() * recentWindow),
      );
      const truncRes = truncateChat(
        dirs.dataDir,
        pt.id,
        current.messages[targetIdx].id,
        dirs.imagesDir,
      );
      expect(truncRes.ok).toBe(true);
    }

    const after = getPlaythroughRecord(dirs.dataDir, pt.id)!;
    expect(after.turn).toBe(after.messages.at(-1)?.turn ?? 0);
    const liveMessageIds = new Set(after.messages.map((m) => m.id));
    for (const snapId of Object.keys(after.snapshots ?? {})) {
      expect(liveMessageIds.has(snapId)).toBe(true);
    }
  }

  const finalState = getPlaythroughRecord(dirs.dataDir, pt.id)!;
  return {
    ops,
    turn: finalState.turn,
    messages: finalState.messages.map((m) => ({
      role: m.role,
      content: m.content,
      turn: m.turn,
    })),
    worldStateNames: finalState.worldState.map((w) => w.name),
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 9B: Manual Insert Boundary Matrix, Pre-Manual Branching, OOC Loop & Concurrency", () => {
  it("insertManualMessage_TurnZeroBlankMatrixActiveSwipeIndex1AndContinueResolution", async () => {
    // ── 1. HTTP validation matrix on POST /api/playthroughs/:id/messages/manual ──
    const { app, dataDir } = await createTestApp(makeStubManager({}));
    const httpPt = createPlaythroughRecord(dataDir, "Manual HTTP Matrix");

    for (const payload of [
      { role: "user", content: "" },
      { role: "assistant", content: "\r\n\t " },
      { role: "user" },
    ]) {
      const invalidRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${httpPt.id}/messages/manual`,
        payload,
      });
      expect(invalidRes.statusCode).toBe(400);
    }

    const afterInvalids = getPlaythroughRecord(dataDir, httpPt.id)!;
    expect(afterInvalids.turn).toBe(0);
    expect(afterInvalids.messages).toEqual([]);

    const trimmedRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${httpPt.id}/messages/manual`,
      payload: {
        role: "assistant",
        content: "  \nLine one\n\nLine two\t  ",
      },
    });
    expect(trimmedRes.statusCode).toBe(200);
    const trimmedBody = trimmedRes.json() as {
      state: Playthrough;
      message: Playthrough["messages"][number];
    };
    expect(trimmedBody.message.content).toBe("Line one\n\nLine two");
    expect(trimmedBody.state.turn).toBe(1);

    // ── 2. Blank playthrough (turn === 0, messages === []) ──
    const { dataDir: blankDir, imagesDir: blankImgDir } = createTempDirs();
    const blankPt = createPlaythroughRecord(blankDir, "Blank Solo Manual");
    expect(blankPt.turn).toBe(0);
    expect(blankPt.messages).toEqual([]);

    const soloAsst = insertManualMessage(
      blankDir,
      blankPt.id,
      "assistant",
      "Solo narrator intro",
      blankImgDir,
    );
    expect(soloAsst.ok).toBe(true);
    if (!soloAsst.ok) return;
    expect(soloAsst.message.turn).toBe(1);
    expect(soloAsst.state.snapshots?.[soloAsst.message.id]?.turn).toBe(0);
    expect(resolveContinueTurn(soloAsst.state.messages)?.mode).toBe(
      "continue_scene",
    );

    const soloRetry = await retryAssistantTurn(
      blankDir,
      blankPt.id,
      soloAsst.message.id,
      new MockProvider(),
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
      blankImgDir,
    );
    expect(soloRetry.ok).toBe(false);
    if (!soloRetry.ok) {
      expect(soloRetry.status).toBe(400);
    }
    const intactRecord = getPlaythroughRecord(blankDir, blankPt.id)!;
    expect(intactRecord.turn).toBe(1);
    expect(intactRecord.messages.map((m) => m.id)).toEqual([
      soloAsst.message.id,
    ]);

    const truncatedBlank = truncateChat(
      blankDir,
      blankPt.id,
      soloAsst.message.id,
      blankImgDir,
    );
    expect(truncatedBlank.ok).toBe(true);
    if (!truncatedBlank.ok) return;
    expect(truncatedBlank.state.turn).toBe(0);
    expect(truncatedBlank.state.messages).toEqual([]);
    expect(truncatedBlank.state.snapshots).toEqual({});

    const manualUser = insertManualMessage(
      blankDir,
      blankPt.id,
      "user",
      "I open the oak shutters.",
      blankImgDir,
    );
    expect(manualUser.ok).toBe(true);
    if (!manualUser.ok) return;
    expect(resolveContinueTurn(manualUser.state.messages)?.mode).toBe("reply");

    // ── 3. Switched non-zero swipe head (activeIndex === 1) ──
    const { dataDir: swipeDir, imagesDir: swipeImgDir } = createTempDirs();
    const swipePt = createPlaythroughRecord(
      swipeDir,
      "Switched Non-Zero Swipe Head",
    );
    const ptImgDir = playthroughImagesDir(swipeDir, swipePt.id);
    const img0 = saveImageBytes(
      Buffer.from(makeTinyPngBase64(101), "base64"),
      "image/png",
      ptImgDir,
    ).file;
    const img1 = saveImageBytes(
      Buffer.from(makeTinyPngBase64(102), "base64"),
      "image/png",
      ptImgDir,
    ).file;

    const preHeadSnapshot = takeTurnSnapshot(swipePt);
    const msgU1 = {
      id: "msg_u1",
      role: "user" as const,
      content: "Describe the skyline.",
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: 1,
    };
    const msgA1Take0 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "Take Zero skyline",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
      images: [
        {
          file: img0,
          prompt: "take zero",
          providerId: "img",
          model: "m",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    const msgA1Take1 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "Take One skyline",
      createdAt: "2026-01-01T00:00:02.000Z",
      turn: 1,
      images: [
        {
          file: img1,
          prompt: "take one",
          providerId: "img",
          model: "m",
          createdAt: "2026-01-01T00:00:02.000Z",
        },
      ],
    };

    swipePt.turn = 1;
    swipePt.worldState = [
      { id: "ws1", name: "Take One", description: "d1" },
    ];
    swipePt.messages = [msgU1, msgA1Take1];
    swipePt.snapshots = { [msgA1Take1.id]: preHeadSnapshot };
    swipePt.headSwipeState = {
      messageId: msgA1Take1.id,
      activeIndex: 1,
      candidates: [
        {
          message: msgA1Take0,
          turn: 1,
          retroactiveDelta: {
            worldStateAdded: [
              { id: "ws0", name: "Take Zero", description: "d0" },
            ],
          },
        },
        {
          message: msgA1Take1,
          turn: 1,
          retroactiveDelta: {
            worldStateAdded: [
              { id: "ws1", name: "Take One", description: "d1" },
            ],
          },
        },
      ],
    };
    updatePlaythroughRecord(swipeDir, swipePt);

    expect(existsSync(join(ptImgDir, img0))).toBe(true);
    expect(existsSync(join(ptImgDir, img1))).toBe(true);

    const epilogueRes = insertManualMessage(
      swipeDir,
      swipePt.id,
      "assistant",
      "Manual epilogue",
      swipeImgDir,
    );
    expect(epilogueRes.ok).toBe(true);
    if (!epilogueRes.ok) return;

    expect(epilogueRes.state.headSwipeState).toBeUndefined();
    expect(existsSync(join(ptImgDir, img1))).toBe(true);
    expect(existsSync(join(ptImgDir, img0))).toBe(false);
    expect(
      epilogueRes.state.snapshots?.[epilogueRes.message.id]?.worldState.map(
        (w) => w.name,
      ),
    ).toEqual(["Take One"]);
  });

  it("manualInsert_PreManualBranchAndSwipeRollback_PreservesTurnCounterAndWorldStateParity", async () => {
    const { dataDir, imagesDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Branch & Swipe Parity");
    const ptImgDir = playthroughImagesDir(dataDir, pt.id);

    // Step 1: Turn 1 adding Harbor Fog + img_take0 + embedded memory event
    const turn1Provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: {
            narrative: "Fog settles over the harbor pier.",
            statePatch: {
              worldStateAdd: [
                { name: "Harbor Fog", description: "Thick mist" },
              ],
            },
          },
        };
      },
    });
    const turn1 = await executeTurn(
      pt,
      "Walk onto the harbor pier.",
      turn1Provider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    expect(turn1.state.turn).toBe(1);
    const u1 = turn1.state.messages[0];
    const a1 = turn1.state.messages[1];
    const imgTake0 = saveImageBytes(
      Buffer.from(makeTinyPngBase64(51), "base64"),
      "image/png",
      ptImgDir,
    ).file;
    a1.images = [
      {
        file: imgTake0,
        prompt: "harbor fog",
        providerId: "img",
        model: "m",
        createdAt: "2026-01-01T00:00:01.000Z",
      },
    ];
    turn1.state.memoryEvents.push({
      id: "ev_harbor_fog",
      playthroughId: pt.id,
      branchId: pt.branchId,
      turn: 1,
      type: "discovery",
      summary: "Anchored skiffs bob beneath the fog",
      importance: 3,
      tags: ["harbor", "fog"],
      embedding: [0.2, 0.4],
      embeddingModel: "embed-v1",
      createdAt: "2026-01-01T00:00:01.000Z",
    });
    updatePlaythroughRecord(dataDir, turn1.state);

    // Step 2: Swipe retry on a1 adding Swiped Mist + img_take1, then switch back to index 0
    const swipeProvider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: {
            narrative: "Swiped alternate mist curls around the pilings.",
            statePatch: {
              worldStateAdd: [{ name: "Swiped Mist", description: "Alt" }],
            },
          },
        };
      },
    });
    const swiped = await retryAssistantTurn(
      dataDir,
      pt.id,
      a1.id,
      swipeProvider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
      imagesDir,
      undefined,
      undefined,
      null,
      undefined,
      { mode: "swipe" },
    );
    expect(swiped.ok).toBe(true);
    if (!swiped.ok) return;

    const imgTake1 = saveImageBytes(
      Buffer.from(makeTinyPngBase64(52), "base64"),
      "image/png",
      ptImgDir,
    ).file;
    const take1ImageRef = {
      file: imgTake1,
      prompt: "swiped mist",
      providerId: "img",
      model: "m",
      createdAt: "2026-01-01T00:00:02.000Z",
    };
    swiped.state.headSwipeState!.candidates[1].message.images = [take1ImageRef];
    swiped.state.messages[swiped.state.messages.length - 1].images = [
      take1ImageRef,
    ];
    updatePlaythroughRecord(dataDir, swiped.state);

    const switchedBack = await selectHeadSwipeAction(dataDir, pt.id, a1.id, 0);
    expect(switchedBack.ok).toBe(true);
    if (!switchedBack.ok) return;
    expect(switchedBack.state.headSwipeState?.activeIndex).toBe(0);
    expect(switchedBack.state.worldState.map((w) => w.name)).toEqual([
      "Harbor Fog",
    ]);

    // Step 3: Insert manual user (turn 2) + manual assistant (turn 3)
    const manualU2Res = insertManualMessage(
      dataDir,
      pt.id,
      "user",
      "Check the floorboards.",
      imagesDir,
    );
    expect(manualU2Res.ok).toBe(true);
    if (!manualU2Res.ok) return;
    const mU2 = manualU2Res.message;
    expect(mU2.turn).toBe(2);

    const manualA3Res = insertManualMessage(
      dataDir,
      pt.id,
      "assistant",
      "You spot a brass key.",
      imagesDir,
    );
    expect(manualA3Res.ok).toBe(true);
    if (!manualA3Res.ok) return;
    const mA3 = manualA3Res.message;
    expect(mA3.turn).toBe(3);

    expect(manualA3Res.state.headSwipeState).toBeUndefined();
    expect(existsSync(join(ptImgDir, imgTake0))).toBe(true);
    expect(existsSync(join(ptImgDir, imgTake1))).toBe(false);

    const snapA3 = manualA3Res.state.snapshots?.[mA3.id];
    expect(snapA3?.worldState.map((w) => w.name)).toEqual(["Harbor Fog"]);
    expect(snapA3?.memoryEvents).toHaveLength(1);
    expect(snapA3?.memoryEvents[0]?.embedding).toBeUndefined();
    expect(snapA3?.memoryEvents[0]?.embeddingModel).toBeUndefined();

    // Step 4: Turn 4 adding Storm Alert
    const turn4Provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: {
            narrative: "A sudden squall batters the boathouse.",
            statePatch: {
              worldStateAdd: [
                { name: "Storm Alert", description: "Gale winds" },
              ],
            },
          },
        };
      },
    });
    const turn4 = await executeTurn(
      manualA3Res.state,
      "Pocket the brass key.",
      turn4Provider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    expect(turn4.state.turn).toBe(4);
    updatePlaythroughRecord(dataDir, turn4.state);

    // Step 5: Branch at mA3.id ("Before Storm")
    const branchAtManual = branchPlaythroughRecord(
      dataDir,
      pt.id,
      mA3.id,
      "Before Storm",
    );
    expect(branchAtManual).not.toBeNull();
    expect(branchAtManual?.turn).toBe(3);
    expect(branchAtManual?.messages.at(-1)?.id).toBe(mA3.id);
    expect(branchAtManual?.worldState.map((w) => w.name)).toEqual([
      "Harbor Fog",
    ]);

    // Step 6: On original playthrough, truncate from mU2.id
    const truncated = truncateChat(dataDir, pt.id, mU2.id, imagesDir);
    expect(truncated.ok).toBe(true);
    if (!truncated.ok) return;
    expect(truncated.state.turn).toBe(1);
    expect(truncated.state.worldState.map((w) => w.name)).toEqual([
      "Harbor Fog",
    ]);
    expect(truncated.state.snapshots?.[mU2.id]).toBeUndefined();
    expect(truncated.state.snapshots?.[mA3.id]).toBeUndefined();
  });

  it("BUG-174: branchPlaythroughRecord before a manual user+assistant pair clamps clone.turn to targetMessage.turn — see docs/BUGS.md", async () => {
    const { dataDir, imagesDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Branch Pre-Manual Turn Clamp");

    const turn1Provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: {
            narrative: "Fog curls along the wharf.",
            statePatch: {
              worldStateAdd: [
                { name: "Harbor Fog", description: "Thick mist" },
              ],
            },
          },
        };
      },
    });
    const turn1 = await executeTurn(
      pt,
      "Walk onto the pier.",
      turn1Provider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    updatePlaythroughRecord(dataDir, turn1.state);
    const u1 = turn1.state.messages[0];
    const a1 = turn1.state.messages[1];

    const manualUser = insertManualMessage(
      dataDir,
      pt.id,
      "user",
      "Check the floorboards.",
      imagesDir,
    );
    expect(manualUser.ok).toBe(true);
    const manualAssistant = insertManualMessage(
      dataDir,
      pt.id,
      "assistant",
      "You spot a brass key.",
      imagesDir,
    );
    expect(manualAssistant.ok).toBe(true);

    const turn4Provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: {
            narrative: "Gale winds rattle the rigging.",
            statePatch: {
              worldStateAdd: [
                { name: "Storm Alert", description: "Gale winds" },
              ],
            },
          },
        };
      },
    });
    const latest = getPlaythroughRecord(dataDir, pt.id)!;
    const turn4 = await executeTurn(
      latest,
      "Raise the lantern.",
      turn4Provider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    updatePlaythroughRecord(dataDir, turn4.state);

    // Branch at a1.id (turn 1) dropping [mU2(t=2), mA3(t=3), u4(t=4), a4(t=4)]
    const branchAtA1 = branchPlaythroughRecord(
      dataDir,
      pt.id,
      a1.id,
      "Before Manual Pair",
    );
    expect(branchAtA1).not.toBeNull();
    expect(branchAtA1?.messages.map((m) => m.id)).toEqual([u1.id, a1.id]);
    expect(branchAtA1?.createdFromTurn).toBe(1);
    expect(branchAtA1?.worldState.map((w) => w.name)).toEqual(["Harbor Fog"]);
    expect(branchAtA1?.turn).toBe(1);

    const followUpProvider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: { narrative: "Lantern light glints across the wet planks." },
        };
      },
    });
    const followUp = await executeTurn(
      branchAtA1!,
      "Head toward the harbor gate.",
      followUpProvider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    expect(followUp.state.turn).toBe(2);
  });

  it("authoringLoop_ManualUserContinueWithOoc_RetrySwipeDoesNotReplayOoc_ManualAssistantCollapsesSwipe", async () => {
    const capturedBodies: Array<{
      messages?: Array<{ role: string; content: string }>;
      stream?: boolean;
    }> = [];
    let callCount = 0;

    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
        stream?: boolean;
      };
      capturedBodies.push(parsed);
      callCount += 1;
      const narrative =
        callCount === 1
          ? "Candidate 0: Rowan lifts the corner of the Persian rug and spots an iron ring."
          : "Candidate 1: Rowan hears distant floorboards creak along the corridor.";
      const turnJson = JSON.stringify({ narrative });

      if (parsed.stream) {
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: turnJson } }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return makeChatCompletionResponse(turnJson);
    });

    const provider = new OpenAICompatibleProvider(
      makeResolvedConfig(),
      fetchSpy,
    );
    const { app, dataDir } = await createTestApp(
      makeStubManager({ provider }),
    );

    const pt = createPlaythroughRecord(dataDir, "Authoring Loop OOC Story");
    pt.playerCharacter.name = "Rowan";
    pt.turn = 1;
    const u1 = {
      id: "msg_u1",
      role: "user" as const,
      content: "I enter the quiet study.",
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: 1,
    };
    const a1 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "Rain taps against the tall study window.",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
    };
    pt.snapshots = {
      [a1.id]: takeTurnSnapshot({ ...pt, turn: 0, messages: [] }),
    };
    pt.messages = [u1, a1];
    updatePlaythroughRecord(dataDir, pt);

    // Step 1: Insert manual user message
    const step1Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/manual`,
      payload: {
        role: "user",
        content: "I slide the brass coin forward.",
      },
    });
    expect(step1Res.statusCode).toBe(200);
    const step1Body = step1Res.json() as {
      state: Playthrough;
      message: Playthrough["messages"][number];
    };
    const mU2 = step1Body.message;
    const continueRes = resolveContinueTurn(step1Body.state.messages);
    expect(continueRes?.mode).toBe("reply");

    // Step 2: Stream turn with hidden continue instruction + one-shot OOC directive
    const step2Res = await app.inject({
      method: "POST",
      url: "/api/turn/stream",
      payload: {
        playthroughId: pt.id,
        input: continueRes!.instruction,
        hideUserMessage: true,
        suggestedChoicesEnabled: false,
        oocDirective: "{{user}} spots a trapdoor beneath the rug.",
      },
    });
    expect(step2Res.statusCode).toBe(200);
    expect(step2Res.body).toContain("event: done");
    const doneStep2 = extractDoneSsePayload<{ state: Playthrough }>(
      step2Res.body,
    );
    const a2 = doneStep2.state.messages[doneStep2.state.messages.length - 1];

    const promptMsgs0 = capturedBodies[0]?.messages ?? [];
    const inputIdx0 = promptMsgs0.findIndex(
      (m) => m.role === "user" && m.content === continueRes!.instruction,
    );
    expect(inputIdx0).toBeGreaterThan(0);
    expect(promptMsgs0[inputIdx0 - 1].role).toBe("system");
    expect(promptMsgs0[inputIdx0 - 1].content).toContain(
      "[OOC DIRECTOR NOTE — THIS TURN ONLY]",
    );
    expect(promptMsgs0[inputIdx0 - 1].content).toContain(
      "Rowan spots a trapdoor beneath the rug.",
    );

    const savedAfterStep2 = getPlaythroughRecord(dataDir, pt.id)!;
    expect(JSON.stringify(savedAfterStep2)).not.toContain("trapdoor");
    expect(JSON.stringify(savedAfterStep2)).not.toContain("OOC DIRECTOR NOTE");
    const mdAfterStep2 = formatPlaythroughAsMarkdown(savedAfterStep2);
    expect(mdAfterStep2).not.toContain("trapdoor");
    expect(mdAfterStep2).not.toContain("OOC DIRECTOR NOTE");

    // Step 3: Retry a2 in swipe mode via stream — must NOT replay OOC
    const step3Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry/stream`,
      payload: {
        messageId: a2.id,
        suggestedChoicesEnabled: false,
        mode: "swipe",
      },
    });
    expect(step3Res.statusCode).toBe(200);
    expect(step3Res.body).toContain("event: done");

    const joinedPrompt1 = (capturedBodies[1]?.messages ?? [])
      .map((m) => m.content)
      .join("\n");
    expect(joinedPrompt1).not.toContain("OOC DIRECTOR NOTE");
    expect(joinedPrompt1).not.toContain("trapdoor");

    const savedAfterStep3 = getPlaythroughRecord(dataDir, pt.id)!;
    expect(
      savedAfterStep3.messages.some(
        (m) =>
          m.id === mU2.id && m.content === "I slide the brass coin forward.",
      ),
    ).toBe(true);
    expect(savedAfterStep3.headSwipeState?.candidates).toHaveLength(2);

    // Step 4: Swipe back to candidate 0, then append manual assistant collapsing swipe
    const swipeBackRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/swipe`,
      payload: { messageId: a2.id, index: 0 },
    });
    expect(swipeBackRes.statusCode).toBe(200);

    const step4ManualRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/manual`,
      payload: {
        role: "assistant",
        content: "The grandfather clock chimes.",
      },
    });
    expect(step4ManualRes.statusCode).toBe(200);
    const step4Body = step4ManualRes.json() as {
      state: Playthrough;
      message: Playthrough["messages"][number];
    };
    expect(step4Body.state.headSwipeState).toBeUndefined();
    expect(
      step4Body.state.messages.find((m) => m.id === a2.id)?.content,
    ).toBe(
      "Candidate 0: Rowan lifts the corner of the Persian rug and spots an iron ring.",
    );
    expect(step4Body.state.messages.at(-1)?.id).toBe(step4Body.message.id);
    expect(step4Body.state.messages.at(-1)?.role).toBe("assistant");
    expect(step4Body.state.messages.at(-1)?.content).toBe(
      "The grandfather clock chimes.",
    );
  });

  it("manualInsert_12WayMutexBurst_TwoPhase409Conflict_And_SeededInterleavedDeterminism", async () => {
    // ── Part A: 12-way mutex burst + commitPlaythroughTwoPhase 409 conflict ──
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => {
      releaseGate = r;
    });

    const gatedProvider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        resolveStarted();
        await gate;
        return {
          turn: {
            narrative: "Stale turn should fail with 409.",
            statePatch: {
              worldStateAdd: [
                { name: "Stale State", description: "Should never commit" },
              ],
            },
          },
        };
      },
    });

    const { app, dataDir } = await createTestApp(
      makeStubManager({ provider: gatedProvider }),
    );
    const pt = createPlaythroughRecord(dataDir, "12-Way Mutex Burst Story");
    pt.turn = 1;
    const u1 = {
      id: "msg_u1",
      role: "user" as const,
      content: "Examine the vault door.",
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: 1,
    };
    const a1 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "Heavy iron bolts seal the door.",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
    };
    pt.snapshots = {
      [a1.id]: takeTurnSnapshot({ ...pt, turn: 0, messages: [] }),
    };
    pt.messages = [u1, a1];
    pt.memoryEvents = [
      {
        id: "ev_burst_emb",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: 1,
        type: "discovery",
        summary: "Sealed iron vault",
        importance: 3,
        tags: ["vault"],
        embedding: [0.5, 0.5],
        embeddingModel: "embed-v1",
        createdAt: "2026-01-01T00:00:01.000Z",
      },
    ];
    updatePlaythroughRecord(dataDir, pt);

    const pausedTurnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Try the handle.",
        suggestedChoicesEnabled: false,
      },
    });
    await started;

    const burstResponses = await Promise.all(
      Array.from({ length: 12 }, (_, idx) => {
        const role = idx % 2 === 0 ? "user" : "assistant";
        return app.inject({
          method: "POST",
          url: `/api/playthroughs/${pt.id}/messages/manual`,
          payload: {
            role,
            content: `Burst entry ${idx + 1} (${role})`,
          },
        });
      }),
    );

    for (const res of burstResponses) {
      expect(res.statusCode).toBe(200);
    }

    const midSaved = getPlaythroughRecord(dataDir, pt.id)!;
    expect(midSaved.turn).toBe(13);
    const burstMessages = midSaved.messages.slice(2);
    expect(burstMessages).toHaveLength(12);
    expect(burstMessages.map((m) => m.turn)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    for (const msg of burstMessages) {
      const snap = midSaved.snapshots?.[msg.id];
      expect(snap).toBeDefined();
      expect(snap?.memoryEvents).toHaveLength(1);
      expect(snap?.memoryEvents[0]?.embedding).toBeUndefined();
      expect(snap?.memoryEvents[0]?.embeddingModel).toBeUndefined();
    }
    expect(midSaved.memoryEvents[0]?.embedding).toEqual([0.5, 0.5]);
    expect(activeLockCount()).toBe(0);

    releaseGate();
    const pausedTurnRes = await pausedTurnPromise;
    expect(pausedTurnRes.statusCode).toBe(409);
    expect(activeLockCount()).toBe(0);

    const finalBurstSaved = getPlaythroughRecord(dataDir, pt.id)!;
    expect(finalBurstSaved.turn).toBe(13);
    expect(finalBurstSaved.messages.slice(2).map((m) => m.id)).toEqual(
      burstMessages.map((m) => m.id),
    );
    expect(finalBurstSaved.worldState).toEqual([]);

    // ── Part B: Seeded 12-step interleaved determinism ──
    const dirsA = createTempDirs();
    const dirsB = createTempDirs();
    const runA = await runSeededSequence(4242, dirsA);
    const runB = await runSeededSequence(4242, dirsB);

    expect(runA.ops).toEqual(runB.ops);
    expect(runA.turn).toBe(runB.turn);
    expect(runA.messages).toHaveLength(runB.messages.length);
    expect(runA.messages).toEqual(runB.messages);
    expect(runA.worldStateNames).toEqual(runB.worldStateNames);
  });
});
