import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ImageGenerationSettingsSchema,
  ViewPreferencesSchema,
  type CharacterFormat,
  type PromptConfig,
  type PromptPreset,
} from "../src/schemas";
import {
  DEFAULT_APP_SETTINGS,
  VIEW_PREFERENCE_DEFAULTS,
  resolveAppSettings,
  resolveViewPreferences,
} from "../src/schemas/settingsDefaults";
import { loadAppSettings, saveAppSettings } from "../src/server/appSettingsStore";
import { migrateLegacySettingsTaskOverrides } from "../src/server/migrateLegacyTaskOverrides";
import type { TurnProvider } from "../src/server/provider";
import { ProviderManager } from "../src/server/providerManager";
import { getRegistry } from "../src/server/providerRegistry";
import { characterRoutes } from "../src/server/routes/characters";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { promptConfigRoutes } from "../src/server/routes/promptConfig";
import { settingsRoutes } from "../src/server/routes/settings";
import { updateCharacterTemplateRecord } from "../src/server/store";

const tempDirs: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makePreset(
  id: string,
  name: string,
  sectionName: string,
  prefill: string,
): PromptPreset {
  const format: CharacterFormat = {
    sections: [
      {
        name: sectionName,
        order: 1,
        instruction: `Describe ${sectionName}`,
        examples: [`Example ${sectionName}`],
        exampleBody: `Example ${sectionName}`,
        inline: false,
      },
    ],
  };
  return {
    id,
    name,
    readonly: false,
    modules: {
      turn: [
        {
          id: `mod_${id}`,
          name: `Module ${id}`,
          description: `Description ${id}`,
          order: 1,
          role: "system",
          content: `System prompt from ${id}`,
          enabled: true,
        },
      ],
    },
    characterFormat: format,
    squashSystemMessages: true,
    assistantPrefill: prefill,
    regexScripts: [
      {
        id: `rx_${id}`,
        scriptName: `Regex ${id}`,
        findRegex: "foo",
        replaceString: "bar",
        trimStrings: [],
        placement: [1],
        disabled: false,
        markdownOnly: false,
        promptOnly: true,
        runOnEdit: false,
        substituteRegex: 0,
        minDepth: null,
        maxDepth: null,
      },
    ],
    imageGeneration: ImageGenerationSettingsSchema.parse({
      positivePrefix: `style_${id}`,
    }),
  };
}

