import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../src/engine/characterFormat";
import { createInitialPlaythrough, parseUserInput } from "../src/engine/engine";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import {
  normalizePresetForEditor,
  normalizePromptConfigForEditor,
  promptConfigDiffers,
} from "../src/engine/promptEditorState";
import {
  ENGINE_MARKER_IDS,
  normalizeTimelineModules,
  spliceDepthInjections,
  type DepthInjection,
} from "../src/engine/promptTimeline";
import { REGEX_PLACEMENT, SUBSTITUTE_FIND_REGEX } from "../src/engine/regexEngine";
import { importSillyTavernPreset } from "../src/engine/stPresetImport";
import type {
  LorebookEntry,
  LorebookFile,
  ParsedUserInput,
  Playthrough,
  PromptConfig,
  PromptPreset,
  PromptPresetModule,
  RegexScript,
} from "../src/schemas";
import {
  mergePromptConfigPatch,
  promptConfigFromPreset,
} from "../src/server/promptConfigStore";
import { MockProvider, type ProviderTurn } from "../src/server/provider";
import { extractJsonPayload } from "../src/server/provider/patchParser";
import {
  assembleTurnPrompt,
  compileCharacterDescriptions,
  compilePlayerPersona,
  estimateTokens,
  renderLorebookSegments,
  summarizePlaythrough,
  type AssembledTurnPrompt,
} from "../src/server/provider/promptBuilder";
import { presetRoutes } from "../src/server/routes/presets";
import { settingsRoutes } from "../src/server/routes/settings";
import { promptConfigRoutes } from "../src/server/routes/promptConfig";
import { closeChapterAction } from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  editChatMessage,
  executeTurn,
  retryAssistantTurn,
} from "../src/server/turnActions";

const tempDirs: string[] = [];

