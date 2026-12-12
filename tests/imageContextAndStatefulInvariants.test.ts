import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import type {
  CharacterInstance,
  CharacterPortrait,
  CharacterTemplate,
  ImageGenerationSettings,
  Playthrough,
  TurnSnapshot,
} from "../src/schemas";
import { imageFilePath, saveImageBytes } from "../src/server/imageStore";
import {
  buildCharacterPortraitPromptContext,
  buildImageCastBlock,
} from "../src/server/provider/imageContext";
import {
  buildImagePromptContextBlock,
  PREVIOUS_ANSWER_HEADER,
} from "../src/server/provider/imagePrompt";
import { ProviderManager } from "../src/server/providerManager";
import { createConnection } from "../src/server/providerRegistry";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  branchPlaythroughRecord,
  getPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import { truncateChat } from "../src/server/turnActions";
import {
  cleanupTempDirs,
  pngBytes,
  tempDir,
  writePlaythroughWithImages,
} from "./helpers/imageFixtures";

afterEach(() => {
  cleanupTempDirs();
});

function createIsolatedDirs(prefix: string): {
  root: string;
  dataDir: string;
  settingsDir: string;
  imagesDir: string;
  charactersDir: string;
  personasDir: string;
} {
  const root = tempDir(prefix);
  const dataDir = join(root, "playthroughs");
  const settingsDir = join(root, "settings");
  const imagesDir = join(root, "images");
  const charactersDir = join(root, "characters");
  const personasDir = join(root, "personas");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(charactersDir, { recursive: true });
  mkdirSync(personasDir, { recursive: true });
  return { root, dataDir, settingsDir, imagesDir, charactersDir, personasDir };
}

