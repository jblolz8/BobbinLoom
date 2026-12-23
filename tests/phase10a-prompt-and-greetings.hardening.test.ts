import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCardGreetingOpening,
  clampGreetingIndex,
  expandCharacterGreetings,
} from "../src/engine/ccv2Interop";
import {
  applyCardGreetingToPlaythrough,
  applyHeadSwipe,
  applyStatePatch,
  clampGreetingIndex as engineClampGreetingIndex,
  createBlankPlaythrough,
  createInitialPlaythrough,
  parseUserInput,
} from "../src/engine/engine";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import type {
  CharacterInstance,
  CharacterTemplate,
  Playthrough,
  PromptConfig,
  PromptPresetModule,
} from "../src/schemas";
import { addCharacterFromLibraryAction } from "../src/server/midStoryActions";
import {
  assembleTurnPrompt,
  compileCharacterPersonalities,
  compileDialogueExamples,
} from "../src/server/provider/promptBuilder";
import { updatePlaythroughContextAction } from "../src/server/stateActions";
import {
  createCharacterTemplateRecord,
  updatePlaythroughRecord,
} from "../src/server/store";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMarkerModule(
  id: string,
  order: number,
  enabled = true,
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
  };
}

function makeTemplate(
  overrides: Partial<CharacterTemplate> & Pick<CharacterTemplate, "id" | "name">,
): CharacterTemplate {
  return {
    version: 1,
    content: `${overrides.name} sheet content`,
    summary: `${overrides.name} summary`,
    startingClothing: [],
    ...overrides,
  };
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Phase 10A Hardening: Prompt Compilation & Card Greetings", () => {
  it("compileCharacterPersonalities, compileDialogueExamples, and Author's Note aliases handle single contributors, live renames, Simple NPCs, and dedup", () => {
    // Arrange
    const charA = makeTemplate({
      id: "tpl_a",
      name: "Aria",
      personality: "{{char}} greets {{user}}.",
      mesExample: "",
    });
    const charB = makeTemplate({
      id: "tpl_b",
      name: "Bram",
      personality: "   ",
      mesExample: "<START>\n{{char}}: Guard {{user}}.",
    });

    const pt = createInitialPlaythrough("Group Edge", undefined, [
      charA,
      charB,
    ]);
    pt.characters[0].name = "Lady Aria";

    const watchman: CharacterInstance = {
      id: "npc_watchman",
      templateId: undefined,
      name: "Watchman",
      playthroughId: pt.id,
      branchId: pt.branchId,
      storyRole: "Guard",
      description: "Alert",
      mood: "neutral",
      towardPlayer: "neutral",
      memorySummary: "Alert guard.",
      clothing: [],
      conditions: [],
      flags: [],
      createdAt: pt.createdAt,
      updatedAt: pt.createdAt,
    };
    pt.characters.push(watchman);
    pt.activeCharacters.push(watchman.id);

    // Act & Assert: single contributor skips "Name:\n" prefix, uses live rename, skips Simple NPC
    expect(compileCharacterPersonalities(pt)).toBe(
      "Lady Aria greets John Bobbin.",
    );
    expect(compileDialogueExamples(pt)).toBe(
      "<START>\nBram: Guard John Bobbin.",
    );

    // Arrange: enable second personality and Author's Note aliases under markerless preset
    pt.characterTemplates[1].personality = "Steady.";
    pt.authorNote = {
      enabled: true,
      content: "AN_P={{charPersonality}}\nAN_E={{dialogueExamples}}",
      depth: 2,
      role: "system",
    };

    const markerlessConfig: PromptConfig = { modules: { turn: [] } };
    const input = parseUserInput("Look around the courtyard.");

    // Act
    const withAuthorNote = assembleTurnPrompt(
      input,
      pt,
      true,
      [],
      undefined,
      markerlessConfig,
    );

    // Assert: Author's Note receives compiled aliases & CURRENT STATE deduplicates both
    expect(
      withAuthorNote.messages.some((m) =>
        m.content.includes(
          "AN_P=Lady Aria:\nLady Aria greets John Bobbin.\n\nBram:\nSteady.",
        ),
      ),
    ).toBe(true);
    expect(
      withAuthorNote.messages.some((m) =>
        m.content.includes("AN_E=<START>\nBram: Guard John Bobbin."),
      ),
    ).toBe(true);

    const stateMsgWithNote = withAuthorNote.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    );
    expect(stateMsgWithNote).toBeDefined();
    expect(stateMsgWithNote?.content).not.toContain("CHARACTER PERSONALITY");
    expect(stateMsgWithNote?.content).not.toContain("DIALOGUE EXAMPLES");

    // Act: disable Author's Note and re-assemble
    pt.authorNote.enabled = false;
    const withoutAuthorNote = assembleTurnPrompt(
      input,
      pt,
      true,
      [],
      undefined,
      markerlessConfig,
    );

    // Assert: Author's Note suppressed and CURRENT STATE restores both blocks
    expect(
      withoutAuthorNote.messages.some((m) => m.content.includes("AN_P=")),
    ).toBe(false);
    expect(
      withoutAuthorNote.messages.some((m) => m.content.includes("AN_E=")),
    ).toBe(false);

    const stateMsgWithoutNote = withoutAuthorNote.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    );
    expect(stateMsgWithoutNote).toBeDefined();
    expect(stateMsgWithoutNote?.content).toContain("CHARACTER PERSONALITY");
    expect(stateMsgWithoutNote?.content).toContain("DIALOGUE EXAMPLES");

    // Assert: explicit CHAR_PERSONALITY / DIALOGUE_EXAMPLES markers increase breakdown.stateSummary
    const explicitMarkerConfig: PromptConfig = {
      modules: {
        turn: [
          makeMarkerModule(ENGINE_MARKER_IDS.CHAR_PERSONALITY, 1),
          makeMarkerModule(ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES, 2),
          makeMarkerModule(ENGINE_MARKER_IDS.CHAT_HISTORY, 3),
          makeMarkerModule(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 4),
          makeMarkerModule(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 5),
        ],
      },
      squashSystemMessages: false,
    };
    const populatedMarkerRes = assembleTurnPrompt(
      input,
      pt,
      true,
      [],
      undefined,
      explicitMarkerConfig,
    );

    const emptyBaselinePt = structuredClone(pt);
    for (const tpl of emptyBaselinePt.characterTemplates) {
      tpl.personality = "";
      tpl.mesExample = "";
    }
    const emptyBaselineRes = assembleTurnPrompt(
      input,
      emptyBaselinePt,
      true,
      [],
      undefined,
      markerlessConfig,
    );

    expect(
      populatedMarkerRes.promptUsage.breakdown.stateSummary,
    ).toBeGreaterThan(emptyBaselineRes.promptUsage.breakdown.stateSummary);
  });

  it("promptBuilder refreshes active cast personality & dialogue examples across scene exit, enter, mid-story library add, player rename, and Author's Note toggles", async () => {
    // Arrange
    const root = createTempDir("bl-phase10a-");
    const dataDir = join(root, "playthroughs");
    const charactersDir = join(root, "characters");

    const aria = makeTemplate({
      id: "tpl_aria",
      name: "Aria",
      content: "Aria sheet prose",
      personality: "{{char}} stays poised with {{user}}.",
      mesExample: "<START>\n{{char}}: Stand ready, {{user}}.",
    });
    const bram = makeTemplate({
      id: "tpl_bram",
      name: "Bram",
      content: "Bram sheet prose",
      personality: "{{char}} guards flanks for {{user}}.",
      mesExample: "<START>\n{{char}}: Eyes open, {{user}}.",
    });

    const pt = createInitialPlaythrough("Cast Refresh", undefined, [
      aria,
      bram,
    ]);
    const ariaInstId = pt.characters[0].id;
    const bramInstId = pt.characters[1].id;

    const explicitConfig: PromptConfig = {
      modules: {
        turn: [
          makeMarkerModule(ENGINE_MARKER_IDS.CHAR_PERSONALITY, 1),
          makeMarkerModule(ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES, 2),
          makeMarkerModule(ENGINE_MARKER_IDS.CHAT_HISTORY, 3),
          makeMarkerModule(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 4),
          makeMarkerModule(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 5),
        ],
      },
      squashSystemMessages: false,
    };
    const input = parseUserInput("Check the gate.");

    // Act 1: initial active cast (Aria + Bram)
    const res1 = assembleTurnPrompt(
      input,
      pt,
      true,
      [],
      undefined,
      explicitConfig,
    );

    // Assert 1: both Aria: and Bram: appear; WORLD_RUNTIME_STATE does not duplicate them
    const persMsg1 = res1.messages.find((m) =>
      m.content.includes("stays poised"),
    );
    const exMsg1 = res1.messages.find((m) => m.content.includes("Stand ready"));
    const runtimeMsg1 = res1.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    );
    expect(persMsg1?.content).toContain("Aria:\n");
    expect(persMsg1?.content).toContain("Bram:\n");
    expect(exMsg1?.content).toContain("Aria:\n");
    expect(exMsg1?.content).toContain("Bram:\n");
    expect(runtimeMsg1).toBeDefined();
    expect(runtimeMsg1?.content).not.toContain("CHARACTER PERSONALITY");
    expect(runtimeMsg1?.content).not.toContain("DIALOGUE EXAMPLES");
    expect(runtimeMsg1?.content).not.toContain("stays poised");
    expect(runtimeMsg1?.content).not.toContain("guards flanks");
    expect(runtimeMsg1?.content).not.toContain("Stand ready");
    expect(runtimeMsg1?.content).not.toContain("Eyes open");

    // Act 2: remove Bram via characterExitScene
    const state2 = applyStatePatch(pt, {
      characterExitScene: [bramInstId],
    }).state;
    const res2 = assembleTurnPrompt(
      input,
      state2,
      true,
      [],
      undefined,
      explicitConfig,
    );

    // Assert 2: Bram disappears and Aria: header collapses when blocks.length === 1
    expect(res2.messages.some((m) => m.content.includes("guards flanks"))).toBe(
      false,
    );
    expect(res2.messages.some((m) => m.content.includes("Eyes open"))).toBe(
      false,
    );
    const persMsg2 = res2.messages.find((m) =>
      m.content.includes("stays poised"),
    );
    const exMsg2 = res2.messages.find((m) => m.content.includes("Stand ready"));
    expect(persMsg2?.content).toBe("Aria stays poised with John Bobbin.");
    expect(persMsg2?.content).not.toContain("Aria:\n");
    expect(exMsg2?.content).toBe("<START>\nAria: Stand ready, John Bobbin.");
    expect(exMsg2?.content).not.toContain("Aria:\n");

    // Act 3: remove Aria via characterExitScene
    const state3 = applyStatePatch(state2, {
      characterExitScene: [ariaInstId],
    }).state;
    const res3 = assembleTurnPrompt(
      input,
      state3,
      true,
      [],
      undefined,
      explicitConfig,
    );

    // Assert 3: zero personality or dialogue example blocks remain
    for (const msg of res3.messages) {
      expect(msg.content).not.toContain("CHARACTER PERSONALITY");
      expect(msg.content).not.toContain("DIALOGUE EXAMPLES");
      expect(msg.content).not.toContain("stays poised");
      expect(msg.content).not.toContain("Stand ready");
      expect(msg.content).not.toContain("guards flanks");
      expect(msg.content).not.toContain("Eyes open");
    }

    // Act 4: persist state3, create & add library template Cora, bring Bram back, rename player
    updatePlaythroughRecord(dataDir, state3);
    const cora = createCharacterTemplateRecord("Cora", charactersDir, {
      content: "Cora sheet",
      personality: "{{char}} guides {{user}}.",
      mesExample: "<START>\n{{char}}: Follow {{user}}.",
    });

    const addResult = await addCharacterFromLibraryAction(
      dataDir,
      state3.id,
      { templateId: cora.id, inScene: true },
      { charactersDir },
    );
    expect(addResult.ok).toBe(true);
    if (!addResult.ok) throw new Error(addResult.error);

    const state4 = applyStatePatch(addResult.state, {
      characterEnterScene: [bramInstId],
    }).state;
    state4.playerCharacter.name = "Rowan";
    updatePlaythroughRecord(dataDir, state4);

    const res4 = assembleTurnPrompt(
      input,
      state4,
      true,
      [],
      undefined,
      explicitConfig,
    );

    // Assert 4: Bram: precedes Cora: in characters append order, Aria excluded, {{user}} -> Rowan
    const persMsg4 = res4.messages.find((m) =>
      m.content.includes("Cora guides Rowan."),
    );
    const exMsg4 = res4.messages.find((m) =>
      m.content.includes("Follow Rowan."),
    );
    expect(persMsg4).toBeDefined();
    expect(exMsg4).toBeDefined();
    expect(persMsg4?.content.indexOf("Bram:\n")).toBeGreaterThanOrEqual(0);
    expect(persMsg4?.content.indexOf("Bram:\n")).toBeLessThan(
      persMsg4?.content.indexOf("Cora:\n") ?? -1,
    );
    expect(persMsg4?.content).toContain("Bram guards flanks for Rowan.");
    expect(persMsg4?.content).not.toContain("Aria");
    expect(persMsg4?.content).not.toContain("John Bobbin");
    expect(persMsg4?.content).not.toContain("{{user}}");

    expect(exMsg4?.content.indexOf("Bram:\n")).toBeGreaterThanOrEqual(0);
    expect(exMsg4?.content.indexOf("Bram:\n")).toBeLessThan(
      exMsg4?.content.indexOf("Cora:\n") ?? -1,
    );
    expect(exMsg4?.content).toContain("Eyes open, Rowan.");
    expect(exMsg4?.content).not.toContain("Aria");
    expect(exMsg4?.content).not.toContain("John Bobbin");
    expect(exMsg4?.content).not.toContain("{{user}}");

    // Act 5: switch to markerless preset and toggle Author's Note via updatePlaythroughContextAction
    const markerlessConfig: PromptConfig = { modules: { turn: [] } };
    const anOnOutcome = updatePlaythroughContextAction(dataDir, state4.id, {
      authorNote: {
        content: "Directive:\n{{personality}}",
        depth: 1,
        enabled: true,
        role: "system",
      },
    });
    expect(anOnOutcome.ok).toBe(true);
    if (!anOnOutcome.ok) throw new Error(anOnOutcome.error);

    const resNoteOn = assembleTurnPrompt(
      input,
      anOnOutcome.state,
      true,
      [],
      undefined,
      markerlessConfig,
    );
    const stateMsgNoteOn = resNoteOn.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    );
    expect(stateMsgNoteOn).toBeDefined();
    expect(stateMsgNoteOn?.content).not.toContain("CHARACTER PERSONALITY");
    expect(stateMsgNoteOn?.content).toContain("DIALOGUE EXAMPLES");

    const anOffOutcome = updatePlaythroughContextAction(dataDir, state4.id, {
      authorNote: {
        content: "Directive:\n{{personality}}",
        depth: 1,
        enabled: false,
        role: "system",
      },
    });
    expect(anOffOutcome.ok).toBe(true);
    if (!anOffOutcome.ok) throw new Error(anOffOutcome.error);

    const resNoteOff = assembleTurnPrompt(
      input,
      anOffOutcome.state,
      true,
      [],
      undefined,
      markerlessConfig,
    );
    const stateMsgNoteOff = resNoteOff.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    );
    expect(stateMsgNoteOff).toBeDefined();
    expect(stateMsgNoteOff?.content).toContain("CHARACTER PERSONALITY");
    expect(stateMsgNoteOff?.content).toContain("DIALOGUE EXAMPLES");
  });

  it("assembleTurnPrompt scales to a 64-character cast with 120 messages under a tight budget while preserving order, dedup, and determinism", () => {
    // Arrange: 32 active + 32 offscreen characters + 120 visible messages
    const activeTemplates: CharacterTemplate[] = Array.from(
      { length: 32 },
      (_, idx) => {
        const tag = String(idx).padStart(2, "0");
        return makeTemplate({
          id: `tpl_active_${tag}`,
          name: `Active${tag}`,
          content: `Active sheet ${tag}`,
          summary: `Active summary ${tag}`,
          personality: "",
          mesExample: "",
        });
      },
    );
    const offscreenTemplates: CharacterTemplate[] = Array.from(
      { length: 32 },
      (_, idx) => {
        const tag = String(idx).padStart(2, "0");
        return makeTemplate({
          id: `tpl_off_${tag}`,
          name: `Offscreen${tag}`,
          content: `Offscreen bio ${tag}`,
          summary: `Offscreen summary ${tag}`,
          personality: `OFFSCREEN_SECRET_${tag} {{char}}`,
          mesExample: `<START>\n{{char}}: OFFSCREEN_SECRET_${tag} {{user}}`,
        });
      },
    );

    const basePt = createInitialPlaythrough("Scale Cast", undefined, [
      ...activeTemplates,
      ...offscreenTemplates,
    ]);
    basePt.activeCharacters = basePt.characters
      .slice(0, 32)
      .map((c) => c.id);

    for (let turn = 1; turn <= 60; turn += 1) {
      basePt.messages.push(
        {
          id: `msg_u_${turn}`,
          role: "user",
          content: `Turn ${turn} player move across the crowded plaza ${"p".repeat(80)}`,
          createdAt: basePt.createdAt,
          turn,
        },
        {
          id: `msg_a_${turn}`,
          role: "assistant",
          content: `Turn ${turn} scene response amid bustling stalls ${"a".repeat(80)}`,
          createdAt: basePt.createdAt,
          turn,
        },
      );
    }

    const tightBudget = {
      contextWindow: 4096,
      reserveOutputTokens: 512,
      calibration: 1,
    };
    const input = parseUserInput("Survey the entire plaza.");

    const preMarkersConfig: PromptConfig = {
      modules: {
        turn: [
          makeMarkerModule(ENGINE_MARKER_IDS.CHAR_PERSONALITY, 1),
          makeMarkerModule(ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES, 2),
          makeMarkerModule(ENGINE_MARKER_IDS.CHAT_HISTORY, 3),
          makeMarkerModule(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 4),
          makeMarkerModule(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 5),
        ],
      },
      squashSystemMessages: false,
    };
    const postMarkersConfig: PromptConfig = {
      modules: {
        turn: [
          makeMarkerModule(ENGINE_MARKER_IDS.CHAT_HISTORY, 1),
          makeMarkerModule(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 2),
          makeMarkerModule(ENGINE_MARKER_IDS.CHAR_PERSONALITY, 3),
          makeMarkerModule(ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES, 4),
          makeMarkerModule(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 5),
        ],
      },
      squashSystemMessages: false,
    };
    const inlineModuleConfig: PromptConfig = {
      modules: {
        turn: [
          {
            id: "mod_inline_pers",
            name: "Inline Personality",
            description: "",
            content: "INLINE_P={{personality}}",
            order: 1,
            enabled: true,
            role: "system",
          },
          makeMarkerModule(ENGINE_MARKER_IDS.CHAT_HISTORY, 2),
          makeMarkerModule(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3),
          makeMarkerModule(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4),
        ],
      },
      squashSystemMessages: false,
    };
    const markerlessConfig: PromptConfig = { modules: { turn: [] } };

    const buildContributorState = (contributorCount: number): Playthrough => {
      const state = structuredClone(basePt);
      for (let i = 0; i < 32; i += 1) {
        const tag = String(i).padStart(2, "0");
        if (i < contributorCount) {
          state.characterTemplates[i].personality =
            `PERS_SIG_${tag}: {{char}} backs {{user}}.`;
          state.characterTemplates[i].mesExample =
            `<START>\n{{char}}: EX_SIG_${tag} with {{user}}.`;
        } else {
          state.characterTemplates[i].personality = "";
          state.characterTemplates[i].mesExample = "";
        }
      }
      return state;
    };

    // Act & Assert: step active contributors 0, 1, 2, 16
    for (const count of [0, 1, 2, 16]) {
      const state = buildContributorState(count);
      const compiledPers = compileCharacterPersonalities(state);
      const compiledEx = compileDialogueExamples(state);

      if (count === 0) {
        expect(compiledPers).toBe("");
        expect(compiledEx).toBe("");
        const zeroRes = assembleTurnPrompt(
          input,
          state,
          true,
          [],
          tightBudget,
          preMarkersConfig,
        );
        const joinedZero = zeroRes.messages.map((m) => m.content).join("\n");
        expect(joinedZero).not.toContain("CHARACTER PERSONALITY");
        expect(joinedZero).not.toContain("DIALOGUE EXAMPLES");
        expect(joinedZero).not.toContain("PERS_SIG_");
        expect(joinedZero).not.toContain("EX_SIG_");
        expect(joinedZero).not.toContain("OFFSCREEN_SECRET_");
      } else if (count === 1) {
        expect(compiledPers).toBe("PERS_SIG_00: Active00 backs John Bobbin.");
        expect(compiledPers).not.toContain("Active00:\n");
        expect(compiledEx).toBe("<START>\nActive00: EX_SIG_00 with John Bobbin.");
        expect(compiledEx).not.toContain("Active00:\n");
      } else {
        const persBlocks = compiledPers.split("\n\n");
        const exBlocks = compiledEx.split("\n\n");
        expect(persBlocks).toHaveLength(count);
        expect(exBlocks).toHaveLength(count);

        for (let i = 0; i < count; i += 1) {
          const tag = String(i).padStart(2, "0");
          const charName = `Active${tag}`;
          expect(persBlocks[i]).toBe(
            `${charName}:\nPERS_SIG_${tag}: ${charName} backs John Bobbin.`,
          );
          expect(exBlocks[i]).toBe(
            `${charName}:\n<START>\n${charName}: EX_SIG_${tag} with John Bobbin.`,
          );
        }
      }
    }

    // Act & Assert across all 4 timeline topologies at 16 active contributors
    const state16 = buildContributorState(16);
    const state16Inline = structuredClone(state16);
    state16Inline.authorNote = {
      enabled: true,
      content: "AN_EX={{mesExamples}}",
      depth: 1,
      role: "system",
    };

    const preRes = assembleTurnPrompt(
      input,
      state16,
      true,
      [],
      tightBudget,
      preMarkersConfig,
    );
    const postRes = assembleTurnPrompt(
      input,
      state16,
      true,
      [],
      tightBudget,
      postMarkersConfig,
    );
    const inlineRes = assembleTurnPrompt(
      input,
      state16Inline,
      true,
      [],
      tightBudget,
      inlineModuleConfig,
    );
    const markerlessRes = assembleTurnPrompt(
      input,
      state16,
      true,
      [],
      tightBudget,
      markerlessConfig,
    );

    const expectedPers16 = compileCharacterPersonalities(state16);
    const expectedEx16 = compileDialogueExamples(state16);

    for (const res of [preRes, postRes, inlineRes, markerlessRes]) {
      const joined = res.messages.map((m) => m.content).join("\n");
      expect(joined).not.toContain("OFFSCREEN_SECRET_");
      expect(res.droppedHistoryMessages).toBeGreaterThan(0);
    }

    expect(preRes.messages.some((m) => m.content === expectedPers16)).toBe(
      true,
    );
    expect(preRes.messages.some((m) => m.content === expectedEx16)).toBe(true);
    expect(postRes.messages.some((m) => m.content === expectedPers16)).toBe(
      true,
    );
    expect(postRes.messages.some((m) => m.content === expectedEx16)).toBe(
      true,
    );
    expect(
      inlineRes.messages.some(
        (m) => m.content === `INLINE_P=${expectedPers16}`,
      ),
    ).toBe(true);
    expect(
      inlineRes.messages.some((m) =>
        m.content.includes(`AN_EX=${expectedEx16}`),
      ),
    ).toBe(true);

    for (const dedupRes of [preRes, postRes, inlineRes]) {
      const runtimeMsg = dedupRes.messages.find((m) =>
        m.content.includes("CURRENT STATE"),
      );
      expect(runtimeMsg).toBeDefined();
      expect(runtimeMsg?.content).not.toContain("CHARACTER PERSONALITY");
      expect(runtimeMsg?.content).not.toContain("DIALOGUE EXAMPLES");
      expect(runtimeMsg?.content).not.toContain("PERS_SIG_");
      expect(runtimeMsg?.content).not.toContain("EX_SIG_");
    }

    const markerlessRuntimeMsg = markerlessRes.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    );
    expect(markerlessRuntimeMsg).toBeDefined();
    expect(markerlessRuntimeMsg?.content).toContain("CHARACTER PERSONALITY");
    expect(markerlessRuntimeMsg?.content).toContain("DIALOGUE EXAMPLES");
    expect(markerlessRuntimeMsg?.content).toContain(expectedPers16);
    expect(markerlessRuntimeMsg?.content).toContain(expectedEx16);

    expect(preRes.promptUsage.breakdown.stateSummary).toBe(
      postRes.promptUsage.breakdown.stateSummary,
    );

    // Determinism check across two independent runs
    const preResRepeat = assembleTurnPrompt(
      input,
      structuredClone(state16),
      true,
      [],
      tightBudget,
      preMarkersConfig,
    );
    expect(preResRepeat.messages).toEqual(preRes.messages);
    expect(preResRepeat.promptUsage).toEqual(preRes.promptUsage);
  });

  it("BUG-177: buildCardGreetingOpening handles NaN selectedIndex with a finite fallback index — see docs/BUGS.md", () => {
    // Act
    const res = buildCardGreetingOpening(
      ["First", "Second"],
      Number.NaN,
      "2026-01-01T00:00:00.000Z",
      () => "msg_nan",
    );

    // Assert
    expect(Number.isInteger(res.headSwipeState?.activeIndex)).toBe(true);
    expect(res.headSwipeState?.activeIndex).toBe(0);
    expect(res.message.content).toBe("First");
  });

  it("buildCardGreetingOpening and expandCharacterGreetings clamp index bounds and preserve literal dollar replacement tokens", () => {
    // Arrange & Act & Assert: index clamping
    for (const idx of [-1, Number.NEGATIVE_INFINITY]) {
      const res = buildCardGreetingOpening(
        ["First", "Second"],
        idx,
        "2026-01-01T00:00:00.000Z",
        () => "msg_0",
      );
      expect(res.headSwipeState?.activeIndex).toBe(0);
      expect(res.message.content).toBe("First");
    }

    for (const idx of [1.9, 999, Number.POSITIVE_INFINITY]) {
      const res = buildCardGreetingOpening(
        ["First", "Second"],
        idx,
        "2026-01-01T00:00:00.000Z",
        () => "msg_0",
      );
      expect(res.headSwipeState?.activeIndex).toBe(1);
      expect(res.message.content).toBe("Second");
    }

    const emptyRes = buildCardGreetingOpening(
      [],
      0,
      "2026-01-01T00:00:00.000Z",
      () => "msg_empty",
    );
    expect(emptyRes.message.content).toBe("");
    expect(emptyRes.headSwipeState).toBeUndefined();

    // Act & Assert: literal dollar replacement tokens and whitespace filtering
    const expanded = expandCharacterGreetings(
      {
        name: "Kael $$ $&",
        firstMes: "   \t\n ",
        alternateGreetings: [
          "",
          "{{char}} greets {{user}} ($1).",
          "   ",
          "{{char}} bows to {{user}}.",
        ],
      },
      "Rowan $& $$ %s",
    );
    expect(expanded).toEqual([
      "Kael $$ $& greets Rowan $& $$ %s ($1).",
      "Kael $$ $& bows to Rowan $& $$ %s.",
    ]);
  });

  it("applyCardGreetingToPlaythrough and applyHeadSwipe stay bounded and deterministic across 65 greetings and 300 swipe hops", () => {
    // Arrange & Assert 1 -> 2 threshold and initial greetingIndex clamping
    const oneGreetingTpl = makeTemplate({
      id: "tpl_one",
      name: "Solo",
      firstMes: "Only greeting for {{user}}.",
      alternateGreetings: [],
    });
    const ptOne = createBlankPlaythrough("Threshold One", undefined, [
      oneGreetingTpl,
    ]);
    expect(
      applyCardGreetingToPlaythrough(ptOne, {
        characterTemplateId: oneGreetingTpl.id,
      }),
    ).toEqual({ ok: true });
    expect(ptOne.headSwipeState).toBeUndefined();

    const twoGreetingTpl = makeTemplate({
      id: "tpl_two",
      name: "Duo",
      firstMes: "Greeting 0",
      alternateGreetings: ["Greeting 1"],
    });

    const ptTwoLow = createBlankPlaythrough("Threshold Low", undefined, [
      twoGreetingTpl,
    ]);
    expect(
      applyCardGreetingToPlaythrough(ptTwoLow, {
        characterTemplateId: twoGreetingTpl.id,
        greetingIndex: -10,
      }),
    ).toEqual({ ok: true });
    expect(ptTwoLow.headSwipeState?.candidates).toHaveLength(2);
    expect(ptTwoLow.headSwipeState?.activeIndex).toBe(0);
    expect(ptTwoLow.messages[0]?.content).toBe("Greeting 0");

    const ptTwoHigh = createBlankPlaythrough("Threshold High", undefined, [
      twoGreetingTpl,
    ]);
    expect(
      applyCardGreetingToPlaythrough(ptTwoHigh, {
        characterTemplateId: twoGreetingTpl.id,
        greetingIndex: 999,
      }),
    ).toEqual({ ok: true });
    expect(ptTwoHigh.headSwipeState?.candidates).toHaveLength(2);
    expect(ptTwoHigh.headSwipeState?.activeIndex).toBe(1);
    expect(ptTwoHigh.messages[0]?.content).toBe("Greeting 1");

    // Arrange 65 greetings (1 firstMes + 64 non-empty alternateGreetings + blank entries)
    const altGreetings: string[] = [];
    for (let i = 1; i <= 64; i += 1) {
      if (i % 4 === 0) {
        altGreetings.push("", "   \t\n ");
      }
      altGreetings.push(`{{char}} greeting #${i} for {{user}}.`);
    }
    const tpl65 = makeTemplate({
      id: "tpl_65",
      name: "Lyra",
      firstMes: "{{char}} greeting #0 for {{user}}.",
      alternateGreetings: altGreetings,
    });

    const basePt = createBlankPlaythrough("Soak", undefined, [tpl65]);
    const expanded = expandCharacterGreetings(
      tpl65,
      basePt.playerCharacter.name,
    );
    expect(expanded).toHaveLength(65);

    const applied65 = applyCardGreetingToPlaythrough(basePt, {
      characterTemplateId: tpl65.id,
      greetingIndex: 0,
    });
    expect(applied65).toEqual({ ok: true });
    const headMsgId = basePt.messages[0].id;

    const runSoak = (seedPt: Playthrough) => {
      let cur = structuredClone(seedPt);
      const rng = mulberry32(1337);
      let firstVisitedIndex = 0;
      let step1State:
        | Pick<
            Playthrough,
            "messages" | "headSwipeState" | "characters" | "characterTemplates"
          >
        | undefined;
      const trajectory: Array<{
        targetIdx: number;
        activeIndex: number;
        content: string;
      }> = [];

      for (let step = 1; step <= 300; step += 1) {
        let targetIdx: number;
        if (step === 1) {
          targetIdx = Math.floor(rng() * 65);
          firstVisitedIndex = targetIdx;
        } else if (step === 300) {
          targetIdx = firstVisitedIndex;
        } else if (step === 10) {
          targetIdx = 64;
        } else if (step === 11) {
          targetIdx = 0;
        } else if (step === 12) {
          targetIdx = 64;
        } else if (step % 25 === 0) {
          targetIdx = cur.headSwipeState?.activeIndex ?? 0;
        } else {
          targetIdx = Math.floor(rng() * 65);
        }

        const swipeRes = applyHeadSwipe(cur, headMsgId, targetIdx);
        expect(swipeRes.ok).toBe(true);
        if (!swipeRes.ok) throw new Error(swipeRes.error);
        cur = swipeRes.state;

        expect(cur.turn).toBe(0);
        expect(cur.messages).toHaveLength(1);
        expect(cur.messages[0]?.id).toBe(headMsgId);
        expect(cur.headSwipeState?.candidates).toHaveLength(65);
        expect(cur.headSwipeState?.activeIndex).toBe(targetIdx);
        expect(cur.messages[0]?.content).toBe(expanded[targetIdx]);

        if (!cur.headSwipeState) {
          throw new Error("Expected headSwipeState to remain defined");
        }

        if (step === 1) {
          step1State = {
            messages: structuredClone(cur.messages),
            headSwipeState: structuredClone(cur.headSwipeState),
            characters: structuredClone(cur.characters),
            characterTemplates: structuredClone(cur.characterTemplates),
          };
        }

        if (step === 300) {
          expect(step1State).toBeDefined();
          expect(cur.messages).toEqual(step1State?.messages);
          expect(cur.headSwipeState).toEqual(step1State?.headSwipeState);
          expect(cur.characters).toEqual(step1State?.characters);
          expect(cur.characterTemplates).toEqual(
            step1State?.characterTemplates,
          );
        }

        trajectory.push({
          targetIdx,
          activeIndex: cur.headSwipeState.activeIndex,
          content: cur.messages[0].content,
        });
      }

      return { trajectory, finalState: cur };
    };

    // Act
    const run1 = runSoak(basePt);
    const run2 = runSoak(basePt);

    // Assert: identical swipe trajectories and final deterministic fields across runs
    expect(run1.trajectory).toEqual(run2.trajectory);
    expect(run1.finalState.messages).toEqual(run2.finalState.messages);
    expect(run1.finalState.headSwipeState).toEqual(
      run2.finalState.headSwipeState,
    );
    expect(run1.finalState.characters).toEqual(run2.finalState.characters);
    expect(run1.finalState.characterTemplates).toEqual(
      run2.finalState.characterTemplates,
    );
  });

  it("clampGreetingIndex re-export matches ccv2Interop and stays bounded, integer, signed-zero-free, and idempotent across boundary matrices", () => {
    // Assert: barrel re-export points to the exact same function
    expect(engineClampGreetingIndex).toBe(clampGreetingIndex);

    // Arrange
    const cases: ReadonlyArray<readonly [number, number, number]> = [
      [0, 0, 0],
      [5, 0, 0],
      [-3, 0, 0],
      [Number.NaN, 0, 0],
      [Number.POSITIVE_INFINITY, 0, 0],
      [1, -5, 0],
      [1, Number.NEGATIVE_INFINITY, 0],
      [-1, 1, 0],
      [0, 1, 0],
      [1, 1, 0],
      [5, 1, 0],
      [Number.NaN, 3, 0],
      [Number.NEGATIVE_INFINITY, 3, 0],
      [Number.MIN_SAFE_INTEGER, 3, 0],
      [-1, 3, 0],
      [-0.0001, 3, 0],
      [-0, 3, 0],
      [0, 3, 0],
      [0.9, 3, 0],
      [1, 3, 1],
      [1.999, 3, 1],
      [2, 3, 2],
      [3, 3, 2],
      [Number.MAX_SAFE_INTEGER, 3, 2],
      [Number.POSITIVE_INFINITY, 3, 2],
    ];

    // Act & Assert: exact table via Object.is (catches -0, NaN, and float leaks)
    for (const [index, count, expected] of cases) {
      expect(Object.is(clampGreetingIndex(index, count), expected)).toBe(true);
    }

    // Arrange: deterministic boundary matrix sweep
    const indices = [
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      Number.MIN_SAFE_INTEGER,
      -100,
      -1.1,
      -0.5,
      -0.0001,
      -0,
      0,
      0.9,
      1,
      1.9,
      64,
      65,
      Number.MAX_SAFE_INTEGER,
      Number.POSITIVE_INFINITY,
    ];
    const counts = [-5, 0, 1, 2, 3, 65];

    // Act & Assert: sign, bounds, integrality, and idempotence invariants
    for (const count of counts) {
      for (const index of indices) {
        const result = clampGreetingIndex(index, count);
        expect(Object.is(result, -0)).toBe(false);
        if (count <= 0) {
          expect(Object.is(result, 0)).toBe(true);
        } else {
          expect(
            Number.isInteger(result) && result >= 0 && result <= count - 1,
          ).toBe(true);
        }
        expect(clampGreetingIndex(result, count)).toBe(result);
      }
    }
  });

  it("clampGreetingIndex stays in strict parity with buildCardGreetingOpening across empty, single, and multi-greeting counts", () => {
    // Arrange & Act & Assert: count = 0
    for (const idx of [0, 5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = buildCardGreetingOpening(
        [],
        idx,
        "2026-01-01T00:00:00.000Z",
        () => "msg_0",
      );
      expect(res.message.content).toBe("");
      expect(res.headSwipeState).toBeUndefined();
      expect(clampGreetingIndex(idx, 0)).toBe(0);
    }

    // Arrange & Act & Assert: count = 1
    for (const idx of [
      Number.NaN,
      -1,
      -0,
      0,
      1.9,
      99,
      Number.POSITIVE_INFINITY,
    ]) {
      const res = buildCardGreetingOpening(
        ["Only"],
        idx,
        "2026-01-01T00:00:00.000Z",
        () => "msg_1",
      );
      expect(res.message.content).toBe("Only");
      expect(res.headSwipeState).toBeUndefined();
      expect(Object.is(clampGreetingIndex(idx, 1), 0)).toBe(true);
    }

    // Arrange & Act & Assert: count = 3
    const greetings = ["G0", "G1", "G2"];
    for (const idx of [
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      -1,
      -0.0001,
      -0,
      0,
      1.999,
      2,
      99,
      Number.POSITIVE_INFINITY,
    ]) {
      const expected = clampGreetingIndex(idx, 3);
      const res = buildCardGreetingOpening(
        greetings,
        idx,
        "2026-01-01T00:00:00.000Z",
        () => "msg_3",
      );
      expect(Object.is(res.headSwipeState?.activeIndex, expected)).toBe(true);
      expect(res.message.content).toBe(greetings[expected]);
    }
  });
});
