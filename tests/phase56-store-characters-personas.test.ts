import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detailedCharacterFormToPayload,
  instanceToDetailedCharacterForm,
  normalizeDetailedCharacterForm,
} from "../src/client/engine/editorDrafts";
import { characterRoutes } from "../src/server/routes/characters";
import { personaRoutes } from "../src/server/routes/personas";
import {
  createCharacterTemplateRecord,
  createPersonaRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  listCharacterTemplates,
  listPersonas,
  updateCharacterTemplateRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import type {
  CharacterTemplate,
  ClothingItem,
  PlayerPersona,
  Playthrough,
} from "../src/schemas";

const tempDirs: string[] = [];
const apps: Array<ReturnType<typeof Fastify>> = [];

function createTempSandbox(prefix = "bl-phase56-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(root);
  return {
    root,
    dataDir: join(root, "playthroughs"),
    charactersDir: join(root, "characters"),
    personasDir: join(root, "personas"),
    settingsDir: join(root, "data"),
  };
}

async function createApp(opts: {
  dataDir: string;
  charactersDir: string;
  personasDir: string;
  settingsDir: string;
}) {
  const app = Fastify();
  apps.push(app);
  await app.register(characterRoutes, {
    dataDir: opts.dataDir,
    charactersDir: opts.charactersDir,
    settingsDir: opts.settingsDir,
  });
  await app.register(personaRoutes, {
    personasDir: opts.personasDir,
  });
  return app;
}

function isBackupName(name: string): boolean {
  return name.endsWith(".bak") || /\.bak\.[^/\\]+$/.test(name);
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (apps.length > 0) {
    await apps.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 5.6 — store, character edit, and persona contracts", () => {
  it("PUT /api/playthroughs/:id/characters/:characterId clears fields explicitly and enforces CCv2 read-only guards", async () => {
    const sandbox = createTempSandbox("bl-p56-edit-ccv2-");
    const app = await createApp(sandbox);

    const blTpl = createCharacterTemplateRecord("Aria", sandbox.charactersDir, {
      content: "[Species]: Human\n[Personality]\nCalm and observant.",
    });
    const ccv2BaseTpl = createCharacterTemplateRecord(
      "Vex",
      sandbox.charactersDir,
      {
        content: "Original CCv2 card sheet.",
      },
    );

    const seeded: Playthrough = createPlaythroughRecord(
      sandbox.dataDir,
      "Edit & CCv2 Guard Run",
      undefined,
      [blTpl.id, ccv2BaseTpl.id],
      undefined,
      undefined,
      {
        personasDir: sandbox.personasDir,
        charactersDir: sandbox.charactersDir,
      },
    );

    const blChar = seeded.characters.find((c) => c.templateId === blTpl.id);
    const ccv2Char = seeded.characters.find(
      (c) => c.templateId === ccv2BaseTpl.id,
    );
    expect(blChar).toBeDefined();
    expect(ccv2Char).toBeDefined();

    blChar!.storyRole = "Scout";
    blChar!.description = "Gate watcher";
    blChar!.mood = "alert";
    blChar!.towardPlayer = "cautious";
    blChar!.memorySummary = "Remembered the lantern signal.";
    const blInPtTpl = seeded.characterTemplates.find(
      (t) => t.id === blChar!.templateId,
    )!;
    blInPtTpl.summary = "Gate watcher";

    const ccv2InPtTpl = seeded.characterTemplates.find(
      (t) => t.id === ccv2Char!.templateId,
    )!;
    ccv2InPtTpl.format = "ccv2";
    ccv2InPtTpl.content = "Original CCv2 card sheet.";

    updatePlaythroughRecord(sandbox.dataDir, seeded);

    // Clear all optional text fields via editorDrafts while preserving clothing state
    const form = instanceToDetailedCharacterForm(blChar!, seeded);
    form.storyRole = "";
    form.summary = "";
    form.mood = "";
    form.towardPlayer = "";
    form.memorySummary = "";
    form.content = "";

    const preservedClothing: ClothingItem[] = [
      { slot: "Top", name: "Cloak", state: "damp" },
    ];
    const clearPayload = detailedCharacterFormToPayload(form, {
      parsedClothing: preservedClothing,
    });

    const clearRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${seeded.id}/characters/${blChar!.id}`,
      payload: clearPayload,
    });
    expect(clearRes.statusCode).toBe(200);

    const reloadedAfterClear = getPlaythroughRecord(sandbox.dataDir, seeded.id);
    expect(reloadedAfterClear).not.toBeNull();
    const reloadedBl = reloadedAfterClear!.characters.find(
      (c) => c.id === blChar!.id,
    )!;
    const reloadedBlTpl = reloadedAfterClear!.characterTemplates.find(
      (t) => t.id === blChar!.templateId,
    )!;

    expect(reloadedBl.storyRole).toBe("");
    expect(reloadedBl.description).toBe("");
    expect(reloadedBl.mood).toBe("");
    expect(reloadedBl.towardPlayer).toBe("");
    expect(reloadedBl.memorySummary).toBe("");
    expect(reloadedBl.clothing).toEqual(preservedClothing);
    expect(reloadedBl.clothing[0]?.state).toBe("damp");
    expect(reloadedBlTpl.summary).toBe("");
    expect(reloadedBlTpl.content).toBe("");

    // Whitespace-only name rejected with 400
    const blankNameRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${seeded.id}/characters/${blChar!.id}`,
      payload: { name: "   " },
    });
    expect(blankNameRes.statusCode).toBe(400);

    // CCv2 character: reject content, clothing, and startingClothing with 400
    for (const forbiddenPayload of [
      { content: "Edited CCv2 sheet" },
      { clothing: [{ slot: "Top", name: "Tunic" }] },
      { startingClothing: [{ slot: "Top", name: "Tunic" }] },
    ]) {
      const rejected = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${seeded.id}/characters/${ccv2Char!.id}`,
        payload: forbiddenPayload,
      });
      expect(rejected.statusCode).toBe(400);
    }

    // CCv2 character: allow runtime fields + name + inScene with 200
    const runtimeRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${seeded.id}/characters/${ccv2Char!.id}`,
      payload: {
        name: "Vex Updated",
        mood: "amused",
        towardPlayer: "warm",
        memorySummary: "Shared tea by the hearth.",
        conditions: ["tired", "alert"],
        flags: ["trusts_player"],
        inScene: false,
      },
    });
    expect(runtimeRes.statusCode).toBe(200);

    const reloadedAfterCcv2 = getPlaythroughRecord(sandbox.dataDir, seeded.id)!;
    const reloadedCcv2 = reloadedAfterCcv2.characters.find(
      (c) => c.id === ccv2Char!.id,
    )!;
    const reloadedCcv2Tpl = reloadedAfterCcv2.characterTemplates.find(
      (t) => t.id === ccv2Char!.templateId,
    )!;

    expect(reloadedCcv2.name).toBe("Vex Updated");
    expect(reloadedCcv2.mood).toBe("amused");
    expect(reloadedCcv2.towardPlayer).toBe("warm");
    expect(reloadedCcv2.memorySummary).toBe("Shared tea by the hearth.");
    expect(reloadedCcv2.conditions).toEqual(["tired", "alert"]);
    expect(reloadedCcv2.flags).toEqual(["trusts_player"]);
    expect(reloadedAfterCcv2.activeCharacters).not.toContain(ccv2Char!.id);
    expect(reloadedCcv2Tpl.name).toBe("Vex Updated");
    expect(reloadedCcv2Tpl.content).toBe("Original CCv2 card sheet.");
  });

  it("survives a 24-step populate/clear/rehydrate soak on PUT /api/playthroughs/:id/characters/:charId with untouched sibling", async () => {
    const sandbox = createTempSandbox("bl-p56-soak-");
    const app = await createApp(sandbox);

    const targetTpl = createCharacterTemplateRecord("Lyra", sandbox.charactersDir, {
      content: "[Species]: Fox\n[Personality]\nCurious",
      startingClothing: [{ slot: "Top", name: "Tunic" }],
    });
    const siblingTpl = createCharacterTemplateRecord(
      "Bram",
      sandbox.charactersDir,
      {
        content: "[Species]: Human\n[Personality]\nStoic",
        startingClothing: [{ slot: "Top", name: "Wool coat", state: "dry" }],
      },
    );

    const pt: Playthrough = createPlaythroughRecord(
      sandbox.dataDir,
      "24-Step Soak",
      undefined,
      [targetTpl.id, siblingTpl.id],
      undefined,
      undefined,
      {
        personasDir: sandbox.personasDir,
        charactersDir: sandbox.charactersDir,
      },
    );

    const targetChar = pt.characters.find((c) => c.templateId === targetTpl.id)!;
    const siblingChar = pt.characters.find(
      (c) => c.templateId === siblingTpl.id,
    )!;
    const siblingSnapshot = structuredClone(siblingChar);
    const siblingTplSnapshot = structuredClone(
      pt.characterTemplates.find((t) => t.id === siblingTpl.id)!,
    );

    const clothingVariants: ClothingItem[][] = [
      [],
      [{ slot: "Top", name: "Cloak", state: "damp" }],
      [
        { slot: "Top", name: "Linen shirt" },
        { slot: "Feet", name: "Boots", state: "muddy" },
      ],
      [{ slot: "Accessory", name: "Scarf", state: "frayed" }],
    ];

    for (let step = 0; step < 24; step += 1) {
      const clearText = step % 3 === 0;
      const parsedClothing = structuredClone(
        clothingVariants[step % clothingVariants.length]!,
      );
      const form = {
        name: step % 2 === 0 ? `Lyra ${step}` : `  Lyra ${step}  `,
        storyRole: clearText
          ? step % 2 === 0
            ? ""
            : "   "
          : `  Guide ${step} `,
        summary: clearText ? "" : ` Summary for step ${step} `,
        inScene: step % 2 === 0,
        content: clearText
          ? ""
          : `[Species]: Fox\n[Notes]\nStep ${step} observation`,
        clothing: parsedClothing,
        mood: clearText ? "" : ` focused-${step} `,
        towardPlayer: clearText ? "  " : ` trusting-${step} `,
        memorySummary: clearText ? "" : ` Recalled beat ${step} `,
        conditions:
          step % 3 === 0 ? [] : [`cond_${step}`, `status_${step % 5}`],
        flags: step % 2 === 0 ? [] : [`flag_${step}`],
      };

      const payload = detailedCharacterFormToPayload(form, { parsedClothing });
      const res = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/characters/${targetChar.id}`,
        payload,
      });
      expect(res.statusCode).toBe(200);

      const reloadedPt = getPlaythroughRecord(sandbox.dataDir, pt.id)!;
      const reloadedTarget = reloadedPt.characters.find(
        (c) => c.id === targetChar.id,
      )!;
      const reloadedSibling = reloadedPt.characters.find(
        (c) => c.id === siblingChar.id,
      )!;
      const reloadedSiblingTpl = reloadedPt.characterTemplates.find(
        (t) => t.id === siblingTpl.id,
      )!;

      expect(
        instanceToDetailedCharacterForm(reloadedTarget, reloadedPt),
      ).toEqual(normalizeDetailedCharacterForm(form, parsedClothing));

      const active = reloadedPt.activeCharacters ?? [];
      expect(new Set(active).size).toBe(active.length);
      expect(active.includes(targetChar.id)).toBe(form.inScene);
      expect(active.includes(siblingChar.id)).toBe(true);

      expect(reloadedSibling).toEqual(siblingSnapshot);
      expect(reloadedSiblingTpl).toEqual(siblingTplSnapshot);
    }
  }, 15_000);

  it("normalizes blank character metadata, blocks parentId self/3-node cycles, supports prototype-key names, and rejects bogus export format", async () => {
    const sandbox = createTempSandbox("bl-p56-chars-store-");
    const app = await createApp(sandbox);

    // Whitespace-only optional metadata normalized to undefined
    const blankMeta = createCharacterTemplateRecord(
      "BlankMeta",
      sandbox.charactersDir,
      {
        title: "   ",
        creator: "\t \n",
        cardVersion: " ",
        parentId: "   ",
      },
    );
    expect(blankMeta.title).toBeUndefined();
    expect(blankMeta.creator).toBeUndefined();
    expect(blankMeta.cardVersion).toBeUndefined();
    expect(blankMeta.parentId).toBeUndefined();

    const reloadedBlank = listCharacterTemplates(sandbox.charactersDir).find(
      (t) => t.id === blankMeta.id,
    )!;
    expect(reloadedBlank.title).toBeUndefined();
    expect(reloadedBlank.creator).toBeUndefined();
    expect(reloadedBlank.cardVersion).toBeUndefined();
    expect(reloadedBlank.parentId).toBeUndefined();

    // ParentId self-parent and 3-node descendant cycle guards (A -> B -> C)
    const nodeA = createCharacterTemplateRecord("NodeA", sandbox.charactersDir);
    const nodeB = createCharacterTemplateRecord("NodeB", sandbox.charactersDir, {
      parentId: nodeA.id,
    });
    const nodeC = createCharacterTemplateRecord("NodeC", sandbox.charactersDir, {
      parentId: nodeB.id,
    });

    const selfParented = updateCharacterTemplateRecord(
      nodeA.id,
      { parentId: nodeA.id },
      sandbox.charactersDir,
    );
    expect(selfParented?.parentId).toBeUndefined();

    const rootlessCycle = updateCharacterTemplateRecord(
      nodeA.id,
      { parentId: nodeC.id },
      sandbox.charactersDir,
    );
    expect(rootlessCycle?.parentId).toBeUndefined();

    // Also verify existing parentId on A is preserved when attempting A.parentId = C.id
    const nodeRoot = createCharacterTemplateRecord(
      "NodeRoot",
      sandbox.charactersDir,
    );
    const attached = updateCharacterTemplateRecord(
      nodeA.id,
      { parentId: nodeRoot.id },
      sandbox.charactersDir,
    );
    expect(attached?.parentId).toBe(nodeRoot.id);

    const preservedCycle = updateCharacterTemplateRecord(
      nodeA.id,
      { parentId: nodeC.id },
      sandbox.charactersDir,
    );
    expect(preservedCycle?.parentId).toBe(nodeRoot.id);

    const reloadedAfterCycle = listCharacterTemplates(
      sandbox.charactersDir,
    ).find((t) => t.id === nodeA.id);
    expect(reloadedAfterCycle?.parentId).toBe(nodeRoot.id);

    // Prototype-key names persist and list cleanly
    const protoKeys = ["__proto__", "constructor", "toString"];
    for (const keyName of protoKeys) {
      const created = createCharacterTemplateRecord(
        keyName,
        sandbox.charactersDir,
      );
      expect(created.name).toBe(keyName);
    }
    const listedNames = listCharacterTemplates(sandbox.charactersDir).map(
      (t) => t.name,
    );
    for (const keyName of protoKeys) {
      expect(listedNames).toContain(keyName);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Invalid export format query returns 400
    const badExport = await app.inject({
      method: "GET",
      url: `/api/characters/${nodeA.id}/export?format=bogus`,
    });
    expect(badExport.statusCode).toBe(400);
  });

  it("GET /api/characters/:id/avatar?type=bogus returns HTTP 400 (BUG-064)", async () => {
    const sandbox = createTempSandbox("bl-p56-char-avatar-probe-");
    const app = await createApp(sandbox);

    const char = createCharacterTemplateRecord("AvatarProbe", sandbox.charactersDir);
    const res = await app.inject({
      method: "GET",
      url: `/api/characters/${char.id}/avatar?type=bogus`,
    });

    expect(res.statusCode).toBe(400);
  });

  it("handles persona clone overrides, nonexistent cloneFromId, prototype-key names, and invalid avatar/export queries", async () => {
    const sandbox = createTempSandbox("bl-p56-personas-");
    const app = await createApp(sandbox);

    const source = createPersonaRecord(
      "Source",
      undefined,
      sandbox.personasDir,
      {
        description: "Veteran scout",
        bodyType: "Tall",
        appearance: "Scarred brow",
        initialClothing: [{ slot: "Top", name: "Leather jerkin", state: "worn" }],
        isDefault: true,
      },
    );

    const missingClone = createPersonaRecord(
      "Clone",
      "persona_missing",
      sandbox.personasDir,
    );
    expect(missingClone.name).toBe("Clone");
    expect(missingClone.description).toBe("");
    expect(missingClone.bodyType).toBe("");
    expect(missingClone.appearance).toBe("");
    expect(missingClone.initialClothing).toEqual([]);

    const overriddenClone = createPersonaRecord(
      "BlankedClone",
      source.id,
      sandbox.personasDir,
      {
        description: "",
        bodyType: "",
        appearance: "",
        initialClothing: [],
      },
    );
    expect(overriddenClone.description).toBe("");
    expect(overriddenClone.bodyType).toBe("");
    expect(overriddenClone.appearance).toBe("");
    expect(overriddenClone.initialClothing).toEqual([]);

    const reloaded = listPersonas(sandbox.personasDir);
    const reloadedOverride = reloaded.find((p) => p.id === overriddenClone.id)!;
    expect(reloadedOverride.description).toBe("");
    expect(reloadedOverride.bodyType).toBe("");
    expect(reloadedOverride.appearance).toBe("");
    expect(reloadedOverride.initialClothing).toEqual([]);

    const reloadedSource = reloaded.find((p) => p.id === source.id)!;
    expect(reloadedSource.description).toBe("Veteran scout");
    expect(reloadedSource.bodyType).toBe("Tall");
    expect(reloadedSource.appearance).toBe("Scarred brow");
    expect(reloadedSource.initialClothing).toEqual([
      { slot: "Top", name: "Leather jerkin", state: "worn" },
    ]);

    const protoKeys = ["__proto__", "constructor", "toString"];
    for (const keyName of protoKeys) {
      const p = createPersonaRecord(keyName, undefined, sandbox.personasDir);
      expect(p.name).toBe(keyName);
    }
    const listedNames = listPersonas(sandbox.personasDir).map((p) => p.name);
    for (const keyName of protoKeys) {
      expect(listedNames).toContain(keyName);
    }

    const badAvatar = await app.inject({
      method: "GET",
      url: `/api/personas/${source.id}/avatar?type=bogus`,
    });
    expect(badAvatar.statusCode).toBe(400);

    const badExport = await app.inject({
      method: "GET",
      url: `/api/personas/${source.id}/export?format=bogus`,
    });
    expect(badExport.statusCode).toBe(400);
  });

  it("createPersonaRecord persists defaultPersonaId for sole persona even with isDefault: false (BUG-066)", () => {
    const sandbox = createTempSandbox("bl-p56-default-hijack-");

    const zed = createPersonaRecord("Zed", undefined, sandbox.personasDir, {
      isDefault: false,
    });
    expect(zed.isDefault).toBe(true);

    const aaron = createPersonaRecord("Aaron", zed.id, sandbox.personasDir, {
      isDefault: false,
    });

    const personas = listPersonas(sandbox.personasDir);
    expect(personas.find((p) => p.id === zed.id)?.isDefault).toBe(true);
    expect(personas.find((p) => p.id === aaron.id)?.isDefault).toBe(false);
  });

  it("personaSlugs ignores timestamped .bak.<ts> quarantine folders on repeated deletes (BUG-067)", async () => {
    const sandbox = createTempSandbox("bl-p56-bak-scan-");
    const app = await createApp(sandbox);

    const alphaRes = await app.inject({
      method: "POST",
      url: "/api/personas",
      payload: { name: "Alpha", isDefault: true },
    });
    expect(alphaRes.statusCode).toBe(201);
    const alpha = alphaRes.json() as PlayerPersona;

    const mira1Res = await app.inject({
      method: "POST",
      url: "/api/personas",
      payload: { name: "Mira", isDefault: false },
    });
    expect(mira1Res.statusCode).toBe(201);
    const mira1 = mira1Res.json() as PlayerPersona;

    const del1 = await app.inject({
      method: "DELETE",
      url: `/api/personas/${mira1.id}`,
    });
    expect(del1.statusCode).toBe(200);

    const mira2Res = await app.inject({
      method: "POST",
      url: "/api/personas",
      payload: { name: "Mira", isDefault: false },
    });
    expect(mira2Res.statusCode).toBe(201);
    const mira2 = mira2Res.json() as PlayerPersona;

    const del2 = await app.inject({
      method: "DELETE",
      url: `/api/personas/${mira2.id}`,
    });
    expect(del2.statusCode).toBe(200);

    const errorSpy = vi.spyOn(console, "error");

    const listRes = await app.inject({
      method: "GET",
      url: "/api/personas",
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json() as PlayerPersona[];
    expect(listed.map((p) => p.id)).toEqual([alpha.id]);

    expect(errorSpy).not.toHaveBeenCalled();

    const dirEntries = readdirSync(sandbox.personasDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    const timestampedBaks = dirEntries.filter((name) =>
      /^mira\.bak\..+/.test(name),
    );
    expect(timestampedBaks.length).toBeGreaterThanOrEqual(1);

    for (const bakDir of timestampedBaks) {
      const innerEntries = readdirSync(join(sandbox.personasDir, bakDir));
      expect(innerEntries.some((f) => isBackupName(f))).toBe(false);
    }
  });

  it("reassigns default cleanly on persona delete and rejects deleting the last remaining persona with 400", async () => {
    const sandbox = createTempSandbox("bl-p56-persona-delete-");
    const app = await createApp(sandbox);

    const zed = (
      await app.inject({
        method: "POST",
        url: "/api/personas",
        payload: { name: "Zed", isDefault: true },
      })
    ).json() as PlayerPersona;

    const aaron = (
      await app.inject({
        method: "POST",
        url: "/api/personas",
        payload: { name: "Aaron", isDefault: false },
      })
    ).json() as PlayerPersona;

    const mira = (
      await app.inject({
        method: "POST",
        url: "/api/personas",
        payload: { name: "Mira", isDefault: true },
      })
    ).json() as PlayerPersona;

    // Delete current default Mira -> default reassigns cleanly to a surviving persona
    const delMira = await app.inject({
      method: "DELETE",
      url: `/api/personas/${mira.id}`,
    });
    expect(delMira.statusCode).toBe(200);

    const afterMira = (
      await app.inject({ method: "GET", url: "/api/personas" })
    ).json() as PlayerPersona[];
    expect(afterMira).toHaveLength(2);
    const defaultsAfterMira = afterMira.filter((p) => p.isDefault);
    expect(defaultsAfterMira).toHaveLength(1);
    expect([zed.id, aaron.id]).toContain(defaultsAfterMira[0]!.id);

    // Delete Aaron -> Zed remains as default
    const delAaron = await app.inject({
      method: "DELETE",
      url: `/api/personas/${aaron.id}`,
    });
    expect(delAaron.statusCode).toBe(200);

    const afterAaron = (
      await app.inject({ method: "GET", url: "/api/personas" })
    ).json() as PlayerPersona[];
    expect(afterAaron.map((p) => p.id)).toEqual([zed.id]);
    expect(afterAaron[0]?.isDefault).toBe(true);

    // Deleting last remaining persona returns 400
    const delLast = await app.inject({
      method: "DELETE",
      url: `/api/personas/${zed.id}`,
    });
    expect(delLast.statusCode).toBe(400);

    const stillZed = (
      await app.inject({ method: "GET", url: "/api/personas" })
    ).json() as PlayerPersona[];
    expect(stillZed.map((p) => p.id)).toEqual([zed.id]);
    expect(stillZed[0]?.isDefault).toBe(true);
  });

  it("handles same-millisecond burst creation of 20 characters and 20 personas with unique IDs, slugs, zero overwrites, and single default", () => {
    const sandbox = createTempSandbox("bl-p56-burst-");
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);

    const prefixA = "a".repeat(64);
    const prefixB = "b".repeat(64);
    const burstNames = [
      "Mira",
      "mira",
      "MIRA",
      "Mira",
      "Mira",
      "!!!",
      "???",
      "---",
      `${prefixA}-alpha`,
      `${prefixA}-beta`,
      `${prefixA}-gamma`,
      `${prefixB}-one`,
      `${prefixB}-two`,
      "Rowan",
      "rowan",
      "Kestrel",
      "Kestrel",
      "Lyra Vance",
      "Lyra  Vance",
      "Sera",
    ];
    expect(burstNames).toHaveLength(20);

    const createdChars: CharacterTemplate[] = [];
    const createdPersonas: PlayerPersona[] = [];
    for (const name of burstNames) {
      createdChars.push(
        createCharacterTemplateRecord(name, sandbox.charactersDir),
      );
      createdPersonas.push(
        createPersonaRecord(name, undefined, sandbox.personasDir),
      );
    }

    expect(createdChars).toHaveLength(20);
    expect(new Set(createdChars.map((c) => c.id)).size).toBe(20);

    const charSlugDirs = readdirSync(sandbox.charactersDir, {
      withFileTypes: true,
    })
      .filter((e) => e.isDirectory() && !isBackupName(e.name))
      .map((e) => e.name);
    expect(charSlugDirs).toHaveLength(20);
    expect(new Set(charSlugDirs).size).toBe(20);

    const reloadedChars = listCharacterTemplates(sandbox.charactersDir);
    expect(reloadedChars).toHaveLength(20);
    expect(new Set(reloadedChars.map((c) => c.id)).size).toBe(20);
    expect(reloadedChars.map((c) => c.name).sort()).toEqual(
      [...burstNames].sort(),
    );

    expect(createdPersonas).toHaveLength(20);
    expect(new Set(createdPersonas.map((p) => p.id)).size).toBe(20);

    const personaSlugDirs = readdirSync(sandbox.personasDir, {
      withFileTypes: true,
    })
      .filter((e) => e.isDirectory() && !isBackupName(e.name))
      .map((e) => e.name);
    expect(personaSlugDirs).toHaveLength(20);
    expect(new Set(personaSlugDirs).size).toBe(20);

    const reloadedPersonas = listPersonas(sandbox.personasDir);
    expect(reloadedPersonas).toHaveLength(20);
    expect(new Set(reloadedPersonas.map((p) => p.id)).size).toBe(20);
    expect(reloadedPersonas.map((p) => p.name).sort()).toEqual(
      [...burstNames].sort(),
    );
    expect(reloadedPersonas.filter((p) => p.isDefault)).toHaveLength(1);
  });
});
