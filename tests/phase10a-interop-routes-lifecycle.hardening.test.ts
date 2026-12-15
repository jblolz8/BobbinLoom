import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { convertCharacterBookToLorebook } from "../src/engine/ccv2Interop";
import {
  type CharacterTemplate,
  LorebookFileSchema,
  type Playthrough,
} from "../src/schemas";
import { importCharacterPackage } from "../src/server/characterCards/characterPackage";
import { parseCard } from "../src/server/characterCards/parseCard";
import { transcodeToWebp } from "../src/server/imageTranscode";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import {
  assembleTurnPrompt,
  type PromptMessage,
} from "../src/server/provider/promptBuilder";
import { characterRoutes } from "../src/server/routes/characters";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  branchPlaythroughRecord,
  createCharacterTemplateRecord,
  getCharacterAvatarPath,
  getCharacterTemplate,
  getPlaythroughRecord,
  importCharacterCard,
  listCharacterTemplates,
  listLorebooks,
  listPlaythroughSummaries,
  saveCharacterAvatar,
  saveLorebook,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  editChatMessage,
  executeTurn,
  selectHeadSwipeAction,
  truncateChat,
  validateRetryTarget,
} from "../src/server/turnActions";
import { crc32, PNG_SIGNATURE } from "./helpers/pngBuilder";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const apps: FastifyInstance[] = [];
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createTrackedApp(): Promise<FastifyInstance> {
  const app = Fastify();
  apps.push(app);
  return app;
}

