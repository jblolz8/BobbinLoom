import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  buildCcv2CardPayload,
  convertCharacterBookToLorebook,
  convertLorebooksToCharacterBook,
  type RawCharacterBook,
  type RawCharacterBookEntry,
} from "../src/engine/ccv2Interop";
import {
  type CharacterTemplate,
  type LorebookEntry,
  type LorebookFile,
  LorebookFileSchema,
} from "../src/schemas";
import { parseCard } from "../src/server/characterCards/parseCard";
import { extractCharaPayload } from "../src/server/characterCards/pngText";
import { encodePngCharaChunk } from "../src/server/personaCards";
import { crc32, PNG_SIGNATURE } from "./helpers/pngBuilder";

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeIhdr(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return makeChunk("IHDR", ihdr);
}

function makeIend(): Buffer {
  return makeChunk("IEND", Buffer.alloc(0));
}

function makeTextChunk(keyword: string, payload: string): Buffer {
  const data = Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from(payload, "latin1"),
  ]);
  return makeChunk("tEXt", data);
}

function makeITxtChunk(
  keyword: string,
  payload: string,
  compressed: boolean,
  corruptDeflate = false,
): Buffer {
  const compressionFlag = compressed || corruptDeflate ? 1 : 0;
  const header = Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from([compressionFlag, 0, 0, 0]),
  ]);
  const textBytes = corruptDeflate
    ? Buffer.from([0xde, 0xad, 0xbe, 0xef])
    : compressed
      ? deflateSync(Buffer.from(payload, "utf8"))
      : Buffer.from(payload, "utf8");
  return makeChunk("iTXt", Buffer.concat([header, textBytes]));
}

function toBase64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLinkedBook(bookIndex: number): LorebookFile {
  const entries: Record<string, LorebookEntry> = {};
  const scanDepthValues: Array<number | null> = [null, 0, 1, 10];
  for (let idx = 0; idx < 100; idx++) {
    const globalIdx = bookIndex * 100 + idx;
    entries[String(idx)] = {
      uid: idx,
      key: [`topic_${bookIndex}_${idx}`],
      keysecondary: [`sub_${idx}`],
      content: `Book ${bookIndex} entry ${idx}`,
      comment: `Comment ${globalIdx}`,
      constant: globalIdx % 10 === 0,
      selective: globalIdx % 3 === 0,
      selectiveLogic: globalIdx % 4,
      scanDepth: scanDepthValues[globalIdx % 4],
      caseSensitive: globalIdx % 2 === 0,
      matchWholeWords: globalIdx % 5 === 0,
      useRegex: false,
      useProbability: globalIdx % 7 === 0,
      probability: 50 + (globalIdx % 51),
      sticky: globalIdx % 6,
      cooldown: globalIdx % 3,
      delay: globalIdx % 4,
      order: 100 + idx,
      position: globalIdx % 8,
      depth: globalIdx % 5,
      disable: globalIdx % 11 === 0,
      group: `group_${globalIdx % 4}`,
      groupWeight: 100,
      preventRecursion: globalIdx % 2 === 1,
      excludeRecursion: globalIdx % 3 === 1,
      delayUntilRecursion: globalIdx % 5 === 1,
    };
  }
  return {
    name: `Linked Book ${bookIndex}`,
    scanDepth: 3,
    caseSensitive: false,
    matchWholeWords: false,
    entries,
  };
}

