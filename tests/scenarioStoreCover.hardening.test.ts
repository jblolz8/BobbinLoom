import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankPlaythrough } from "../src/engine/engine";
import type {
  CharacterTemplate,
  Playthrough,
  PlaythroughCoverView,
  PlaythroughListResponse,
  ScenarioCard,
} from "../src/schemas";
import {
  COVER_COLLAGE_LIMIT,
  resolvePlaythroughCover,
} from "../src/server/coverResolver";
import * as imageTranscode from "../src/server/imageTranscode";
import { cleanupStaleTmp } from "../src/server/persistence";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../src/server/playthroughArchive/playthroughPackage";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { scenarioRoutes } from "../src/server/routes/scenarios";
import {
  branchPlaythroughRecord,
  createScenario,
  deleteScenario,
  deleteScenarioCover,
  duplicateScenario,
  getScenario,
  getScenarioCoverPath,
  importCharacterCard,
  listPlaythroughRecords,
  listScenarios,
  readScenarioCover,
  resolvePlaythroughScenarioText,
  resolveScenarioCover,
  saveCharacterAvatar,
  saveScenario,
  saveScenarioCover,
  updatePlaythroughRecord,
  updateScenario,
} from "../src/server/store";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** Minimal valid RIFF/WEBP container carrying a 4-byte VP8L payload so
 *  `saveScenarioCover` persists distinct covers verbatim without transcoding. */
function makeMinimalWebp(seed: number): Buffer {
  const payload = Buffer.alloc(4);
  payload.writeUInt32LE(seed >>> 0, 0);
  const buf = Buffer.alloc(12 + 8 + payload.length);
  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write("WEBP", 8, 4, "ascii");
  buf.write("VP8L", 12, 4, "ascii");
  buf.writeUInt32LE(payload.length, 16);
  payload.copy(buf, 20);
  return buf;
}

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-scen-cover-hardening-"));
  tempDirs.push(dir);
  return dir;
}

