import { describe, expect, it } from "vitest";
import {
  detailedCharacterFormToPayload,
  instanceToDetailedCharacterForm,
  isPersonaFormDirty,
  normalizeDetailedCharacterForm,
  parseOptionalSeed,
} from "../src/client/engine/editorDrafts";
import {
  parseContentDispositionFilename,
  sanitizeFilenameSlug,
} from "../src/client/utils/download";
import { tryImportNativePromptPreset } from "../src/engine/nativePromptPresetImport";
import { buildExportablePromptPreset } from "../src/engine/promptEditorState";
import { createInitialPlaythrough } from "../src/engine/playthroughFactory";
import { DEFAULT_CHARACTER_FORMAT } from "../src/engine/characterFormat";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import type { PromptConfig } from "../src/schemas";

describe("editorDrafts (BUG-060, BUG-063 & Seed Pinning)", () => {
  it("emits explicit empty strings for cleared optional DetailedCharacterEditor fields (BUG-060)", () => {
    const pt = createInitialPlaythrough("Demo");
    const char = pt.characters[0]!;
    char.storyRole = "";
    const form = instanceToDetailedCharacterForm(char, pt, true);
    // Preserves explicitly cleared storyRole without re-injecting "Stranger"
    expect(form.storyRole).toBe("");

    form.storyRole = "   ";
    form.summary = "";
    form.mood = "";
    form.towardPlayer = "  ";
    form.memorySummary = "";
    form.content = "";

    const payload = detailedCharacterFormToPayload(form);
    expect(payload.storyRole).toBe("");
    expect(payload.summary).toBe("");
    expect(payload.description).toBe("");
    expect(payload.mood).toBe("");
    expect(payload.towardPlayer).toBe("");
    expect(payload.memorySummary).toBe("");
    expect(payload.content).toBe("");
    expect(payload.name).toBe(char.name);

    // Blank name stays undefined so server .min(1) isn't tripped unexpectedly
    const blankNamePayload = detailedCharacterFormToPayload({
      ...form,
      name: "   ",
    });
    expect(blankNamePayload.name).toBeUndefined();

    // Read-only CCv2 sheet omits content
    const roPayload = detailedCharacterFormToPayload(form, {
      readOnlySheet: true,
    });
    expect("content" in roPayload).toBe(false);

    // Post-save normalization trims scalars & replaces clothing
    const normalized = normalizeDetailedCharacterForm(
      { ...form, name: "  Mira  ", storyRole: "  Scout " },
      [{ slot: "Top", name: "cloak" }],
    );
    expect(normalized.name).toBe("Mira");
    expect(normalized.storyRole).toBe("Scout");
    expect(normalized.clothing).toEqual([{ slot: "Top", name: "cloak" }]);
  });

  it("detects PersonaEditor dirtiness across all fields in create and edit modes (BUG-063)", () => {
    const blank = {
      name: "",
      description: "",
      bodyType: "",
      appearance: "",
      isDefault: false,
    };
    expect(isPersonaFormDirty(blank, blank, "", "", true)).toBe(false);
    expect(
      isPersonaFormDirty(
        { ...blank, description: "Wanderer" },
        blank,
        "",
        "",
        true,
      ),
    ).toBe(true);
    expect(isPersonaFormDirty(blank, blank, "Top: jacket", "", true)).toBe(true);
    expect(
      isPersonaFormDirty({ ...blank, isDefault: true }, blank, "", "", true),
    ).toBe(true);

    const saved = {
      name: "Alex",
      description: "Traveler",
      bodyType: "Average",
      appearance: "Dark hair",
      isDefault: false,
    };
    expect(isPersonaFormDirty(saved, saved, "Top: coat", "Top: coat", false)).toBe(
      false,
    );
    expect(
      isPersonaFormDirty(
        { ...saved, appearance: "Short silver hair" },
        saved,
        "Top: coat",
        "Top: coat",
        false,
      ),
    ).toBe(true);
  });

  it("parses optional integer seeds cleanly while preserving 0 and -1", () => {
    expect(parseOptionalSeed("")).toEqual({ value: undefined, error: null });
    expect(parseOptionalSeed("   ")).toEqual({ value: undefined, error: null });
    expect(parseOptionalSeed("0")).toEqual({ value: 0, error: null });
    expect(parseOptionalSeed("-1")).toEqual({ value: -1, error: null });
    expect(parseOptionalSeed(" 424242 ")).toEqual({
      value: 424242,
      error: null,
    });
    expect(parseOptionalSeed("1.5").error).toBeTruthy();
    expect(parseOptionalSeed("abc").error).toBeTruthy();
    expect(parseOptionalSeed("99999999999999999999").error).toBeTruthy();
  });
});

