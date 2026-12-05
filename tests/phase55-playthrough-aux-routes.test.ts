import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { ProviderManager } from "../src/server/providerManager";
import { MockProvider } from "../src/server/provider";
import type {
  SuggestPlaythroughTagsInput,
  TurnProvider,
} from "../src/server/provider";
import { TimeoutError } from "../src/server/provider/openaiClient";
import {
  createBlankPlaythroughRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import type { Playthrough } from "../src/schemas";

let tempDirs: string[] = [];
let apps: FastifyInstance[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of apps) {
    await app.close();
  }
  apps = [];
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

interface TestHarness {
  app: FastifyInstance;
  dataDir: string;
  imagesDir: string;
  charactersDir: string;
  settingsDir: string;
  manager: ProviderManager;
}

function createHarness(): TestHarness {
  const root = mkdtempSync(join(tmpdir(), "bobbinloom-aux-routes-"));
  tempDirs.push(root);

  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const charactersDir = join(root, "characters");
  const settingsDir = join(root, "settings");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(charactersDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });

  const manager = new ProviderManager(settingsDir);
  const app = Fastify();
  apps.push(app);

  app.register(playthroughRoutes, {
    dataDir,
    imagesDir,
    charactersDir,
    manager,
  });

  return { app, dataDir, imagesDir, charactersDir, settingsDir, manager };
}

function makeStubProvider(overrides: Partial<TurnProvider> = {}): TurnProvider {
  const mock = new MockProvider();
  return {
    generateTurn: mock.generateTurn.bind(mock),
    generateScenarioSeed: mock.generateScenarioSeed.bind(mock),
    summarizeChapter: mock.summarizeChapter.bind(mock),
    compactStorySoFar: mock.compactStorySoFar.bind(mock),
    embedTexts: mock.embedTexts.bind(mock),
    generateCharacterSheet: mock.generateCharacterSheet.bind(mock),
    refineCharacterSheet: mock.refineCharacterSheet.bind(mock),
    reformatCharacterSheet: mock.reformatCharacterSheet.bind(mock),
    suggestCharacterTags: mock.suggestCharacterTags.bind(mock),
    suggestPlaythroughTags: mock.suggestPlaythroughTags.bind(mock),
    brainstormCharacter: mock.brainstormCharacter.bind(mock),
    generateNewCharacter: mock.generateNewCharacter.bind(mock),
    ...overrides,
  };
}