describe("Tranche 1 & 4 settings and provider stress suite", () => {
  it("ViewPreferencesSchema parity, copy-safety of resolveAppSettings/resolveViewPreferences, empty PATCH no-op, and single-pass PATCH sibling preservation", async () => {
    const resolvedPrefs = resolveViewPreferences();
    expect(Object.keys(resolvedPrefs).sort()).toEqual(
      Object.keys(ViewPreferencesSchema.shape).sort(),
    );

    const groupShapes = {
      chat: ViewPreferencesSchema.shape.chat.unwrap().shape,
      library: ViewPreferencesSchema.shape.library.unwrap().shape,
      setup: ViewPreferencesSchema.shape.setup.unwrap().shape,
      cast: ViewPreferencesSchema.shape.cast.unwrap().shape,
      providers: ViewPreferencesSchema.shape.providers.unwrap().shape,
      nav: ViewPreferencesSchema.shape.nav.unwrap().shape,
      storage: ViewPreferencesSchema.shape.storage.unwrap().shape,
    } as const;
    const defaultedGroups = [
      "chat",
      "library",
      "setup",
      "cast",
      "providers",
      "nav",
      "storage",
    ] as const;

    for (const group of defaultedGroups) {
      const resolvedGroup = resolvedPrefs[group] as Record<string, unknown>;
      const schemaKeys = Object.keys(groupShapes[group]).sort();
      expect(Object.keys(resolvedGroup).sort()).toEqual(schemaKeys);
      for (const leaf of schemaKeys) {
        expect(resolvedGroup[leaf]).not.toBeUndefined();
      }
    }

    const copy = resolveAppSettings({});
    copy.viewPreferences.library.collapsedCategories.push("cat_x");
    copy.viewPreferences.pageSizes.home = 12;
    copy.viewPreferences.staleNoteDismissals.ch_x = "1";
    copy.customThemeColors.accent = "#123456";
    copy.tagTaxonomy.customCategories.push({
      id: "c1",
      label: "Custom",
      color: "#fff",
    } as never);
    copy.tagTaxonomy.tagOverrides.foo = "bar";

    const vpCopy = resolveViewPreferences();
    vpCopy.library.collapsedCategories.push("cat_vp");
    vpCopy.pageSizes.library = 99;
    vpCopy.staleNoteDismissals.ch_vp = "1";

    expect(VIEW_PREFERENCE_DEFAULTS.library.collapsedCategories).toEqual([]);
    expect(VIEW_PREFERENCE_DEFAULTS.pageSizes).toEqual({});
    expect(VIEW_PREFERENCE_DEFAULTS.staleNoteDismissals).toEqual({});
    expect(DEFAULT_APP_SETTINGS.customThemeColors).toEqual({});
    expect(DEFAULT_APP_SETTINGS.tagTaxonomy).toBeUndefined();

    const fresh = resolveAppSettings({});
    expect(fresh.viewPreferences.library.collapsedCategories).toEqual([]);
    expect(fresh.viewPreferences.pageSizes).toEqual({});
    expect(fresh.viewPreferences.staleNoteDismissals).toEqual({});
    expect(fresh.customThemeColors).toEqual({});
    expect(fresh.tagTaxonomy).toEqual({
      customCategories: [],
      tagOverrides: {},
    });

    const settingsDir = makeDir("bl-settings-patch-");
    const manager = new ProviderManager(settingsDir);
    const app = Fastify();
    await app.register(settingsRoutes, { settingsDir, manager });

    try {
      const emptyRes = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: {},
      });
      expect(emptyRes.statusCode).toBe(200);
      expect(emptyRes.json()).toEqual(resolveAppSettings({}));
      expect(existsSync(join(settingsDir, "user-settings.json"))).toBe(false);

      saveAppSettings(settingsDir, {
        activePresetId: "noir",
        defaultPersonaId: "persona_1",
        promptConfig: { modules: { turn: [] } },
        tagTaxonomy: {
          customCategories: [],
          tagOverrides: { lore: "world" },
        },
        viewPreferences: {
          pageSizes: { library: 24 },
          staleNoteDismissals: { ch1: "ok" },
          setup: { showLorebooks: true },
          library: { viewMode: "grid", sortBy: "updatedAt" },
        },
      });

      const patchRes = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: {
          themeMode: "light",
          viewPreferences: { library: { viewMode: "list" } },
        },
      });
      expect(patchRes.statusCode).toBe(200);

      const body = patchRes.json();
      expect(body.themeMode).toBe("light");
      expect(body.viewPreferences.library.viewMode).toBe("list");
      expect(body.activePresetId).toBe("noir");
      expect(body.defaultPersonaId).toBe("persona_1");
      expect(body.tagTaxonomy.tagOverrides.lore).toBe("world");
      expect(body.viewPreferences.pageSizes.library).toBe(24);
      expect(body.viewPreferences.staleNoteDismissals.ch1).toBe("ok");
      expect(body.viewPreferences.setup.showLorebooks).toBe(true);
      expect(body.viewPreferences.library.sortBy).toBe("updatedAt");

      const disk = loadAppSettings(settingsDir);
      expect(disk.themeMode).toBe("light");
      expect(disk.viewPreferences?.library?.viewMode).toBe("list");
      expect(disk.activePresetId).toBe("noir");
      expect(disk.defaultPersonaId).toBe("persona_1");
      expect(disk.promptConfig).toEqual({ modules: { turn: [] } });
      expect(disk.tagTaxonomy?.tagOverrides.lore).toBe("world");
      expect(disk.viewPreferences?.pageSizes?.library).toBe(24);
      expect(disk.viewPreferences?.staleNoteDismissals?.ch1).toBe("ok");
      expect(disk.viewPreferences?.setup?.showLorebooks).toBe(true);
      expect(disk.viewPreferences?.library?.sortBy).toBe("updatedAt");
    } finally {
      await app.close();
    }
  });

  it("Prompt config lifecycle: unseeded read-only generate, unsaved working edits, interleaved PATCH /api/settings, pinned vs explicit null presetId, and active preset switch", async () => {
    const root = makeDir("bl-prompt-lifecycle-");
    const settingsDir = root;
    const dataDir = join(root, "playthroughs");
    const defaultPreset = makePreset(
      "default",
      "Default",
      "DefaultSec",
      "DefPrefill",
    );
    const noirPreset = makePreset("noir", "Noir", "NoirSec", "NoirPrefill");
    writeFileSync(
      join(settingsDir, "prompt-presets.json"),
      JSON.stringify([defaultPreset, noirPreset], null, 2),
    );

    const seenSeedFormats: Array<CharacterFormat | undefined> = [];
    const seenFleshFormats: Array<CharacterFormat | undefined> = [];
    const seenTurnPromptConfigs: Array<PromptConfig | undefined> = [];

    const stubProvider: TurnProvider = {
      generateTurn: async (_input, _state, _choices, promptConfig) => {
        seenTurnPromptConfigs.push(promptConfig);
        return {
          turn: {
            narrative: "Rain taps against the neon-lit shutter.",
            statePatch: {},
          },
        };
      },
      generateScenarioSeed: async (_prefs, _lb, _sig, charFormat) => {
        seenSeedFormats.push(charFormat);
        return {
          character: {
            name: "Mara",
            content: "[DefaultSec]\nLead investigator.",
          },
          startingWorldState: [],
          items: [],
          additionalCharacters: [
            {
              name: "Vex",
              description: "Weary informant",
              storyRole: "Informant",
              inScene: true,
            },
          ],
          openingText: "Quick opening.",
        };
      },
      generateCharacterSheet: async (_info, _ctx, _sig, charFormat) => {
        seenFleshFormats.push(charFormat);
        return "[DefaultSec]\nSharp coat and sharper memory.";
      },
      refineCharacterSheet: async () => "",
      reformatCharacterSheet: async () => "",
      suggestCharacterTags: async () => [],
      suggestPlaythroughTags: async () => [],
      brainstormCharacter: async () => ({ reply: "" }),
      summarizeChapter: async () => ({
        name: "Ch",
        shortDescription: "Short",
        fullSummary: "Full",
      }),
      compactStorySoFar: async () => ({ summary: "" }),
      generateNewCharacter: async () => ({
        name: "Stub",
        description: "Stub",
        storyRole: "Stranger",
      }),
    };

    const manager = new ProviderManager(settingsDir);
    vi.spyOn(manager, "getProvider").mockReturnValue(stubProvider);
    vi.spyOn(manager, "getContextWindow").mockReturnValue(32768);

    const app = Fastify();
    await app.register(promptConfigRoutes, { settingsDir });
    await app.register(settingsRoutes, { settingsDir, manager });
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      personasDir: join(root, "personas"),
      charactersDir: join(root, "characters"),
      lorebooksDir: join(root, "lorebooks"),
      imagesDir: join(root, "images"),
      manager,
    });

    try {
      // Step A: Unseeded read-only generation
      const stepARes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: { name: "Fresh", setting: "Fog", openingMode: "quick" },
      });
      expect(stepARes.statusCode).toBe(201);
      expect(seenSeedFormats).toHaveLength(1);
      expect(seenSeedFormats[0]?.sections[0]?.name).toBe("DefaultSec");
      expect(existsSync(join(settingsDir, "user-settings.json"))).toBe(false);

      // Step B: Unsaved working edits via PATCH /api/prompt-config
      const patchPromptRes = await app.inject({
        method: "PATCH",
        url: "/api/prompt-config",
        payload: {
          modules: {
            turn: [
              {
                id: "mod_working",
                name: "Working Module",
                description: "Working",
                order: 1,
                role: "system",
                content: "LIVE WORKING",
                enabled: true,
              },
            ],
          },
          characterFormat: {
            sections: [
              {
                name: "WorkingSec",
                order: 1,
                instruction: "Describe WorkingSec",
                examples: ["Example WorkingSec"],
                exampleBody: "Example WorkingSec",
                inline: false,
              },
            ],
          },
          assistantPrefill: "WorkingPrefill",
        },
      });
      expect(patchPromptRes.statusCode).toBe(200);

      // Step C: Interleaved PATCH /api/settings + {} no-op
      const patch1Res = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: {
          themeMode: "light",
          viewPreferences: {
            chat: { showDebug: false },
            library: { viewMode: "list" },
          },
        },
      });
      expect(patch1Res.statusCode).toBe(200);

      const patch2Res = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: {
          workspaceWidthPercent: 90,
          viewPreferences: {
            chat: { messageFontSize: "lg" },
            storage: { exportFormat: "png" },
          },
        },
      });
      expect(patch2Res.statusCode).toBe(200);

      const noOpRes = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        payload: {},
      });
      expect(noOpRes.statusCode).toBe(200);

      const noOpBody = noOpRes.json();
      expect(noOpBody.themeMode).toBe("light");
      expect(noOpBody.workspaceWidthPercent).toBe(90);
      expect(noOpBody.viewPreferences.chat).toMatchObject({
        showDebug: false,
        messageFontSize: "lg",
        choicesEnabled: true,
      });
      expect(noOpBody.viewPreferences.library.viewMode).toBe("list");
      expect(noOpBody.viewPreferences.storage.exportFormat).toBe("png");

      const diskAfterStepC = loadAppSettings(settingsDir);
      expect(diskAfterStepC.promptConfig?.modules.turn[0]?.content).toBe(
        "LIVE WORKING",
      );
      expect(
        diskAfterStepC.promptConfig?.characterFormat?.sections[0]?.name,
      ).toBe("WorkingSec");
      expect(diskAfterStepC.promptConfig?.assistantPrefill).toBe(
        "WorkingPrefill",
      );
      expect(diskAfterStepC.themeMode).toBe("light");
      expect(diskAfterStepC.workspaceWidthPercent).toBe(90);
      expect(diskAfterStepC.viewPreferences?.chat).toEqual({
        showDebug: false,
        messageFontSize: "lg",
      });
      expect(diskAfterStepC.viewPreferences?.library?.viewMode).toBe("list");
      expect(diskAfterStepC.viewPreferences?.storage?.exportFormat).toBe("png");

      // Step D: Pinned presetId ignores working edits
      seenSeedFormats.length = 0;
      seenFleshFormats.length = 0;
      seenTurnPromptConfigs.length = 0;

      const stepDRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: {
          name: "Pinned",
          setting: "Neon",
          presetId: "noir",
          openingMode: "fleshedOut",
        },
      });
      expect(stepDRes.statusCode).toBe(201);
      expect(seenSeedFormats).toHaveLength(1);
      expect(seenFleshFormats).toHaveLength(1);
      expect(seenTurnPromptConfigs).toHaveLength(1);
      expect(seenSeedFormats[0]?.sections[0]?.name).toBe("NoirSec");
      expect(seenFleshFormats[0]?.sections[0]?.name).toBe("NoirSec");
      expect(
        seenTurnPromptConfigs[0]?.characterFormat?.sections[0]?.name,
      ).toBe("NoirSec");
      expect(seenTurnPromptConfigs[0]?.assistantPrefill).toBe("NoirPrefill");
      expect(seenTurnPromptConfigs[0]?.modules.turn[0]?.content).toBe(
        "System prompt from noir",
      );

      // Step E: Unpinned generate (omitted presetId) uses live working config
      seenSeedFormats.length = 0;
      seenFleshFormats.length = 0;
      seenTurnPromptConfigs.length = 0;

      const stepERes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: {
          name: "UnpinnedWorking",
          setting: "Neon",
          openingMode: "fleshedOut",
        },
      });
      expect(stepERes.statusCode).toBe(201);
      expect(seenSeedFormats).toHaveLength(1);
      expect(seenFleshFormats).toHaveLength(1);
      expect(seenTurnPromptConfigs).toHaveLength(1);
      expect(seenSeedFormats[0]?.sections[0]?.name).toBe("WorkingSec");
      expect(seenFleshFormats[0]?.sections[0]?.name).toBe("WorkingSec");
      expect(
        seenTurnPromptConfigs[0]?.characterFormat?.sections[0]?.name,
      ).toBe("WorkingSec");
      expect(seenTurnPromptConfigs[0]?.assistantPrefill).toBe("WorkingPrefill");
      expect(seenTurnPromptConfigs[0]?.modules.turn[0]?.content).toBe(
        "LIVE WORKING",
      );

      // Step F: Switch active preset to noir, verify unpinned generate and preserved settings
      const switchRes = await app.inject({
        method: "PUT",
        url: "/api/prompt-config/active",
        payload: { presetId: "noir" },
      });
      expect(switchRes.statusCode).toBe(200);

      seenSeedFormats.length = 0;
      seenFleshFormats.length = 0;
      seenTurnPromptConfigs.length = 0;

      const stepFGenRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: {
          name: "AfterSwitch",
          setting: "Neon",
          openingMode: "fleshedOut",
        },
      });
      expect(stepFGenRes.statusCode).toBe(201);
      expect(seenSeedFormats).toHaveLength(1);
      expect(seenFleshFormats).toHaveLength(1);
      expect(seenTurnPromptConfigs).toHaveLength(1);
      expect(seenSeedFormats[0]?.sections[0]?.name).toBe("NoirSec");
      expect(seenFleshFormats[0]?.sections[0]?.name).toBe("NoirSec");
      expect(
        seenTurnPromptConfigs[0]?.characterFormat?.sections[0]?.name,
      ).toBe("NoirSec");
      expect(seenTurnPromptConfigs[0]?.assistantPrefill).toBe("NoirPrefill");
      expect(seenTurnPromptConfigs[0]?.modules.turn[0]?.content).toBe(
        "System prompt from noir",
      );

      const getSettingsRes = await app.inject({
        method: "GET",
        url: "/api/settings",
      });
      expect(getSettingsRes.statusCode).toBe(200);
      const settingsBody = getSettingsRes.json();
      expect(settingsBody.activePresetId).toBe("noir");
      expect(settingsBody.themeMode).toBe("light");
      expect(settingsBody.workspaceWidthPercent).toBe(90);
      expect(settingsBody.viewPreferences.chat).toMatchObject({
        showDebug: false,
        messageFontSize: "lg",
        choicesEnabled: true,
      });
      expect(settingsBody.viewPreferences.library.viewMode).toBe("list");
      expect(settingsBody.viewPreferences.storage.exportFormat).toBe("png");
    } finally {
      await app.close();
    }
  });

  it("BUG-108: POST /api/playthroughs/generate accepts explicit presetId: null as unpinned via parseRouteBody", async () => {
    const root = makeDir("bl-gen-null-preset-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = root;
    const defaultPreset = makePreset(
      "default",
      "Default",
      "DefaultSec",
      "DefPrefill",
    );
    writeFileSync(
      join(settingsDir, "prompt-presets.json"),
      JSON.stringify([defaultPreset], null, 2),
    );
    const stubProvider: TurnProvider = {
      generateTurn: async () => ({
        turn: { narrative: "Opening.", statePatch: {} },
      }),
      generateScenarioSeed: async () => ({
        character: { name: "Mara", content: "[DefaultSec]\nLead." },
        startingWorldState: [],
        items: [],
        additionalCharacters: [],
        openingText: "Quick opening.",
      }),
      generateCharacterSheet: async () => "[DefaultSec]\nLead.",
      refineCharacterSheet: async () => "",
      reformatCharacterSheet: async () => "",
      suggestCharacterTags: async () => [],
      suggestPlaythroughTags: async () => [],
      brainstormCharacter: async () => ({ reply: "" }),
      summarizeChapter: async () => ({
        name: "Ch",
        shortDescription: "Short",
        fullSummary: "Full",
      }),
      compactStorySoFar: async () => ({ summary: "" }),
      generateNewCharacter: async () => ({
        name: "Stub",
        description: "Stub",
        storyRole: "Stranger",
      }),
    };
    const manager = new ProviderManager(settingsDir);
    vi.spyOn(manager, "getProvider").mockReturnValue(stubProvider);
    vi.spyOn(manager, "getContextWindow").mockReturnValue(32768);

    const app = Fastify();
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      personasDir: join(root, "personas"),
      charactersDir: join(root, "characters"),
      lorebooksDir: join(root, "lorebooks"),
      imagesDir: join(root, "images"),
      manager,
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: {
          name: "ExplicitNull",
          setting: "Neon",
          presetId: null,
          openingMode: "quick",
        },
      });
      expect(res.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  describe("migrateLegacySettingsTaskOverrides & providerRegistry normalization", () => {
    it("returns false when user-settings.json is missing and does not create providers.json", () => {
      const dir = makeDir("bl-migrate-missing-");
      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(false);
      expect(existsSync(join(dir, "providers.json"))).toBe(false);
    });

    it.each([
      "{corrupt",
      "null",
      "[1,2,3]",
      "42",
      '{"viewPreferences":{"library":"bad"}}',
    ])(
      "returns false without throwing or creating providers.json for malformed input: %s",
      (rawJson) => {
        const dir = makeDir("bl-migrate-malformed-");
        writeFileSync(join(dir, "user-settings.json"), rawJson);

        let result: boolean | undefined;
        expect(() => {
          result = migrateLegacySettingsTaskOverrides(dir);
        }).not.toThrow();
        expect(result).toBe(false);
        expect(existsSync(join(dir, "providers.json"))).toBe(false);
      },
    );

    it("strips non-string brainstormTextProviderId with array viewPreferences without throwing or creating providers.json", () => {
      const dir = makeDir("bl-migrate-nonstring-legacy-");
      writeFileSync(
        join(dir, "user-settings.json"),
        '{"viewPreferences":[],"brainstormTextProviderId":123}',
      );

      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(true);
      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(false);
      expect(existsSync(join(dir, "providers.json"))).toBe(false);
      const cleaned = JSON.parse(
        readFileSync(join(dir, "user-settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect("brainstormTextProviderId" in cleaned).toBe(false);
    });

    it("strips whitespace/null legacy keys once, preserves viewMode, returns false on second call, and never creates providers.json", () => {
      const dir = makeDir("bl-migrate-empty-legacy-");
      writeFileSync(
        join(dir, "user-settings.json"),
        JSON.stringify({
          brainstormTextProviderId: "   ",
          viewPreferences: {
            library: {
              characterConvertProviderId: null,
              viewMode: "list",
            },
          },
        }),
      );

      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(true);
      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(false);
      expect(existsSync(join(dir, "providers.json"))).toBe(false);

      const cleaned = JSON.parse(
        readFileSync(join(dir, "user-settings.json"), "utf8"),
      ) as {
        brainstormTextProviderId?: unknown;
        viewPreferences?: {
          library?: Record<string, unknown>;
        };
      };
      expect("brainstormTextProviderId" in cleaned).toBe(false);
      expect(
        "characterConvertProviderId" in (cleaned.viewPreferences?.library ?? {}),
      ).toBe(false);
      expect(cleaned.viewPreferences?.library?.viewMode).toBe("list");
    });

    it("preserves explicit-null and newer overrides in providers.json while stripping stale legacy keys idempotently", () => {
      const dir = makeDir("bl-migrate-preserve-");
      writeFileSync(
        join(dir, "providers.json"),
        JSON.stringify({
          schemaVersion: 2,
          activeTextProviderId: "",
          activeImageProviderId: "",
          taskProviders: {
            brainstorm: null,
            characterConvert: "conn-newer",
          },
          connections: [],
        }),
      );
      writeFileSync(
        join(dir, "user-settings.json"),
        JSON.stringify({
          brainstormTextProviderId: "conn-stale",
          activePresetId: "noir",
          viewPreferences: {
            library: {
              viewMode: "grid",
              characterConvertProviderId: "conn-old",
            },
          },
        }),
      );

      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(true);
      expect(migrateLegacySettingsTaskOverrides(dir)).toBe(false);

      expect(getRegistry(dir).taskProviders).toEqual({
        brainstorm: null,
        characterConvert: "conn-newer",
      });

      const cleaned = JSON.parse(
        readFileSync(join(dir, "user-settings.json"), "utf8"),
      ) as {
        activePresetId?: string;
        brainstormTextProviderId?: unknown;
        viewPreferences?: {
          library?: Record<string, unknown>;
        };
      };
      expect("brainstormTextProviderId" in cleaned).toBe(false);
      expect(
        "characterConvertProviderId" in (cleaned.viewPreferences?.library ?? {}),
      ).toBe(false);
      expect(cleaned.activePresetId).toBe("noir");
      expect(cleaned.viewPreferences?.library?.viewMode).toBe("grid");
    });

    it("normalizes taskProviders on getRegistry(dir) and via setTaskProviderOverrides", () => {
      const dir = makeDir("bl-norm-task-providers-");
      writeFileSync(
        join(dir, "providers.json"),
        JSON.stringify({
          schemaVersion: 2,
          activeTextProviderId: "",
          activeImageProviderId: "",
          taskProviders: {
            generation: "  conn-1  ",
            brainstorm: "",
            characterConvert: 99,
            chapter: null,
          },
          generationTextProviderId: "legacy-gen",
          connections: [],
        }),
      );

      const reg = getRegistry(dir);
      // Invalid characterConvert: 99 enters the schema-salvage path, which
      // normalizes legacy mirrors (character/tag -> null), trims generation,
      // preserves chapter: null, and drops blank/invalid brainstorm & characterConvert.
      expect(reg.taskProviders).toEqual({
        generation: "conn-1",
        chapter: null,
        character: null,
        tag: null,
      });
      expect("brainstorm" in reg.taskProviders).toBe(false);
      expect("characterConvert" in reg.taskProviders).toBe(false);
      expect(reg.generationTextProviderId).toBe("conn-1");

      const manager = new ProviderManager(dir);
      manager.setTaskProviderOverrides({
        generation: "  conn-2  ",
        brainstorm: "   ",
      });
      expect(getRegistry(dir).taskProviders).toEqual({
        generation: "conn-2",
        chapter: null,
        character: null,
        tag: null,
        brainstorm: null,
      });
    });
  });

  it("Character routes (/brainstorm, /convert, /reformat) & /api/settings/brainstorm enforce explicit > taskProviders[task] > active and block stale brainstormTextProviderId resurrection when taskProviders.brainstorm === null", async () => {
    const root = makeDir("bl-char-provider-precedence-");
    const settingsDir = join(root, "settings");
    const charactersDir = join(root, "characters");
    const dataDir = join(root, "playthroughs");

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        requestedUrls.push(url);
        const bodyText = typeof init?.body === "string" ? init.body : "";
        const content = bodyText.includes('"response_format"')
          ? JSON.stringify({ content: "[Personality]\nSharp and calm." })
          : "[Personality]\nSharp and calm.";
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: { content },
              },
            ],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      },
    );

    const manager = new ProviderManager(
      settingsDir,
      {},
      fetchMock as unknown as typeof fetch,
    );

    const connActive = manager.createConnection({
      label: "conn-active",
      kind: "text",
      baseUrl: "http://127.0.0.1:1001/v1",
      model: "model-active",
    });
    const connTask = manager.createConnection({
      label: "conn-task",
      kind: "text",
      baseUrl: "http://127.0.0.1:1002/v1",
      model: "model-task",
    });
    const connExplicit = manager.createConnection({
      label: "conn-explicit",
      kind: "text",
      baseUrl: "http://127.0.0.1:1003/v1",
      model: "model-explicit",
    });

    manager.setActiveConnection(connActive.id);
    manager.setTaskProviderOverrides({
      brainstorm: null,
      characterConvert: connTask.id,
    });

    writeFileSync(
      join(settingsDir, "user-settings.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          brainstormTextProviderId: "conn-stale",
        },
        null,
        2,
      ),
    );

    const app = Fastify();
    await app.register(settingsRoutes, { settingsDir, manager });
    await app.register(characterRoutes, {
      dataDir,
      charactersDir,
      settingsDir,
      providerManager: manager,
    });

    try {
      const createBlRes = await app.inject({
        method: "POST",
        url: "/api/characters",
        payload: {
          name: "Elara",
          content: "[Personality]\nCalm under fire.",
        },
      });
      expect(createBlRes.statusCode).toBe(201);
      const blChar = createBlRes.json() as { id: string };

      const createCcv2Res = await app.inject({
        method: "POST",
        url: "/api/characters",
        payload: {
          name: "Lyra",
          content: "Witty rogue from the northern docks.",
        },
      });
      expect(createCcv2Res.statusCode).toBe(201);
      const ccv2Char = createCcv2Res.json() as { id: string };
      const marked = updateCharacterTemplateRecord(
        ccv2Char.id,
        { format: "ccv2" },
        charactersDir,
      );
      expect(marked?.format).toBe("ccv2");

      expect(manager.hasExplicitTaskProvider("brainstorm")).toBe(true);
      expect(manager.taskProviderId("brainstorm")).toBeNull();

      const getBrainstormRes = await app.inject({
        method: "GET",
        url: "/api/settings/brainstorm",
      });
      expect(getBrainstormRes.statusCode).toBe(200);
      expect(getBrainstormRes.json().textProviderId).toBeNull();

      requestedUrls.length = 0;
      const brainstormActiveRes = await app.inject({
        method: "POST",
        url: "/api/characters/brainstorm",
        payload: {
          character: {
            name: "Elara",
            content: "[Personality]\nCalm under fire.",
          },
          userMessage: "Suggest a habit.",
        },
      });
      expect(brainstormActiveRes.statusCode).toBe(200);
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:1001/v1/chat/completions",
      ]);

      requestedUrls.length = 0;
      const brainstormExplicitRes = await app.inject({
        method: "POST",
        url: "/api/characters/brainstorm",
        payload: {
          character: {
            name: "Elara",
            content: "[Personality]\nCalm under fire.",
          },
          userMessage: "Suggest a habit.",
          providerId: connExplicit.id,
        },
      });
      expect(brainstormExplicitRes.statusCode).toBe(200);
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:1003/v1/chat/completions",
      ]);

      requestedUrls.length = 0;
      const convertTaskRes = await app.inject({
        method: "POST",
        url: `/api/characters/${ccv2Char.id}/convert`,
        payload: {
          action: "generate",
          providerId: "   ",
        },
      });
      expect(convertTaskRes.statusCode).toBe(200);
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:1002/v1/chat/completions",
      ]);

      requestedUrls.length = 0;
      const convertExplicitRes = await app.inject({
        method: "POST",
        url: `/api/characters/${ccv2Char.id}/convert`,
        payload: {
          action: "generate",
          providerId: connExplicit.id,
        },
      });
      expect(convertExplicitRes.statusCode).toBe(200);
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:1003/v1/chat/completions",
      ]);

      requestedUrls.length = 0;
      const reformatTaskRes = await app.inject({
        method: "POST",
        url: `/api/characters/${blChar.id}/reformat`,
        payload: {
          action: "generate",
          providerId: "   ",
        },
      });
      expect(reformatTaskRes.statusCode).toBe(200);
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:1002/v1/chat/completions",
      ]);

      requestedUrls.length = 0;
      const reformatExplicitRes = await app.inject({
        method: "POST",
        url: `/api/characters/${blChar.id}/reformat`,
        payload: {
          action: "generate",
          providerId: connExplicit.id,
        },
      });
      expect(reformatExplicitRes.statusCode).toBe(200);
      expect(requestedUrls).toEqual([
        "http://127.0.0.1:1003/v1/chat/completions",
      ]);

      const putBrainstormRes = await app.inject({
        method: "PUT",
        url: "/api/settings/brainstorm",
        payload: { textProviderId: null },
      });
      expect(putBrainstormRes.statusCode).toBe(200);
      expect(putBrainstormRes.json().textProviderId).toBeNull();

      const rawSettings = JSON.parse(
        readFileSync(join(settingsDir, "user-settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect("brainstormTextProviderId" in rawSettings).toBe(false);
      expect(
        loadAppSettings(settingsDir).brainstormTextProviderId,
      ).toBeUndefined();
      expect(getRegistry(settingsDir).taskProviders?.brainstorm).toBeNull();
    } finally {
      await app.close();
    }
  });
});