function seedPortraitCharacter(
  charactersDir: string,
  name: string,
  webpSeed: number,
): CharacterTemplate {
  const imported = importCharacterCard(
    {
      name,
      description: "[Species]: Human",
      personality: "",
      scenario: "",
      creator: "test",
      creatorNotes: "",
      tags: [],
      characterVersion: "1",
    },
    MINIMAL_PNG,
    "png",
    charactersDir,
  ).record;
  const updated = saveCharacterAvatar(
    imported.id,
    "portrait",
    makeMinimalWebp(webpSeed),
    "webp",
    charactersDir,
  );
  return updated ?? imported;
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

describe("Scenario cover & store hardening", () => {
  it.each(["..", ".", "brainstorm"])(
    "BUG-203: resolveScenarioCover_NonFileCustomPortrait_ReturnsNullAndFallsThroughToCastCollage (%s)",
    async (badValue) => {
      // Arrange
      const root = makeTempRoot();
      const dataDir = join(root, "playthroughs");
      const imagesDir = join(root, "images");
      const charactersDir = join(root, "characters");
      const scenariosDir = join(root, "scenarios");

      const castMember = seedPortraitCharacter(charactersDir, "Mira", 11);
      const scen = createScenario(
        { name: "Glass Harbor", content: "Fog rolls past the glass piers." },
        scenariosDir,
      );
      const folder = join(scenariosDir, "glass-harbor");
      const brainstormDir = join(folder, "brainstorm");
      const sentinelFile = join(brainstormDir, "keep.txt");
      mkdirSync(brainstormDir, { recursive: true });
      writeFileSync(sentinelFile, "do-not-delete", "utf8");

      saveScenario({ ...scen, customPortrait: badValue }, scenariosDir);

      const pt = createBlankPlaythrough("Glass Harbor Run", undefined, [
        castMember,
      ]);
      pt.scenarioId = scen.id;

      // Act & Assert — non-file customPortrait must never resolve as cover art
      expect(getScenarioCoverPath(scen.id, scenariosDir)).toBeNull();
      expect(readScenarioCover(scen.id, scenariosDir)).toBeNull();
      expect(resolveScenarioCover(scen.id, scenariosDir)).toBeNull();
      expect(
        resolvePlaythroughCover(pt, {
          imagesDir,
          dataDir,
          charactersDir,
          scenariosDir,
        })?.source,
      ).toBe("cast");

      deleteScenarioCover(scen.id, scenariosDir);
      await saveScenarioCover(scen.id, makeMinimalWebp(1), "webp", scenariosDir);
      expect(existsSync(sentinelFile)).toBe(true);
    },
  );

  it("scenarioStore_FrozenClockBurstAndSlugCap64_MaintainsUniqueIdsAndFolderIsolation", async () => {
    // Arrange
    const frozenMs = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(frozenMs);
    const root = makeTempRoot();
    const scenariosDir = join(root, "scenarios");

    const title63 = "a".repeat(63);
    const title64 = "a".repeat(64);
    const title65 = `${"a".repeat(64)}z`;
    const titles = [
      title63,
      title64,
      title65,
      ...Array.from({ length: 21 }, () => title65),
    ];
    const cover64 = makeMinimalWebp(64);
    const cover65 = makeMinimalWebp(65);
    expect(cover64.equals(cover65)).toBe(false);

    // Act — burst-create 24 scenarios inside the same frozen millisecond
    const created = titles.map((name) =>
      createScenario({ name, content: `Entry for ${name}` }, scenariosDir),
    );
    const s64 = created[1]!;
    const s65 = created[2]!;

    await saveScenarioCover(s64.id, cover64, "webp", scenariosDir);
    await saveScenarioCover(s65.id, cover65, "webp", scenariosDir);

    const renamedAway = updateScenario(
      s65.id,
      { name: "b".repeat(65) },
      scenariosDir,
    );
    expect(renamedAway).not.toBeNull();
    const renamedBack = updateScenario(
      s65.id,
      { name: title65 },
      scenariosDir,
    );
    expect(renamedBack).not.toBeNull();

    const duplicated = duplicateScenario(s65.id, scenariosDir);
    expect(duplicated).not.toBeNull();

    const staleTmpPath = join(
      scenariosDir,
      "a".repeat(64),
      `${"a".repeat(64)}.json.tmp.9999.dead`,
    );
    writeFileSync(staleTmpPath, "corrupt", "utf8");

    // Assert
    const expectedIds = Array.from(
      { length: 24 },
      (_, idx) => `scen_${frozenMs + idx}`,
    );
    expect(created.map((s) => s.id)).toEqual(expectedIds);
    expect(new Set(created.map((s) => s.id)).size).toBe(24);

    const listedFirst = listScenarios(scenariosDir);
    const listedSecond = listScenarios(scenariosDir);
    expect(listedFirst).toHaveLength(25);
    expect(listedFirst.map((s) => s.id)).toEqual(listedSecond.map((s) => s.id));
    expect(listedFirst.some((s) => s.id === duplicated!.id)).toBe(true);
    expect(existsSync(staleTmpPath)).toBe(true);

    expect(readScenarioCover(s64.id, scenariosDir)?.bytes.equals(cover64)).toBe(
      true,
    );
    expect(readScenarioCover(s65.id, scenariosDir)?.bytes.equals(cover65)).toBe(
      true,
    );
  });

  it("scenarioStore_RenameDuplicateQuarantineSlugReuseAndArchiveMissingScenarioWarning", async () => {
    // Arrange
    const root = makeTempRoot();
    const srcDataDir = join(root, "src-playthroughs");
    const dstDataDir = join(root, "dst-playthroughs");
    const imagesDir = join(root, "src-images");
    const dstImagesDir = join(root, "dst-images");
    const charactersDir = join(root, "characters");
    const scenariosDir = join(root, "scenarios");

    const castMember = seedPortraitCharacter(charactersDir, "Rowan", 21);
    const cover1 = makeMinimalWebp(10);
    const cover2 = makeMinimalWebp(20);
    expect(cover1.equals(cover2)).toBe(false);

    const scenA = createScenario(
      { name: "Lantern Harbor", content: "Lanterns guide {{user}} home." },
      scenariosDir,
    );
    await saveScenarioCover(scenA.id, cover1, "webp", scenariosDir);

    const scenB = createScenario(
      { name: "Lantern Harbor", content: "Rival piers in the fog." },
      scenariosDir,
    );
    await saveScenarioCover(scenB.id, cover2, "webp", scenariosDir);

    const scenC = duplicateScenario(scenA.id, scenariosDir);
    expect(scenC).not.toBeNull();

    const renamedA = updateScenario(
      scenA.id,
      { name: "Storm Harbor" },
      scenariosDir,
    );
    expect(renamedA).not.toBeNull();

    const leftoverTmp = join(
      scenariosDir,
      "storm-harbor",
      "storm-harbor.json.tmp.99999.abc-123",
    );
    writeFileSync(leftoverTmp, "partial", "utf8");

    // Delete duplicate cover only — originals stay isolated and distinct
    deleteScenarioCover(scenC!.id, scenariosDir);
    expect(readScenarioCover(scenC!.id, scenariosDir)).toBeNull();
    expect(
      readScenarioCover(scenA.id, scenariosDir)?.bytes.equals(cover1),
    ).toBe(true);
    expect(
      readScenarioCover(scenB.id, scenariosDir)?.bytes.equals(cover2),
    ).toBe(true);

    const pt1 = createBlankPlaythrough("Harbor Chronicle", undefined, [
      castMember,
    ]);
    pt1.scenarioId = scenA.id;
    pt1.scenarioDescription = "Local hook for {{user}}.";
    pt1.messages = [
      {
        id: "msg_1",
        role: "assistant",
        content: "Rain rattles the quay.",
        createdAt: pt1.createdAt,
        turn: 0,
      },
    ];
    updatePlaythroughRecord(srcDataDir, pt1);

    const branch = branchPlaythroughRecord(
      srcDataDir,
      pt1.id,
      "msg_1",
      "Storm Branch",
    );
    expect(branch).not.toBeNull();
    expect(branch!.scenarioId).toBe(scenA.id);

    const exported = exportPlaythroughArchive(pt1.id, {
      dataDir: srcDataDir,
      imagesDir,
      includeTimelines: true,
    });
    expect(exported).not.toBeNull();
    expect(exported!.playthroughCount).toBe(2);

    // Act — quarantine scenA ("storm-harbor" -> "storm-harbor.bak"), then reuse slug for scenB
    expect(deleteScenario(scenA.id, scenariosDir)).toBe(true);
    expect(existsSync(join(scenariosDir, "storm-harbor.bak"))).toBe(true);

    const renamedB = updateScenario(
      scenB.id,
      { name: "Storm Harbor" },
      scenariosDir,
    );
    expect(renamedB).not.toBeNull();
    expect(existsSync(join(scenariosDir, "storm-harbor"))).toBe(true);
    expect(existsSync(join(scenariosDir, "storm-harbor.bak"))).toBe(true);

    const pt2 = createBlankPlaythrough("Reused Harbor", undefined, [
      castMember,
    ]);
    pt2.scenarioId = scenB.id;

    // Assert
    expect(
      resolvePlaythroughCover(pt1, {
        imagesDir,
        dataDir: srcDataDir,
        charactersDir,
        scenariosDir,
      })?.source,
    ).toBe("cast");

    expect(
      resolvePlaythroughCover(pt2, {
        imagesDir,
        dataDir: srcDataDir,
        charactersDir,
        scenariosDir,
      }),
    ).toEqual({
      source: "scenario",
      scenario: {
        id: scenB.id,
        name: "Storm Harbor",
        avatarUpdatedAt: renamedB!.avatarUpdatedAt,
      },
    });
    expect(
      readScenarioCover(scenB.id, scenariosDir)?.bytes.equals(cover2),
    ).toBe(true);

    expect(resolvePlaythroughScenarioText(pt1, scenariosDir)).toBe(
      "Local hook for John Bobbin.",
    );

    const imported = importPlaythroughArchive(exported!.zip, {
      dataDir: dstDataDir,
      imagesDir: dstImagesDir,
      scenariosDir,
    });
    expect(imported.importedCount).toBe(2);
    expect(imported.warnings).toHaveLength(1);
    expect(imported.warnings[0]).toContain(scenA.id);

    const dstRecords = listPlaythroughRecords(dstDataDir, {
      includeTimelineBranches: true,
    }).playthroughs;
    expect(dstRecords).toHaveLength(2);
    expect(dstRecords.every((r) => r.scenarioId === scenA.id)).toBe(true);
  });

  it("coverResolver_ScenarioCoverCacheNegativeHitsCollageLimitAndCrossDirIsolation", async () => {
    // Arrange
    const root = makeTempRoot();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const charactersDir = join(root, "characters");
    const scenariosDir1 = join(root, "scenarios-1");
    const scenariosDir2 = join(root, "scenarios-2");

    const scenArtBase = createScenario(
      { name: "Painted Bastion", content: "Towers of ochre." },
      scenariosDir1,
    );
    const scenArt = (await saveScenarioCover(
      scenArtBase.id,
      makeMinimalWebp(3),
      "webp",
      scenariosDir1,
    ))!;
    const scenNoArt = createScenario(
      { name: "Blank Moor", content: "Heather and mist." },
      scenariosDir1,
    );

    const cast = Array.from({ length: COVER_COLLAGE_LIMIT + 1 }, (_, idx) =>
      seedPortraitCharacter(charactersDir, `Scout ${idx + 1}`, 40 + idx),
    );

    const scenarioSlots: Array<string | undefined> = [
      `  ${scenArt.id}  `,
      scenNoArt.id,
      "scen_deleted",
      undefined,
    ];
    const castSizes = [
      COVER_COLLAGE_LIMIT - 1,
      COVER_COLLAGE_LIMIT,
      COVER_COLLAGE_LIMIT + 1,
    ];

    const playthroughs: Array<{ pt: Playthrough; slotIdx: number; castSize: number }> = [];
    for (let i = 0; i < 60; i += 1) {
      const slotIdx = i % scenarioSlots.length;
      const castSize = castSizes[i % castSizes.length]!;
      const pt = createBlankPlaythrough(
        `Cache Run ${i}`,
        undefined,
        cast.slice(0, castSize),
      );
      pt.scenarioId = scenarioSlots[slotIdx];
      playthroughs.push({ pt, slotIdx, castSize });
    }

    const resolveBatch = (
      cache: Map<
        string,
        { id: string; name: string; avatarUpdatedAt?: number } | null
      >,
    ): Array<PlaythroughCoverView | null> =>
      playthroughs.map(({ pt }) =>
        resolvePlaythroughCover(pt, {
          imagesDir,
          dataDir,
          charactersDir,
          scenariosDir: scenariosDir1,
          scenarioCoverCache: cache,
        }),
      );

    // Act — Pass 1 populates positive and negative cache hits with trimmed keys
    const sharedCache = new Map<
      string,
      { id: string; name: string; avatarUpdatedAt?: number } | null
    >();
    const pass1 = resolveBatch(sharedCache);

    // Assert Pass 1
    expect(sharedCache.size).toBe(3);
    expect(sharedCache.has(`  ${scenArt.id}  `)).toBe(false);
    expect(sharedCache.get(scenArt.id)?.id).toBe(scenArt.id);
    expect(sharedCache.get(scenNoArt.id)).toBeNull();
    expect(sharedCache.get("scen_deleted")).toBeNull();

    for (let i = 0; i < playthroughs.length; i += 1) {
      const { slotIdx, castSize } = playthroughs[i]!;
      const cover = pass1[i]!;
      if (slotIdx === 0) {
        expect(cover).toEqual({
          source: "scenario",
          scenario: {
            id: scenArt.id,
            name: scenArt.name,
            avatarUpdatedAt: scenArt.avatarUpdatedAt,
          },
        });
      } else {
        expect(cover.source).toBe("cast");
        expect(cover.characterCount).toBe(castSize);
        expect(cover.characters).toHaveLength(
          Math.min(castSize, COVER_COLLAGE_LIMIT),
        );
      }
    }

    // Mutate disk underneath the stale cache
    deleteScenarioCover(scenArt.id, scenariosDir1);
    const scenNoArtUpdated = (await saveScenarioCover(
      scenNoArt.id,
      makeMinimalWebp(9),
      "webp",
      scenariosDir1,
    ))!;

    // Pass 2 reuses stale cache — must stay identical to Pass 1
    const pass2 = resolveBatch(sharedCache);
    expect(pass2).toEqual(pass1);

    // Pass 3 & Pass 4 use fresh caches — must reflect live disk state identically
    const pass3 = resolveBatch(new Map());
    const pass4 = resolveBatch(new Map());
    expect(pass3).toEqual(pass4);

    for (let i = 0; i < playthroughs.length; i += 1) {
      const { slotIdx, castSize } = playthroughs[i]!;
      const cover = pass3[i]!;
      if (slotIdx === 1) {
        expect(cover).toEqual({
          source: "scenario",
          scenario: {
            id: scenNoArt.id,
            name: scenNoArt.name,
            avatarUpdatedAt: scenNoArtUpdated.avatarUpdatedAt,
          },
        });
        expect("characters" in cover).toBe(false);
      } else {
        expect(cover.source).toBe("cast");
        expect(cover.characterCount).toBe(castSize);
        expect(cover.characters).toHaveLength(
          Math.min(castSize, COVER_COLLAGE_LIMIT),
        );
      }
    }

    // Cross-directory isolation: same scenario ID without art in scenariosDir2
    saveScenario(
      {
        id: scenNoArt.id,
        name: "Mirror Moor",
        content: "Separate directory without art.",
        tags: [],
        spec: "bobbinloom_scenario",
        specVersion: "1.0",
        createdAt: scenNoArt.createdAt,
        updatedAt: scenNoArt.updatedAt,
      },
      scenariosDir2,
    );
    const crossDirProbe = createBlankPlaythrough("Cross Dir Probe", undefined, [
      cast[0]!,
    ]);
    crossDirProbe.scenarioId = scenNoArt.id;
    expect(
      resolvePlaythroughCover(crossDirProbe, {
        imagesDir,
        dataDir,
        charactersDir,
        scenariosDir: scenariosDir2,
        scenarioCoverCache: new Map(),
      })?.source,
    ).toBe("cast");
  });

  it("playthroughRoutes_GetPlaythroughs_IsolatesScenarioCoverCachePerHttpRequest", async () => {
    // Arrange
    const root = makeTempRoot();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const charactersDir = join(root, "characters");
    const scenariosDir = join(root, "scenarios");
    const lorebooksDir = join(root, "lorebooks");
    const settingsDir = join(root, "settings");

    const castMember = seedPortraitCharacter(charactersDir, "Talia", 77);
    const scen = createScenario(
      { name: "Signal Tower", content: "Beacon over dark water." },
      scenariosDir,
    );
    const pt = createBlankPlaythrough("Tower Watch", undefined, [castMember]);
    pt.scenarioId = scen.id;
    updatePlaythroughRecord(dataDir, pt);

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      charactersDir,
      scenariosDir,
      lorebooksDir,
      settingsDir,
    });
    await app.register(scenarioRoutes, {
      scenariosDir,
      lorebooksDir,
    });

    const getFirstCover = async (): Promise<PlaythroughCoverView | null> => {
      const res = await app.inject({
        method: "GET",
        url: "/api/playthroughs",
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as PlaythroughListResponse;
      expect(body.playthroughs).toHaveLength(1);
      return body.playthroughs[0]!.cover;
    };

    // 1. Initial artless scenario falls through to cast collage
    expect((await getFirstCover())?.source).toBe("cast");

    // 2. Upload cover -> next GET immediately serves solo scenario cover
    const upload1Res = await app.inject({
      method: "POST",
      url: `/api/scenarios/${scen.id}/cover`,
      payload: {
        dataBase64: makeMinimalWebp(101).toString("base64"),
        fileName: "signal-tower.webp",
      },
    });
    expect(upload1Res.statusCode).toBe(200);
    const upload1Record = (upload1Res.json() as { record: ScenarioCard })
      .record;
    expect(await getFirstCover()).toEqual({
      source: "scenario",
      scenario: {
        id: scen.id,
        name: scen.name,
        avatarUpdatedAt: upload1Record.avatarUpdatedAt,
      },
    });

    // 3. Delete cover -> next GET falls back to cast collage
    const deleteCoverRes = await app.inject({
      method: "DELETE",
      url: `/api/scenarios/${scen.id}/cover`,
    });
    expect(deleteCoverRes.statusCode).toBe(200);
    expect((await getFirstCover())?.source).toBe("cast");

    // 4. Re-upload cover -> confirm scenario source -> delete scenario -> cast collage
    const upload2Res = await app.inject({
      method: "POST",
      url: `/api/scenarios/${scen.id}/cover`,
      payload: {
        dataBase64: makeMinimalWebp(202).toString("base64"),
        fileName: "signal-tower-v2.webp",
      },
    });
    expect(upload2Res.statusCode).toBe(200);
    const upload2Record = (upload2Res.json() as { record: ScenarioCard })
      .record;
    expect(await getFirstCover()).toEqual({
      source: "scenario",
      scenario: {
        id: scen.id,
        name: scen.name,
        avatarUpdatedAt: upload2Record.avatarUpdatedAt,
      },
    });

    const deleteScenarioRes = await app.inject({
      method: "DELETE",
      url: `/api/scenarios/${scen.id}`,
    });
    expect(deleteScenarioRes.statusCode).toBe(200);
    expect((await getFirstCover())?.source).toBe("cast");
  });

  it("saveScenarioCover_ConcurrentRenameOrDeleteDuringTranscode_AvoidsFolderResurrectionAndDanglingRefs", async () => {
    const root = makeTempRoot();
    const scenariosDir = join(root, "scenarios");

    // Case A: Concurrent rename while transcodeToWebp is in flight
    const scenA = createScenario(
      { name: "Initial Harbor", content: "Old docks." },
      scenariosDir,
    );
    const coverBytesA = makeMinimalWebp(301);
    let releaseRenameTranscode!: () => void;
    const renameGate = new Promise<void>((resolve) => {
      releaseRenameTranscode = resolve;
    });
    const transcodeSpy = vi
      .spyOn(imageTranscode, "transcodeToWebp")
      .mockImplementationOnce(async () => {
        await renameGate;
        return { bytes: coverBytesA, ext: "webp", mime: "image/webp" };
      });

    const savePromiseA = saveScenarioCover(
      scenA.id,
      MINIMAL_PNG,
      "png",
      scenariosDir,
    );
    // Rename while saveScenarioCover is suspended inside transcodeToWebp
    const renamed = updateScenario(
      scenA.id,
      { name: "Renamed Harbor" },
      scenariosDir,
    );
    expect(renamed?.name).toBe("Renamed Harbor");
    releaseRenameTranscode();

    const savedA = await savePromiseA;
    expect(savedA).not.toBeNull();
    expect(savedA!.customPortrait).toBe("renamed-harbor.webp");
    expect(existsSync(join(scenariosDir, "initial-harbor"))).toBe(false);
    expect(
      existsSync(join(scenariosDir, "renamed-harbor", "renamed-harbor.webp")),
    ).toBe(true);
    expect(
      readScenarioCover(scenA.id, scenariosDir)?.bytes.equals(coverBytesA),
    ).toBe(true);

    // Case B: Concurrent delete while transcodeToWebp is in flight
    const scenB = createScenario(
      { name: "Doomed Keep", content: "Vanishing tower." },
      scenariosDir,
    );
    let releaseDeleteTranscode!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDeleteTranscode = resolve;
    });
    transcodeSpy.mockImplementationOnce(async () => {
      await deleteGate;
      return { bytes: makeMinimalWebp(302), ext: "webp", mime: "image/webp" };
    });

    const savePromiseB = saveScenarioCover(
      scenB.id,
      MINIMAL_PNG,
      "png",
      scenariosDir,
    );
    expect(deleteScenario(scenB.id, scenariosDir)).toBe(true);
    releaseDeleteTranscode();

    const savedB = await savePromiseB;
    expect(savedB).toBeNull();
    expect(existsSync(join(scenariosDir, "doomed-keep"))).toBe(false);
    expect(existsSync(join(scenariosDir, "doomed-keep.bak"))).toBe(true);
    expect(getScenario(scenB.id, scenariosDir)).toBeNull();
  });

  it("cleanupStaleTmp_RecursiveNestedEntityFolders_UnlinksOnlyTmpPreservesJsonBakAndQuarantinedDirs", () => {
    const root = makeTempRoot();
    const scenariosDir = join(root, "scenarios");
    const scen = createScenario(
      { name: "Mist Basin", content: "Deep valley." },
      scenariosDir,
    );

    const activeFolder = join(scenariosDir, "mist-basin");
    const activeJson = join(activeFolder, "mist-basin.json");
    const activeBak = join(activeFolder, "mist-basin.json.bak");
    const activeTmp = join(activeFolder, "mist-basin.json.tmp.12345.dead");
    const legacyTmp = join(activeFolder, "mist-basin.json.tmp");
    const backupFolder = join(scenariosDir, "quarantined.bak");
    const backupTmp = join(backupFolder, "quarantined.json.tmp.99.dead");

    writeFileSync(activeBak, "backup-copy", "utf8");
    writeFileSync(activeTmp, "partial-write", "utf8");
    writeFileSync(legacyTmp, "legacy-partial", "utf8");
    mkdirSync(backupFolder, { recursive: true });
    writeFileSync(backupTmp, "inside-bak-folder", "utf8");

    // Also verify single-ID getScenario does not quarantine unrelated corrupt siblings
    const corruptSiblingFolder = join(scenariosDir, "corrupt-sibling");
    const corruptSiblingFile = join(
      corruptSiblingFolder,
      "corrupt-sibling.json",
    );
    mkdirSync(corruptSiblingFolder, { recursive: true });
    writeFileSync(corruptSiblingFile, "{invalid-json", "utf8");
    expect(getScenario(scen.id, scenariosDir)?.id).toBe(scen.id);
    expect(existsSync(corruptSiblingFile)).toBe(true);

    // Act
    cleanupStaleTmp(scenariosDir);

    // Assert
    expect(existsSync(activeJson)).toBe(true);
    expect(existsSync(activeBak)).toBe(true);
    expect(existsSync(activeTmp)).toBe(false);
    expect(existsSync(legacyTmp)).toBe(false);
    expect(existsSync(backupTmp)).toBe(true);
  });
});