function makeEvent(
  pt: Playthrough,
  index: number,
  prefix = "Event",
): Playthrough["memoryEvents"][number] {
  return {
    id: `evt_${prefix.toLowerCase()}_${String(index).padStart(3, "0")}`,
    playthroughId: pt.id,
    branchId: pt.branchId,
    turn: index,
    type: "plot",
    summary: `${prefix} ${String(index).padStart(2, "0")}`,
    importance: 3,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeMessage(
  id: string,
  role: "user" | "assistant" | "system",
  content: string,
  extra: Partial<Playthrough["messages"][number]> = {},
): Playthrough["messages"][number] {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

const VALID_SHEET_CONTENT = [
  "[Species]: Human",
  "[Gender]: Female",
  "",
  "[Body]",
  "- Height: 5'6\"",
  "- Build: Wiry",
  "",
  "[Appearance]",
  "- Hair: Copper braid",
  "- Eyes: Green",
].join("\n");

describe("Playthrough auxiliary routes", () => {
  it("POST /api/playthroughs/:id/suggest-tags routes providers, assembles all 4 sections, applies exclusions/fallbacks, and maps errors", async () => {
    const h = createHarness();
    const pt = createBlankPlaythroughRecord(h.dataDir, "Orbital Quarantine");
    const now = "2026-01-01T00:00:00.000Z";

    pt.turn = 12;
    pt.tags = ["sci-fi"];
    pt.scenarioDescription = "  Rain-slicked orbital station under lockdown.  ";
    pt.worldState = [
      {
        id: "ws_1",
        name: "Reactor Core",
        description: "Running on emergency reserves",
      },
    ];
    pt.playerCharacter = {
      name: "Kael",
      description: "Ex-navigator",
      bodyType: "lean",
      appearance: "Silver coat, cheek scar",
      clothing: [],
      conditions: ["Injured"],
      flags: ["Has Keycard"],
    };
    pt.characterTemplates = [
      {
        id: "tpl_vera",
        name: "Vera",
        version: 1,
        content: "[Species]: Human",
        summary: "Fallback template summary",
        startingClothing: [],
        tags: ["engineer", "ally"],
      },
    ];
    pt.characters = [
      {
        id: "char_vera",
        templateId: "tpl_vera",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Vera",
        storyRole: "Chief Engineer",
        description: "Keeps the station breathing",
        mood: "focused",
        towardPlayer: "trusting",
        memorySummary: "Patched the hull breach with Kael",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "char_courier",
        templateId: "tpl_vera",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Courier",
        storyRole: "",
        mood: "",
        towardPlayer: "",
        memorySummary: "",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: now,
        updatedAt: now,
      },
    ];
    pt.activeCharacters = ["char_vera"];
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_0"],
        turnRange: { start: 1, end: 4 },
        summary: "Airlocks were sealed after the outbreak.",
        createdAt: now,
        updatedAt: now,
      },
    ];
    pt.chapters = [
      {
        id: "ch_1",
        name: "Docking Bay",
        shortDescription: "Short dock summary",
        fullSummary: "The crew barricaded the lower bulkhead.",
        turnRange: { start: 5, end: 8 },
        messageIds: ["msg_archived"],
        memoryEventIds: [],
        createdAt: now,
      },
    ];

    // 35 compressed events + 10 live events = 45 total -> slice(-40) keeps 06..45
    const compressedEvents = Array.from({ length: 35 }, (_, i) =>
      makeEvent(pt, i + 1, "Compressed"),
    );
    const liveEvents = Array.from({ length: 10 }, (_, i) =>
      makeEvent(pt, 36 + i, "Live"),
    );
    pt.memoryLayers = { recent: [], compressed: compressedEvents };
    pt.memoryEvents = liveEvents;

    pt.messages = [
      makeMessage("msg_archived", "assistant", "Archived chapter secret", {
        chapterId: "ch_1",
      }),
      makeMessage("msg_hidden", "system", "Hidden internal note", {
        hidden: true,
      }),
      makeMessage("msg_blank", "user", "   \n  "),
      makeMessage("msg_u1", "user", "Check the docking clamps."),
      makeMessage("msg_a1", "assistant", "Sparks shower from the relay."),
    ];
    updatePlaythroughRecord(h.dataDir, pt);

    const capturedInputs: SuggestPlaythroughTagsInput[] = [];
    const explicitSuggestSpy = vi.fn(
      async (input: SuggestPlaythroughTagsInput) => {
        capturedInputs.push(input);
        return ["sci-fi", "survival"];
      },
    );
    const defaultSuggestSpy = vi.fn(
      async (input: SuggestPlaythroughTagsInput) => {
        capturedInputs.push(input);
        return ["mystery"];
      },
    );

    const explicitProvider = makeStubProvider({
      suggestPlaythroughTags: explicitSuggestSpy,
    });
    const defaultTagProvider = makeStubProvider({
      suggestPlaythroughTags: defaultSuggestSpy,
    });

    const getProviderSpy = vi
      .spyOn(h.manager, "getProvider")
      .mockReturnValue(explicitProvider);
    const getTagProviderSpy = vi
      .spyOn(h.manager, "getTagProvider")
      .mockReturnValue(defaultTagProvider);

    // 1) Explicit providerId routes via getProvider, assembles all 4 sections
    const res1 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {
        providerId: "conn_explicit_tags",
        libraryTags: ["cyberpunk", "survival"],
        guidance: "Focus on tone",
      },
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.json()).toEqual({ tags: ["sci-fi", "survival"] });
    expect(getProviderSpy).toHaveBeenCalledWith("conn_explicit_tags");
    expect(getTagProviderSpy).not.toHaveBeenCalled();

    const fullInput = capturedInputs[0];
    expect(fullInput.name).toBe("Orbital Quarantine");
    expect(fullInput.currentTags).toEqual(["sci-fi"]);
    expect(fullInput.libraryTags).toEqual(["cyberpunk", "survival"]);
    expect(fullInput.guidance).toBe("Focus on tone");

    const ctx = fullInput.storyContext;
    expect(ctx).toContain(
      "[Scenario / Premise]\nRain-slicked orbital station under lockdown.",
    );
    expect(ctx).toContain(
      "[World State]\n- Reactor Core: Running on emergency reserves",
    );
    expect(ctx).toContain("[Player Persona]\nName: Kael");
    expect(ctx).toContain("Conditions: Injured");
    expect(ctx).toContain("Flags: Has Keycard");
    expect(ctx).toContain("[Cast & Characters]");
    expect(ctx).toContain("- Vera (Role: Chief Engineer, Present)");
    expect(ctx).toContain("  Character Card Tags: engineer, ally");
    expect(ctx).toContain("  Description: Keeps the station breathing");
    expect(ctx).toContain("  Summary: Fallback template summary");
    expect(ctx).toContain(
      "[Story Meta-Summaries]\nTurns 1-4: Airlocks were sealed after the outbreak.",
    );
    expect(ctx).toContain(
      "[Archived Chapters]\nChapter 1: Docking Bay (Turns 5-8)\nThe crew barricaded the lower bulkhead.",
    );
    expect(ctx).toContain("[Event Timeline]");
    expect(ctx).toContain("- [Turn 6 | plot] Compressed 06");
    expect(ctx).toContain("- [Turn 45 | plot] Live 45");
    expect(ctx).not.toContain("Compressed 01");
    expect(ctx).not.toContain("Compressed 05");
    expect(ctx).toContain(
      "[Current Chapter Chat History]\nPlayer: Check the docking clamps.\n\nNarrator: Sparks shower from the relay.",
    );
    expect(ctx).not.toContain("Archived chapter secret");
    expect(ctx).not.toContain("Hidden internal note");

    // 2) No providerId routes via getTagProvider; all include* false uses fallback
    const res2 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {
        includeWorldState: false,
        includeCastAndPersona: false,
        includeChaptersAndTimeline: false,
        includeCurrentChapterMessages: false,
      },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json()).toEqual({ tags: ["mystery"] });
    expect(getTagProviderSpy).toHaveBeenCalledTimes(1);
    expect(capturedInputs[1].storyContext).toBe(
      "Playthrough Name: Orbital Quarantine (Turn 12)",
    );

    // 3) Error mapping: 404, 501, 504, 502
    const res404 = await h.app.inject({
      method: "POST",
      url: "/api/playthroughs/nonexistent-id/suggest-tags",
      payload: {},
    });
    expect(res404.statusCode).toBe(404);

    getTagProviderSpy.mockReturnValue(
      makeStubProvider({ suggestPlaythroughTags: undefined }),
    );
    const res501 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(res501.statusCode).toBe(501);

    getTagProviderSpy.mockReturnValue(
      makeStubProvider({
        suggestPlaythroughTags: vi.fn().mockRejectedValue(new TimeoutError(5000)),
      }),
    );
    const res504 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(res504.statusCode).toBe(504);

    getTagProviderSpy.mockReturnValue(
      makeStubProvider({
        suggestPlaythroughTags: vi
          .fn()
          .mockRejectedValue(new Error("Upstream model unavailable")),
      }),
    );
    const res502 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(res502.statusCode).toBe(502);
  });

  it("POST /api/playthroughs/:id/suggest-tags 80-message / 60-event soak is deterministic, preserves head + tail + omission banner + last 40 events, and stays bounded", async () => {
    const h = createHarness();
    const pt = createBlankPlaythroughRecord(h.dataDir, "Soak Odyssey");

    pt.memoryLayers = {
      recent: [],
      compressed: Array.from({ length: 35 }, (_, i) =>
        makeEvent(pt, i + 1, "SoakEvt"),
      ),
    };
    pt.memoryEvents = Array.from({ length: 25 }, (_, i) =>
      makeEvent(pt, 36 + i, "SoakEvt"),
    );

    pt.messages = Array.from({ length: 80 }, (_, i) => {
      const marker = `MSG_${String(i).padStart(2, "0")}`;
      const pad = "x".repeat(450);
      return makeMessage(
        `msg_${i}`,
        i % 2 === 0 ? "user" : "assistant",
        `${marker} ${pad}`,
      );
    });
    updatePlaythroughRecord(h.dataDir, pt);

    const contexts: string[] = [];
    vi.spyOn(h.manager, "getTagProvider").mockReturnValue(
      makeStubProvider({
        suggestPlaythroughTags: vi.fn(
          async (input: SuggestPlaythroughTagsInput) => {
            contexts.push(input.storyContext);
            return ["epic"];
          },
        ),
      }),
    );

    const payload = {
      includeWorldState: false,
      includeCastAndPersona: false,
      includeChaptersAndTimeline: true,
      includeCurrentChapterMessages: true,
    };

    const resA = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload,
    });
    const resB = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload,
    });

    expect(resA.statusCode).toBe(200);
    expect(resB.statusCode).toBe(200);
    expect(contexts).toHaveLength(2);
    expect(contexts[0]).toBe(contexts[1]);

    const ctx = contexts[0];
    expect(ctx).toContain("MSG_00");
    expect(ctx).toContain("MSG_01");
    expect(ctx).toContain("... [earlier chapter messages omitted] ...");
    expect(ctx).toContain("MSG_78");
    expect(ctx).toContain("MSG_79");
    expect(ctx).not.toContain("MSG_05");

    // Last 40 of 60 events: 21..60 included, 01..20 excluded
    expect(ctx).toContain("SoakEvt 21");
    expect(ctx).toContain("SoakEvt 60");
    expect(ctx).not.toContain("SoakEvt 01");
    expect(ctx).not.toContain("SoakEvt 20");

    const chatIdx = ctx.indexOf("[Current Chapter Chat History]\n");
    expect(chatIdx).toBeGreaterThan(-1);
    const chatSection = ctx.slice(
      chatIdx + "[Current Chapter Chat History]\n".length,
    );
    expect(chatSection.length).toBeLessThanOrEqual(24_200);
  });

  it("world-state-action + PUT /player + PUT /draft + duplicate/branch isolation propagate cleanly into suggest-tags", async () => {
    const h = createHarness();
    const pt = createPlaythroughRecord(h.dataDir, "Stateful Aux");
    pt.worldState = [
      { id: "ws_keep", name: "Beacon", description: "Flickering" },
      { id: "ws_drop", name: "Blizzard", description: "Whiteout outside" },
    ];
    pt.messages = [
      makeMessage("msg_branch_pt", "user", "Inspect the airlock", { turn: 1 }),
    ];
    pt.turn = 1;
    updatePlaythroughRecord(h.dataDir, pt);

    // World state edit -> delete -> 404
    const wsEdit = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/world-state-action`,
      payload: {
        worldStateId: "ws_keep",
        action: "edit",
        name: "Signal Beacon",
        description: "Locked onto rescue frequency",
      },
    });
    expect(wsEdit.statusCode).toBe(200);
    expect((wsEdit.json() as Playthrough).worldState).toEqual([
      {
        id: "ws_keep",
        name: "Signal Beacon",
        description: "Locked onto rescue frequency",
      },
      { id: "ws_drop", name: "Blizzard", description: "Whiteout outside" },
    ]);

    const wsDelete = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/world-state-action`,
      payload: { worldStateId: "ws_drop", action: "delete" },
    });
    expect(wsDelete.statusCode).toBe(200);
    expect((wsDelete.json() as Playthrough).worldState).toHaveLength(1);

    const wsMissing = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/world-state-action`,
      payload: { worldStateId: "ws_drop", action: "delete" },
    });
    expect(wsMissing.statusCode).toBe(404);

    // PUT /player: full update -> partial update preserving untouched fields
    const fullPlayerRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/player`,
      payload: {
        name: "Lyra Thorne",
        description: "Seasoned cartographer",
        bodyType: "athletic",
        appearance: "Brass goggles and waxed coat",
        conditions: ["Alert"],
        flags: ["Map Unlocked"],
        clothing: [{ slot: "Top", name: "Canvas Vest" }],
      },
    });
    expect(fullPlayerRes.statusCode).toBe(200);

    const partialPlayerRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/player`,
      payload: {
        conditions: ["Exhausted"],
        appearance: "Cracked brass goggles",
      },
    });
    expect(partialPlayerRes.statusCode).toBe(200);
    const updatedPlayer = (partialPlayerRes.json() as Playthrough)
      .playerCharacter;
    expect(updatedPlayer).toEqual({
      name: "Lyra Thorne",
      description: "Seasoned cartographer",
      bodyType: "athletic",
      appearance: "Cracked brass goggles",
      conditions: ["Exhausted"],
      flags: ["Map Unlocked"],
      clothing: [{ slot: "Top", name: "Canvas Vest" }],
    });

    // Pin updatedAt to a fixed sentinel before testing PUT /draft
    const preDraft = getPlaythroughRecord(h.dataDir, pt.id)!;
    const pinnedUpdatedAt = "2024-06-01T00:00:00.000Z";
    preDraft.updatedAt = pinnedUpdatedAt;
    updatePlaythroughRecord(h.dataDir, preDraft);

    const draftSet = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "Check the lockbox" },
    });
    expect(draftSet.statusCode).toBe(200);
    const draftBody = draftSet.json() as {
      ok: boolean;
      draftUpdatedAt: string;
    };
    expect(draftBody.ok).toBe(true);
    expect(typeof draftBody.draftUpdatedAt).toBe("string");

    const afterDraftSet = getPlaythroughRecord(h.dataDir, pt.id)!;
    expect(afterDraftSet.draft).toBe("Check the lockbox");
    expect(afterDraftSet.draftUpdatedAt).toBe(draftBody.draftUpdatedAt);
    expect(afterDraftSet.updatedAt).toBe(pinnedUpdatedAt);

    // Duplicate & branch isolation
    const dupRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/duplicate`,
    });
    expect(dupRes.statusCode).toBe(201);
    const dup = dupRes.json() as Playthrough;

    const branchRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/branch`,
      payload: { messageId: "msg_branch_pt", name: "Branch Timeline" },
    });
    expect(branchRes.statusCode).toBe(201);
    const branch = branchRes.json() as Playthrough;

    const clearOriginalDraft = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "" },
    });
    expect(clearOriginalDraft.statusCode).toBe(200);

    await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${dup.id}/draft`,
      payload: { content: "Duplicate only draft" },
    });
    await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${branch.id}/draft`,
      payload: { content: "Branch only draft" },
    });

    const origReloaded = getPlaythroughRecord(h.dataDir, pt.id)!;
    const dupReloaded = getPlaythroughRecord(h.dataDir, dup.id)!;
    const branchReloaded = getPlaythroughRecord(h.dataDir, branch.id)!;
    expect(origReloaded.draft).toBe("");
    expect(origReloaded.updatedAt).toBe(pinnedUpdatedAt);
    expect(dupReloaded.draft).toBe("Duplicate only draft");
    expect(branchReloaded.draft).toBe("Branch only draft");

    // suggest-tags reflects updated player & edited world state and omits deleted world state
    let capturedContext = "";
    vi.spyOn(h.manager, "getTagProvider").mockReturnValue(
      makeStubProvider({
        suggestPlaythroughTags: vi.fn(
          async (input: SuggestPlaythroughTagsInput) => {
            capturedContext = input.storyContext;
            return ["exploration"];
          },
        ),
      }),
    );
    const tagRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(tagRes.statusCode).toBe(200);
    expect(capturedContext).toContain("Signal Beacon: Locked onto rescue frequency");
    expect(capturedContext).not.toContain("Blizzard");
    expect(capturedContext).toContain("Name: Lyra Thorne");
    expect(capturedContext).toContain("Appearance: Cracked brass goggles");
    expect(capturedContext).toContain("Conditions: Exhausted");
    expect(capturedContext).toContain("Flags: Map Unlocked");
  });

  it("POST /characters/generate + /flesh-out/draft -> /flesh-out -> same-turn & post-turn /revert-to-simple + legacy /flesh-out-character", async () => {
    const h = createHarness();
    const pt = createBlankPlaythroughRecord(h.dataDir, "Cast Lifecycle");
    pt.turn = 3;
    updatePlaythroughRecord(h.dataDir, pt);

    const charProviderIdSpy = vi
      .spyOn(h.manager, "characterTextProviderId")
      .mockReturnValue("char-text-conn");

    const generateNewCharacterSpy = vi
      .fn()
      .mockResolvedValueOnce({
        name: "Milo",
        storyRole: "Tinkerer",
        description: "Quiet lantern repairman",
        mood: "curious",
        towardPlayer: "polite",
        clothing: [{ slot: "Top", name: "Soiled Coat" }],
      })
      .mockResolvedValueOnce({
        name: "Sera",
        storyRole: "Quartermaster",
        description: "Strict ledger keeper",
        mood: "stern",
        towardPlayer: "guarded",
        clothing: [{ slot: "Top", name: "Wool Tunic" }],
        sheetContent: VALID_SHEET_CONTENT,
      });

    const generateCharacterSheetSpy = vi
      .fn()
      .mockResolvedValue(VALID_SHEET_CONTENT);

    const charProvider = makeStubProvider({
      generateNewCharacter: generateNewCharacterSpy,
      generateCharacterSheet: generateCharacterSheetSpy,
    });

    const getProviderSpy = vi
      .spyOn(h.manager, "getProvider")
      .mockReturnValue(charProvider);

    // 1) Error propagation on /characters/generate
    const gen404 = await h.app.inject({
      method: "POST",
      url: "/api/playthroughs/nonexistent-pt/characters/generate",
      payload: { tier: "simple" },
    });
    expect(gen404.statusCode).toBe(404);

    getProviderSpy.mockReturnValueOnce(
      makeStubProvider({ generateNewCharacter: undefined }),
    );
    const gen501 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/generate`,
      payload: { tier: "simple" },
    });
    expect(gen501.statusCode).toBe(501);

    getProviderSpy.mockReturnValueOnce(
      makeStubProvider({
        generateNewCharacter: vi
          .fn()
          .mockRejectedValue(new Error("Generator failed")),
      }),
    );
    const gen502 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/generate`,
      payload: { tier: "simple" },
    });
    expect(gen502.statusCode).toBe(502);

    // 2) Simple character with inScene: false
    const simpleRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/generate`,
      payload: { prompt: "Lantern maker", tier: "simple", inScene: false },
    });
    expect(simpleRes.statusCode).toBe(200);
    expect(charProviderIdSpy).toHaveBeenCalled();
    expect(getProviderSpy).toHaveBeenCalledWith("char-text-conn");

    const simpleBody = simpleRes.json() as {
      state: Playthrough;
      character: Playthrough["characters"][number];
    };
    expect(simpleBody.character.name).toBe("Milo");
    expect(simpleBody.character.templateId).toBeUndefined();
    expect(simpleBody.state.activeCharacters).not.toContain(
      simpleBody.character.id,
    );

    // 3) Detailed character with inScene: true
    const detailedRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/generate`,
      payload: { prompt: "Quartermaster", tier: "detailed", inScene: true },
    });
    expect(detailedRes.statusCode).toBe(200);
    const detailedBody = detailedRes.json() as {
      state: Playthrough;
      character: Playthrough["characters"][number];
    };
    expect(detailedBody.character.name).toBe("Sera");
    expect(detailedBody.character.templateId).toBeTruthy();
    expect(detailedBody.state.activeCharacters).toContain(
      detailedBody.character.id,
    );
    expect(
      detailedBody.state.characterTemplates.some(
        (t) => t.id === detailedBody.character.templateId,
      ),
    ).toBe(true);

    // 4) /flesh-out/draft (does not mutate record)
    const simpleId = simpleBody.character.id;
    const draftRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${simpleId}/flesh-out/draft`,
      payload: { scope: "recent", recentCount: 4 },
    });
    expect(draftRes.statusCode).toBe(200);
    const draftBody = draftRes.json() as {
      character: Playthrough["characters"][number];
      content: string;
      storyContext: string;
    };
    expect(draftBody.character.id).toBe(simpleId);
    expect(draftBody.content).toContain("[Species]: Human");
    expect(generateCharacterSheetSpy).toHaveBeenCalledTimes(1);

    const beforeCommit = getPlaythroughRecord(h.dataDir, pt.id)!;
    expect(
      beforeCommit.characters.find((c) => c.id === simpleId)?.templateId,
    ).toBeUndefined();

    // 5) /flesh-out with approved content (skips LLM call)
    const approvedContent = `${VALID_SHEET_CONTENT}\n\n[Personality]\n- Patient and methodical with brass mechanisms.`;
    const commitRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${simpleId}/flesh-out`,
      payload: { content: approvedContent },
    });
    expect(commitRes.statusCode).toBe(200);
    expect(generateCharacterSheetSpy).toHaveBeenCalledTimes(1);

    const committedState = commitRes.json() as Playthrough;
    const fleshedChar = committedState.characters.find(
      (c) => c.id === simpleId,
    )!;
    expect(fleshedChar.templateId).toBeTruthy();
    expect(fleshedChar.fleshedOutAtTurn).toBe(3);
    expect(fleshedChar.preFleshOutState).toBeDefined();
    expect(
      committedState.characterTemplates.find(
        (t) => t.id === fleshedChar.templateId,
      )?.content,
    ).toContain("Patient and methodical with brass mechanisms.");

    // 6) Same-turn /revert-to-simple restores simple state
    const revertSameTurnRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${simpleId}/revert-to-simple`,
    });
    expect(revertSameTurnRes.statusCode).toBe(200);
    const revertedState = revertSameTurnRes.json() as Playthrough;
    const revertedChar = revertedState.characters.find(
      (c) => c.id === simpleId,
    )!;
    expect(revertedChar.templateId).toBeUndefined();
    expect(revertedChar.fleshedOutAtTurn).toBeUndefined();
    expect(revertedChar.description).toBe("Quiet lantern repairman");
    expect(revertedChar.storyRole).toBe("Tinkerer");
    expect(revertedChar.clothing).toEqual([
      { slot: "Top", name: "Soiled Coat" },
    ]);

    // 7) Legacy /flesh-out-character alias -> advance turn -> post-turn /revert-to-simple 400
    const legacyFleshRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/flesh-out-character`,
      payload: { characterId: simpleId },
    });
    expect(legacyFleshRes.statusCode).toBe(200);
    expect(generateCharacterSheetSpy).toHaveBeenCalledTimes(2);
    const legacyState = legacyFleshRes.json() as Playthrough;
    expect(
      legacyState.characters.find((c) => c.id === simpleId)?.templateId,
    ).toBeTruthy();

    const nextTurnState = getPlaythroughRecord(h.dataDir, pt.id)!;
    nextTurnState.turn = 4;
    updatePlaythroughRecord(h.dataDir, nextTurnState);

    const revertNextTurnRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${simpleId}/revert-to-simple`,
    });
    expect(revertNextTurnRes.statusCode).toBe(400);
  });

  it("BUG-055: all 8 auxiliary routes using unwrapped Zod .parse() return HTTP 400 (not 500) on malformed field types — see docs/BUGS.md", async () => {
    const h = createHarness();
    const pt = createPlaythroughRecord(h.dataDir, "Zod Validation Check");
    const charId = pt.characters[0].id;

    vi.spyOn(h.manager, "getProvider").mockReturnValue(makeStubProvider());
    vi.spyOn(h.manager, "getTagProvider").mockReturnValue(makeStubProvider());

    const invalidCases: Array<{
      method: "POST" | "PUT";
      url: string;
      payload: Record<string, unknown>;
    }> = [
      {
        method: "POST",
        url: `/api/playthroughs/${pt.id}/suggest-tags`,
        payload: { includeWorldState: "yes", currentTags: "not-an-array" },
      },
      {
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/draft`,
        payload: { content: 123 },
      },
      {
        method: "POST",
        url: `/api/playthroughs/${pt.id}/world-state-action`,
        payload: { action: "invalid", worldStateId: 42 },
      },
      {
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/player`,
        payload: { conditions: "not-an-array", name: 123 },
      },
      {
        method: "POST",
        url: `/api/playthroughs/${pt.id}/characters/${charId}/flesh-out`,
        payload: { content: 123, recentCount: 999 },
      },
      {
        method: "POST",
        url: `/api/playthroughs/${pt.id}/characters/${charId}/flesh-out/draft`,
        payload: { recentCount: 999, scope: "galaxy" },
      },
      {
        method: "POST",
        url: `/api/playthroughs/${pt.id}/flesh-out-character`,
        payload: { characterId: charId, recentCount: 999 },
      },
      {
        method: "POST",
        url: `/api/playthroughs/${pt.id}/characters/generate`,
        payload: { tier: "godmode", recentCount: 999 },
      },
    ];

    for (const c of invalidCases) {
      const res = await h.app.inject({
        method: c.method,
        url: c.url,
        payload: c.payload,
      });
      expect({ url: c.url, status: res.statusCode }).toEqual({
        url: c.url,
        status: 400,
      });
    }
  });

  it("BUG-056: PUT /api/playthroughs/:id/player rejects whitespace-only or empty name with 400 and preserves existing player name — see docs/BUGS.md", async () => {
    const h = createHarness();
    const pt = createPlaythroughRecord(h.dataDir, "Player Name Guard");
    const originalName = pt.playerCharacter.name;

    const whitespaceRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/player`,
      payload: { name: "   " },
    });
    expect(whitespaceRes.statusCode).toBe(400);
    expect(
      getPlaythroughRecord(h.dataDir, pt.id)?.playerCharacter.name,
    ).toBe(originalName);

    const emptyRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/player`,
      payload: { name: "" },
    });
    expect(emptyRes.statusCode).toBe(400);
    expect(
      getPlaythroughRecord(h.dataDir, pt.id)?.playerCharacter.name,
    ).toBe(originalName);
  });

  it("BUG-057: POST /api/playthroughs/:id/close-chapter returns 400 when fewer than 6 visible current-chapter messages exist before calling summarizeChapter — see docs/BUGS.md", async () => {
    const h = createHarness();
    const pt = createBlankPlaythroughRecord(h.dataDir, "Too Short Chapter");
    pt.messages = [
      makeMessage("msg_1", "user", "Hello?"),
      makeMessage("msg_2", "assistant", "Echoes answer."),
    ];
    updatePlaythroughRecord(h.dataDir, pt);

    const summarizeChapterSpy = vi.fn().mockResolvedValue({
      name: "Premature Chapter",
      shortDescription: "Too short",
      fullSummary: "Should never be called",
    });
    vi.spyOn(h.manager, "getProvider").mockReturnValue(
      makeStubProvider({ summarizeChapter: summarizeChapterSpy }),
    );

    const res = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/close-chapter`,
      payload: { openingMode: "continuation" },
    });

    expect(res.statusCode).toBe(400);
    expect(summarizeChapterSpy).not.toHaveBeenCalled();
  });

  it("BUG-058: POST /api/playthroughs/:id/suggest-tags does not inject omission banner when all 3 remaining tail messages fit in budgetForTail — see docs/BUGS.md", async () => {
    const h = createHarness();
    const pt = createBlankPlaythroughRecord(h.dataDir, "No Omission Case");
    pt.messages = [
      makeMessage("msg_0", "user", `HEAD_1_${"x".repeat(10_990)}`),
      makeMessage("msg_1", "assistant", `HEAD_2_${"y".repeat(10_986)}`),
      makeMessage("msg_2", "user", `TAIL_A_${"a".repeat(980)}`),
      makeMessage("msg_3", "assistant", `TAIL_B_${"b".repeat(980)}`),
      makeMessage("msg_4", "user", `TAIL_C_${"c".repeat(980)}`),
    ];
    updatePlaythroughRecord(h.dataDir, pt);

    let capturedContext = "";
    vi.spyOn(h.manager, "getTagProvider").mockReturnValue(
      makeStubProvider({
        suggestPlaythroughTags: vi.fn(
          async (input: SuggestPlaythroughTagsInput) => {
            capturedContext = input.storyContext;
            return ["drama"];
          },
        ),
      }),
    );

    const res = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {
        includeWorldState: false,
        includeCastAndPersona: false,
        includeChaptersAndTimeline: false,
        includeCurrentChapterMessages: true,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(capturedContext).toContain("HEAD_1_");
    expect(capturedContext).toContain("HEAD_2_");
    expect(capturedContext).toContain("TAIL_A_");
    expect(capturedContext).toContain("TAIL_B_");
    expect(capturedContext).toContain("TAIL_C_");
    expect(capturedContext).not.toContain(
      "... [earlier chapter messages omitted] ...",
    );
  });

  it("BUG-058: POST /api/playthroughs/:id/suggest-tags enforces the 24,000-char transcript cap even when formatted.length <= 4 — see docs/BUGS.md", async () => {
    const h = createHarness();
    const pt = createBlankPlaythroughRecord(h.dataDir, "Four Long Messages");
    pt.messages = [
      makeMessage("msg_0", "user", `FOUR_1_${"a".repeat(6993)}`),
      makeMessage("msg_1", "assistant", `FOUR_2_${"b".repeat(6993)}`),
      makeMessage("msg_2", "user", `FOUR_3_${"c".repeat(6993)}`),
      makeMessage("msg_3", "assistant", `FOUR_4_${"d".repeat(6993)}`),
    ];
    updatePlaythroughRecord(h.dataDir, pt);

    let capturedContext = "";
    vi.spyOn(h.manager, "getTagProvider").mockReturnValue(
      makeStubProvider({
        suggestPlaythroughTags: vi.fn(
          async (input: SuggestPlaythroughTagsInput) => {
            capturedContext = input.storyContext;
            return ["longform"];
          },
        ),
      }),
    );

    const res = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {
        includeWorldState: false,
        includeCastAndPersona: false,
        includeChaptersAndTimeline: false,
        includeCurrentChapterMessages: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const prefix = "[Current Chapter Chat History]\n";
    expect(capturedContext.startsWith(prefix)).toBe(true);
    const transcript = capturedContext.slice(prefix.length);
    expect(transcript.length).toBeLessThanOrEqual(24_000);
  });
});