function tempDir(prefix = "bobbinloom-st-lifecycle-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ST integration & lifecycle regression suite", () => {
  it("Engine Markers, [Clothing] stripping, disabled-marker fallback, squash barriers, timeline normalization, and Playthrough immutability", () => {
    // 1. normalizeTimelineModules idempotency + marker coercion preserving enabled: false
    const rawModules: PromptPresetModule[] = [
      {
        id: "custom_intro",
        name: "Intro",
        description: "",
        content: "Intro rules",
        order: 1,
        enabled: true,
      },
      {
        id: ENGINE_MARKER_IDS.CHAT_HISTORY,
        name: "Chat History",
        description: "",
        content: "",
        order: 2,
        enabled: false,
        marker: false,
      },
    ];
    const normalizedOnce = normalizeTimelineModules(rawModules);
    const normalizedTwice = normalizeTimelineModules(normalizedOnce);
    expect(normalizedTwice).toEqual(normalizedOnce);

    const chatHistoryEntry = normalizedOnce.find(
      (m) => m.id === ENGINE_MARKER_IDS.CHAT_HISTORY,
    );
    expect(chatHistoryEntry?.marker).toBe(true);
    expect(chatHistoryEntry?.enabled).toBe(false);
    expect(
      normalizedOnce.some(
        (m) => m.id === ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE && m.marker,
      ),
    ).toBe(true);
    expect(
      normalizedOnce.some(
        (m) => m.id === ENGINE_MARKER_IDS.OUTPUT_FORMAT && m.marker,
      ),
    ).toBe(true);

    // 2. spliceDepthInjections([], ...) edge cases + 250-item seeded determinism
    const edgeInjections: DepthInjection[] = [
      { role: "system", content: "CLAMP_HIGH", depth: 999_999, order: 10 },
      { role: "system", content: "   \n\t  ", depth: 5, order: 1 },
      { role: "system", content: "NEG_FIRST", depth: -3, order: 50 },
      { role: "system", content: "NEG_SECOND", depth: -3, order: 50 },
      { role: "assistant", content: "TIE_ASST", depth: 0, order: 50 },
      { role: "user", content: "TIE_USER", depth: 0, order: 50 },
    ];
    const edgeSpliced = spliceDepthInjections([], edgeInjections);
    expect(edgeSpliced).toEqual([
      { role: "system", content: "CLAMP_HIGH" },
      { role: "assistant", content: "TIE_ASST" },
      { role: "user", content: "TIE_USER" },
      { role: "system", content: "NEG_FIRST\nNEG_SECOND" },
    ]);

    const roles = ["system", "user", "assistant"] as const;
    const buildRandom250 = (seed: number): DepthInjection[] => {
      const rng = makeSeededRng(seed);
      const items: DepthInjection[] = [];
      for (let i = 0; i < 250; i += 1) {
        items.push({
          role: roles[Math.floor(rng() * roles.length)],
          content: i % 17 === 0 ? "   " : `INJ_${i}`,
          depth: Math.floor(rng() * 10_001),
          order: Math.floor(rng() * 500) - 250,
        });
      }
      return items;
    };
    const randomRun1 = spliceDepthInjections([], buildRandom250(42));
    const randomRun2 = spliceDepthInjections([], buildRandom250(42));
    expect(randomRun1).toEqual(randomRun2);
    expect(randomRun1.length).toBeGreaterThan(0);

    // 3. charDescription [Clothing] stripping, emittedMarkerStateChars accounting, & squash barriers
    const pt = buildPlaythroughForMarkerTest();
    const snapshotBefore = JSON.stringify(pt);

    const enabledConfig: PromptConfig = {
      squashSystemMessages: true,
      modules: {
        turn: [
          {
            id: "sys_a",
            name: "Sys A",
            description: "",
            content: "SYS_ALPHA",
            order: 1,
            enabled: true,
            role: "system",
          },
          {
            id: "sys_b",
            name: "Sys B",
            description: "",
            content: "{{setvar::turnRule::CARRIED}}SYS_BETA",
            order: 2,
            enabled: true,
            role: "system",
          },
          {
            id: "ack_barrier",
            name: "Ack Barrier",
            description: "",
            content: "ACK_BARRIER",
            order: 3,
            enabled: true,
            role: "assistant",
          },
          {
            id: ENGINE_MARKER_IDS.CHAR_DESCRIPTION,
            name: "Character Description",
            description: "",
            content: "",
            order: 4,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.PERSONA_DESCRIPTION,
            name: "Persona Description",
            description: "",
            content: "",
            order: 5,
            enabled: true,
            marker: true,
          },
          {
            id: "sys_after_markers",
            name: "Sys After Markers",
            description: "",
            content: "RULE={{getvar::turnRule}}",
            order: 6,
            enabled: true,
            role: "system",
          },
          {
            id: ENGINE_MARKER_IDS.CHAT_HISTORY,
            name: "Chat History",
            description: "",
            content: "",
            order: 7,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
            name: "World & Runtime State",
            description: "",
            content: "",
            order: 8,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
            name: "Output Format",
            description: "",
            content: "",
            order: 9,
            enabled: true,
            marker: true,
          },
        ],
      },
    };

    const resEnabled = assembleTurnPrompt(
      parseUserInput("Knock on the gatehouse door."),
      pt,
      false,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      enabledConfig,
    );

    const expectedCharDesc = compileCharacterDescriptions(pt);
    const expectedPersonaDesc = compilePlayerPersona(pt);
    const expectedOmittedSummary = summarizePlaythrough(pt, {
      omitCastSheets: true,
      omitPlayerProfile: true,
    });

    expect(expectedCharDesc).toContain("Watchful and terse with Kael.");
    expect(expectedCharDesc).not.toContain("[Clothing]");
    expect(expectedCharDesc).not.toContain("Tattered cloak");

    const expectedScenarioRuntime = pt.scenarioDescription?.trim()
      ? `SCENARIO\n${pt.scenarioDescription.trim()}`
      : "";

    expect(resEnabled.promptUsage.breakdown.stateSummary).toBe(
      estimateTokens(
        expectedOmittedSummary.length +
          expectedCharDesc.length +
          expectedPersonaDesc.length +
          expectedScenarioRuntime.length,
      ),
    );
    expect(resEnabled.promptUsage.breakdown.stateSummary).toBeGreaterThan(
      estimateTokens(expectedOmittedSummary.length),
    );

    // Squash merged sys_a + sys_b before assistant barrier, did not cross assistant barrier,
    // and merged charDescription + personaDescription + sys_after_markers after barrier.
    expect(resEnabled.messages[0]).toEqual({
      role: "system",
      content: "SYS_ALPHA\n\nSYS_BETA",
    });
    expect(resEnabled.messages[1]).toEqual({
      role: "assistant",
      content: "ACK_BARRIER",
    });
    expect(resEnabled.messages[2].role).toBe("system");
    expect(resEnabled.messages[2].content).toContain("Watchful and terse with Kael.");
    expect(resEnabled.messages[2].content).toContain("Kael — Kael is a weary courier.");
    expect(resEnabled.messages[2].content).toContain("RULE=CARRIED");
    expect(resEnabled.messages[2].content).not.toContain("Tattered cloak");
    expect(resEnabled.messages[2].content).not.toContain("[Clothing]");

    const trailingRuntime =
      resEnabled.messages[resEnabled.messages.length - 1];
    expect(trailingRuntime.role).toBe("system");
    expect(trailingRuntime.content).toContain("CURRENT STATE");
    expect(trailingRuntime.content).toContain("Clothing: Back: Travel cloak (worn)");
    expect(trailingRuntime.content).not.toContain("Watchful and terse with Kael.");
    expect(trailingRuntime.content).not.toContain("Kael is a weary courier.");

    for (let i = 1; i < resEnabled.messages.length; i += 1) {
      expect(
        resEnabled.messages[i - 1].role === "system" &&
          resEnabled.messages[i].role === "system",
      ).toBe(false);
    }

    // 4. Re-run on SAME Playthrough with markers disabled & worldRuntimeState reordered to order: 0
    const disabledConfig: PromptConfig = {
      squashSystemMessages: true,
      modules: {
        turn: [
          {
            id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
            name: "World & Runtime State",
            description: "",
            content: "",
            order: 0,
            enabled: true,
            marker: true,
          },
          {
            id: "sys_a",
            name: "Sys A",
            description: "",
            content: "SYS_ALPHA",
            order: 1,
            enabled: true,
            role: "system",
          },
          {
            id: "sys_b",
            name: "Sys B",
            description: "",
            content: "{{setvar::turnRule::CARRIED}}SYS_BETA",
            order: 2,
            enabled: false,
            role: "system",
          },
          {
            id: "ack_barrier",
            name: "Ack Barrier",
            description: "",
            content: "ACK_BARRIER",
            order: 3,
            enabled: true,
            role: "assistant",
          },
          {
            id: ENGINE_MARKER_IDS.CHAR_DESCRIPTION,
            name: "Character Description",
            description: "",
            content: "",
            order: 4,
            enabled: false,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.PERSONA_DESCRIPTION,
            name: "Persona Description",
            description: "",
            content: "",
            order: 5,
            enabled: false,
            marker: true,
          },
          {
            id: "sys_after_markers",
            name: "Sys After Markers",
            description: "",
            content: "RULE={{getvar::turnRule}}",
            order: 6,
            enabled: true,
            role: "system",
          },
          {
            id: ENGINE_MARKER_IDS.CHAT_HISTORY,
            name: "Chat History",
            description: "",
            content: "",
            order: 7,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
            name: "Output Format",
            description: "",
            content: "",
            order: 8,
            enabled: true,
            marker: true,
          },
        ],
      },
    };

    const resDisabled = assembleTurnPrompt(
      parseUserInput("Knock on the gatehouse door."),
      pt,
      false,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      disabledConfig,
    );

    const leadingRuntime = resDisabled.messages[0];
    expect(leadingRuntime.role).toBe("system");
    expect(leadingRuntime.content).toContain("CURRENT STATE");
    expect(leadingRuntime.content).toContain("Watchful and terse with Kael.");
    expect(leadingRuntime.content).toContain("Kael — Kael is a weary courier.");
    expect(leadingRuntime.content).toContain("Body: lean");
    expect(leadingRuntime.content).not.toContain("Tattered cloak");
    expect(leadingRuntime.content).toContain("SYS_ALPHA");

    expect(resDisabled.messages[1]).toEqual({
      role: "assistant",
      content: "ACK_BARRIER",
    });
    // Macro vars reset per turn — sys_b was disabled on Turn 2 so getvar::turnRule is empty
    expect(resDisabled.messages[2]).toEqual({
      role: "system",
      content: "RULE=",
    });

    // Playthrough object remained completely unmutated across both assemblies
    expect(JSON.stringify(pt)).toBe(snapshotBefore);
  });

  it("Context-Saver Prompt-Only regex rescues a 100-message budget cliff without dropping recent depth-0 messages", () => {
    const pt = createInitialPlaythrough("Budget Cliff Test");
    const bloat = "x".repeat(500);
    pt.messages = Array.from({ length: 100 }, (_, i) => ({
      id: `msg_${i}`,
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `Turn ${i} ok <bloated>${bloat}</bloated>`,
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: Math.floor(i / 2) + 1,
    }));

    const budget = { contextWindow: 6000, reserveOutputTokens: 600 };
    const input = parseUserInput("KEEP_AT_DEPTH_0 <bloated>keepme</bloated>");
    const promptConfig: PromptConfig = { modules: { turn: [] } };

    const withoutRegex = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      budget,
      promptConfig,
    );
    expect(withoutRegex.droppedHistoryChars).toBeGreaterThan(5_000);

    const contextSaver: RegexScript = {
      id: "rx_context_saver",
      scriptName: "Strip old bloated tags",
      findRegex: "/<bloated>[\\s\\S]*?<\\/bloated>/gi",
      replaceString: "",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.USER_INPUT, REGEX_PLACEMENT.AI_OUTPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: SUBSTITUTE_FIND_REGEX.NONE,
      minDepth: 1,
      maxDepth: null,
    };

    const withRegex = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      budget,
      promptConfig,
      { globalRegexScripts: [contextSaver] },
    );

    expect(withRegex.droppedHistoryChars).toBe(0);
    const allContents = withRegex.messages.map((m) => m.content).join("\n");
    expect(allContents).toContain("KEEP_AT_DEPTH_0 <bloated>keepme</bloated>");
    expect(allContents).not.toContain(bloat);

    // Default squashSystemMessages leaves zero consecutive role: "system" messages
    for (let i = 1; i < withRegex.messages.length; i += 1) {
      expect(
        withRegex.messages[i - 1].role === "system" &&
          withRegex.messages[i].role === "system",
      ).toBe(false);
    }
  });

  it("maps ST World Info positions 0/1/2/3/4/5/6/7 cleanly in renderLorebookSegments", () => {
    const makeActivated = (
      position: number,
      depth = 4,
      order = 100,
    ): { entry: Pick<LorebookEntry, "content" | "position" | "depth" | "order"> } => ({
      entry: {
        content: `POS_${position} for {{user}} and {{char}}`,
        position,
        depth,
        order,
      },
    });

    const segments = renderLorebookSegments(
      [
        makeActivated(0),
        makeActivated(1),
        makeActivated(2, 3, 100),
        makeActivated(3),
        makeActivated(4, 1, 50),
        makeActivated(5),
        makeActivated(6),
        makeActivated(7),
      ],
      "Rowan",
    );

    expect(segments.before).toBe(
      "POS_0 for Rowan and {{char}}\n\nPOS_3 for Rowan and {{char}}",
    );
    expect(segments.after).toBe(
      [
        "POS_1 for Rowan and {{char}}",
        "POS_5 for Rowan and {{char}}",
        "POS_6 for Rowan and {{char}}",
        "POS_7 for Rowan and {{char}}",
      ].join("\n\n"),
    );
    expect(segments.depth).toBe(
      "POS_4 for Rowan and {{char}}\n\nPOS_2 for Rowan and {{char}}",
    );
  });

  it("routes ST World Info positions 3, 5, 6, 7 into before/after segments during assembleTurnPrompt (BUG-004)", () => {
    const pt = createInitialPlaythrough("BUG-004 Probe");
    pt.lorebookIds = ["lb_st_positions"];

    const makeEntry = (uid: number, position: number): LorebookEntry => ({
      uid,
      key: [],
      keysecondary: [],
      content: `POS_${position}_MARKER`,
      comment: `pos ${position}`,
      constant: true,
      selective: false,
      selectiveLogic: 0,
      scanDepth: null,
      caseSensitive: false,
      matchWholeWords: false,
      useRegex: false,
      useProbability: false,
      probability: 100,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      order: uid * 10,
      position,
      depth: 4,
      disable: false,
      group: "",
      groupWeight: 100,
      preventRecursion: false,
      excludeRecursion: false,
      delayUntilRecursion: false,
    });

    const lorebook: LorebookFile = {
      name: "ST World Info Positions",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "3": makeEntry(3, 3),
        "5": makeEntry(5, 5),
        "6": makeEntry(6, 6),
        "7": makeEntry(7, 7),
      },
    };

    const config: PromptConfig = {
      squashSystemMessages: false,
      modules: {
        turn: [
          {
            id: ENGINE_MARKER_IDS.WORLD_INFO_BEFORE,
            name: "Lorebook (Before)",
            description: "",
            content: "",
            order: 1,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.CHAT_HISTORY,
            name: "Chat History",
            description: "",
            content: "",
            order: 2,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.WORLD_INFO_AFTER,
            name: "Lorebook (After)",
            description: "",
            content: "",
            order: 3,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
            name: "World & Runtime State",
            description: "",
            content: "",
            order: 4,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
            name: "Output Format",
            description: "",
            content: "",
            order: 5,
            enabled: true,
            marker: true,
          },
        ],
      },
    };

    const assembled = assembleTurnPrompt(
      parseUserInput("Inspect lorebook positions"),
      pt,
      false,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      config,
      { getLorebook: (id) => (id === "lb_st_positions" ? lorebook : null) },
    );

    const inputIdx = assembled.messages.findIndex(
      (m) => m.role === "user" && m.content === "Inspect lorebook positions",
    );
    expect(inputIdx).toBeGreaterThan(-1);

    const worldInfoBeforeText = assembled.messages
      .slice(0, inputIdx)
      .map((m) => m.content)
      .join("\n");
    const worldInfoAfterText = assembled.messages
      .slice(inputIdx + 1)
      .filter(
        (m) =>
          !m.content.includes("CURRENT STATE") &&
          !m.content.includes("OUTPUT FORMAT"),
      )
      .map((m) => m.content)
      .join("\n");

    expect(worldInfoBeforeText).toContain("POS_3_MARKER");
    expect(worldInfoAfterText).toContain("POS_5_MARKER");
    expect(worldInfoAfterText).toContain("POS_6_MARKER");
    expect(worldInfoAfterText).toContain("POS_7_MARKER");
  });

  it("ST preset import fallbacks, deep-clone isolation, mergePromptConfigPatch, and full isolated Fastify preset/config/global-regex lifecycle", async () => {
    // 1. Unit checks: 100000 fallback, duplicate/dangling prompt_order, omitted disabled, 12 sampler keys stripped
    const stAllSamplers = {
      temperature: 0.9,
      top_p: 0.95,
      top_k: 40,
      top_a: 0.1,
      min_p: 0.05,
      frequency_penalty: 0.2,
      presence_penalty: 0.3,
      repetition_penalty: 1.1,
      openai_max_context: 32768,
      openai_max_tokens: 1024,
      reasoning_effort: "medium",
      seed: 42,
      assistant_prefill: "Prefill from ST",
      squash_system_messages: false,
      prompts: [
        {
          identifier: "kept_first",
          name: "Kept First",
          role: "system",
          content: "First body",
        },
        {
          identifier: "omitted_from_order",
          name: "Omitted Prompt",
          role: "system",
          content: "Should be disabled",
          enabled: true,
        },
        {
          identifier: "chatHistory",
          name: "Chat History",
          marker: true,
        },
      ],
      prompt_order: [
        {
          character_id: 100000,
          order: [
            { identifier: "dangling_missing_id", enabled: true },
            { identifier: "kept_first", enabled: true },
            { identifier: "kept_first", enabled: false },
            { identifier: "chatHistory", enabled: true },
          ],
        },
      ],
      extensions: {
        regex_scripts: [
          {
            id: "rx_st_1",
            scriptName: "ST Bundled Rule",
            findRegex: "/<debug>.*?<\\/debug>/gs",
            replaceString: "",
            placement: [2],
            promptOnly: true,
            markdownOnly: false,
          },
        ],
      },
    };

    const { preset: imported100k, report: report100k } = importSillyTavernPreset(
      stAllSamplers,
      "Legacy100k.json",
      { id: "preset_100k", regexIdGenerator: () => "rx_gen_1" },
    );

    expect(report100k.selectedOrderCharacterId).toBe(100000);
    expect(report100k.ignoredSamplers).toHaveLength(12);
    expect(report100k.ignoredSamplers).toEqual(
      expect.arrayContaining([
        "temperature",
        "top_p",
        "top_k",
        "top_a",
        "min_p",
        "frequency_penalty",
        "presence_penalty",
        "repetition_penalty",
        "openai_max_context",
        "openai_max_tokens",
        "reasoning_effort",
        "seed",
      ]),
    );
    for (const key of report100k.ignoredSamplers) {
      expect(key in imported100k).toBe(false);
    }

    const keptEntries = imported100k.modules.turn.filter(
      (m) => m.id === "kept_first",
    );
    expect(keptEntries).toHaveLength(1);
    expect(keptEntries[0].enabled).toBe(true);
    expect(
      imported100k.modules.turn.some((m) => m.id === "dangling_missing_id"),
    ).toBe(false);
    expect(
      imported100k.modules.turn.find((m) => m.id === "omitted_from_order")
        ?.enabled,
    ).toBe(false);

    // Absent prompt_order fallback
    const { preset: noOrderPreset, report: noOrderReport } =
      importSillyTavernPreset(
        {
          prompts: [
            { identifier: "p_on", name: "On", content: "ON", enabled: true },
            { identifier: "p_off", name: "Off", content: "OFF", enabled: false },
          ],
        },
        "NoOrder.json",
      );
    expect(noOrderReport.selectedOrderCharacterId).toBeNull();
    expect(
      noOrderPreset.modules.turn.find((m) => m.id === "p_on")?.enabled,
    ).toBe(true);
    expect(
      noOrderPreset.modules.turn.find((m) => m.id === "p_off")?.enabled,
    ).toBe(false);
    expect(
      noOrderPreset.modules.turn.some(
        (m) => m.id === ENGINE_MARKER_IDS.OUTPUT_FORMAT && m.marker,
      ),
    ).toBe(true);

    // 2. promptConfigFromPreset & mergePromptConfigPatch deep-clone isolation
    const sourcePreset: PromptPreset = {
      ...imported100k,
      characterFormat: structuredClone(DEFAULT_CHARACTER_FORMAT),
      imageGeneration: structuredClone(DEFAULT_IMAGE_GENERATION_SETTINGS),
    };
    const clonedCfg = promptConfigFromPreset(sourcePreset);
    clonedCfg.modules.turn[0].content = "MUTATED_CONTENT";
    clonedCfg.characterFormat!.sections[0].name = "MutatedSection";
    clonedCfg.imageGeneration!.positivePrefix = "mutated_prefix";
    clonedCfg.regexScripts![0].scriptName = "MutatedRegex";

    expect(sourcePreset.modules.turn[0].content).toBe("First body");
    expect(sourcePreset.characterFormat!.sections[0].name).toBe(
      DEFAULT_CHARACTER_FORMAT.sections[0].name,
    );
    expect(sourcePreset.imageGeneration!.positivePrefix).toBe(
      DEFAULT_IMAGE_GENERATION_SETTINGS.positivePrefix,
    );
    expect(sourcePreset.regexScripts![0].scriptName).toBe("ST Bundled Rule");

    const baseCfg = promptConfigFromPreset(sourcePreset);
    const patchedCfg = mergePromptConfigPatch(baseCfg, {
      assistantPrefill: "Updated Prefill",
    });
    expect(patchedCfg.assistantPrefill).toBe("Updated Prefill");
    expect(patchedCfg.modules).toEqual(baseCfg.modules);
    expect(patchedCfg.regexScripts).toEqual(baseCfg.regexScripts);
    expect(patchedCfg.characterFormat).toEqual(baseCfg.characterFormat);
    expect(patchedCfg.imageGeneration).toEqual(baseCfg.imageGeneration);
    expect(patchedCfg.squashSystemMessages).toBe(false);
    patchedCfg.modules.turn[0].content = "PATCHED_MUTATION";
    expect(baseCfg.modules.turn[0].content).toBe("First body");

    // 3. Full isolated settingsDir Fastify lifecycle
    const settingsDir = tempDir("bobbinloom-st-routes-");
    const shippedPresetsPath = join(settingsDir, "prompt-presets.json");
    const shippedPresets: PromptPreset[] = [
      {
        id: "default",
        name: "Default",
        readonly: true,
        modules: {
          turn: [
            {
              id: "core-gm",
              name: "Core GM",
              description: "Default GM",
              content: "Default content",
              order: 1,
              enabled: true,
            },
          ],
        },
        characterFormat: structuredClone(DEFAULT_CHARACTER_FORMAT),
        imageGeneration: structuredClone(DEFAULT_IMAGE_GENERATION_SETTINGS),
      },
    ];
    writeFileSync(
      shippedPresetsPath,
      JSON.stringify(shippedPresets, null, 2),
      "utf8",
    );
    const shippedBytesBefore = readFileSync(shippedPresetsPath, "utf8");

    const app = Fastify();
    await app.register(presetRoutes, { settingsDir });
    await app.register(settingsRoutes, { settingsDir });
    await app.register(promptConfigRoutes, { settingsDir });
    await app.ready();

    try {
      const globalRx: RegexScript = {
        id: "rx_global_life",
        scriptName: "Global Context Saver",
        findRegex: "/<scratch>[\\s\\S]*?<\\/scratch>/gi",
        replaceString: "",
        trimStrings: [],
        placement: [REGEX_PLACEMENT.AI_OUTPUT],
        disabled: false,
        markdownOnly: false,
        promptOnly: true,
        runOnEdit: false,
        substituteRegex: SUBSTITUTE_FIND_REGEX.NONE,
        minDepth: 1,
        maxDepth: null,
      };

      const saveGlobalRes = await app.inject({
        method: "PUT",
        url: "/api/settings/regex-scripts",
        payload: { scripts: [globalRx] },
      });
      expect(saveGlobalRes.statusCode).toBe(200);
      expect(saveGlobalRes.json().scripts).toEqual([globalRx]);

      const importRes = await app.inject({
        method: "POST",
        url: "/api/prompt-presets/import",
        payload: {
          filename: "LifecyclePack.json",
          contents: stAllSamplers,
        },
      });
      expect(importRes.statusCode).toBe(201);
      const p1 = importRes.json().preset as PromptPreset;

      const activateP1Res = await app.inject({
        method: "PUT",
        url: "/api/prompt-config/active",
        payload: { presetId: p1.id },
      });
      expect(activateP1Res.statusCode).toBe(200);
      const activeCfgP1 = activateP1Res.json().promptConfig as PromptConfig;
      expect(
        promptConfigDiffers(
          normalizePromptConfigForEditor(activeCfgP1),
          normalizePresetForEditor(p1),
        ),
      ).toBe(false);

      const patchRes = await app.inject({
        method: "PATCH",
        url: "/api/prompt-config",
        payload: { assistantPrefill: "Edited Prefill Only" },
      });
      expect(patchRes.statusCode).toBe(200);
      const patchedActiveCfg = patchRes.json().promptConfig as PromptConfig;
      expect(patchedActiveCfg.assistantPrefill).toBe("Edited Prefill Only");
      expect(patchedActiveCfg.modules).toEqual(activeCfgP1.modules);
      expect(patchedActiveCfg.regexScripts).toEqual(activeCfgP1.regexScripts);

      const cloneP2Res = await app.inject({
        method: "POST",
        url: "/api/prompt-presets",
        payload: { name: "P2 Clone", cloneFromId: p1.id },
      });
      expect(cloneP2Res.statusCode).toBe(201);
      const p2 = cloneP2Res.json() as PromptPreset;

      const mutateP1Res = await app.inject({
        method: "PUT",
        url: `/api/prompt-presets/${p1.id}`,
        payload: {
          name: "P1 Mutated",
          assistantPrefill: "Mutated P1 Prefill",
          regexScripts: [],
        },
      });
      expect(mutateP1Res.statusCode).toBe(200);

      const readP2Res = await app.inject({
        method: "GET",
        url: `/api/prompt-presets/${p2.id}`,
      });
      expect(readP2Res.statusCode).toBe(200);
      const p2After = readP2Res.json() as PromptPreset;
      expect(p2After.name).toBe("P2 Clone");
      expect(p2After.assistantPrefill).toBe(p1.assistantPrefill);
      expect(p2After.regexScripts).toEqual(p1.regexScripts);

      const activateP2Res = await app.inject({
        method: "PUT",
        url: "/api/prompt-config/active",
        payload: { presetId: p2.id },
      });
      expect(activateP2Res.statusCode).toBe(200);
      expect(activateP2Res.json().activePresetId).toBe(p2.id);

      const deleteP1Res = await app.inject({
        method: "DELETE",
        url: `/api/prompt-presets/${p1.id}`,
      });
      expect(deleteP1Res.statusCode).toBe(200);
      expect(deleteP1Res.json()).toEqual({ ok: true });

      const missingP1Res = await app.inject({
        method: "GET",
        url: `/api/prompt-presets/${p1.id}`,
      });
      expect(missingP1Res.statusCode).toBe(404);

      const activateDefaultRes = await app.inject({
        method: "PUT",
        url: "/api/prompt-config/active",
        payload: { presetId: "default" },
      });
      expect(activateDefaultRes.statusCode).toBe(200);
      expect(activateDefaultRes.json().activePresetId).toBe("default");

      const readGlobalAfterRes = await app.inject({
        method: "GET",
        url: "/api/settings/regex-scripts",
      });
      expect(readGlobalAfterRes.statusCode).toBe(200);
      expect(readGlobalAfterRes.json().scripts).toEqual([globalRx]);

      expect(readFileSync(shippedPresetsPath, "utf8")).toBe(shippedBytesBefore);
    } finally {
      await app.close();
    }
  });

  it("Multi-turn executeTurn -> editChatMessage -> retryAssistantTurn -> closeChapterAction lifecycle preserves calibration, raw history, and forwards globalRegexScripts identically", async () => {
    const root = tempDir("bobbinloom-multiturn-");
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    let pt = createPlaythroughRecord(dataDir, "ST Lifecycle Run");

    const rx: RegexScript = {
      id: "rx_prompt_only_lifecycle",
      scriptName: "Strip Bloated Tags",
      findRegex: "/<bloated>[\\s\\S]*?<\\/bloated>/gi",
      replaceString: "",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.USER_INPUT, REGEX_PLACEMENT.AI_OUTPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: SUBSTITUTE_FIND_REGEX.NONE,
      minDepth: 0,
      maxDepth: null,
    };
    const globalRegexScripts: RegexScript[] = [rx];
    const promptConfig: PromptConfig = { modules: { turn: [] } };

    class SpyCalibrationProvider extends MockProvider {
      public capturedRegexArrays: Array<RegexScript[] | undefined> = [];
      public capturedAssembled: AssembledTurnPrompt[] = [];
      public callCount = 0;
      public emitMeasuredUsage = true;

      override async generateTurn(
        input: ParsedUserInput,
        state: Playthrough,
        choicesEnabled: boolean,
        cfg: PromptConfig,
        signal?: AbortSignal,
        forwardedGlobalRegex?: RegexScript[],
      ): Promise<ProviderTurn> {
        this.callCount += 1;
        this.capturedRegexArrays.push(forwardedGlobalRegex);
        const assembled = assembleTurnPrompt(
          input,
          state,
          choicesEnabled,
          [],
          {
            contextWindow: 32768,
            reserveOutputTokens: 600,
            calibration: state.tokenCalibration,
          },
          cfg,
          { globalRegexScripts: forwardedGlobalRegex },
        );
        this.capturedAssembled.push(assembled);

        const base = await super.generateTurn(
          input,
          state,
          choicesEnabled,
          cfg,
          signal,
        );
        const narrative = `Spy narrative turn ${this.callCount}`;
        if (!this.emitMeasuredUsage) {
          return {
            ...base,
            turn: { ...base.turn, narrative },
          };
        }
        return {
          ...base,
          turn: { ...base.turn, narrative },
          promptUsage: {
            estimated: 1000,
            breakdown: {
              modules: 100,
              outputFormat: 400,
              lorebook: 0,
              storySoFar: 0,
              stateSummary: 200,
              chatHistory: 200,
              memoryEvents: 50,
              lorebookDepth: 0,
              userInput: 50,
            },
          },
          measuredUsage: { promptTokens: 2000 },
        };
      }
    }

    const provider = new SpyCalibrationProvider();

    // Turn 1: records calibration = 2, forwards globalRegexScripts, leaves raw message untouched
    const turn1Input = "I check the ledger. <bloated>RAW_SHOULD_STAY</bloated>";
    const t1 = await executeTurn(
      pt,
      turn1Input,
      provider,
      false,
      32768,
      { globalRegexScripts },
      promptConfig,
    );
    pt = t1.state;
    updatePlaythroughRecord(dataDir, pt);

    expect(provider.capturedRegexArrays[0]).toBe(globalRegexScripts);
    expect(pt.tokenCalibration).toBe(2);
    expect(pt.messages[0].content).toBe(turn1Input);
    // Prompt-Only regex runs on visible transcript + input.raw (non-system chat stream),
    // never on Engine Markers (World & Runtime State / PARSED INPUT).
    const turn1ChatText = provider.capturedAssembled[0].messages
      .filter((m) => m.role !== "system")
      .map((m) => m.content)
      .join("\n");
    expect(turn1ChatText).toContain("I check the ledger.");
    expect(turn1ChatText).not.toContain("RAW_SHOULD_STAY");

    // Edit Turn 1 assistant message -> persisted & snapshots intact
    const turn1AssistantId = pt.messages[1].id;
    const snapshotsBeforeEdit = structuredClone(pt.snapshots);
    const editRes = editChatMessage(
      dataDir,
      pt.id,
      turn1AssistantId,
      "Edited Turn 1 narrative",
    );
    expect(editRes.ok).toBe(true);
    if (!editRes.ok) return;

    const reloadedAfterEdit = getPlaythroughRecord(dataDir, pt.id)!;
    expect(reloadedAfterEdit.messages[1].content).toBe("Edited Turn 1 narrative");
    expect(reloadedAfterEdit.snapshots).toEqual(snapshotsBeforeEdit);
    pt = reloadedAfterEdit;

    // Turn 2 (disable measuredUsage from here on to prove calibration is preserved rather than recomputed)
    provider.emitMeasuredUsage = false;
    const t2 = await executeTurn(
      pt,
      "Turn 2 action",
      provider,
      false,
      32768,
      { globalRegexScripts },
      promptConfig,
    );
    pt = t2.state;
    updatePlaythroughRecord(dataDir, pt);
    expect(provider.capturedRegexArrays[1]).toBe(globalRegexScripts);
    expect(pt.tokenCalibration).toBe(2);

    const turn2AssistantId = pt.messages[3].id;

    // Retry Turn 2 assistant message -> regenerated narrative, calibration === 2 preserved, exact globalRegexScripts forwarded
    const retryRes = await retryAssistantTurn(
      dataDir,
      pt.id,
      turn2AssistantId,
      provider,
      false,
      32768,
      undefined,
      promptConfig,
      imagesDir,
      undefined,
      globalRegexScripts,
    );
    expect(retryRes.ok).toBe(true);
    if (!retryRes.ok) return;

    pt = retryRes.state;
    expect(pt.messages[3].id).not.toBe(turn2AssistantId);
    expect(pt.messages[3].content).toBe("Spy narrative turn 3");
    expect(pt.tokenCalibration).toBe(2);
    expect(provider.capturedRegexArrays[2]).toBe(globalRegexScripts);

    // Turn 3 so 6 non-hidden messages exist for closeChapterAction
    const t3 = await executeTurn(
      pt,
      "Turn 3 action",
      provider,
      false,
      32768,
      { globalRegexScripts },
      promptConfig,
    );
    pt = t3.state;
    updatePlaythroughRecord(dataDir, pt);
    expect(pt.messages.filter((m) => !m.hidden)).toHaveLength(6);
    expect(provider.capturedRegexArrays[3]).toBe(globalRegexScripts);

    // Close Chapter -> chapter opening executeTurn forwards exact globalRegexScripts
    const closeRes = await closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter 1: Harbor",
        shortDescription: "Arrival at the harbor.",
        fullSummary: "Kael inspected the ledger and checked in.",
      },
      provider,
      false,
      32768,
      undefined,
      undefined,
      promptConfig,
      { globalRegexScripts },
    );
    expect(closeRes.ok).toBe(true);
    if (!closeRes.ok) return;

    expect(provider.callCount).toBe(5);
    expect(provider.capturedRegexArrays[4]).toBe(globalRegexScripts);
    expect(closeRes.state.chapters).toHaveLength(1);
    expect(
      closeRes.state.messages.some((m) => m.chapterOpening === true),
    ).toBe(true);
    expect(closeRes.state.tokenCalibration).toBe(2);
  });

  it("extractJsonPayload preserves <thought> blocks (closed and unclosed) inside valid JSON narrative strings while still stripping outer <think> wrappers", () => {
    const closedInner = JSON.stringify({
      narrative: "She paused. <thought>inner thought</thought> Then spoke.",
    });
    expect(extractJsonPayload(closedInner)).toEqual({
      narrative: "She paused. <thought>inner thought</thought> Then spoke.",
    });

    const unclosedInner = JSON.stringify({
      narrative: "She hesitated. <thought>unfinished",
    });
    expect(extractJsonPayload(unclosedInner)).toEqual({
      narrative: "She hesitated. <thought>unfinished",
    });

    const outerThinkDecoy =
      '<think>{"narrative": "wrong decoy"}</think>\n{"narrative": "clean reply"}';
    expect(extractJsonPayload(outerThinkDecoy)).toEqual({
      narrative: "clean reply",
    });
  });

  it("preserves <thought> tags (closed and unclosed) inside JSON narrative strings even when an outer <think> wrapper precedes the JSON (BUG-008)", () => {
    const outerWithInnerThought =
      '<think>scratch</think>\n{"narrative": "real <thought>kept</thought>"}';
    expect(extractJsonPayload(outerWithInnerThought)).toEqual({
      narrative: "real <thought>kept</thought>",
    });

    const outerWithUnclosedInnerThought =
      '<think>scratch</think>\n{"narrative": "real <thought>unfinished"}';
    expect(extractJsonPayload(outerWithUnclosedInnerThought)).toEqual({
      narrative: "real <thought>unfinished",
    });
  });
});

