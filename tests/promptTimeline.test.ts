import { describe, expect, it } from "vitest";
import { createInitialPlaythrough, parseUserInput } from "../src/engine/engine";
import { evaluatePromptMacros } from "../src/engine/macros";
import {
  ENGINE_MARKER_IDS,
  spliceDepthInjections,
} from "../src/engine/promptTimeline";
import { REGEX_PLACEMENT } from "../src/engine/regexEngine";
import type { LorebookFile, PromptConfig, RegexScript } from "../src/schemas";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";

function makePlaythroughWithHistory() {
  const pt = createInitialPlaythrough("ST Timeline Test");
  pt.scenarioDescription = "Neon rain over the harbor.";
  pt.playerCharacter.name = "Alex";
  pt.playerCharacter.description = "A tired detective.";
  pt.characterTemplates.push({
    id: "tpl_mira",
    name: "Mira",
    version: 1,
    summary: "Sharp fox informant.",
    content: "[Species]: Fox\n[Personality]\n- {{char}} never trusts {{user}} easily.",
    startingClothing: [],
  });
  pt.characters.push({
    id: "inst_mira",
    templateId: "tpl_mira",
    playthroughId: pt.id,
    branchId: pt.branchId,
    name: "Mira",
    storyRole: "Informant",
    mood: "guarded",
    towardPlayer: "wary",
    clothing: [],
    conditions: [],
    flags: ["has_key"],
    memorySummary: "{{char}} met {{user}} at the docks.",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  pt.activeCharacters = ["inst_mira"];
  pt.messages = [
    {
      id: "m1",
      role: "user",
      content: "Turn 1 user <internal_states>HUGE OLD STATE BLOCK</internal_states>",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "m2",
      role: "assistant",
      content: "Turn 1 assistant <internal_states>HUGE OLD STATE BLOCK</internal_states>",
      createdAt: "2026-01-01T00:00:01.000Z",
    },
  ];
  return pt;
}

describe("spliceDepthInjections (ST populationInjectionPrompts parity)", () => {
  it("places depth 0 after newest message, depth 1 before newest, and clamps deep depths to index 0", () => {
    const base = [
      { role: "user" as const, content: "old user" },
      { role: "assistant" as const, content: "old assistant" },
      { role: "user" as const, content: "current input" },
    ];
    const result = spliceDepthInjections(base, [
      { role: "user", content: "D0_COT", depth: 0, order: 100 },
      { role: "system", content: "D1_WRAP", depth: 1, order: 100 },
      { role: "system", content: "D99_CLAMP", depth: 99, order: 100 },
    ]);
    expect(result.map((m) => m.content)).toEqual([
      "D99_CLAMP",
      "old user",
      "old assistant",
      "D1_WRAP",
      "current input",
      "D0_COT",
    ]);
  });

  it("orders higher injection_order closer to generation and assistant -> user -> system on ties", () => {
    const base = [{ role: "user" as const, content: "input" }];
    const result = spliceDepthInjections(base, [
      { role: "system", content: "SYS_100", depth: 0, order: 100 },
      { role: "user", content: "USR_100", depth: 0, order: 100 },
      { role: "assistant", content: "AST_100", depth: 0, order: 100 },
      { role: "system", content: "SYS_200", depth: 0, order: 200 },
    ]);
    expect(result.map((m) => `${m.role}:${m.content}`)).toEqual([
      "user:input",
      "assistant:AST_100",
      "user:USR_100",
      "system:SYS_100",
      "system:SYS_200",
    ]);
  });
});

describe("evaluatePromptMacros (sequential ST macro bus)", () => {
  it("evaluates setvar/addvar/incvar/getvar sequentially across entries, strips // comments and {{trim}}, and flags unknown macros", () => {
    const res = evaluatePromptMacros(
      [
        {
          id: "setup",
          enabled: true,
          content:
            "{{// author note}}\n{{trim}}\n{{setvar::len::short}}{{setvar::score::1}}{{addvar::score::2}}Header",
        },
        {
          id: "body",
          enabled: true,
          content:
            "Length={{getvar::len}} Score={{incvar::score}} Roll={{roll::2d6+1}} Pick={{random::alpha::beta}} Unknown={{mysteryMacro}}",
        },
      ],
      {
        userName: "Alex",
        charName: "Mira",
        rng: () => 0.0,
      },
    );

    expect(res.resolvedContentById.get("setup")).toBe("Header");
    expect(res.resolvedContentById.get("body")).toBe(
      "Length=short Score=4 Roll=3 Pick=alpha Unknown={{mysteryMacro}}",
    );
    expect(res.unknownMacros).toEqual(["{{mysterymacro}}"]);
  });
});

describe("assembleTurnPrompt unified timeline & DI seams", () => {
  it("supports multi-role entries, in-chat depth around input.raw, sequential setvar->getvar into depth:0, and widened ST lorebook @Depth (position: 4)", () => {
    const pt = makePlaythroughWithHistory();
    pt.lorebookIds = ["lb_st"];

    const fakeLorebook: LorebookFile = {
      name: "ST World",
      scanDepth: 4,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "1": {
          uid: 1,
          key: ["Turn"],
          keysecondary: [],
          content: "WI_AT_DEPTH_1_FOR_{{user}}",
          comment: "depth entry",
          constant: true,
          selective: false,
          selectiveLogic: 0,
          scanDepth: 4,
          caseSensitive: false,
          matchWholeWords: false,
          useRegex: false,
          useProbability: false,
          probability: 100,
          sticky: 0,
          cooldown: 0,
          delay: 0,
          order: 100,
          position: 4,
          depth: 1,
          disable: false,
          group: "",
          groupWeight: 100,
          preventRecursion: false,
          excludeRecursion: false,
          delayUntilRecursion: false,
        },
      },
    };

    const config: PromptConfig = {
      squashSystemMessages: false,
      assistantPrefill: "Let us begin...",
      modules: {
        turn: [
          {
            id: "main",
            name: "Main",
            description: "",
            content: "{{setvar::cotRule::THINK_FAST}}{{trim}}System rules for {{char}}.",
            order: 1,
            enabled: true,
            role: "system",
          },
          {
            id: "ack",
            name: "Ack",
            description: "",
            content: "Understood, {{user}}.",
            order: 2,
            enabled: true,
            role: "assistant",
          },
          {
            id: ENGINE_MARKER_IDS.CHAT_HISTORY,
            name: "Chat History",
            description: "",
            content: "",
            order: 3,
            enabled: true,
            marker: true,
          },
          {
            id: "cot",
            name: "BOLT CoT",
            description: "",
            content: "Rule={{getvar::cotRule}}",
            order: 4,
            enabled: true,
            role: "user",
            injectionPosition: 1,
            injectionDepth: 0,
            injectionOrder: 100,
          },
          {
            id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
            name: "World & Runtime State",
            description: "",
            content: "",
            order: 5,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
            name: "Output Format",
            description: "",
            content: "",
            order: 6,
            enabled: true,
            marker: true,
          },
        ],
      },
    };

    const assembled = assembleTurnPrompt(
      parseUserInput("I step onto the pier."),
      pt,
      true,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      config,
      {
        getLorebook: (id) => (id === "lb_st" ? fakeLorebook : null),
        jsonMode: "auto",
      },
    );

    const summary = assembled.messages.map((m) => `${m.role}:${m.content.slice(0, 30)}`);
    expect(summary[0]).toBe("system:System rules for Mira.");
    expect(summary[1]).toBe("assistant:Understood, Alex.");
    // Lorebook @Depth 1 lands immediately BEFORE input.raw; BOLT CoT @Depth 0 lands AFTER input.raw
    const inputIdx = assembled.messages.findIndex(
      (m) => m.role === "user" && m.content === "I step onto the pier.",
    );
    expect(assembled.messages[inputIdx - 1]?.content).toContain(
      "WI_AT_DEPTH_1_FOR_Alex",
    );
    expect(assembled.messages[inputIdx + 1]).toEqual({
      role: "user",
      content: "Rule=THINK_FAST",
    });
    // assistant_prefill skipped under jsonMode: "auto" with warning
    expect(
      assembled.messages.some((m) => m.content === "Let us begin..."),
    ).toBe(false);
    expect(assembled.warnings?.some((w) => w.includes("assistant_prefill"))).toBe(
      true,
    );

    // When jsonMode === "off", assistant_prefill IS appended at the very end.
    const offRes = assembleTurnPrompt(
      parseUserInput("I step onto the pier."),
      pt,
      true,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      config,
      {
        getLorebook: (id) => (id === "lb_st" ? fakeLorebook : null),
        jsonMode: "off",
      },
    );
    expect(offRes.messages[offRes.messages.length - 1]).toEqual({
      role: "assistant",
      content: "Let us begin...",
    });
  });

  it("deduplicates cast sheets & player profile order-independently when World & Runtime State appears BEFORE a Database macro module", () => {
    const pt = makePlaythroughWithHistory();
    const config: PromptConfig = {
      squashSystemMessages: false,
      modules: {
        turn: [
          {
            id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
            name: "World & Runtime State",
            description: "",
            content: "",
            order: 1,
            enabled: true,
            marker: true,
          },
          {
            id: "db",
            name: "Database",
            description: "",
            content: "<cast>\n{{description}}\n</cast>\n<player>\n{{persona}}\n</player>",
            order: 2,
            enabled: true,
            role: "system",
          },
          {
            id: ENGINE_MARKER_IDS.CHAT_HISTORY,
            name: "Chat History",
            description: "",
            content: "",
            order: 3,
            enabled: true,
            marker: true,
          },
          {
            id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
            name: "Output Format",
            description: "",
            content: "",
            order: 4,
            enabled: true,
            marker: true,
          },
        ],
      },
    };

    const { messages } = assembleTurnPrompt(
      parseUserInput("hi"),
      pt,
      false,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      config,
    );

    const runtimeMsg = messages.find((m) => m.content.includes("CURRENT STATE"))!;
    const dbMsg = messages.find((m) => m.content.includes("<cast>"))!;

    // Database received expanded character sheet & player profile
    expect(dbMsg.content).toContain("Mira never trusts Alex easily.");
    expect(dbMsg.content).toContain("A tired detective.");
    // World & Runtime State omitted duplicate static sheet & player bio while keeping [RUNTIME STATE] and Allowed IDs
    expect(runtimeMsg.content).not.toContain("Mira never trusts Alex easily.");
    expect(runtimeMsg.content).not.toContain("A tired detective.");
    expect(runtimeMsg.content).toContain("[RUNTIME STATE]");
    expect(runtimeMsg.content).toContain("Mood: guarded");
    expect(runtimeMsg.content).toContain("Allowed IDs:");
  });

  it("runs Prompt-Only regex scripts on transcript history before budgeting while leaving Engine Markers untouched", () => {
    const pt = makePlaythroughWithHistory();
    const contextSaver: RegexScript = {
      id: "rx_ctx_saver",
      scriptName: "Context Saver",
      findRegex: "/<internal_states>[\\s\\S]*?<\\/internal_states>/gi",
      replaceString: "",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.USER_INPUT, REGEX_PLACEMENT.AI_OUTPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: 1,
      maxDepth: null,
    };

    const { messages } = assembleTurnPrompt(
      parseUserInput("Next turn"),
      pt,
      false,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      { modules: { turn: [] } },
      { globalRegexScripts: [contextSaver] },
    );

    const historyTexts = messages
      .filter((m) => m.role !== "system")
      .map((m) => m.content)
      .join("\n");
    expect(historyTexts).not.toContain("HUGE OLD STATE BLOCK");
    expect(historyTexts).toContain("Turn 1 assistant");
  });
});
