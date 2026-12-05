import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { characterRoutes } from "../src/server/routes/characters";
import type { CharacterTemplate } from "../src/schemas";

const tempDirs: string[] = [];

function createHarness() {
  const root = mkdtempSync(join(tmpdir(), "bl-char-routes-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const charactersDir = join(root, "characters");
  const settingsDir = join(root, "data");
  const app = Fastify();
  return { app, dataDir, charactersDir, settingsDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("characterRoutes HTTP inject() contract suite", () => {
  it("supports atomic POST create, GET/PUT/duplicate/export/import/DELETE, and 400/404 responses", async () => {
    const h = createHarness();
    await h.app.register(characterRoutes, {
      dataDir: h.dataDir,
      charactersDir: h.charactersDir,
      settingsDir: h.settingsDir,
    });

    // Blank name -> 400 via parseRouteBody
    const badCreate = await h.app.inject({
      method: "POST",
      url: "/api/characters",
      payload: { name: "   " },
    });
    expect(badCreate.statusCode).toBe(400);

    // Atomic POST with full initial fields (BUG-062)
    const createRes = await h.app.inject({
      method: "POST",
      url: "/api/characters",
      payload: {
        name: "Kestrel",
        title: "Kestrel — Lantern Keeper",
        creator: "Tester",
        cardVersion: "1.0",
        content: "[Species]: Human\n[Personality]\n- Dry humor",
        creatorNotes: "Keep her calm under pressure.",
        tags: ["role:guide", "tone:cozy"],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as CharacterTemplate;
    expect(created.name).toBe("Kestrel");
    expect(created.title).toBe("Kestrel — Lantern Keeper");
    expect(created.creator).toBe("Tester");
    expect(created.tags).toEqual(["role:guide", "tone:cozy"]);
    expect(created.content).toContain("Dry humor");

    // GET by id
    const getRes = await h.app.inject({
      method: "GET",
      url: `/api/characters/${created.id}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect((getRes.json() as CharacterTemplate).id).toBe(created.id);

    // PUT update + bad PUT -> 400
    const badPut = await h.app.inject({
      method: "PUT",
      url: `/api/characters/${created.id}`,
      payload: { tags: "not-an-array" },
    });
    expect(badPut.statusCode).toBe(400);

    const putRes = await h.app.inject({
      method: "PUT",
      url: `/api/characters/${created.id}`,
      payload: { creatorNotes: "Updated note." },
    });
    expect(putRes.statusCode).toBe(200);
    expect((putRes.json() as CharacterTemplate).creatorNotes).toBe(
      "Updated note.",
    );

    // Duplicate
    const dupRes = await h.app.inject({
      method: "POST",
      url: `/api/characters/${created.id}/duplicate`,
    });
    expect(dupRes.statusCode).toBe(201);
    const dup = dupRes.json() as CharacterTemplate;
    expect(dup.id).not.toBe(created.id);

    // Export JSON & re-import package
    const expRes = await h.app.inject({
      method: "GET",
      url: `/api/characters/${created.id}/export?format=json`,
    });
    expect(expRes.statusCode).toBe(200);
    expect(expRes.headers["x-export-format"]).toBe("json");

    const impRes = await h.app.inject({
      method: "POST",
      url: "/api/characters/import",
      payload: {
        fileName: "kestrel.chara.json",
        dataBase64: Buffer.from(expRes.rawPayload).toString("base64"),
      },
    });
    expect(impRes.statusCode).toBe(201);

    // Delete & 404 verification
    const delRes = await h.app.inject({
      method: "DELETE",
      url: `/api/characters/${dup.id}`,
    });
    expect(delRes.statusCode).toBe(200);

    const missingRes = await h.app.inject({
      method: "GET",
      url: `/api/characters/${dup.id}`,
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