function buildPlaythroughForMarkerTest(): Playthrough {
  const pt = createInitialPlaythrough("Marker Lifecycle");
  pt.scenarioDescription = "Foggy harbour checkpoint at midnight.";
  pt.playerCharacter = {
    name: "Kael",
    description: "{{user}} is a weary courier.",
    bodyType: "lean",
    appearance: "Weathered coat, keen eyes.",
    clothing: [{ slot: "Torso", name: "Courier vest", state: "dusty" }],
    conditions: [],
    flags: [],
  };
  const tplId = "tpl_sable";
  pt.characterTemplates = [
    {
      id: tplId,
      name: "Sable",
      version: 1,
      summary: "Harbour warden.",
      content:
        "[Species]: Human\n\n[Personality]\n- Watchful and terse with {{user}}.\n\n[Clothing]\n- Tattered cloak",
      startingClothing: [
        { slot: "Back", name: "Travel cloak", state: "worn" },
      ],
    },
  ];
  pt.characters = [
    {
      id: "inst_sable",
      templateId: tplId,
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Sable",
      storyRole: "Warden",
      mood: "alert",
      towardPlayer: "neutral",
      memorySummary: "{{char}} checked {{user}}'s pass.",
      conditions: [],
      flags: [],
      clothing: [{ slot: "Back", name: "Travel cloak", state: "worn" }],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  pt.activeCharacters = ["inst_sable"];
  pt.messages = [
    {
      id: "m_u1",
      role: "user",
      content: "I approach the gate.",
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: 1,
    },
    {
      id: "m_a1",
      role: "assistant",
      content: "Sable raises her lantern.",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
    },
  ];
  return pt;
}

function makeSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
