import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInitialPlaythrough,
  findMemoryEventById,
  getAllMemoryEvents,
  MEMORY_ROTATION_THRESHOLD,
  parseUserInput,
  restoreSnapshotState,
  rotateMemoryEvents,
  takeTurnSnapshot,
} from "../src/engine/engine";
import {
  LorebookFileSchema,
  type LorebookFile,
  type MemoryEvent,
  type Playthrough,
} from "../src/schemas";
import {
  backfillMemoryEventsAction,
  createMemoryEventAction,
  updateMemoryEventAction,
} from "../src/server/memoryEventActions";
import {
  MockProvider,
  type EmbeddingProvider,
  type TurnProvider,
} from "../src/server/provider";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import { ProviderManager } from "../src/server/providerManager";
import { memoryEventRoutes } from "../src/server/routes/memoryEvents";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { updatePlaythroughContextAction } from "../src/server/stateActions";
import {
  branchPlaythroughRecord,
  createPlaythroughRecord,
  duplicatePlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  executeTurn,
  mergeConcurrentPlaythroughEdits,
  retryAssistantTurn,
} from "../src/server/turnActions";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase4b-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("phase4b concurrency, context pruning & snapshot lifecycle", () => {
  it("inFlightTurn_crossingRotation_mergesConcurrentContextAndMultiLayerEventCrudWithoutClobbering", async () => {
    const dir = createTempDir();
    const now = "2026-01-01T00:00:00.000Z";
    const pt = createPlaythroughRecord(dir, "Concurrent Rotation");

    pt.scenarioDescription = "Old scenario";
    pt.authorNote = {
      content: "Old note",
      depth: 2,
      enabled: true,
      role: "system",
    };
    pt.lorebookIds = ["lb-1"];
    pt.turn = 4;
    pt.currentChapterStartedAtTurn = 4;
    pt.messages = [
      {
        id: "msg-ch1",
        role: "assistant",
        content: "Chapter 1 summary anchor.",
        createdAt: now,
        turn: 1,
        chapterId: "ch-1",
        hidden: true,
      },
    ];
    pt.chapters = [
      {
        id: "ch-1",
        name: "Chapter 1",
        shortDescription: "Manor arrival",
        fullSummary: "Arrived at the manor during a storm.",
        turnRange: { start: 1, end: 3 },
        messageIds: ["msg-ch1"],
        memoryEventIds: ["ev-del"],
        createdAt: now,
      },
    ];

    const evComp = makeEvent(pt, {
      id: "ev-comp",
      turn: 1,
      importance: 4,
      summary: "Compressed milestone clue",
      createdAt: now,
    });
    const evDel = makeEvent(pt, {
      id: "ev-del",
      turn: 2,
      importance: 2,
      chapterId: "ch-1",
      summary: "Archived clue to delete",
      createdAt: now,
    });
    pt.memoryLayers = {
      recent: [],
      compressed: [evComp, evDel],
    };

    const liveCount = MEMORY_ROTATION_THRESHOLD - 1;
    const pinIndex = liveCount - 4; // index 55 when threshold is 60 — survives rotation into compressed
    pt.memoryEvents = Array.from({ length: liveCount }, (_, i) =>
      makeEvent(pt, {
        id: i === pinIndex ? "ev-pin-live" : `ev-live-${i}`,
        turn: 4,
        importance: 2,
        summary:
          i === pinIndex ? "Live clue near tail" : `Routine observation ${i}`,
        createdAt: now,
        ...(i === pinIndex
          ? {}
          : { embedding: [0.1, 0.9], embeddingModel: "embed-v2" }),
      }),
    );

    updatePlaythroughRecord(dir, pt);
    const baseline = structuredClone(pt);
    const inFlightState = structuredClone(pt);

    const turnStarted = createDeferred<void>();
    const turnRelease = createDeferred<void>();
    const turnProvider = createTurnProvider(async () => {
      turnStarted.resolve();
      await turnRelease.promise;
      return {
        turn: {
          narrative: "Behind the bookcase, a spiral staircase descends.",
          statePatch: {
            memoryEvents: [
              {
                type: "discovery",
                summary: "AI discovered the secret stair",
                importance: 3,
                tags: ["stair"],
              },
            ],
          },
        },
      };
    });

    const turnPromise = executeTurn(
      inFlightState,
      "Inspect the old bookcase",
      turnProvider,
      false,
      32768,
      { getLorebook: () => null },
    );

    await turnStarted.promise;

    const app = Fastify();
    const manager = new ProviderManager(dir);
    try {
      await app.register(playthroughRoutes, {
        dataDir: dir,
        imagesDir: join(dir, "images"),
        charactersDir: join(dir, "characters"),
        manager,
      });
      await app.register(memoryEventRoutes, {
        dataDir: dir,
        manager,
      });

      const ctxRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/context`,
        payload: {
          scenarioDescription: "",
          authorNote: {
            content: "Live note",
            depth: 1,
            enabled: true,
            role: "user",
          },
          lorebookIds: ["lb-2"],
        },
      });
      expect(ctxRes.statusCode).toBe(200);

      const pinRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/memory-events/ev-pin-live`,
        payload: { pinned: true },
      });
      expect(pinRes.statusCode).toBe(200);

      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${pt.id}/memory-events/ev-del`,
      });
      expect(delRes.statusCode).toBe(200);

      const postRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/memory-events`,
        payload: {
          summary: "User manual clue",
          turn: 2,
        },
      });
      expect(postRes.statusCode).toBe(201);

      const backfillRes = await backfillMemoryEventsAction(
        dir,
        pt.id,
        createStubEmbeddingProvider("embed-v2", [0.4, 0.6]),
      );
      expect(backfillRes.ok).toBe(true);
    } finally {
      await app.close();
    }

    turnRelease.resolve();
    const turnRes = await turnPromise;

    // Rotation ran during executeTurn before merge
    expect(turnRes.state.memoryEvents).toHaveLength(0);
    expect(
      turnRes.state.memoryLayers?.compressed.some((e) => e.id === "ev-pin-live"),
    ).toBe(true);

    const onDisk = getPlaythroughRecord(dir, turnRes.state.id);
    if (onDisk) mergeConcurrentPlaythroughEdits(onDisk, turnRes.state, baseline);
    updatePlaythroughRecord(dir, turnRes.state);

    const persisted = getPlaythroughRecord(dir, pt.id)!;
    expect(persisted).not.toBeNull();
    expect(persisted.scenarioDescription).toBeUndefined();
    expect(persisted.authorNote).toEqual({
      content: "Live note",
      depth: 1,
      enabled: true,
      role: "user",
    });
    expect(persisted.lorebookIds).toEqual(["lb-2"]);

    const compressedPin = persisted.memoryLayers?.compressed.find(
      (e) => e.id === "ev-pin-live",
    );
    expect(compressedPin).toBeDefined();
    expect(compressedPin?.pinned).toBe(true);
    expect(compressedPin?.embeddingModel).toBe("embed-v2");
    expect(compressedPin?.embedding).toEqual([0.4, 0.6]);

    const compressedKeep = persisted.memoryLayers?.compressed.find(
      (e) => e.id === "ev-comp",
    );
    expect(compressedKeep?.embeddingModel).toBe("embed-v2");
    expect(compressedKeep?.embedding).toEqual([0.4, 0.6]);

    expect(findMemoryEventById(persisted, "ev-del")).toBeNull();
    const ch1 = persisted.chapters.find((c) => c.id === "ch-1")!;
    expect(ch1.memoryEventIds).not.toContain("ev-del");

    const allEvents = getAllMemoryEvents(persisted);
    const manualClue = allEvents.find((e) => e.summary === "User manual clue");
    expect(manualClue).toBeDefined();
    expect(manualClue?.chapterId).toBe("ch-1");
    expect(ch1.memoryEventIds).toContain(manualClue!.id);

    const aiDiscovery = allEvents.find(
      (e) => e.summary === "AI discovered the secret stair",
    );
    expect(aiDiscovery).toBeDefined();
  });

  it("retryAssistantTurn_abortedInFlight_preservesConcurrentDiskContextAndEvents", async () => {
    const dir = createTempDir();
    const now = "2026-01-01T00:00:00.000Z";
    const pt = createPlaythroughRecord(dir, "Aborted Retry");
    const snap = takeTurnSnapshot(pt);

    pt.turn = 1;
    pt.messages = [
      {
        id: "m1",
        role: "user",
        content: "Knock on the oak door",
        createdAt: now,
        turn: 1,
      },
      {
        id: "m2",
        role: "assistant",
        content: "Original response behind the oak door.",
        createdAt: now,
        turn: 1,
      },
    ];
    pt.snapshots = { m2: snap };
    pt.authorNote = {
      content: "Keep?",
      depth: 1,
      enabled: true,
      role: "system",
    };
    updatePlaythroughRecord(dir, pt);

    const controller = new AbortController();
    const started = createDeferred<void>();
    const gate = createDeferred<void>();
    const provider = createTurnProvider(async () => {
      started.resolve();
      await gate.promise;
      return {
        turn: {
          narrative: "Aborted replacement text that must never persist.",
        },
      };
    });

    const retryPromise = retryAssistantTurn(
      dir,
      pt.id,
      "m2",
      provider,
      true,
      32768,
      controller.signal,
    );

    await started.promise;

    const ctxOutcome = updatePlaythroughContextAction(dir, pt.id, {
      authorNote: null,
    });
    expect(ctxOutcome.ok).toBe(true);

    const eventOutcome = await createMemoryEventAction(dir, pt.id, {
      id: "ev-during-retry",
      summary: "Concurrent clue recorded during retry",
    });
    expect(eventOutcome.ok).toBe(true);

    controller.abort();
    gate.resolve();

    const retryResult = await retryPromise;
    expect(retryResult.ok).toBe(false);
    if (!retryResult.ok) {
      expect(retryResult.status).toBe(499);
    }

    const onDisk = getPlaythroughRecord(dir, pt.id)!;
    expect(onDisk).not.toBeNull();
    expect(onDisk.authorNote).toBeUndefined();
    expect(findMemoryEventById(onDisk, "ev-during-retry")?.summary).toBe(
      "Concurrent clue recorded during retry",
    );
    expect(onDisk.messages.find((m) => m.id === "m2")?.content).toBe(
      "Original response behind the oak door.",
    );
  });

  it("updatePlaythroughContextAction_clearsFieldsDedupesLorebooksAndHandlesNullLookup", () => {
    const dir = createTempDir();
    const pt = createPlaythroughRecord(dir, "Context Pruning");
    pt.scenarioDescription = "Initial";
    pt.authorNote = { content: "Note", depth: 2, enabled: true };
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
      "30": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };
    updatePlaythroughRecord(dir, pt);

    const lbA: LorebookFile = LorebookFileSchema.parse({
      name: "Lorebook A",
      entries: {
        "10": { uid: 10, key: ["alpha"], content: "Alpha lore" },
      },
    });
    const lookup = (id: string): LorebookFile | null =>
      id === "lb-a" ? lbA : null;

    // Verify positive fractional depth floors cleanly without violating integer schema
    const floored = updatePlaythroughContextAction(
      dir,
      pt.id,
      { authorNote: { content: "Note", depth: 2.9, enabled: true } },
      { getLorebook: lookup },
    );
    expect(floored.ok).toBe(true);
    if (!floored.ok) throw new Error(floored.error);
    expect(floored.state.authorNote?.depth).toBe(2);

    const first = updatePlaythroughContextAction(
      dir,
      pt.id,
      {
        lorebookIds: [" lb-a ", "lb-a", "", "lb-missing"],
        authorNote: { content: "Clamped", depth: -3.4, enabled: false },
      },
      { getLorebook: lookup },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.error);
    expect(first.state.lorebookIds).toEqual(["lb-a", "lb-missing"]);
    expect(Object.keys(first.state.lorebookTimingStates ?? {})).toEqual(["10"]);
    expect(first.state.authorNote).toEqual({
      content: "Clamped",
      depth: 0,
      enabled: false,
    });

    const cleared = updatePlaythroughContextAction(
      dir,
      pt.id,
      {
        scenarioDescription: "   ",
        authorNote: null,
        lorebookIds: [],
      },
      { getLorebook: lookup },
    );
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) throw new Error(cleared.error);
    expect(cleared.state.scenarioDescription).toBeUndefined();
    expect(cleared.state.authorNote).toBeUndefined();
    expect(cleared.state.lorebookIds).toEqual([]);
    expect(cleared.state.lorebookTimingStates).toBeUndefined();

    const reloaded = getPlaythroughRecord(dir, pt.id)!;
    expect(reloaded.scenarioDescription).toBeUndefined();
    expect(reloaded.authorNote).toBeUndefined();
    expect(reloaded.lorebookIds).toEqual([]);
    expect(reloaded.lorebookTimingStates).toBeUndefined();
  });

  it("restoreSnapshotState_embeddingCarryoverGuardAndLiveContextPreservation", () => {
    const pt = createInitialPlaythrough("Snapshot Carryover");
    pt.lorebookIds = ["lb-initial"];
    pt.lorebookTimingStates = {
      "10": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    const evSame = makeEvent(pt, {
      id: "ev-same",
      turn: 1,
      summary: "Unchanged",
    });
    const evEdited = makeEvent(pt, {
      id: "ev-edited",
      turn: 1,
      summary: "Original text",
      embedding: [0.1, 0.9],
      embeddingModel: "embed-v1",
    });
    pt.memoryEvents = [evSame, evEdited];

    const snap = takeTurnSnapshot(pt);

    // Mutate live state after snapshot: stamp ev-same and rotate to compressed
    evSame.embedding = [0.5, 0.5];
    evSame.embeddingModel = "embed-v2";
    const rotated = rotateMemoryEvents(pt, 2);
    pt.memoryLayers = rotated.memoryLayers;
    pt.memoryEvents = rotated.memoryEvents;
    expect(pt.memoryLayers?.compressed.some((e) => e.id === "ev-same")).toBe(
      true,
    );

    // Edit ev-edited summary & stamp new embedding in live state
    const liveEdited = findMemoryEventById(pt, "ev-edited")!;
    liveEdited.summary = "Edited text";
    liveEdited.embedding = [0.9, 0.1];
    liveEdited.embeddingModel = "embed-v2";

    pt.scenarioDescription = "Live scenario context";
    pt.authorNote = {
      content: "Live author steering",
      depth: 1,
      enabled: true,
      role: "system",
    };
    pt.lorebookIds = ["lb-live"];
    pt.lorebookTimingStates = {
      "10": {
        lastActivatedAt: 3,
        stickyCount: 9,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
      "99": {
        lastActivatedAt: 3,
        stickyCount: 4,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    restoreSnapshotState(pt, snap);

    const restoredSame = findMemoryEventById(pt, "ev-same");
    expect(restoredSame?.summary).toBe("Unchanged");
    expect(restoredSame?.embedding).toEqual([0.5, 0.5]);
    expect(restoredSame?.embeddingModel).toBe("embed-v2");

    const restoredEdited = findMemoryEventById(pt, "ev-edited");
    expect(restoredEdited?.summary).toBe("Original text");
    // ADR-0002: snapshots strip derived embeddings, and liveEmbeddingsById skips
    // mismatched summaries so the edited embedding never leaks onto reverted text.
    expect(restoredEdited?.embedding).toBeUndefined();
    expect(restoredEdited?.embeddingModel).toBeUndefined();

    expect(pt.scenarioDescription).toBe("Live scenario context");
    expect(pt.authorNote).toEqual({
      content: "Live author steering",
      depth: 1,
      enabled: true,
      role: "system",
    });
    expect(pt.lorebookIds).toEqual(["lb-live"]);
    expect(pt.lorebookTimingStates).toEqual({
      "10": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    });
  });

  it("branchDuplicateAndRetry_preserveCompatibleEmbeddingsLorebooksAndAuthorNote", async () => {
    const dir = createTempDir();
    const now = "2026-01-01T00:00:00.000Z";

    const lbA = LorebookFileSchema.parse({
      name: "LB A",
      entries: {
        "10": { uid: 10, key: ["guild"], content: "Guild lore" },
      },
    });
    const lbB = LorebookFileSchema.parse({
      name: "LB B",
      entries: {
        "20": { uid: 20, key: ["harbor"], content: "Harbor lore" },
      },
    });
    const lookupLorebook = (id: string): LorebookFile | null =>
      id === "lb-a" ? lbA : id === "lb-b" ? lbB : null;

    let pt = createPlaythroughRecord(
      dir,
      "Timeline Saga",
      undefined,
      undefined,
      ["lb-a"],
    );

    // Turn 1 (pre-turn snapshot on a1)
    const snapA1 = takeTurnSnapshot(pt);
    pt.turn = 1;
    pt.messages.push(
      {
        id: "u1",
        role: "user",
        content: "Step into the tavern",
        createdAt: now,
        turn: 1,
      },
      {
        id: "a1",
        role: "assistant",
        content: "Rain lashes the tavern shutters.",
        createdAt: now,
        turn: 1,
      },
    );
    pt.memoryEvents.push(
      makeEvent(pt, {
        id: "ev-keep",
        turn: 1,
        type: "discovery",
        summary: "Met the tavern informant",
        importance: 4,
        tags: ["informant"],
        createdAt: now,
      }),
    );
    // Rotate ev-keep into compressed before Turn 2
    pt = rotateMemoryEvents(pt, 1);

    // Turn 2 (pre-turn snapshot on a2)
    const snapA2 = takeTurnSnapshot(pt);
    pt.turn = 2;
    pt.messages.push(
      {
        id: "u2",
        role: "user",
        content: "Ask about the guild seal",
        createdAt: now,
        turn: 2,
      },
      {
        id: "a2",
        role: "assistant",
        content: "She slides a sealed letter across the table.",
        createdAt: now,
        turn: 2,
      },
    );
    pt.memoryEvents.push(
      makeEvent(pt, {
        id: "ev-edited",
        turn: 2,
        type: "dialogue",
        summary: "Before edit",
        importance: 3,
        tags: ["letter"],
        createdAt: now,
      }),
    );
    pt.lorebookTimingStates = {
      "10": {
        lastActivatedAt: 2,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    // Turn 3 (pre-turn snapshot on a3 = post-Turn-2 world state)
    const snapA3 = takeTurnSnapshot(pt);
    pt.turn = 3;
    pt.messages.push(
      {
        id: "u3",
        role: "user",
        content: "Break the wax seal",
        createdAt: now,
        turn: 3,
      },
      {
        id: "a3",
        role: "assistant",
        content: "Inside is a map of the harbor docks.",
        createdAt: now,
        turn: 3,
      },
    );
    pt.lorebookTimingStates = {
      "10": {
        lastActivatedAt: 2,
        stickyCount: 5,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    pt.snapshots = {
      a1: snapA1,
      a2: snapA2,
      a3: snapA3,
    };
    updatePlaythroughRecord(dir, pt);

    // After Turn 3: backfill ev-keep with "embed-v2"
    const backfillRes = await backfillMemoryEventsAction(
      dir,
      pt.id,
      createStubEmbeddingProvider("embed-v2", [0.2, 0.8]),
    );
    expect(backfillRes.ok).toBe(true);

    // Edit ev-edited summary to "After edit" + pin + embed with "embed-v2"
    const editRes = await updateMemoryEventAction(
      dir,
      pt.id,
      "ev-edited",
      { summary: "After edit", pinned: true },
      createStubEmbeddingProvider("embed-v2", [0.95, 0.05]),
    );
    expect(editRes.ok).toBe(true);

    // Update live Journal Context
    const ctxRes = updatePlaythroughContextAction(
      dir,
      pt.id,
      {
        scenarioDescription: "Live world",
        authorNote: {
          content: "Noir tone",
          depth: 1,
          enabled: true,
          role: "system",
        },
        lorebookIds: ["lb-a", "lb-b"],
      },
      { getLorebook: lookupLorebook },
    );
    expect(ctxRes.ok).toBe(true);

    // Branch from Turn 2 assistant message a2
    const branch = branchPlaythroughRecord(dir, pt.id, "a2", "Fork T2");
    expect(branch).not.toBeNull();
    if (!branch) throw new Error("Expected branch to be created");

    const branchKeep = branch.memoryLayers?.compressed.find(
      (e) => e.id === "ev-keep",
    );
    expect(branchKeep).toBeDefined();
    expect(branchKeep?.embeddingModel).toBe("embed-v2");
    expect(branchKeep?.embedding).toEqual([0.2, 0.8]);

    const branchEdited = findMemoryEventById(branch, "ev-edited");
    expect(branchEdited?.summary).toBe("Before edit");
    expect(branchEdited?.embedding).toBeUndefined();
    expect(branchEdited?.pinned).toBeUndefined();

    expect(branch.lorebookIds).toEqual(["lb-a", "lb-b"]);
    expect(branch.scenarioDescription).toBe("Live world");
    expect(branch.authorNote).toEqual({
      content: "Noir tone",
      depth: 1,
      enabled: true,
      role: "system",
    });
    expect(branch.lorebookTimingStates?.["10"]?.stickyCount).toBe(2);

    const branchEvents = collectLayerEvents(branch);
    expect(branchEvents.length).toBeGreaterThanOrEqual(2);
    for (const ev of branchEvents) {
      expect(ev.playthroughId).toBe(branch.id);
      expect(ev.branchId).toBe(branch.branchId);
    }

    // Duplicate the branch
    const dup = duplicatePlaythroughRecord(dir, branch.id);
    expect(dup).not.toBeNull();
    if (!dup) throw new Error("Expected duplicate to be created");

    expect(dup.id).not.toBe(branch.id);
    expect(dup.branchId).not.toBe(branch.branchId);
    expect(dup.lorebookIds).toEqual(["lb-a", "lb-b"]);
    expect(dup.scenarioDescription).toBe("Live world");
    expect(dup.authorNote).toEqual({
      content: "Noir tone",
      depth: 1,
      enabled: true,
      role: "system",
    });

    const dupKeep = dup.memoryLayers?.compressed.find((e) => e.id === "ev-keep");
    expect(dupKeep?.embeddingModel).toBe("embed-v2");
    expect(dupKeep?.embedding).toEqual([0.2, 0.8]);

    const dupEvents = collectLayerEvents(dup);
    expect(dupEvents.length).toBeGreaterThanOrEqual(2);
    for (const ev of dupEvents) {
      expect(ev.playthroughId).toBe(dup.id);
      expect(ev.branchId).toBe(dup.branchId);
    }

    // Retry a2 on the branch + assembleTurnPrompt
    const retryRes = await retryAssistantTurn(
      dir,
      branch.id,
      "a2",
      createTurnProvider(async () => ({
        turn: {
          narrative: "She leans closer and whispers a harbor dock number.",
        },
      })),
      true,
      32768,
    );
    expect(retryRes.ok).toBe(true);
    if (!retryRes.ok) throw new Error(retryRes.error);

    const assembled = assembleTurnPrompt(
      parseUserInput("Follow the informant"),
      retryRes.state,
      true,
      [],
      { contextWindow: 32768, reserveOutputTokens: 1200 },
      { modules: { turn: [] } },
      { getLorebook: () => null },
    );

    const fullPromptText = assembled.messages.map((m) => m.content).join("\n");
    expect(fullPromptText).toContain("Noir tone");
    expect(fullPromptText).toContain("Live world");
    expect(Object.keys(assembled.promptUsage.breakdown).sort()).toEqual([
      "chatHistory",
      "lorebook",
      "lorebookDepth",
      "memoryEvents",
      "modules",
      "outputFormat",
      "stateSummary",
      "storySoFar",
      "userInput",
    ]);
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createTurnProvider(
  handler: TurnProvider["generateTurn"],
): TurnProvider {
  class StubTurnProvider extends MockProvider {
    override generateTurn(
      input: Parameters<TurnProvider["generateTurn"]>[0],
      state: Parameters<TurnProvider["generateTurn"]>[1],
      choicesEnabled: Parameters<TurnProvider["generateTurn"]>[2],
      promptConfig: Parameters<TurnProvider["generateTurn"]>[3],
      signal?: Parameters<TurnProvider["generateTurn"]>[4],
      globalRegexScripts?: Parameters<TurnProvider["generateTurn"]>[5],
      queryEmbedding?: Parameters<TurnProvider["generateTurn"]>[6],
      activeEmbeddingModel?: Parameters<TurnProvider["generateTurn"]>[7],
    ) {
      return handler(
        input,
        state,
        choicesEnabled,
        promptConfig,
        signal,
        globalRegexScripts,
        queryEmbedding,
        activeEmbeddingModel,
      );
    }
  }
  return new StubTurnProvider();
}

function createStubEmbeddingProvider(
  model: string,
  vector: number[],
): EmbeddingProvider {
  return {
    providerId: `stub-${model}`,
    model,
    embedTexts: async (texts) => texts.map(() => [...vector]),
  };
}

function makeEvent(
  pt: Pick<Playthrough, "id" | "branchId">,
  overrides: Partial<MemoryEvent> & Pick<MemoryEvent, "id" | "summary" | "turn">,
): MemoryEvent {
  return {
    playthroughId: pt.id,
    branchId: pt.branchId,
    type: "action",
    importance: 3,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function collectLayerEvents(pt: Playthrough): MemoryEvent[] {
  return [
    ...pt.memoryEvents,
    ...(pt.memoryLayers?.recent ?? []),
    ...(pt.memoryLayers?.compressed ?? []),
  ];
}
