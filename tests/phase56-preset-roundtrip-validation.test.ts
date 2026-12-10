import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../src/engine/characterFormat";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import { tryImportNativePromptPreset } from "../src/engine/nativePromptPresetImport";
import {
  buildExportablePromptPreset,
  modulesEqual,
  normalizePresetForEditor,
  normalizePromptConfigForEditor,
  promptConfigDiffers,
} from "../src/engine/promptEditorState";
import type {
  PromptConfig,
  PromptPreset,
  PromptPresetModule,
  RegexScript,
} from "../src/schemas";
import { presetRoutes } from "../src/server/routes/presets";
import { promptConfigRoutes } from "../src/server/routes/promptConfig";
import { settingsRoutes } from "../src/server/routes/settings";

const tempDirs: string[] = [];

function makeTempSettingsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase56-"));
  tempDirs.push(dir);
  return dir;
}

function seedReadonlyDefaultPreset(dir: string): string {
  const seeded: PromptPreset[] = [
    {
      id: "default",
      name: "Default",
      readonly: true,
      modules: { turn: [] },
      characterFormat: structuredClone(DEFAULT_CHARACTER_FORMAT),
      imageGeneration: structuredClone(DEFAULT_IMAGE_GENERATION_SETTINGS),
    },
  ];
  const raw = JSON.stringify(seeded, null, 2);
  writeFileSync(join(dir, "prompt-presets.json"), raw, "utf8");
  return raw;
}

async function createRouteTestApp(settingsDir: string) {
  const app = Fastify();
  await app.register(presetRoutes, { settingsDir });
  await app.register(settingsRoutes, { settingsDir });
  await app.register(promptConfigRoutes, { settingsDir });
  await app.ready();
  return app;
}

function makeModule(
  overrides: Partial<PromptPresetModule> & Pick<PromptPresetModule, "id" | "order">,
): PromptPresetModule {
  return {
    name: `Entry ${overrides.id}`,
    description: `Description for ${overrides.id}`,
    content: `Content for ${overrides.id}`,
    enabled: true,
    role: "system",
    injectionPosition: 0,
    ...overrides,
  };
}

function makeRegexScript(
  overrides: Partial<RegexScript> & Pick<RegexScript, "id" | "scriptName">,
): RegexScript {
  return {
    findRegex: "/\\bfoo\\b/g",
    replaceString: "bar",
    trimStrings: ["foo"],
    placement: [2],
    disabled: false,
    markdownOnly: false,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
    ...overrides,
  };
}

