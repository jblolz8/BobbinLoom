import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasCcv2Source } from "../src/engine/characterCards";
import type { CharacterTemplate } from "../src/schemas";
import {
  exportCharacterPackage,
  importCharacterPackage,
  tryExtractBobbinLoomCharacterPackage,
} from "../src/server/characterCards/characterPackage";
import { convertCardApply } from "../src/server/characterCards/convertCard";
import {
  parseCard,
  type ParsedCard,
} from "../src/server/characterCards/parseCard";
import { extractCharaPayload } from "../src/server/characterCards/pngText";
import { loadSharp, transcodeToWebp } from "../src/server/imageTranscode";
import {
  encodePngCharaChunk,
  encodeWebpPersonaChunk,
  exportPersonaPackage,
  extractWebpPersonaChunk,
  importPersonaPackage,
} from "../src/server/personaCards";
import { personaRoutes } from "../src/server/routes/personas";
import {
  characterFolderForId,
  createCharacterTemplateRecord,
  detachCharacterCcv2Source,
  duplicateCharacterTemplateRecord,
  getCharacterAvatarPath,
  importCharacterCard,
  removeCharacterImportRecord,
  restoreCharacterOriginalAvatar,
  saveCharacterAvatar,
  saveCharacterTemplateRecord,
  updateCharacterTemplateRecord,
} from "../src/server/stores/characters";
import {
  createPersonaRecord,
  getPersonaAvatarPath,
  removePersonaPortraitAvatar,
  savePersonaAvatar,
} from "../src/server/stores/personas";
import { crc32, makePng, PNG_SIGNATURE } from "./helpers/pngBuilder";

// Real 1x1 RGBA PNG (IHDR + IDAT + IEND) decodable by sharp.
const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function buildChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeIhdrChunk(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return buildChunk("IHDR", ihdr);
}

function buildCustomPng(customChunks: Buffer[]): Buffer {
  return Buffer.concat([
    PNG_SIGNATURE,
    makeIhdrChunk(),
    ...customChunks,
    buildChunk("IEND", Buffer.alloc(0)),
  ]);
}

function injectChunkBeforeIend(
  pngBytes: Buffer,
  type: string,
  data: Buffer,
): Buffer {
  const iendOffset = pngBytes.length - 12;
  if (
    iendOffset < 8 ||
    pngBytes.toString("ascii", iendOffset + 4, iendOffset + 8) !== "IEND"
  ) {
    throw new Error(
      "Expected PNG buffer to terminate with a 12-byte IEND chunk",
    );
  }
  return Buffer.concat([
    pngBytes.subarray(0, iendOffset),
    buildChunk(type, data),
    pngBytes.subarray(iendOffset),
  ]);
}

function buildItxtData(keyword: string, text: string): Buffer {
  return Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from([0, 0, 0]),
    Buffer.from([0]),
    Buffer.from(text, "utf8"),
  ]);
}

function makeUnpaddedOddWebp(): Buffer {
  const vp8lPayload = Buffer.from([0x2f, 0x01, 0x02, 0x03, 0x04]);
  const buf = Buffer.alloc(12 + 8 + vp8lPayload.length);
  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write("WEBP", 8, 4, "ascii");
  buf.write("VP8L", 12, 4, "ascii");
  buf.writeUInt32LE(vp8lPayload.length, 16);
  vp8lPayload.copy(buf, 20);
  return buf;
}

function makeJsonOfExactByteLength(targetBytes: number): string {
  const skeleton = JSON.stringify({
    spec: "bobbinloom_chara",
    data: { name: "BoundaryHero", content: "" },
  });
  const padNeeded = targetBytes - Buffer.byteLength(skeleton, "utf8");
  if (padNeeded < 0) {
    throw new Error(`Target length ${targetBytes} is smaller than skeleton`);
  }
  const json = JSON.stringify({
    spec: "bobbinloom_chara",
    data: { name: "BoundaryHero", content: "x".repeat(padNeeded) },
  });
  if (Buffer.byteLength(json, "utf8") !== targetBytes) {
    throw new Error(
      `Expected ${targetBytes} UTF-8 bytes, got ${Buffer.byteLength(json, "utf8")}`,
    );
  }
  return json;
}