function makeTextChunk(keyword: string, jsonPayload: unknown): Buffer {
  const kw = Buffer.from(`${keyword}\0`, "latin1");
  const base64 = Buffer.from(
    Buffer.from(JSON.stringify(jsonPayload), "utf8").toString("base64"),
    "latin1",
  );
  const data = Buffer.concat([kw, base64]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from("tEXt", "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeDualChunkPng(charaJson: unknown, ccv3Json: unknown): Buffer {
  const chunks: Buffer[] = [PNG_SIGNATURE];
  let offset = 8;
  let inserted = false;

  while (offset + 8 <= MINIMAL_PNG.length) {
    const len = MINIMAL_PNG.readUInt32BE(offset);
    const type = MINIMAL_PNG.toString("ascii", offset + 4, offset + 8);
    const totalLen = 8 + len + 4;
    if (offset + totalLen > MINIMAL_PNG.length) break;

    if (type === "IEND" && !inserted) {
      chunks.push(makeTextChunk("chara", charaJson));
      chunks.push(makeTextChunk("ccv3", ccv3Json));
      inserted = true;
    }
    chunks.push(MINIMAL_PNG.subarray(offset, offset + totalLen));
    offset += totalLen;
  }

  return Buffer.concat(chunks);
}

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 10A Hardening: Interop HTTP & Persistence Lifecycles", () => {
  it("character interop full lifecycle: import colliding character_book, convert, no-dup re-import, edit, CCv2 PNG strip, detach, .chara PNG round-trip, and field clear", async () => {
    // Arrange isolated directories and Fastify app
    const root = createTempDir("bl-phase10a-char-");
    const charactersDir = join(root, "characters");
    const lorebooksDir = join(root, "lorebooks");
    const dstCharactersDir = join(root, "dst-characters");
    const stubCharactersDir = join(root, "stub-characters");
    const emptyLbDir = join(root, "empty-lorebooks");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    mkdirSync(charactersDir, { recursive: true });
    mkdirSync(lorebooksDir, { recursive: true });
    mkdirSync(dstCharactersDir, { recursive: true });
    mkdirSync(stubCharactersDir, { recursive: true });
    mkdirSync(emptyLbDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(settingsDir, { recursive: true });

    const app = await createTrackedApp();
    await app.register(characterRoutes, {
      dataDir,
      charactersDir,
      lorebooksDir,
      settingsDir,
    });

    // Step 0: Empty-stub character_book guard
    const stubResult = importCharacterCard(
      {
        name: "StubCard",
        description: "Card with whitespace-only book stub.",
        personality: "",
        mesExample: "",
        firstMes: "",
        alternateGreetings: [],
        scenario: "",
        creator: "Tester",
        creatorNotes: "",
        tags: [],
        characterVersion: "1.0",
        characterBook: { entries: [{ keys: ["  "], content: "  " }] },
      },
      MINIMAL_PNG,
      "png",
      stubCharactersDir,
      { lorebooksDir: emptyLbDir },
    );
    expect(stubResult.record.linkedLorebookIds).toBeUndefined();
    expect(stubResult.importedLorebook).toBeUndefined();
    expect(readdirSync(emptyLbDir)).toEqual([]);

    // Step 1: Import dual-chunk PNG (ccv3 wins over chara, colliding character_book IDs, poisoned prompts stripped)
    const dualPng = makeDualChunkPng(
      {
        spec: "chara_card_v2",
        spec_version: "2.0",
        data: {
          name: "Stale Chara Name",
          description: "Stale chara description",
          personality: "Stale chara personality",
          first_mes: "Stale chara greeting",
        },
      },
      {
        spec: "chara_card_v3",
        spec_version: "3.0",
        data: {
          name: "Seraphina",
          description: "A fierce archivist guarding star-charts.",
          personality: "Original CCv3",
          mes_example: "<START>\n{{char}}: Hi",
          first_mes: "Old greeting",
          alternate_greetings: ["Alt 1"],
          scenario: "Observatory tower",
          creator: "CardSmith",
          creator_notes: "Handles star lore.",
          tags: ["fantasy", "archivist"],
          character_version: "1.0",
          system_prompt: "POISONED SYSTEM PROMPT",
          post_history_instructions: "POISONED POST HISTORY",
          character_book: {
            name: "Seraphina Tome",
            scan_depth: 4,
            entries: [
              {
                id: 1,
                keys: ["star", "astrolabe"],
                secondary_keys: ["chart"],
                content: "Starlight reveals hidden ink.",
                comment: "Rich Entry",
                enabled: true,
                constant: false,
                selective: true,
                insertion_order: 20,
                case_sensitive: true,
                use_regex: true,
                position: "before_char",
                extensions: {
                  position: 4,
                  depth: 3,
                  sticky: 2,
                  cooldown: 1,
                  delay: 1,
                  selective: true,
                  selective_logic: 2,
                  case_sensitive: true,
                  match_whole_words: true,
                  use_regex: true,
                  use_probability: true,
                  probability: 45,
                  scan_depth: 5,
                  prevent_recursion: true,
                  exclude_recursion: true,
                  delay_until_recursion: true,
                },
              },
              {
                id: 1,
                keys: ["eclipse"],
                content: "Disabled eclipse lore.",
                comment: "Disabled Colliding Entry",
                enabled: false,
                insertion_order: 10,
              },
            ],
          },
        },
      },
    );

    const importRes = await app.inject({
      method: "POST",
      url: "/api/characters/import",
      payload: {
        fileName: "seraphina.png",
        dataBase64: dualPng.toString("base64"),
      },
    });
    expect(importRes.statusCode).toBe(201);
    const importBody = importRes.json() as {
      record: CharacterTemplate;
      created: boolean;
      importedLorebook?: { id: string; name: string; entryCount: number };
    };
    expect(importBody.created).toBe(true);
    expect(importBody.importedLorebook).toBeDefined();
    expect(importBody.importedLorebook?.entryCount).toBe(2);
    const importedLbId = importBody.importedLorebook!.id;
    const importedId = importBody.record.id;
    expect(importBody.record.name).toBe("Seraphina");
    expect(importBody.record.personality).toBe("Original CCv3");
    expect(importBody.record.mesExample).toBe("<START>\n{{char}}: Hi");
    expect(importBody.record.firstMes).toBe("Old greeting");
    expect(importBody.record.alternateGreetings).toEqual(["Alt 1"]);
    expect(importBody.record.linkedLorebookIds).toEqual([importedLbId]);
    expect(JSON.stringify(importBody.record)).not.toContain(
      "POISONED SYSTEM PROMPT",
    );
    expect(JSON.stringify(importBody.record)).not.toContain(
      "POISONED POST HISTORY",
    );

    // Step 2: Convert CCv2 -> BL and verify interop fields & single library entry
    const convertRes = await app.inject({
      method: "POST",
      url: `/api/characters/${importedId}/convert`,
      payload: {
        action: "apply",
        content: "[Species]: Human\n\n[Personality]\nSharp.",
      },
    });
    expect(convertRes.statusCode).toBe(200);
    const convertBody = convertRes.json() as { record: CharacterTemplate };
    expect(convertBody.record.format).toBeUndefined();
    expect(convertBody.record.personality).toBe("Original CCv3");
    expect(convertBody.record.mesExample).toBe("<START>\n{{char}}: Hi");
    expect(convertBody.record.firstMes).toBe("Old greeting");
    expect(convertBody.record.alternateGreetings).toEqual(["Alt 1"]);
    expect(convertBody.record.linkedLorebookIds).toEqual([importedLbId]);
    expect(listCharacterTemplates(charactersDir)).toHaveLength(1);

    // Step 3: Re-import exact same CCv3 PNG -> no-op, no duplicate lorebook
    const reimportRes = await app.inject({
      method: "POST",
      url: "/api/characters/import",
      payload: {
        fileName: "seraphina.png",
        dataBase64: dualPng.toString("base64"),
      },
    });
    expect(reimportRes.statusCode).toBe(200);
    const reimportBody = reimportRes.json() as {
      created: boolean;
      notice?: string;
    };
    expect(reimportBody.created).toBe(false);
    expect(reimportBody.notice).toBe("already_converted");
    expect(listLorebooks(lorebooksDir)).toHaveLength(1);

    // Step 4: Save second lorebook at uid 0 and update via PUT /api/characters/:id
    saveLorebook(
      "lb_extra",
      LorebookFileSchema.parse({
        name: "Extra Lore",
        scanDepth: 2,
        caseSensitive: false,
        matchWholeWords: false,
        entries: {
          "0": {
            uid: 0,
            key: ["lantern"],
            content: "The silver lantern burns cold.",
            comment: "Extra Entry",
          },
        },
      }),
      lorebooksDir,
    );

    const putRes = await app.inject({
      method: "PUT",
      url: `/api/characters/${importedId}`,
      payload: {
        personality: "Updated BL personality",
        firstMes: "Updated BL greeting",
        alternateGreetings: ["  Edited Alt 1  ", "   ", "Edited Alt 2"],
        linkedLorebookIds: [
          importedLbId,
          "lb_missing_deleted",
          "lb_extra",
          importedLbId,
        ],
      },
    });
    expect(putRes.statusCode).toBe(200);
    const updated = putRes.json() as CharacterTemplate;
    expect(updated.alternateGreetings).toEqual(["Edited Alt 1", "Edited Alt 2"]);
    expect(updated.linkedLorebookIds).toEqual([
      importedLbId,
      "lb_missing_deleted",
      "lb_extra",
    ]);

    // Step 5: Export CCv2 PNG BEFORE portrait replacement -> strip ccv3, emit chara, preserve 3 lorebook entries & extensions
    const ccv2PngRes = await app.inject({
      method: "POST",
      url: `/api/characters/${importedId}/export-ccv2`,
      payload: { format: "png", includeLorebooks: true },
    });
    expect(ccv2PngRes.statusCode).toBe(200);
    const ccv2Png = ccv2PngRes.rawPayload;
    expect(ccv2Png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(ccv2Png.includes(Buffer.from("ccv3\0", "latin1"))).toBe(false);
    expect(ccv2Png.includes(Buffer.from("chara\0", "latin1"))).toBe(true);

    const reparsed = parseCard("seraphina.png", ccv2Png);
    expect(reparsed.personality).toBe("Updated BL personality");
    expect(reparsed.firstMes).toBe("Updated BL greeting");
    expect(reparsed.alternateGreetings).toEqual([
      "Edited Alt 1",
      "Edited Alt 2",
    ]);
    expect(reparsed.characterBook).toBeDefined();

    const reconverted = convertCharacterBookToLorebook(
      reparsed.characterBook,
      "Seraphina",
    );
    expect(reconverted).not.toBeNull();
    const parsedBook = LorebookFileSchema.parse(reconverted!.lorebook);
    const entries = Object.values(parsedBook.entries);
    expect(entries).toHaveLength(3);

    const richEntry = entries.find((e) => e.comment === "Rich Entry");
    expect(richEntry).toBeDefined();
    expect(richEntry).toMatchObject({
      position: 4,
      depth: 3,
      sticky: 2,
      cooldown: 1,
      delay: 1,
      selective: true,
      selectiveLogic: 2,
      caseSensitive: true,
      matchWholeWords: true,
      useRegex: true,
      useProbability: true,
      probability: 45,
      scanDepth: 5,
      preventRecursion: true,
      excludeRecursion: true,
      delayUntilRecursion: true,
    });

    const disabledEntry = entries.find(
      (e) => e.comment === "Disabled Colliding Entry",
    );
    expect(disabledEntry).toBeDefined();
    expect(disabledEntry?.disable).toBe(true);

    const extraEntry = entries.find((e) => e.comment === "Extra Entry");
    expect(extraEntry).toBeDefined();
    expect(extraEntry?.content).toBe("The silver lantern burns cold.");

    // Step 6: Detach CCv2 source and verify portrait promotion + preserved interop fields
    const detachRes = await app.inject({
      method: "POST",
      url: `/api/characters/${importedId}/detach-ccv2`,
    });
    expect(detachRes.statusCode).toBe(200);
    const detachBody = detachRes.json() as { record: CharacterTemplate };
    expect(detachBody.record.cardRef).toBeUndefined();
    expect(detachBody.record.ccv2Content).toBeUndefined();
    expect(detachBody.record.personality).toBe("Updated BL personality");
    expect(detachBody.record.mesExample).toBe("<START>\n{{char}}: Hi");
    expect(detachBody.record.firstMes).toBe("Updated BL greeting");
    expect(detachBody.record.alternateGreetings).toEqual([
      "Edited Alt 1",
      "Edited Alt 2",
    ]);
    expect(detachBody.record.linkedLorebookIds).toEqual([
      importedLbId,
      "lb_missing_deleted",
      "lb_extra",
    ]);
    const portraitPath = getCharacterAvatarPath(
      importedId,
      "portrait",
      charactersDir,
    );
    expect(portraitPath).toBeTruthy();
    expect(existsSync(portraitPath!)).toBe(true);

    // Step 7: Export BobbinLoom .chara PNG and round-trip into dstCharactersDir
    const blPngRes = await app.inject({
      method: "GET",
      url: `/api/characters/${importedId}/export?format=png`,
    });
    expect(blPngRes.statusCode).toBe(200);
    const reimportedPkg = await importCharacterPackage(
      blPngRes.rawPayload,
      dstCharactersDir,
    );
    expect(reimportedPkg.record.name).toBe("Seraphina");
    expect(reimportedPkg.record.personality).toBe("Updated BL personality");
    expect(reimportedPkg.record.mesExample).toBe("<START>\n{{char}}: Hi");
    expect(reimportedPkg.record.firstMes).toBe("Updated BL greeting");
    expect(reimportedPkg.record.alternateGreetings).toEqual([
      "Edited Alt 1",
      "Edited Alt 2",
    ]);
    expect(reimportedPkg.record.linkedLorebookIds).toEqual([
      importedLbId,
      "lb_missing_deleted",
      "lb_extra",
    ]);

    // Step 8: Clear all 5 interop fields and verify empty CCv2 JSON export
    const clearRes = await app.inject({
      method: "PUT",
      url: `/api/characters/${importedId}`,
      payload: {
        personality: "   ",
        mesExample: "",
        firstMes: "",
        alternateGreetings: ["  "],
        linkedLorebookIds: [],
      },
    });
    expect(clearRes.statusCode).toBe(200);

    const clearedRecord = getCharacterTemplate(importedId, charactersDir);
    expect(clearedRecord).not.toBeNull();
    expect(clearedRecord!.personality).toBeUndefined();
    expect(clearedRecord!.mesExample).toBeUndefined();
    expect(clearedRecord!.firstMes).toBeUndefined();
    expect(clearedRecord!.alternateGreetings).toBeUndefined();
    expect(clearedRecord!.linkedLorebookIds).toBeUndefined();

    const clearedExportRes = await app.inject({
      method: "POST",
      url: `/api/characters/${importedId}/export-ccv2`,
      payload: { format: "json", includeLorebooks: true },
    });
    expect(clearedExportRes.statusCode).toBe(200);
    const clearedJson = clearedExportRes.json() as {
      data: {
        personality: string;
        mes_example: string;
        first_mes: string;
        alternate_greetings: string[];
        system_prompt: string;
        post_history_instructions: string;
        character_book?: unknown;
      };
    };
    expect(clearedJson.data.personality).toBe("");
    expect(clearedJson.data.mes_example).toBe("");
    expect(clearedJson.data.first_mes).toBe("");
    expect(clearedJson.data.alternate_greetings).toEqual([]);
    expect(clearedJson.data.system_prompt).toBe("");
    expect(clearedJson.data.post_history_instructions).toBe("");
    expect(clearedJson.data.character_book).toBeUndefined();
  }, 15_000);

  it("POST /api/characters/:id/export-ccv2 transcodes WebP portrait to PNG, sanitizes adversarial filename, skips empty/missing lorebooks, and returns 404 for unknown ID", async () => {
    // Arrange
    const root = createTempDir("bl-phase10a-ccv2-export-");
    const charactersDir = join(root, "characters");
    const lorebooksDir = join(root, "lorebooks");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    mkdirSync(charactersDir, { recursive: true });
    mkdirSync(lorebooksDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(settingsDir, { recursive: true });

    const app = await createTrackedApp();
    await app.register(characterRoutes, {
      dataDir,
      charactersDir,
      lorebooksDir,
      settingsDir,
    });

    saveLorebook(
      "lb_empty",
      LorebookFileSchema.parse({ name: "Empty Book", entries: {} }),
      lorebooksDir,
    );

    const char = createCharacterTemplateRecord(
      "../../evil 🦊 %s %n",
      charactersDir,
      {
        linkedLorebookIds: ["lb_missing", "lb_empty"],
        personality: "Clever",
        firstMes: "Hello!",
      },
    );

    const webpBytes = (await transcodeToWebp(MINIMAL_PNG)).bytes;
    saveCharacterAvatar(char.id, "portrait", webpBytes, "webp", charactersDir);

    // Act
    const res = await app.inject({
      method: "POST",
      url: `/api/characters/${char.id}/export-ccv2`,
      payload: { format: "png", includeLorebooks: true },
    });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["content-type"])).toContain("image/png");
    const disposition = String(res.headers["content-disposition"] ?? "");
    expect(disposition).not.toContain("..");
    expect(disposition).not.toContain("%n");
    const fileNameMatch = /filename="([^"]+)"/.exec(disposition);
    expect(fileNameMatch?.[1].endsWith(".ccv2.png")).toBe(true);

    expect(res.rawPayload.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    const reparsed = parseCard("out.png", res.rawPayload);
    expect(reparsed.name).toBe("../../evil 🦊 %s %n");
    expect(reparsed.personality).toBe("Clever");
    expect(reparsed.characterBook).toBeUndefined();

    const missingRes = await app.inject({
      method: "POST",
      url: "/api/characters/nonexistent/export-ccv2",
      payload: { format: "json" },
    });
    expect(missingRes.statusCode).toBe(404);
  });

  it("POST /api/playthroughs cardGreeting enforces validation atomicity, supports blank:false + clamp, and completes turn-0 swipe/edit/retry-refusal -> turn-1 commit -> branch/truncate", async () => {
    // Arrange
    const root = createTempDir("bl-phase10a-pt-greeting-");
    const dataDir = join(root, "playthroughs");
    const charactersDir = join(root, "characters");
    const personasDir = join(root, "personas");
    const lorebooksDir = join(root, "lorebooks");
    const settingsDir = join(root, "settings");
    const imagesDir = join(root, "images");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(charactersDir, { recursive: true });
    mkdirSync(personasDir, { recursive: true });
    mkdirSync(lorebooksDir, { recursive: true });
    mkdirSync(settingsDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });

    const app = await createTrackedApp();
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      charactersDir,
      personasDir,
      lorebooksDir,
      settingsDir,
    });

    const kael = createCharacterTemplateRecord("Kael", charactersDir, {
      firstMes: "{{char}} opens door 1 for {{user}}.",
      alternateGreetings: [
        "{{char}} opens door 2 for {{user}}.",
        "{{char}} opens door 3 for {{user}}.",
      ],
    });
    const silent = createCharacterTemplateRecord("Silent", charactersDir, {
      firstMes: "  \n ",
      alternateGreetings: ["  "],
    });
    const rawCcv2 = importCharacterCard(
      {
        name: "RawCCv2",
        description: "Unconverted CCv2 card.",
        personality: "",
        mesExample: "",
        firstMes: "Blocked",
        alternateGreetings: [],
        scenario: "",
        creator: "CardAuthor",
        creatorNotes: "",
        tags: [],
        characterVersion: "1.0",
      },
      Buffer.from(
        JSON.stringify({
          spec: "chara_card_v2",
          spec_version: "2.0",
          data: {
            name: "RawCCv2",
            description: "Unconverted CCv2 card.",
            first_mes: "Blocked",
          },
        }),
        "utf8",
      ),
      "json",
      charactersDir,
      { lorebooksDir },
    ).record;

    // 4 invalid POST /api/playthroughs requests must fail atomically with 400 and zero orphan folders
    const invalidPayloads = [
      {
        name: "InvalidNotInCast",
        castIds: [silent.id],
        cardGreeting: { characterTemplateId: kael.id },
      },
      {
        name: "InvalidNoGreetings",
        castIds: [silent.id],
        cardGreeting: { characterTemplateId: silent.id },
      },
      {
        name: "InvalidRawCcv2",
        castIds: [rawCcv2.id],
        cardGreeting: { characterTemplateId: rawCcv2.id },
      },
      {
        name: "InvalidNegativeIndex",
        castIds: [kael.id],
        cardGreeting: { characterTemplateId: kael.id, greetingIndex: -1 },
      },
    ];

    for (const payload of invalidPayloads) {
      const badRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs",
        payload,
      });
      expect(badRes.statusCode).toBe(400);
    }
    const emptyList = listPlaythroughSummaries(dataDir);
    expect(emptyList.playthroughs).toHaveLength(0);
    expect(emptyList.total).toBe(0);
    expect(readdirSync(dataDir)).toEqual([]);

    // Valid POST /api/playthroughs with blank: false and out-of-range greetingIndex clamp
    const createRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "NonBlankClamp",
        castIds: [kael.id],
        blank: false,
        cardGreeting: { characterTemplateId: kael.id, greetingIndex: 999 },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const pt = createRes.json() as Playthrough;
    expect(pt.turn).toBe(0);
    expect(pt.messages).toHaveLength(1);
    expect(pt.messages[0].content).toBe("Kael opens door 3 for John Bobbin.");
    expect(pt.headSwipeState?.activeIndex).toBe(2);
    expect(pt.headSwipeState?.candidates).toHaveLength(3);
    expect(pt.snapshots).toEqual({});

    const openingId = pt.messages[0].id;

    // Turn-0 assistant opening cannot be retried
    expect(
      validateRetryTarget(getPlaythroughRecord(dataDir, pt.id)!, openingId),
    ).toEqual({
      ok: false,
      status: 400,
      error: "No user message exists before this response",
    });

    // Swipe to candidate 0, edit it, swipe to 1, and swipe back to 0 without clobbering
    const swipe0 = await selectHeadSwipeAction(dataDir, pt.id, openingId, 0);
    expect(swipe0.ok).toBe(true);

    const edited = editChatMessage(
      dataDir,
      pt.id,
      openingId,
      "Custom edited door 1.",
    );
    expect(edited.ok).toBe(true);

    const swipe1 = await selectHeadSwipeAction(dataDir, pt.id, openingId, 1);
    expect(swipe1.ok).toBe(true);
    if (swipe1.ok) {
      expect(swipe1.state.messages[0].content).toBe(
        "Kael opens door 2 for John Bobbin.",
      );
    }

    const swipeBack0 = await selectHeadSwipeAction(dataDir, pt.id, openingId, 0);
    expect(swipeBack0.ok).toBe(true);
    if (swipeBack0.ok) {
      expect(swipeBack0.state.messages[0].content).toBe(
        "Custom edited door 1.",
      );
      expect(
        swipeBack0.state.headSwipeState?.candidates[1].message.content,
      ).toBe("Kael opens door 2 for John Bobbin.");
    }

    // Execute Turn 1 with SpyProvider capturing the exact assembled messages
    let capturedMessages: PromptMessage[] = [];
    class SpyProvider extends MockProvider {
      async generateTurn(
        ...args: Parameters<TurnProvider["generateTurn"]>
      ): Promise<ProviderTurn> {
        const [
          parsedInput,
          state,
          choicesEnabled,
          promptConfig,
          _signal,
          globalRegexScripts,
          queryEmbedding,
          activeEmbeddingModel,
          _onStreamEvent,
          lookupLorebook,
          oocDirective,
        ] = args;
        const assembled = assembleTurnPrompt(
          parsedInput,
          state,
          choicesEnabled,
          queryEmbedding ?? [],
          {
            contextWindow: 65536,
            reserveOutputTokens: 1200,
            calibration: state.tokenCalibration,
          },
          promptConfig,
          {
            ...(lookupLorebook ? { getLorebook: lookupLorebook } : {}),
            globalRegexScripts,
            activeEmbeddingModel,
            ...(oocDirective?.trim()
              ? { oocDirective: oocDirective.trim() }
              : {}),
          },
        );
        capturedMessages = assembled.messages;
        return {
          turn: {
            narrative: "The door creaks open.",
            statePatch: {},
          },
          promptUsage: assembled.promptUsage,
        };
      }
    }
    const spyProvider: TurnProvider = new SpyProvider();

    const turn1 = await executeTurn(
      getPlaythroughRecord(dataDir, pt.id)!,
      "Step inside.",
      spyProvider,
      false,
    );
    updatePlaythroughRecord(dataDir, turn1.state);

    const promptCorpus = capturedMessages.map((m) => m.content).join("\n");
    expect(promptCorpus).toContain("Custom edited door 1.");
    expect(promptCorpus).not.toContain("Kael opens door 2");
    expect(promptCorpus).not.toContain("Kael opens door 3");

    expect(turn1.state.turn).toBe(1);
    expect(turn1.state.headSwipeState).toBeUndefined();
    expect(turn1.state.messages).toHaveLength(3);
    const turn1User = turn1.state.messages[1];
    const turn1Assistant = turn1.state.messages[2];
    expect(turn1.state.snapshots?.[turn1Assistant.id]?.turn).toBe(0);

    // Branch from openingId and truncate original at turn1User.id -> both rewind cleanly to turn 0
    const branched = branchPlaythroughRecord(
      dataDir,
      pt.id,
      openingId,
      "Turn0Branch",
    );
    expect(branched).not.toBeNull();
    expect(branched!.turn).toBe(0);
    expect(branched!.messages).toHaveLength(1);
    expect(branched!.messages[0].content).toBe("Custom edited door 1.");
    expect(branched!.headSwipeState).toBeUndefined();

    const truncated = truncateChat(dataDir, pt.id, turn1User.id);
    expect(truncated.ok).toBe(true);
    if (truncated.ok) {
      expect(truncated.state.turn).toBe(0);
      expect(truncated.state.messages).toHaveLength(1);
      expect(truncated.state.messages[0].content).toBe("Custom edited door 1.");
      expect(truncated.state.headSwipeState).toBeUndefined();
    }
  });
});
