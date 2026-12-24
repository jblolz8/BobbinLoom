import { describe, expect, it } from "vitest";
import {
  applyCardGreetingToPlaythrough,
  createBlankPlaythrough,
  parseUserInput,
} from "../src/engine/engine";
import {
  evaluatePromptMacros,
  expandMacros,
  type MacroEntryInput,
  type PromptMacroContext,
} from "../src/engine/macros";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import { composeScenarioContext } from "../src/engine/scenarioCards";
import type {
  CharacterTemplate,
  PlayerPersona,
  Playthrough,
  PromptConfig,
  PromptPresetModule,
  ScenarioCard,
} from "../src/schemas";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";

const DEFAULT_BUDGET = {
  contextWindow: 65536,
  reserveOutputTokens: 1200,
} as const;

const FIXED_TIMESTAMP = "2026-01-01T00:00:00.000Z";

describe("scenario and macro hardening contracts", () => {
  const bug199SentinelRows: ReadonlyArray<{
    label: string;
    entries: MacroEntryInput[];
    ctx: PromptMacroContext;
    expectedResolved: Record<string, string>;
    expectedVariables?: Record<string, string>;
    expectedScenarioEmitted?: boolean;
    expectedUnknownMacros?: string[];
  }> = [
    {
      label: "in-range sentinel duplication",
      entries: [
        {
          id: "e1",
          enabled: true,
          content: "{{scenario}} | \uE000MACRO_0\uE001",
        },
      ],
      ctx: { scenario: "SECRET_SCENARIO" },
      expectedResolved: { e1: "SECRET_SCENARIO | \uE000MACRO_0\uE001" },
    },
    {
      label: "out-of-range sentinel deletion",
      entries: [
        {
          id: "e1",
          enabled: true,
          content: "{{scenario}} | \uE000MACRO_99\uE001",
        },
      ],
      ctx: { scenario: "REAL" },
      expectedResolved: { e1: "REAL | \uE000MACRO_99\uE001" },
    },
    {
      label: "literal TRIM_SENTINEL inside scenario",
      entries: [{ id: "e1", enabled: true, content: "{{scenario}}" }],
      ctx: { scenario: "A\uE000TRIM\uE001B" },
      expectedResolved: { e1: "A\uE000TRIM\uE001B" },
    },
    {
      label: "cross-entry setvar->getvar sentinel aliasing without braces",
      entries: [
        { id: "e1", enabled: true, content: "{{setvar::s::{{scenario}}}}" },
        { id: "e2", enabled: true, content: "{{unknownA}}|{{getvar::s}}" },
      ],
      ctx: { scenario: "A\uE000MACRO_0\uE001B" },
      expectedVariables: { s: "A\uE000MACRO_0\uE001B" },
      expectedResolved: { e2: "{{unknownA}}|A\uE000MACRO_0\uE001B" },
    },
  ];

  it.each(bug199SentinelRows)(
    "BUG-199: evaluatePromptMacros_ForgedSentinelInjectionAndTrimByteEquality_PreservesLiteralPUATokens ($label)",
    ({
      entries,
      ctx,
      expectedResolved,
      expectedVariables,
      expectedScenarioEmitted,
      expectedUnknownMacros,
    }) => {
      // Act
      const result = evaluatePromptMacros(entries, ctx);

      // Assert
      for (const [entryId, expectedText] of Object.entries(expectedResolved)) {
        expect(result.resolvedContentById.get(entryId)).toBe(expectedText);
      }
      if (expectedVariables) {
        for (const [varName, expectedValue] of Object.entries(
          expectedVariables,
        )) {
          expect(result.variables.get(varName)).toBe(expectedValue);
        }
      }
      if (expectedScenarioEmitted !== undefined) {
        expect(result.emittedSurfaces.has("scenario")).toBe(
          expectedScenarioEmitted,
        );
      }
      if (expectedUnknownMacros !== undefined) {
        expect(result.unknownMacros).toEqual(expectedUnknownMacros);
      }
    },
  );

  it("evaluatePromptMacros_CrlfTrimBoundaryWithLiteralTrimInsideScenario_PreservesScenarioVerbatim", () => {
    const result = evaluatePromptMacros(
      [
        {
          id: "e1",
          enabled: true,
          content: "HEADER\r\n{{trim}}\r\n{{scenario}}",
        },
      ],
      { scenario: "L1\r\n{{trim}}\r\nL2" },
    );

    expect(result.resolvedContentById.get("e1")).toBe(
      "HEADERL1\r\n{{trim}}\r\nL2",
    );
    expect(result.emittedSurfaces.has("scenario")).toBe(true);
    expect(result.unknownMacros).toEqual([]);
  });

  it("BUG-199: assembleTurnPrompt_SentinelScenarioByteParityAndMicroSoak_PreservesDeterminism", () => {
    // Part A: 3-surface byte parity across marker, inline {{scenario}}, and runtime fallback
    const scenarioCard = makeScenarioCard({
      id: "scen_sentinel",
      name: "Sentinel Keep",
      content:
        "Rules of {{char}}: \uE000TRIM\uE001 | \uE000MACRO_0\uE001 | {{unknownRule}}\n{{trim}}\nEnd.",
    });
    const state = makeCastPlaythrough("Sentinel Run", "Rowan", [
      makeCharacter("char_lyra", "Lyra"),
    ]);
    state.scenarioId = scenarioCard.id;
    state.scenarioDescription = "{{user}} checks {{char}}.";

    const expectedScenario = [
      "Rules of Sentinel Keep: \uE000TRIM\uE001 | \uE000MACRO_0\uE001 | {{unknownRule}}\n{{trim}}\nEnd.",
      "",
      "[Local Story Hook]",
      "Rowan checks Lyra.",
    ].join("\n");

    const input = parseUserInput("Inspect the archway.");
    const options = {
      getScenario: (id: string) =>
        id === scenarioCard.id ? scenarioCard : null,
    };

    const markerResult = assembleTurnPrompt(
      input,
      state,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeMarker(ENGINE_MARKER_IDS.SCENARIO, 1, true),
        makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2, true),
        makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3, true),
        makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4, true),
      ]),
      options,
    );
    const inlineResult = assembleTurnPrompt(
      input,
      state,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeModule("inline_scenario", 1, "HEADER\n{{trim}}\n{{scenario}}"),
        makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2, true),
        makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3, true),
        makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4, true),
      ]),
      options,
    );
    const fallbackResult = assembleTurnPrompt(
      input,
      state,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 1, true),
        makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 2, true),
        makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 3, true),
      ]),
      options,
    );

    const surface1Text = markerResult.messages[0]?.content;
    const inlineMessage = inlineResult.messages[0]?.content ?? "";
    expect(inlineMessage.startsWith("HEADER")).toBe(true);
    const surface2Text = inlineMessage.slice("HEADER".length);

    const inlineRuntime = findRuntimeMessage(inlineResult.messages);
    const fallbackRuntime = findRuntimeMessage(fallbackResult.messages);
    const surface3Text = extractRuntimeScenarioBlock(fallbackRuntime);

    expect(surface1Text).toBe(expectedScenario);
    expect(surface2Text).toBe(surface1Text);
    expect(surface3Text).toBe(surface1Text);
    expect(inlineRuntime).not.toContain("SCENARIO\n");

    for (const assembled of [markerResult, inlineResult, fallbackResult]) {
      const unknownWarnings = (assembled.warnings ?? []).filter((w) =>
        /unrecognized macros/i.test(w),
      );
      expect(unknownWarnings).toEqual([]);
    }

    // Part B: 500-entry deterministic seeded micro-soak
    const soakScenario = "SOAK_SCENARIO\r\n\uE000TRIM\uE001\r\n{{trim}}";
    const entries: MacroEntryInput[] = [
      {
        id: "soak-000",
        enabled: true,
        content:
          "{{setvar::s::{{scenario}}}}{{setvar::leak::\uE000MACRO_0\uE001}}{{setvar::step::0}}",
      },
      {
        id: "soak-001",
        enabled: true,
        content: "LEAK={{getvar::leak}}|SCEN={{scenario}}",
      },
    ];

    for (let i = 2; i < 500; i += 1) {
      const id = `soak-${String(i).padStart(3, "0")}`;
      let content: string;
      switch (i % 6) {
        case 0:
          content = `S${i}\r\n{{trim}}\r\n{{scenario}} | \uE000MACRO_0\uE001`;
          break;
        case 1:
          content = `{{setvar::v_${i % 10}::{{getvar::s}}}}{{getvar::v_${i % 10}}}`;
          break;
        case 2:
          content = `{{mystery_${i}}}|{{random::north::south::east::west}}|{{roll::2d6}}`;
          break;
        case 3:
          content = `{{setvar::chain::{{incvar::step}}}}|{{getvar::chain}}|\uE000TRIM\uE001`;
          break;
        case 4:
          content = `HEAD\n{{trim}}\n{{mystery_${i}}}|{{getvar::leak}}`;
          break;
        default:
          content = `{{setvar::echo_${i % 5}::{{scenario}}|{{mystery_${i}}}}}{{getvar::echo_${i % 5}}}`;
          break;
      }
      entries.push({ id, enabled: true, content });
    }

    const run1 = evaluatePromptMacros(entries, {
      scenario: soakScenario,
      rng: mulberry32(4207),
    });
    const run2 = evaluatePromptMacros(entries, {
      scenario: soakScenario,
      rng: mulberry32(4207),
    });

    expect(entries).toHaveLength(500);
    expect(run1.resolvedContentById.size).toBe(500);
    expect([...run2.resolvedContentById.entries()]).toEqual([
      ...run1.resolvedContentById.entries(),
    ]);
    expect([...run2.variables.entries()]).toEqual([
      ...run1.variables.entries(),
    ]);
    expect(run2.unknownMacros).toEqual(run1.unknownMacros);
    expect(run1.variables.get("leak")).toBe("\uE000MACRO_0\uE001");
    expect(run1.variables.get("s")).toBe(soakScenario);
    expect(run1.resolvedContentById.get("soak-001")).toBe(
      `LEAK=\uE000MACRO_0\uE001|SCEN=${soakScenario}`,
    );
    expect(run1.emittedSurfaces.has("scenario")).toBe(true);
  });

  const passingDoubleSubRows: ReadonlyArray<{
    label: string;
    playthrough: {
      scenarioDescription?: string;
      playerCharacter?: { name: string };
      player?: { name: string };
    };
    scenarioCard: Pick<ScenarioCard, "name" | "content"> | null;
    activeCastNames?: readonly string[] | string;
    expected: string;
  }> = [
    {
      label: "player name containing {{char}}",
      playthrough: { playerCharacter: { name: "{{char}}" } },
      scenarioCard: {
        name: "Clockwork Bazaar",
        content: "{{user}} enters {{char}}.",
      },
      activeCastNames: [],
      expected: "{{char}} enters Clockwork Bazaar.",
    },
    {
      label: "scenario card name containing regex replacement sequences",
      playthrough: { playerCharacter: { name: "Rowan" } },
      scenarioCard: { name: "A $& $' B", content: "Inside {{char}}." },
      activeCastNames: undefined,
      expected: "Inside A $& $' B.",
    },
    {
      label: "whitespace-only activeCastNames array",
      playthrough: {
        playerCharacter: { name: "Rowan" },
        scenarioDescription: "{{char}} waits.",
      },
      scenarioCard: null,
      activeCastNames: ["  ", "\t", ""],
      expected: "the characters waits.",
    },
    {
      label: "whitespace-only activeCastNames string",
      playthrough: {
        playerCharacter: { name: "Rowan" },
        scenarioDescription: "{{char}} waits.",
      },
      scenarioCard: null,
      activeCastNames: "   ",
      expected: "the characters waits.",
    },
  ];

  const bug200DoubleSubRows: ReadonlyArray<{
    label: string;
    playthrough: {
      scenarioDescription?: string;
      playerCharacter?: { name: string };
      player?: { name: string };
    };
    scenarioCard: Pick<ScenarioCard, "name" | "content"> | null;
    activeCastNames?: readonly string[] | string;
    expected: string;
  }> = [
    {
      label: "scenario card name containing {{user}}",
      playthrough: { playerCharacter: { name: "Rowan" } },
      scenarioCard: {
        name: "{{user}}'s Bazaar",
        content: "Welcome to {{char}}, {{user}}.",
      },
      activeCastNames: ["Lyra"],
      expected: "Welcome to {{user}}'s Bazaar, Rowan.",
    },
    {
      label: "active cast name containing {{user}}",
      playthrough: {
        playerCharacter: { name: "Rowan" },
        scenarioDescription: "{{char}} meets {{user}}.",
      },
      scenarioCard: null,
      activeCastNames: ["{{user}}", "Lyra"],
      expected: "{{user}}, Lyra meets Rowan.",
    },
  ];

  it.each(passingDoubleSubRows)(
    "composeScenarioContext_MacroTokensInNamesAndWhitespaceCast_AvoidsDoubleSubstitution ($label)",
    ({ playthrough, scenarioCard, activeCastNames, expected }) => {
      expect(
        composeScenarioContext(playthrough, scenarioCard, activeCastNames),
      ).toBe(expected);
    },
  );

  it.each(bug200DoubleSubRows)(
    "BUG-200: composeScenarioContext_MacroTokensInNamesAndWhitespaceCast_AvoidsDoubleSubstitution ($label)",
    ({ playthrough, scenarioCard, activeCastNames, expected }) => {
      expect(
        composeScenarioContext(playthrough, scenarioCard, activeCastNames),
      ).toBe(expected);
    },
  );

  it("BUG-200: expandMacros_CharNameContainingUserMacro_AvoidsDoubleSubstitution", () => {
    expect(expandMacros("{{char}} & {{user}}", "{{user}}", "Rowan")).toBe(
      "{{user}} & Rowan",
    );
  });

  it("applyCardGreetingToPlaythrough_MultiCastScenarioScopeSingleGreetingResetAndClamping", () => {
    // Arrange
    const pt = makeCastPlaythrough("Spire Run", "Rowan", [
      makeCharacter("char_lyra", "Lyra"),
      makeCharacter("char_bram", "Bram"),
    ]);
    const spireCard = makeScenarioCard({
      id: "scen_spire",
      name: "Glass Spire",
      content: "A spire of glass.",
      firstMes: "{{char}} greets {{user}}.",
      alternateGreetings: ["   ", "Storms lash {{char}} around {{user}}."],
    });
    const singleCard = makeScenarioCard({
      id: "scen_single",
      name: "Salt Keep",
      content: "A salt fortress.",
      firstMes: "Dawn hits {{char}} for {{user}}.",
      alternateGreetings: [],
    });

    // Step 1: High out-of-bounds index clamps to last valid non-empty greeting
    const highRes = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: spireCard.id, greetingIndex: 99 },
      spireCard,
    );
    expect(highRes).toEqual({ ok: true });
    expect(pt.messages).toHaveLength(1);
    expect(pt.messages[0]?.content).toBe(
      "Storms lash Glass Spire around Rowan.",
    );
    expect(pt.headSwipeState?.activeIndex).toBe(1);
    expect(pt.headSwipeState?.candidates).toHaveLength(2);
    expect(pt.headSwipeState?.candidates[0]?.message.content).toBe(
      "Glass Spire greets Rowan.",
    );
    expect(pt.headSwipeState?.candidates[0]?.message.content).not.toContain(
      "Lyra",
    );
    expect(pt.headSwipeState?.candidates[0]?.message.content).not.toContain(
      "Bram",
    );

    // Negative index clamps to index 0
    const lowRes = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: spireCard.id, greetingIndex: -5 },
      spireCard,
    );
    expect(lowRes).toEqual({ ok: true });
    expect(pt.messages[0]?.content).toBe("Glass Spire greets Rowan.");
    expect(pt.headSwipeState?.activeIndex).toBe(0);
    expect(pt.headSwipeState?.candidates).toHaveLength(2);

    // Step 2: Single-greeting card clears headSwipeState
    const singleRes = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: singleCard.id },
      singleCard,
    );
    expect(singleRes).toEqual({ ok: true });
    expect(pt.messages).toHaveLength(1);
    expect(pt.messages[0]?.content).toBe("Dawn hits Salt Keep for Rowan.");
    expect(pt.headSwipeState).toBeUndefined();

    // Step 3: Mismatched scenarioId leaves existing messages and headSwipeState untouched
    expect(
      applyCardGreetingToPlaythrough(
        pt,
        { source: "scenario", scenarioId: spireCard.id, greetingIndex: 1 },
        spireCard,
      ),
    ).toEqual({ ok: true });
    const messagesBefore = structuredClone(pt.messages);
    const swipeBefore = structuredClone(pt.headSwipeState);

    const mismatchRes = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: "scen_other" },
      spireCard,
    );
    expect(mismatchRes).toEqual({ ok: false, error: expect.any(String) });
    expect(pt.messages).toEqual(messagesBefore);
    expect(pt.headSwipeState).toEqual(swipeBefore);
  });

  it("assembleTurnPrompt_AuthorNoteScenarioMacroDedupsRuntimeAndDisabledMarkerFallsBack", () => {
    // Arrange
    const spireCard = makeScenarioCard({
      id: "scen_spire",
      name: "Glass Spire",
      content: "Rules of {{char}} keep {{unknownRule}} literal.",
    });
    const blankCard = makeScenarioCard({
      id: "scen_spire",
      name: "Glass Spire",
      content: "   ",
    });
    const expectedComposed =
      "Rules of Glass Spire keep {{unknownRule}} literal.\n\n[Local Story Hook]\nRowan meets Lyra.";
    const input = parseUserInput("Walk through the nave.");
    const baseModules = [
      makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 1, true),
      makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 2, true),
      makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 3, true),
    ];

    const buildBaseState = (): Playthrough => {
      const pt = makeCastPlaythrough("Spire Prompt", "Rowan", [
        makeCharacter("char_lyra", "Lyra"),
      ]);
      pt.scenarioId = spireCard.id;
      pt.scenarioDescription = "{{user}} meets {{char}}.";
      return pt;
    };

    const getSpire = (id: string) => (id === spireCard.id ? spireCard : null);

    // Case 1: Enabled Author's Note with {{scenario}} deduplicates WORLD_RUNTIME_STATE
    const state1 = buildBaseState();
    state1.authorNote = {
      enabled: true,
      depth: 2,
      content: "AN: {{scenario}}",
    };
    const res1 = assembleTurnPrompt(
      input,
      state1,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig(baseModules),
      { getScenario: getSpire },
    );
    expect(
      res1.messages.filter((m) => m.content.includes(`AN: ${expectedComposed}`)),
    ).toHaveLength(1);
    expect(findRuntimeMessage(res1.messages)).not.toContain("SCENARIO\n");
    expect(
      (res1.warnings ?? []).filter((w) => w.includes("{{unknownRule}}")),
    ).toEqual([]);
    expect(res1.promptUsage.breakdown.modules).toBeGreaterThan(0);

    // Case 2: Disabled Author's Note omits AN and falls back to WORLD_RUNTIME_STATE
    const state2 = buildBaseState();
    state2.authorNote = {
      enabled: false,
      depth: 2,
      content: "AN: {{scenario}}",
    };
    const res2 = assembleTurnPrompt(
      input,
      state2,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig(baseModules),
      { getScenario: getSpire },
    );
    expect(res2.messages.some((m) => m.content.includes("AN:"))).toBe(false);
    expect(findRuntimeMessage(res2.messages)).toContain(
      `SCENARIO\n${expectedComposed}`,
    );

    // Case 3: Disabled SCENARIO marker emits no standalone block and falls back to WORLD_RUNTIME_STATE
    const state3 = buildBaseState();
    state3.authorNote = undefined;
    const res3 = assembleTurnPrompt(
      input,
      state3,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeMarker(ENGINE_MARKER_IDS.SCENARIO, 0, false),
        ...baseModules,
      ]),
      { getScenario: getSpire },
    );
    expect(
      res3.messages.filter(
        (m) => m.role === "system" && m.content === expectedComposed,
      ),
    ).toHaveLength(0);
    expect(findRuntimeMessage(res3.messages)).toContain(
      `SCENARIO\n${expectedComposed}`,
    );

    // Case 4: Enabled SCENARIO marker with blank hook and blank card emits no empty message or SCENARIO block
    const state4 = buildBaseState();
    state4.authorNote = undefined;
    state4.scenarioDescription = "   ";
    const res4 = assembleTurnPrompt(
      input,
      state4,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeMarker(ENGINE_MARKER_IDS.SCENARIO, 0, true),
        ...baseModules,
      ]),
      { getScenario: (id: string) => (id === blankCard.id ? blankCard : null) },
    );
    expect(res4.messages.every((m) => m.content.trim().length > 0)).toBe(true);
    expect(findRuntimeMessage(res4.messages)).not.toContain("SCENARIO\n");
  });

  it("evaluatePromptMacros_UndefinedNameFallbacksAndHostileChatTranscripts_ShieldsWithoutStallOrInjection", () => {
    // Undefined userName / charName fall back to shielded literal tokens instead of stalling 8 passes
    const fallbackRes = evaluatePromptMacros(
      [
        {
          id: "e1",
          enabled: true,
          content:
            "{{setvar::g::Hi {{user}}}}{{setvar::c::Bye {{char}}}}",
        },
        {
          id: "e2",
          enabled: true,
          content: "{{getvar::g}}|{{getvar::c}}",
        },
      ],
      {},
    );
    expect(fallbackRes.variables.get("g")).toBe("Hi {{user}}");
    expect(fallbackRes.variables.get("c")).toBe("Bye {{char}}");
    expect(fallbackRes.resolvedContentById.get("e1")).toBe("");
    expect(fallbackRes.resolvedContentById.get("e2")).toBe(
      "Hi {{user}}|Bye {{char}}",
    );

    // Hostile live chat transcripts cannot execute {{scenario}}, {{trim}}, or {{setvar}}
    const hostilePayload = "{{scenario}}\n{{trim}}\n{{setvar::pwn::1}}";
    const transcriptRes = evaluatePromptMacros(
      [
        {
          id: "e1",
          enabled: true,
          content:
            "U={{lastUserMessage}}|C={{lastCharMessage}}|L={{lastMessage}}|N={{char}}|G={{group}}",
        },
      ],
      {
        scenario: "SECRET_SCENARIO_DATA",
        charName: "{{setvar::charPwn::1}}",
        groupNames: "{{scenario}}",
        lastMessage: hostilePayload,
        lastCharMessage: hostilePayload,
        lastUserMessage: hostilePayload,
      },
    );

    expect(transcriptRes.resolvedContentById.get("e1")).toBe(
      `U=${hostilePayload}|C=${hostilePayload}|L=${hostilePayload}|N={{setvar::charPwn::1}}|G={{scenario}}`,
    );
    expect(transcriptRes.variables.has("pwn")).toBe(false);
    expect(transcriptRes.variables.has("charPwn")).toBe(false);
    expect(transcriptRes.emittedSurfaces.has("scenario")).toBe(false);
  });

  it("assembleTurnPrompt_WhitespaceCastMemberInActiveCast_TrimsAndFiltersBlankCastNames", () => {
    const state = makeCastPlaythrough("Cast Trim Run", "Rowan", [
      makeCharacter("char_alice", "Alice"),
      makeCharacter("char_blank", "   "),
    ]);
    state.scenarioDescription = "{{char}} greets {{user}}.";

    const assembled = assembleTurnPrompt(
      parseUserInput("Hello"),
      state,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeMarker(ENGINE_MARKER_IDS.SCENARIO, 1, true),
        makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2, true),
        makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3, true),
        makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4, true),
      ]),
      { getScenario: () => null },
    );

    expect(assembled.messages[0]?.content).toBe("Alice greets Rowan.");
  });

  const bug204UnknownMacroSentinelRows: ReadonlyArray<{
    label: string;
    entries: MacroEntryInput[];
    ctx: PromptMacroContext;
    expectedResolved: Record<string, string>;
    expectedUnknownMacros: string[];
    expectedScenarioEmitted?: boolean;
  }> = [
    {
      label: "outer unknown wrapping {{scenario}}",
      entries: [{ id: "e1", enabled: true, content: "{{ {{scenario}} }}" }],
      ctx: { scenario: "Glass Spire" },
      expectedResolved: { e1: "{{ Glass Spire }}" },
      expectedUnknownMacros: ["{{glass spire}}"],
      expectedScenarioEmitted: true,
    },
    {
      label: "outer unknown wrapping {{user}} with brace payload",
      entries: [{ id: "e1", enabled: true, content: "{{ {{user}} }}" }],
      ctx: { userName: "{{bar}}" },
      expectedResolved: { e1: "{{ {{bar}} }}" },
      expectedUnknownMacros: ["{{{{bar}}}}"],
    },
    {
      label: "outer unknown wrapping {{getvar::s}} with shielded braces",
      entries: [
        { id: "e1", enabled: true, content: "{{setvar::s::{{user}} baz}}" },
        { id: "e2", enabled: true, content: "{{ {{getvar::s}} }}" },
      ],
      ctx: { userName: "{{bar}}" },
      expectedResolved: { e1: "", e2: "{{ {{bar}} baz }}" },
      expectedUnknownMacros: ["{{{{bar}} baz}}"],
    },
    {
      label: "outer unknown wrapping {{trim}} alongside real {{trim}}",
      entries: [
        {
          id: "e1",
          enabled: true,
          content: "A\n{{trim}}\n{{ {{trim}} }}\nB",
        },
      ],
      ctx: {},
      expectedResolved: { e1: "A{{ {{trim}} }}\nB" },
      expectedUnknownMacros: ["{{{{trim}}}}"],
    },
    {
      label: "prefixed unknown macro embedding {{scenario}}",
      entries: [{ id: "e1", enabled: true, content: "{{ foo_{{scenario}} }}" }],
      ctx: { scenario: "Bar" },
      expectedResolved: { e1: "{{ foo_Bar }}" },
      expectedUnknownMacros: ["{{foo_bar}}"],
      expectedScenarioEmitted: true,
    },
    {
      label:
        "shielded {{scenario}} resolving to built-in macro name stays non-re-evaluated",
      entries: [{ id: "e1", enabled: true, content: "{{ {{scenario}} }}" }],
      ctx: { scenario: "user", userName: "Alice" },
      expectedResolved: { e1: "{{ user }}" },
      expectedUnknownMacros: ["{{user}}"],
      expectedScenarioEmitted: true,
    },
    {
      label: "whitespace-only {{scenario}} wrapped by outer braces",
      entries: [{ id: "e1", enabled: true, content: "{{ {{scenario}} }}" }],
      ctx: { scenario: "   " },
      expectedResolved: { e1: "{{     }}" },
      expectedUnknownMacros: [],
      expectedScenarioEmitted: false,
    },
    {
      label: "3-level nested unknown wrapping {{scenario}}",
      entries: [
        { id: "e1", enabled: true, content: "{{ {{ {{scenario}} }} }}" },
      ],
      ctx: { scenario: "Vault" },
      expectedResolved: { e1: "{{ {{ Vault }} }}" },
      expectedUnknownMacros: ["{{vault}}", "{{{{ vault }}}}"],
      expectedScenarioEmitted: true,
    },
  ];

  it.each(bug204UnknownMacroSentinelRows)(
    "BUG-204: evaluatePromptMacros_OuterUnknownWrappingShieldedInner_UnshieldsUnknownMacros ($label)",
    ({
      entries,
      ctx,
      expectedResolved,
      expectedUnknownMacros,
      expectedScenarioEmitted,
    }) => {
      const result = evaluatePromptMacros(entries, ctx);

      for (const [entryId, expectedText] of Object.entries(expectedResolved)) {
        const actual = result.resolvedContentById.get(entryId);
        expect(actual).toBe(expectedText);
        expect(actual).not.toMatch(/[\uE000-\uE0FF]/);
      }
      expect(result.unknownMacros).toEqual(expectedUnknownMacros);
      for (const macro of result.unknownMacros) {
        expect(macro).not.toMatch(/[\uE000-\uE0FF]/);
        expect(macro.toLowerCase()).not.toMatch(/bl\d+_|_\d+lb/);
      }
      if (expectedScenarioEmitted !== undefined) {
        expect(result.emittedSurfaces.has("scenario")).toBe(
          expectedScenarioEmitted,
        );
      }
    },
  );

  it("BUG-204: evaluatePromptMacros_All256PuaOccupiedNonceFallback_UnshieldsUnknownMacrosWithoutLeak", () => {
    const all256Pua = Array.from({ length: 256 }, (_, idx) =>
      String.fromCharCode(0xe000 + idx),
    ).join("");
    // Also include nonce 0 delimiters verbatim so chooseSentinelDelimiters advances to nonce 1
    const saturationPrefix = `${all256Pua}|\uE000BL0_|_0LB\uE001|`;

    const result = evaluatePromptMacros(
      [
        {
          id: "setup",
          enabled: true,
          content: "{{setvar::s::{{char}}}}",
        },
        {
          id: "wrapped",
          enabled: true,
          content: `${saturationPrefix}{{ {{scenario}} }}|{{ {{user}} }}|{{ {{getvar::s}} }}|{{ {{trim}} }}|{{ foo_{{scenario}} }}`,
        },
      ],
      {
        scenario: "Sunken Keep",
        userName: "{{baz}}",
        charName: "{{bar}}",
      },
    );

    expect(result.resolvedContentById.get("wrapped")).toBe(
      `${saturationPrefix}{{ Sunken Keep }}|{{ {{baz}} }}|{{ {{bar}} }}|{{ {{trim}} }}|{{ foo_Sunken Keep }}`,
    );
    expect(result.unknownMacros).toEqual([
      "{{sunken keep}}",
      "{{{{baz}}}}",
      "{{{{bar}}}}",
      "{{{{trim}}}}",
      "{{foo_sunken keep}}",
    ]);
    for (const macro of result.unknownMacros) {
      expect(macro).not.toMatch(/[\uE000-\uE0FF]/);
      expect(macro.toLowerCase()).not.toContain("bl0_");
      expect(macro.toLowerCase()).not.toContain("bl1_");
      expect(macro.toLowerCase()).not.toContain("_0lb");
      expect(macro.toLowerCase()).not.toContain("_1lb");
    }
  });

  it("BUG-204: assembleTurnPrompt_OuterUnknownWrappingShieldedInner_EmitsCleanWarningsWithoutSentinels", () => {
    const scenarioCard = makeScenarioCard({
      id: "scen_warn",
      name: "Amber Vault",
      content: "Vault of {{char}}",
    });
    const state = makeCastPlaythrough("Warning Run", "Rowan", [
      makeCharacter("char_lyra", "Lyra"),
    ]);
    state.scenarioId = scenarioCard.id;

    const assembled = assembleTurnPrompt(
      parseUserInput("Check warnings."),
      state,
      false,
      [],
      DEFAULT_BUDGET,
      makePromptConfig([
        makeModule("wrapped_unknown", 1, "{{ {{scenario}} }} {{ {{trim}} }}"),
        makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2, true),
        makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3, true),
        makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4, true),
      ]),
      {
        getScenario: (id: string) =>
          id === scenarioCard.id ? scenarioCard : null,
      },
    );

    expect(assembled.messages[0]?.content).toBe(
      "{{ Vault of Amber Vault }} {{ {{trim}} }}",
    );
    expect(findRuntimeMessage(assembled.messages)).not.toContain("SCENARIO\n");
    const unknownWarnings = (assembled.warnings ?? []).filter((w) =>
      /unrecognized macros/i.test(w),
    );
    expect(unknownWarnings).toEqual([
      "Unrecognized macros left literal in prompt: {{vault of amber vault}}, {{{{trim}}}}",
    ]);
    for (const warning of assembled.warnings ?? []) {
      expect(warning).not.toMatch(/[\uE000-\uE0FF]/);
    }
  });

  it("evaluatePromptMacros_ShieldedMacroUsedAsVariableKey_UnshieldsKeysWithoutSentinelLeak", () => {
    const result = evaluatePromptMacros(
      [
        {
          id: "set",
          enabled: true,
          content:
            "{{setvar::{{user}}::hello}}{{addvar::{{user}}:: world}}{{setvar::{{scenario}}::1}}{{incvar::{{scenario}}}}",
        },
        {
          id: "read",
          enabled: true,
          content:
            "u={{getvar::{{user}}}}|has={{hasvar::{{user}}}}|s={{getvar::{{scenario}}}}|{{deletevar::{{user}}}}after={{hasvar::{{user}}}}",
        },
      ],
      {
        userName: "{{alice}}",
        scenario: "VaultKey",
      },
    );

    expect(result.resolvedContentById.get("set")).toBe("2");
    expect(result.resolvedContentById.get("read")).toBe(
      "u=hello world|has=true|s=2|after=false",
    );
    expect(result.variables.get("VaultKey")).toBe("2");
    expect(result.variables.has("{{alice}}")).toBe(false);
    for (const key of result.variables.keys()) {
      expect(key).not.toMatch(/[\uE000-\uE0FF]/);
    }
  });
});