describe("card codecs and packaging hardening", () => {
  const tempDirs: string[] = [];

  function createTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parseCard_jsonNull_throwsReadableErrorNotTypeError", () => {
    // JSON null must yield the structured Error, never a TypeError from raw.spec
    for (const [fileName, bytes] of [
      ["null.json", Buffer.from("null", "utf8")],
      ["null.png", makePng(Buffer.from("null", "utf8").toString("base64"))],
    ] as const) {
      let caught: unknown;
      try {
        parseCard(fileName, bytes);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toMatch(
        /Card JSON has no `data` object/i,
      );
    }
  });

  it("parseCard_and_extractCharaPayload_malformedJsonPrimitivesAndPngBoundaries", () => {
    // JSON primitives & empty array
    for (const primitiveJson of ["42", '"hello"', "true"]) {
      expect(() =>
        parseCard("primitive.json", Buffer.from(primitiveJson, "utf8")),
      ).toThrow(new Error("Card JSON has no `data` object."));
    }
    expect(() =>
      parseCard("empty-array.json", Buffer.from("[]", "utf8")),
    ).toThrow(new Error("Card has no name."));

    // PNG boundary: truncated 1 byte before end of CRC of tEXt chunk (dataEnd + 3 === buf.length)
    const fullTextPng = makePng("aGVsbG8=", "tEXt");
    const iendOffset = fullTextPng.length - 12;
    expect(fullTextPng.subarray(0, iendOffset).length).toBe(iendOffset);
    expect(extractCharaPayload(fullTextPng.subarray(0, iendOffset))).toBe(
      "aGVsbG8=",
    );
    expect(
      extractCharaPayload(fullTextPng.subarray(0, iendOffset - 1)),
    ).toBeNull();

    // Empty tEXt payload ("chara\0") -> returns ""
    const emptyTextPng = buildCustomPng([
      buildChunk("tEXt", Buffer.from("chara\0", "latin1")),
    ]);
    expect(extractCharaPayload(emptyTextPng)).toBe("");

    // Truncated iTXt chunks
    const truncatedAfterFlag = buildCustomPng([
      buildChunk("iTXt", Buffer.from("chara\0\x00", "latin1")),
    ]);
    const missingLangNul = buildCustomPng([
      buildChunk("iTXt", Buffer.from("chara\0\x00\x00en", "latin1")),
    ]);
    const missingTranslatedNul = buildCustomPng([
      buildChunk(
        "iTXt",
        Buffer.from("chara\0\x00\x00en\0translated", "latin1"),
      ),
    ]);
    expect(extractCharaPayload(truncatedAfterFlag)).toBeNull();
    expect(extractCharaPayload(missingLangNul)).toBeNull();
    expect(extractCharaPayload(missingTranslatedNul)).toBeNull();

    // Raw UTF-8 multi-byte JSON in iTXt
    const rawUtf8Json = JSON.stringify({
      spec: "chara_card_v2",
      data: { name: "Mira — Fox 🦊", description: "Clever" },
    });
    const utf8ItxtPng = makePng(rawUtf8Json, "iTXt");
    expect(extractCharaPayload(utf8ItxtPng)).toBe(rawUtf8Json);
    expect(parseCard("mira.png", utf8ItxtPng).name).toBe("Mira — Fox 🦊");
  });

  it("encodePngCharaChunk_stripsExistingITXtCharaChunkAndSurvivesExportReimport", async () => {
    // Arrange — MINIMAL_PNG with an uncompressed iTXt "chara" chunk carrying base64 CCv2 JSON
    const staleCcv2Base64 = Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        data: { name: "StaleCCv2", description: "Original CCv2" },
      }),
      "utf8",
    ).toString("base64");
    const itxtCcv2Png = injectChunkBeforeIend(
      MINIMAL_PNG,
      "iTXt",
      buildItxtData("chara", staleCcv2Base64),
    );
    const newBlJson = JSON.stringify({
      spec: "bobbinloom_chara",
      specVersion: "1.0",
      data: { name: "ConvertedHero", content: "[Species]: Elf" },
    });

    // Act & Assert — direct codec assertions
    const encoded = encodePngCharaChunk(itxtCcv2Png, newBlJson);
    const extractedPayload = extractCharaPayload(encoded);
    expect(extractedPayload).not.toBeNull();
    expect(
      JSON.parse(Buffer.from(extractedPayload!, "base64").toString("utf8")),
    ).toEqual(JSON.parse(newBlJson));

    const directPackage = tryExtractBobbinLoomCharacterPackage(encoded);
    expect(directPackage).not.toBeNull();
    expect(directPackage!.payload.spec).toBe("bobbinloom_chara");
    expect(directPackage!.payload.data.name).toBe("ConvertedHero");

    // Non-"chara" iTXt chunk must be preserved alongside the new "chara" chunk
    const pngWithComment = injectChunkBeforeIend(
      MINIMAL_PNG,
      "iTXt",
      buildItxtData("comment", "artist note"),
    );
    const encodedWithComment = encodePngCharaChunk(pngWithComment, newBlJson);
    expect(
      encodedWithComment.includes(Buffer.from("comment\0", "latin1")),
    ).toBe(true);
    expect(encodedWithComment.includes(Buffer.from("chara\0", "latin1"))).toBe(
      true,
    );

    // Full import -> convert -> detach -> PNG export -> re-import round-trip
    const srcDir = createTempDir("bl-itxt-src-");
    const dstDir = createTempDir("bl-itxt-dst-");
    const parsed = parseCard("stale.png", itxtCcv2Png);
    const imported = importCharacterCard(parsed, itxtCcv2Png, "png", srcDir);

    const convertedContent = "[Species]: Fox\n[Personality]\n- Clever";
    const applyPatch = convertCardApply({
      template: imported.record,
      content: convertedContent,
    });
    updateCharacterTemplateRecord(
      imported.record.id,
      { ...applyPatch, tags: ["species:fox"] },
      srcDir,
    );
    removeCharacterImportRecord(imported.record.id, srcDir);
    const detached = detachCharacterCcv2Source(imported.record.id, srcDir);

    expect(detached).not.toBeNull();
    expect(hasCcv2Source(detached!)).toBe(false);
    expect(
      getCharacterAvatarPath(detached!.id, "portrait", srcDir),
    ).toBeTruthy();

    const exported = await exportCharacterPackage(
      detached!.id,
      { format: "png" },
      srcDir,
    );
    expect(exported).not.toBeNull();
    expect(exported!.actualFormat).toBe("png");
    expect(
      tryExtractBobbinLoomCharacterPackage(exported!.buffer),
    ).not.toBeNull();

    const reimported = await importCharacterPackage(exported!.buffer, dstDir);
    expect(reimported.record.content).toBe(convertedContent);
    expect(reimported.record.tags).toContain("species:fox");
  });

  it("cardContainers_webpOddChunkPaddingSoak_preservesBytesAndOffsets", () => {
    // Unpadded odd-length RIFF WebP 200-iteration soak
    const oddWebp = makeUnpaddedOddWebp();
    expect(oddWebp.length).toBe(25);
    expect(oddWebp.readUInt32LE(4)).toBe(17);

    let firstCleanWebpBytes: Buffer | null = null;
    for (let i = 0; i < 200; i++) {
      const candidate = {
        spec: "bobbinloom_persona",
        iteration: i,
        marker: "🦊—★",
        pad: "",
      };
      let payload = JSON.stringify(candidate);
      if (Buffer.byteLength(payload, "utf8") % 2 !== i % 2) {
        candidate.pad = "p";
        payload = JSON.stringify(candidate);
      }

      const encoded = encodeWebpPersonaChunk(oddWebp, payload);
      expect(encoded.readUInt32LE(4)).toBe(encoded.length - 8);
      expect(encoded.length % 2).toBe(0);

      const { jsonPayload, cleanWebpBytes } = extractWebpPersonaChunk(encoded);
      expect(jsonPayload).toBe(payload);
      if (firstCleanWebpBytes === null) {
        firstCleanWebpBytes = cleanWebpBytes;
      } else {
        expect(cleanWebpBytes.equals(firstCleanWebpBytes)).toBe(true);
      }
    }
  });

  it("cardContainers_png500AncillaryChunksAnd64KiBSoak_preservesBytesAndOffsets", () => {
    // PNG 500 preceding ancillary chunks + 64 KiB boundary (65534..65537) soak
    const ancillaryChunks: Buffer[] = [];
    for (let i = 0; i < 500; i++) {
      const prefix = `comment_${i}\0`;
      const targetParity = i % 2;
      const valueLen = prefix.length % 2 === targetParity ? 4 : 5;
      ancillaryChunks.push(
        buildChunk(
          "tEXt",
          Buffer.from(`${prefix}${"v".repeat(valueLen)}`, "latin1"),
        ),
      );
    }
    const heavyPng = buildCustomPng(ancillaryChunks);

    for (const targetLen of [65534, 65535, 65536, 65537]) {
      const jsonPayload = makeJsonOfExactByteLength(targetLen);
      const encoded = encodePngCharaChunk(heavyPng, jsonPayload);
      const extractedBase64 = extractCharaPayload(encoded);
      expect(extractedBase64).not.toBeNull();
      const decoded = Buffer.from(extractedBase64!, "base64").toString("utf8");
      expect(decoded).toBe(jsonPayload);
    }

    for (const rawLen of [65535, 65536]) {
      const rawStringOfLen = makeJsonOfExactByteLength(rawLen);
      const itxtPng = makePng(rawStringOfLen, "iTXt");
      expect(extractCharaPayload(itxtPng)).toBe(rawStringOfLen);
    }
  });

  it("characterAndPersonaPackage_profileWithoutPortrait_survivesExportImportRoundTrip", async () => {
    const personasSrc = createTempDir("bl-persona-prof-src-");
    const personasDst = createTempDir("bl-persona-prof-dst-");
    const charsSrc = createTempDir("bl-char-prof-src-");
    const charsDst = createTempDir("bl-char-prof-dst-");

    // Persona path: profile without portrait
    const persona = createPersonaRecord("Rowan", undefined, personasSrc);
    savePersonaAvatar(persona.id, "portrait", MINIMAL_PNG, "png", personasSrc);
    savePersonaAvatar(persona.id, "profile", MINIMAL_PNG, "png", personasSrc);
    removePersonaPortraitAvatar(persona.id, personasSrc);

    expect(
      getPersonaAvatarPath(persona.id, "portrait", personasSrc),
    ).toBeNull();
    expect(
      getPersonaAvatarPath(persona.id, "profile", personasSrc),
    ).not.toBeNull();

    const exportedPersona = await exportPersonaPackage(
      persona.id,
      "webp",
      personasSrc,
    );
    expect(exportedPersona).not.toBeNull();
    expect(exportedPersona!.actualFormat).toBe("json");
    const personaExportJson = JSON.parse(
      exportedPersona!.buffer.toString("utf8"),
    ) as { avatars?: { profileBase64?: unknown } };
    expect(typeof personaExportJson.avatars?.profileBase64).toBe("string");
    expect(
      (personaExportJson.avatars!.profileBase64 as string).length,
    ).toBeGreaterThan(0);

    const importedPersona = await importPersonaPackage(
      exportedPersona!.buffer,
      personasDst,
    );
    expect(importedPersona.profileImage).toBeDefined();
    const importedPersonaProfilePath = getPersonaAvatarPath(
      importedPersona.id,
      "profile",
      personasDst,
    );
    expect(importedPersonaProfilePath).not.toBeNull();
    expect(existsSync(importedPersonaProfilePath!)).toBe(true);

    // Character path: pure BL character with profile without portrait
    const char = createCharacterTemplateRecord("RowanChar", charsSrc);
    saveCharacterAvatar(char.id, "portrait", MINIMAL_PNG, "png", charsSrc);
    saveCharacterAvatar(char.id, "profile", MINIMAL_PNG, "png", charsSrc);
    restoreCharacterOriginalAvatar(char.id, charsSrc);

    expect(getCharacterAvatarPath(char.id, "portrait", charsSrc)).toBeNull();
    expect(getCharacterAvatarPath(char.id, "profile", charsSrc)).not.toBeNull();

    const exportedChar = await exportCharacterPackage(
      char.id,
      { format: "json" },
      charsSrc,
    );
    expect(exportedChar).not.toBeNull();
    expect(exportedChar!.actualFormat).toBe("json");
    const charExportJson = JSON.parse(
      exportedChar!.buffer.toString("utf8"),
    ) as { data?: { avatars?: { profileBase64?: unknown } } };
    expect(typeof charExportJson.data?.avatars?.profileBase64).toBe("string");
    expect(
      (charExportJson.data!.avatars!.profileBase64 as string).length,
    ).toBeGreaterThan(0);

    const importedChar = await importCharacterPackage(
      exportedChar!.buffer,
      charsDst,
    );
    expect(importedChar.record.profileImage).toBeDefined();
    const importedCharProfilePath = getCharacterAvatarPath(
      importedChar.record.id,
      "profile",
      charsDst,
    );
    expect(importedCharProfilePath).not.toBeNull();
    expect(existsSync(importedCharProfilePath!)).toBe(true);
  });

  it("extractCharaPayload_compressedITXt_inflatesValidDeflateAndRejectsInvalidCompression", () => {
    const rawJson = JSON.stringify({
      spec: "chara_card_v2",
      data: { name: "Zlib Fox 🦊", description: "Compressed iTXt payload" },
    });
    const base64Text = Buffer.from(rawJson, "utf8").toString("base64");
    const compressedPayload = deflateSync(Buffer.from(base64Text, "utf8"));

    // Valid compressed iTXt (compressionFlag=1, compressionMethod=0)
    const compressedItxt = buildCustomPng([
      buildChunk(
        "iTXt",
        Buffer.concat([
          Buffer.from("chara\0", "latin1"),
          Buffer.from([1, 0, 0, 0]),
          compressedPayload,
        ]),
      ),
    ]);
    expect(extractCharaPayload(compressedItxt)).toBe(base64Text);
    expect(parseCard("zlib.png", compressedItxt).name).toBe("Zlib Fox 🦊");

    // Corrupt deflate stream with compressionFlag=1 -> returns null
    const corruptDeflateItxt = buildCustomPng([
      buildChunk(
        "iTXt",
        Buffer.concat([
          Buffer.from("chara\0", "latin1"),
          Buffer.from([1, 0, 0, 0]),
          Buffer.from([0xde, 0xad, 0xbe, 0xef]),
        ]),
      ),
    ]);
    expect(extractCharaPayload(corruptDeflateItxt)).toBeNull();

    // Invalid compressionFlag=2 -> returns null
    const badFlagItxt = buildCustomPng([
      buildChunk(
        "iTXt",
        Buffer.concat([
          Buffer.from("chara\0", "latin1"),
          Buffer.from([2, 0, 0, 0]),
          Buffer.from("hello", "utf8"),
        ]),
      ),
    ]);
    expect(extractCharaPayload(badFlagItxt)).toBeNull();

    // Invalid compressionMethod=1 -> returns null
    const badMethodItxt = buildCustomPng([
      buildChunk(
        "iTXt",
        Buffer.concat([
          Buffer.from("chara\0", "latin1"),
          Buffer.from([1, 1, 0, 0]),
          compressedPayload,
        ]),
      ),
    ]);
    expect(extractCharaPayload(badMethodItxt)).toBeNull();
  });

  it("packageImports_rejectWhitespaceNamesAndCrossSpecPersonaUploadsAndAcceptRawJsonITXt", async () => {
    const charsDir = createTempDir("bl-pkg-char-val-");
    const personasDir = createTempDir("bl-pkg-persona-val-");

    // Whitespace-only name rejected on character package import
    const blankCharPkg = Buffer.from(
      JSON.stringify({
        spec: "bobbinloom_chara",
        specVersion: "1.0",
        data: { name: "   ", content: "[Species]: Human" },
      }),
      "utf8",
    );
    await expect(
      importCharacterPackage(blankCharPkg, charsDir),
    ).rejects.toThrow(/missing required character fields/i);

    // Whitespace-only name rejected on persona package import
    const blankPersonaPkg = Buffer.from(
      JSON.stringify({
        spec: "bobbinloom_persona",
        specVersion: "1.0",
        data: { name: "   " },
      }),
      "utf8",
    );
    await expect(
      importPersonaPackage(blankPersonaPkg, personasDir),
    ).rejects.toThrow(/Invalid persona data/i);

    // HTTP POST /api/personas/import rejects character card specs (JSON & PNG) with 400 and creates zero folders
    const app = Fastify();
    await app.register(personaRoutes, { personasDir });
    const wrongSpecPayloads: Array<{ fileName: string; bytes: Buffer }> = [
      {
        fileName: "hero.chara.json",
        bytes: Buffer.from(
          JSON.stringify({
            spec: "bobbinloom_chara",
            specVersion: "1.0",
            data: { name: "Hero", content: "[Species]: Elf" },
          }),
          "utf8",
        ),
      },
      {
        fileName: "ccv2.json",
        bytes: Buffer.from(
          JSON.stringify({
            spec: "chara_card_v2",
            data: { name: "Ccv2Hero", description: "Desc" },
          }),
          "utf8",
        ),
      },
      {
        fileName: "ccv3.png",
        bytes: injectChunkBeforeIend(
          MINIMAL_PNG,
          "iTXt",
          buildItxtData(
            "chara",
            JSON.stringify({
              spec: "chara_card_v3",
              data: { name: "Ccv3Hero", description: "Desc" },
            }),
          ),
        ),
      },
    ];

    for (const sample of wrongSpecPayloads) {
      const res = await app.inject({
        method: "POST",
        url: "/api/personas/import",
        payload: {
          fileName: sample.fileName,
          dataBase64: sample.bytes.toString("base64"),
        },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(readdirSync(personasDir)).toEqual([]);

    // Raw-JSON PNG iTXt persona chunk imports cleanly
    const rawPersonaItxtPng = injectChunkBeforeIend(
      MINIMAL_PNG,
      "iTXt",
      buildItxtData(
        "chara",
        JSON.stringify({
          spec: "bobbinloom_persona",
          specVersion: "1.0",
          data: { name: "  Lina  ", description: "Scout" },
        }),
      ),
    );
    const importedRawItxt = await importPersonaPackage(
      rawPersonaItxtPng,
      personasDir,
    );
    expect(importedRawItxt.name).toBe("Lina");
    expect(importedRawItxt.description).toBe("Scout");
    await app.close();
  });

  it("BUG-166: packageImports_paddingOnlyOrInvalidBase64Avatars_doNotPersistZeroByteAvatarFiles", async () => {
    const charsDir = createTempDir("bl-pkg-char-empty-b64-");
    const personasDir = createTempDir("bl-pkg-persona-empty-b64-");

    for (const badB64 of ["===", "!@#$%"]) {
      const charPkg = Buffer.from(
        JSON.stringify({
          spec: "bobbinloom_chara",
          specVersion: "1.0",
          data: {
            name: `Char_${badB64.length}`,
            content: "[Species]: Human",
            avatars: {
              portraitBase64: badB64,
              profileBase64: badB64,
            },
          },
        }),
        "utf8",
      );
      const importedChar = await importCharacterPackage(charPkg, charsDir);
      expect(importedChar.record.customPortrait).toBeUndefined();
      expect(importedChar.record.profileImage).toBeUndefined();
      expect(
        getCharacterAvatarPath(importedChar.record.id, "portrait", charsDir),
      ).toBeNull();
      expect(
        getCharacterAvatarPath(importedChar.record.id, "profile", charsDir),
      ).toBeNull();
      const charFolder = characterFolderForId(importedChar.record.id, charsDir);
      expect(charFolder).not.toBeNull();
      expect(
        readdirSync(charFolder!).filter((f) => /\.(webp|png|jpg|jpeg)$/i.test(f)),
      ).toEqual([]);

      const personaPkg = Buffer.from(
        JSON.stringify({
          spec: "bobbinloom_persona",
          specVersion: "1.0",
          data: { name: `Persona_${badB64.length}` },
          avatars: {
            portraitBase64: badB64,
            profileBase64: badB64,
          },
        }),
        "utf8",
      );
      const importedPersona = await importPersonaPackage(
        personaPkg,
        personasDir,
      );
      expect(importedPersona.customPortrait).toBeUndefined();
      expect(importedPersona.profileImage).toBeUndefined();
      expect(
        getPersonaAvatarPath(importedPersona.id, "portrait", personasDir),
      ).toBeNull();
      expect(
        getPersonaAvatarPath(importedPersona.id, "profile", personasDir),
      ).toBeNull();
    }
  });

  it("packageImports_zeroByteBase64AvatarsInsidePngAndWebpContainers_preserveOuterPortraitAndSkipProfile", async () => {
    const charsDir = createTempDir("bl-pkg-char-outer-");
    const personasDir = createTempDir("bl-pkg-persona-outer-");
    const { bytes: minimalWebp } = await transcodeToWebp(MINIMAL_PNG, "webp");

    for (const [idx, badB64] of ["", "   \t\n ", "A", "==="].entries()) {
      const charPng = encodePngCharaChunk(
        MINIMAL_PNG,
        JSON.stringify({
          spec: "bobbinloom_chara",
          specVersion: "1.0",
          data: {
            name: `OuterChar_${idx}`,
            content: "[Species]: Human",
            avatars: {
              portraitBase64: badB64,
              profileBase64: badB64,
            },
          },
        }),
      );
      const importedChar = await importCharacterPackage(charPng, charsDir);
      expect(importedChar.record.customPortrait).toBe("portrait.webp");
      expect(importedChar.record.profileImage).toBeUndefined();
      const charPortraitPath = getCharacterAvatarPath(
        importedChar.record.id,
        "portrait",
        charsDir,
      );
      expect(charPortraitPath).not.toBeNull();
      expect(statSync(charPortraitPath!).size).toBeGreaterThan(0);
      expect(
        readFileSync(charPortraitPath!).subarray(0, 4).toString("ascii"),
      ).toBe("RIFF");
      const charFolder = characterFolderForId(importedChar.record.id, charsDir);
      expect(charFolder).not.toBeNull();
      const charFiles = readdirSync(charFolder!);
      expect(charFiles.some((f) => /^profile\./i.test(f))).toBe(false);
      expect(
        charFiles.some(
          (f) =>
            /\.(webp|png|jpe?g)$/i.test(f) &&
            statSync(join(charFolder!, f)).size === 0,
        ),
      ).toBe(false);

      const personaContainers = [
        encodePngCharaChunk(
          MINIMAL_PNG,
          JSON.stringify({
            spec: "bobbinloom_persona",
            specVersion: "1.0",
            data: { name: `OuterPersonaPng_${idx}` },
            avatars: {
              portraitBase64: badB64,
              profileBase64: badB64,
            },
          }),
        ),
        encodeWebpPersonaChunk(
          minimalWebp,
          JSON.stringify({
            spec: "bobbinloom_persona",
            specVersion: "1.0",
            data: { name: `OuterPersonaWebp_${idx}` },
            avatars: {
              portraitBase64: badB64,
              profileBase64: badB64,
            },
          }),
        ),
      ];

      for (const personaBytes of personaContainers) {
        const persona = await importPersonaPackage(personaBytes, personasDir);
        expect(persona.customPortrait).toBe("portrait.webp");
        expect(persona.profileImage).toBeUndefined();
        const portraitPath = getPersonaAvatarPath(
          persona.id,
          "portrait",
          personasDir,
        );
        expect(portraitPath).not.toBeNull();
        expect(statSync(portraitPath!).size).toBeGreaterThan(0);
        expect(
          readFileSync(portraitPath!).subarray(0, 4).toString("ascii"),
        ).toBe("RIFF");
        expect(getPersonaAvatarPath(persona.id, "profile", personasDir)).toBe(
          portraitPath,
        );
        const personaFolder = dirname(portraitPath!);
        const personaFiles = readdirSync(personaFolder);
        expect(personaFiles.some((f) => /^profile\./i.test(f))).toBe(false);
        expect(
          personaFiles.some(
            (f) =>
              /\.(webp|png|jpe?g)$/i.test(f) &&
              statSync(join(personaFolder, f)).size === 0,
          ),
        ).toBe(false);
      }
    }
  });

  it("BUG-167: importCharacterPackage_zeroByteCcv2OriginalCardBase64_ignoresEmptySidecarAndPreservesOuterContainerPortrait", async () => {
    const charsDir = createTempDir("bl-pkg-ccv2-empty-sidecar-");

    // Case A: JSON package with empty-decoding originalCardBase64 ("===")
    const jsonPkg = Buffer.from(
      JSON.stringify({
        spec: "bobbinloom_chara",
        specVersion: "1.0",
        data: {
          name: "JsonEmptySidecar",
          content: "[Species]: Human",
          ccv2Source: {
            ccv2Content: "Old",
            originalCardKind: "json",
            originalCardBase64: "===",
          },
        },
      }),
      "utf8",
    );
    const importedJson = await importCharacterPackage(jsonPkg, charsDir);
    expect(importedJson.record.cardRef).toBeUndefined();
    const jsonFolder = characterFolderForId(importedJson.record.id, charsDir);
    expect(jsonFolder).not.toBeNull();
    const jsonFiles = readdirSync(jsonFolder!);
    expect(jsonFiles.some((f) => f.endsWith(".card.json"))).toBe(false);
    expect(
      jsonFiles.some((f) => statSync(join(jsonFolder!, f)).size === 0),
    ).toBe(false);

    // Case B: PNG container with hasCustomPortrait: false and whitespace originalCardBase64
    const pngPkg = encodePngCharaChunk(
      MINIMAL_PNG,
      JSON.stringify({
        spec: "bobbinloom_chara",
        specVersion: "1.0",
        data: {
          name: "PngEmptySidecar",
          content: "[Species]: Human",
          ccv2Source: {
            ccv2Content: "Old",
            hasCustomPortrait: false,
            originalCardKind: "png",
            originalCardBase64: "   \n ",
          },
        },
      }),
    );
    const importedPng = await importCharacterPackage(pngPkg, charsDir);
    expect(importedPng.record.cardRef).toBeUndefined();
    const pngFolder = characterFolderForId(importedPng.record.id, charsDir);
    expect(pngFolder).not.toBeNull();
    const pngFiles = readdirSync(pngFolder!);
    expect(pngFiles.some((f) => statSync(join(pngFolder!, f)).size === 0)).toBe(
      false,
    );
    const portraitPath = getCharacterAvatarPath(
      importedPng.record.id,
      "portrait",
      charsDir,
    );
    expect(portraitPath).not.toBeNull();
    expect(basename(portraitPath!)).toBe("portrait.webp");
    expect(statSync(portraitPath!).size).toBeGreaterThan(0);
  });

  it("characterPackaging_ccv2PortraitMultiVersionRenameAndWebpFamilyRoundTrip_preservesLineageAndRestoreOriginal", async () => {
    const srcDir = createTempDir("bl-pkg-portrait-src-");
    const dstDir1 = createTempDir("bl-pkg-portrait-dst1-");
    const dstDir2 = createTempDir("bl-pkg-portrait-dst2-");

    const sharp = loadSharp();
    const makeSolidPng = (r: number, g: number, b: number) =>
      sharp({
        create: {
          width: 1,
          height: 1,
          channels: 4,
          background: { r, g, b, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

    const baseOrigPng = await makeSolidPng(220, 40, 40);
    const origPng = encodePngCharaChunk(
      baseOrigPng,
      JSON.stringify({
        spec: "chara_card_v2",
        specVersion: "2.0",
        data: {
          name: "Portrait",
          description: "Original CCv2 portrait card",
          personality: "Calm",
          scenario: "Studio",
          creator: "Alice",
          creator_notes: "Initial card",
          tags: ["artist"],
          character_version: "1.0",
        },
      }),
    );
    const customPng = await makeSolidPng(40, 220, 40);
    const profilePng = await makeSolidPng(40, 40, 220);

    // 1. Import CCv2 PNG card "Portrait" and save custom portrait + profile
    const parsed: ParsedCard = parseCard("portrait.png", origPng);
    const importedCard = importCharacterCard(parsed, origPng, "png", srcDir);
    const withCustomPortrait = saveCharacterAvatar(
      importedCard.record.id,
      "portrait",
      customPng,
      "png",
      srcDir,
    );
    expect(withCustomPortrait?.customPortrait).toBe("custom-portrait.png");
    const withProfile = saveCharacterAvatar(
      importedCard.record.id,
      "profile",
      profilePng,
      "png",
      srcDir,
    );
    expect(withProfile?.profileImage).toBe("profile.png");

    // 2. Convert to BL, save v2 with new title, attempt archived v1 title edit
    const applyPatch = convertCardApply({
      template: withProfile!,
      content: "[Species]: Human\n[Body]\nSlender",
    });
    const v1 = updateCharacterTemplateRecord(
      importedCard.record.id,
      applyPatch,
      srcDir,
    )!;
    removeCharacterImportRecord(importedCard.record.id, srcDir);

    const v2 = saveCharacterTemplateRecord(
      {
        ...v1,
        id: `${v1.id}_v2`,
        lineageId: v1.id,
        version: 2,
        title: "Portrait Prime",
      },
      srcDir,
    );
    saveCharacterTemplateRecord({ ...v1, title: "Archived V1 Rogue" }, srcDir);
    expect(basename(characterFolderForId(v2.id, srcDir)!)).toBe(
      "portrait-prime",
    );

    // 3. Duplicate v2 -> child inherits custom portrait/profile without cardRef
    const child = duplicateCharacterTemplateRecord(v2.id, srcDir);
    expect(child).not.toBeNull();
    expect(child!.cardRef).toBeUndefined();
    expect(child!.parentId).toBe(v2.id);
    expect(child!.customPortrait).toBe("custom-portrait.png");
    expect(child!.profileImage).toBe("profile.png");

    // 4. Export v2 as WebP with CCv2 + family and import into dstDir1
    const exportedWebp = await exportCharacterPackage(
      v2.id,
      { format: "webp", includeCcv2: true, includeFamily: true },
      srcDir,
    );
    expect(exportedWebp).not.toBeNull();
    expect(exportedWebp!.actualFormat).toBe("webp");

    const imported1 = await importCharacterPackage(
      exportedWebp!.buffer,
      dstDir1,
    );
    expect(imported1.records).toHaveLength(2);
    const [importedParent, importedChild] = imported1.records;
    expect(importedChild.parentId).toBe(importedParent.id);
    expect(importedParent.cardRef?.kind).toBe("png");
    const origPath1 = getCharacterAvatarPath(
      importedParent.id,
      "original",
      dstDir1,
    );
    expect(origPath1).not.toBeNull();
    expect(readFileSync(origPath1!).equals(origPng)).toBe(true);

    for (const member of [importedParent, importedChild]) {
      const pPortrait = getCharacterAvatarPath(member.id, "portrait", dstDir1);
      const pProfile = getCharacterAvatarPath(member.id, "profile", dstDir1);
      expect(pPortrait).not.toBeNull();
      expect(pProfile).not.toBeNull();
      expect(pProfile).not.toBe(pPortrait);
      expect(pPortrait!.endsWith(".webp")).toBe(true);
      expect(pProfile!.endsWith(".webp")).toBe(true);
      expect(statSync(pPortrait!).size).toBeGreaterThan(0);
      expect(statSync(pProfile!).size).toBeGreaterThan(0);
    }

    // 5. Restore original avatar on importedParent; child keeps custom portrait + profile
    const restoredParent = restoreCharacterOriginalAvatar(
      importedParent.id,
      dstDir1,
    );
    expect(restoredParent?.customPortrait).toBeUndefined();
    const restoredPortraitPath = getCharacterAvatarPath(
      importedParent.id,
      "portrait",
      dstDir1,
    );
    expect(restoredPortraitPath).toBe(origPath1);
    expect(readFileSync(restoredPortraitPath!).equals(origPng)).toBe(true);

    const childPortraitAfterRestore = getCharacterAvatarPath(
      importedChild.id,
      "portrait",
      dstDir1,
    );
    const childProfileAfterRestore = getCharacterAvatarPath(
      importedChild.id,
      "profile",
      dstDir1,
    );
    expect(childPortraitAfterRestore).not.toBeNull();
    expect(childProfileAfterRestore).not.toBeNull();
    expect(childProfileAfterRestore).not.toBe(childPortraitAfterRestore);
    expect(
      readFileSync(childPortraitAfterRestore!).subarray(0, 4).toString("ascii"),
    ).toBe("RIFF");
    expect(
      readFileSync(childProfileAfterRestore!).subarray(0, 4).toString("ascii"),
    ).toBe("RIFF");

    // 6. Re-export importedParent as JSON with CCv2 + family and import into dstDir2
    const reexportedJson = await exportCharacterPackage(
      importedParent.id,
      { format: "json", includeCcv2: true, includeFamily: true },
      dstDir1,
    );
    expect(reexportedJson).not.toBeNull();
    expect(reexportedJson!.actualFormat).toBe("json");

    const imported2 = await importCharacterPackage(
      reexportedJson!.buffer,
      dstDir2,
    );
    expect(imported2.records).toHaveLength(2);
    const [importedParent2, importedChild2] = imported2.records;
    expect(importedParent2.customPortrait).toBeUndefined();
    const parent2PortraitPath = getCharacterAvatarPath(
      importedParent2.id,
      "portrait",
      dstDir2,
    );
    const parent2OriginalPath = getCharacterAvatarPath(
      importedParent2.id,
      "original",
      dstDir2,
    );
    expect(parent2PortraitPath).not.toBeNull();
    expect(parent2PortraitPath).toBe(parent2OriginalPath);
    expect(readFileSync(parent2PortraitPath!).equals(origPng)).toBe(true);

    expect(importedChild2.parentId).toBe(importedParent2.id);
    const child2PortraitPath = getCharacterAvatarPath(
      importedChild2.id,
      "portrait",
      dstDir2,
    );
    const child2ProfilePath = getCharacterAvatarPath(
      importedChild2.id,
      "profile",
      dstDir2,
    );
    expect(child2PortraitPath).not.toBeNull();
    expect(child2ProfilePath).not.toBeNull();
    expect(child2ProfilePath).not.toBe(child2PortraitPath);
    expect(statSync(child2PortraitPath!).size).toBeGreaterThan(0);
    expect(statSync(child2ProfilePath!).size).toBeGreaterThan(0);
  });

  it("importCharacterPackage_shuffled12CardFamilyDagWithIdCollisionsAndInvalidBase64_relinksDeterministically", async () => {
    const dstDir = createTempDir("bl-pkg-12dag-");

    const makeSeed = (id: string, name: string): CharacterTemplate => ({
      id,
      name,
      version: 1,
      content: "[Species]: Human",
      summary: "",
      startingClothing: [],
      spec: "bobbinloom_chara",
      specVersion: "1.0",
      tags: [],
      extensions: {},
    });
    saveCharacterTemplateRecord(
      makeSeed("char_1700000000000", "SeedCollisionZero"),
      dstDir,
    );
    saveCharacterTemplateRecord(
      makeSeed("char_1700000000001", "SeedCollisionOne"),
      dstDir,
    );

    const validPngB64 = MINIMAL_PNG.toString("base64");
    const expectedParentByName: Record<string, string | undefined> = {
      node_0: undefined,
      node_1: "node_0",
      node_2: "node_0",
      node_3: "node_0",
      node_4: "node_1",
      node_5: "node_1",
      node_6: "node_1",
      node_7: "node_1",
      node_8: "node_2",
      node_9: "node_2",
      node_10: "node_2",
      node_11: "node_2",
    };

    const invalidAvatarsByNode: Record<
      string,
      { portraitBase64: string; profileBase64: string }
    > = {
      node_1: { portraitBase64: "===", profileBase64: "===" },
      node_4: { portraitBase64: "   ", profileBase64: "   " },
      node_8: { portraitBase64: "!@#$", profileBase64: "!@#$" },
      node_11: { portraitBase64: "===", profileBase64: "!@#$" },
    };

    const makeNodeEntry = (name: string) => {
      const parentSourceId = expectedParentByName[name];
      const avatars =
        name === "node_0" || name === "node_5"
          ? { portraitBase64: validPngB64, profileBase64: validPngB64 }
          : invalidAvatarsByNode[name];
      return {
        sourceId: name,
        ...(parentSourceId ? { parentSourceId } : {}),
        name,
        content: `[Species]: Human\n[Notes]\n${name}`,
        ...(avatars ? { avatars } : {}),
      };
    };

    const familyCards = Array.from({ length: 11 }, (_, i) =>
      makeNodeEntry(`node_${i + 1}`),
    );
    const mulberry32 = (seed: number) => {
      let t = seed >>> 0;
      return () => {
        t = (t + 0x6d2b79f5) | 0;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
      };
    };
    const rng = mulberry32(0x165166);
    for (let i = familyCards.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [familyCards[i], familyCards[j]] = [familyCards[j], familyCards[i]];
    }

    const pkg = {
      spec: "bobbinloom_chara",
      specVersion: "1.0",
      data: makeNodeEntry("node_0"),
      familyCards,
    };

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    let imported: Awaited<ReturnType<typeof importCharacterPackage>>;
    try {
      imported = await importCharacterPackage(
        Buffer.from(JSON.stringify(pkg), "utf8"),
        dstDir,
      );
    } finally {
      nowSpy.mockRestore();
    }

    expect(imported.records).toHaveLength(12);
    const actualIds = imported.records.map((r) => r.id);
    expect(new Set(actualIds).size).toBe(12);
    expect(actualIds).toEqual(
      Array.from({ length: 12 }, (_, i) => `char_${1_700_000_000_002 + i}`),
    );

    const byId = new Map(imported.records.map((r) => [r.id, r]));
    const byName = new Map(imported.records.map((r) => [r.name, r]));
    const actualParentByName: Record<string, string | undefined> = {};
    for (const rec of imported.records) {
      actualParentByName[rec.name] = rec.parentId
        ? byId.get(rec.parentId)?.name
        : undefined;
    }
    expect(actualParentByName).toEqual(expectedParentByName);

    for (const validName of ["node_0", "node_5"]) {
      const rec = byName.get(validName)!;
      const portraitPath = getCharacterAvatarPath(rec.id, "portrait", dstDir);
      const profilePath = getCharacterAvatarPath(rec.id, "profile", dstDir);
      expect(portraitPath).not.toBeNull();
      expect(profilePath).not.toBeNull();
      expect(profilePath).not.toBe(portraitPath);
      expect(portraitPath!.endsWith(".webp")).toBe(true);
      expect(profilePath!.endsWith(".webp")).toBe(true);
      expect(statSync(portraitPath!).size).toBeGreaterThan(0);
      expect(statSync(profilePath!).size).toBeGreaterThan(0);
    }

    for (const invalidName of ["node_1", "node_4", "node_8", "node_11"]) {
      const rec = byName.get(invalidName)!;
      expect(rec.customPortrait).toBeUndefined();
      expect(rec.profileImage).toBeUndefined();
      const folder = characterFolderForId(rec.id, dstDir);
      expect(folder).not.toBeNull();
      expect(
        readdirSync(folder!).filter((f) => /\.(webp|png|jpe?g)$/i.test(f)),
      ).toEqual([]);
    }
  });

  it("importCharacterPackage_multiCardWebpAndPngPackWithInvalidBase64_skipsZeroByteAndCollageFallback", async () => {
    const pngDst = createTempDir("bl-multicard-png-badb64-");
    const webpDst = createTempDir("bl-multicard-webp-badb64-");

    const packPayloadJson = JSON.stringify({
      spec: "bobbinloom_chara",
      specVersion: "1.0",
      data: {
        sourceId: "src_primary",
        name: "PrimaryCard",
        content: "[Species]: Human",
        avatars: { portraitBase64: "===", profileBase64: "   " },
      },
      familyCards: [
        {
          sourceId: "src_child",
          parentSourceId: "src_primary",
          name: "ChildCard",
          content: "[Species]: Elf",
          avatars: { portraitBase64: "   ", profileBase64: "===" },
        },
      ],
    });

    const pngPack = encodePngCharaChunk(MINIMAL_PNG, packPayloadJson);
    const sharp = loadSharp();
    const validWebp = await sharp(MINIMAL_PNG).webp({ quality: 90 }).toBuffer();
    const webpPack = encodeWebpPersonaChunk(validWebp, packPayloadJson);

    for (const [packBytes, dstDir] of [
      [pngPack, pngDst],
      [webpPack, webpDst],
    ] as const) {
      const imported = await importCharacterPackage(packBytes, dstDir);
      expect(imported.records).toHaveLength(2);
      for (const rec of imported.records) {
        expect(rec.customPortrait).toBeUndefined();
        expect(rec.profileImage).toBeUndefined();
        expect(getCharacterAvatarPath(rec.id, "portrait", dstDir)).toBeNull();
        expect(getCharacterAvatarPath(rec.id, "profile", dstDir)).toBeNull();
        const folder = characterFolderForId(rec.id, dstDir);
        expect(folder).not.toBeNull();
        const files = readdirSync(folder!);
        expect(files.filter((f) => /\.(webp|png|jpe?g)$/i.test(f))).toEqual([]);
        expect(files.some((f) => statSync(join(folder!, f)).size === 0)).toBe(
          false,
        );
      }
    }
  });
});
