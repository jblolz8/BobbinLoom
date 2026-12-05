import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveContinueTurn } from "../src/client/engine/playthroughSession";
import type { Playthrough } from "../src/schemas";
import { ProviderManager } from "../src/server/providerManager";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  playthroughPath,
} from "../src/server/store";

type TurnApiResponse = {
  state: Playthrough;
  narrative: string;
  choices?: string[];
};

type CloseChapterApiResponse = {
  state: Playthrough;
};

interface TestDirs {
  rootDir: string;
  dataDir: string;
  imagesDir: string;
  settingsDir: string;
  personasDir: string;
  charactersDir: string;
  lorebooksDir: string;
}

describe("Phase 5.6 turn, Continue AI, retry, chapter revert, and truncate lifecycle", () => {
  let dirs: TestDirs;
  let manager: ProviderManager;
  const activeApps: FastifyInstance[] = [];

  beforeEach(() => {
    const rootDir = mkdtempSync(join(tmpdir(), "bobbinloom-p56-"));
    dirs = {
      rootDir,
      dataDir: join(rootDir, "playthroughs"),
      imagesDir: join(rootDir, "images"),
      settingsDir: join(rootDir, "settings"),
      personasDir: join(rootDir, "personas"),
      charactersDir: join(rootDir, "characters"),
      lorebooksDir: join(rootDir, "lorebooks"),
    };
    manager = new ProviderManager(dirs.settingsDir, {});
  });

  afterEach(async () => {
    try {
      while (activeApps.length > 0) {
        const app = activeApps.pop();
        if (app) await app.close();
      }
    } finally {
      rmSync(dirs.rootDir, { recursive: true, force: true });
    }
  });

  async function buildTestApp(
    customManager: ProviderManager = manager,
  ): Promise<FastifyInstance> {
    const app = Fastify({ logger: false });
    await app.register(turnRoutes, {
      dataDir: dirs.dataDir,
      settingsDir: dirs.settingsDir,
      manager: customManager,
    });
    await app.register(playthroughRoutes, {
      dataDir: dirs.dataDir,
      imagesDir: dirs.imagesDir,
      charactersDir: dirs.charactersDir,
      settingsDir: dirs.settingsDir,
      personasDir: dirs.personasDir,
      lorebooksDir: dirs.lorebooksDir,
      manager: customManager,
    });
    activeApps.push(app);
    return app;
  }

  function createIsolatedPlaythrough(name = "Phase 5.6 Story"): Playthrough {
    return createPlaythroughRecord(
      dirs.dataDir,
      name,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        personasDir: dirs.personasDir,
        charactersDir: dirs.charactersDir,
      },
    );
  }

  async function runTurn(
    app: FastifyInstance,
    payload: {
      playthroughId: string;
      input: string;
      hideUserMessage?: boolean;
    },
  ): Promise<TurnApiResponse> {
    const res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload,
    });
    expect(res.statusCode).toBe(200);
    return res.json() as TurnApiResponse;
  }

  it("handles Continue AI -> Retry middle Continue AI -> Chapter Close -> Revert lifecycle", async () => {
    const baseGetProvider = manager.getProvider.bind(manager);
    manager.getProvider = (id?: string) => {
      const provider = baseGetProvider(id);
      provider.summarizeChapter = async () => ({
        name: "Chapter 1: Candlelit Threshold",
        shortDescription: "The protagonist steps inside and tests the room.",
        fullSummary:
          "The player entered the candlelit room, let the scene advance twice, retried the first continuation, and moved forward.",
      });
      return provider;
    };

    const app = await buildTestApp(manager);
    const pt = createIsolatedPlaythrough("Continue Retry Chapter Revert");

    // Turn 1: normal visible player turn (u1/a1)
    const t1 = await runTurn(app, {
      playthroughId: pt.id,
      input: "I step across the threshold into the candlelit room.",
    });
    expect(t1.state.turn).toBe(1);
    expect(t1.state.messages).toHaveLength(2);
    const [u1, a1] = t1.state.messages;
    expect(u1.hidden).toBeFalsy();
    expect(a1.role).toBe("assistant");
    expect(t1.state.snapshots?.[a1.id]?.turn).toBe(0);

    // Turn 2: Continue AI #1 (u2/a2, hidden synthetic instruction)
    const cont1 = resolveContinueTurn(t1.state.messages);
    expect(cont1?.mode).toBe("continue_scene");
    const t2 = await runTurn(app, {
      playthroughId: pt.id,
      input: cont1!.instruction,
      hideUserMessage: true,
    });
    expect(t2.state.turn).toBe(2);
    expect(t2.state.messages).toHaveLength(4);
    const u2 = t2.state.messages[2];
    const a2 = t2.state.messages[3];
    expect(u2.role).toBe("user");
    expect(u2.hidden).toBe(true);
    expect(u2.content).toBe(cont1!.instruction);
    expect(a2.role).toBe("assistant");
    expect(t2.state.snapshots?.[a2.id]?.turn).toBe(1);

    // Turn 3: Continue AI #2 (u3/a3, hidden synthetic instruction)
    const cont2 = resolveContinueTurn(t2.state.messages);
    expect(cont2?.mode).toBe("continue_scene");
    const t3 = await runTurn(app, {
      playthroughId: pt.id,
      input: cont2!.instruction,
      hideUserMessage: true,
    });
    expect(t3.state.turn).toBe(3);
    expect(t3.state.messages).toHaveLength(6);
    const u3 = t3.state.messages[4];
    const a3 = t3.state.messages[5];
    expect(u3.hidden).toBe(true);
    expect(a3.role).toBe("assistant");
    expect(t3.state.snapshots?.[a3.id]?.turn).toBe(2);

    // Retry the middle Continue AI response (a2)
    const retryRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: { messageId: a2.id },
    });
    expect(retryRes.statusCode).toBe(200);
    const retried = (retryRes.json() as TurnApiResponse).state;

    expect(retried.turn).toBe(2);
    expect(retried.messages).toHaveLength(4);
    expect(retried.messages.some((m) => m.id === u3.id)).toBe(false);
    expect(retried.messages.some((m) => m.id === a3.id)).toBe(false);
    expect(retried.messages.some((m) => m.id === a2.id)).toBe(false);
    expect(retried.messages.some((m) => m.id === u2.id)).toBe(false);

    const u2Prime = retried.messages[2];
    const a2Retried = retried.messages[3];
    expect(u2Prime.role).toBe("user");
    expect(u2Prime.hidden).toBe(true);
    expect(u2Prime.content).toBe(cont1!.instruction);
    expect(a2Retried.role).toBe("assistant");
    expect(a2Retried.id).not.toBe(a2.id);

    expect(retried.snapshots?.[a2Retried.id]).toBeDefined();
    expect(retried.snapshots?.[a2Retried.id]?.turn).toBe(1);
    expect(retried.snapshots?.[a3.id]).toBeUndefined();
    expect(retried.snapshots?.[a2.id]).toBeUndefined();
    expect(retried.snapshots?.[a1.id]).toBeDefined();

    // Advance normal visible turns so closeable (!hidden && !chapterId) count >= MIN_CHAPTER_MESSAGES (6):
    // currently visible = [u1, a1, a2Retried] (3); +2 normal turns => 7 visible messages.
    const t4 = await runTurn(app, {
      playthroughId: pt.id,
      input: "I examine the open ledger on the table.",
    });
    const [u4, a4] = t4.state.messages.slice(-2);

    const t5 = await runTurn(app, {
      playthroughId: pt.id,
      input: "I pocket the brass key and step toward the stairwell.",
    });
    const [u5, a5] = t5.state.messages.slice(-2);
    expect(t5.state.messages.filter((m) => !m.hidden)).toHaveLength(7);

    // Close chapter
    const closeRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/close-chapter`,
      payload: { openingMode: "continuation" },
    });
    expect(closeRes.statusCode).toBe(200);
    const closedState = (closeRes.json() as CloseChapterApiResponse).state;

    expect(closedState.chapters).toHaveLength(1);
    const chapter = closedState.chapters[0];
    for (const archivedId of [
      u1.id,
      a1.id,
      a2Retried.id,
      u4.id,
      a4.id,
      u5.id,
      a5.id,
    ]) {
      const msg = closedState.messages.find((m) => m.id === archivedId);
      expect(msg?.chapterId).toBe(chapter.id);
      expect(msg?.hidden).toBe(true);
    }
    const u2PrimeWhileClosed = closedState.messages.find(
      (m) => m.id === u2Prime.id,
    );
    expect(u2PrimeWhileClosed?.hidden).toBe(true);
    expect(u2PrimeWhileClosed?.chapterId).toBeUndefined();
    expect(closedState.messages.at(-1)?.chapterOpening).toBe(true);

    // Revert back to the closed chapter anchor
    const revertRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/revert`,
      payload: { anchor: { kind: "chapter", id: chapter.id } },
    });
    expect(revertRes.statusCode).toBe(200);
    const reverted = revertRes.json() as Playthrough;

    expect(reverted.chapters).toHaveLength(0);
    expect(reverted.currentChapterStartedAtTurn).toBe(1);
    expect(reverted.messages.some((m) => m.chapterOpening)).toBe(false);
    expect(reverted.messages).toHaveLength(8);

    // Synthetic Continue AI prompt u2' remains hidden; a2Retried is live and un-archived
    const u2PrimeAfterRevert = reverted.messages.find(
      (m) => m.id === u2Prime.id,
    );
    expect(u2PrimeAfterRevert?.hidden).toBe(true);
    expect(u2PrimeAfterRevert?.chapterId).toBeUndefined();

    const a2RetriedAfterRevert = reverted.messages.find(
      (m) => m.id === a2Retried.id,
    );
    expect(a2RetriedAfterRevert?.hidden).toBe(false);
    expect(a2RetriedAfterRevert?.chapterId).toBeUndefined();

    const persisted = getPlaythroughRecord(dirs.dataDir, pt.id);
    expect(persisted?.chapters).toHaveLength(0);
    expect(
      persisted?.messages.find((m) => m.id === u2Prime.id)?.hidden,
    ).toBe(true);
    expect(
      persisted?.messages.find((m) => m.id === a2Retried.id)?.hidden,
    ).toBe(false);
  });

  it("truncateChat uses planDeletion and removes paired synthetic hidden Continue AI prompt (BUG-065)", async () => {
    const app = await buildTestApp();
    const pt = createIsolatedPlaythrough("Truncate Continue Probe");

    const t1 = await runTurn(app, {
      playthroughId: pt.id,
      input: "I open the heavy tavern door.",
    });
    expect(t1.state.turn).toBe(1);
    const [u1, a1] = t1.state.messages;

    const cont = resolveContinueTurn(t1.state.messages);
    expect(cont?.mode).toBe("continue_scene");
    const t2 = await runTurn(app, {
      playthroughId: pt.id,
      input: cont!.instruction,
      hideUserMessage: true,
    });
    expect(t2.state.turn).toBe(2);
    expect(t2.state.messages).toHaveLength(4);
    const u2 = t2.state.messages[2];
    const a2 = t2.state.messages[3];
    expect(u2.hidden).toBe(true);
    expect(a2.role).toBe("assistant");

    const truncateRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/truncate`,
      payload: { messageId: a2.id },
    });
    expect(truncateRes.statusCode).toBe(200);
    const truncated = truncateRes.json() as Playthrough;

    expect(truncated.turn).toBe(1);
    expect(truncated.messages.some((m) => m.id === a2.id)).toBe(false);
    expect(truncated.messages.some((m) => m.id === u2.id)).toBe(false);
    expect(truncated.messages.map((m) => m.id)).toEqual([u1.id, a1.id]);

    const persisted = getPlaythroughRecord(dirs.dataDir, pt.id);
    expect(persisted?.messages.map((m) => m.id)).toEqual([u1.id, a1.id]);
  });

  it("prunes snapshots and keeps turn counter and resolveContinueTurn consistent across double Continue retry", async () => {
    const app = await buildTestApp();
    const pt = createIsolatedPlaythrough("Double Continue Snapshot Pruning");

    const t1 = await runTurn(app, {
      playthroughId: pt.id,
      input: "I inspect the map spread across the counter.",
    });
    const a1 = t1.state.messages[1];
    expect(t1.state.turn).toBe(1);

    const cont1 = resolveContinueTurn(t1.state.messages);
    expect(cont1?.mode).toBe("continue_scene");
    const t2 = await runTurn(app, {
      playthroughId: pt.id,
      input: cont1!.instruction,
      hideUserMessage: true,
    });
    const a2 = t2.state.messages[3];
    expect(t2.state.turn).toBe(2);

    const cont2 = resolveContinueTurn(t2.state.messages);
    expect(cont2?.mode).toBe("continue_scene");
    const t3 = await runTurn(app, {
      playthroughId: pt.id,
      input: cont2!.instruction,
      hideUserMessage: true,
    });
    const u3 = t3.state.messages[4];
    const a3 = t3.state.messages[5];
    expect(t3.state.turn).toBe(3);
    expect(t3.state.snapshots?.[a3.id]?.turn).toBe(2);

    const retryRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: { messageId: a2.id },
    });
    expect(retryRes.statusCode).toBe(200);
    const retried = (retryRes.json() as TurnApiResponse).state;

    expect(retried.turn).toBe(2);
    expect(retried.messages).toHaveLength(4);
    expect(retried.messages.map((m) => m.turn)).toEqual([1, 1, 2, 2]);
    expect(
      retried.messages.some((m) => m.id === u3.id || m.id === a3.id),
    ).toBe(false);

    const a2Retried = retried.messages[3];
    expect(retried.snapshots?.[a3.id]).toBeUndefined();
    expect(retried.snapshots?.[a2.id]).toBeUndefined();
    expect(retried.snapshots?.[a2Retried.id]?.turn).toBe(1);
    expect(Object.keys(retried.snapshots ?? {}).sort()).toEqual(
      [a1.id, a2Retried.id].sort(),
    );

    const afterRetryCont = resolveContinueTurn(retried.messages);
    expect(afterRetryCont?.mode).toBe("continue_scene");

    // Subsequent Continue AI advances cleanly from turn 2 -> 3 with no drift
    const tFollow = await runTurn(app, {
      playthroughId: pt.id,
      input: afterRetryCont!.instruction,
      hideUserMessage: true,
    });
    expect(tFollow.state.turn).toBe(3);
    expect(tFollow.state.messages.map((m) => m.turn)).toEqual([
      1, 1, 2, 2, 3, 3,
    ]);
  });

  it("rejects invalid turn, retry, revert, truncate, and edit requests with 4xx without mutating disk", async () => {
    const app = await buildTestApp();
    const pt = createIsolatedPlaythrough("Invalid Requests No Disk Mutation");

    const t1 = await runTurn(app, {
      playthroughId: pt.id,
      input: "I check the lock on the iron chest.",
    });
    const [u1, a1] = t1.state.messages;

    const recordFile = playthroughPath(dirs.dataDir, pt.id);
    const rawBefore = readFileSync(recordFile, "utf8");

    // Invalid POST /api/turn bodies
    const missingPlaythroughId = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { input: "Look around" },
    });
    expect(missingPlaythroughId.statusCode).toBe(400);

    const nonBooleanHideUser = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Look around",
        hideUserMessage: "true",
      },
    });
    expect(nonBooleanHideUser.statusCode).toBe(400);

    // Invalid POST /api/playthroughs/:id/retry bodies
    const retryMissingId = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: {},
    });
    expect(retryMissingId.statusCode).toBe(400);

    const retryUserMsg = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: { messageId: u1.id },
    });
    expect(retryUserMsg.statusCode).toBe(400);

    // Invalid POST /api/playthroughs/:id/revert bodies & live anchor
    const revertMissingAnchor = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/revert`,
      payload: {},
    });
    expect(revertMissingAnchor.statusCode).toBe(400);

    const revertBogusAnchor = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/revert`,
      payload: { anchor: { kind: "bogus", id: a1.id } },
    });
    expect(revertBogusAnchor.statusCode).toBe(400);

    const revertLiveMessage = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/revert`,
      payload: { anchor: { kind: "message", id: a1.id } },
    });
    expect(revertLiveMessage.statusCode).toBe(400);

    // Invalid POST /api/playthroughs/:id/truncate bodies
    const truncateMissingId = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/truncate`,
      payload: {},
    });
    expect(truncateMissingId.statusCode).toBe(400);

    const truncateUnknownId = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/truncate`,
      payload: { messageId: "msg_does_not_exist" },
    });
    expect(truncateUnknownId.statusCode).toBe(404);

    // Invalid PUT /api/playthroughs/:id/messages/:messageId body
    const editNonStringContent = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/messages/${a1.id}`,
      payload: { content: 12345 },
    });
    expect(editNonStringContent.statusCode).toBe(400);

    const rawAfter = readFileSync(recordFile, "utf8");
    expect(rawAfter).toBe(rawBefore);
  });
});
