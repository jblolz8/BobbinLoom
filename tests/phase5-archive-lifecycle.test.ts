import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInitialPlaythrough,
  remapPlaythroughIdentity,
  remapPlaythroughImageRefs,
} from "../src/engine/engine";
import type {
  CharacterInstance,
  CharacterPortrait,
  GalleryImage,
  Playthrough,
  TurnSnapshot,
} from "../src/schemas";
import {
  collectReferencedImages,
  saveImageBytes,
  sweepOrphansWithStats,
} from "../src/server/imageStore";
import {
  buildArchiveFileName,
  exportPlaythroughArchive,
  importPlaythroughArchive,
  type PlaythroughArchiveManifest,
} from "../src/server/playthroughArchive/playthroughPackage";
import { decodeZip, encodeZip } from "../src/server/playthroughArchive/zip";
import { playthroughArchiveRoutes } from "../src/server/routes/playthroughArchive";
import {
  branchPlaythroughRecord,
  collectPlaythroughImageRefs,
  deletePlaythroughRecord,
  getPlaythroughRecord,
  listPlaythroughRecords,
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

const FIXED_TIME = "2026-01-15T12:00:00.000Z";

function makeDistinctPng(tag: string): Buffer {
  return Buffer.concat([PNG_1X1, Buffer.from(`:${tag}`, "utf8")]);
}

function sha256PngFile(bytes: Buffer): string {
  return `${createHash("sha256").update(bytes).digest("hex")}.png`;
}

function hexFile(fill: string): string {
  return `${fill.repeat(64)}.png`;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePortrait(file: string, prompt: string): CharacterPortrait {
  return {
    file,
    prompt,
    providerId: "img_test",
    model: "test-model",
    createdAt: FIXED_TIME,
  };
}

function makeGalleryImage(file: string, label: string): GalleryImage {
  return {
    file,
    label,
    createdAt: FIXED_TIME,
  };
}

function makeSnapshot(
  pt: Playthrough,
  characters: CharacterInstance[],
): TurnSnapshot {
  return {
    turn: 1,
    activeCharacters: [...pt.activeCharacters],
    worldState: structuredClone(pt.worldState),
    playerCharacter: structuredClone(pt.playerCharacter),
    characters: structuredClone(characters),
    characterTemplates: structuredClone(pt.characterTemplates),
    inventory: structuredClone(pt.inventory),
    itemCatalog: structuredClone(pt.itemCatalog),
    memoryEvents: structuredClone(pt.memoryEvents),
    memoryLayers: pt.memoryLayers
      ? structuredClone(pt.memoryLayers)
      : { recent: [], compressed: [] },
    lorebookIds: [...pt.lorebookIds],
    chapters: structuredClone(pt.chapters),
    storyMetaSummaries: structuredClone(pt.storyMetaSummaries),
    currentChapterStartedAtTurn: pt.currentChapterStartedAtTurn,
  };
}

function populateAllSevenImageSites(
  pt: Playthrough,
  files: [string, string, string, string, string, string, string],
): void {
  const [f1, f2, f3, f4, f5, f6, f7] = files;
  pt.turn = 1;
  pt.messages.push({
    id: "msg_1",
    role: "assistant",
    content: "Lantern light spills across the stone arch.",
    createdAt: FIXED_TIME,
    turn: 1,
    images: [
      {
        file: f1,
        prompt: "stone arch",
        providerId: "img_test",
        model: "test-model",
        createdAt: FIXED_TIME,
      },
    ],
  });
  pt.galleryImages = [makeGalleryImage(f2, "reference-art")];
  pt.characters[0].avatarFile = f3;
  pt.characters[0].avatars = [makePortrait(f4, "active-portrait")];

  const snapChar: CharacterInstance = {
    ...structuredClone(pt.characters[0]),
    avatarFile: f5,
    avatars: [makePortrait(f6, "snapshot-portrait")],
  };
  pt.snapshots = {
    msg_1: makeSnapshot(pt, [snapChar]),
  };
  pt.cover = {
    file: f7,
    updatedAt: FIXED_TIME,
  };
}

describe("phase 5 playthrough archive lifecycle, lineage & stress", () => {
  const dirs: string[] = [];

  function makeEnv() {
    const root = mkdtempSync(join(tmpdir(), "bl-phase5-archive-"));
    dirs.push(root);
    return {
      root,
      dataDir: join(root, "data"),
      imagesDir: join(root, "data", "images"),
    };
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("remapPlaythroughImageRefs rewrites all 7 image sites cleanly and remapPlaythroughIdentity clears dangling parentBranchId", () => {
    const pt = createInitialPlaythrough("Seven Sites Spec");
    const origFiles: [string, string, string, string, string, string, string] = [
      hexFile("1"),
      hexFile("2"),
      hexFile("3"),
      hexFile("4"),
      hexFile("5"),
      hexFile("6"),
      hexFile("7"),
    ];
    populateAllSevenImageSites(pt, origFiles);

    expect(collectPlaythroughImageRefs(pt).size).toBe(7);
    expect(collectReferencedImages([pt]).size).toBe(7);

    // Empty fileMap must return exact reference without cloning
    expect(remapPlaythroughImageRefs(pt, new Map())).toBe(pt);

    const mappedFiles: [string, string, string, string, string, string, string] = [
      hexFile("a"),
      hexFile("b"),
      hexFile("c"),
      hexFile("d"),
      hexFile("e"),
      hexFile("f"),
      hexFile("9"),
    ];
    const fileMap = new Map<string, string>(
      origFiles.map((f, idx) => [f, mappedFiles[idx]]),
    );

    const remapped = remapPlaythroughImageRefs(pt, fileMap);
    expect(remapped).not.toBe(pt);
    expect(remapped.messages[0].images?.[0].file).toBe(mappedFiles[0]);
    expect(remapped.galleryImages?.[0].file).toBe(mappedFiles[1]);
    expect(remapped.characters[0].avatarFile).toBe(mappedFiles[2]);
    expect(remapped.characters[0].avatars?.[0].file).toBe(mappedFiles[3]);
    expect(remapped.snapshots?.msg_1.characters[0].avatarFile).toBe(
      mappedFiles[4],
    );
    expect(remapped.snapshots?.msg_1.characters[0].avatars?.[0].file).toBe(
      mappedFiles[5],
    );
    expect(remapped.cover?.file).toBe(mappedFiles[6]);

    // Original playthrough remains completely untouched
    expect(pt.messages[0].images?.[0].file).toBe(origFiles[0]);
    expect(pt.galleryImages?.[0].file).toBe(origFiles[1]);
    expect(pt.characters[0].avatarFile).toBe(origFiles[2]);
    expect(pt.characters[0].avatars?.[0].file).toBe(origFiles[3]);
    expect(pt.snapshots?.msg_1.characters[0].avatarFile).toBe(origFiles[4]);
    expect(pt.snapshots?.msg_1.characters[0].avatars?.[0].file).toBe(
      origFiles[5],
    );
    expect(pt.cover?.file).toBe(origFiles[6]);
    expect(collectReferencedImages([remapped])).toEqual(new Set(mappedFiles));

    // preserveLineage: true with unmapped parentBranchId must delete dangling parentBranchId
    const branchPt: Playthrough = {
      ...structuredClone(pt),
      id: "play_branch_orig",
      branchId: "branch_orig",
      parentBranchId: "branch_missing_parent",
      rootPlaythroughId: "play_root_orig",
      isTimelineBranch: true,
      createdFromTurn: 1,
    };

    const identityRemapped = remapPlaythroughIdentity(branchPt, {
      newId: "play_x",
      newBranchId: "branch_x",
      preserveLineage: true,
      branchIdMap: new Map(),
    });
    expect(identityRemapped.id).toBe("play_x");
    expect(identityRemapped.branchId).toBe("branch_x");
    expect(identityRemapped.parentBranchId).toBeUndefined();
    expect("parentBranchId" in identityRemapped).toBe(false);
    expect(branchPt.parentBranchId).toBe("branch_missing_parent");
  });

  it("enforces buildArchiveFileName limits, export/import validation warnings and errors, standalone downgrade, and Fastify edge cases", async () => {
    expect(buildArchiveFileName("", false)).toBe("unnamed.blplay.zip");
    expect(buildArchiveFileName("日本語!!!", true)).toBe(
      "unnamed.timelines.blplay.zip",
    );
    expect(buildArchiveFileName("A".repeat(120), false)).toBe(
      `${"a".repeat(64)}.blplay.zip`,
    );

    const env = makeEnv();
    const soloPt = createInitialPlaythrough("Solo Adventure");
    updatePlaythroughRecord(env.dataDir, soloPt);

    // Standalone downgrade when includeTimelines=true but only 1 record exists
    const soloExport = exportPlaythroughArchive(soloPt.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      includeTimelines: true,
    });
    expect(soloExport).not.toBeNull();
    expect(soloExport!.fileName.endsWith(".blplay.zip")).toBe(true);
    expect(soloExport!.fileName.endsWith(".timelines.blplay.zip")).toBe(false);
    expect(soloExport!.playthroughCount).toBe(1);

    const soloZipEntries = decodeZip(soloExport!.zip);
    expect(soloZipEntries.has("playthrough.json")).toBe(true);
    const soloManifest = JSON.parse(
      soloZipEntries.get("manifest.json")!.toString("utf8"),
    ) as PlaythroughArchiveManifest;
    expect(soloManifest.includeTimelines).toBe(false);

    // Export warnings: invalid ref & valid-format missing ref
    const warnedPt = createInitialPlaythrough("Warned Export");
    warnedPt.cover = { file: "../evil.png", updatedAt: FIXED_TIME };
    warnedPt.galleryImages = [
      makeGalleryImage(hexFile("0"), "missing-file"),
    ];
    updatePlaythroughRecord(env.dataDir, warnedPt);

    const warnedExport = exportPlaythroughArchive(warnedPt.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
    });
    expect(warnedExport).not.toBeNull();
    expect(
      warnedExport!.warnings.some((w) =>
        w.includes("Skipped invalid image reference"),
      ),
    ).toBe(true);
    expect(
      warnedExport!.warnings.some((w) =>
        w.includes("Missing referenced image omitted"),
      ),
    ).toBe(true);

    // Corrupt / invalid imports must throw
    const importOpts = { dataDir: env.dataDir, imagesDir: env.imagesDir };
    expect(() => importPlaythroughArchive(Buffer.alloc(0), importOpts)).toThrow();
    expect(() => importPlaythroughArchive(encodeZip([]), importOpts)).toThrow();

    expect(() =>
      importPlaythroughArchive(
        encodeZip([
          { name: "manifest.json", data: Buffer.from("{not-json", "utf8") },
        ]),
        importOpts,
      ),
    ).toThrow();

    expect(() =>
      importPlaythroughArchive(
        encodeZip([
          {
            name: "manifest.json",
            data: Buffer.from(
              JSON.stringify({
                spec: "wrong",
                specVersion: 1,
                exportedAt: FIXED_TIME,
                includeTimelines: false,
                rootPlaythroughId: "play_1",
                entries: [],
              }),
              "utf8",
            ),
          },
        ]),
        importOpts,
      ),
    ).toThrow();

    const missingPathManifest: PlaythroughArchiveManifest = {
      spec: "bobbinloom_playthrough",
      specVersion: 1,
      exportedAt: FIXED_TIME,
      includeTimelines: false,
      rootPlaythroughId: "play_missing",
      entries: [
        {
          id: "play_missing",
          name: "Missing Entry",
          path: "playthroughs/does-not-exist.json",
          isRoot: true,
        },
      ],
    };
    expect(() =>
      importPlaythroughArchive(
        encodeZip([
          {
            name: "manifest.json",
            data: Buffer.from(JSON.stringify(missingPathManifest), "utf8"),
          },
        ]),
        importOpts,
      ),
    ).toThrow();

    const baseA = createInitialPlaythrough("Dup A");
    const dupIdB = createInitialPlaythrough("Dup B");
    dupIdB.id = baseA.id;
    expect(() =>
      importPlaythroughArchive(
        encodeZip([
          {
            name: "playthroughs/a.json",
            data: Buffer.from(JSON.stringify(baseA), "utf8"),
          },
          {
            name: "playthroughs/b.json",
            data: Buffer.from(JSON.stringify(dupIdB), "utf8"),
          },
        ]),
        importOpts,
      ),
    ).toThrow(/duplicate playthrough id/i);

    const dupBranchB = createInitialPlaythrough("Dup Branch B");
    dupBranchB.branchId = baseA.branchId;
    expect(() =>
      importPlaythroughArchive(
        encodeZip([
          {
            name: "playthroughs/a.json",
            data: Buffer.from(JSON.stringify(baseA), "utf8"),
          },
          {
            name: "playthroughs/b.json",
            data: Buffer.from(JSON.stringify(dupBranchB), "utf8"),
          },
        ]),
        importOpts,
      ),
    ).toThrow(/duplicate branch id/i);

    // Fastify edge cases
    const app = Fastify();
    await app.register(playthroughArchiveRoutes, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
    });
    try {
      const emptyZipRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: { "content-type": "application/zip" },
        payload: Buffer.alloc(0),
      });
      expect(emptyZipRes.statusCode).toBe(400);

      const badJsonRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: { "content-type": "application/json" },
        payload: "{malformed json",
      });
      expect(badJsonRes.statusCode).toBe(400);

      const rawPercentHeaderRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: {
          "content-type": "application/zip",
          "x-file-name": "100%_run.blplay.zip",
        },
        payload: soloExport!.zip,
      });
      expect(rawPercentHeaderRes.statusCode).toBe(201);
      expect(rawPercentHeaderRes.json().importedCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("recovers manifest-less child-first legacy v1 multi-branch ZIP with migration, turn repair, image re-hash, and lossless re-export", () => {
    const env = makeEnv();
    const realHash = sha256PngFile(PNG_1X1);
    const fakeHash = hexFile("a");
    const missingHash = hexFile("b");
    expect(fakeHash).not.toBe(realHash);

    const seedRoot = createInitialPlaythrough("Legacy V1 Root");
    const v1Message = {
      id: "msg_legacy_1",
      role: "assistant" as const,
      content: "Inside the tower you discover an ornate brass key.",
      createdAt: "2026-01-01T00:01:00.000Z",
      turn: 1,
      patchInfo: {
        applied: ["memory event added: Found brass key"],
        rejected: [],
        warnings: [],
      },
      images: [
        {
          file: fakeHash,
          prompt: "brass key",
          providerId: "img_legacy",
          model: "legacy-model",
          createdAt: "2026-01-01T00:01:00.000Z",
        },
      ],
    };

    const { worldState: _dropWsRoot, activeCharacters: _dropAcRoot, ...rootRest } =
      structuredClone(seedRoot);
    const v1Root = {
      ...rootRest,
      schemaVersion: 1,
      turn: 9,
      flags: ["gate_open"],
      quests: [
        {
          id: "q1",
          name: "Find Key",
          status: "active",
          summary: "Search tower",
        },
      ],
      messages: [structuredClone(v1Message)],
      memoryEvents: [
        {
          id: "ev_legacy_1",
          playthroughId: seedRoot.id,
          branchId: seedRoot.branchId,
          turn: 9,
          type: "event",
          summary: "Found brass key",
          importance: 4,
          tags: ["key"],
          createdAt: "2026-01-01T00:02:00.000Z",
        },
      ],
      cover: {
        file: missingHash,
        updatedAt: "2026-01-01T00:02:00.000Z",
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:05:00.000Z",
    };

    const childId = "play_legacy_child_1";
    const childBranchId = "branch_legacy_child_1";
    const v1Child = {
      ...structuredClone(v1Root),
      id: childId,
      name: "Legacy V1 Child",
      branchId: childBranchId,
      parentBranchId: seedRoot.branchId,
      rootPlaythroughId: seedRoot.id,
      isTimelineBranch: true,
      createdFromTurn: 1,
      characters: seedRoot.characters.map((c) => ({
        ...structuredClone(c),
        playthroughId: childId,
        branchId: childBranchId,
      })),
      memoryEvents: [
        {
          id: "ev_legacy_1",
          playthroughId: childId,
          branchId: childBranchId,
          turn: 9,
          type: "event",
          summary: "Found brass key",
          importance: 4,
          tags: ["key"],
          createdAt: "2026-01-01T00:02:00.000Z",
        },
      ],
      createdAt: "2026-01-01T00:06:00.000Z",
      updatedAt: "2026-01-01T00:07:00.000Z",
    };
    // Remove missingHash from child cover so child stays clean while root carries the missing ref
    delete (v1Child as { cover?: unknown }).cover;

    // Manifest-less ZIP placing child BEFORE root, plus directory entry & nested skip
    const legacyZip = encodeZip([
      {
        name: "playthroughs/child.json",
        data: Buffer.from(JSON.stringify(v1Child), "utf8"),
      },
      {
        name: "playthroughs/root.json",
        data: Buffer.from(JSON.stringify(v1Root), "utf8"),
      },
      { name: "images/", data: Buffer.alloc(0), compress: false },
      { name: "images/nested/skip.png", data: PNG_ALT, compress: false },
      { name: `images/${fakeHash}`, data: PNG_1X1, compress: false },
    ]);

    const imp1 = importPlaythroughArchive(legacyZip, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      fileName: "legacy.blplay.zip",
    });

    expect(imp1.importedCount).toBe(2);
    expect(imp1.playthrough.name).toBe("Legacy V1 Root");
    expect(imp1.playthrough.isTimelineBranch).toBeUndefined();
    expect(imp1.playthrough.parentBranchId).toBeUndefined();
    expect(imp1.playthrough.schemaVersion).toBe(2);

    expect(
      imp1.warnings.some((w) => w.includes("images/nested/skip.png")),
    ).toBe(true);
    expect(imp1.warnings.some((w) => w.includes(missingHash))).toBe(true);

    // Migrated flags + quests in worldState
    expect(imp1.playthrough.worldState).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "gate_open" }),
        expect.objectContaining({
          id: "q1",
          name: "Find Key [active]",
          description: "Search tower",
        }),
      ]),
    );

    // Memory event turn repaired to 1
    expect(imp1.playthrough.memoryEvents[0].turn).toBe(1);

    // Shared image re-hashed from fakeHash -> realHash in both records and on disk
    expect(imp1.playthrough.messages[0].images?.[0].file).toBe(realHash);

    const imp1Family = listPlaythroughTimelines(
      env.dataDir,
      imp1.playthrough.id,
    );
    expect(imp1Family).toHaveLength(2);
    const imp1Child = imp1Family.find((p) => p.name === "Legacy V1 Child")!;
    expect(imp1Child).toBeDefined();
    expect(imp1Child.parentBranchId).toBe(imp1.playthrough.branchId);
    expect(imp1Child.schemaVersion).toBe(2);
    expect(imp1Child.memoryEvents[0].turn).toBe(1);
    expect(imp1Child.messages[0].images?.[0].file).toBe(realHash);

    for (const rec of [imp1.playthrough, imp1Child]) {
      const dir = playthroughImagesDir(env.dataDir, rec.id);
      expect(existsSync(join(dir, realHash))).toBe(true);
      expect(existsSync(join(dir, fakeHash))).toBe(false);
      expect(readFileSync(join(dir, realHash)).equals(PNG_1X1)).toBe(true);
    }

    // Re-export with includeTimelines=true and Import #2
    const reExport = exportPlaythroughArchive(imp1.playthrough.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      includeTimelines: true,
    });
    expect(reExport).not.toBeNull();
    expect(reExport!.playthroughCount).toBe(2);

    const imp2 = importPlaythroughArchive(reExport!.zip, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      fileName: reExport!.fileName,
    });
    expect(imp2.importedCount).toBe(2);
    // Original missingHash ref is preserved in JSON and still absent on disk, while
    // unexpected nested image and fakeHash warnings are completely resolved.
    expect(imp2.warnings).toEqual([
      `Referenced image "${missingHash}" was not present in the archive`,
    ]);
    expect(imp2.playthrough.worldState).toEqual(imp1.playthrough.worldState);
    expect(imp2.playthrough.memoryEvents[0].turn).toBe(1);
    expect(imp2.playthrough.messages[0].images?.[0].file).toBe(realHash);
    expect(
      readFileSync(
        join(playthroughImagesDir(env.dataDir, imp2.playthrough.id), realHash),
      ).equals(PNG_1X1),
    ).toBe(true);
  });

  it("double round-trips a 3-gen Timeline Tree across branch deletions, standalone collapse, and orphan image sweep", () => {
    const env = makeEnv();
    const r = createInitialPlaythrough("Gen1 Root");
    const rImgDir = playthroughImagesDir(env.dataDir, r.id);

    const siteBytes = Array.from({ length: 7 }, (_, i) =>
      makeDistinctPng(`tree-site-${i + 1}`),
    );
    const siteFiles = siteBytes.map(
      (b) => saveImageBytes(b, "image/png", rImgDir).file,
    ) as [string, string, string, string, string, string, string];
    populateAllSevenImageSites(r, siteFiles);
    updatePlaythroughRecord(env.dataDir, r);

    const b1 = branchPlaythroughRecord(env.dataDir, r.id, "msg_1", "Gen2 B1");
    expect(b1).not.toBeNull();
    const b2 = branchPlaythroughRecord(
      env.dataDir,
      b1!.id,
      "msg_1",
      "Gen3 B2",
    );
    expect(b2).not.toBeNull();

    // Export from leaf B2 with includeTimelines=true
    const exp1 = exportPlaythroughArchive(b2!.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      includeTimelines: true,
    });
    expect(exp1).not.toBeNull();
    expect(exp1!.playthroughCount).toBe(3);
    expect(exp1!.imageCount).toBe(7);

    // Import #1 into same dataDir -> 6 records total.
    // Root holds all 7 image refs; b1 & b2 branched at the latest assistant message msg_1
    // (dropping 0 assistant turns), preserving live state (f3/f4) alongside snapshots["msg_1"]
    // (f5/f6) per BUG-134, so each branch holds all 7 refs -> 7 + 7 + 7 = 21 per-folder image files.
    const branchSiteIndices = [0, 1, 2, 3, 4, 5, 6] as const;
    const imp1 = importPlaythroughArchive(exp1!.zip, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      fileName: exp1!.fileName,
    });
    expect(imp1.importedCount).toBe(3);
    expect(imp1.imageCount).toBe(21);
    expect(imp1.warnings).toEqual([]);

    const allSix = listPlaythroughRecords(env.dataDir, {
      includeTimelineBranches: true,
    });
    expect(allSix.playthroughs).toHaveLength(6);

    const imp1Family = listPlaythroughTimelines(
      env.dataDir,
      imp1.playthrough.id,
    );
    const rImp = imp1.playthrough;
    const b1Imp = imp1Family.find((p) => p.name === "Gen2 B1")!;
    const b2Imp = imp1Family.find((p) => p.name === "Gen3 B2")!;
    expect(b1Imp.parentBranchId).toBe(rImp.branchId);
    expect(b2Imp.parentBranchId).toBe(b1Imp.branchId);

    // Delete middle B1_imp -> B2_imp re-parented directly to R_imp
    expect(deletePlaythroughRecord(env.dataDir, b1Imp.id)).toBe(true);
    const b2AfterMiddleDelete = getPlaythroughRecord(env.dataDir, b2Imp.id)!;
    expect(b2AfterMiddleDelete.parentBranchId).toBe(rImp.branchId);

    // All hardlinked images still exist & match bytes in R_imp (7 files) and B2_imp (7 files)
    const rImpDir = playthroughImagesDir(env.dataDir, rImp.id);
    siteFiles.forEach((file, idx) => {
      const p = join(rImpDir, file);
      expect(existsSync(p)).toBe(true);
      expect(readFileSync(p).equals(siteBytes[idx])).toBe(true);
    });
    const b2ImpImgDir = playthroughImagesDir(env.dataDir, b2Imp.id);
    for (const idx of branchSiteIndices) {
      const p = join(b2ImpImgDir, siteFiles[idx]);
      expect(existsSync(p)).toBe(true);
      expect(readFileSync(p).equals(siteBytes[idx])).toBe(true);
    }

    // Delete R_imp -> B2_imp promoted to standalone root
    expect(deletePlaythroughRecord(env.dataDir, rImp.id)).toBe(true);
    const b2Promoted = getPlaythroughRecord(env.dataDir, b2Imp.id)!;
    expect(b2Promoted.isTimelineBranch).toBeFalsy();
    expect(b2Promoted.parentBranchId).toBeUndefined();
    expect(b2Promoted.rootPlaythroughId).toBeUndefined();

    for (const idx of branchSiteIndices) {
      const p = join(playthroughImagesDir(env.dataDir, b2Imp.id), siteFiles[idx]);
      expect(existsSync(p)).toBe(true);
      expect(readFileSync(p).equals(siteBytes[idx])).toBe(true);
    }

    // Re-export B2_imp with includeTimelines=true -> collapses to standalone
    const exp2 = exportPlaythroughArchive(b2Imp.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      includeTimelines: true,
    });
    expect(exp2).not.toBeNull();
    expect(exp2!.playthroughCount).toBe(1);
    expect(exp2!.fileName.endsWith(".blplay.zip")).toBe(true);
    expect(exp2!.fileName.endsWith(".timelines.blplay.zip")).toBe(false);
    expect(decodeZip(exp2!.zip).has("playthrough.json")).toBe(true);

    // Import #2
    const imp2 = importPlaythroughArchive(exp2!.zip, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      fileName: exp2!.fileName,
    });
    expect(imp2.importedCount).toBe(1);
    expect(imp2.imageCount).toBe(branchSiteIndices.length);
    expect(imp2.warnings).toEqual([]);

    // Delete original R tree entirely
    expect(
      deletePlaythroughRecord(env.dataDir, r.id, { deleteBranches: true }),
    ).toBe(true);
    expect(getPlaythroughRecord(env.dataDir, r.id)).toBeNull();
    expect(getPlaythroughRecord(env.dataDir, b1!.id)).toBeNull();
    expect(getPlaythroughRecord(env.dataDir, b2!.id)).toBeNull();

    // Plant one unreferenced stray PNG in legacy imagesDir and one in B2_imp's images/ dir
    const strayGlobalBytes = makeDistinctPng("stray-global");
    const strayGlobalFile = sha256PngFile(strayGlobalBytes);
    mkdirSync(env.imagesDir, { recursive: true });
    writeFileSync(join(env.imagesDir, strayGlobalFile), strayGlobalBytes);

    const strayLocalBytes = makeDistinctPng("stray-local");
    const strayLocalFile = sha256PngFile(strayLocalBytes);
    const b2ImpDir = playthroughImagesDir(env.dataDir, b2Imp.id);
    mkdirSync(b2ImpDir, { recursive: true });
    writeFileSync(join(b2ImpDir, strayLocalFile), strayLocalBytes);

    const sweepStats = sweepOrphansWithStats(env.dataDir, env.imagesDir);
    expect(sweepStats.removed).toBe(2);
    expect(sweepStats.freedBytes).toBe(
      strayGlobalBytes.length + strayLocalBytes.length,
    );
    expect(existsSync(join(env.imagesDir, strayGlobalFile))).toBe(false);
    expect(existsSync(join(b2ImpDir, strayLocalFile))).toBe(false);

    // All referenced images in surviving records remain intact
    for (const survivingId of [b2Imp.id, imp2.playthrough.id]) {
      const dir = playthroughImagesDir(env.dataDir, survivingId);
      for (const idx of branchSiteIndices) {
        const p = join(dir, siteFiles[idx]);
        expect(existsSync(p)).toBe(true);
        expect(readFileSync(p).equals(siteBytes[idx])).toBe(true);
      }
    }
  });

  it("120-generation chained remapPlaythroughIdentity + remapPlaythroughImageRefs soak preserves all 7 image refs with zero ID leakage and deterministic output", () => {
    const basePt = createInitialPlaythrough("Soak Seed Playthrough");
    const secondChar: CharacterInstance = {
      ...structuredClone(basePt.characters[0]),
      id: "inst_soak_2",
      name: "Companion",
    };
    basePt.characters.push(secondChar);
    basePt.activeCharacters.push(secondChar.id);

    basePt.memoryEvents = [
      {
        id: "ev_root_1",
        playthroughId: basePt.id,
        branchId: basePt.branchId,
        turn: 1,
        type: "milestone",
        summary: "Entered the vault",
        importance: 5,
        tags: ["vault"],
        createdAt: FIXED_TIME,
      },
    ];
    basePt.memoryLayers = {
      recent: [
        {
          id: "ev_recent_1",
          playthroughId: basePt.id,
          branchId: basePt.branchId,
          turn: 1,
          type: "event",
          summary: "Torch flickered",
          importance: 3,
          tags: [],
          createdAt: FIXED_TIME,
        },
      ],
      compressed: [
        {
          id: "ev_comp_1",
          playthroughId: basePt.id,
          branchId: basePt.branchId,
          turn: 1,
          type: "summary",
          summary: "Prior journey compressed",
          importance: 4,
          tags: [],
          createdAt: FIXED_TIME,
        },
      ],
    };

    const initialFiles: [string, string, string, string, string, string, string] = [
      hexFile("1"),
      hexFile("2"),
      hexFile("3"),
      hexFile("4"),
      hexFile("5"),
      hexFile("6"),
      hexFile("7"),
    ];
    populateAllSevenImageSites(basePt, initialFiles);

    const runSoak = (seed: number) => {
      const rand = createMulberry32(seed);
      const nextHex = (len: number) => {
        let out = "";
        for (let i = 0; i < len; i++) {
          out += Math.floor(rand() * 16).toString(16);
        }
        return out;
      };

      const historicalIds = new Set<string>();
      const historicalBranchIds = new Set<string>();
      let current = structuredClone(basePt);
      let currentFiles = [...initialFiles];

      for (let gen = 1; gen <= 120; gen++) {
        historicalIds.add(current.id);
        historicalBranchIds.add(current.branchId);

        const nextId = `play_soak_${gen}_${nextHex(8)}`;
        const nextBranchId = `branch_soak_${gen}_${nextHex(8)}`;
        const preserveLineage = gen % 3 === 0;

        current = remapPlaythroughIdentity(current, {
          newId: nextId,
          newBranchId: nextBranchId,
          timestamp: new Date(1700000000000 + gen * 1000).toISOString(),
          preserveLineage,
          ...(preserveLineage
            ? {
                branchIdMap: new Map([[current.branchId, nextBranchId]]),
                rootPlaythroughId: nextId,
              }
            : {}),
        });

        const nextFiles = currentFiles.map((_old, slot) => {
          const prefix = `${slot.toString(16)}${gen.toString(16).padStart(3, "0")}${nextHex(8)}`;
          return `${prefix.padEnd(64, "0")}.png`;
        });
        // Rotate slot assignment deterministically with PRNG shift
        const shift = Math.floor(rand() * 7);
        const rotatedNextFiles = nextFiles.map(
          (_, idx) => nextFiles[(idx + shift) % 7],
        );
        const fileMap = new Map<string, string>(
          currentFiles.map((oldFile, idx) => [oldFile, rotatedNextFiles[idx]]),
        );

        current = remapPlaythroughImageRefs(current, fileMap);
        currentFiles = rotatedNextFiles;
      }

      return { final: current, historicalIds, historicalBranchIds };
    };

    const run1 = runSoak(0x5eed120);
    const run2 = runSoak(0x5eed120);

    expect(run2.final).toEqual(run1.final);

    const { final, historicalIds, historicalBranchIds } = run1;
    expect(historicalIds.size).toBe(120);
    expect(historicalBranchIds.size).toBe(120);

    const assertNoLeak = (pId: string, bId: string) => {
      expect(pId).toBe(final.id);
      expect(bId).toBe(final.branchId);
      expect(historicalIds.has(pId)).toBe(false);
      expect(historicalBranchIds.has(bId)).toBe(false);
    };

    expect(historicalIds.has(final.id)).toBe(false);
    expect(historicalBranchIds.has(final.branchId)).toBe(false);
    if (final.parentBranchId) {
      expect(historicalBranchIds.has(final.parentBranchId)).toBe(false);
    }
    if (final.rootPlaythroughId) {
      expect(historicalIds.has(final.rootPlaythroughId)).toBe(false);
    }

    for (const c of final.characters) assertNoLeak(c.playthroughId, c.branchId);
    for (const ev of final.memoryEvents)
      assertNoLeak(ev.playthroughId, ev.branchId);
    for (const ev of final.memoryLayers?.recent ?? [])
      assertNoLeak(ev.playthroughId, ev.branchId);
    for (const ev of final.memoryLayers?.compressed ?? [])
      assertNoLeak(ev.playthroughId, ev.branchId);

    for (const snap of Object.values(final.snapshots ?? {})) {
      for (const c of snap.characters) assertNoLeak(c.playthroughId, c.branchId);
      for (const ev of snap.memoryEvents)
        assertNoLeak(ev.playthroughId, ev.branchId);
      for (const ev of snap.memoryLayers?.recent ?? [])
        assertNoLeak(ev.playthroughId, ev.branchId);
      for (const ev of snap.memoryLayers?.compressed ?? [])
        assertNoLeak(ev.playthroughId, ev.branchId);
    }

    expect(collectReferencedImages([final]).size).toBe(7);
    expect(collectPlaythroughImageRefs(final).size).toBe(7);
  });

  it("6-node shuffled manifest-less 3-gen tree survives 2-hop Fastify export/import with isomorphic DAG and 24 intact image files", async () => {
    const env = makeEnv();
    const pngs = [
      makeDistinctPng("dag-1"),
      makeDistinctPng("dag-2"),
      makeDistinctPng("dag-3"),
      makeDistinctPng("dag-4"),
    ];

    const r = createInitialPlaythrough("Node_R");
    const rImgDir = playthroughImagesDir(env.dataDir, r.id);
    const origFiles = pngs.map(
      (b) => saveImageBytes(b, "image/png", rImgDir).file,
    );

    r.turn = 1;
    r.messages.push({
      id: "msg_dag_1",
      role: "assistant",
      content: "Six paths diverge from the crossroads.",
      createdAt: FIXED_TIME,
      turn: 1,
      images: [
        {
          file: origFiles[0],
          prompt: "crossroads-1",
          providerId: "img_test",
          model: "test-model",
          createdAt: FIXED_TIME,
        },
        {
          file: origFiles[1],
          prompt: "crossroads-2",
          providerId: "img_test",
          model: "test-model",
          createdAt: FIXED_TIME,
        },
      ],
    });
    r.galleryImages = [makeGalleryImage(origFiles[2], "dag-gallery")];
    r.cover = { file: origFiles[3], updatedAt: FIXED_TIME };
    updatePlaythroughRecord(env.dataDir, r);

    const b1 = branchPlaythroughRecord(env.dataDir, r.id, "msg_dag_1", "Node_B1")!;
    const b2 = branchPlaythroughRecord(env.dataDir, r.id, "msg_dag_1", "Node_B2")!;
    const b1a = branchPlaythroughRecord(
      env.dataDir,
      b1.id,
      "msg_dag_1",
      "Node_B1a",
    )!;
    const b1b = branchPlaythroughRecord(
      env.dataDir,
      b1.id,
      "msg_dag_1",
      "Node_B1b",
    )!;
    const b2a = branchPlaythroughRecord(
      env.dataDir,
      b2.id,
      "msg_dag_1",
      "Node_B2a",
    )!;

    const origFamily = [r, b1, b2, b1a, b1b, b2a];

    const initialExport = exportPlaythroughArchive(r.id, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
      includeTimelines: true,
    });
    expect(initialExport).not.toBeNull();
    expect(initialExport!.playthroughCount).toBe(6);
    expect(initialExport!.imageCount).toBe(4);

    // Tamper ZIP: strip manifest.json, rename 2 image files to mismatched 64-hex hashes, shuffle 6 JSONs
    const decoded = decodeZip(initialExport!.zip);
    decoded.delete("manifest.json");

    const badHash1 = hexFile("c");
    const badHash2 = hexFile("d");
    const renameMap = new Map<string, string>([
      [origFiles[0], badHash1],
      [origFiles[1], badHash2],
    ]);

    const jsonEntries: Array<{ name: string; data: Buffer; compress: boolean }> =
      [];
    const imageEntries: Array<{ name: string; data: Buffer; compress: boolean }> =
      [];

    for (const [name, data] of decoded) {
      if (name.endsWith(".json")) {
        const pt = JSON.parse(data.toString("utf8")) as Playthrough;
        const rewritten = remapPlaythroughImageRefs(pt, renameMap);
        jsonEntries.push({
          name,
          data: Buffer.from(JSON.stringify(rewritten), "utf8"),
          compress: true,
        });
      } else if (name.startsWith("images/")) {
        const base = name.slice("images/".length);
        const mapped = renameMap.get(base) ?? base;
        imageEntries.push({
          name: `images/${mapped}`,
          data,
          compress: false,
        });
      }
    }

    // Seeded Fisher-Yates shuffle on the 6 JSON entries
    const rand = createMulberry32(9001);
    for (let i = jsonEntries.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [jsonEntries[i], jsonEntries[j]] = [jsonEntries[j], jsonEntries[i]];
    }

    const tamperedZip = encodeZip([...jsonEntries, ...imageEntries]);

    const app = Fastify();
    await app.register(playthroughArchiveRoutes, {
      dataDir: env.dataDir,
      imagesDir: env.imagesDir,
    });

    try {
      // Hop 1: import shuffled manifest-less ZIP via Fastify
      const hop1Res = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: { "content-type": "application/zip" },
        payload: tamperedZip,
      });
      expect(hop1Res.statusCode).toBe(201);
      const hop1Body = hop1Res.json() as {
        playthrough: Playthrough;
        importedCount: number;
      };
      expect(hop1Body.importedCount).toBe(6);
      const hop1RootId = hop1Body.playthrough.id;

      // Hop 2: export Hop 1 tree -> re-import via Fastify
      const hop2ExportRes = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${hop1RootId}/export?includeTimelines=true`,
      });
      expect(hop2ExportRes.statusCode).toBe(200);
      expect(hop2ExportRes.headers["x-playthrough-count"]).toBe("6");

      const hop2ImportRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/import",
        headers: { "content-type": "application/zip" },
        payload: hop2ExportRes.rawPayload,
      });
      expect(hop2ImportRes.statusCode).toBe(201);
      const hop2Body = hop2ImportRes.json() as {
        playthrough: Playthrough;
        importedCount: number;
      };
      expect(hop2Body.importedCount).toBe(6);
      const hop2RootId = hop2Body.playthrough.id;

      const hop1Family = listPlaythroughTimelines(env.dataDir, hop1RootId);
      const hop2Family = listPlaythroughTimelines(env.dataDir, hop2RootId);
      expect(hop1Family).toHaveLength(6);
      expect(hop2Family).toHaveLength(6);

      // Pairwise disjoint 18 IDs and 18 branchIds across Original + Hop 1 + Hop 2
      const all18 = [...origFamily, ...hop1Family, ...hop2Family];
      expect(new Set(all18.map((p) => p.id)).size).toBe(18);
      expect(new Set(all18.map((p) => p.branchId)).size).toBe(18);

      // Isomorphic 6-node DAG edge map by node name
      const toParentNameMap = (family: Playthrough[]) => {
        const nameByBranchId = new Map(
          family.map((p) => [p.branchId, p.name] as const),
        );
        const edges: Record<string, string | null> = {};
        for (const node of family) {
          edges[node.name] = node.parentBranchId
            ? (nameByBranchId.get(node.parentBranchId) ?? "__UNMAPPED__")
            : null;
        }
        return edges;
      };

      const expectedDag: Record<string, string | null> = {
        Node_R: null,
        Node_B1: "Node_R",
        Node_B2: "Node_R",
        Node_B1a: "Node_B1",
        Node_B1b: "Node_B1",
        Node_B2a: "Node_B2",
      };
      expect(toParentNameMap(origFamily)).toEqual(expectedDag);
      expect(toParentNameMap(hop1Family)).toEqual(expectedDag);
      expect(toParentNameMap(hop2Family)).toEqual(expectedDag);

      // All 6 * 4 = 24 per-branch image files exist on disk for Hop 2 with exact SHA-256 names & bytes
      let verifiedCount = 0;
      for (const rec of hop2Family) {
        const dir = playthroughImagesDir(env.dataDir, rec.id);
        expect(collectPlaythroughImageRefs(rec)).toEqual(new Set(origFiles));
        origFiles.forEach((expectedFile, idx) => {
          const fullPath = join(dir, expectedFile);
          expect(existsSync(fullPath)).toBe(true);
          expect(readFileSync(fullPath).equals(pngs[idx])).toBe(true);
          verifiedCount += 1;
        });
      }
      expect(verifiedCount).toBe(24);
    } finally {
      await app.close();
    }
  });
});