describe("Phase 10A Hardening: CCv2/CCv3 Codecs & Character Book", () => {
  it("extractCharaPayload and parseCard handle compressed iTXt ccv3, corrupt deflate fallback, post-IEND chunks, and malformed specs", () => {
    // 1. Corrupt deflate iTXt ccv3 falls back cleanly to tEXt chara
    const charaCard = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: {
        name: "CharaFallback",
        description: "Valid CCv2 card",
      },
    };
    const corruptDeflatePng = Buffer.concat([
      PNG_SIGNATURE,
      makeIhdr(),
      makeITxtChunk("ccv3", "", true, true),
      makeTextChunk("chara", toBase64Json(charaCard)),
      makeIend(),
    ]);

    expect(extractCharaPayload(corruptDeflatePng)).not.toBeNull();
    const fallbackParsed = parseCard("corrupt-ccv3.png", corruptDeflatePng);
    expect(fallbackParsed.name).toBe("CharaFallback");
    expect(fallbackParsed.description).toBe("Valid CCv2 card");

    // 2. Zlib-deflated iTXt ccv3 with UTF-8, alternate_greetings filtering, poison stripping, and post-IEND shadow chunk
    const ccv3Card = {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Mira — 🦊",
        description: "Forest shrine spirit",
        alternate_greetings: [123, "  ", null, " Valid Alt "],
        system_prompt: "POISON",
        post_history_instructions: "POISON2",
      },
    };
    const postIendShadowChunk = makeTextChunk(
      "ccv3",
      toBase64Json({
        spec: "chara_card_v3",
        spec_version: "3.0",
        data: { name: "PostIendShadow" },
      }),
    );

    const compressedCcv3Png = Buffer.concat([
      PNG_SIGNATURE,
      makeIhdr(),
      makeITxtChunk("ccv3", JSON.stringify(ccv3Card), true),
      makeIend(),
      postIendShadowChunk,
    ]);

    const parsedCcv3 = parseCard("mira-v3.png", compressedCcv3Png);
    expect(parsedCcv3.name).toBe("Mira — 🦊");
    expect(parsedCcv3.name).not.toBe("PostIendShadow");
    expect(parsedCcv3.alternateGreetings).toEqual(["Valid Alt"]);
    expect("system_prompt" in parsedCcv3).toBe(false);
    expect("post_history_instructions" in parsedCcv3).toBe(false);
    expect("systemPrompt" in parsedCcv3).toBe(false);
    expect("postHistoryInstructions" in parsedCcv3).toBe(false);
    expect(JSON.stringify(parsedCcv3)).not.toContain("POISON");

    // Verify a PNG with card metadata ONLY after IEND yields null
    const postIendOnlyPng = Buffer.concat([
      PNG_SIGNATURE,
      makeIhdr(),
      makeIend(),
      postIendShadowChunk,
    ]);
    expect(extractCharaPayload(postIendOnlyPng)).toBeNull();

    // 3. Malformed JSON payloads throw readable Error instances (never TypeError)
    const malformedCases: Array<{ payload: unknown; pattern: RegExp }> = [
      {
        payload: { spec: "chara_card_v4", data: { name: "X" } },
        pattern: /Unsupported card spec/,
      },
      {
        payload: { spec: "chara_card_v2", data: null },
        pattern: /no `data` object/i,
      },
      {
        payload: { spec: "chara_card_v2", data: "str" },
        pattern: /no `data` object/i,
      },
      {
        payload: { spec: "chara_card_v2", data: [] },
        pattern: /no name/i,
      },
      {
        payload: { spec: "chara_card_v3", data: { name: "   \t " } },
        pattern: /no name/i,
      },
    ];

    for (const { payload, pattern } of malformedCases) {
      let caught: unknown;
      try {
        parseCard(
          "malformed.json",
          Buffer.from(JSON.stringify(payload), "utf8"),
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toMatch(pattern);
    }
  });

  it("BUG-176: extractCharaPayload falls back to valid chara chunk when ccv3 chunk is empty — see docs/BUGS.md", () => {
    const fallbackCard = {
      spec: "chara_card_v2",
      data: { name: "FallbackCard", description: "Desc" },
    };
    const png = Buffer.concat([
      PNG_SIGNATURE,
      makeIhdr(),
      makeTextChunk("ccv3", ""),
      makeTextChunk("chara", toBase64Json(fallbackCard)),
      makeIend(),
    ]);

    const payload = extractCharaPayload(png);
    expect(payload).toBeTruthy();
    expect(payload?.length).toBeGreaterThan(0);
    expect(parseCard("empty-ccv3.png", png).name).toBe("FallbackCard");
  });

  it("convertCharacterBookToLorebook rejects degenerate containers and clamps colliding keyed-object entries safely", () => {
    // 1. Degenerate containers return null
    const degenerateInputs: Array<RawCharacterBook | null | undefined> = [
      null,
      undefined,
      [] as unknown as RawCharacterBook,
      { entries: null },
      { entries: "bad" },
      {
        name: "   ",
        entries: [null, undefined, [], { keys: ["  ", 42], content: "   \t\n" }],
      },
    ];

    for (const raw of degenerateInputs) {
      expect(convertCharacterBookToLorebook(raw, "Hero")).toBeNull();
    }

    // 2. Adversarial keyed-object book with colliding UIDs and out-of-bounds numbers
    const adversarialBook: RawCharacterBook = {
      name: "   ",
      scan_depth: -5,
      entries: {
        alpha: {
          key: "dragon, , wyvern",
          content: "Comma ST key",
          disable: true,
        },
        "0": {
          id: -5,
          keys: ["warden"],
          content: "Neg id collides with rawKey 0",
        },
        dup: {
          uid: 0,
          keys: ["echo"],
          content: "Dup uid 0",
        },
        bounds: {
          id: 1.9,
          keys: ["storm"],
          content: "Clamped bounds",
          insertion_order: 42.9,
          position: 99,
          selectiveLogic: 99,
          extensions: {
            position: -4,
            selective_logic: -1,
            probability: 250,
            scan_depth: -3,
            depth: -7,
            sticky: Number.NaN,
            cooldown: -1,
            delay: Number.POSITIVE_INFINITY,
            group_weight: Number.NaN,
          },
        },
      },
    };

    const res = convertCharacterBookToLorebook(adversarialBook, "   ");
    expect(res).not.toBeNull();
    const validated = LorebookFileSchema.parse(res!.lorebook);
    expect(validated.name).toBe("Character Lorebook");
    expect(validated.scanDepth).toBe(0);
    expect(res!.entryCount).toBe(4);

    const allEntries = Object.values(validated.entries);
    expect(allEntries).toHaveLength(4);
    const contents = allEntries.map((e) => e.content);
    expect(contents).toContain("Comma ST key");
    expect(contents).toContain("Neg id collides with rawKey 0");
    expect(contents).toContain("Dup uid 0");
    expect(contents).toContain("Clamped bounds");

    const commaEntry = allEntries.find((e) => e.content === "Comma ST key");
    expect(commaEntry?.key).toEqual(["dragon", "wyvern"]);
    expect(commaEntry?.disable).toBe(true);

    const boundsEntry = allEntries.find((e) => e.content === "Clamped bounds");
    expect(boundsEntry).toBeDefined();
    expect(boundsEntry?.position).toBe(0);
    expect(boundsEntry?.selectiveLogic).toBe(0);
    expect(boundsEntry?.probability).toBe(100);
    expect(boundsEntry?.scanDepth).toBeNull();
    expect(boundsEntry?.depth).toBe(0);
    expect(boundsEntry?.sticky).toBe(0);
    expect(boundsEntry?.cooldown).toBe(0);
    expect(boundsEntry?.delay).toBe(0);
    expect(boundsEntry?.order).toBe(42);
    expect(boundsEntry?.groupWeight).toBe(100);

    // 3. Empty LorebookFile converts to undefined
    expect(
      convertLorebooksToCharacterBook(
        [
          {
            name: "Empty",
            scanDepth: 2,
            caseSensitive: false,
            matchWholeWords: false,
            entries: {},
          },
        ],
        "Hero",
      ),
    ).toBeUndefined();
  });

  it("convertCharacterBookToLorebook and convertLorebooksToCharacterBook preserve 600-entry UID collisions and multi-book round-trip idempotence", () => {
    const rng = mulberry32(1337);
    const pairs: Array<{ rawKey: string; entry: RawCharacterBookEntry }> = [];

    for (let i = 0; i < 600; i++) {
      if (i >= 550) {
        pairs.push({
          rawKey: `stub_${i}`,
          entry: {
            id: i,
            keys: [],
            content: "   ",
          },
        });
        continue;
      }

      let rawKey: string;
      let id: unknown;
      let uid: unknown;

      if (i < 100) {
        rawKey = String(i);
        id = i;
      } else if (i < 200) {
        rawKey = `dup_${i}`;
        const colliding = Math.floor(rng() * 100);
        if (i % 2 === 0) {
          id = colliding;
        } else {
          uid = colliding;
        }
      } else if (i < 250) {
        rawKey = `-${i}`;
        id = -Math.floor(rng() * 50) - 1;
      } else if (i < 300) {
        rawKey = `${i}.75`;
        if (i % 2 === 0) {
          id = i + 0.75;
        } else {
          uid = Number.NaN;
        }
      } else if (i === 300) {
        rawKey = "9007199254740992";
      } else if (i === 301) {
        rawKey = "65535";
        id = 65535;
      } else if (i === 302) {
        rawKey = "NaN";
        uid = Number.NaN;
      } else {
        rawKey = `extra_${i}`;
        if (rng() < 0.5) {
          id = Math.floor(rng() * 120);
        } else {
          uid = Math.floor(rng() * 120);
        }
      }

      const outOfRangePos = rng() < 0.5 ? -3 : 99;
      const outOfRangeLogic = rng() < 0.5 ? -2 : 99;
      const entry: RawCharacterBookEntry = {
        ...(id !== undefined ? { id } : {}),
        ...(uid !== undefined ? { uid } : {}),
        keys: [`key_${i}`],
        content: `Content for entry ${i}`,
        position: outOfRangePos,
        selectiveLogic: outOfRangeLogic,
        extensions: {
          position: outOfRangePos,
          selective_logic: outOfRangeLogic,
          probability: 250,
          sticky: -5,
          cooldown: -3,
          delay: -1,
          depth: -2,
        },
      };

      pairs.push({ rawKey, entry });
    }

    const arrayBook: RawCharacterBook = {
      name: "Array 600",
      scan_depth: 0,
      entries: pairs.map((p) => p.entry),
    };
    const keyedBook: RawCharacterBook = {
      name: "Keyed 600",
      scan_depth: 0,
      entries: Object.fromEntries(pairs.map((p) => [p.rawKey, p.entry])),
    };

    for (const rawBook of [arrayBook, keyedBook]) {
      const converted = convertCharacterBookToLorebook(rawBook, "Hero");
      expect(converted).not.toBeNull();
      expect(converted!.entryCount).toBe(550);

      const parsed = LorebookFileSchema.parse(converted!.lorebook);
      expect(parsed.scanDepth).toBe(0);

      const entries = Object.values(parsed.entries);
      expect(entries).toHaveLength(550);

      const uids = new Set<number>();
      for (const entry of entries) {
        expect(Number.isSafeInteger(entry.uid) && entry.uid >= 0).toBe(true);
        uids.add(entry.uid);
        expect(entry.position).toBeGreaterThanOrEqual(0);
        expect(entry.position).toBeLessThanOrEqual(7);
        expect(entry.selectiveLogic).toBeGreaterThanOrEqual(0);
        expect(entry.selectiveLogic).toBeLessThanOrEqual(3);
        expect(entry.probability).toBeGreaterThanOrEqual(0);
        expect(entry.probability).toBeLessThanOrEqual(100);
        expect(Number.isInteger(entry.sticky) && entry.sticky >= 0).toBe(true);
        expect(Number.isInteger(entry.cooldown) && entry.cooldown >= 0).toBe(
          true,
        );
        expect(Number.isInteger(entry.delay) && entry.delay >= 0).toBe(true);
        expect(Number.isInteger(entry.depth) && entry.depth >= 0).toBe(true);
      }
      expect(uids.size).toBe(550);
      expect(parsed.entries["65535"]?.content).toBe("Content for entry 301");
    }

    const keyedOnlyRes = convertCharacterBookToLorebook(keyedBook, "Hero");
    expect(keyedOnlyRes?.lorebook.entries["9007199254740992"]).toBeUndefined();

    // Multi-book (6 x 100 = 600 entries) 2-pass round-trip idempotence
    const runRoundTrip = () => {
      const books = Array.from({ length: 6 }, (_, i) => makeLinkedBook(i));
      const raw1 = convertLorebooksToCharacterBook(books, "Hero");
      expect(raw1).toBeDefined();
      const conv1 = convertCharacterBookToLorebook(raw1, "Hero");
      expect(conv1).not.toBeNull();
      const pass1 = LorebookFileSchema.parse(conv1!.lorebook);

      const raw2 = convertLorebooksToCharacterBook([pass1], "Hero");
      expect(raw2).toBeDefined();
      const conv2 = convertCharacterBookToLorebook(raw2, "Hero");
      expect(conv2).not.toBeNull();
      const pass2 = LorebookFileSchema.parse(conv2!.lorebook);

      const raw3 = convertLorebooksToCharacterBook([pass2], "Hero");
      expect(raw3).toBeDefined();
      const conv3 = convertCharacterBookToLorebook(raw3, "Hero");
      expect(conv3).not.toBeNull();
      const pass3 = LorebookFileSchema.parse(conv3!.lorebook);

      return { pass1, pass2, pass3 };
    };

    const run1 = runRoundTrip();
    const run2 = runRoundTrip();

    const finalEntries = Object.values(run1.pass2.entries).sort(
      (a, b) => a.uid - b.uid,
    );
    expect(finalEntries).toHaveLength(600);
    expect(finalEntries.map((e) => e.uid)).toEqual(
      Array.from({ length: 600 }, (_, i) => i),
    );
    expect(finalEntries.filter((e) => e.scanDepth === 0)).toHaveLength(150);
    expect(finalEntries.filter((e) => e.scanDepth === null)).toHaveLength(150);
    expect(finalEntries.filter((e) => e.scanDepth === 1)).toHaveLength(150);
    expect(finalEntries.filter((e) => e.scanDepth === 10)).toHaveLength(150);
    expect(new Set(finalEntries.map((e) => e.position))).toEqual(
      new Set([0, 1, 2, 3, 4, 5, 6, 7]),
    );

    expect(JSON.stringify(run1.pass2)).toBe(JSON.stringify(run1.pass3));
    expect(JSON.stringify(run1.pass2)).toBe(JSON.stringify(run2.pass2));
    expect(JSON.stringify(run1.pass3)).toBe(JSON.stringify(run2.pass3));
  });

  it("ccv2 PNG re-export cycle over 25 iterations strips stale compressed ccv3, preserves 100 ancillary chunks, and has zero payload drift", () => {
    const ancillaryChunks: Buffer[] = [];
    for (let i = 0; i < 100; i++) {
      if (i % 2 === 0) {
        ancillaryChunks.push(
          makeTextChunk(`note_${i}`, `ancillary text ${i}`),
        );
      } else {
        ancillaryChunks.push(
          makeITxtChunk(
            `note_${i}`,
            `ancillary utf8 ${i} — 🦊`,
            i % 4 === 1,
          ),
        );
      }
    }

    const legacyCharaCard = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: {
        name: "StaleLegacyV2",
        description: "Stale V2 description",
        personality: "Stale V2 personality",
        first_mes: "Stale V2 greeting",
      },
    };

    const ccv3SourceCard = {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Vesper — 🦊 %s %n",
        description: "Clockwork fox — 🦊 %s %n",
        personality: "Stale ccv3 personality",
        scenario: "Moonlit clocktower — 🦊",
        first_mes: "Stale ccv3 greeting",
        mes_example: "<START>\n{{user}}: Hi\n{{char}}: *ears twitch* %s %n",
        creator_notes: "Notes — 🦊",
        creator: "GuildMaster",
        tags: ["fox", "clockwork"],
        character_version: "3.1",
        system_prompt: "POISON_SYS",
        post_history_instructions: "POISON_POST",
        alternate_greetings: Array.from(
          { length: 40 },
          (_, i) => `Alt ${i} — 🦊 %s %n`,
        ),
        character_book: {
          name: "Vesper Tome",
          scan_depth: 4,
          entries: Array.from({ length: 50 }, (_, i) => ({
            id: i,
            keys: [`vesper_${i}`],
            content: `Tome entry ${i} — 🦊 %s %n`,
            insertion_order: 100 + i,
            extensions: {
              position: i % 8,
              depth: 3,
              probability: 90,
            },
          })),
        },
      },
    };

    const initialPng = Buffer.concat([
      PNG_SIGNATURE,
      makeIhdr(),
      ...ancillaryChunks,
      makeTextChunk("chara", toBase64Json(legacyCharaCard)),
      makeITxtChunk("ccv3", JSON.stringify(ccv3SourceCard), true),
      makeIend(),
    ]);

    const initialParsed = parseCard("vesper-init.png", initialPng);
    expect(initialParsed.name).toBe("Vesper — 🦊 %s %n");
    expect(initialParsed.alternateGreetings).toHaveLength(40);
    expect(initialParsed.characterBook).toBeDefined();

    const initialLore = convertCharacterBookToLorebook(
      initialParsed.characterBook,
      initialParsed.name,
    );
    expect(initialLore).not.toBeNull();
    expect(initialLore!.entryCount).toBe(50);

    let template: CharacterTemplate = {
      id: "char_vesper",
      name: initialParsed.name,
      version: 1,
      content: initialParsed.description,
      summary: "",
      startingClothing: [],
      personality: "Updated personality",
      scenario: initialParsed.scenario,
      firstMes: "Updated greeting",
      mesExample: initialParsed.mesExample ?? "",
      creatorNotes: initialParsed.creatorNotes,
      creator: initialParsed.creator,
      tags: initialParsed.tags,
      cardVersion: initialParsed.characterVersion,
      alternateGreetings: initialParsed.alternateGreetings,
    };
    let lorebooks: LorebookFile[] = [initialLore!.lorebook];
    let currentPng: Buffer = initialPng;
    const lengths: number[] = [];
    const reparsedSnapshots: string[] = [];

    for (let cycle = 0; cycle < 25; cycle++) {
      const payload = buildCcv2CardPayload(template, { lorebooks });
      expect(payload.data.system_prompt).toBe("");
      expect(payload.data.post_history_instructions).toBe("");

      currentPng = encodePngCharaChunk(currentPng, JSON.stringify(payload));
      lengths.push(currentPng.length);

      if (cycle === 0) {
        expect(currentPng.includes(Buffer.from("ccv3\0", "latin1"))).toBe(
          false,
        );
      }

      const parsed = parseCard("vesper-reexport.png", currentPng);
      expect(parsed.personality).toBe("Updated personality");
      expect(parsed.firstMes).toBe("Updated greeting");
      expect(parsed.name).toBe("Vesper — 🦊 %s %n");
      expect(parsed.alternateGreetings).toHaveLength(40);
      reparsedSnapshots.push(JSON.stringify(parsed));

      const nextLore = convertCharacterBookToLorebook(
        parsed.characterBook,
        parsed.name,
      );
      expect(nextLore).not.toBeNull();
      expect(nextLore!.entryCount).toBe(50);
      lorebooks = [nextLore!.lorebook];
      template = {
        ...template,
        name: parsed.name,
        content: parsed.description,
        personality: parsed.personality,
        scenario: parsed.scenario,
        firstMes: parsed.firstMes ?? "",
        mesExample: parsed.mesExample ?? "",
        creatorNotes: parsed.creatorNotes,
        creator: parsed.creator,
        tags: parsed.tags,
        cardVersion: parsed.characterVersion,
        alternateGreetings: parsed.alternateGreetings,
      };
    }

    expect(currentPng.includes(Buffer.from("ccv3\0", "latin1"))).toBe(false);

    // Verify all 100 ancillary chunks survived intact in the final PNG
    const seenNoteKeywords = new Set<string>();
    let charaChunkCount = 0;
    let ccv3ChunkCount = 0;
    let sawIend = false;
    let offset = 8;
    expect(currentPng.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    while (offset + 8 <= currentPng.length) {
      const len = currentPng.readUInt32BE(offset);
      const type = currentPng.toString("ascii", offset + 4, offset + 8);
      const dataEnd = offset + 8 + len;
      expect(dataEnd + 4).toBeLessThanOrEqual(currentPng.length);
      if (type === "tEXt" || type === "iTXt") {
        const data = currentPng.subarray(offset + 8, dataEnd);
        const nul = data.indexOf(0);
        if (nul > 0) {
          const kw = data.toString("latin1", 0, nul);
          if (kw === "chara") charaChunkCount++;
          if (kw === "ccv3") ccv3ChunkCount++;
          if (kw.startsWith("note_")) seenNoteKeywords.add(kw);
        }
      }
      if (type === "IEND") {
        sawIend = true;
        expect(dataEnd + 4).toBe(currentPng.length);
        break;
      }
      offset = dataEnd + 4;
    }
    expect(sawIend).toBe(true);
    expect(charaChunkCount).toBe(1);
    expect(ccv3ChunkCount).toBe(0);
    expect(seenNoteKeywords.size).toBe(100);
    for (let i = 0; i < 100; i++) {
      expect(seenNoteKeywords.has(`note_${i}`)).toBe(true);
    }

    // Strict length invariance and zero payload drift from cycle 2 through cycle 25
    for (let i = 1; i < lengths.length; i++) {
      expect(lengths[i]).toBe(lengths[1]);
      expect(reparsedSnapshots[i]).toBe(reparsedSnapshots[1]);
    }
  });
});
