import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PromptPresetSchema } from "../src/schemas";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import { importSillyTavernPreset } from "../src/engine/stPresetImport";

describe("importSillyTavernPreset", () => {
  it("selects prompt_order for character_id 100001 over 100000, strips samplers, imports bundled regex_scripts, and ensures required Engine Markers", () => {
    const raw = {
      temperature: 1.15,
      top_p: 0.92,
      openai_max_tokens: 4096,
      squash_system_messages: false,
      assistant_prefill: "Prefill line",
      prompts: [
        { identifier: "main", name: "Main", role: "system", content: "Main body" },
        { identifier: "chatHistory", name: "Chat History", marker: true },
        {
          identifier: "cot",
          name: "BOLT CoT",
          role: "user",
          content: "Think fast",
          injection_position: 1,
          injection_depth: 0,
          injection_order: 100,
        },
      ],
      prompt_order: [
        {
          character_id: 100000,
          order: [{ identifier: "main", enabled: false }],
        },
        {
          character_id: 100001,
          order: [
            { identifier: "main", enabled: true },
            { identifier: "chatHistory", enabled: true },
            { identifier: "cot", enabled: true },
          ],
        },
      ],
      extensions: {
        regex_scripts: [
          {
            id: "r1",
            scriptName: "Strip thoughts",
            findRegex: "/<think>[\\s\\S]*?<\\/think>/gi",
            replaceString: "",
            placement: [2],
            promptOnly: true,
            markdownOnly: false,
          },
        ],
      },
    };

    const { preset, report } = importSillyTavernPreset(raw, "TestPack.json", {
      id: "preset_test_1",
    });

    const parsed = PromptPresetSchema.safeParse(preset);
    expect(parsed.success).toBe(true);
    expect(report.selectedOrderCharacterId).toBe(100001);
    expect(report.ignoredSamplers).toEqual(
      expect.arrayContaining(["temperature", "top_p", "openai_max_tokens"]),
    );
    expect(report.importedRegexScripts).toBe(1);
    expect(report.hasAssistantPrefill).toBe(true);
    expect(preset.squashSystemMessages).toBe(false);
    expect(preset.assistantPrefill).toBe("Prefill line");
    expect(preset.modules.turn.find((m) => m.id === "main")?.enabled).toBe(true);
    expect(preset.modules.turn.find((m) => m.id === "cot")).toMatchObject({
      role: "user",
      injectionPosition: 1,
      injectionDepth: 0,
      injectionOrder: 100,
    });
    expect(
      preset.modules.turn.some(
        (m) => m.id === ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE && m.marker,
      ),
    ).toBe(true);
    expect(
      preset.modules.turn.some(
        (m) => m.id === ENGINE_MARKER_IDS.OUTPUT_FORMAT && m.marker,
      ),
    ).toBe(true);
  });

  it("rejects a Regex Suite JSON array with a helpful error pointing to Settings -> Regex", () => {
    expect(() =>
      importSillyTavernPreset([{ scriptName: "x" }], "FF5 Regex.json"),
    ).toThrow(/expected a JSON object/i);
  });

  it("parses real Pokegirls SillyTavern preset fixtures when present on disk", () => {
    const dir = "C:\\AIFiles\\hermes-project-files\\Pokegirls\\SillyTavern Presets";
    const files = [
      "PPLONG-RISU.json",
      "knotty_latte_v23.11.json",
      "Freaky Frankenstein 5.4 Internal States (2).json",
    ];
    for (const file of files) {
      const fullPath = `${dir}\\${file}`;
      if (!existsSync(fullPath)) continue;
      const raw = JSON.parse(readFileSync(fullPath, "utf8"));
      const { preset, report } = importSillyTavernPreset(raw, file);
      expect(PromptPresetSchema.safeParse(preset).success, file).toBe(true);
      expect(report.selectedOrderCharacterId, file).toBe(100001);
      expect(report.enabledEntries, file).toBeGreaterThan(15);
    }
  });
});