describe("download helpers & native Prompt Preset export/import round-trip", () => {
  it("decodes Content-Disposition filenames safely and sanitizes slugs", () => {
    expect(
      parseContentDispositionFilename(
        'attachment; filename="mira-vane.chara.webp"',
        "fallback.webp",
      ),
    ).toBe("mira-vane.chara.webp");
    expect(
      parseContentDispositionFilename(
        "attachment; filename*=UTF-8''my%20story.blplay.zip",
        "fallback.zip",
      ),
    ).toBe("my story.blplay.zip");
    expect(
      parseContentDispositionFilename(
        'attachment; filename="../../evil.json"',
        "fallback.json",
      ),
    ).toBe("evil.json");
    expect(parseContentDispositionFilename(null, "fallback.json")).toBe(
      "fallback.json",
    );
    expect(sanitizeFilenameSlug("Default (NSFW)!", "preset")).toBe(
      "default-nsfw",
    );
  });

  it("round-trips a native BobbinLoom PromptPreset export cleanly and clears readonly", () => {
    const config: PromptConfig = {
      modules: {
        turn: [
          {
            id: "core-gm",
            name: "Core GM",
            description: "Narrator rules",
            content: "Stay grounded.",
            order: 1,
            enabled: true,
            role: "system",
          },
        ],
      },
      characterFormat: DEFAULT_CHARACTER_FORMAT,
      imageGeneration: DEFAULT_IMAGE_GENERATION_SETTINGS,
      squashSystemMessages: false,
      assistantPrefill: "The rain fell",
      regexScripts: [
        {
          id: "rx_old",
          scriptName: "Test Script",
          findRegex: "/foo/g",
          replaceString: "bar",
          trimStrings: [],
          placement: [2],
          disabled: false,
          markdownOnly: true,
          promptOnly: false,
          runOnEdit: false,
          substituteRegex: 0,
          minDepth: null,
          maxDepth: null,
        },
      ],
    };

    const exported = buildExportablePromptPreset(
      { id: "default", name: "Default" },
      config,
    );
    expect(exported.filename).toBe("default.prompt-preset.json");
    expect(exported.preset.readonly).toBe(false);

    const imported = tryImportNativePromptPreset(
      exported.preset,
      exported.filename,
      {
        id: "preset_fresh",
        regexIdGenerator: () => "rx_new",
      },
    );
    expect(imported).not.toBeNull();
    expect(imported!.preset.id).toBe("preset_fresh");
    expect(imported!.preset.readonly).toBe(false);
    expect(imported!.preset.squashSystemMessages).toBe(false);
    expect(imported!.preset.assistantPrefill).toBe("The rain fell");
    expect(imported!.preset.regexScripts?.[0]?.id).toBe("rx_new");
    expect(imported!.report.importedRegexScripts).toBe(1);
    expect(imported!.report.hasAssistantPrefill).toBe(true);

    // Non-native ST preset returns null so caller falls back to ST importer
    expect(
      tryImportNativePromptPreset({ prompts: [] }, "st.json", {
        id: "preset_st",
      }),
    ).toBeNull();
  });
});
