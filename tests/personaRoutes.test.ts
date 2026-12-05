import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { personaRoutes } from "../src/server/routes/personas";
import type { PlayerPersona } from "../src/schemas";

const tempDirs: string[] = [];

function createHarness() {
  const root = mkdtempSync(join(tmpdir(), "bl-persona-routes-"));
  tempDirs.push(root);
  const personasDir = join(root, "personas");
  const app = Fastify();
  return { app, personasDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("personaRoutes HTTP inject() contract suite", () => {
  it("supports atomic POST creation (including isDefault flip), CRUD, export/import, and 400 validation", async () => {
    const h = createHarness();
    await h.app.register(personaRoutes, { personasDir: h.personasDir });

    // Validation error -> 400
    const badCreate = await h.app.inject({
      method: "POST",
      url: "/api/personas",
      payload: { name: "   " },
    });
    expect(badCreate.statusCode).toBe(400);

    // First persona created atomically with all fields (auto-default since first)
    const create1 = await h.app.inject({
      method: "POST",
      url: "/api/personas",
      payload: {
        name: "Rowan",
        description: "A weathered cartographer.",
        bodyType: "Lean",
        appearance: "Copper hair and ink-stained fingers.",
        initialClothing: [{ slot: "Top", name: "canvas coat" }],
      },
    });
    expect(create1.statusCode).toBe(201);
    const p1 = create1.json() as PlayerPersona;
    expect(p1.name).toBe("Rowan");
    expect(p1.description).toBe("A weathered cartographer.");
    expect(p1.initialClothing).toEqual([{ slot: "Top", name: "canvas coat" }]);
    expect(p1.isDefault).toBe(true);

    // Second persona created atomically with isDefault: true flips default immediately
    const create2 = await h.app.inject({
      method: "POST",
      url: "/api/personas",
      payload: {
        name: "Sera",
        description: "Courier from the high docks.",
        isDefault: true,
      },
    });
    expect(create2.statusCode).toBe(201);
    const p2 = create2.json() as PlayerPersona;
    expect(p2.isDefault).toBe(true);

    const listRes = await h.app.inject({ method: "GET", url: "/api/personas" });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json() as PlayerPersona[];
    expect(list.find((p) => p.id === p2.id)?.isDefault).toBe(true);
    expect(list.find((p) => p.id === p1.id)?.isDefault).toBe(false);

    // Update & set-default back to p1
    const updateRes = await h.app.inject({
      method: "PUT",
      url: `/api/personas/${p2.id}`,
      payload: { bodyType: "Athletic" },
    });
    expect(updateRes.statusCode).toBe(200);
    expect((updateRes.json() as PlayerPersona).bodyType).toBe("Athletic");

    const setDefRes = await h.app.inject({
      method: "POST",
      url: `/api/personas/${p1.id}/set-default`,
    });
    expect(setDefRes.statusCode).toBe(200);

    // Export JSON and re-import
    const exportRes = await h.app.inject({
      method: "GET",
      url: `/api/personas/${p1.id}/export?format=json`,
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers["x-export-format"]).toBe("json");

    const importRes = await h.app.inject({
      method: "POST",
      url: "/api/personas/import",
      payload: {
        fileName: "rowan.persona.json",
        dataBase64: Buffer.from(exportRes.rawPayload).toString("base64"),
      },
    });
    expect(importRes.statusCode).toBe(201);

    // Delete p2 succeeds; 404 on missing
    const delRes = await h.app.inject({
      method: "DELETE",
      url: `/api/personas/${p2.id}`,
    });
    expect(delRes.statusCode).toBe(200);

    const missingRes = await h.app.inject({
      method: "GET",
      url: "/api/personas/persona_nope",
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