function moduleSequenceSignature(modules: readonly PromptPresetModule[]) {
  return modules.map((m) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    content: m.content,
    order: m.order,
    enabled: m.enabled,
    role: m.role ?? "system",
    marker: Boolean(m.marker),
    injectionPosition: m.injectionPosition ?? 0,
    injectionDepth: m.injectionPosition === 1 ? (m.injectionDepth ?? 4) : null,
    injectionOrder: m.injectionPosition === 1 ? (m.injectionOrder ?? 100) : null,
  }));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("phase 5.6 preset round-trip & route validation", () => {
  it("validates tryImportNativePromptPreset boundaries and buildExportablePromptPreset defaults", () => {
    // Non-native outer shapes must return null so callers fall back to ST import.
    for (const nonNative of [
      null,
      42,
      [],
      { prompts: [] },
      { modules: [] },
      { modules: { turn: "bad" } },
    ]) {
      expect(
        tryImportNativePromptPreset(nonNative, "fallback.prompt-preset.json", {
          id: "preset_non_native",
        }),
      ).toBeNull();
    }

    // Boundary native preset: whitespace name falls back to filename without suffix,
    // readonly: true is stripped to false, and 0 boundary image limits are preserved.
    const boundaryImported = tryImportNativePromptPreset(
      {
        id: "ignored_original_id",
        name: "   ",
        readonly: true,
        modules: {
          turn: [
            makeModule({
              id: "boundary_in_chat",
              order: 0,
              role: "assistant",
              injectionPosition: 1,
              injectionDepth: 0,
              injectionOrder: 0,
            }),
          ],
        },
        imageGeneration: {
          ...DEFAULT_IMAGE_GENERATION_SETTINGS,
          promptCharacterLimit: 0,
          historyMessages: 0,
        },
      },
      "Boundary Smoke.prompt-preset.json",
      { id: "preset_boundary" },
    );

    expect(boundaryImported).not.toBeNull();
    expect(boundaryImported!.preset.id).toBe("preset_boundary");
    expect(boundaryImported!.preset.name).toBe("Boundary Smoke");
    expect(boundaryImported!.preset.readonly).toBe(false);
    expect(
      boundaryImported!.preset.imageGeneration?.promptCharacterLimit,
    ).toBe(0);
    expect(boundaryImported!.preset.imageGeneration?.historyMessages).toBe(0);
    expect(boundaryImported!.report.presetName).toBe("Boundary Smoke");
    expect(boundaryImported!.report.inChatEntries).toBe(1);

    // Invalid native payloads (modules.turn present, invalid schema) must throw actionable Errors.
    const invalidPayloads: Array<{ label: string; payload: unknown; fieldPattern: RegExp }> = [
      {
        label: "injectionPosition: 2",
        payload: {
          name: "Bad Pos",
          modules: { turn: [{ ...makeModule({ id: "m1", order: 1 }), injectionPosition: 2 }] },
        },
        fieldPattern: /injectionPosition/,
      },
      {
        label: "injectionDepth: -1",
        payload: {
          name: "Bad Neg Depth",
          modules: {
            turn: [
              makeModule({
                id: "m1",
                order: 1,
                injectionPosition: 1,
                injectionDepth: -1,
              }),
            ],
          },
        },
        fieldPattern: /injectionDepth/,
      },
      {
        label: "injectionDepth: 1.5",
        payload: {
          name: "Bad Float Depth",
          modules: {
            turn: [
              makeModule({
                id: "m1",
                order: 1,
                injectionPosition: 1,
                injectionDepth: 1.5,
              }),
            ],
          },
        },
        fieldPattern: /injectionDepth/,
      },
      {
        label: "order: NaN",
        payload: {
          name: "Bad Order NaN",
          modules: { turn: [makeModule({ id: "m1", order: Number.NaN })] },
        },
        fieldPattern: /order/,
      },
      {
        label: "historyMessages: 13",
        payload: {
          name: "Bad History Max",
          modules: { turn: [] },
          imageGeneration: {
            ...DEFAULT_IMAGE_GENERATION_SETTINGS,
            historyMessages: 13,
          },
        },
        fieldPattern: /historyMessages/,
      },
    ];

    for (const { label, payload, fieldPattern } of invalidPayloads) {
      expect(
        () =>
          tryImportNativePromptPreset(payload, "bad.prompt-preset.json", {
            id: "preset_bad",
          }),
        label,
      ).toThrow(/Invalid BobbinLoom Prompt Preset JSON/);
      expect(
        () =>
          tryImportNativePromptPreset(payload, "bad.prompt-preset.json", {
            id: "preset_bad",
          }),
        label,
      ).toThrow(fieldPattern);
    }

    // buildExportablePromptPreset(null, config) uses fallback filename/id/name and readonly: false.
    const baseConfig: PromptConfig = {
      modules: {
        turn: [makeModule({ id: "custom_sys", order: 1, content: "Follow scene rules." })],
      },
    };
    const exportedNull = buildExportablePromptPreset(null, baseConfig);
    expect(exportedNull.filename).toBe("custom-prompt-preset.prompt-preset.json");
    expect(exportedNull.preset.id).toBe("exported_preset");
    expect(exportedNull.preset.name).toBe("Custom Prompt Preset");
    expect(exportedNull.preset.readonly).toBe(false);
    expect(exportedNull.preset.squashSystemMessages).toBe(true);
    expect(exportedNull.preset.characterFormat).toEqual(DEFAULT_CHARACTER_FORMAT);
    expect(exportedNull.preset.imageGeneration).toEqual(
      DEFAULT_IMAGE_GENERATION_SETTINGS,
    );
    expect(exportedNull.preset.regexScripts).toEqual([]);
    expect(exportedNull.preset.modules.turn.map((m) => m.id)).toEqual([
      "custom_sys",
      "worldInfoBefore",
      "chatHistory",
      "worldRuntimeState",
      "worldInfoAfter",
      "outputFormat",
    ]);
  });

  it("round-trips a legacy 0-marker config through HTTP import, update, active config, and repeated export/import with Engine Marker idempotence", async () => {
    const dir = makeTempSettingsDir();
    const seededBytes = seedReadonlyDefaultPreset(dir);
    const app = await createRouteTestApp(dir);

    try {
      const legacyConfig: PromptConfig = {
        modules: {
          turn: [
            makeModule({
              id: "legacy_sys",
              name: "Legacy System",
              content: "Maintain consistent POV.",
              order: 1,
              enabled: true,
              role: "system",
              injectionPosition: 0,
            }),
            makeModule({
              id: "legacy_inchat",
              name: "Legacy In-Chat Note",
              content: "Keep tension high.",
              order: 2,
              enabled: true,
              role: "user",
              injectionPosition: 1,
              injectionDepth: 3,
              injectionOrder: 55,
            }),
          ],
        },
        squashSystemMessages: false,
        assistantPrefill: "<think>",
        characterFormat: {
          sections: [
            {
              name: "Species",
              order: 1,
              instruction: "Short species label.",
              examples: ["Human"],
              exampleBody: "Human",
              inline: true,
            },
            {
              name: "Notes",
              order: 2,
              instruction: "Two concise bullets.",
              examples: ["- Calm under pressure"],
              exampleBody: "- Calm under pressure\n- Carries a brass compass",
              inline: false,
            },
          ],
        },
        imageGeneration: {
          ...DEFAULT_IMAGE_GENERATION_SETTINGS,
          instruction: "Custom scene tag instruction.",
          instructionMode: "scene",
          positivePrefix: "watercolor, crisp ink",
          negativePrefix: "blurry, watermark",
          promptCharacterLimit: 900,
          includeState: false,
          includeCast: true,
          historyMessages: 4,
          includePreviousAnswer: true,
        },
        regexScripts: [
          makeRegexScript({
            id: "legacy_rx_1",
            scriptName: "Strip OOC",
            findRegex: "/\\(OOC:.*?\\)/g",
            replaceString: "",
            trimStrings: ["OOC:", "Note:"],
            placement: [1, 2],
            markdownOnly: true,
            runOnEdit: true,
            substituteRegex: 1,
            minDepth: 0,
            maxDepth: 5,
          }),
        ],
      };

      // Export #1 materializes all 5 canonical Engine Markers after the 2 legacy entries.
      const export1 = buildExportablePromptPreset(
        { id: "default", name: "Legacy Custom" },
        legacyConfig,
      );
      expect(export1.filename).toBe("legacy-custom.prompt-preset.json");
      expect(export1.preset.readonly).toBe(false);
      expect(export1.preset.modules.turn.map((m) => m.id)).toEqual([
        "legacy_sys",
        "legacy_inchat",
        "worldInfoBefore",
        "chatHistory",
        "worldRuntimeState",
        "worldInfoAfter",
        "outputFormat",
      ]);
      expect(export1.preset.modules.turn).toEqual(
        normalizePromptConfigForEditor(legacyConfig).modules.turn,
      );

      // Import #1 via HTTP POST /api/prompt-presets/import
      const import1Res = await app.inject({
        method: "POST",
        url: "/api/prompt-presets/import",
        payload: {
          filename: export1.filename,
          contents: JSON.parse(JSON.stringify(export1.preset)),
        },
      });
      expect(import1Res.statusCode).toBe(201);
      const import1Body = import1Res.json() as {
        preset: PromptPreset;
        report: {
          presetName: string;
          importedEntries: number;
          enabledEntries: number;
          inChatEntries: number;
          importedRegexScripts: number;
          skippedRegexScripts: number;
          hasAssistantPrefill: boolean;
        };
      };
      const imported1 = import1Body.preset;
      expect(imported1.id).toMatch(/^preset_/);
      expect(imported1.id).not.toBe("default");
      expect(imported1.readonly).toBe(false);
      expect(imported1.name).toBe("Legacy Custom");
      expect(imported1.squashSystemMessages).toBe(false);
      expect(imported1.assistantPrefill).toBe("<think>");
      expect(imported1.characterFormat).toEqual(legacyConfig.characterFormat);
      expect(imported1.imageGeneration).toEqual(legacyConfig.imageGeneration);
      expect(imported1.regexScripts).toHaveLength(1);
      expect(imported1.regexScripts![0].id).toMatch(/^rx_/);
      expect(imported1.regexScripts![0].id).not.toBe("legacy_rx_1");
      expect({
        ...imported1.regexScripts![0],
        id: "legacy_rx_1",
      }).toEqual(legacyConfig.regexScripts![0]);
      expect(modulesEqual(export1.preset.modules, imported1.modules)).toBe(true);
      expect(import1Body.report).toMatchObject({
        presetName: "Legacy Custom",
        importedEntries: 7,
        enabledEntries: 7,
        inChatEntries: 1,
        importedRegexScripts: 1,
        skippedRegexScripts: 0,
        hasAssistantPrefill: true,
      });

      // PUT /api/prompt-presets/:id update
      const updatedModules = imported1.modules.turn.map((m) =>
        m.id === "legacy_sys"
          ? { ...m, content: "Maintain strict third-person POV." }
          : { ...m },
      );
      const putRes = await app.inject({
        method: "PUT",
        url: `/api/prompt-presets/${imported1.id}`,
        payload: {
          name: "Legacy Custom Edited",
          assistantPrefill: "<think>\n",
          modules: { turn: updatedModules },
        },
      });
      expect(putRes.statusCode).toBe(200);
      const updatedPreset = putRes.json() as PromptPreset;
      expect(updatedPreset.name).toBe("Legacy Custom Edited");
      expect(updatedPreset.assistantPrefill).toBe("<think>\n");
      expect(normalizePresetForEditor(updatedPreset).modules.turn).toEqual(
        updatedPreset.modules.turn,
      );

      // PUT /api/prompt-config/active -> GET /api/prompt-config
      const activate1Res = await app.inject({
        method: "PUT",
        url: "/api/prompt-config/active",
        payload: { presetId: imported1.id },
      });
      expect(activate1Res.statusCode).toBe(200);

      const getConfig1Res = await app.inject({
        method: "GET",
        url: "/api/prompt-config",
      });
      expect(getConfig1Res.statusCode).toBe(200);
      const configState1 = getConfig1Res.json() as {
        activePresetId: string;
        promptConfig: PromptConfig;
      };
      expect(configState1.activePresetId).toBe(imported1.id);
      expect(promptConfigDiffers(configState1.promptConfig, updatedPreset)).toBe(
        false,
      );

      // Re-Export #2 -> Re-Import #2 -> Activate -> Re-Export #3
      const export2 = buildExportablePromptPreset(
        { id: updatedPreset.id, name: updatedPreset.name },
        configState1.promptConfig,
      );
      expect(promptConfigDiffers(configState1.promptConfig, export2.preset)).toBe(
        false,
      );

      const import2Res = await app.inject({
        method: "POST",
        url: "/api/prompt-presets/import",
        payload: {
          filename: export2.filename,
          contents: JSON.parse(JSON.stringify(export2.preset)),
        },
      });
      expect(import2Res.statusCode).toBe(201);
      const imported2 = (import2Res.json() as { preset: PromptPreset }).preset;
      expect(imported2.id).toMatch(/^preset_/);
      expect(imported2.id).not.toBe(imported1.id);
      expect(imported2.readonly).toBe(false);
      expect(modulesEqual(export2.preset.modules, imported2.modules)).toBe(true);

      const activate2Res = await app.inject({
        method: "PUT",
        url: "/api/prompt-config/active",
        payload: { presetId: imported2.id },
      });
      expect(activate2Res.statusCode).toBe(200);

      const getConfig2Res = await app.inject({
        method: "GET",
        url: "/api/prompt-config",
      });
      expect(getConfig2Res.statusCode).toBe(200);
      const configState2 = getConfig2Res.json() as {
        activePresetId: string;
        promptConfig: PromptConfig;
      };
      expect(promptConfigDiffers(configState2.promptConfig, imported2)).toBe(
        false,
      );

      const export3 = buildExportablePromptPreset(
        { id: imported2.id, name: imported2.name },
        configState2.promptConfig,
      );
      expect(promptConfigDiffers(configState2.promptConfig, export3.preset)).toBe(
        false,
      );
      expect(promptConfigDiffers(imported2, export3.preset)).toBe(false);

      // Engine Markers & entries stay identical in exact order across export/import cycles.
      const expectedSequence = moduleSequenceSignature(updatedPreset.modules.turn);
      expect(moduleSequenceSignature(export2.preset.modules.turn)).toEqual(
        expectedSequence,
      );
      expect(moduleSequenceSignature(imported2.modules.turn)).toEqual(
        expectedSequence,
      );
      expect(moduleSequenceSignature(export3.preset.modules.turn)).toEqual(
        expectedSequence,
      );

      // Seeded readonly prompt-presets.json remains byte-identical.
      expect(readFileSync(join(dir, "prompt-presets.json"), "utf8")).toBe(
        seededBytes,
      );
    } finally {
      await app.close();
    }
  });

  it("rejects malformed native import with 400 and enforces 403 guards on readonly default preset without disk mutation", async () => {
    const dir = makeTempSettingsDir();
    const seededBytes = seedReadonlyDefaultPreset(dir);
    const app = await createRouteTestApp(dir);

    try {
      // Seed one user preset so user-prompt-presets.json exists and can be pinned byte-for-byte.
      const seedUserRes = await app.inject({
        method: "POST",
        url: "/api/prompt-presets",
        payload: { name: "Existing User Preset" },
      });
      expect(seedUserRes.statusCode).toBe(201);
      const userPresetsBefore = readFileSync(
        join(dir, "user-prompt-presets.json"),
        "utf8",
      );

      // Malformed native import: modules.turn exists with injectionPosition: 2 -> 400
      const badImportRes = await app.inject({
        method: "POST",
        url: "/api/prompt-presets/import",
        payload: {
          filename: "malformed.prompt-preset.json",
          contents: {
            name: "Broken Native",
            modules: {
              turn: [
                {
                  ...makeModule({ id: "bad_mod", order: 1 }),
                  injectionPosition: 2,
                },
              ],
            },
          },
        },
      });
      expect(badImportRes.statusCode).toBe(400);
      expect(badImportRes.json().error).toContain("injectionPosition");

      // Readonly guards on default preset -> 403
      const putDefaultRes = await app.inject({
        method: "PUT",
        url: "/api/prompt-presets/default",
        payload: { name: "Mutated Default", squashSystemMessages: false },
      });
      expect(putDefaultRes.statusCode).toBe(403);
      expect(putDefaultRes.json().error).toMatch(/read-only/i);

      const deleteDefaultRes = await app.inject({
        method: "DELETE",
        url: "/api/prompt-presets/default",
      });
      expect(deleteDefaultRes.statusCode).toBe(403);
      expect(deleteDefaultRes.json().error).toMatch(/read-only/i);

      // Default preset remains intact via GET and both disk files are untouched.
      const getDefaultRes = await app.inject({
        method: "GET",
        url: "/api/prompt-presets/default",
      });
      expect(getDefaultRes.statusCode).toBe(200);
      expect(getDefaultRes.json()).toMatchObject({
        id: "default",
        name: "Default",
        readonly: true,
      });
      expect(readFileSync(join(dir, "prompt-presets.json"), "utf8")).toBe(
        seededBytes,
      );
      expect(readFileSync(join(dir, "user-prompt-presets.json"), "utf8")).toBe(
        userPresetsBefore,
      );
    } finally {
      await app.close();
    }
  });

  it("returns 400 from parseRouteBody validation across preset and tag-taxonomy routes without mutating disk", async () => {
    const dir = makeTempSettingsDir();
    const seededBytes = seedReadonlyDefaultPreset(dir);
    const app = await createRouteTestApp(dir);

    try {
      const createRes = await app.inject({
        method: "POST",
        url: "/api/prompt-presets",
        payload: { name: "Valid Initial Preset" },
      });
      expect(createRes.statusCode).toBe(201);
      const userPresetId = (createRes.json() as PromptPreset).id;

      const taxonomyRes = await app.inject({
        method: "PUT",
        url: "/api/settings/tag-taxonomy",
        payload: {
          customCategories: [
            {
              id: "cat_mood",
              label: "Mood",
              prefixes: ["mood:"],
              color: "#336699",
            },
          ],
          tagOverrides: { "mood:tense": "cat_mood" },
        },
      });
      expect(taxonomyRes.statusCode).toBe(200);

      const userPresetsSnapshot = readFileSync(
        join(dir, "user-prompt-presets.json"),
        "utf8",
      );
      const userSettingsSnapshot = readFileSync(
        join(dir, "user-settings.json"),
        "utf8",
      );

      // POST /api/prompt-presets invalid bodies
      for (const badCreate of [{ name: "" }, { name: 123 }]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/prompt-presets",
          payload: badCreate,
        });
        expect(res.statusCode, JSON.stringify(badCreate)).toBe(400);
        expect(res.json().error).toContain("Invalid preset create request");
      }

      // PUT /api/prompt-presets/:id invalid bodies
      for (const badUpdate of [
        { imageGeneration: { historyMessages: 99 } },
        { modules: { turn: "malformed" } },
      ]) {
        const res = await app.inject({
          method: "PUT",
          url: `/api/prompt-presets/${userPresetId}`,
          payload: badUpdate,
        });
        expect(res.statusCode, JSON.stringify(badUpdate)).toBe(400);
        expect(res.json().error).toContain("Invalid preset update request");
      }

      // PUT /api/settings/tag-taxonomy invalid bodies
      for (const badTaxonomy of [
        { customCategories: "bad" },
        { tagOverrides: [1] },
      ]) {
        const res = await app.inject({
          method: "PUT",
          url: "/api/settings/tag-taxonomy",
          payload: badTaxonomy,
        });
        expect(res.statusCode, JSON.stringify(badTaxonomy)).toBe(400);
        expect(res.json().error).toContain("Invalid tag taxonomy config");
      }

      // All persisted files remain byte-identical after every 400 rejection.
      expect(readFileSync(join(dir, "prompt-presets.json"), "utf8")).toBe(
        seededBytes,
      );
      expect(readFileSync(join(dir, "user-prompt-presets.json"), "utf8")).toBe(
        userPresetsSnapshot,
      );
      expect(readFileSync(join(dir, "user-settings.json"), "utf8")).toBe(
        userSettingsSnapshot,
      );

      const rereadTaxonomy = await app.inject({
        method: "GET",
        url: "/api/settings/tag-taxonomy",
      });
      expect(rereadTaxonomy.statusCode).toBe(200);
      expect(rereadTaxonomy.json()).toEqual({
        tagTaxonomy: {
          customCategories: [
            {
              id: "cat_mood",
              label: "Mood",
              prefixes: ["mood:"],
              color: "#336699",
            },
          ],
          tagOverrides: { "mood:tense": "cat_mood" },
        },
      });
    } finally {
      await app.close();
    }
  });

  it("preserves a 125-entry + 40-regex-script preset across export/import round-trip with strict deep-copy isolation", () => {
    const roles = ["system", "user", "assistant"] as const;
    const markerIds = new Map<number, string>([
      [25, "worldInfoBefore"],
      [50, "chatHistory"],
      [75, "worldRuntimeState"],
      [100, "worldInfoAfter"],
      [124, "outputFormat"],
    ]);

    const turnModules: PromptPresetModule[] = Array.from(
      { length: 125 },
      (_, index) => {
        const markerId = markerIds.get(index);
        if (markerId) {
          return {
            id: markerId,
            name: `Marker ${markerId}`,
            description: `Canonical marker ${markerId}`,
            content: "",
            order: index + 1,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          };
        }
        const inChat = index % 3 === 0;
        return {
          id: `scale_entry_${String(index).padStart(3, "0")}`,
          name: `Scale Entry ${index}`,
          description: `Deterministic entry ${index}`,
          content: `Instruction payload #${index}`,
          order: index + 1,
          enabled: index % 5 !== 0,
          role: roles[index % roles.length],
          injectionPosition: inChat ? 1 : 0,
          ...(inChat
            ? {
                injectionDepth: index % 7,
                injectionOrder: 100 + index,
              }
            : {}),
        };
      },
    );

    const regexScripts: RegexScript[] = Array.from(
      { length: 40 },
      (_, index) =>
        makeRegexScript({
          id: `rx_scale_${String(index).padStart(2, "0")}`,
          scriptName: `Scale Script ${index}`,
          findRegex: `/token_${index}/g`,
          replaceString: `replacement_${index}`,
          trimStrings: [`trimA_${index}`, `trimB_${index}`],
          placement: index % 2 === 0 ? [1, 2] : [2, 5],
          disabled: index % 4 === 0,
          markdownOnly: index % 3 === 0,
          promptOnly: index % 3 === 1,
          runOnEdit: index % 2 === 1,
          substituteRegex: index % 3,
          minDepth: index % 2 === 0 ? 0 : null,
          maxDepth: index % 2 === 0 ? 10 + index : null,
        }),
    );

    const sourceConfig: PromptConfig = {
      modules: { turn: turnModules },
      characterFormat: structuredClone(DEFAULT_CHARACTER_FORMAT),
      imageGeneration: {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        positivePrefix: "anime style, sharp focus",
        promptCharacterLimit: 1024,
        historyMessages: 8,
      },
      squashSystemMessages: false,
      assistantPrefill: "<scene>",
      regexScripts,
    };
    const sourceSnapshot = structuredClone(sourceConfig);

    const exported = buildExportablePromptPreset(
      { id: "scale_preset", name: "Scale Preset 125" },
      sourceConfig,
    );
    expect(exported.filename).toBe("scale-preset-125.prompt-preset.json");
    expect(exported.preset.modules.turn).toHaveLength(125);
    expect(exported.preset.regexScripts).toHaveLength(40);
    expect(promptConfigDiffers(sourceConfig, exported.preset)).toBe(false);

    const imported = tryImportNativePromptPreset(
      exported.preset,
      exported.filename,
      { id: "preset_scale_imported" },
    );
    expect(imported).not.toBeNull();
    expect(imported!.preset.modules.turn).toHaveLength(125);
    expect(imported!.preset.regexScripts).toHaveLength(40);
    expect(imported!.report.importedEntries).toBe(125);
    expect(imported!.report.importedRegexScripts).toBe(40);
    expect(promptConfigDiffers(sourceConfig, imported!.preset)).toBe(false);
    expect(modulesEqual(sourceConfig.modules, imported!.preset.modules)).toBe(
      true,
    );

    const importedSnapshot = structuredClone(imported!.preset);

    // Mutate exported structures across every nested array/object.
    exported.preset.modules.turn[0].content = "MUTATED_EXPORT_CONTENT";
    exported.preset.modules.turn.push(
      makeModule({ id: "mutated_extra", order: 999 }),
    );
    exported.preset.regexScripts![0].trimStrings.push("MUTATED_TRIM");
    exported.preset.regexScripts![0].placement.push(6);
    exported.preset.characterFormat!.sections[0].examples.push("MUTATED_EXAMPLE");
    exported.preset.characterFormat!.sections.push({
      name: "Mutated Section",
      order: 99,
      instruction: "Mutated",
      examples: ["Mutated"],
      exampleBody: "Mutated",
      inline: false,
    });
    exported.preset.imageGeneration!.positivePrefix = "MUTATED_IMAGE_PREFIX";

    expect(sourceConfig).toEqual(sourceSnapshot);
    expect(imported!.preset).toEqual(importedSnapshot);

    // Mutate imported structures across every nested array/object.
    imported!.preset.modules.turn[0].name = "MUTATED_IMPORT_NAME";
    imported!.preset.modules.turn.pop();
    imported!.preset.regexScripts![0].trimStrings[0] = "MUTATED_IMPORT_TRIM";
    imported!.preset.regexScripts![0].placement[0] = 3;
    imported!.preset.characterFormat!.sections[0].name = "MUTATED_IMPORT_SEC";
    imported!.preset.characterFormat!.sections[0].examples[0] =
      "MUTATED_IMPORT_EX";
    imported!.preset.imageGeneration!.historyMessages = 0;

    expect(sourceConfig).toEqual(sourceSnapshot);
    expect(promptConfigDiffers(sourceConfig, sourceSnapshot)).toBe(false);
  });
});