function makePersona(name: string): PlayerPersona {
  return {
    id: `persona_${name.toLowerCase()}`,
    name,
    description: "A traveler.",
    bodyType: "average",
    appearance: "Travel cloak.",
    initialClothing: [],
    isDefault: true,
  };
}

function makeCharacter(id: string, name: string): CharacterTemplate {
  return {
    id,
    name,
    version: 1,
    content: `${name}'s sheet.`,
    summary: `${name} summary.`,
    startingClothing: [],
  };
}

function makeCastPlaythrough(
  title: string,
  playerName: string,
  cast: CharacterTemplate[],
): Playthrough {
  return createBlankPlaythrough(title, makePersona(playerName), cast);
}

function makeScenarioCard(
  overrides: Pick<ScenarioCard, "id" | "name" | "content"> &
    Partial<ScenarioCard>,
): ScenarioCard {
  return {
    tags: [],
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    ...overrides,
  };
}

function makeMarker(
  id: string,
  order: number,
  enabled: boolean,
): PromptPresetModule {
  return {
    id,
    name: id,
    description: "",
    content: "",
    order,
    enabled,
    role: "system",
    marker: true,
    injectionPosition: 0,
  };
}

function makeModule(
  id: string,
  order: number,
  content: string,
  enabled = true,
): PromptPresetModule {
  return {
    id,
    name: id,
    description: "",
    content,
    order,
    enabled,
    role: "system",
    marker: false,
    injectionPosition: 0,
  };
}

function makePromptConfig(modules: PromptPresetModule[]): PromptConfig {
  return {
    modules: { turn: modules },
    squashSystemMessages: false,
  };
}

function findRuntimeMessage(
  messages: ReadonlyArray<{ role: string; content: string }>,
): string {
  const match = messages.find(
    (m) => m.role === "system" && m.content.includes("CURRENT STATE"),
  );
  expect(match).toBeDefined();
  return match!.content;
}

function extractRuntimeScenarioBlock(runtimeContent: string): string {
  const prefix = "SCENARIO\n";
  const startIdx = runtimeContent.indexOf(prefix);
  expect(startIdx).toBeGreaterThanOrEqual(0);
  const endIdx = runtimeContent.indexOf("\n\nCURRENT STATE", startIdx);
  expect(endIdx).toBeGreaterThan(startIdx);
  return runtimeContent.slice(startIdx + prefix.length, endIdx);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
