import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyStatePatch } from "../src/engine/engine";
import type { MemoryEvent, Playthrough, ScenarioSeed } from "../src/schemas";
import type {
  CharacterBrainstormOutput,
  ProviderTurn,
  TurnProvider,
} from "../src/server/provider";
import {
  buildFleshOutStoryContext,
  fleshOutCharacterAction,
  fleshOutCharacterDraftAction,
  generateNewCharacterAction,
  revertToSimpleCharacterAction,
} from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { executeTurn, retryAssistantTurn } from "../src/server/turnActions";

const tempDirs: string[] = [];

function createTempDirs(): { dataDir: string; imagesDir: string } {
  const root = mkdtempSync(join(tmpdir(), "bobbinloom-p55-cast-"));
  tempDirs.push(root);
  return {
    dataDir: join(root, "playthroughs"),
    imagesDir: join(root, "images"),
  };
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeStubProvider(overrides: Partial<TurnProvider> = {}): TurnProvider {
  return {
    async generateTurn(): Promise<ProviderTurn> {
      return { turn: { narrative: "Stub narrative." } };
    },
    async generateScenarioSeed(): Promise<ScenarioSeed> {
      throw new Error("not used in phase55 cast tests");
    },
    async summarizeChapter(): Promise<{
      name: string;
      shortDescription: string;
      fullSummary: string;
    }> {
      throw new Error("not used in phase55 cast tests");
    },
    async compactStorySoFar(): Promise<{ summary: string }> {
      throw new Error("not used in phase55 cast tests");
    },
    async embedTexts(): Promise<number[][]> {
      return [];
    },
    async generateCharacterSheet(): Promise<string> {
      return "[Species]: Human\n\n[Personality]\n- Watchful and steady.";
    },
    async refineCharacterSheet(): Promise<string> {
      throw new Error("not used in phase55 cast tests");
    },
    async reformatCharacterSheet(): Promise<string> {
      throw new Error("not used in phase55 cast tests");
    },
    async suggestCharacterTags(): Promise<string[]> {
      return [];
    },
    async brainstormCharacter(): Promise<CharacterBrainstormOutput> {
      throw new Error("not used in phase55 cast tests");
    },
    ...overrides,
  };
}

function makeMemoryEvent(
  pt: Playthrough,
  id: string,
  summary: string,
  overrides: Partial<MemoryEvent> = {},
): MemoryEvent {
  return {
    id,
    playthroughId: pt.id,
    branchId: pt.branchId,
    turn: 1,
    type: "story",
    summary,
    importance: 1,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("phase 5.5 cast & flesh-out stateActions", () => {
  // 1. Contract
  it("buildFleshOutStoryContext respects chapter, recent, and timeline scopes", () => {
    const { dataDir } = createTempDirs();
    const base = createPlaythroughRecord(dataDir, "Context Scope Contract");
    base.scenarioDescription = "Foggy harbour town of Blackwater.";
    base.worldState = [
      {
        id: "ws_tide",
        name: "High Tide",
        description: "The lower docks are flooded.",
      },
    ];
    base.playerCharacter.name = "Avery";
    base.playerCharacter.bodyType = "wiry {{user}}";
    base.playerCharacter.description = "{{user}} keeps a brass compass.";
    if (base.characters[0]) {
      base.characters[0].memorySummary = "{{char}} trusts {{user}}.";
    }

    const patched = applyStatePatch(base, {
      characterAddSimple: [
        {
          name: "Scout",
          description: "Watches the pier.",
          storyRole: "Lookout",
        },
        {
          name: "Barkeep",
          description: "Polishes mugs.",
          storyRole: "Innkeeper",
        },
      ],
    });
    const pt = patched.state;
    const scout = pt.characters.find((c) => c.name === "Scout")!;

    pt.currentChapterStartedAtTurn = 2;
    pt.messages = [
      {
        id: "msg_1",
        role: "user",
        content: "PRIOR_CH_MSG: Arrival at dawn.",
        turn: 1,
        createdAt: "2026-01-01T00:00:01.000Z",
      },
      {
        id: "msg_2",
        role: "user",
        content: "HIDDEN_MSG: Whispered system note.",
        hidden: true,
        turn: 2,
        createdAt: "2026-01-01T00:00:02.000Z",
      },
      {
        id: "msg_3",
        role: "assistant",
        content: `OLD_CH2_MSG_${"x".repeat(7000)}`,
        turn: 2,
        createdAt: "2026-01-01T00:00:03.000Z",
      },
      {
        id: "msg_4",
        role: "user",
        content: `MID_CH2_MSG_${"y".repeat(7000)}`,
        turn: 2,
        createdAt: "2026-01-01T00:00:04.000Z",
      },
      {
        id: "msg_5",
        role: "assistant",
        content: "NEW_CH2_MSG_1: Lanterns ignite.",
        turn: 3,
        createdAt: "2026-01-01T00:00:05.000Z",
      },
      {
        id: "msg_6",
        role: "user",
        content: "NEW_CH2_MSG_2: Bells toll midnight.",
        turn: 3,
        createdAt: "2026-01-01T00:00:06.000Z",
      },
      {
        id: "msg_7",
        role: "user",
        content: "TRAILING_HIDDEN_MSG: Synthetic instruction.",
        hidden: true,
        turn: 3,
        createdAt: "2026-01-01T00:00:07.000Z",
      },
    ];

    const compressed = Array.from({ length: 10 }, (_, idx) =>
      makeMemoryEvent(
        pt,
        `comp_${idx}`,
        idx < 5 ? `COMP_OLD_${idx}` : `COMP_KEPT_${idx}`,
        {
          turn: idx + 1,
          importance: idx < 5 ? 3 : 2,
          tags: idx < 5 ? [] : ["scout"],
        },
      ),
    );
    const live = [
      makeMemoryEvent(pt, "evt_unrelated", "UNRELATED_RAIN_DRIZZLED", {
        turn: 11,
        importance: 1,
        tags: ["weather"],
      }),
      ...Array.from({ length: 10 }, (_, idx) =>
        makeMemoryEvent(
          pt,
          `live_${idx}`,
          idx < 5 ? `Scout checked pier ${idx}` : `LIVE_MILESTONE_${idx}`,
          {
            turn: 12 + idx,
            importance: idx < 5 ? 1 : 4,
            tags: [],
          },
        ),
      ),
    ];
    pt.memoryLayers = { recent: [], compressed };
    pt.memoryEvents = live;

    // scope: "chapter"
    const chapterCtx = buildFleshOutStoryContext(pt, scout, 4000, {
      scope: "chapter",
    });
    expect(chapterCtx).toContain("Setting: Foggy harbour town of Blackwater.");
    expect(chapterCtx).toContain(
      "Active World State / Environment:\n- High Tide: The lower docks are flooded.",
    );
    expect(chapterCtx).toContain(
      "Player Character: Avery (wiry Avery) — Avery keeps a brass compass.",
    );
    expect(chapterCtx).not.toContain("{{user}}");
    expect(chapterCtx).toContain("- Mira (Human)");
    expect(chapterCtx).toContain("{{char}} trusts Avery.");
    expect(chapterCtx).toContain(
      "- Barkeep [Role: Innkeeper]: Polishes mugs.",
    );
    expect(chapterCtx).not.toContain("- Scout [Role:");
    expect(chapterCtx).not.toContain("HIDDEN_MSG");
    expect(chapterCtx).not.toContain("TRAILING_HIDDEN_MSG");
    expect(chapterCtx).not.toContain("PRIOR_CH_MSG");
    expect(chapterCtx).not.toContain("OLD_CH2_MSG_");
    expect(chapterCtx).toContain("MID_CH2_MSG_");
    expect(chapterCtx).toContain("NEW_CH2_MSG_1: Lanterns ignite.");
    expect(chapterCtx).toContain("NEW_CH2_MSG_2: Bells toll midnight.");

    // Excluding target by case-insensitive name even when id differs
    const byNameCtx = buildFleshOutStoryContext(
      pt,
      { id: "unrelated_id", name: "barkeep" },
      4000,
      { scope: "chapter" },
    );
    expect(byNameCtx).not.toContain("- Barkeep [Role:");
    expect(byNameCtx).toContain("- Scout [Role: Lookout]: Watches the pier.");

    // scope: "recent" with recentCount: 3
    const recentCtx = buildFleshOutStoryContext(pt, scout, 4000, {
      scope: "recent",
      recentCount: 3,
    });
    expect(recentCtx).toContain("Recent Scene Transcript:");
    expect(recentCtx).not.toContain("PRIOR_CH_MSG");
    expect(recentCtx).not.toContain("OLD_CH2_MSG_");
    expect(recentCtx).not.toContain("HIDDEN_MSG");
    expect(recentCtx).not.toContain("TRAILING_HIDDEN_MSG");
    expect(recentCtx).toContain("MID_CH2_MSG_");
    expect(recentCtx).toContain("NEW_CH2_MSG_1: Lanterns ignite.");
    expect(recentCtx).toContain("NEW_CH2_MSG_2: Bells toll midnight.");

    // scope: "timeline" across memoryLayers.compressed + memoryEvents (capped at 15)
    const timelineCtx = buildFleshOutStoryContext(pt, scout, 4000, {
      scope: "timeline",
    });
    expect(timelineCtx).toContain("Story Timeline Highlights:");
    expect(timelineCtx).not.toContain("UNRELATED_RAIN_DRIZZLED");
    expect(timelineCtx).not.toContain("COMP_OLD_0");
    expect(timelineCtx).not.toContain("COMP_OLD_4");
    expect(timelineCtx).toContain("COMP_KEPT_5");
    expect(timelineCtx).toContain("COMP_KEPT_9");
    expect(timelineCtx).toContain("Scout checked pier 0");
    expect(timelineCtx).toContain("LIVE_MILESTONE_9");
    const timelineEventLines = timelineCtx.match(/^- \[Turn \d+\]/gm) ?? [];
    expect(timelineEventLines).toHaveLength(15);
  });

  // 2. Contract
  it("generateNewCharacterAction enforces tier isolation, scene placement, and error statuses", async () => {
    const { dataDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Generate Contract");
    const baselineTemplateCount = pt.characterTemplates.length;

    // 404 missing playthrough
    const missingRes = await generateNewCharacterAction(
      dataDir,
      "missing_playthrough_id",
      makeStubProvider(),
      { tier: "simple" },
    );
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.status).toBe(404);

    // 501 provider lacks generateNewCharacter
    const unsupportedRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      makeStubProvider(),
      { tier: "simple" },
    );
    expect(unsupportedRes.ok).toBe(false);
    if (!unsupportedRes.ok) expect(unsupportedRes.status).toBe(501);

    // 502 provider throws
    const throwingProvider = makeStubProvider({
      generateNewCharacter: async () => {
        throw new Error("model timeout");
      },
    });
    const failedRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      throwingProvider,
      { tier: "simple" },
    );
    expect(failedRes.ok).toBe(false);
    if (!failedRes.ok) expect(failedRes.status).toBe(502);

    // 499 aborted AbortSignal without persisting
    const ac = new AbortController();
    const abortProvider = makeStubProvider({
      generateNewCharacter: async () => {
        ac.abort();
        return {
          name: "Phantom",
          storyRole: "Apparition",
          description: "Should not be persisted.",
        };
      },
    });
    const abortedRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      abortProvider,
      { tier: "simple" },
      ac.signal,
    );
    expect(abortedRes.ok).toBe(false);
    if (!abortedRes.ok) expect(abortedRes.status).toBe(499);
    expect(
      getPlaythroughRecord(dataDir, pt.id)?.characters.some(
        (c) => c.name === "Phantom",
      ),
    ).toBe(false);

    // tier: "simple" + inScene: false
    const simpleProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "Corin",
        storyRole: "Courier",
        description: "Carries sealed letters.",
        mood: "alert",
        towardPlayer: "curious",
      }),
    });
    const simpleRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      simpleProvider,
      { tier: "simple", inScene: false },
    );
    expect(simpleRes.ok).toBe(true);
    if (!simpleRes.ok) return;
    expect(simpleRes.character.templateId).toBeUndefined();
    expect(simpleRes.state.characterTemplates).toHaveLength(
      baselineTemplateCount,
    );
    expect(simpleRes.state.activeCharacters).not.toContain(
      simpleRes.character.id,
    );

    // tier: "detailed" + default inScene (omitted -> true)
    const detailedProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "Lyra",
        storyRole: "Archivist",
        description: "Keeps old charts.",
        clothing: [{ slot: "Top", name: "Linen vest" }],
        sheetContent:
          "[Species]: Elf\n\n[Personality]\n- Meticulous and patient.",
      }),
    });
    const detailedRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      detailedProvider,
      { tier: "detailed" },
    );
    expect(detailedRes.ok).toBe(true);
    if (!detailedRes.ok) return;
    expect(detailedRes.character.templateId).toBeDefined();
    expect(detailedRes.state.activeCharacters).toContain(
      detailedRes.character.id,
    );
    const tpl = detailedRes.state.characterTemplates.find(
      (t) => t.id === detailedRes.character.templateId,
    );
    expect(tpl).toBeDefined();
    expect(tpl?.content).toContain("[Species]: Elf");
    expect(tpl?.content).toContain("[Personality]\n- Meticulous and patient.");
    expect(tpl?.content).toContain("[Likes]\n(not established)");
    expect(tpl?.content).toContain("[Dislikes]\n(not established)");

    // tier: "simple" + explicit inScene: true
    const inSceneSimpleProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "Doran",
        storyRole: "Dockhand",
        description: "Hauls crates by the quay.",
      }),
    });
    const inSceneSimpleRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      inSceneSimpleProvider,
      { tier: "simple", inScene: true },
    );
    expect(inSceneSimpleRes.ok).toBe(true);
    if (!inSceneSimpleRes.ok) return;
    expect(inSceneSimpleRes.character.templateId).toBeUndefined();
    expect(inSceneSimpleRes.state.activeCharacters).toContain(
      inSceneSimpleRes.character.id,
    );

    const persisted = getPlaythroughRecord(dataDir, pt.id)!;
    expect(persisted.characters.some((c) => c.name === "Corin")).toBe(true);
    expect(persisted.characters.some((c) => c.name === "Lyra")).toBe(true);
    expect(persisted.characters.some((c) => c.name === "Doran")).toBe(true);
    expect(persisted.activeCharacters).not.toContain(simpleRes.character.id);
    expect(persisted.activeCharacters).toContain(detailedRes.character.id);
    expect(persisted.activeCharacters).toContain(inSceneSimpleRes.character.id);
  });

  // 3. Stateful
  it("runs draft -> flesh-out -> same-turn revert -> re-flesh-out -> post-turn revert rejection lifecycle", async () => {
    const { dataDir, imagesDir } = createTempDirs();
    const base = createPlaythroughRecord(dataDir, "Flesh-Out Lifecycle");
    base.turn = 2;

    const added = applyStatePatch(base, {
      characterAddSimple: [
        {
          name: "Bram",
          description: "Weathered lantern-maker.",
          storyRole: "Artisan",
        },
      ],
    });
    const bramId = added.state.characters.find((c) => c.name === "Bram")!.id;
    const enriched = applyStatePatch(added.state, {
      characterMemory: [
        {
          characterId: bramId,
          memorySummary: "Gave Avery a spare flint.",
        },
      ],
      characterClothingAdd: [
        {
          characterId: bramId,
          items: [{ slot: "Top", name: "Leather apron", state: "soot-stained" }],
        },
      ],
    });
    updatePlaythroughRecord(dataDir, enriched.state);

    // Step 1: Draft without mutating disk
    const draftProvider = makeStubProvider({
      generateCharacterSheet: async () =>
        "[Species]: Dwarf\n\n[Personality]\n- Gruff but generous.",
    });
    const draftOut = await fleshOutCharacterDraftAction(
      dataDir,
      base.id,
      bramId,
      draftProvider,
      4000,
    );
    expect(draftOut.ok).toBe(true);
    if (!draftOut.ok) return;
    expect(draftOut.content).toContain("[Species]: Dwarf");
    expect(draftOut.content).toContain("[Dislikes]\n(not established)");

    const afterDraft = getPlaythroughRecord(dataDir, base.id)!;
    const bramAfterDraft = afterDraft.characters.find((c) => c.id === bramId)!;
    expect(bramAfterDraft.templateId).toBeUndefined();
    expect(bramAfterDraft.memorySummary).toBe("Gave Avery a spare flint.");
    expect(afterDraft.characterTemplates).toHaveLength(
      base.characterTemplates.length,
    );

    // Step 2: Confirm with approved draft (provider must not be called)
    const nonCallingProvider = makeStubProvider({
      generateCharacterSheet: async () => {
        throw new Error("should skip provider when acceptedContent is given");
      },
    });
    const fleshOut1 = await fleshOutCharacterAction(
      dataDir,
      base.id,
      bramId,
      nonCallingProvider,
      draftOut.content,
      4000,
    );
    expect(fleshOut1.ok).toBe(true);
    if (!fleshOut1.ok) return;

    const promotedBram = fleshOut1.state.characters.find(
      (c) => c.id === bramId,
    )!;
    const expectedTemplateId = `tmpl_fleshed_${bramId}`;
    expect(promotedBram.templateId).toBe(expectedTemplateId);
    expect(promotedBram.fleshedOutAtTurn).toBe(2);
    expect(promotedBram.memorySummary).not.toBe("Gave Avery a spare flint.");
    expect(promotedBram.preFleshOutState).toEqual({
      description: "Weathered lantern-maker.",
      storyRole: "Artisan",
      memorySummary: "Gave Avery a spare flint.",
      clothing: [{ slot: "Top", name: "Leather apron", state: "soot-stained" }],
    });
    expect(
      fleshOut1.state.characterTemplates.some(
        (t) => t.id === expectedTemplateId,
      ),
    ).toBe(true);

    // Step 3: Same-turn revert restores exact preFleshOutState & deletes unreferenced template
    const reverted = revertToSimpleCharacterAction(
      dataDir,
      base.id,
      bramId,
      imagesDir,
    );
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;

    const revertedBram = reverted.state.characters.find(
      (c) => c.id === bramId,
    )!;
    expect(revertedBram.templateId).toBeUndefined();
    expect(revertedBram.fleshedOutAtTurn).toBeUndefined();
    expect(revertedBram.preFleshOutState).toBeUndefined();
    expect(revertedBram.description).toBe("Weathered lantern-maker.");
    expect(revertedBram.storyRole).toBe("Artisan");
    expect(revertedBram.memorySummary).toBe("Gave Avery a spare flint.");
    expect(revertedBram.clothing).toEqual([
      { slot: "Top", name: "Leather apron", state: "soot-stained" },
    ]);
    expect(
      reverted.state.characterTemplates.some(
        (t) => t.id === expectedTemplateId,
      ),
    ).toBe(false);

    // Step 4: Re-flesh-out on same turn
    const fleshOut2 = await fleshOutCharacterAction(
      dataDir,
      base.id,
      bramId,
      nonCallingProvider,
      draftOut.content,
      4000,
    );
    expect(fleshOut2.ok).toBe(true);
    if (!fleshOut2.ok) return;
    expect(
      fleshOut2.state.characters.find((c) => c.id === bramId)?.templateId,
    ).toBe(expectedTemplateId);

    // Step 5 & 6: Advance turn -> revert is rejected with 400
    fleshOut2.state.turn = 3;
    updatePlaythroughRecord(dataDir, fleshOut2.state);

    const lateRevert = revertToSimpleCharacterAction(
      dataDir,
      base.id,
      bramId,
      imagesDir,
    );
    expect(lateRevert.ok).toBe(false);
    if (!lateRevert.ok) expect(lateRevert.status).toBe(400);
    expect(
      getPlaythroughRecord(dataDir, base.id)?.characters.find(
        (c) => c.id === bramId,
      )?.templateId,
    ).toBe(expectedTemplateId);
  });

  // 4. [Suspected Bug — Standalone it]
  it("BUG-054: buildFleshOutStoryContext with scope recent and recentCount 0 or negative includes zero messages — see docs/BUGS.md", () => {
    const { dataDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Recent Zero Count");
    pt.messages = [
      {
        id: "m1",
        role: "user",
        content: "RECENT_ZERO_ALPHA",
        turn: 1,
        createdAt: "2026-01-01T00:00:01.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "RECENT_ZERO_BETA",
        turn: 1,
        createdAt: "2026-01-01T00:00:02.000Z",
      },
      {
        id: "m3",
        role: "user",
        content: "RECENT_ZERO_GAMMA",
        turn: 2,
        createdAt: "2026-01-01T00:00:03.000Z",
      },
    ];

    const zeroCtx = buildFleshOutStoryContext(pt, { name: "Scout" }, 4000, {
      scope: "recent",
      recentCount: 0,
    });
    expect(zeroCtx).not.toContain("Recent Scene Transcript:");
    expect(zeroCtx).not.toContain("RECENT_ZERO_ALPHA");
    expect(zeroCtx).not.toContain("RECENT_ZERO_BETA");
    expect(zeroCtx).not.toContain("RECENT_ZERO_GAMMA");

    const negativeCtx = buildFleshOutStoryContext(pt, { name: "Scout" }, 4000, {
      scope: "recent",
      recentCount: -2,
    });
    expect(negativeCtx).not.toContain("Recent Scene Transcript:");
    expect(negativeCtx).not.toContain("RECENT_ZERO_ALPHA");
    expect(negativeCtx).not.toContain("RECENT_ZERO_BETA");
    expect(negativeCtx).not.toContain("RECENT_ZERO_GAMMA");
  });

  // 5. [Suspected Bug — Standalone it]
  it("BUG-054: buildFleshOutStoryContext with scope timeline and empty character name excludes unrelated low-importance events — see docs/BUGS.md", () => {
    const { dataDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Timeline Empty Name");
    pt.memoryEvents = [
      makeMemoryEvent(pt, "evt_low", "A stray cat crossed the wet cobbles.", {
        turn: 1,
        importance: 1,
        tags: ["ambient"],
      }),
      makeMemoryEvent(pt, "evt_high", "The harbor gate collapsed in flames.", {
        turn: 2,
        importance: 4,
        tags: ["plot"],
      }),
    ];

    const ctx = buildFleshOutStoryContext(pt, { name: "" }, 4000, {
      scope: "timeline",
    });
    expect(ctx).not.toContain("A stray cat crossed the wet cobbles.");
    expect(ctx).toContain("The harbor gate collapsed in flames.");
  });

  // 6. [Suspected Bug — Standalone it]
  it("BUG-052: generateNewCharacterAction increments collision suffix uniquely across 4+ duplicate names — see docs/BUGS.md", async () => {
    const { dataDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Collision Counter");
    const elenaProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "Elena",
        storyRole: "Scholar",
        description: "Studies ancient runes.",
      }),
    });

    const createdNames: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await generateNewCharacterAction(
        dataDir,
        pt.id,
        elenaProvider,
        { tier: "simple" },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      createdNames.push(res.character.name);
    }

    expect(createdNames).toEqual([
      "Elena",
      "Elena (2)",
      "Elena (3)",
      "Elena (4)",
    ]);

    const persistedNames = getPlaythroughRecord(dataDir, pt.id)!
      .characters.filter((c) => c.name.startsWith("Elena"))
      .map((c) => c.name);
    expect(persistedNames).toEqual([
      "Elena",
      "Elena (2)",
      "Elena (3)",
      "Elena (4)",
    ]);
  });

  // 7. [Suspected Bug — Standalone it]
  it("BUG-053: generateNewCharacterAction with tier detailed rejects blank or missing sheetContent with status 502 — see docs/BUGS.md", async () => {
    const { dataDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Blank Sheet Guard");
    const baselineChars = pt.characters.length;
    const baselineTemplates = pt.characterTemplates.length;

    const blankSheetProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "Hollow",
        storyRole: "Stranger",
        description: "Missing sheet body.",
        sheetContent: "",
      }),
    });
    const blankRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      blankSheetProvider,
      { tier: "detailed" },
    );
    expect(blankRes.ok).toBe(false);
    if (!blankRes.ok) expect(blankRes.status).toBe(502);

    const missingSheetProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "HollowTwo",
        storyRole: "Stranger",
        description: "Undefined sheet body.",
      }),
    });
    const missingRes = await generateNewCharacterAction(
      dataDir,
      pt.id,
      missingSheetProvider,
      { tier: "detailed" },
    );
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.status).toBe(502);

    const stored = getPlaythroughRecord(dataDir, pt.id)!;
    expect(stored.characters).toHaveLength(baselineChars);
    expect(stored.characterTemplates).toHaveLength(baselineTemplates);
  });

  // 8. [Suspected Bug — Standalone it]
  it("BUG-053: generateNewCharacterAction strips malformed clothing items with blank slot or name — see docs/BUGS.md", async () => {
    const { dataDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Malformed Clothing");
    const clothingProvider = makeStubProvider({
      generateNewCharacter: async () => ({
        name: "Nadia",
        storyRole: "Courier",
        description: "Always dressed for rain.",
        clothing: [
          { slot: "   ", name: "Leather belt" },
          { slot: "Top", name: "" },
          { slot: "Feet", name: "   " },
          { slot: "Hands", name: "Wool gloves", state: "worn" },
        ],
        sheetContent: "[Species]: Human\n\n[Personality]\n- Pragmatic.",
      }),
    });

    const res = await generateNewCharacterAction(
      dataDir,
      pt.id,
      clothingProvider,
      { tier: "detailed" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const expectedClothing = [
      { slot: "Hands", name: "Wool gloves", state: "worn" },
    ];
    expect(res.character.clothing).toEqual(expectedClothing);

    const tpl = res.state.characterTemplates.find(
      (t) => t.id === res.character.templateId,
    );
    expect(tpl?.startingClothing).toEqual(expectedClothing);

    const stored = getPlaythroughRecord(dataDir, pt.id)!;
    const storedChar = stored.characters.find((c) => c.id === res.character.id);
    const storedTpl = stored.characterTemplates.find(
      (t) => t.id === res.character.templateId,
    );
    expect(storedChar?.clothing).toEqual(expectedClothing);
    expect(storedTpl?.startingClothing).toEqual(expectedClothing);
  });

  // 9. [Suspected Bug — Standalone it]
  it("BUG-051: fleshOutCharacterAction followed by retryAssistantTurn on Turn 1 does not corrupt Turn 0 snapshot or leak Scout — see docs/BUGS.md", async () => {
    const { dataDir, imagesDir } = createTempDirs();
    const pt = createPlaythroughRecord(dataDir, "Snapshot Leak Retry");
    expect(pt.turn).toBe(0);
    expect(pt.characters.map((c) => c.name)).toEqual(["Mira"]);

    // Turn 1 adds simple NPC "Scout" and advances to turn 1
    const turn1Provider = makeStubProvider({
      generateTurn: async () => ({
        turn: {
          narrative: "A hooded scout slips through the tavern door.",
          statePatch: {
            characterAddSimple: [
              {
                name: "Scout",
                description: "A watchful trail scout.",
                storyRole: "Informant",
              },
            ],
          },
        },
      }),
    });
    const turn1 = await executeTurn(
      pt,
      "I scan the tavern entrance.",
      turn1Provider,
      false,
    );
    updatePlaythroughRecord(dataDir, turn1.state);

    expect(turn1.state.turn).toBe(1);
    const turn1Assistant = turn1.state.messages.find(
      (m) => m.role === "assistant",
    )!;
    const scout = turn1.state.characters.find((c) => c.name === "Scout")!;
    expect(scout).toBeDefined();

    // Flesh out "Scout" on Turn 1
    const sheetProvider = makeStubProvider({
      generateCharacterSheet: async () =>
        "[Species]: Human\n\n[Personality]\n- Alert and resourceful.",
    });
    const fleshed = await fleshOutCharacterAction(
      dataDir,
      pt.id,
      scout.id,
      sheetProvider,
      undefined,
      4000,
    );
    expect(fleshed.ok).toBe(true);
    if (!fleshed.ok) return;

    // Pre-turn (turn: 0) snapshot for Turn 1 must never contain Turn-1-only "Scout"
    const turn0Snapshot = fleshed.state.snapshots?.[turn1Assistant.id];
    expect(turn0Snapshot).toBeDefined();
    expect(turn0Snapshot?.turn).toBe(0);
    expect(turn0Snapshot?.characters.map((c) => c.name)).toEqual(["Mira"]);
    expect(
      turn0Snapshot?.characterTemplates.some(
        (t) => t.name === "Scout" || t.id === `tmpl_fleshed_${scout.id}`,
      ),
    ).toBe(false);

    // Retry Turn 1 where regenerated response does NOT add "Scout"
    const retryProvider = makeStubProvider({
      generateTurn: async () => ({
        turn: {
          narrative: "The tavern stays quiet; nobody new enters.",
        },
      }),
    });
    const retried = await retryAssistantTurn(
      dataDir,
      pt.id,
      turn1Assistant.id,
      retryProvider,
      false,
      65536,
      undefined,
      undefined,
      imagesDir,
    );
    expect(retried.ok).toBe(true);
    if (!retried.ok) return;

    expect(retried.state.characters.map((c) => c.name)).toEqual(["Mira"]);
    expect(
      retried.state.characterTemplates.some(
        (t) => t.name === "Scout" || t.id === `tmpl_fleshed_${scout.id}`,
      ),
    ).toBe(false);

    const persisted = getPlaythroughRecord(dataDir, pt.id)!;
    expect(persisted.characters.map((c) => c.name)).toEqual(["Mira"]);
    expect(
      persisted.characterTemplates.some(
        (t) => t.name === "Scout" || t.id === `tmpl_fleshed_${scout.id}`,
      ),
    ).toBe(false);
  });
});
