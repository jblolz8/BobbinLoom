import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupByLineage } from "../src/engine/characterCards";
import { splitContentSections } from "../src/engine/characterSections";
import type { CharacterTemplate } from "../src/schemas";
import {
  buildCharacterExportFileName,
  type CharacterCardPackagePayload,
  exportCharacterPackage,
  importCharacterPackage,
} from "../src/server/characterCards/characterPackage";
import { convertCardApply } from "../src/server/characterCards/convertCard";
import type { ParsedCard } from "../src/server/characterCards/parseCard";
import { characterRoutes } from "../src/server/routes/characters";
import { personaRoutes } from "../src/server/routes/personas";
import { slugify, uniqueSlug } from "../src/server/slugs";
import {
  characterFolderForId,
  createCharacterTemplateRecord,
  deleteCharacterTemplateRecord,
  detachCharacterCcv2Source,
  duplicateCharacterTemplateRecord,
  getCharacterAvatarPath,
  getCharacterTemplate,
  importCharacterCard,
  listCharacterTemplates,
  removeCharacterImportRecord,
  removeCharacterProfileAvatar,
  resolveCharacterPortraits,
  restoreCharacterOriginalAvatar,
  saveCharacterAvatar,
  saveCharacterTemplateRecord,
  updateCharacterTemplateRecord,
} from "../src/server/stores/characters";
import { createPersonaRecord } from "../src/server/stores/personas";

let tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function stubCard(title: string): CharacterTemplate {
  return {
    id: `stub_${title}`,
    name: title,
    title,
    version: 1,
    content: "",
    summary: "",
    startingClothing: [],
  };
}

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe("character store & export boundaries hardening", () => {
  it("createCharacterTemplateRecord_omittedContent_emitsRealNewlinesAndParsesAllSections", () => {
    // Arrange
    const dir = makeTempDir("bl-char-default-content-");

    // Act
    const tpl = createCharacterTemplateRecord("New Hero", dir);
    const parsed = splitContentSections(tpl.content);

    // Assert
    expect(tpl.content).not.toContain("\\n");
    expect(parsed.preamble).toBe("");
    expect(parsed.sections.map((s) => s.header)).toEqual([
      "Species",
      "Gender",
      "Body",
      "Personality",
      "Communication",
      "Likes",
      "Dislikes",
    ]);
    expect(parsed.sections[0]).toEqual({
      header: "Species",
      body: "(unknown)",
      inline: true,
    });
    expect(parsed.sections[1]).toEqual({
      header: "Gender",
      body: "(unknown)",
      inline: true,
    });
  });

  it("resolveCharacterPortraits_duplicateNameAndVariantTitle_matchesGetCharacterAvatarPath", () => {
    // Arrange
    const dir = makeTempDir("bl-char-portraits-");
    const pngStub = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

    const baseNoArt = createCharacterTemplateRecord("Miku", dir);
    const variantWithArt = createCharacterTemplateRecord(
      "Miku",
      dir,
      "Miku — Fox",
    );
    saveCharacterAvatar(variantWithArt.id, "portrait", pngStub, "png", dir);

    const baseWithArt = createCharacterTemplateRecord("Aria", dir);
    saveCharacterAvatar(baseWithArt.id, "portrait", pngStub, "png", dir);
    const dupNoArt = createCharacterTemplateRecord("Aria", dir);

    // Act & Assert — direct path resolution
    expect(getCharacterAvatarPath(baseNoArt.id, "portrait", dir)).toBeNull();
    expect(getCharacterAvatarPath(variantWithArt.id, "portrait", dir)).toBe(
      join(dir, "miku-fox", "portrait.png"),
    );
    expect(getCharacterAvatarPath(baseWithArt.id, "portrait", dir)).toBe(
      join(dir, "aria", "portrait.png"),
    );
    expect(getCharacterAvatarPath(dupNoArt.id, "portrait", dir)).toBeNull();

    // Act & Assert — batch portrait resolver matches getCharacterAvatarPath
    expect(resolveCharacterPortraits([dupNoArt.id], dir)).toEqual([]);
    expect(
      resolveCharacterPortraits([variantWithArt.id], dir).map((r) => r.id),
    ).toEqual([variantWithArt.id]);

    const requestedIds = [
      baseNoArt.id,
      variantWithArt.id,
      baseWithArt.id,
      dupNoArt.id,
    ];
    const expectedIds = requestedIds.filter(
      (id) => getCharacterAvatarPath(id, "portrait", dir) !== null,
    );
    expect(expectedIds).toEqual([variantWithArt.id, baseWithArt.id]);
    expect(
      resolveCharacterPortraits(requestedIds, dir).map((r) => r.id),
    ).toEqual(expectedIds);
  });

  it("updateCharacterTemplateRecord_renameCcv2JsonCard_keepsCardRefSyncedForExportAndDetach", async () => {
    // Arrange
    const srcDir = makeTempDir("bl-ccv2-rename-src-");
    const dstDir = makeTempDir("bl-ccv2-rename-dst-");
    const parsed: ParsedCard = {
      name: "Flora",
      description: "Original CCv2 desc",
      personality: "",
      scenario: "Meadow",
      creator: "Alice",
      creatorNotes: "Notes",
      tags: ["elf"],
      characterVersion: "1.0",
    };
    const rawJsonBytes = Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        data: { name: "Flora", description: "Original CCv2 desc" },
      }),
      "utf8",
    );

    const imported = importCharacterCard(parsed, rawJsonBytes, "json", srcDir);
    updateCharacterTemplateRecord(
      imported.record.id,
      convertCardApply({
        template: imported.record,
        content: "[Species]: Elf",
      }),
      srcDir,
    );
    removeCharacterImportRecord(imported.record.id, srcDir);

    // Act — rename converted card
    const renamed = updateCharacterTemplateRecord(
      imported.record.id,
      { title: "Flora the Wanderer" },
      srcDir,
    );
    const folder = characterFolderForId(imported.record.id, srcDir);

    // Assert — folder and cardRef stay in sync
    expect(folder).not.toBeNull();
    expect(basename(folder!)).toBe("flora-the-wanderer");
    expect(renamed?.cardRef?.file).toBe("flora-the-wanderer.card.json");
    expect(existsSync(join(folder!, renamed!.cardRef!.file))).toBe(true);

    // Act & Assert — export preserves raw CCv2 JSON bytes
    const exported = await exportCharacterPackage(
      imported.record.id,
      { format: "json", includeCcv2: true },
      srcDir,
    );
    expect(exported).not.toBeNull();
    const parsedExport = JSON.parse(
      exported!.buffer.toString("utf8"),
    ) as CharacterCardPackagePayload;
    expect(parsedExport.data.ccv2Source?.originalCardKind).toBe("json");
    expect(parsedExport.data.ccv2Source?.originalCardBase64).toBeDefined();
    expect(
      Buffer.from(
        parsedExport.data.ccv2Source!.originalCardBase64!,
        "base64",
      ).equals(rawJsonBytes),
    ).toBe(true);

    // Act & Assert — re-import restores .card.json sidecar
    const reimported = await importCharacterPackage(exported!.buffer, dstDir);
    expect(reimported.record.cardRef?.kind).toBe("json");
    const dstFolder = characterFolderForId(reimported.record.id, dstDir);
    expect(dstFolder).not.toBeNull();
    expect(existsSync(join(dstFolder!, reimported.record.cardRef!.file))).toBe(
      true,
    );

    // Act & Assert — detach leaves zero orphan .card.json files
    const detached = detachCharacterCcv2Source(imported.record.id, srcDir);
    expect(detached?.cardRef).toBeUndefined();
    expect(detached?.ccv2Content).toBeUndefined();
    expect(
      readdirSync(folder!).filter((f) => f.endsWith(".card.json")),
    ).toEqual([]);
  });

  it("characterExportFileName_uniqueSlugAndDoubleDigitVersions_holdBoundaries", () => {
    // Part A — buildCharacterExportFileName exact thresholds
    expect(buildCharacterExportFileName([stubCard("Alpha")], "json")).toBe(
      "alpha.chara.json",
    );
    expect(
      buildCharacterExportFileName(
        [stubCard("Alpha"), stubCard("Beta")],
        "json",
      ),
    ).toBe("alpha.beta.charapack.json");
    expect(
      buildCharacterExportFileName(
        [stubCard("a"), stubCard("b"), stubCard("c"), stubCard("d")],
        "json",
      ),
    ).toBe("a.b.c.d.charapack.json");
    expect(
      buildCharacterExportFileName(
        [
          stubCard("a"),
          stubCard("b"),
          stubCard("c"),
          stubCard("d"),
          stubCard("e"),
        ],
        "json",
      ),
    ).toBe("a.b.c.d.plus-1-more.charapack.json");

    const s64a = "a".repeat(64);
    const s64b = "b".repeat(64);
    const s10c = "c".repeat(10);
    const s11c = "c".repeat(11);
    expect(
      buildCharacterExportFileName(
        [stubCard(s64a), stubCard(s64b), stubCard(s10c)],
        "json",
      ),
    ).toBe(`${s64a}.${s64b}.${s10c}.charapack.json`);
    expect(
      buildCharacterExportFileName(
        [stubCard(s64a), stubCard(s64b), stubCard(s11c)],
        "json",
      ),
    ).toBe(`${s64a}.${s64b}.plus-1-more.charapack.json`);

    const pack200 = Array.from({ length: 200 }, (_, i) =>
      stubCard(`c${i + 1}`),
    );
    expect(buildCharacterExportFileName(pack200, "webp")).toBe(
      "c1.c2.c3.c4.plus-196-more.charapack.webp",
    );

    // Part B — uniqueSlug 1,000-collision stress
    const base = slugify("x".repeat(80));
    expect(base.length).toBe(64);
    const existing = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const slug = uniqueSlug(base, existing);
      existing.add(slug);
    }
    expect(existing.size).toBe(1000);
    expect(existing.has(`${"x".repeat(64)}-1000`)).toBe(true);

    // Part C — double-digit versions (v1..v12) with mid-stream renames + v2 re-save
    const dir = makeTempDir("bl-char-versions-");
    const v1 = createCharacterTemplateRecord("Loom", dir, {
      content: "[Species]: Human",
    });
    const savedByVersion = new Map<number, CharacterTemplate>([[1, v1]]);
    for (let v = 2; v <= 12; v++) {
      const title = v >= 11 ? "Loom Final" : v >= 6 ? "Loom Mid" : undefined;
      const saved = saveCharacterTemplateRecord(
        {
          ...v1,
          id: `${v1.id}_v${v}`,
          lineageId: v1.id,
          version: v,
          ...(title ? { title } : {}),
        },
        dir,
      );
      savedByVersion.set(v, saved);
    }

    const v2 = savedByVersion.get(2)!;
    saveCharacterTemplateRecord(
      {
        ...v2,
        version: 2,
        content: "[Species]: Elf",
      },
      dir,
    );

    const all = listCharacterTemplates(dir);
    expect(all).toHaveLength(12);
    expect(all.map((t) => t.version).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);

    const groups = groupByLineage(all);
    expect(groups).toHaveLength(1);
    expect(groups[0].versions[0].version).toBe(12);
    expect(groups[0].versions.find((t) => t.version === 2)?.content).toBe(
      "[Species]: Elf",
    );

    expect(readdirSync(dir)).toEqual(["loom-final"]);
    const latestOnDisk = JSON.parse(
      readFileSync(join(dir, "loom-final", "loom-final.json"), "utf8"),
    ) as { version: number };
    expect(latestOnDisk.version).toBe(12);
  });

  it("ccv2CardsNamedPortraitOrProfile_preserveOriginalPngAcrossAvatarMutationsAndExtSanitization", () => {
    const dir = makeTempDir("bl-ccv2-portrait-profile-");
    const originalPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11, 0x22, 0x33, 0x44,
    ]);
    const originalProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x55, 0x66, 0x77, 0x88,
    ]);
    const customArtBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb, 0xcc, 0xdd,
    ]);

    const makeParsed = (name: string): ParsedCard => ({
      name,
      description: `${name} desc`,
      personality: "",
      scenario: "",
      creator: "tester",
      creatorNotes: "",
      tags: [],
      characterVersion: "1.0",
    });

    const portraitCard = importCharacterCard(
      makeParsed("Portrait"),
      originalPortraitBytes,
      "png",
      dir,
    ).record;
    const profileCard = importCharacterCard(
      makeParsed("Profile"),
      originalProfileBytes,
      "png",
      dir,
    ).record;

    expect(portraitCard.cardRef?.file).toBe("portrait.png");
    expect(profileCard.cardRef?.file).toBe("profile.png");

    // Saving custom portrait/profile must not overwrite cardRef.file
    const updatedPortrait = saveCharacterAvatar(
      portraitCard.id,
      "portrait",
      customArtBytes,
      "png",
      dir,
    );
    expect(updatedPortrait?.customPortrait).toBe("custom-portrait.png");
    const origPortraitPath = getCharacterAvatarPath(
      portraitCard.id,
      "original",
      dir,
    );
    expect(origPortraitPath).not.toBeNull();
    expect(readFileSync(origPortraitPath!).equals(originalPortraitBytes)).toBe(
      true,
    );

    const updatedProfile = saveCharacterAvatar(
      profileCard.id,
      "profile",
      customArtBytes,
      "png",
      dir,
    );
    expect(updatedProfile?.profileImage).toBe("custom-profile.png");
    const origProfilePath = getCharacterAvatarPath(
      profileCard.id,
      "original",
      dir,
    );
    expect(origProfilePath).not.toBeNull();
    expect(readFileSync(origProfilePath!).equals(originalProfileBytes)).toBe(
      true,
    );

    // Invalid/traversal ext is clamped safely to "png" inside the folder
    const sanitized = saveCharacterAvatar(
      profileCard.id,
      "portrait",
      customArtBytes,
      "../../evil",
      dir,
    );
    expect(sanitized?.customPortrait).toBe("portrait.png");

    // Removing profile / restoring original must leave original CCv2 PNGs untouched
    removeCharacterProfileAvatar(profileCard.id, dir);
    restoreCharacterOriginalAvatar(portraitCard.id, dir);
    expect(readFileSync(origPortraitPath!).equals(originalPortraitBytes)).toBe(
      true,
    );
    expect(readFileSync(origProfilePath!).equals(originalProfileBytes)).toBe(
      true,
    );
  });

  it("deleteCharacterTemplateRecord_multiVersionFolder_reparentsChildrenOfOlderVersionIdsAndGuardsOlderVersionRename", () => {
    const dir = makeTempDir("bl-multiversion-delete-");
    const grandparent = createCharacterTemplateRecord("Grandparent", dir);
    const parentV1 = createCharacterTemplateRecord("Parent", dir, {
      parentId: grandparent.id,
    });
    const parentV2 = saveCharacterTemplateRecord(
      {
        ...parentV1,
        id: `${parentV1.id}_v2`,
        lineageId: parentV1.id,
        version: 2,
        title: "Parent Latest",
      },
      dir,
    );
    const child = createCharacterTemplateRecord("Child", dir, {
      parentId: parentV1.id,
    });

    // Re-saving archived v1 with a changed title must not rename v2's folder
    saveCharacterTemplateRecord(
      {
        ...parentV1,
        title: "Stale V1 Title",
      },
      dir,
    );
    const folderAfterV1Edit = characterFolderForId(parentV2.id, dir);
    expect(folderAfterV1Edit).not.toBeNull();
    expect(basename(folderAfterV1Edit!)).toBe("parent-latest");

    // Deleting via v2 ID quarantines the folder and reparents Child (pointing at v1) to Grandparent
    expect(deleteCharacterTemplateRecord(parentV2.id, dir)).toBe(true);
    expect(getCharacterTemplate(child.id, dir)?.parentId).toBe(grandparent.id);

    // Deleting Grandparent clears Child's parentId cleanly
    expect(deleteCharacterTemplateRecord(grandparent.id, dir)).toBe(true);
    expect(getCharacterTemplate(child.id, dir)?.parentId).toBeUndefined();
  });

  it("avatarHttpUploadRoutes_handleDataUrlsEmptyBase64NotFoundAndNeverMutatePhantomDemo", async () => {
    const root = makeTempDir("bl-avatar-http-");
    const dataDir = join(root, "playthroughs");
    const charactersDir = join(root, "characters");
    const personasDir = join(root, "personas");
    const settingsDir = join(root, "data");
    const missingCharsDir = join(root, "does-not-exist-characters");

    const minimalPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );

    // Phantom DEMO_TEMPLATE must never be mutated on disk when dir does not exist
    expect(
      saveCharacterAvatar(
        "char_mira",
        "portrait",
        minimalPng,
        "png",
        missingCharsDir,
      ),
    ).toBeNull();
    expect(existsSync(missingCharsDir)).toBe(false);

    const charRecord = createCharacterTemplateRecord("Sable", charactersDir);
    const personaRecord = createPersonaRecord("Tamsin", undefined, personasDir);

    const app = Fastify();
    await app.register(characterRoutes, {
      dataDir,
      charactersDir,
      settingsDir,
    });
    await app.register(personaRoutes, { personasDir });

    // Unknown IDs return 404 before transcoding
    const missingCharRes = await app.inject({
      method: "POST",
      url: "/api/characters/no-such-id/avatar",
      payload: { type: "portrait", dataBase64: minimalPng.toString("base64") },
    });
    expect(missingCharRes.statusCode).toBe(404);

    const missingPersonaRes = await app.inject({
      method: "POST",
      url: "/api/personas/no-such-id/avatar",
      payload: { type: "portrait", dataBase64: minimalPng.toString("base64") },
    });
    expect(missingPersonaRes.statusCode).toBe(404);

    // Empty / whitespace / padding-only base64 returns 400 and writes zero avatar files
    for (const badBase64 of ["   ", "==="]) {
      const badChar = await app.inject({
        method: "POST",
        url: `/api/characters/${charRecord.id}/avatar`,
        payload: { type: "portrait", dataBase64: badBase64 },
      });
      expect(badChar.statusCode).toBe(400);

      const badPersona = await app.inject({
        method: "POST",
        url: `/api/personas/${personaRecord.id}/avatar`,
        payload: { type: "portrait", dataBase64: badBase64 },
      });
      expect(badPersona.statusCode).toBe(400);
    }
    expect(
      getCharacterAvatarPath(charRecord.id, "portrait", charactersDir),
    ).toBeNull();

    // Data URL prefix succeeds with 200 and serves non-empty avatar bytes
    const dataUrl = `data:image/png;base64,${minimalPng.toString("base64")}`;
    const okChar = await app.inject({
      method: "POST",
      url: `/api/characters/${charRecord.id}/avatar`,
      payload: { type: "portrait", dataBase64: dataUrl, fileName: "art.png" },
    });
    expect(okChar.statusCode).toBe(200);
    const getCharAvatar = await app.inject({
      method: "GET",
      url: `/api/characters/${charRecord.id}/avatar`,
    });
    expect(getCharAvatar.statusCode).toBe(200);
    expect(getCharAvatar.rawPayload.length).toBeGreaterThan(0);

    const okPersona = await app.inject({
      method: "POST",
      url: `/api/personas/${personaRecord.id}/avatar`,
      payload: { type: "portrait", dataBase64: dataUrl, fileName: "art.png" },
    });
    expect(okPersona.statusCode).toBe(200);
    const getPersonaAvatar = await app.inject({
      method: "GET",
      url: `/api/personas/${personaRecord.id}/avatar`,
    });
    expect(getPersonaAvatar.statusCode).toBe(200);
    expect(getPersonaAvatar.rawPayload.length).toBeGreaterThan(0);

    await app.close();
  });

  it("BUG-163: folderMaxVersion ignores *.card.json sidecar version numbers when renaming converted BL cards", () => {
    const dir = makeTempDir("bl-card-json-version-");
    const parsed: ParsedCard = {
      name: "Nyx",
      description: "Raw CCv2 desc",
      personality: "",
      scenario: "",
      creator: "author",
      creatorNotes: "",
      tags: [],
      characterVersion: "99",
    };
    const rawJsonWithHighVersion = Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        version: 99,
        data: { name: "Nyx", description: "Raw CCv2 desc" },
      }),
      "utf8",
    );

    const imported = importCharacterCard(
      parsed,
      rawJsonWithHighVersion,
      "json",
      dir,
    );
    updateCharacterTemplateRecord(
      imported.record.id,
      convertCardApply({
        template: imported.record,
        content: "[Species]: Shadow",
      }),
      dir,
    );
    removeCharacterImportRecord(imported.record.id, dir);

    const renamed = updateCharacterTemplateRecord(
      imported.record.id,
      { title: "Nyx Reborn" },
      dir,
    );
    const folder = characterFolderForId(imported.record.id, dir);
    expect(folder).not.toBeNull();
    expect(basename(folder!)).toBe("nyx-reborn");
    expect(renamed?.cardRef?.file).toBe("nyx-reborn.card.json");
    expect(existsSync(join(folder!, "nyx-reborn.card.json"))).toBe(true);
  });

  it("BUG-164: importCharacterCard produces collision-safe IDs when called twice in the same millisecond", () => {
    const dir = makeTempDir("bl-import-collision-");
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      const cardA: ParsedCard = {
        name: "Kestrel",
        description: "First card",
        personality: "",
        scenario: "",
        creator: "alice",
        creatorNotes: "",
        tags: [],
        characterVersion: "1.0",
      };
      const cardB: ParsedCard = {
        name: "Falcon",
        description: "Second card",
        personality: "",
        scenario: "",
        creator: "bob",
        creatorNotes: "",
        tags: [],
        characterVersion: "1.0",
      };

      const first = importCharacterCard(cardA, Buffer.from("png-a"), "png", dir);
      const second = importCharacterCard(
        cardB,
        Buffer.from("png-b"),
        "png",
        dir,
      );

      expect(first.created).toBe(true);
      expect(second.created).toBe(true);
      expect(first.record.id).not.toBe(second.record.id);
      expect(getCharacterTemplate(first.record.id, dir)?.name).toBe("Kestrel");
      expect(getCharacterTemplate(second.record.id, dir)?.name).toBe("Falcon");
      expect(characterFolderForId(first.record.id, dir)).not.toBe(
        characterFolderForId(second.record.id, dir),
      );
      expect(deleteCharacterTemplateRecord(first.record.id, dir)).toBe(true);
      expect(getCharacterTemplate(second.record.id, dir)?.name).toBe("Falcon");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("BUG-165: duplicateCharacterTemplateRecord preserves custom-portrait.* and custom-profile.* without copying unrelated cardRef files", () => {
    const dir = makeTempDir("bl-dup-custom-avatars-");
    const origPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04,
    ]);
    const customPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb, 0xcc, 0xdd,
    ]);
    const origProfileCardBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x05, 0x06, 0x07, 0x08,
    ]);
    const customProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xee, 0xff, 0x11, 0x22,
    ]);

    const makeParsed = (name: string): ParsedCard => ({
      name,
      description: `${name} card`,
      personality: "",
      scenario: "",
      creator: "tester",
      creatorNotes: "",
      tags: [],
      characterVersion: "1.0",
    });

    // Case 1: Unconverted CCv2 card named "Portrait" with custom-portrait.png
    const ccv2Portrait = importCharacterCard(
      makeParsed("Portrait"),
      origPortraitBytes,
      "png",
      dir,
    ).record;
    saveCharacterAvatar(
      ccv2Portrait.id,
      "portrait",
      customPortraitBytes,
      "png",
      dir,
    );
    const dupCcv2Portrait = duplicateCharacterTemplateRecord(
      ccv2Portrait.id,
      dir,
    );
    expect(dupCcv2Portrait).not.toBeNull();
    expect(dupCcv2Portrait!.customPortrait).toBe("custom-portrait.png");
    const dupCcv2PortraitPath = getCharacterAvatarPath(
      dupCcv2Portrait!.id,
      "portrait",
      dir,
    );
    const dupCcv2OrigPath = getCharacterAvatarPath(
      dupCcv2Portrait!.id,
      "original",
      dir,
    );
    expect(dupCcv2PortraitPath).not.toBeNull();
    expect(dupCcv2OrigPath).not.toBeNull();
    expect(readFileSync(dupCcv2PortraitPath!).equals(customPortraitBytes)).toBe(
      true,
    );
    expect(readFileSync(dupCcv2OrigPath!).equals(origPortraitBytes)).toBe(true);

    // Case 2: Converted BL card originally named "Portrait" with custom-portrait.png
    updateCharacterTemplateRecord(
      ccv2Portrait.id,
      convertCardApply({
        template: getCharacterTemplate(ccv2Portrait.id, dir)!,
        content: "[Species]: Human",
      }),
      dir,
    );
    removeCharacterImportRecord(ccv2Portrait.id, dir);
    const dupBlPortrait = duplicateCharacterTemplateRecord(
      ccv2Portrait.id,
      dir,
    );
    expect(dupBlPortrait).not.toBeNull();
    expect(dupBlPortrait!.cardRef).toBeUndefined();
    expect(dupBlPortrait!.customPortrait).toBe("custom-portrait.png");
    const dupBlPortraitPath = getCharacterAvatarPath(
      dupBlPortrait!.id,
      "portrait",
      dir,
    );
    expect(dupBlPortraitPath).not.toBeNull();
    expect(readFileSync(dupBlPortraitPath!).equals(customPortraitBytes)).toBe(
      true,
    );
    const dupBlPortraitFolder = characterFolderForId(dupBlPortrait!.id, dir)!;
    expect(existsSync(join(dupBlPortraitFolder, "portrait.png"))).toBe(false);

    // Case 3: Converted BL card originally named "Profile" with custom-profile.png (and no custom portrait)
    const ccv2Profile = importCharacterCard(
      makeParsed("Profile"),
      origProfileCardBytes,
      "png",
      dir,
    ).record;
    saveCharacterAvatar(
      ccv2Profile.id,
      "profile",
      customProfileBytes,
      "png",
      dir,
    );
    updateCharacterTemplateRecord(
      ccv2Profile.id,
      convertCardApply({
        template: getCharacterTemplate(ccv2Profile.id, dir)!,
        content: "[Species]: Elf",
      }),
      dir,
    );
    removeCharacterImportRecord(ccv2Profile.id, dir);

    const dupBlProfile = duplicateCharacterTemplateRecord(ccv2Profile.id, dir);
    expect(dupBlProfile).not.toBeNull();
    expect(dupBlProfile!.cardRef).toBeUndefined();
    expect(dupBlProfile!.profileImage).toBe("custom-profile.png");
    const dupBlProfilePortraitPath = getCharacterAvatarPath(
      dupBlProfile!.id,
      "portrait",
      dir,
    );
    const dupBlProfilePath = getCharacterAvatarPath(
      dupBlProfile!.id,
      "profile",
      dir,
    );
    expect(dupBlProfilePortraitPath).not.toBeNull();
    expect(dupBlProfilePath).not.toBeNull();
    expect(
      readFileSync(dupBlProfilePortraitPath!).equals(origProfileCardBytes),
    ).toBe(true);
    expect(readFileSync(dupBlProfilePath!).equals(customProfileBytes)).toBe(
      true,
    );
    const dupBlProfileFolder = characterFolderForId(dupBlProfile!.id, dir)!;
    expect(existsSync(join(dupBlProfileFolder, "profile.png"))).toBe(false);

    // Case 4: Dangling customPortrait/profileImage on source does not copy dangling ref to duplicate
    const danglingSource = createCharacterTemplateRecord("Dangling", dir);
    updateCharacterTemplateRecord(
      danglingSource.id,
      {
        customPortrait: "nonexistent-portrait.png",
        profileImage: "nonexistent-profile.png",
      },
      dir,
    );
    const dupDangling = duplicateCharacterTemplateRecord(
      danglingSource.id,
      dir,
    );
    expect(dupDangling).not.toBeNull();
    expect(dupDangling!.customPortrait).toBeUndefined();
    expect(dupDangling!.profileImage).toBeUndefined();
  });

  it("BUG-168: importCharacterCard_reimportUpsertAfterCustomAvatars_preservesCustomPortraitAndCustomProfileOnNamedCards", () => {
    // Arrange
    const dir = makeTempDir("bl-reimport-custom-avatars-");
    const origPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10, 0x01,
    ]);
    const updatedOrigPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10, 0x02,
    ]);
    const customPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x20, 0x01,
    ]);
    const origProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x30, 0x01,
    ]);
    const updatedOrigProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x30, 0x02,
    ]);
    const customProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x40, 0x01,
    ]);

    const makeParsed = (name: string, description: string): ParsedCard => ({
      name,
      description,
      personality: "",
      scenario: "",
      creator: "tester",
      creatorNotes: "",
      tags: [],
      characterVersion: "1.0",
    });

    const initialPortrait = importCharacterCard(
      makeParsed("Portrait", "Initial portrait card"),
      origPortraitBytes,
      "png",
      dir,
    );
    const initialProfile = importCharacterCard(
      makeParsed("Profile", "Initial profile card"),
      origProfileBytes,
      "png",
      dir,
    );
    const portraitId = initialPortrait.record.id;
    const profileId = initialProfile.record.id;

    const savedPortrait = saveCharacterAvatar(
      portraitId,
      "portrait",
      customPortraitBytes,
      "png",
      dir,
    );
    const savedProfile = saveCharacterAvatar(
      profileId,
      "profile",
      customProfileBytes,
      "png",
      dir,
    );
    expect(savedPortrait).not.toBeNull();
    expect(savedPortrait!.customPortrait).toBe("custom-portrait.png");
    expect(savedPortrait!.avatarUpdatedAt).toBeDefined();
    expect(savedProfile).not.toBeNull();
    expect(savedProfile!.profileImage).toBe("custom-profile.png");
    expect(savedProfile!.avatarUpdatedAt).toBeDefined();

    const portraitAvatarUpdatedAt = savedPortrait!.avatarUpdatedAt!;
    const profileAvatarUpdatedAt = savedProfile!.avatarUpdatedAt!;

    const prePortraitPath = getCharacterAvatarPath(portraitId, "portrait", dir);
    const preProfilePath = getCharacterAvatarPath(profileId, "profile", dir);
    expect(prePortraitPath).not.toBeNull();
    expect(preProfilePath).not.toBeNull();
    expect(readFileSync(prePortraitPath!).equals(customPortraitBytes)).toBe(
      true,
    );
    expect(readFileSync(preProfilePath!).equals(customProfileBytes)).toBe(true);

    // Act
    const reimportedPortrait = importCharacterCard(
      makeParsed("Portrait", "Updated portrait card"),
      updatedOrigPortraitBytes,
      "png",
      dir,
    );
    const reimportedProfile = importCharacterCard(
      makeParsed("Profile", "Updated profile card"),
      updatedOrigProfileBytes,
      "png",
      dir,
    );

    const upsertedPortrait = getCharacterTemplate(portraitId, dir);
    const upsertedProfile = getCharacterTemplate(profileId, dir);

    const portraitPortraitPath = getCharacterAvatarPath(
      portraitId,
      "portrait",
      dir,
    );
    const portraitProfilePath = getCharacterAvatarPath(
      portraitId,
      "profile",
      dir,
    );
    const portraitOriginalPath = getCharacterAvatarPath(
      portraitId,
      "original",
      dir,
    );

    const profilePortraitPath = getCharacterAvatarPath(
      profileId,
      "portrait",
      dir,
    );
    const profileProfilePath = getCharacterAvatarPath(
      profileId,
      "profile",
      dir,
    );
    const profileOriginalPath = getCharacterAvatarPath(
      profileId,
      "original",
      dir,
    );

    const dupPortrait = duplicateCharacterTemplateRecord(portraitId, dir);
    const dupProfile = duplicateCharacterTemplateRecord(profileId, dir);

    // Assert
    expect(reimportedPortrait.created).toBe(false);
    expect(reimportedPortrait.record.id).toBe(portraitId);
    expect(reimportedPortrait.record.content).toBe("Updated portrait card");

    expect(reimportedProfile.created).toBe(false);
    expect(reimportedProfile.record.id).toBe(profileId);
    expect(reimportedProfile.record.content).toBe("Updated profile card");

    expect(upsertedPortrait).not.toBeNull();
    expect(upsertedPortrait!.content).toBe("Updated portrait card");
    expect(upsertedPortrait!.customPortrait).toBe("custom-portrait.png");
    expect(upsertedPortrait!.avatarUpdatedAt).toBeDefined();
    expect(upsertedPortrait!.avatarUpdatedAt).toBeGreaterThanOrEqual(
      portraitAvatarUpdatedAt,
    );
    expect(portraitOriginalPath).not.toBeNull();
    expect(
      readFileSync(portraitOriginalPath!).equals(updatedOrigPortraitBytes),
    ).toBe(true);
    expect(portraitPortraitPath).not.toBeNull();
    expect(
      readFileSync(portraitPortraitPath!).equals(customPortraitBytes),
    ).toBe(true);
    expect(portraitProfilePath).not.toBeNull();
    expect(readFileSync(portraitProfilePath!).equals(customPortraitBytes)).toBe(
      true,
    );

    expect(dupPortrait).not.toBeNull();
    expect(dupPortrait!.customPortrait).toBe("custom-portrait.png");
    const dupPortraitPath = getCharacterAvatarPath(
      dupPortrait!.id,
      "portrait",
      dir,
    );
    expect(dupPortraitPath).not.toBeNull();
    expect(readFileSync(dupPortraitPath!).equals(customPortraitBytes)).toBe(
      true,
    );

    expect(upsertedProfile).not.toBeNull();
    expect(upsertedProfile!.content).toBe("Updated profile card");
    expect(upsertedProfile!.profileImage).toBe("custom-profile.png");
    expect(upsertedProfile!.avatarUpdatedAt).toBeDefined();
    expect(upsertedProfile!.avatarUpdatedAt).toBeGreaterThanOrEqual(
      profileAvatarUpdatedAt,
    );
    expect(profileOriginalPath).not.toBeNull();
    expect(
      readFileSync(profileOriginalPath!).equals(updatedOrigProfileBytes),
    ).toBe(true);
    expect(profilePortraitPath).not.toBeNull();
    expect(
      readFileSync(profilePortraitPath!).equals(updatedOrigProfileBytes),
    ).toBe(true);
    expect(profileProfilePath).not.toBeNull();
    expect(readFileSync(profileProfilePath!).equals(customProfileBytes)).toBe(
      true,
    );

    expect(dupProfile).not.toBeNull();
    expect(dupProfile!.profileImage).toBe("custom-profile.png");
    const dupProfilePath = getCharacterAvatarPath(
      dupProfile!.id,
      "profile",
      dir,
    );
    expect(dupProfilePath).not.toBeNull();
    expect(readFileSync(dupProfilePath!).equals(customProfileBytes)).toBe(true);
  });

  it("saveCharacterTemplateRecord_ccv2SidecarDoubleDigitVersionsAndChainedRenames_enforcesActiveAndArchivedGuard", () => {
    // Arrange
    const dir = makeTempDir("bl-ccv2-sidecar-versions-");
    const rawCardBytes = Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        version: 999,
        data: { name: "Nyx", description: "Raw CCv2" },
      }),
      "utf8",
    );
    const parsed: ParsedCard = {
      name: "Nyx",
      description: "Raw CCv2",
      personality: "",
      scenario: "",
      creator: "author",
      creatorNotes: "",
      tags: [],
      characterVersion: "999",
    };

    const imported = importCharacterCard(parsed, rawCardBytes, "json", dir);
    const nyxId = imported.record.id;
    const nyxDir = join(dir, "nyx");

    for (let v = 2; v <= 12; v += 1) {
      const archived: CharacterTemplate = {
        id: `${nyxId}_v${v}`,
        lineageId: nyxId,
        name: "Nyx",
        version: v,
        content: "[Species]: Shadow",
        summary: "",
        startingClothing: [],
      };
      writeFileSync(
        join(nyxDir, `nyx.v${v}.json`),
        JSON.stringify(archived, null, 2),
        "utf8",
      );
    }
    writeFileSync(join(nyxDir, "nyx.v9999.json.bak"), "{not-json", "utf8");
    createCharacterTemplateRecord("Unnamed", dir);

    // Phase 1: Archived v9 edit blocked from renaming folder
    saveCharacterTemplateRecord(
      {
        id: `${nyxId}_v9`,
        lineageId: nyxId,
        name: "Nyx",
        title: "Archived V9 Hijack",
        version: 9,
        content: "[Species]: Shadow v9",
        summary: "",
        startingClothing: [],
      },
      dir,
    );
    expect(basename(characterFolderForId(nyxId, dir)!)).toBe("nyx");
    expect(existsSync(join(dir, "nyx", "nyx.v9.json"))).toBe(true);
    expect(readFileSync(join(dir, "nyx", "nyx.card.json")).equals(rawCardBytes)).toBe(
      true,
    );
    expect(existsSync(join(dir, "archived-v9-hijack"))).toBe(false);

    // Phase 2: Active unconverted CCv2 chained renames
    updateCharacterTemplateRecord(nyxId, { title: "Nyx II" }, dir);
    expect(basename(characterFolderForId(nyxId, dir)!)).toBe("nyx-ii");
    updateCharacterTemplateRecord(nyxId, { title: "Nyx III" }, dir);
    expect(basename(characterFolderForId(nyxId, dir)!)).toBe("nyx-iii");
    const renamedIv = updateCharacterTemplateRecord(
      nyxId,
      { title: "Nyx IV" },
      dir,
    );

    const nyxIvDir = join(dir, "nyx-iv");
    expect(basename(characterFolderForId(nyxId, dir)!)).toBe("nyx-iv");
    expect(existsSync(join(dir, "nyx"))).toBe(false);
    expect(existsSync(join(nyxIvDir, "nyx-iv.bl.json"))).toBe(true);
    expect(existsSync(join(nyxIvDir, "nyx-iv.card.json"))).toBe(true);
    for (let v = 2; v <= 12; v += 1) {
      expect(existsSync(join(nyxIvDir, `nyx-iv.v${v}.json`))).toBe(true);
    }
    expect(renamedIv?.cardRef).toEqual({
      file: "nyx-iv.card.json",
      kind: "json",
    });
    expect(
      readFileSync(join(nyxIvDir, "nyx-iv.card.json")).equals(rawCardBytes),
    ).toBe(true);

    // Phase 3: Convert to v13 + rename + archived v10 edit blocked + punctuation collision
    const latestCcv2 = getCharacterTemplate(nyxId, dir)!;
    saveCharacterTemplateRecord(
      {
        ...latestCcv2,
        format: undefined,
        version: 13,
        content: "[Species]: Shadow v13",
        title: "Nyx V",
      },
      dir,
    );
    removeCharacterImportRecord(nyxId, dir);

    saveCharacterTemplateRecord(
      {
        id: `${nyxId}_v10`,
        lineageId: nyxId,
        name: "Nyx",
        title: "Stale V10 Title",
        version: 10,
        content: "[Species]: Shadow v10",
        summary: "",
        startingClothing: [],
      },
      dir,
    );

    const nyxVDir = join(dir, "nyx-v");
    expect(basename(characterFolderForId(nyxId, dir)!)).toBe("nyx-v");
    const v13Json = JSON.parse(
      readFileSync(join(nyxVDir, "nyx-v.json"), "utf8"),
    ) as CharacterTemplate;
    expect(v13Json.version).toBe(13);
    const v10Json = JSON.parse(
      readFileSync(join(nyxVDir, "nyx-v.v10.json"), "utf8"),
    ) as CharacterTemplate;
    expect(v10Json.title).toBe("Stale V10 Title");
    expect(v10Json.content).toBe("[Species]: Shadow v10");

    const nyxVersions = listCharacterTemplates(dir)
      .filter((t) => t.id === nyxId || t.lineageId === nyxId)
      .map((t) => t.version)
      .sort((a, b) => a - b);
    expect(nyxVersions).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(
      readdirSync(nyxVDir).filter((f) => f.includes(".bak")),
    ).toEqual(["nyx.v9999.json.bak"]);

    const renamedPunctuation = updateCharacterTemplateRecord(
      nyxId,
      { title: "!!!" },
      dir,
    );
    expect(basename(characterFolderForId(nyxId, dir)!)).toBe("unnamed-2");
    expect(renamedPunctuation?.cardRef).toEqual({
      file: "unnamed-2.card.json",
      kind: "json",
    });
    expect(existsSync(join(dir, "unnamed-2", "unnamed-2.card.json"))).toBe(true);
  });

  it("importCharacterCard_sameMillisecond20OpBurstWithCreatorNormalizationAnd64CharTruncation_isDeterministicAndCollisionFree", () => {
    // Arrange
    const dirA = makeTempDir("bl-burst-a-");
    const dirB = makeTempDir("bl-burst-b-");
    const longName = `Aurelia_${"x".repeat(64)}`;
    expect(longName.length).toBe(72);
    expect(slugify(longName).length).toBe(64);

    const makeCard = (
      creator: string,
      description: string,
    ): ParsedCard => ({
      name: longName,
      description,
      personality: "",
      scenario: "",
      creator,
      creatorNotes: "",
      tags: [],
      characterVersion: "1.0",
    });

    const runBurst = (dir: string) => {
      const importedByCreator = new Map<string, CharacterTemplate>();
      for (let i = 0; i < 14; i += 1) {
        const creator = `creator_${i}`;
        const res = importCharacterCard(
          makeCard(creator, `Initial ${creator}`),
          Buffer.from(`png-${i}`),
          "png",
          dir,
        );
        importedByCreator.set(creator, res.record);
        if (i === 2 || i === 5 || i === 8 || i === 11) {
          createCharacterTemplateRecord(longName, dir);
        }
      }

      const initialCreator4 = importedByCreator.get("creator_4")!;
      const initialCreator4Folder = basename(
        characterFolderForId(initialCreator4.id, dir)!,
      );

      const reimportedCreator4 = importCharacterCard(
        makeCard("  @CREATOR_4  ", "Updated creator 4"),
        Buffer.from("png-4-updated"),
        "png",
        dir,
      );
      const reimportedCreator4Folder = basename(
        characterFolderForId(reimportedCreator4.record.id, dir)!,
      );

      const deletedCreator2 = deleteCharacterTemplateRecord(
        importedByCreator.get("creator_2")!.id,
        dir,
      );

      importCharacterCard(
        makeCard("creator_14", "Initial creator_14"),
        Buffer.from("png-14"),
        "png",
        dir,
      );
      importCharacterCard(
        makeCard("", "Initial empty creator"),
        Buffer.from("png-empty"),
        "png",
        dir,
      );

      const surviving = listCharacterTemplates(dir);
      const folders = surviving.map((t) =>
        basename(characterFolderForId(t.id, dir)!),
      );
      const tuples = surviving
        .map((t) => [
          t.id,
          basename(characterFolderForId(t.id, dir)!),
          t.creator ?? "",
          t.content,
        ])
        .sort((a, b) => a[0].localeCompare(b[0]));

      return {
        initialCreator4,
        initialCreator4Folder,
        reimportedCreator4,
        reimportedCreator4Folder,
        deletedCreator2,
        surviving,
        folders,
        tuples,
      };
    };

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      // Act
      const resA = runBurst(dirA);
      const resB = runBurst(dirB);

      // Assert
      for (const [dir, res] of [
        [dirA, resA],
        [dirB, resB],
      ] as const) {
        expect(res.reimportedCreator4.created).toBe(false);
        expect(res.reimportedCreator4.record.id).toBe(res.initialCreator4.id);
        expect(res.reimportedCreator4Folder).toBe(res.initialCreator4Folder);
        expect(
          getCharacterTemplate(res.reimportedCreator4.record.id, dir)?.content,
        ).toBe("Updated creator 4");
        expect(res.deletedCreator2).toBe(true);
        expect(res.surviving).toHaveLength(19);
        expect(new Set(res.surviving.map((t) => t.id)).size).toBe(19);
        expect(new Set(res.folders).size).toBe(19);
      }

      expect(resA.tuples).toEqual(resB.tuples);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("duplicateCharacterTemplateRecord_ccv2SidecarIsolationTraversalRefsAnd8GenPortraitChain_preservesRealAvatarsOnly", () => {
    // Arrange
    const origPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x11,
    ]);
    const origProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x22,
    ]);
    const customPortraitBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03, 0x33,
    ]);
    const customProfileBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x04, 0x44,
    ]);
    const customProfileWebpBytes = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x57, 0x45, 0x42, 0x50, 0x05, 0x55,
    ]);

    const makeParsed = (name: string, creator: string): ParsedCard => ({
      name,
      description: `${name} card`,
      personality: "",
      scenario: "",
      creator,
      creatorNotes: "Notes",
      tags: ["fantasy"],
      characterVersion: "1.0",
    });

    // Sub-case A: Converted BL "Profile" without custom avatars
    const dirA = makeTempDir("bl-dup-suba-");
    const subAOrig = importCharacterCard(
      makeParsed("Profile", "one"),
      origProfileBytes,
      "png",
      dirA,
    ).record;
    updateCharacterTemplateRecord(
      subAOrig.id,
      convertCardApply({
        template: getCharacterTemplate(subAOrig.id, dirA)!,
        content: "[Species]: Human",
      }),
      dirA,
    );
    removeCharacterImportRecord(subAOrig.id, dirA);

    const dupA = duplicateCharacterTemplateRecord(subAOrig.id, dirA);
    expect(dupA).not.toBeNull();
    expect(dupA!.cardRef).toBeUndefined();
    expect(dupA!.profileImage).toBeUndefined();
    expect(dupA!.customPortrait).toBeUndefined();
    const dupAFolder = characterFolderForId(dupA!.id, dirA)!;
    expect(existsSync(join(dupAFolder, "profile.png"))).toBe(false);
    const dupAPortraitPath = getCharacterAvatarPath(dupA!.id, "portrait", dirA);
    expect(dupAPortraitPath).not.toBeNull();
    expect(basename(dupAPortraitPath!)).toBe("portrait.png");
    expect(readFileSync(dupAPortraitPath!).equals(origProfileBytes)).toBe(true);

    // Sub-case B: Unconverted CCv2 "Profile" + Converted BL "Portrait" with profile.webp
    const dirB = makeTempDir("bl-dup-subb-");
    const subBProfile = importCharacterCard(
      makeParsed("Profile", "two"),
      origProfileBytes,
      "png",
      dirB,
    ).record;
    saveCharacterAvatar(
      subBProfile.id,
      "profile",
      customProfileBytes,
      "png",
      dirB,
    );
    const dupBProfile = duplicateCharacterTemplateRecord(subBProfile.id, dirB);
    expect(dupBProfile).not.toBeNull();
    expect(dupBProfile!.format).toBe("ccv2");
    expect(dupBProfile!.cardRef).toEqual({ file: "profile.png", kind: "png" });
    expect(dupBProfile!.profileImage).toBe("custom-profile.png");
    expect(dupBProfile!.customPortrait).toBeUndefined();
    expect(
      readFileSync(
        getCharacterAvatarPath(dupBProfile!.id, "profile", dirB)!,
      ).equals(customProfileBytes),
    ).toBe(true);
    expect(
      readFileSync(
        getCharacterAvatarPath(dupBProfile!.id, "original", dirB)!,
      ).equals(origProfileBytes),
    ).toBe(true);
    expect(
      readFileSync(
        getCharacterAvatarPath(dupBProfile!.id, "portrait", dirB)!,
      ).equals(origProfileBytes),
    ).toBe(true);

    const subBPortrait = importCharacterCard(
      makeParsed("Portrait", "three"),
      origPortraitBytes,
      "png",
      dirB,
    ).record;
    const savedBPortrait = saveCharacterAvatar(
      subBPortrait.id,
      "profile",
      customProfileWebpBytes,
      "webp",
      dirB,
    );
    expect(savedBPortrait?.profileImage).toBe("profile.webp");
    updateCharacterTemplateRecord(
      subBPortrait.id,
      convertCardApply({
        template: getCharacterTemplate(subBPortrait.id, dirB)!,
        content: "[Species]: Elf",
      }),
      dirB,
    );
    removeCharacterImportRecord(subBPortrait.id, dirB);

    const dupBPortrait = duplicateCharacterTemplateRecord(subBPortrait.id, dirB);
    expect(dupBPortrait).not.toBeNull();
    expect(dupBPortrait!.cardRef).toBeUndefined();
    expect(dupBPortrait!.customPortrait).toBeUndefined();
    expect(dupBPortrait!.profileImage).toBe("profile.webp");
    const dupBPortraitFolder = characterFolderForId(dupBPortrait!.id, dirB)!;
    expect(existsSync(join(dupBPortraitFolder, "portrait.png"))).toBe(true);
    expect(
      readFileSync(
        getCharacterAvatarPath(dupBPortrait!.id, "profile", dirB)!,
      ).equals(customProfileWebpBytes),
    ).toBe(true);
    expect(
      readFileSync(
        getCharacterAvatarPath(dupBPortrait!.id, "portrait", dirB)!,
      ).equals(origPortraitBytes),
    ).toBe(true);

    // Sub-case C: Converted BL from CCv2 JSON "Sage" + traversal avatar refs
    const dirC = makeTempDir("bl-dup-subc-");
    const rawSageJson = Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        data: { name: "Sage", description: "Raw sage" },
      }),
      "utf8",
    );
    const sage = importCharacterCard(
      makeParsed("Sage", "sage-author"),
      rawSageJson,
      "json",
      dirC,
    ).record;
    saveCharacterAvatar(sage.id, "portrait", customPortraitBytes, "png", dirC);
    saveCharacterAvatar(sage.id, "profile", customProfileBytes, "png", dirC);
    updateCharacterTemplateRecord(
      sage.id,
      convertCardApply({
        template: getCharacterTemplate(sage.id, dirC)!,
        content: "[Species]: Sage",
      }),
      dirC,
    );
    removeCharacterImportRecord(sage.id, dirC);

    const dupSage = duplicateCharacterTemplateRecord(sage.id, dirC);
    expect(dupSage).not.toBeNull();
    expect(dupSage!.cardRef).toBeUndefined();
    expect(dupSage!.ccv2Content).toBeUndefined();
    expect(dupSage!.ccv2CreatorNotes).toBeUndefined();
    expect(dupSage!.ccv2Tags).toBeUndefined();
    const dupSageFolder = characterFolderForId(dupSage!.id, dirC)!;
    expect(existsSync(join(dupSageFolder, "sage.card.json"))).toBe(false);
    expect(
      readFileSync(
        getCharacterAvatarPath(dupSage!.id, "portrait", dirC)!,
      ).equals(customPortraitBytes),
    ).toBe(true);
    expect(
      readFileSync(
        getCharacterAvatarPath(dupSage!.id, "profile", dirC)!,
      ).equals(customProfileBytes),
    ).toBe(true);

    const traversalSource = createCharacterTemplateRecord("Traveler", dirC);
    updateCharacterTemplateRecord(
      traversalSource.id,
      {
        customPortrait: "../escape.png",
        profileImage: "nested/evil.png",
      },
      dirC,
    );
    const dupTraversal = duplicateCharacterTemplateRecord(
      traversalSource.id,
      dirC,
    );
    expect(dupTraversal).not.toBeNull();
    expect(dupTraversal!.customPortrait).toBeUndefined();
    expect(dupTraversal!.profileImage).toBeUndefined();
    const dupTraversalFolder = characterFolderForId(dupTraversal!.id, dirC)!;
    expect(
      readdirSync(dupTraversalFolder).filter((f) =>
        /\.(png|jpe?g|webp)$/i.test(f),
      ),
    ).toEqual([]);

    // Sub-case D: 8-generation "Portrait" duplication chain across 64-char slug boundary
    const dirD = makeTempDir("bl-dup-subd-");
    const chainRoot = importCharacterCard(
      makeParsed("Portrait", "chain"),
      origPortraitBytes,
      "png",
      dirD,
    ).record;
    saveCharacterAvatar(
      chainRoot.id,
      "portrait",
      customPortraitBytes,
      "png",
      dirD,
    );
    saveCharacterAvatar(
      chainRoot.id,
      "profile",
      customProfileBytes,
      "png",
      dirD,
    );

    const gens: CharacterTemplate[] = [];
    let currentId = chainRoot.id;
    for (let gen = 1; gen <= 4; gen += 1) {
      const next = duplicateCharacterTemplateRecord(currentId, dirD);
      expect(next).not.toBeNull();
      gens.push(next!);
      currentId = next!.id;
    }

    updateCharacterTemplateRecord(
      gens[3].id,
      convertCardApply({
        template: getCharacterTemplate(gens[3].id, dirD)!,
        content: "[Species]: Gen 4 BL",
      }),
      dirD,
    );
    removeCharacterImportRecord(gens[3].id, dirD);

    for (let gen = 5; gen <= 8; gen += 1) {
      const next = duplicateCharacterTemplateRecord(currentId, dirD);
      expect(next).not.toBeNull();
      gens.push(next!);
      currentId = next!.id;
    }

    const genFolders = gens.map((g) => characterFolderForId(g.id, dirD)!);
    expect(new Set(genFolders).size).toBe(8);
    expect(basename(genFolders[7])).toMatch(/-2$/);

    for (let i = 0; i < 4; i += 1) {
      const g = gens[i];
      const folder = genFolders[i];
      expect(g.format).toBe("ccv2");
      expect(g.cardRef).toEqual({ file: "portrait.png", kind: "png" });
      expect(
        readFileSync(join(folder, "portrait.png")).equals(origPortraitBytes),
      ).toBe(true);
      expect(
        readFileSync(join(folder, "custom-portrait.png")).equals(
          customPortraitBytes,
        ),
      ).toBe(true);
      expect(
        readFileSync(join(folder, "profile.png")).equals(customProfileBytes),
      ).toBe(true);
    }

    for (let i = 4; i < 8; i += 1) {
      const g = gens[i];
      const folder = genFolders[i];
      expect(g.cardRef).toBeUndefined();
      expect(g.customPortrait).toBe("custom-portrait.png");
      expect(g.profileImage).toBe("profile.png");
      expect(existsSync(join(folder, "portrait.png"))).toBe(false);
      expect(
        readFileSync(join(folder, "custom-portrait.png")).equals(
          customPortraitBytes,
        ),
      ).toBe(true);
      expect(
        readFileSync(join(folder, "profile.png")).equals(customProfileBytes),
      ).toBe(true);
    }
  });

  it("saveCharacterTemplateRecord_staleBlJsonAlongsideConvertedJson_cannotRenameFolderWhileUnconvertedStillMoves", () => {
    // Subcase A: Folder contains both stale mira.bl.json (v1, format:"ccv2") and converted mira.json (v2)
    const dirA = makeTempDir("bl-stale-bljson-guard-");
    const parsed: ParsedCard = {
      name: "Mira",
      description: "Original CCv2",
      personality: "",
      scenario: "",
      creator: "tester",
      creatorNotes: "",
      tags: [],
      characterVersion: "1.0",
    };
    const importedA = importCharacterCard(
      parsed,
      Buffer.from("png-bytes"),
      "png",
      dirA,
    ).record;

    // Write a converted v2 BL record at mira.json while leaving stale mira.bl.json on disk
    const convertedV2: CharacterTemplate = {
      ...importedA,
      id: `${importedA.id}_v2`,
      lineageId: importedA.id,
      version: 2,
      format: undefined,
      content: "[Species]: Fox",
    };
    saveCharacterTemplateRecord(convertedV2, dirA);
    expect(existsSync(join(dirA, "mira", "mira.bl.json"))).toBe(true);
    expect(existsSync(join(dirA, "mira", "mira.json"))).toBe(true);

    // Saving the stale v1 .bl.json with a new name must NOT rename mira/ owned by converted v2
    saveCharacterTemplateRecord(
      {
        ...importedA,
        name: "Mira Stale Rename",
        title: "Mira Stale Rename",
      },
      dirA,
    );
    expect(existsSync(join(dirA, "mira"))).toBe(true);
    expect(existsSync(join(dirA, "mira-stale-rename"))).toBe(false);
    expect(basename(characterFolderForId(convertedV2.id, dirA)!)).toBe("mira");

    // Subcase B: Unconverted folder with mira.bl.json + mira.v2.json (no mira.json) still renames cleanly
    const dirB = makeTempDir("bl-unconverted-bljson-rename-");
    const importedB = importCharacterCard(
      parsed,
      Buffer.from("png-bytes"),
      "png",
      dirB,
    ).record;
    writeFileSync(
      join(dirB, "mira", "mira.v2.json"),
      JSON.stringify({
        id: "char_archived_v2",
        name: "Mira",
        version: 2,
        content: "archived",
      }),
      "utf8",
    );
    const renamedB = updateCharacterTemplateRecord(
      importedB.id,
      { name: "Mira Moved" },
      dirB,
    );
    expect(renamedB?.name).toBe("Mira Moved");
    expect(existsSync(join(dirB, "mira"))).toBe(false);
    expect(existsSync(join(dirB, "mira-moved", "mira-moved.bl.json"))).toBe(
      true,
    );
    expect(existsSync(join(dirB, "mira-moved", "mira-moved.v2.json"))).toBe(
      true,
    );
  });
});
