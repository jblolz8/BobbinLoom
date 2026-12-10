import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ImageGenerationSettingsSchema,
  type CharacterFormat,
  type PromptConfig,
  type PromptPreset,
} from "../src/schemas";
import { saveAppSettings } from "../src/server/appSettingsStore";
import { resolveEffectivePromptConfig } from "../src/server/promptConfigStore";
import { ProviderManager } from "../src/server/providerManager";
import type { TurnProvider } from "../src/server/provider";
import { playthroughRoutes } from "../src/server/routes/playthroughs";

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

describe("resolveEffectivePromptConfig & /api/playthroughs/generate precedence (ADR-0003)", () => {
  it("returns live Working Prompt Config (including unsaved edits & all PromptConfig fields) when presetId is null/absent", () => {
    const dir = makeDir("bl-prompt-cfg-");
    const savedDefault = makePreset(
      "default",
      "Default",
      "SavedSection",
      "SavedPrefill",
    );
    writeFileSync(
      join(dir, "prompt-presets.json"),
      JSON.stringify([savedDefault], null, 2),
    );
    const unsavedWorking: PromptConfig = {
      modules: {
        turn: [
          {
            id: "mod_working",
            name: "Working Override",
            description: "Working",
            order: 1,
            role: "system",
            content: "LIVE UNSAVED WORKING CONFIG",
            enabled: true,
          },
        ],
      },
      characterFormat: {
        sections: [
          {
            name: "UnsavedSection",
            order: 1,
            instruction: "Unsaved",
            examples: ["Unsaved"],
            exampleBody: "Unsaved",
            inline: true,
          },
        ],
      },
      squashSystemMessages: true,
      assistantPrefill: "WorkingPrefill",
      regexScripts: savedDefault.regexScripts,
    };
    saveAppSettings(dir, {
      activePresetId: "default",
      promptConfig: unsavedWorking,
    });

    const resolvedNull = resolveEffectivePromptConfig(dir, null);
    expect(resolvedNull).not.toBeNull();
    expect(resolvedNull!.promptConfig.modules.turn[0]?.content).toBe(
      "LIVE UNSAVED WORKING CONFIG",
    );
    expect(resolvedNull!.promptConfig.squashSystemMessages).toBe(true);
    expect(resolvedNull!.promptConfig.assistantPrefill).toBe("WorkingPrefill");
    expect(resolvedNull!.promptConfig.regexScripts).toHaveLength(1);
    expect(
      resolvedNull!.promptConfig.characterFormat?.sections[0]?.name,
    ).toBe("UnsavedSection");
  });

  it("returns full saved preset PromptConfig when pinned (ignoring unsaved Working Prompt Config) and null when missing", () => {
    const dir = makeDir("bl-prompt-pinned-");
    const defaultPreset = makePreset(
      "default",
      "Default",
      "DefaultSec",
      "DefPrefill",
    );
    const pinnedPreset = makePreset("noir", "Noir", "NoirSec", "NoirPrefill");
    writeFileSync(
      join(dir, "prompt-presets.json"),
      JSON.stringify([defaultPreset, pinnedPreset], null, 2),
    );
    saveAppSettings(dir, {
      activePresetId: "default",
      promptConfig: {
        modules: {
          turn: [
            {
              id: "unsaved",
              name: "Unsaved",
              description: "Scratch",
              order: 1,
              role: "system",
              content: "SCRATCHPAD",
              enabled: true,
            },
          ],
        },
      },
    });

    const resolved = resolveEffectivePromptConfig(dir, "noir");
    expect(resolved).not.toBeNull();
    expect(resolved!.id).toBe("noir");
    expect(resolved!.name).toBe("Noir");
    expect(resolved!.promptConfig.modules.turn[0]?.content).toBe(
      "System prompt from noir",
    );
    expect(resolved!.promptConfig.squashSystemMessages).toBe(true);
    expect(resolved!.promptConfig.assistantPrefill).toBe("NoirPrefill");
    expect(resolved!.promptConfig.regexScripts?.[0]?.id).toBe("rx_noir");
    expect(resolved!.promptConfig.imageGeneration?.positivePrefix).toBe(
      "style_noir",
    );

    expect(resolveEffectivePromptConfig(dir, "does-not-exist")).toBeNull();
  });

  it("POST /api/playthroughs/generate passes the same pinned preset PromptConfig to seed, flesh-out, and opening turn", async () => {
    const root = makeDir("bl-gen-preset-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = root;
    const defaultPreset = makePreset(
      "default",
      "Default",
      "DefaultSec",
      "DefPrefill",
    );
    const pinnedPreset = makePreset("noir", "Noir", "NoirSec", "NoirPrefill");
    writeFileSync(
      join(settingsDir, "prompt-presets.json"),
      JSON.stringify([defaultPreset, pinnedPreset], null, 2),
    );
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: {
        modules: {
          turn: [
            {
              id: "scratch",
              name: "Scratch",
              description: "Scratch",
              order: 1,
              role: "system",
              content: "UNSAVED GLOBAL SCRATCHPAD",
              enabled: true,
            },
          ],
        },
      },
    });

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
            content: "[NoirSec]\nLead investigator.",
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
        return "[NoirSec]\nSharp coat and sharper memory.";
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
      const missingRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: { name: "Missing", setting: "Test", presetId: "nope" },
      });
      expect(missingRes.statusCode).toBe(404);

      const okRes = await app.inject({
        method: "POST",
        url: "/api/playthroughs/generate",
        payload: {
          name: "Pinned Run",
          setting: "Rainy noir alley",
          presetId: "noir",
          openingMode: "fleshedOut",
        },
      });
      expect(okRes.statusCode).toBe(201);
      expect(seenSeedFormats[0]?.sections[0]?.name).toBe("NoirSec");
      expect(seenFleshFormats[0]?.sections[0]?.name).toBe("NoirSec");
      expect(seenTurnPromptConfigs[0]?.modules.turn[0]?.content).toBe(
        "System prompt from noir",
      );
      expect(seenTurnPromptConfigs[0]?.assistantPrefill).toBe("NoirPrefill");
      expect(seenTurnPromptConfigs[0]?.squashSystemMessages).toBe(true);
      expect(seenTurnPromptConfigs[0]?.regexScripts?.[0]?.id).toBe("rx_noir");
    } finally {
      await app.close();
    }
  });
});
