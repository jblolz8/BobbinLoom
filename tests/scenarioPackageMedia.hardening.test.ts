import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { foldCcv2ToScenarioContent } from "../src/engine/scenarioCards";
import { LorebookFileSchema } from "../src/schemas";
import {
  encodeWebpBlomChunk,
  extractWebpBlomChunk,
  isWebpBuffer,
} from "../src/server/cards/cardMedia";
import {
  encodePngCharaChunk,
  extractCharaPayload,
  PNG_SIG,
  parseCharaJsonPayload,
  stripPngCharaChunks,
} from "../src/server/characterCards/pngText";
import { crc32 } from "../src/server/playthroughArchive/zip";
import {
  exportScenarioPackage,
  importScenarioPackage,
} from "../src/server/scenarioCards/scenarioPackage";
import {
  createScenario,
  readScenarioCover,
  saveLorebook,
  saveScenarioCover,
} from "../src/server/store";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeWebpChunk(fourCC: string, data: Buffer, padOdd = true): Buffer {
  const header = Buffer.alloc(8);
  header.write(fourCC, 0, 4, "ascii");
  header.writeUInt32LE(data.length, 4);
  const pad = padOdd && data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([header, data, pad]);
}

function makeWebpFromChunks(chunks: Buffer[]): Buffer {
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, 4, "ascii");
  return Buffer.concat([header, body]);
}

