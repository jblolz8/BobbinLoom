import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { CharacterTemplate, ScenarioCard } from "../src/schemas";
import { characterRoutes } from "../src/server/routes/characters";
import { scenarioRoutes } from "../src/server/routes/scenarios";
import {
  getCharacterTemplate,
  getLorebook,
  readScenarioCover,
  saveCharacterAvatar,
} from "../src/server/store";
import { makePng } from "./helpers/pngBuilder";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

function createHarness() {
  const root = mkdtempSync(join(tmpdir(), "bl-scen-routes-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const charactersDir = join(root, "characters");
  const scenariosDir = join(root, "scenarios");
  const lorebooksDir = join(root, "lorebooks");
  const settingsDir = join(root, "data");
  const app = Fastify();
  apps.push(app);
  return {
    app,
    dataDir,
    charactersDir,
    scenariosDir,
    lorebooksDir,
    settingsDir,
  };
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("scenarioRoutes HTTP inject() contract suite", () => {
  it("supports full CRUD, duplicate, cover upload/read/delete, export formats, and native + CCv2 import", async () => {
    const h = createHarness();
    await h.app.register(scenarioRoutes, {
      scenariosDir: h.scenariosDir,
      lorebooksDir: h.lorebooksDir,
    });

    // Blank name -> 400
    const badCreate = await h.app.inject({
      method: "POST",
      url: "/api/scenarios",
      payload: { name: "   " },
    });
    expect(badCreate.statusCode).toBe(400);

    // Create scenario
    const createRes = await h.app.inject({
      method: "POST",
      url: "/api/scenarios",
      payload: {
        name: "Sunken Observatory",
        summary: "An underwater star-charting dome.",
        content: "Coral clings to the brass lenses.",
        tags: ["setting:underwater", "tone:mysterious"],
        creator: "Astronomer",
        creatorNotes: "Emphasize sound and pressure.",
        firstMes: "Bioluminescence blooms beyond the dome glass.",
        alternateGreetings: ["A distant whale song vibrates the deck."],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as ScenarioCard;
    expect(created.name).toBe("Sunken Observatory");
    expect(created.spec).toBe("bobbinloom_scenario");

    // List & Get
    const listRes = await h.app.inject({
      method: "GET",
      url: "/api/scenarios",
    });
    expect(listRes.statusCode).toBe(200);
    expect((listRes.json() as ScenarioCard[]).length).toBe(1);

    const getRes = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect((getRes.json() as ScenarioCard).id).toBe(created.id);

    // Update (PUT) + bad PUT -> 400
    const badPut = await h.app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}`,
      payload: { tags: "not-an-array" },
    });
    expect(badPut.statusCode).toBe(400);

    const putRes = await h.app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}`,
      payload: { summary: "Updated dome summary." },
    });
    expect(putRes.statusCode).toBe(200);
    expect((putRes.json() as ScenarioCard).summary).toBe(
      "Updated dome summary.",
    );

    // Cover upload -> GET -> DELETE -> GET 404
    const noCoverRes = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/cover`,
    });
    expect(noCoverRes.statusCode).toBe(404);

    const uploadRes = await h.app.inject({
      method: "POST",
      url: `/api/scenarios/${created.id}/cover`,
      payload: {
        dataBase64: MINIMAL_PNG.toString("base64"),
        fileName: "observatory.png",
      },
    });
    expect(uploadRes.statusCode).toBe(200);

    const getCoverRes = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/cover`,
    });
    expect(getCoverRes.statusCode).toBe(200);
    expect(getCoverRes.rawPayload.length).toBeGreaterThan(0);

    // Export in default webp, png, json, ccv2-png, ccv2-json
    for (const fmt of [undefined, "webp", "png", "json", "ccv2-png", "ccv2-json"] as const) {
      const url = fmt
        ? `/api/scenarios/${created.id}/export?format=${fmt}`
        : `/api/scenarios/${created.id}/export`;
      const expRes = await h.app.inject({ method: "GET", url });
      expect(expRes.statusCode).toBe(200);
      expect(expRes.headers["x-export-format"]).toBe(fmt ?? "webp");
      expect(expRes.headers["content-disposition"]).toContain("attachment;");
    }

    // Re-import native webp via POST /api/scenarios/import
    const webpExportRes = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/export?format=webp`,
    });
    const reimportRes = await h.app.inject({
      method: "POST",
      url: "/api/scenarios/import",
      payload: {
        fileName: "sunken-observatory.scenario.webp",
        dataBase64: Buffer.from(webpExportRes.rawPayload).toString("base64"),
      },
    });
    expect(reimportRes.statusCode).toBe(201);
    const reimportedBody = reimportRes.json() as {
      record: ScenarioCard;
      created: boolean;
    };
    expect(reimportedBody.created).toBe(true);
    expect(reimportedBody.record.name).toBe("Sunken Observatory");
    expect(reimportedBody.record.id).not.toBe(created.id);

    // Import CCv2 PNG with embedded character_book + forbidden prompt fields
    const ccv2Png = makePng(
      Buffer.from(
        JSON.stringify({
          spec: "chara_card_v2",
          spec_version: "2.0",
          data: {
            name: "Clockwork Metro",
            description: "Brass subways beneath a sleeping city.",
            scenario: "Midnight express departure.",
            personality: "Industrial mystery.",
            mes_example: "<START>\n{{char}}: Tickets ready.",
            first_mes: "The platform bell rings.",
            alternate_greetings: ["Steam rises from the grates."],
            creator: "RailMaster",
            creator_notes: "Use moody lighting.",
            tags: ["steampunk"],
            system_prompt: "FORBIDDEN SYSTEM PROMPT",
            post_history_instructions: "FORBIDDEN PHI",
            character_book: {
              name: "Metro Routes",
              entries: [
                {
                  keys: ["line 4"],
                  content: "Line 4 loops around the foundry.",
                  enabled: true,
                },
              ],
            },
          },
        }),
        "utf8",
      ).toString("base64"),
    );
    const ccv2ImportRes = await h.app.inject({
      method: "POST",
      url: "/api/scenarios/import",
      payload: {
        fileName: "metro.png",
        dataBase64: ccv2Png.toString("base64"),
      },
    });
    expect(ccv2ImportRes.statusCode).toBe(201);
    const ccv2ImportBody = ccv2ImportRes.json() as {
      record: ScenarioCard;
      importedLorebook?: { id: string; name: string; entryCount: number };
    };
    expect(ccv2ImportBody.record.name).toBe("Clockwork Metro");
    expect(ccv2ImportBody.importedLorebook?.name).toBe("Metro Routes");
    expect(
      getLorebook(ccv2ImportBody.importedLorebook!.id, h.lorebooksDir)?.name,
    ).toBe("Metro Routes");
    expect(JSON.stringify(ccv2ImportBody.record)).not.toContain(
      "FORBIDDEN SYSTEM PROMPT",
    );
    expect(JSON.stringify(ccv2ImportBody.record)).not.toContain("FORBIDDEN PHI");

    // Duplicate scenario
    const dupRes = await h.app.inject({
      method: "POST",
      url: `/api/scenarios/${created.id}/duplicate`,
    });
    expect(dupRes.statusCode).toBe(201);
    const dup = dupRes.json() as ScenarioCard;
    expect(dup.id).not.toBe(created.id);

    // Delete cover
    const delCoverRes = await h.app.inject({
      method: "DELETE",
      url: `/api/scenarios/${created.id}/cover`,
    });
    expect(delCoverRes.statusCode).toBe(200);
    const afterDelCover = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/cover`,
    });
    expect(afterDelCover.statusCode).toBe(404);

    // Delete scenario & verify 404
    const delRes = await h.app.inject({
      method: "DELETE",
      url: `/api/scenarios/${dup.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    const missingRes = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${dup.id}`,
    });
    expect(missingRes.statusCode).toBe(404);
  });

  it("supports non-destructive POST /api/characters/:id/copy-to-scenario including cover copy", async () => {
    const h = createHarness();
    await h.app.register(characterRoutes, {
      dataDir: h.dataDir,
      charactersDir: h.charactersDir,
      scenariosDir: h.scenariosDir,
      lorebooksDir: h.lorebooksDir,
      settingsDir: h.settingsDir,
    });
    await h.app.register(scenarioRoutes, {
      scenariosDir: h.scenariosDir,
      lorebooksDir: h.lorebooksDir,
    });

    const createCharRes = await h.app.inject({
      method: "POST",
      url: "/api/characters",
      payload: {
        name: "Sky Harbor",
        title: "Sky Harbor Sandbox",
        creator: "Maker",
        content: "A bustling dirigible port.",
        scenario: "Storm clouds gather at dawn.",
        personality: "Breezy and adventurous.",
        mesExample: "<START>\n{{char}}: Mooring lines secured!",
        firstMes: "The dock bell rings across the clouds.",
        alternateGreetings: ["Fog blankets Pier 3."],
        linkedLorebookIds: ["lb_sky"],
        creatorNotes: "Open sandbox setting.",
        tags: ["setting:sky"],
      },
    });
    expect(createCharRes.statusCode).toBe(201);
    const createdChar = createCharRes.json() as CharacterTemplate;
    saveCharacterAvatar(
      createdChar.id,
      "portrait",
      MINIMAL_PNG,
      "png",
      h.charactersDir,
    );

    // Copy to scenarios
    const copyRes = await h.app.inject({
      method: "POST",
      url: `/api/characters/${createdChar.id}/copy-to-scenario`,
    });
    expect(copyRes.statusCode).toBe(201);
    const copyBody = copyRes.json() as { record: ScenarioCard };
    expect(copyBody.record.id).toMatch(/^scen_/);
    expect(copyBody.record.name).toBe("Sky Harbor Sandbox");
    expect(copyBody.record.content).toContain("[Description]");
    expect(copyBody.record.content).toContain("[Scenario]");
    expect(copyBody.record.firstMes).toBe(
      "The dock bell rings across the clouds.",
    );
    expect(copyBody.record.alternateGreetings).toEqual([
      "Fog blankets Pier 3.",
    ]);
    expect(copyBody.record.linkedLorebookIds).toEqual(["lb_sky"]);
    expect(copyBody.record.ccv2Scenario).toBe("Storm clouds gather at dawn.");
    expect(readScenarioCover(copyBody.record.id, h.scenariosDir)).not.toBeNull();

    // Original character card remains untouched
    const originalStillThere = getCharacterTemplate(
      createdChar.id,
      h.charactersDir,
    );
    expect(originalStillThere).not.toBeNull();
    expect(originalStillThere!.name).toBe("Sky Harbor");

    // Unknown character ID -> 404
    const missingCopy = await h.app.inject({
      method: "POST",
      url: "/api/characters/char_does_not_exist/copy-to-scenario",
    });
    expect(missingCopy.statusCode).toBe(404);
  });

  it("handles POST /api/scenarios/import edge cases: WebP without BLOM (400), flat V1 JSON, and flat native bobbinloom_scenario JSON", async () => {
    const h = createHarness();
    await h.app.register(scenarioRoutes, {
      scenariosDir: h.scenariosDir,
      lorebooksDir: h.lorebooksDir,
    });

    // 1. WebP without BLOM chunk -> 400
    const chunkPayload = Buffer.from([0x2f, 0x00, 0x00, 0x00]);
    const plainWebp = Buffer.alloc(12 + 8 + chunkPayload.length);
    plainWebp.write("RIFF", 0, 4, "ascii");
    plainWebp.writeUInt32LE(plainWebp.length - 8, 4);
    plainWebp.write("WEBP", 8, 4, "ascii");
    plainWebp.write("VP8L", 12, 4, "ascii");
    plainWebp.writeUInt32LE(chunkPayload.length, 16);
    chunkPayload.copy(plainWebp, 20);

    const badWebpRes = await h.app.inject({
      method: "POST",
      url: "/api/scenarios/import",
      payload: {
        fileName: "no-blom.webp",
        dataBase64: plainWebp.toString("base64"),
      },
    });
    expect(badWebpRes.statusCode).toBe(400);

    // 2. Flat V1 JSON card -> 201
    const v1Json = JSON.stringify({
      name: "Old Tavern V1",
      description: "A weathered roadside inn.",
      scenario: "Snowstorm traps travelers overnight.",
      first_mes: "The hearth crackles as {{user}} enters.",
      tags: "cozy, winter",
    });
    const v1Res = await h.app.inject({
      method: "POST",
      url: "/api/scenarios/import",
      payload: {
        fileName: "old-tavern.json",
        dataBase64: Buffer.from(v1Json, "utf8").toString("base64"),
      },
    });
    expect(v1Res.statusCode).toBe(201);
    const v1Body = v1Res.json() as { record: ScenarioCard; created: boolean };
    expect(v1Body.created).toBe(true);
    expect(v1Body.record.name).toBe("Old Tavern V1");
    expect(v1Body.record.content).toContain("[Description]");
    expect(v1Body.record.content).toContain("[Scenario]");
    expect(v1Body.record.firstMes).toBe(
      "The hearth crackles as {{user}} enters.",
    );

    // 3. Flat native `{ spec: "bobbinloom_scenario", name, content }` JSON -> 201
    const flatNativeJson = JSON.stringify({
      spec: "bobbinloom_scenario",
      name: "Flat Native World",
      content: "Direct flat native scenario prose.",
      tags: ["sandbox"],
    });
    const flatRes = await h.app.inject({
      method: "POST",
      url: "/api/scenarios/import",
      payload: {
        fileName: "flat-native.scenario.json",
        dataBase64: Buffer.from(flatNativeJson, "utf8").toString("base64"),
      },
    });
    expect(flatRes.statusCode).toBe(201);
    const flatBody = flatRes.json() as { record: ScenarioCard; created: boolean };
    expect(flatBody.created).toBe(true);
    expect(flatBody.record.name).toBe("Flat Native World");
    expect(flatBody.record.content).toBe("Direct flat native scenario prose.");
    expect(flatBody.record.tags).toEqual(["sandbox"]);
  });

  it("enforces cover-upload data-URI/empty/traversal/secret-stripping contracts and portrait-less + secret-stripping copy-to-scenario", async () => {
    const h = createHarness();
    await h.app.register(characterRoutes, {
      dataDir: h.dataDir,
      charactersDir: h.charactersDir,
      scenariosDir: h.scenariosDir,
      lorebooksDir: h.lorebooksDir,
      settingsDir: h.settingsDir,
    });
    await h.app.register(scenarioRoutes, {
      scenariosDir: h.scenariosDir,
      lorebooksDir: h.lorebooksDir,
    });

    const createRes = await h.app.inject({
      method: "POST",
      url: "/api/scenarios",
      payload: { name: "Hardened Cover Realm", content: "Safe realm." },
    });
    expect(createRes.statusCode).toBe(201);
    const scen = createRes.json() as ScenarioCard;

    // 1. Empty decoded base64 -> 400
    const emptyCoverRes = await h.app.inject({
      method: "POST",
      url: `/api/scenarios/${scen.id}/cover`,
      payload: { dataBase64: "data:image/png;base64," },
    });
    expect(emptyCoverRes.statusCode).toBe(400);

    // 2. Traversal :id -> 404
    const traversalIdRes = await h.app.inject({
      method: "GET",
      url: "/api/scenarios/..%2F..%2Fetc/cover",
    });
    expect(traversalIdRes.statusCode).toBe(404);

    // 3. Cover upload with data: URI prefix, traversal fileName, and embedded secret PNG metadata -> 200 & secrets stripped
    const secretPng = makePng(
      Buffer.from(
        JSON.stringify({
          spec: "chara_card_v3",
          spec_version: "3.0",
          data: {
            name: "Hidden",
            system_prompt: "HTTP_COVER_SECRET_SYS",
            post_history_instructions: "HTTP_COVER_SECRET_PHI",
          },
        }),
        "utf8",
      ).toString("base64"),
      "tEXt",
      "ccv3",
    );
    const uploadCoverRes = await h.app.inject({
      method: "POST",
      url: `/api/scenarios/${scen.id}/cover`,
      payload: {
        dataBase64: `data:image/png;base64,${secretPng.toString("base64")}`,
        fileName: "../../../evil.png",
      },
    });
    expect(uploadCoverRes.statusCode).toBe(200);
    const uploadRecord = (uploadCoverRes.json() as { record: ScenarioCard })
      .record;
    expect(uploadRecord.customPortrait).toBe("hardened-cover-realm.png");

    const streamedCoverRes = await h.app.inject({
      method: "GET",
      url: `/api/scenarios/${scen.id}/cover`,
    });
    expect(streamedCoverRes.statusCode).toBe(200);
    const streamedText = streamedCoverRes.rawPayload.toString("latin1");
    expect(streamedText).not.toContain("HTTP_COVER_SECRET_SYS");
    expect(streamedText).not.toContain("HTTP_COVER_SECRET_PHI");
    expect(streamedText).not.toContain("ccv3");

    // 4. Portrait-less character copy-to-scenario succeeds cleanly with no cover
    const bareCharRes = await h.app.inject({
      method: "POST",
      url: "/api/characters",
      payload: { name: "Portraitless Guide", content: "No art attached." },
    });
    expect(bareCharRes.statusCode).toBe(201);
    const bareChar = bareCharRes.json() as CharacterTemplate;

    const bareCopyRes = await h.app.inject({
      method: "POST",
      url: `/api/characters/${bareChar.id}/copy-to-scenario`,
    });
    expect(bareCopyRes.statusCode).toBe(201);
    const bareCopy = (bareCopyRes.json() as { record: ScenarioCard }).record;
    expect(bareCopy.name).toBe("Portraitless Guide");
    expect(readScenarioCover(bareCopy.id, h.scenariosDir)).toBeNull();

    // 5. Character whose portrait carries embedded PNG secrets -> copy-to-scenario strips secrets from copied cover
    const secretCharRes = await h.app.inject({
      method: "POST",
      url: "/api/characters",
      payload: { name: "Secret Portrait Char", content: "Has metadata PNG." },
    });
    expect(secretCharRes.statusCode).toBe(201);
    const secretChar = secretCharRes.json() as CharacterTemplate;
    saveCharacterAvatar(
      secretChar.id,
      "portrait",
      secretPng,
      "png",
      h.charactersDir,
    );

    const secretCopyRes = await h.app.inject({
      method: "POST",
      url: `/api/characters/${secretChar.id}/copy-to-scenario`,
    });
    expect(secretCopyRes.statusCode).toBe(201);
    const secretCopy = (secretCopyRes.json() as { record: ScenarioCard })
      .record;
    const copiedCover = readScenarioCover(secretCopy.id, h.scenariosDir);
    expect(copiedCover).not.toBeNull();
    const copiedText = copiedCover!.bytes.toString("latin1");
    expect(copiedText).not.toContain("HTTP_COVER_SECRET_SYS");
    expect(copiedText).not.toContain("HTTP_COVER_SECRET_PHI");
    expect(copiedText).not.toContain("ccv3");
  });
});