function makeCharacterInstance(
  overrides: Partial<CharacterInstance> & {
    id: string;
    name: string;
    playthroughId: string;
    branchId: string;
  },
): CharacterInstance {
  return {
    storyRole: "Companion",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary: "",
    conditions: [],
    flags: [],
    clothing: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCharacterTemplate(
  overrides: Partial<CharacterTemplate> & {
    id: string;
    name: string;
    content: string;
  },
): CharacterTemplate {
  return {
    version: 1,
    summary: "",
    startingClothing: [],
    ...overrides,
  };
}

function makeBasePlaythrough(
  overrides: Partial<Playthrough> = {},
): Playthrough {
  return {
    schemaVersion: 2,
    id: "play_context_test",
    name: "Context Test",
    branchId: "branch_context_test",
    turn: 1,
    worldState: [],
    playerCharacter: {
      name: "Anon",
      description: "A quiet traveler.",
      bodyType: "average",
      appearance: "Fair skin",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    itemCatalog: [],
    memoryEvents: [],
    memoryLayers: { recent: [], compressed: [] },
    messages: [],
    snapshots: {},
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("image context isolation and stateful image/snapshot invariants", () => {
  it("imageContext_buildCharacterPortraitPromptContext_isolatesTargetCastAndEnforcesPortraitOverrides", () => {
    // Arrange
    const bodyProse =
      "slender lithe posture with poised shoulders and steady balance; ".repeat(
        11,
      );
    expect(bodyProse.length).toBeGreaterThan(650);

    const miraTemplate = makeCharacterTemplate({
      id: "tpl_mira",
      name: "Mira",
      content: [
        "[Species]: Elf",
        "",
        "[Body]",
        `- Build: ${bodyProse}`,
        "",
        "[Appearance]",
        "- Eyes: emerald",
        "- Hair: {{char}} silver ponytail braided for {{user}}",
        "- Mark: crescent scar",
        "",
        "[Clothing]",
        "- Dress: blue silk gown",
        "",
        "[Personality]",
        "- Stoic",
      ].join("\n"),
    });

    const branTemplate = makeCharacterTemplate({
      id: "tpl_bran",
      name: "Bran",
      content: "[Appearance]\n- Hair: scarlet mohawk",
    });

    const mira = makeCharacterInstance({
      id: "char_mira",
      templateId: "tpl_mira",
      playthroughId: "play_context_test",
      branchId: "branch_context_test",
      name: "Mira",
      mood: "quietly_hopeful",
      conditions: ["rain-damp"],
      clothing: [{ slot: "Torso", name: "linen tunic" }],
    });

    const bran = makeCharacterInstance({
      id: "char_bran",
      templateId: "tpl_bran",
      playthroughId: "play_context_test",
      branchId: "branch_context_test",
      name: "Bran",
      mood: "guarded",
      clothing: [{ slot: "Torso", name: "leather vest" }],
    });

    const pt = makeBasePlaythrough({
      scenarioDescription: "A warm candlelit study.",
      playerCharacter: {
        name: "Anon",
        description: "A cautious visitor.",
        bodyType: "average",
        appearance: "Fair skin",
        clothing: [{ slot: "Torso", name: "White Long Sleeve Shirt" }],
        conditions: ["handcuffed"],
        flags: [],
      },
      characters: [mira, bran],
      activeCharacters: ["char_mira", "char_bran"],
      characterTemplates: [miraTemplate, branTemplate],
      messages: [
        {
          id: "msg_a0",
          role: "assistant",
          content: "Earlier lantern light flickered across the study desk.",
          createdAt: "2026-01-01T00:00:00.000Z",
          images: [
            {
              file: `${"a".repeat(64)}.png`,
              prompt: "prior composed",
              providerId: "venice_images",
              model: "test-image-model",
              writerPrompt: "PRIOR_SCENE_PROMPT",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
        {
          id: "msg_sys",
          role: "system",
          content: "SYSTEM_PROMPT_SECRET",
          createdAt: "2026-01-01T00:01:00.000Z",
        },
        {
          id: "msg_hidden",
          role: "user",
          hidden: true,
          content: "HIDDEN_STATE_ONLY_NOTE",
          createdAt: "2026-01-01T00:02:00.000Z",
        },
        {
          id: "msg_u1",
          role: "user",
          content: "Anon paused beside the brass candlestick.",
          createdAt: "2026-01-01T00:03:00.000Z",
        },
      ],
    });

    const settings: ImageGenerationSettings = {
      ...DEFAULT_IMAGE_GENERATION_SETTINGS,
      instructionMode: "pov",
      includeCast: false,
      includeState: true,
      includePreviousAnswer: true,
      historyMessages: 2,
    };

    // Act
    const ctxFalse = buildCharacterPortraitPromptContext(pt, mira, settings, {
      note: "warm candlelight",
      includeStoryContext: false,
    });
    const ctxTrue = buildCharacterPortraitPromptContext(pt, mira, settings, {
      includeStoryContext: true,
    });
    const promptBlock = buildImagePromptContextBlock(
      ctxFalse.input,
      ctxFalse.portraitSettings,
    );

    // Assert
    expect(ctxFalse.portraitSettings.instructionMode).toBe("scene");
    expect(ctxFalse.portraitSettings.includeCast).toBe(true);
    expect(ctxFalse.portraitSettings.includePreviousAnswer).toBe(false);
    expect(ctxFalse.portraitSettings.includeState).toBe(false);
    expect(ctxTrue.portraitSettings.includeState).toBe(true);
    expect(ctxFalse.portraitSettings.instruction).toContain(
      "PORTRAIT MODE OVERRIDE (HIGHEST PRIORITY):",
    );
    expect(ctxFalse.portraitSettings.instruction).toContain("Mira");

    expect(ctxFalse.input.castSummary).toContain(
      "Mira silver ponytail braided for Anon",
    );
    expect(ctxFalse.input.castSummary).not.toContain("{{");
    expect(ctxFalse.input.castSummary).not.toContain("}}");
    expect(ctxFalse.input.castSummary).toContain("emerald");
    expect(ctxFalse.input.castSummary).toContain("crescent scar");
    for (const forbidden of [
      "blue silk gown",
      "Stoic",
      "Bran",
      "scarlet mohawk",
      "leather vest",
      "White Long Sleeve Shirt",
      "Fair skin",
      "handcuffed",
    ]) {
      expect(ctxFalse.input.castSummary).not.toContain(forbidden);
    }

    expect(ctxFalse.input.history).toBeUndefined();
    expect(ctxFalse.input.stateSummary).toBeUndefined();
    expect(ctxFalse.historyMessages).toBe(0);

    expect(ctxTrue.input.stateSummary).toContain(
      "Setting (for background/lighting context only):",
    );
    expect(ctxTrue.input.stateSummary).not.toContain("Player visible state:");
    expect(ctxTrue.input.stateSummary).not.toContain("handcuffed");
    expect(ctxTrue.input.history).not.toContain("SYSTEM_PROMPT_SECRET");
    expect(ctxTrue.input.history).not.toContain("HIDDEN_STATE_ONLY_NOTE");
    expect(ctxTrue.input.history).toContain(
      "Earlier lantern light flickered across the study desk.",
    );
    expect(ctxTrue.input.history).toContain(
      "Anon paused beside the brass candlestick.",
    );
    expect(ctxTrue.historyMessages).toBe(2);

    expect(promptBlock).not.toContain(PREVIOUS_ANSWER_HEADER);
    expect(promptBlock).not.toContain("PRIOR_SCENE_PROMPT");
  });

  it("BUG-117: imageContext_castAndPortraitIdentityMacroBoundary_expandsWithoutCorruptionOrCapOvershoot", () => {
    // Arrange
    const characterName = "Archduchess Seraphina of Valenford";
    const playerName = "Commander Alistair V";
    expect(characterName.length).toBe(34);
    expect(playerName.length).toBe(20);

    const buildSheetPrefixFor = (bodyLength: number): number => {
      const bodyPrefixLen = "Body: ".length;
      const joinLen = " | ".length;
      const appearancePrefixLen = "Appearance: - Hair: short; - Eyes: ".length;
      return bodyPrefixLen + bodyLength + joinLen + appearancePrefixLen;
    };

    const assertEmittedLinesWithinCaps = (
      text: string,
      sheetCap: number,
      hairCap = 120,
    ): void => {
      const hairPrefix = `${characterName}'s hair — `;
      const sheetPrefix = `${characterName}'s sheet — `;
      let sawHair = false;
      let sawSheet = false;

      for (const line of text.split("\n")) {
        if (line.startsWith(hairPrefix)) {
          sawHair = true;
          const suffix = line.slice(hairPrefix.length);
          expect(suffix).not.toContain("{{");
          expect(suffix).not.toContain("}}");
          expect(suffix.length).toBeLessThanOrEqual(hairCap);
        }
        if (line.startsWith(sheetPrefix)) {
          sawSheet = true;
          const suffix = line.slice(sheetPrefix.length);
          expect(suffix).not.toContain("{{");
          expect(suffix).not.toContain("}}");
          expect(suffix.length).toBeLessThanOrEqual(sheetCap);
        }
      }

      expect(sawHair).toBe(true);
      expect(sawSheet).toBe(true);
    };

    const runScenario = (content: string, sheetCap: 600 | 1200): void => {
      const tpl = makeCharacterTemplate({
        id: "tpl_boundary",
        name: characterName,
        content,
      });
      const char = makeCharacterInstance({
        id: "char_boundary",
        templateId: "tpl_boundary",
        playthroughId: "play_boundary",
        branchId: "branch_boundary",
        name: characterName,
      });
      const pt = makeBasePlaythrough({
        id: "play_boundary",
        branchId: "branch_boundary",
        playerCharacter: {
          name: playerName,
          description: "A veteran envoy.",
          bodyType: "average",
          appearance: "Sharp eyes",
          clothing: [],
          conditions: [],
          flags: [],
        },
        characters: [char],
        activeCharacters: [char.id],
        characterTemplates: [tpl],
      });

      if (sheetCap === 600) {
        const castBlock = buildImageCastBlock(pt, "pov");
        assertEmittedLinesWithinCaps(castBlock, 600);
      } else {
        const portraitCtx = buildCharacterPortraitPromptContext(
          pt,
          char,
          DEFAULT_IMAGE_GENERATION_SETTINGS,
        );
        assertEmittedLinesWithinCaps(portraitCtx.input.castSummary, 1200);
      }
    };

    const macros = ["{{char}}", "{{user}}"] as const;

    // Act & Assert: 120-char hair boundary (straddling 116..124 and inside 110..118)
    for (const macro of macros) {
      const hairStraddle = `${"h".repeat(116)}${macro} locks`;
      expect(hairStraddle.slice(116, 124)).toBe(macro);
      const hairInside = `${"h".repeat(110)}${macro} locks`;
      expect(hairInside.slice(110, 118)).toBe(macro);

      for (const hairText of [hairStraddle, hairInside]) {
        const content = `[Appearance]\n- Hair: ${hairText}`;
        runScenario(content, 600);
        runScenario(content, 1200);
      }
    }

    // Act & Assert: 600-char cast identity boundary (straddling 596..604 and inside 588..596)
    const castBodyLine = `- Build: ${"b".repeat(491)}`;
    expect(castBodyLine.length).toBe(500);
    const castFixedPrefixLen = buildSheetPrefixFor(castBodyLine.length);
    expect(castFixedPrefixLen).toBe(544);

    for (const macro of macros) {
      const eyesStraddle = `${"e".repeat(596 - castFixedPrefixLen)}${macro} eyes`;
      const eyesInside = `${"e".repeat(588 - castFixedPrefixLen)}${macro} eyes`;
      const rawStraddle = `Body: ${castBodyLine} | Appearance: - Hair: short; - Eyes: ${eyesStraddle}`;
      const rawInside = `Body: ${castBodyLine} | Appearance: - Hair: short; - Eyes: ${eyesInside}`;
      expect(rawStraddle.slice(596, 604)).toBe(macro);
      expect(rawInside.slice(588, 596)).toBe(macro);

      for (const eyesText of [eyesStraddle, eyesInside]) {
        const content = [
          "[Body]",
          castBodyLine,
          "",
          "[Appearance]",
          "- Hair: short",
          `- Eyes: ${eyesText}`,
        ].join("\n");
        runScenario(content, 600);
      }
    }

    // Act & Assert: 1200-char portrait identity boundary (straddling 1196..1204 and inside 1188..1196)
    const portraitBodyLine = `- Build: ${"b".repeat(1091)}`;
    expect(portraitBodyLine.length).toBe(1100);
    const portraitFixedPrefixLen = buildSheetPrefixFor(portraitBodyLine.length);
    expect(portraitFixedPrefixLen).toBe(1144);

    for (const macro of macros) {
      const eyesStraddle = `${"e".repeat(1196 - portraitFixedPrefixLen)}${macro} eyes`;
      const eyesInside = `${"e".repeat(1188 - portraitFixedPrefixLen)}${macro} eyes`;
      const rawStraddle = `Body: ${portraitBodyLine} | Appearance: - Hair: short; - Eyes: ${eyesStraddle}`;
      const rawInside = `Body: ${portraitBodyLine} | Appearance: - Hair: short; - Eyes: ${eyesInside}`;
      expect(rawStraddle.slice(1196, 1204)).toBe(macro);
      expect(rawInside.slice(1188, 1196)).toBe(macro);

      for (const eyesText of [eyesStraddle, eyesInside]) {
        const content = [
          "[Body]",
          portraitBodyLine,
          "",
          "[Appearance]",
          "- Hair: short",
          `- Eyes: ${eyesText}`,
        ].join("\n");
        runScenario(content, 1200);
      }
    }
  });

  it("BUG-110: syncHeadSnapshotCharacterPortraits_realTurnSnapshotsThenTruncateOrBranch_doesNotLeakFuturePortrait", async () => {
    // Arrange
    const { dataDir, settingsDir, imagesDir, charactersDir, personasDir } =
      createIsolatedDirs("bobbinloom-portrait-snap-");

    createConnection(settingsDir, {
      id: "text_stub",
      label: "Text Stub",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "test-text-model",
      apiKey: "test-key",
      kind: "text",
    });
    createConnection(settingsDir, {
      id: "venice_stub",
      label: "Venice Stub",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "test-venice-model",
      apiKey: "test-key",
      kind: "image",
      apiStyle: "venice",
    });

    const fetchStub: typeof fetch = async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/image/generate")) {
        return new Response(
          JSON.stringify({
            images: [pngBytes("portrait-gen-t2").toString("base64")],
            timing: { total: 25 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: '{"prompt":"1girl, mira","negative":"worst quality"}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const manager = new ProviderManager(settingsDir, {}, fetchStub);
    const app = Fastify();
    await app.register(imageRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      personasDir,
      manager,
      fetchImpl: fetchStub,
    });

    const seedTurn2Playthrough = (name: string): Playthrough => {
      const base = writePlaythroughWithImages(dataDir, name, []);
      const miraTemplate = makeCharacterTemplate({
        id: "tpl_mira",
        name: "Mira",
        content:
          "[Species]: Elf\n[Gender]: Female\n\n[Body]\n- Build: slender\n\n[Appearance]\n- Eyes: emerald\n- Hair: silver braid",
        summary: "Traveling scholar.",
        startingClothing: [{ slot: "Torso", name: "linen tunic" }],
      });
      const miraChar = makeCharacterInstance({
        id: "char_mira",
        templateId: "tpl_mira",
        playthroughId: base.id,
        branchId: base.branchId,
        name: "Mira",
        mood: "quietly_hopeful",
        towardPlayer: "warm",
        memorySummary: "Mira arrived in the study.",
        clothing: [{ slot: "Torso", name: "linen tunic" }],
      });

      const makeSnapshot = (turn: number): TurnSnapshot => ({
        turn,
        activeCharacters: ["char_mira"],
        worldState: [],
        playerCharacter: structuredClone(base.playerCharacter),
        characters: [structuredClone(miraChar)],
        characterTemplates: [structuredClone(miraTemplate)],
        inventory: structuredClone(base.inventory),
        itemCatalog: structuredClone(base.itemCatalog),
        memoryEvents: [],
        memoryLayers: { recent: [], compressed: [] },
        lorebookIds: [],
        chapters: [],
        storyMetaSummaries: [],
        currentChapterStartedAtTurn: 1,
      });

      base.turn = 2;
      base.characters = [miraChar];
      base.activeCharacters = ["char_mira"];
      base.characterTemplates = [miraTemplate];
      base.messages = [
        {
          id: "msg_u1",
          role: "user",
          content: "Turn 1 prompt",
          createdAt: "2026-01-01T00:01:00.000Z",
          turn: 1,
        },
        {
          id: "msg_a1",
          role: "assistant",
          content: "Turn 1 reply",
          createdAt: "2026-01-01T00:01:05.000Z",
          turn: 1,
        },
        {
          id: "msg_u2",
          role: "user",
          content: "Turn 2 prompt",
          createdAt: "2026-01-01T00:02:00.000Z",
          turn: 2,
        },
        {
          id: "msg_a2",
          role: "assistant",
          content: "Turn 2 reply",
          createdAt: "2026-01-01T00:02:05.000Z",
          turn: 2,
        },
      ];
      base.snapshots = {
        msg_a1: makeSnapshot(0),
        msg_a2: makeSnapshot(1),
      };
      updatePlaythroughRecord(dataDir, base);
      return base;
    };

    try {
      // Sub-case A: Portrait Generation at Turn 2
      const pt = seedTurn2Playthrough("Portrait Gen Root");
      const genRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/characters/char_mira/portrait/generate`,
        payload: { promptOverride: "mira portrait", negativeOverride: "" },
      });
      expect(genRes.statusCode).toBe(200);
      const genBody = genRes.json() as {
        playthrough: Playthrough;
        portrait: CharacterPortrait;
      };
      expect(genBody.portrait.turn).toBe(2);
      const liveMira = genBody.playthrough.characters.find(
        (c) => c.id === "char_mira",
      );
      expect(liveMira?.avatarFile).toBe(genBody.portrait.file);

      const branch = branchPlaythroughRecord(dataDir, pt.id, "msg_a1");
      expect(branch).not.toBeNull();
      expect(branch?.turn).toBe(1);
      const branchMira = branch?.characters.find((c) => c.id === "char_mira");
      expect(branchMira?.avatarFile).toBeUndefined();
      expect(branchMira?.avatars ?? []).toHaveLength(0);

      const truncated = truncateChat(dataDir, pt.id, "msg_u2", imagesDir);
      expect(truncated.ok).toBe(true);
      const reloadedRoot = getPlaythroughRecord(dataDir, pt.id);
      expect(reloadedRoot).not.toBeNull();
      expect(reloadedRoot?.turn).toBe(1);
      const rootMira = reloadedRoot?.characters.find(
        (c) => c.id === "char_mira",
      );
      expect(rootMira?.avatarFile).toBeUndefined();
      expect(rootMira?.avatars ?? []).toHaveLength(0);
      expect(
        imageFilePath(genBody.portrait.file, imagesDir, dataDir, pt.id),
      ).toBeNull();

      // Sub-case B: Portrait Upload at Turn 2
      const pt2 = seedTurn2Playthrough("Portrait Upload Root");
      const uploadRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt2.id}/characters/char_mira/portrait`,
        payload: {
          dataBase64: pngBytes("upload-t2").toString("base64"),
          fileName: "mira.png",
        },
      });
      expect(uploadRes.statusCode).toBe(200);

      const reloadedPt2 = getPlaythroughRecord(dataDir, pt2.id);
      const snapA2 = reloadedPt2?.snapshots?.msg_a2;
      expect(snapA2?.turn).toBe(1);
      const snapMira = snapA2?.characters.find((c) => c.id === "char_mira");
      expect(snapMira?.avatarFile).toBeUndefined();
      expect(snapMira?.avatars ?? []).toHaveLength(0);

      const branch2 = branchPlaythroughRecord(dataDir, pt2.id, "msg_a1");
      expect(branch2).not.toBeNull();
      expect(branch2?.turn).toBe(1);
      const branch2Mira = branch2?.characters.find((c) => c.id === "char_mira");
      expect(branch2Mira?.avatarFile).toBeUndefined();
      expect(branch2Mira?.avatars ?? []).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("BUG-111: imageStore_crossPlaythroughAttachOrCoverThenDeleteSource_preservesBytesInTargetPlaythrough", async () => {
    // Arrange
    const { dataDir, settingsDir, imagesDir, charactersDir, personasDir } =
      createIsolatedDirs("bobbinloom-cross-pt-");

    const app = Fastify();
    await app.register(imageRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      personasDir,
    });
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      personasDir,
    });

    try {
      // Sub-case A: Delete source image from ptA
      const ptA = writePlaythroughWithImages(dataDir, "ptA", [[]]);
      const ptB = writePlaythroughWithImages(dataDir, "ptB", [[]]);
      const { file: fileX } = saveImageBytes(
        pngBytes("cross-pt-x"),
        "image/png",
        playthroughImagesDir(dataDir, ptA.id),
      );
      ptA.messages[0].images = [
        {
          file: fileX,
          prompt: "source scene A",
          providerId: "venice_images",
          model: "test-image-model",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ];
      updatePlaythroughRecord(dataDir, ptA);

      const attachARes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${ptB.id}/messages/${ptB.messages[0].id}/images/attach`,
        payload: { file: fileX, useAsCover: true },
      });
      expect(attachARes.statusCode).toBe(200);

      const deleteImgRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${ptA.id}/messages/${ptA.messages[0].id}/images/${fileX}`,
      });
      expect(deleteImgRes.statusCode).toBe(200);

      expect(imageFilePath(fileX, imagesDir, dataDir, ptB.id)).not.toBeNull();
      const getImgARes = await app.inject({
        method: "GET",
        url: `/api/images/${fileX}`,
      });
      expect(getImgARes.statusCode).toBe(200);

      const listARes = await app.inject({
        method: "GET",
        url: "/api/playthroughs",
      });
      expect(listARes.statusCode).toBe(200);
      const listABody = listARes.json() as {
        playthroughs: Array<{ id: string; cover: unknown }>;
      };
      expect(
        listABody.playthroughs.find((p) => p.id === ptB.id)?.cover,
      ).toEqual({ source: "manual", file: fileX });

      // Sub-case B: Delete source playthrough ptA2 entirely
      const ptA2 = writePlaythroughWithImages(dataDir, "ptA2", [[]]);
      const ptB2 = writePlaythroughWithImages(dataDir, "ptB2", [[]]);
      const { file: fileY } = saveImageBytes(
        pngBytes("cross-pt-y"),
        "image/png",
        playthroughImagesDir(dataDir, ptA2.id),
      );
      ptA2.messages[0].images = [
        {
          file: fileY,
          prompt: "source scene A2",
          providerId: "venice_images",
          model: "test-image-model",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ];
      updatePlaythroughRecord(dataDir, ptA2);

      const attachBRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${ptB2.id}/messages/${ptB2.messages[0].id}/images/attach`,
        payload: { file: fileY, useAsCover: true },
      });
      expect(attachBRes.statusCode).toBe(200);

      const deletePtRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${ptA2.id}`,
      });
      expect(deletePtRes.statusCode).toBe(200);

      expect(imageFilePath(fileY, imagesDir, dataDir, ptB2.id)).not.toBeNull();
      const getImgBRes = await app.inject({
        method: "GET",
        url: `/api/images/${fileY}`,
      });
      expect(getImgBRes.statusCode).toBe(200);

      const listBRes = await app.inject({
        method: "GET",
        url: "/api/playthroughs",
      });
      expect(listBRes.statusCode).toBe(200);
      const listBBody = listBRes.json() as {
        playthroughs: Array<{ id: string; cover: unknown }>;
      };
      expect(
        listBBody.playthroughs.find((p) => p.id === ptB2.id)?.cover,
      ).toEqual({ source: "manual", file: fileY });
    } finally {
      await app.close();
    }
  });
});