function makeMinimalWebp(): Buffer {
  return makeWebpFromChunks([
    makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
  ]);
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeHeaderOnlyPng(customChunks: Buffer[]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    PNG_SIG,
    makePngChunk("IHDR", ihdr),
    ...customChunks,
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makePngTextChunk(keyword: string, text: string): Buffer {
  return makePngChunk(
    "tEXt",
    Buffer.concat([
      Buffer.from(`${keyword}\0`, "latin1"),
      Buffer.from(text, "latin1"),
    ]),
  );
}

function makePngItxtChunk(
  keyword: string,
  text: string,
  compressed: boolean,
): Buffer {
  const rawBytes = Buffer.from(text, "utf8");
  const body = compressed ? deflateSync(rawBytes) : rawBytes;
  return makePngChunk(
    "iTXt",
    Buffer.concat([
      Buffer.from(`${keyword}\0`, "latin1"),
      Buffer.from([compressed ? 1 : 0, 0]),
      Buffer.from([0, 0]), // empty lang + translated keyword
      body,
    ]),
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Scenario package & card media hardening", () => {
  it("BUG-201: exportAndImportScenarioPackage_NativeJsonPngWebpRoundTrip_PreservesFieldsSpecVersionRawCcv2TagsAndStripsCoverMeta", async () => {
    // Arrange
    const root = makeTempDir("bl-scen-rt-");
    const dirs1 = {
      scenariosDir: join(root, "scenarios1"),
      lorebooksDir: join(root, "lorebooks"),
    };
    const dirs2 = {
      scenariosDir: join(root, "scenarios2"),
      lorebooksDir: dirs1.lorebooksDir,
    };
    const dirs3 = {
      scenariosDir: join(root, "scenarios3"),
      lorebooksDir: dirs1.lorebooksDir,
    };
    const dirs4 = {
      scenariosDir: join(root, "scenarios4"),
      lorebooksDir: dirs1.lorebooksDir,
    };

    const rawCcv2Tags = ["Role Reversal", "Academy", "role reversal"];
    const cardInput = {
      name: "Glass Citadel",
      summary: "Floating bastion",
      content: "Crystal arches hum above the sea.",
      tags: ["Setting: Sky City", "noir"],
      creator: "@WorldBuilder",
      creatorNotes: "  Keep spacing intact  ",
      spec: "bobbinloom_scenario" as const,
      specVersion: "1.1",
      cardVersion: "2.4",
      firstMes: "Dawn breaks over {{char}}.",
      alternateGreetings: ["Storms lash {{char}}."],
      linkedLorebookIds: ["lb_citadel"],
      ccv2Content: "",
      ccv2Scenario: "Orig scenario",
      ccv2Personality: "Orig personality",
      ccv2MesExample: "<START>\n{{user}}: hi",
      ccv2CreatorNotes: "Orig notes",
      ccv2Tags: rawCcv2Tags,
    };

    const created = createScenario(cardInput, dirs1.scenariosDir);
    await saveScenarioCover(
      created.id,
      makeMinimalWebp(),
      "webp",
      dirs1.scenariosDir,
    );

    // Act & Assert — Round-trip 1: JSON
    const exp1 = await exportScenarioPackage(
      created.id,
      { format: "json" },
      dirs1,
    );
    expect(exp1).not.toBeNull();
    expect(exp1!.actualFormat).toBe("json");
    const exp1Parsed = JSON.parse(exp1!.buffer.toString("utf8")) as {
      coverBase64?: string;
    };
    expect(exp1Parsed.coverBase64).toBeTruthy();

    const reJson = await importScenarioPackage(
      exp1!.fileName,
      exp1!.buffer,
      dirs2,
    );
    expect(reJson.created).toBe(true);
    expect(reJson.record.id).not.toBe(created.id);
    expect(reJson.record.name).toBe("Glass Citadel");
    expect(reJson.record.summary).toBe("Floating bastion");
    expect(reJson.record.content).toBe("Crystal arches hum above the sea.");
    expect(reJson.record.tags).toEqual(created.tags);
    expect(reJson.record.creator).toBe(created.creator);
    expect(reJson.record.creatorNotes).toBe("  Keep spacing intact  ");
    expect(reJson.record.cardVersion).toBe("2.4");
    expect(reJson.record.firstMes).toBe("Dawn breaks over {{char}}.");
    expect(reJson.record.alternateGreetings).toEqual(["Storms lash {{char}}."]);
    expect(reJson.record.linkedLorebookIds).toEqual(["lb_citadel"]);
    expect(reJson.record.ccv2Content).toBe("");
    expect(reJson.record.ccv2Scenario).toBe("Orig scenario");
    expect(reJson.record.ccv2Personality).toBe("Orig personality");
    expect(reJson.record.ccv2MesExample).toBe("<START>\n{{user}}: hi");
    expect(reJson.record.ccv2CreatorNotes).toBe("Orig notes");
    expect(reJson.record.specVersion).toBe("1.1");
    expect(reJson.record.ccv2Tags).toEqual(rawCcv2Tags);

    const exp2 = await exportScenarioPackage(
      reJson.record.id,
      { format: "json" },
      dirs2,
    );
    expect(exp2).not.toBeNull();
    expect(exp1!.buffer.equals(exp2!.buffer)).toBe(true);

    // Act & Assert — Round-trip 2: WebP
    const expWebp = await exportScenarioPackage(
      created.id,
      { format: "webp" },
      dirs1,
    );
    expect(expWebp).not.toBeNull();
    expect(expWebp!.actualFormat).toBe("webp");

    const reWebp = await importScenarioPackage(
      expWebp!.fileName,
      expWebp!.buffer,
      dirs3,
    );
    expect(reWebp.created).toBe(true);
    expect(reWebp.record.id).not.toBe(created.id);
    expect(reWebp.record.specVersion).toBe("1.1");
    expect(reWebp.record.ccv2Tags).toEqual(rawCcv2Tags);
    const webpCover = readScenarioCover(reWebp.record.id, dirs3.scenariosDir);
    expect(webpCover).not.toBeNull();
    expect(extractWebpBlomChunk(webpCover!.bytes).jsonPayload).toBeNull();

    // Act & Assert — Round-trip 3: PNG
    const pngCard = createScenario(cardInput, dirs1.scenariosDir);
    await saveScenarioCover(pngCard.id, MINIMAL_PNG, "png", dirs1.scenariosDir);

    const expPng = await exportScenarioPackage(
      pngCard.id,
      { format: "png" },
      dirs1,
    );
    expect(expPng).not.toBeNull();
    expect(expPng!.actualFormat).toBe("png");

    const rePng = await importScenarioPackage(
      expPng!.fileName,
      expPng!.buffer,
      dirs4,
    );
    expect(rePng.created).toBe(true);
    expect(rePng.record.id).not.toBe(pngCard.id);
    expect(rePng.record.name).toBe("Glass Citadel");
    expect(rePng.record.summary).toBe("Floating bastion");
    expect(rePng.record.content).toBe("Crystal arches hum above the sea.");
    expect(rePng.record.tags).toEqual(pngCard.tags);
    expect(rePng.record.creator).toBe(pngCard.creator);
    expect(rePng.record.creatorNotes).toBe("  Keep spacing intact  ");
    expect(rePng.record.cardVersion).toBe("2.4");
    expect(rePng.record.firstMes).toBe("Dawn breaks over {{char}}.");
    expect(rePng.record.alternateGreetings).toEqual(["Storms lash {{char}}."]);
    expect(rePng.record.linkedLorebookIds).toEqual(["lb_citadel"]);
    expect(rePng.record.ccv2Content).toBe("");
    expect(rePng.record.ccv2Scenario).toBe("Orig scenario");
    expect(rePng.record.ccv2Personality).toBe("Orig personality");
    expect(rePng.record.ccv2MesExample).toBe("<START>\n{{user}}: hi");
    expect(rePng.record.ccv2CreatorNotes).toBe("Orig notes");
    expect(rePng.record.specVersion).toBe("1.1");
    expect(rePng.record.ccv2Tags).toEqual(rawCcv2Tags);
    const pngCover = readScenarioCover(rePng.record.id, dirs4.scenariosDir);
    expect(pngCover).not.toBeNull();
    expect(extractCharaPayload(pngCover!.bytes)).toBeNull();
  });

  it("exportScenarioPackage_Ccv2IncludeLorebooksFalse_OmitsCharacterBookAndExcludesPromptSecrets", async () => {
    // Arrange
    const root = makeTempDir("bl-scen-nolb-");
    const scenariosDir = join(root, "scenarios");
    const lorebooksDir = join(root, "lorebooks");
    const dirs = { scenariosDir, lorebooksDir };

    const lorebook = LorebookFileSchema.parse({
      name: "Citadel Almanac",
      entries: {
        "1": {
          uid: 1,
          key: ["citadel"],
          content: "Sky spires rest upon ley anchors.",
          comment: "Anchor Lore",
          disable: false,
        },
      },
    });
    saveLorebook("lb_test_1", lorebook, lorebooksDir);

    const card = createScenario(
      {
        name: "Excluded Lore World",
        content: "A windswept archipelago.",
        tags: ["fantasy"],
        linkedLorebookIds: ["lb_test_1"],
        ccv2Scenario: "Arrival at harbor.",
        ccv2Personality: "Brisk and mysterious.",
      },
      scenariosDir,
    );
    await saveScenarioCover(card.id, MINIMAL_PNG, "png", scenariosDir);

    // Act
    const jsonExport = await exportScenarioPackage(
      card.id,
      { format: "ccv2-json", includeLorebooks: false },
      dirs,
    );
    const pngExport = await exportScenarioPackage(
      card.id,
      { format: "ccv2-png", includeLorebooks: false },
      dirs,
    );

    // Assert
    expect(jsonExport).not.toBeNull();
    expect(pngExport).not.toBeNull();
    expect(jsonExport!.actualFormat).toBe("ccv2-json");
    expect(pngExport!.actualFormat).toBe("ccv2-png");

    type Ccv2Shape = {
      spec: string;
      data: {
        character_book?: unknown;
        system_prompt: string;
        post_history_instructions: string;
      };
    };

    const parsedJson = JSON.parse(
      jsonExport!.buffer.toString("utf8"),
    ) as Ccv2Shape;
    const pngPayload = extractCharaPayload(pngExport!.buffer);
    expect(pngPayload).not.toBeNull();
    const parsedPng = parseCharaJsonPayload(pngPayload!) as Ccv2Shape;

    for (const parsed of [parsedJson, parsedPng]) {
      expect(parsed.spec).toBe("chara_card_v2");
      expect(parsed.data.character_book).toBeUndefined();
      expect(parsed.data.system_prompt).toBe("");
      expect(parsed.data.post_history_instructions).toBe("");
    }
  });

  it("cardMediaAndScenarioPackage_MalformedOddTruncatedDuplicateAndCompressedPayloads_FailsSafelyAndStripsSecrets", async () => {
    // Arrange
    const root = makeTempDir("bl-scen-adv-");
    const dirs = {
      scenariosDir: join(root, "scenarios"),
      lorebooksDir: join(root, "lorebooks"),
    };

    // Case 1: truncated RIFF/WebP header & truncated BLOM chunk
    const truncatedHeader = Buffer.from("RIFF\x03\x00\x00\x00WEB", "latin1");
    expect(truncatedHeader.length).toBe(11);
    expect(isWebpBuffer(truncatedHeader)).toBe(false);

    const truncBlomHeader = Buffer.alloc(12 + 8);
    truncBlomHeader.write("RIFF", 0, 4, "ascii");
    truncBlomHeader.writeUInt32LE(20, 4);
    truncBlomHeader.write("WEBP", 8, 4, "ascii");
    truncBlomHeader.write("BLOM", 12, 4, "ascii");
    truncBlomHeader.writeUInt32LE(64, 16);
    const truncBlom = Buffer.concat([truncBlomHeader, Buffer.alloc(8, 0x41)]);

    const truncResult = extractWebpBlomChunk(truncBlom);
    expect(truncResult.jsonPayload).toBeNull();
    expect(truncResult.cleanWebpBytes).toEqual(
      Buffer.from("RIFF\x04\x00\x00\x00WEBP", "latin1"),
    );
    await expect(
      importScenarioPackage("trunc.webp", truncBlom, dirs),
    ).rejects.toThrow(/no embedded BobbinLoom scenario card data/);

    // Case 2: chunkSize = 0xFFFFFFFF & odd-length unpadded UTF-8 BLOM
    const maxChunkSizeHeader = Buffer.alloc(8);
    maxChunkSizeHeader.write("VP8L", 0, 4, "ascii");
    maxChunkSizeHeader.writeUInt32LE(0xffffffff, 4);
    const maxChunkWebp = makeWebpFromChunks([
      Buffer.concat([maxChunkSizeHeader, Buffer.from([0x2f, 0x00, 0x00, 0x00])]),
    ]);
    const maxChunkResult = extractWebpBlomChunk(maxChunkWebp);
    expect(maxChunkResult.jsonPayload).toBeNull();
    expect(maxChunkResult.cleanWebpBytes.length).toBe(12);
    expect(maxChunkResult.cleanWebpBytes.readUInt32LE(4)).toBe(4);

    const oddJson = '{"a":"A—B"}';
    const oddUtf8Bytes = Buffer.from(oddJson, "utf8");
    expect(oddUtf8Bytes.length % 2).toBe(1);
    const oddUnpaddedBlom = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
      makeWebpChunk("BLOM", oddUtf8Bytes, false),
    ]);
    const oddResult = extractWebpBlomChunk(oddUnpaddedBlom);
    expect(oddResult.jsonPayload).toBe(oddJson);
    expect(oddResult.cleanWebpBytes.length % 2).toBe(0);
    expect(oddResult.cleanWebpBytes.readUInt32LE(4)).toBe(
      oddResult.cleanWebpBytes.length - 8,
    );

    // Case 4: malformed BLOM JSON, blank data.name, and base64-encoded BLOM
    const badJsonWebp = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
      makeWebpChunk("BLOM", Buffer.from("not-json", "utf8")),
    ]);
    await expect(
      importScenarioPackage("bad-json.webp", badJsonWebp, dirs),
    ).rejects.toThrow(/Invalid BobbinLoom scenario card JSON payload/);

    const blankNameWebp = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
      makeWebpChunk(
        "BLOM",
        Buffer.from(
          JSON.stringify({
            spec: "bobbinloom_scenario",
            data: { name: "   " },
          }),
          "utf8",
        ),
      ),
    ]);
    await expect(
      importScenarioPackage("blank-name.webp", blankNameWebp, dirs),
    ).rejects.toThrow(/missing required scenario fields/);

    const b64Payload = Buffer.from(
      JSON.stringify({
        spec: "bobbinloom_scenario",
        specVersion: "1.0",
        data: { name: "Base64 Realm", content: "Decoded from base64." },
      }),
      "utf8",
    ).toString("base64");
    const b64Webp = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
      makeWebpChunk("BLOM", Buffer.from(b64Payload, "ascii")),
    ]);
    const b64Imported = await importScenarioPackage("b64.webp", b64Webp, dirs);
    expect(b64Imported.created).toBe(true);
    expect(b64Imported.record.name).toBe("Base64 Realm");
    expect(b64Imported.record.content).toBe("Decoded from base64.");

    // Case 5a: secret stripping on WebP coverBase64
    const secretCoverWebp = encodeWebpBlomChunk(
      makeMinimalWebp(),
      JSON.stringify({
        spec: "bobbinloom_scenario",
        data: {
          name: "Hidden Cover",
          system_prompt: "TOP_SECRET_SYS_PROMPT",
          post_history_instructions: "TOP_SECRET_PHI",
        },
      }),
    );
    const nativeWithSecretCover = Buffer.from(
      JSON.stringify({
        spec: "bobbinloom_scenario",
        specVersion: "1.0",
        data: { name: "Clean Native Cover" },
        coverBase64: secretCoverWebp.toString("base64"),
      }),
      "utf8",
    );
    const importedNative = await importScenarioPackage(
      "secret-cover.scenario.json",
      nativeWithSecretCover,
      dirs,
    );
    const nativeCover = readScenarioCover(
      importedNative.record.id,
      dirs.scenariosDir,
    );
    expect(nativeCover).not.toBeNull();
    const nativeRecordText = JSON.stringify(importedNative.record);
    const nativeCoverText = nativeCover!.bytes.toString("latin1");
    for (const secret of ["TOP_SECRET_SYS_PROMPT", "TOP_SECRET_PHI", "BLOM"]) {
      expect(nativeRecordText).not.toContain(secret);
      expect(nativeCoverText).not.toContain(secret);
    }

    // Case 5b: secret stripping on zlib-compressed iTXt ccv3 IDAT-less PNG
    const compressedCcv3Json = JSON.stringify({
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Compressed V3",
        description: "Embedded inside zlib-compressed iTXt.",
        system_prompt: "SECRET_ITXT_SYS",
        post_history_instructions: "SECRET_ITXT_PHI",
      },
    });
    const compressedCcv3Base64 = Buffer.from(
      compressedCcv3Json,
      "utf8",
    ).toString("base64");
    const compressedPng = makeHeaderOnlyPng([
      makePngItxtChunk("ccv3", compressedCcv3Base64, true),
    ]);
    const importedItxt = await importScenarioPackage(
      "compressed.png",
      compressedPng,
      dirs,
    );
    expect(importedItxt.created).toBe(true);
    expect(importedItxt.record.name).toBe("Compressed V3");
    const itxtCover = readScenarioCover(
      importedItxt.record.id,
      dirs.scenariosDir,
    );
    expect(itxtCover).not.toBeNull();
    expect(itxtCover!.ext).toBe("png");
    const itxtRecordText = JSON.stringify(importedItxt.record);
    const itxtCoverText = itxtCover!.bytes.toString("latin1");
    for (const secret of ["SECRET_ITXT_SYS", "SECRET_ITXT_PHI", "ccv3"]) {
      expect(itxtRecordText).not.toContain(secret);
      expect(itxtCoverText).not.toContain(secret);
    }
  });

  it("BUG-202: extractWebpBlomChunk_TrailingEmptyBlomChunk_DoesNotOverwritePriorValidPayload", async () => {
    const root = makeTempDir("bl-scen-dup-blom-");
    const dirs = {
      scenariosDir: join(root, "scenarios"),
      lorebooksDir: join(root, "lorebooks"),
    };
    const validDupJson = JSON.stringify({
      spec: "bobbinloom_scenario",
      data: { name: "Valid" },
    });
    const dupBlom = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
      makeWebpChunk("BLOM", Buffer.from(validDupJson, "utf8")),
      makeWebpChunk("BLOM", Buffer.alloc(0)),
    ]);
    const dupResult = extractWebpBlomChunk(dupBlom);
    expect(dupResult.jsonPayload).toBe(validDupJson);
    const dupImported = await importScenarioPackage("dup.webp", dupBlom, dirs);
    expect(dupImported.created).toBe(true);
    expect(dupImported.record.name).toBe("Valid");
  });

  it("foldCcv2ToScenarioContent_NormalizesCrlfAndCrPreservesUnicodeAndPrefersMesExample", () => {
    const folded = foldCcv2ToScenarioContent({
      description: "  Line 1\r\nLine 2 [Keep]\rLine 3 霧—🌙  ",
      scenario: "Hook\r\nSecond line",
      mesExample: "<START>\r\n{{char}}: Preferred",
      mes_example: "<START>\r\n{{char}}: Ignored",
    });

    expect(folded).not.toContain("\r");
    expect(folded).toBe(
      [
        "[Description]\nLine 1\nLine 2 [Keep]\nLine 3 霧—🌙",
        "[Scenario]\nHook\nSecond line",
        "[Example Dialogue]\n<START>\n{{char}}: Preferred",
      ].join("\n\n"),
    );
  });

  it("extractWebpBlomChunk_TrailingCorruptBlomChunk_PreservesPriorValidPayloadAndStripsAllBlom", async () => {
    const root = makeTempDir("bl-scen-corrupt-blom-");
    const dirs = {
      scenariosDir: join(root, "scenarios"),
      lorebooksDir: join(root, "lorebooks"),
    };
    const validJson = JSON.stringify({
      spec: "bobbinloom_scenario",
      data: { name: "Survives Corrupt Trailing BLOM" },
    });
    const webpWithTrailingGarbage = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x00, 0x00, 0x00])),
      makeWebpChunk("BLOM", Buffer.from(validJson, "utf8")),
      makeWebpChunk("BLOM", Buffer.from("not-valid-json-garbage!!!", "utf8")),
    ]);

    const extracted = extractWebpBlomChunk(webpWithTrailingGarbage);
    expect(extracted.jsonPayload).toBe(validJson);
    expect(
      extracted.cleanWebpBytes.includes(Buffer.from("BLOM", "ascii")),
    ).toBe(false);

    const imported = await importScenarioPackage(
      "trailing-corrupt.webp",
      webpWithTrailingGarbage,
      dirs,
    );
    expect(imported.created).toBe(true);
    expect(imported.record.name).toBe("Survives Corrupt Trailing BLOM");
  });

  it("cardMedia_OddEvenBlomMicroSoakAndMultiChunkPngStrip_DeterminismAndZeroDrift", async () => {
    // Part A: WebP BLOM micro-soak starting from unpadded odd-length trailing VP8L chunk
    const oddTrailingWebp = makeWebpFromChunks([
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x01, 0x02, 0x03, 0x04]), false),
    ]);
    expect(oddTrailingWebp.length).toBe(25);

    let current = oddTrailingWebp;
    let baselineCleanLength = -1;

    for (let i = 0; i < 500; i++) {
      const targetParity = i % 2;
      let payload = JSON.stringify({ i, msg: "霧—🌙" });
      if (Buffer.byteLength(payload, "utf8") % 2 !== targetParity) {
        payload = JSON.stringify({ i, msg: "霧—🌙a" });
      }
      expect(Buffer.byteLength(payload, "utf8") % 2).toBe(targetParity);

      const encoded = encodeWebpBlomChunk(current, payload);
      expect(encoded.readUInt32LE(4)).toBe(encoded.length - 8);

      const extracted = extractWebpBlomChunk(encoded);
      expect(extracted.jsonPayload).toBe(payload);
      expect(extracted.cleanWebpBytes.readUInt32LE(4)).toBe(
        extracted.cleanWebpBytes.length - 8,
      );

      if (i === 0) {
        baselineCleanLength = extracted.cleanWebpBytes.length;
      } else {
        expect(extracted.cleanWebpBytes.length).toBe(baselineCleanLength);
      }
      current = encoded;
    }

    // Boundary crossings at 65,535 / 65,536 / 65,537 UTF-8 bytes
    const prefix = '{"p":"';
    const suffix = '"}';
    for (const targetBytes of [65_535, 65_536, 65_537]) {
      const payload =
        prefix +
        "x".repeat(targetBytes - prefix.length - suffix.length) +
        suffix;
      expect(Buffer.byteLength(payload, "utf8")).toBe(targetBytes);

      const encoded = encodeWebpBlomChunk(current, payload);
      expect(encoded.readUInt32LE(4)).toBe(encoded.length - 8);

      const extracted = extractWebpBlomChunk(encoded);
      expect(extracted.jsonPayload).toBe(payload);
      expect(extracted.cleanWebpBytes.readUInt32LE(4)).toBe(
        extracted.cleanWebpBytes.length - 8,
      );
      expect(extracted.cleanWebpBytes.length).toBe(baselineCleanLength);
      current = encoded;
    }

    // Stack 16 pre-existing BLOM chunks (mixed raw JSON & base64 JSON, odd/even lengths)
    const stackedChunks: Buffer[] = [
      makeWebpChunk("VP8L", Buffer.from([0x2f, 0x01, 0x02, 0x03, 0x04])),
    ];
    let lastExpectedJson = "";
    for (let i = 0; i < 16; i++) {
      const rawJson = JSON.stringify({
        spec: "bobbinloom_scenario",
        data: { name: `Stacked ${i}`, pad: "x".repeat(i % 2) },
      });
      const encodedData =
        i % 2 === 0
          ? Buffer.from(rawJson, "utf8")
          : Buffer.from(Buffer.from(rawJson, "utf8").toString("base64"), "ascii");
      stackedChunks.push(makeWebpChunk("BLOM", encodedData));
      if (i === 15) {
        lastExpectedJson = rawJson;
      }
    }
    const stackedWebp = makeWebpFromChunks(stackedChunks);
    const stackedResult = extractWebpBlomChunk(stackedWebp);
    expect(
      stackedResult.cleanWebpBytes.includes(Buffer.from("BLOM", "ascii")),
    ).toBe(false);
    expect(stackedResult.cleanWebpBytes.readUInt32LE(4)).toBe(
      stackedResult.cleanWebpBytes.length - 8,
    );
    expect(stackedResult.jsonPayload).toBe(lastExpectedJson);

    // Part B: 12-chunk PNG strip + 20x encodePngCharaChunk determinism
    const root = makeTempDir("bl-png-soak-");
    const scenariosDir = join(root, "scenarios");
    const secretJson = JSON.stringify({
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "MultiChunk",
        system_prompt: "SECRET_SYS_12",
        post_history_instructions: "SECRET_PHI_12",
      },
    });
    const twelveChunks: Buffer[] = [
      makePngTextChunk("ccv3", ""),
      makePngTextChunk("chara", secretJson),
      makePngItxtChunk("ccv3", secretJson, false),
      makePngItxtChunk("chara", secretJson, true),
      makePngTextChunk("chara", ""),
      makePngItxtChunk("ccv3", secretJson, true),
      makePngTextChunk("ccv3", secretJson),
      makePngItxtChunk("chara", secretJson, false),
      makePngTextChunk("ccv3", ""),
      makePngItxtChunk("chara", secretJson, true),
      makePngTextChunk("chara", secretJson),
      makePngItxtChunk("ccv3", secretJson, false),
    ];
    const multiChunkPng = makeHeaderOnlyPng(twelveChunks);

    const directStripped = stripPngCharaChunks(multiChunkPng);
    expect(extractCharaPayload(directStripped)).toBeNull();
    const directText = directStripped.toString("latin1");
    for (const token of ["chara", "ccv3", "SECRET_SYS_12", "SECRET_PHI_12"]) {
      expect(directText).not.toContain(token);
    }

    const scenario = createScenario(
      { name: "Twelve Chunk Strip" },
      scenariosDir,
    );
    await saveScenarioCover(scenario.id, multiChunkPng, "png", scenariosDir);
    const savedCover = readScenarioCover(scenario.id, scenariosDir);
    expect(savedCover).not.toBeNull();
    expect(extractCharaPayload(savedCover!.bytes)).toBeNull();
    const savedText = savedCover!.bytes.toString("latin1");
    for (const token of ["chara", "ccv3", "SECRET_SYS_12", "SECRET_PHI_12"]) {
      expect(savedText).not.toContain(token);
    }

    const stablePayload = JSON.stringify({
      spec: "bobbinloom_scenario",
      specVersion: "1.0",
      data: { name: "Idempotent PNG" },
    });
    const firstEncoded = encodePngCharaChunk(multiChunkPng, stablePayload);
    let rolling = firstEncoded;
    for (let i = 0; i < 20; i++) {
      rolling = encodePngCharaChunk(rolling, stablePayload);
      expect(rolling.length).toBe(firstEncoded.length);
      expect(rolling.equals(firstEncoded)).toBe(true);
    }
  });
});
