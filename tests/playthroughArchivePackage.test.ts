import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInitialPlaythrough,
  remapPlaythroughIdentity,
} from "../src/engine/engine";
import { saveImageBytes } from "../src/server/imageStore";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../src/server/playthroughArchive/playthroughPackage";
import { playthroughArchiveRoutes } from "../src/server/routes/playthroughArchive";
import {
  branchPlaythroughRecord,
  getPlaythroughRecord,
  listPlaythroughTimelines,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082",
  "hex",
);

const PNG_ALT = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex",
);

describe("playthrough archive export & import", () => {
  const dirs: string[] = [];

  function makeEnv() {
    const root = mkdtempSync(join(tmpdir(), "bl-archive-test-"));
    dirs.push(root);
    return {
      dataDir: join(root, "data"),
      imagesDir: join(root, "data", "images"),
    };
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function buildRichPlaythrough(dataDir: string, imagesDir: string) {
    const pt = createInitialPlaythrough("Sky Spire Chronicles");
    pt.turn = 2;
    pt.tags = ["theme:fantasy", "setting:academy"];

    // Store one image in per-playthrough images/ and one in legacy data/images/
    const perPtImg = saveImageBytes(
      PNG_1X1,
      "image/png",
      playthroughImagesDir(dataDir, pt.id),
    );
    const legacyImg = saveImageBytes(PNG_ALT, "image/png", imagesDir);

    pt.messages.push(
      {
        id: "msg_u1",
        role: "user",
        content: "We climb the clocktower.",
        createdAt: new Date().toISOString(),
        turn: 1,
      },
      {
        id: "msg_a1",
        role: "assistant",
        content: "Wind whistles past the brass gears.",
        createdAt: new Date().toISOString(),
        turn: 1,
        images: [
          {
            file: perPtImg.file,
            prompt: "clocktower vista",
            providerId: "img_1",
            model: "test-model",
            createdAt: new Date().toISOString(),
          },
        ],
      },
      {
        id: "msg_a2",
        role: "assistant",
        content: "A lantern flickers in the gallery.",
        createdAt: new Date().toISOString(),
        turn: 2,
        images: [
          {
            file: legacyImg.file,
            prompt: "lantern gallery",
            providerId: "img_1",
            model: "test-model",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    );

    pt.cover = { file: perPtImg.file, updatedAt: new Date().toISOString() };
    pt.memoryEvents.push({
      id: "ev_1",
      playthroughId: pt.id,
      branchId: pt.branchId,
      turn: 1,
      type: "milestone",
      summary: "Reached the clocktower summit.",
      importance: 4,
      pinned: true,
      tags: ["clocktower"],
      createdAt: new Date().toISOString(),
    });
    pt.memoryLayers = {
      recent: [
        {
          id: "ev_2",
          playthroughId: pt.id,
          branchId: pt.branchId,
          turn: 2,
          type: "event",
          summary: "Spotted the lantern signal.",
          importance: 3,
          tags: [],
          createdAt: new Date().toISOString(),
        },
      ],
      compressed: [],
    };
    pt.snapshots = {
      msg_a1: {
        turn: 1,
        playerCharacter: pt.playerCharacter,
        characters: pt.characters,
        activeCharacters: pt.activeCharacters,
        worldState: pt.worldState,
        inventory: pt.inventory,
        itemCatalog: pt.itemCatalog,
        characterTemplates: pt.characterTemplates,
        lorebookIds: pt.lorebookIds,
        currentChapterStartedAtTurn: pt.currentChapterStartedAtTurn,
        memoryEvents: [...pt.memoryEvents],
        memoryLayers: {
          recent: [...pt.memoryLayers.recent],
          compressed: [],
        },
        chapters: [],
        storyMetaSummaries: [],
      },
    };

    updatePlaythroughRecord(dataDir, pt);
    return { pt, perPtImg: perPtImg.file, legacyImg: legacyImg.file };
  }

  it("remaps playthrough identity across root, characters, memoryEvents, memoryLayers, and snapshots", () => {
    const env = makeEnv();
    const { pt } = buildRichPlaythrough(env.dataDir, env.imagesDir);

    const remapped = remapPlaythroughIdentity(pt, {
      newId: "play_fresh_1",
      newBranchId: "branch_fresh_1",
      preserveLineage: false,
    });

    expect(remapped.id).toBe("play_fresh_1");
    expect(remapped.branchId).toBe("branch_fresh_1");
    expect(remapped.rootPlaythroughId).toBeUndefined();
    expect(remapped.memoryEvents[0].playthroughId).toBe("play_fresh_1");
    expect(remapped.memoryLayers?.recent[0].playthroughId).toBe("play_fresh_1");
    expect(remapped.snapshots?.msg_a1.memoryEvents[0].playthroughId).toBe(
      "play_fresh_1",
    );
    expect(
      remapped.snapshots?.msg_a1.memoryLayers?.recent[0].playthroughId,
    ).toBe("play_fresh_1");
    // Original object untouched
    expect(pt.id).not.toBe("play_fresh_1");
    expect(pt.snapshots?.msg_a1.memoryEvents[0].playthroughId).toBe(pt.id);
  });

  it("round-trips a single playthrough with per-playthrough + legacy images and fresh IDs", () => {
    const env = makeEnv();
    const { pt, perPtImg, legacyImg } = buildRichPlaythrough(
      env.dataDir,
      env.imagesDir,
    );

    const exported = exportPlaythroughArchive(pt.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      includeTimelines: false,
    });
    expect(exported).not.toBeNull();
    expect(exported!.playthroughCount).toBe(1);
    expect(exported!.imageCount).toBe(2);
    expect(exported!.fileName).toBe("sky-spire-chronicles.blplay.zip");

    // Import into the same dataDir — must mint fresh IDs and copy images into new playthrough dir
    const imported = importPlaythroughArchive(exported!.zip, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      fileName: exported!.fileName,
    });

    expect(imported.importedCount).toBe(1);
    expect(imported.imageCount).toBe(2);
    expect(imported.warnings).toEqual([]);
    expect(imported.playthrough.id).not.toBe(pt.id);
    expect(imported.playthrough.branchId).not.toBe(pt.branchId);
    expect(imported.playthrough.name).toBe(pt.name);
    expect(imported.playthrough.tags).toEqual(pt.tags);
    expect(imported.playthrough.memoryEvents[0].playthroughId).toBe(
      imported.playthrough.id,
    );
    expect(
      imported.playthrough.snapshots?.msg_a1.memoryEvents[0].playthroughId,
    ).toBe(imported.playthrough.id);

    // Both images exist inside the newly imported playthrough's folder
    const importedImgDir = playthroughImagesDir(
      env.dataDir,
      imported.playthrough.id,
    );
    expect(existsSync(join(importedImgDir, perPtImg))).toBe(true);
    expect(existsSync(join(importedImgDir, legacyImg))).toBe(true);
    expect(readFileSync(join(importedImgDir, perPtImg)).equals(PNG_1X1)).toBe(
      true,
    );
    expect(readFileSync(join(importedImgDir, legacyImg)).equals(PNG_ALT)).toBe(
      true,
    );

    // Original record remains completely intact
    const origReloaded = getPlaythroughRecord(env.dataDir, pt.id);
    expect(origReloaded?.id).toBe(pt.id);
  });

  it("exports & imports an entire Timeline Tree via Fastify routes with isolated remapped lineage", async () => {
    const env = makeEnv();
    const { pt } = buildRichPlaythrough(env.dataDir, env.imagesDir);

    const branch1 = branchPlaythroughRecord(
      env.dataDir,
      pt.id,
      "msg_a1",
      "Branch Alpha",
    );
    expect(branch1).not.toBeNull();
    const branch2 = branchPlaythroughRecord(
      env.dataDir,
      branch1!.id,
      "msg_a1",
      "Branch Beta",
    );
    expect(branch2).not.toBeNull();

    const app = Fastify();
    await app.register(playthroughArchiveRoutes, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
    });

    try {
      // Export whole timeline tree from a child branch ID
      const exportRes = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${branch1!.id}/export?includeTimelines=true`,
      });
      expect(exportRes.statusCode).toBe(200);
      expect(exportRes.headers["content-type"]).toBe("application/zip");
      expect(exportRes.headers["x-playthrough-count"]).toBe("3");
      expect(exportRes.headers["content-disposition"]).toContain(
        ".timelines.blplay.zip",
      );

      // Import into same server via raw binary ZIP upload
      const importRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: {
          "content-type": "application/zip",
          "x-file-name": encodeURIComponent("sky-spire.timelines.blplay.zip"),
        },
        payload: exportRes.rawPayload,
      });
      expect(importRes.statusCode).toBe(201);
      const body = importRes.json() as {
        playthrough: { id: string; branchId: string; isTimelineBranch?: boolean };
        importedCount: number;
        imageCount: number;
      };
      expect(body.importedCount).toBe(3);
      expect(body.playthrough.id).not.toBe(pt.id);
      expect(body.playthrough.isTimelineBranch).toBeUndefined();

      // Verify the imported timeline family has 3 linked records and zero ID overlap with original family
      const originalIds = new Set([pt.id, branch1!.id, branch2!.id]);
      const originalBranches = new Set([
        pt.branchId,
        branch1!.branchId,
        branch2!.branchId,
      ]);

      const importedFamily = listPlaythroughTimelines(
        env.dataDir,
        body.playthrough.id,
      );
      expect(importedFamily).toHaveLength(3);
      for (const rec of importedFamily) {
        expect(originalIds.has(rec.id)).toBe(false);
        expect(originalBranches.has(rec.branchId)).toBe(false);
        expect(rec.rootPlaythroughId).toBe(body.playthrough.id);
      }

      const importedBranchAlpha = importedFamily.find(
        (r) => r.name === "Branch Alpha",
      );
      const importedBranchBeta = importedFamily.find(
        (r) => r.name === "Branch Beta",
      );
      expect(importedBranchAlpha?.parentBranchId).toBe(
        body.playthrough.branchId,
      );
      expect(importedBranchBeta?.parentBranchId).toBe(
        importedBranchAlpha?.branchId,
      );

      // Exporting a single branch (includeTimelines=false) strips lineage on import
      const singleBranchExport = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${branch1!.id}/export`,
      });
      expect(singleBranchExport.statusCode).toBe(200);
      expect(singleBranchExport.headers["x-playthrough-count"]).toBe("1");

      const singleImport = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: { "content-type": "application/octet-stream" },
        payload: singleBranchExport.rawPayload,
      });
      expect(singleImport.statusCode).toBe(201);
      const standalone = singleImport.json().playthrough;
      expect(standalone.parentBranchId).toBeUndefined();
      expect(standalone.isTimelineBranch).toBeUndefined();
      expect(standalone.rootPlaythroughId).toBeUndefined();

      // Bare JSON backup recovery via application/json
      const bareJsonImport = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: {
          "content-type": "application/json",
          "x-file-name": encodeURIComponent("backup.json"),
        },
        payload: JSON.stringify(pt),
      });
      expect(bareJsonImport.statusCode).toBe(201);
      const bareBody = bareJsonImport.json();
      expect(bareBody.importedCount).toBe(1);
      expect(bareBody.playthrough.id).not.toBe(pt.id);
      expect(bareBody.playthrough.name).toBe(pt.name);

      // Error paths: invalid query, missing ID, corrupt payload
      const badQuery = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${pt.id}/export?includeTimelines=maybe`,
      });
      expect(badQuery.statusCode).toBe(400);

      const missingId = await app.inject({
        method: "GET",
        url: "/api/playthroughs/does-not-exist/export",
      });
      expect(missingId.statusCode).toBe(404);

      const corruptImport = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: { "content-type": "application/zip" },
        payload: Buffer.from("PK\x03\x04corrupted-garbage"),
      });
      expect(corruptImport.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
