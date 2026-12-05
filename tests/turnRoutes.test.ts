import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { turnRoutes } from "../src/server/routes/turns";
import { createPlaythroughRecord, getPlaythroughRecord } from "../src/server/store";
import { ProviderManager } from "../src/server/providerManager";
import type { Playthrough } from "../src/schemas";

const tempDirs: string[] = [];

function createHarness() {
  const root = mkdtempSync(join(tmpdir(), "bl-turn-routes-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const settingsDir = join(root, "data");
  const manager = new ProviderManager(settingsDir);
  const app = Fastify();
  return { app, dataDir, settingsDir, manager };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("turnRoutes HTTP inject() contract suite", () => {
  it("executes POST /api/turn including hideUserMessage continuation turns and validates bad bodies with 400", async () => {
    const h = createHarness();
    await h.app.register(turnRoutes, {
      dataDir: h.dataDir,
      settingsDir: h.settingsDir,
      manager: h.manager,
    });

    // Invalid body returns HTTP 400 via parseRouteBody (not 500)
    const badRes = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { input: 123 },
    });
    expect(badRes.statusCode).toBe(400);

    // Missing playthrough returns 404
    const missingRes = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: "play_missing", input: "Hello" },
    });
    expect(missingRes.statusCode).toBe(404);

    const pt = createPlaythroughRecord(h.dataDir, "Turn Route Test");

    // Normal player turn
    const turn1 = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Look around the tavern." },
    });
    expect(turn1.statusCode).toBe(200);
    const body1 = turn1.json() as { narrative: string; state: Playthrough };
    expect(body1.narrative.length).toBeGreaterThan(0);
    const lastUser = [...body1.state.messages]
      .reverse()
      .find((m) => m.role === "user");
    expect(lastUser?.hidden).toBeFalsy();

    // Hidden Continue AI turn (assistant continuation)
    const turn2 = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Continue the scene naturally.",
        hideUserMessage: true,
      },
    });
    expect(turn2.statusCode).toBe(200);
    const body2 = turn2.json() as { state: Playthrough };
    const hiddenUser = body2.state.messages[body2.state.messages.length - 2];
    const contAssistant = body2.state.messages[body2.state.messages.length - 1];
    expect(hiddenUser?.role).toBe("user");
    expect(hiddenUser?.hidden).toBe(true);
    expect(contAssistant?.role).toBe("assistant");
    expect(body2.state.snapshots?.[contAssistant!.id]).toBeDefined();
  });

  it("supports edit, retry, and truncate HTTP routes with 400 validation errors", async () => {
    const h = createHarness();
    await h.app.register(turnRoutes, {
      dataDir: h.dataDir,
      settingsDir: h.settingsDir,
      manager: h.manager,
    });
    const pt = createPlaythroughRecord(h.dataDir, "Edit Retry Truncate Test");

    const turnRes = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Step outside." },
    });
    expect(turnRes.statusCode).toBe(200);
    const afterTurn = (turnRes.json() as { state: Playthrough }).state;
    const assistantMsg = [...afterTurn.messages]
      .reverse()
      .find((m) => m.role === "assistant")!;

    // Bad edit body -> 400
    const badEdit = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/messages/${assistantMsg.id}`,
      payload: { content: 42 },
    });
    expect(badEdit.statusCode).toBe(400);

    // Valid edit -> 200
    const editRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/messages/${assistantMsg.id}`,
      payload: { content: "Edited narrative text." },
    });
    expect(editRes.statusCode).toBe(200);
    expect(
      getPlaythroughRecord(h.dataDir, pt.id)?.messages.find(
        (m) => m.id === assistantMsg.id,
      )?.content,
    ).toBe("Edited narrative text.");

    // Bad retry body -> 400
    const badRetry = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: {},
    });
    expect(badRetry.statusCode).toBe(400);

    // Valid retry -> 200 and replaces assistant message
    const retryRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: { messageId: assistantMsg.id },
    });
    expect(retryRes.statusCode).toBe(200);
    const afterRetry = (retryRes.json() as { state: Playthrough }).state;
    const newAssistant = [...afterRetry.messages]
      .reverse()
      .find((m) => m.role === "assistant")!;
    expect(newAssistant.id).not.toBe(assistantMsg.id);

    // Bad truncate body -> 400
    const badTrunc = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/truncate`,
      payload: {},
    });
    expect(badTrunc.statusCode).toBe(400);

    // Valid truncate -> 200 removes target message
    const truncRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/truncate`,
      payload: { messageId: newAssistant.id },
    });
    expect(truncRes.statusCode).toBe(200);
    const afterTrunc = truncRes.json() as Playthrough;
    expect(afterTrunc.messages.some((m) => m.id === newAssistant.id)).toBe(false);
  });
});
