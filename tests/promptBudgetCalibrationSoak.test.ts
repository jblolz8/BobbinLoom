import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough, parseUserInput } from "../src/engine/engine";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import {
  assembleTurnPrompt,
  clampCalibration,
  MAX_TOKEN_CALIBRATION,
  MIN_TOKEN_CALIBRATION,
} from "../src/server/provider/promptBuilder";
import { executeTurn, type TokenUsage } from "../src/server/turnActions";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  createPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { deriveMeterTotals } from "../src/client/utils/meterTotals";
import {
  filterChapterEventGroups,
  getSortedMemoryEvents,
  groupEventsByChapter,
} from "../src/client/engine/journalEvents";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import type { ProviderManager } from "../src/server/providerManager";
import type {
  Chapter,
  ChapterMetaSummary,
  MemoryEvent,
  Playthrough,
  PromptConfig,
} from "../src/schemas";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-budget-soak-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeEvent(
  overrides: Partial<MemoryEvent> & { id: string; turn: number },
): MemoryEvent {
  return {
    playthroughId: "play_journal",
    branchId: "branch_journal",
    type: "action",
    summary: `Event ${overrides.id}`,
    importance: 2,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeChapter(
  id: string,
  name: string,
  start: number,
  end: number,
): Chapter {
  return {
    id,
    name,
    shortDescription: `Short summary for ${name}`,
    fullSummary: `Full summary for ${name}`,
    turnRange: { start, end },
    messageIds: [],
    memoryEventIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeMeta(
  id: string,
  chapterIds: string[],
  start: number,
  end: number,
): ChapterMetaSummary {
  return {
    id,
    chapterIds,
    turnRange: { start, end },
    summary: `Rolling meta summary covering ${chapterIds.join(", ")}.`,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("prompt budget calibration soak & accounting", () => {
  it("40-turn executeTurn calibration soak clamps spikes/dips, converges without drift, and keeps meter and history accounting exact", async () => {
    // Arrange
    expect(clampCalibration(7.5)).toBe(MAX_TOKEN_CALIBRATION);
    expect(clampCalibration(0.55)).toBe(MIN_TOKEN_CALIBRATION);
    expect(clampCalibration(1.85)).toBe(1.85);
    expect(clampCalibration(undefined)).toBe(MIN_TOKEN_CALIBRATION);
    expect(clampCalibration(Number.NaN)).toBe(MIN_TOKEN_CALIBRATION);

    const contextWindow = 4096;
    const maxTokens = 512;
    const promptConfig: PromptConfig = {
      modules: {
        turn: [
          {
            id: "soak_gm",
            name: "Soak GM",
            description: "Compact deterministic system module",
            content: "Narrate concisely and preserve world continuity.",
            order: 1,
            enabled: true,
          },
        ],
      },
    };

    const providerConfig: ResolvedProviderConfig = {
      providerId: "soak-provider",
      label: "Soak Provider",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "test-key",
      model: "soak-model",
      temperature: 0.7,
      maxTokens,
      contextWindow,
      maxRetries: 0,
      timeoutMs: 30_000,
    };

    let nextPromptTokens = 0;
    let chatCallCount = 0;

    const fetchImpl: typeof fetch = async (url) => {
      const href = String(url);
      if (href.endsWith("/embeddings")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      chatCallCount += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narrative: `Turn ${chatCallCount}: Lantern light ripples across the damp flagstones while Mira scans the archway ahead.`,
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: nextPromptTokens,
            completion_tokens: 28,
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    };

    const provider = new OpenAICompatibleProvider(providerConfig, fetchImpl);
    let state: Playthrough = createInitialPlaythrough("Calibration Soak");

    const phase3Calibrations: number[] = [];
    const phase3Estimated: number[] = [];
    const probeInput = "__soak_history_accounting_probe__";
    let lastProbeDroppedChars = 0;
    let lastProbeDroppedMessages = 0;

    // Act & Assert across 40 turns
    for (let turn = 1; turn <= 40; turn += 1) {
      const userInput = `Turn ${turn} action: I check the corridor lantern.`;
      const preflight = assembleTurnPrompt(
        parseUserInput(userInput),
        state,
        false,
        [],
        {
          contextWindow,
          reserveOutputTokens: maxTokens,
          calibration: state.tokenCalibration,
        },
        promptConfig,
      );
      const expectedEstimated = preflight.promptUsage.estimated;

      if (turn <= 5) {
        nextPromptTokens = Math.round(expectedEstimated * 7.5);
      } else if (turn <= 10) {
        nextPromptTokens = Math.round(expectedEstimated * 0.55);
      } else {
        nextPromptTokens = Math.round(expectedEstimated * 1.85);
      }

      const result = await executeTurn(
        state,
        userInput,
        provider,
        false,
        contextWindow,
        undefined,
        promptConfig,
      );
      state = result.state;

      const { breakdown } = result.tokenUsage;
      expect(Object.keys(breakdown)).toHaveLength(9);
      const breakdownSum = (Object.values(breakdown) as number[]).reduce(
        (sum, n) => sum + n,
        0,
      );
      expect(result.tokenUsage.estimated).toBe(expectedEstimated);
      expect(result.tokenUsage.estimated).toBe(breakdownSum);

      const meter = deriveMeterTotals(result.tokenUsage);
      expect(meter.measured).toBe(true);
      expect(meter.total).toBe(nextPromptTokens);
      expect(result.tokenUsage.measured?.promptTokens).toBe(nextPromptTokens);

      if (turn <= 5) {
        expect(state.tokenCalibration).toBe(MAX_TOKEN_CALIBRATION);
        expect(state.tokenCalibration).toBe(4);
      } else if (turn <= 10) {
        expect(state.tokenCalibration).toBe(MIN_TOKEN_CALIBRATION);
        expect(state.tokenCalibration).toBe(1);
      } else {
        expect(state.tokenCalibration).toBeGreaterThanOrEqual(
          MIN_TOKEN_CALIBRATION,
        );
        expect(state.tokenCalibration).toBeLessThanOrEqual(
          MAX_TOKEN_CALIBRATION,
        );
        expect(state.tokenCalibration).toBeCloseTo(1.85, 2);
        phase3Calibrations.push(state.tokenCalibration!);
        phase3Estimated.push(result.tokenUsage.estimated);
      }

      const probe = assembleTurnPrompt(
        parseUserInput(probeInput),
        state,
        false,
        [],
        {
          contextWindow,
          reserveOutputTokens: maxTokens,
          calibration: state.tokenCalibration,
        },
        promptConfig,
      );
      const totalVisibleChars = state.messages
        .filter((m) => !m.hidden)
        .reduce((sum, m) => sum + m.content.length, 0);
      const sentHistoryChars = probe.messages
        .filter((m) => m.role !== "system" && m.content !== probeInput)
        .reduce((sum, m) => sum + m.content.length, 0);
      expect(sentHistoryChars + probe.droppedHistoryChars).toBe(
        totalVisibleChars,
      );

      lastProbeDroppedChars = probe.droppedHistoryChars;
      lastProbeDroppedMessages = probe.droppedHistoryMessages;
    }

    expect(chatCallCount).toBe(40);
    expect(state.turn).toBe(40);
    expect(state.messages).toHaveLength(80);
    expect(lastProbeDroppedChars).toBeGreaterThan(0);
    expect(lastProbeDroppedMessages).toBeGreaterThan(0);

    // Zero runaway drift across turns 11..40: calibration stays pinned near 1.85
    // and settled estimated prompt size (turns 12..40 under ~1.85 calibration) stays bounded.
    expect(phase3Calibrations).toHaveLength(30);
    const minCal = Math.min(...phase3Calibrations);
    const maxCal = Math.max(...phase3Calibrations);
    expect(maxCal - minCal).toBeLessThan(0.01);
    expect(
      phase3Calibrations[phase3Calibrations.length - 1],
    ).toBeCloseTo(1.85, 2);

    const settledEstimates = phase3Estimated.slice(1);
    expect(
      Math.max(...settledEstimates) - Math.min(...settledEstimates),
    ).toBeLessThan(50);
  });

  it("assembleTurnPrompt under tight window is deterministic and preserves state and promptConfig immutability", () => {
    // Arrange
    const state = createInitialPlaythrough("Tight Window Determinism");
    state.turn = 10;
    state.scenarioDescription =
      "A rain-lashed harbor where {{user}} investigates vanished cargo.";
    state.tags = ["theme: mystery", "setting: harbor_town"];
    state.worldState = [
      {
        id: "ws_squall",
        name: "🌧️ Harbor Squall",
        description: "Sheets of cold rain obscure the stone piers.",
      },
    ];
    state.playerCharacter.description = "{{user}} is a sharp-eyed investigator.";
    state.playerCharacter.clothing = [
      { slot: "Top", name: "Waxed raincoat", state: "damp" },
    ];
    state.playerCharacter.conditions = ["🥶 Chilled"];
    state.playerCharacter.flags = ["🗝️ Dock Pass"];

    state.characters[0].conditions = ["alert"];
    state.characters[0].flags = ["met_player"];
    state.characters.push(
      {
        id: "char_kael",
        playthroughId: state.id,
        branchId: state.branchId,
        name: "Kael",
        description: "A watchful harbor ranger.",
        storyRole: "Scout",
        mood: "focused",
        towardPlayer: "friendly",
        memorySummary: "Kael agreed to watch the pier approach with {{user}}.",
        conditions: ["wet_boots"],
        flags: ["has_lantern"],
        clothing: [{ slot: "Top", name: "Wool cloak", state: "soaked" }],
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
      },
      {
        id: "char_vesper",
        playthroughId: state.id,
        branchId: state.branchId,
        name: "Vesper",
        description: "An elusive customs broker waiting off-screen.",
        storyRole: "Broker",
        mood: "calculating",
        towardPlayer: "wary",
        memorySummary: "Vesper has not met {{user}} at Pier 4 yet.",
        conditions: [],
        flags: ["holds_manifest"],
        clothing: [],
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
      },
    );
    state.activeCharacters = [state.characters[0].id, "char_kael"];

    state.chapters = [
      makeChapter("ch_1", "Arrival at the Gate", 1, 3),
      makeChapter("ch_2", "The Warehouse Clue", 4, 6),
    ];
    state.chapters[0].createdAt = "2026-01-01T00:01:00.000Z";
    state.chapters[1].createdAt = "2026-01-01T00:02:00.000Z";
    state.storyMetaSummaries = [makeMeta("mch_1", ["ch_1"], 1, 3)];

    state.memoryLayers = {
      compressed: [
        makeEvent({
          id: "ev_comp",
          turn: 2,
          type: "milestone",
          summary: "The harbor bell tolled at midnight.",
          importance: 4,
          tags: ["Harbor"],
          chapterId: "ch_1",
          embedding: [0.8, 0.6],
        }),
      ],
      recent: [
        makeEvent({
          id: "ev_rec",
          turn: 5,
          type: "discovery",
          summary: "Found the broken anchor manifest.",
          importance: 3,
          tags: ["Mira"],
          chapterId: "ch_2",
          embedding: [0.5, 0.5],
        }),
      ],
    };
    state.memoryEvents = [
      makeEvent({
        id: "ev_live",
        turn: 8,
        characterInstanceId: state.characters[0].id,
        type: "dialogue",
        summary: "Mira warned about smugglers near Pier 4.",
        importance: 4,
        tags: ["Mira", "Pier 4"],
        embedding: [0.6, 0.8],
      }),
    ];

    state.messages = [];
    for (let i = 0; i < 16; i += 1) {
      const role = i % 2 === 0 ? "user" : "assistant";
      state.messages.push({
        id: `msg_${i}`,
        role,
        content: `Message ${i}: ` + "harbor details along the misty pier ".repeat(12),
        createdAt: "2026-01-01T00:05:00.000Z",
        turn: Math.floor(i / 2) + 3,
      });
    }

    const promptConfig: PromptConfig = {
      squashSystemMessages: true,
      modules: {
        turn: [
          {
            id: "mod_core",
            name: "Core Instructions",
            description: "Primary GM module",
            content:
              "{{setvar::weather::squall}}Guide {{user}} and {{char}} under {{playthroughTags}} ({{getvar::weather}}).",
            order: 1,
            enabled: true,
            role: "system",
            injectionPosition: 0,
          },
          {
            id: "mod_disabled",
            name: "Disabled Module",
            description: "Should stay ignored",
            content: "DISABLED_MODULE_MARKER",
            order: 2,
            enabled: false,
            role: "system",
            injectionPosition: 0,
          },
          {
            id: "personaDescription",
            name: "Persona Description",
            description: "Player profile marker",
            content: "",
            order: 3,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          },
          {
            id: "charDescription",
            name: "Character Description",
            description: "Active cast sheets marker",
            content: "",
            order: 4,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          },
          {
            id: "scenario",
            name: "Scenario",
            description: "Scenario marker",
            content: "",
            order: 5,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          },
          {
            id: "chatHistory",
            name: "Chat History",
            description: "History marker",
            content: "",
            order: 6,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          },
          {
            id: "mod_depth",
            name: "Depth Reminder",
            description: "In-chat depth module",
            content: "Keep rain and lantern visibility consistent.",
            order: 7,
            enabled: true,
            role: "system",
            injectionPosition: 1,
            injectionDepth: 2,
            injectionOrder: 10,
          },
          {
            id: "worldRuntimeState",
            name: "World & Runtime State",
            description: "State marker",
            content: "",
            order: 8,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          },
          {
            id: "outputFormat",
            name: "Output Format",
            description: "Output contract marker",
            content: "",
            order: 9,
            enabled: true,
            role: "system",
            marker: true,
            injectionPosition: 0,
          },
        ],
      },
      regexScripts: [
        {
          id: "rx_prompt_trim",
          scriptName: "Condense harbor details",
          findRegex: "/harbor\\s+details/gi",
          replaceString: "pier facts",
          trimStrings: [],
          placement: [1, 2],
          disabled: false,
          markdownOnly: false,
          promptOnly: true,
          runOnEdit: false,
          substituteRegex: 0,
          minDepth: null,
          maxDepth: null,
        },
      ],
    };

    const stateClone = structuredClone(state);
    const configClone = structuredClone(promptConfig);
    const tightBudget = {
      contextWindow: 3000,
      reserveOutputTokens: 512,
      calibration: 2.2,
    };
    const parsedInput = parseUserInput(
      'I inspect the pier and say, "Hold the lantern steady."',
    );
    const queryEmbedding = [0.6, 0.8];

    // Act
    const first = assembleTurnPrompt(
      parsedInput,
      state,
      true,
      queryEmbedding,
      tightBudget,
      promptConfig,
    );
    const second = assembleTurnPrompt(
      parsedInput,
      state,
      true,
      queryEmbedding,
      tightBudget,
      promptConfig,
    );

    // Assert
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.droppedHistoryChars).toBeGreaterThan(0);
    expect(first.droppedHistoryMessages).toBeGreaterThan(0);
    expect(state).toEqual(stateClone);
    expect(JSON.stringify(state)).toBe(JSON.stringify(stateClone));
    expect(promptConfig).toEqual(configClone);
    expect(JSON.stringify(promptConfig)).toBe(JSON.stringify(configClone));
  });

  it("GET /api/playthroughs/:id/context-usage skips live embeddings, toggles choices flag, reports castPresence and overflow, and preserves 9-key sum", async () => {
    // Arrange
    const root = createTempDir();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const charactersDir = join(root, "characters");

    const getProviderSpy = vi.fn(() => {
      throw new Error("must not call provider/embeddings");
    });
    const spyManager = {
      getProvider: getProviderSpy,
      getContextWindow: () => 4096,
      getMaxTokens: () => 1024,
    } as unknown as ProviderManager;

    const pt = createPlaythroughRecord(dataDir, "Context Usage Meter Test");
    pt.characters.push(
      {
        id: "char_active_2",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Kael",
        description: "A watchful ranger.",
        storyRole: "Scout",
        mood: "alert",
        towardPlayer: "friendly",
        memorySummary: "Kael guides the party along the ridge.",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: pt.createdAt,
        updatedAt: pt.updatedAt,
      },
      {
        id: "char_inactive_1",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Vesper",
        description: "An informant waiting off-screen.",
        storyRole: "Informant",
        mood: "calm",
        towardPlayer: "neutral",
        memorySummary: "Vesper remained at the crossroads tavern.",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: pt.createdAt,
        updatedAt: pt.updatedAt,
      },
    );
    pt.activeCharacters = [pt.characters[0].id, "char_active_2"];

    for (let i = 0; i < 12; i += 1) {
      pt.messages.push({
        id: `ctx_msg_${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i}: ` + "long archival chronicle ".repeat(26),
        createdAt: pt.createdAt,
        turn: Math.floor(i / 2) + 1,
      });
    }
    updatePlaythroughRecord(dataDir, pt);

    const app = Fastify();
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      charactersDir,
      manager: spyManager,
    });

    try {
      // Act
      const resFalse = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${pt.id}/context-usage?choices=false`,
      });
      const resTrue = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${pt.id}/context-usage?choices=true`,
      });
      const resMissing = await app.inject({
        method: "GET",
        url: "/api/playthroughs/nonexistent_playthrough_id/context-usage",
      });

      // Assert
      expect(getProviderSpy).not.toHaveBeenCalled();
      expect(resFalse.statusCode).toBe(200);
      expect(resTrue.statusCode).toBe(200);
      expect(resMissing.statusCode).toBe(404);

      const usageFalse = resFalse.json<TokenUsage>();
      const usageTrue = resTrue.json<TokenUsage>();

      expect(usageTrue.breakdown.outputFormat).toBeGreaterThan(
        usageFalse.breakdown.outputFormat,
      );

      for (const usage of [usageFalse, usageTrue]) {
        expect(usage.contextWindow).toBe(4096);
        expect(usage.castPresence).toEqual({ present: 2, absent: 1 });
        expect(usage.droppedHistoryChars).toBeGreaterThan(0);
        expect(usage.droppedHistoryMessages).toBeGreaterThan(0);
        expect(Object.keys(usage.breakdown)).toHaveLength(9);
        const sumBreakdown = (
          Object.values(usage.breakdown) as number[]
        ).reduce((sum, n) => sum + n, 0);
        expect(usage.estimated).toBe(sumBreakdown);
      }
    } finally {
      await app.close();
    }
  });

  it("journalEvents groupEventsByChapter, filterChapterEventGroups, and getSortedMemoryEvents cover empty, whitespace, pluralization, turn/tag/type search, and layer dedup", () => {
    // 1. Empty playthrough retention / omission rules
    const emptyPlaythrough = createInitialPlaythrough("Empty Journal");
    const emptyGroups = groupEventsByChapter(emptyPlaythrough);
    expect(emptyGroups).toEqual([
      {
        chapterId: null,
        chapterName: "Current Chapter",
        events: [],
      },
    ]);

    expect(filterChapterEventGroups(emptyGroups, "", 0)).toEqual(emptyGroups);
    expect(filterChapterEventGroups(emptyGroups, "   ", 0)).toEqual(
      emptyGroups,
    );
    expect(filterChapterEventGroups(emptyGroups, "lantern", 0)).toEqual([]);
    expect(filterChapterEventGroups(emptyGroups, "", 1)).toEqual([]);

    // 2. Uncompacted chapter with 0 events omitted + Earlier Story pluralization
    const ch1 = makeChapter("ch_1", "Gatehouse", 1, 2);
    const ch2 = makeChapter("ch_2", "Bell Tower", 3, 4);
    const chEmpty = makeChapter("ch_empty", "Quiet Interlude", 5, 5);
    const chLiveArchived = makeChapter("ch_live_arch", "Sunken Vault", 6, 8);

    const foldedEvent1 = makeEvent({
      id: "ev_f1",
      turn: 1,
      chapterId: "ch_1",
      summary: "Entered the outer gatehouse.",
    });
    const foldedEvent2 = makeEvent({
      id: "ev_f2",
      turn: 4,
      chapterId: "ch_2",
      summary: "Rang the iron warning bell.",
    });
    const uncompactedOlder = makeEvent({
      id: "ev_u1",
      turn: 6,
      chapterId: "ch_live_arch",
      summary: "Unlocked the flooded vault seal.",
    });
    const uncompactedNewer = makeEvent({
      id: "ev_u2",
      turn: 8,
      chapterId: "ch_live_arch",
      summary: "Recovered the brass astrolabe.",
    });
    const currentEvent = makeEvent({
      id: "ev_cur",
      turn: 9,
      summary: "Returned to the courtyard.",
    });

    const singleMetaGroups = groupEventsByChapter({
      chapters: [ch1, chEmpty, chLiveArchived],
      storyMetaSummaries: [makeMeta("meta_1", ["ch_1"], 1, 2)],
      memoryEvents: [currentEvent, uncompactedOlder, uncompactedNewer],
      memoryLayers: { recent: [], compressed: [foldedEvent1] },
    });

    expect(singleMetaGroups.map((g) => g.chapterId)).toEqual([
      null,
      "ch_live_arch",
      "compacted",
    ]);
    expect(
      singleMetaGroups.some((g) => g.chapterId === "ch_empty"),
    ).toBe(false);
    expect(singleMetaGroups[1].events.map((e) => e.id)).toEqual([
      "ev_u2",
      "ev_u1",
    ]);
    expect(singleMetaGroups[2].chapterName).toBe("Earlier Story (1 chapter)");
    expect(singleMetaGroups[2].events.map((e) => e.id)).toEqual(["ev_f1"]);

    const doubleMetaGroups = groupEventsByChapter({
      chapters: [ch1, ch2, chEmpty, chLiveArchived],
      storyMetaSummaries: [makeMeta("meta_2", ["ch_1", "ch_2"], 1, 4)],
      memoryEvents: [currentEvent, uncompactedOlder, uncompactedNewer],
      memoryLayers: { recent: [foldedEvent2], compressed: [foldedEvent1] },
    });
    const compactedGroup = doubleMetaGroups.find(
      (g) => g.chapterId === "compacted",
    );
    expect(compactedGroup?.chapterName).toBe("Earlier Story (2 chapters)");
    expect(compactedGroup?.turnRange).toEqual({ start: 1, end: 4 });
    expect(compactedGroup?.events.map((e) => e.id)).toEqual(["ev_f2", "ev_f1"]);

    // 3. filterChapterEventGroups search (summary, type, T<turn>, tags) + minImportance
    const evSummary = makeEvent({
      id: "ev_sum",
      turn: 3,
      type: "action",
      summary: "Uncovered the sunken astrolabe",
      importance: 3,
      tags: ["Dock"],
    });
    const evType = makeEvent({
      id: "ev_type",
      turn: 5,
      type: "milestone",
      summary: "Crossed the northern bridge",
      importance: 4,
      tags: ["Bridge"],
    });
    const evTurn = makeEvent({
      id: "ev_turn",
      turn: 17,
      type: "dialogue",
      summary: "Exchanged coded letters",
      importance: 2,
      tags: ["Post"],
    });
    const evTag = makeEvent({
      id: "ev_tag",
      turn: 9,
      type: "discovery",
      summary: "Heard whispered warnings",
      importance: 5,
      tags: ["LanternGuild", "Mira"],
    });

    const searchableGroups = groupEventsByChapter({
      chapters: [],
      storyMetaSummaries: [],
      memoryEvents: [evSummary, evType, evTurn, evTag],
      memoryLayers: { recent: [], compressed: [] },
    });

    expect(
      filterChapterEventGroups(searchableGroups, "ASTROLABE", 0)[0]?.events.map(
        (e) => e.id,
      ),
    ).toEqual(["ev_sum"]);
    expect(
      filterChapterEventGroups(searchableGroups, "MILESTONE", 0)[0]?.events.map(
        (e) => e.id,
      ),
    ).toEqual(["ev_type"]);
    expect(
      filterChapterEventGroups(searchableGroups, "t17", 0)[0]?.events.map(
        (e) => e.id,
      ),
    ).toEqual(["ev_turn"]);
    expect(
      filterChapterEventGroups(searchableGroups, "  T17 ", 0)[0]?.events.map(
        (e) => e.id,
      ),
    ).toEqual(["ev_turn"]);
    expect(
      filterChapterEventGroups(
        searchableGroups,
        "lanternguild",
        0,
      )[0]?.events.map((e) => e.id),
    ).toEqual(["ev_tag"]);

    // minImportance enforcement (both standalone and combined with search)
    expect(
      filterChapterEventGroups(searchableGroups, "", 4)[0]?.events.map(
        (e) => e.id,
      ),
    ).toEqual(["ev_tag", "ev_type"]);
    expect(filterChapterEventGroups(searchableGroups, "t17", 3)).toEqual([]);
    expect(
      filterChapterEventGroups(
        searchableGroups,
        "LANTERNGUILD",
        5,
      )[0]?.events.map((e) => e.id),
    ).toEqual(["ev_tag"]);

    // 4. getSortedMemoryEvents layer deduplication (live > recent > compressed) & newest turn first
    const sorted = getSortedMemoryEvents({
      memoryLayers: {
        compressed: [
          makeEvent({
            id: "ev_all_layers",
            turn: 1,
            summary: "from compressed",
          }),
          makeEvent({
            id: "ev_recent_wins",
            turn: 2,
            summary: "from compressed",
          }),
          makeEvent({
            id: "ev_comp_only",
            turn: 4,
            summary: "compressed only",
          }),
        ],
        recent: [
          makeEvent({
            id: "ev_all_layers",
            turn: 1,
            summary: "from recent",
          }),
          makeEvent({
            id: "ev_recent_wins",
            turn: 2,
            summary: "from recent",
          }),
          makeEvent({
            id: "ev_recent_only",
            turn: 8,
            summary: "recent only",
          }),
        ],
      },
      memoryEvents: [
        makeEvent({
          id: "ev_all_layers",
          turn: 1,
          summary: "from live",
        }),
        makeEvent({
          id: "ev_live_only",
          turn: 12,
          summary: "live only",
        }),
      ],
    });

    expect(sorted.map((e) => e.id)).toEqual([
      "ev_live_only",
      "ev_recent_only",
      "ev_comp_only",
      "ev_recent_wins",
      "ev_all_layers",
    ]);
    expect(sorted.map((e) => e.turn)).toEqual([12, 8, 4, 2, 1]);
    expect(sorted.find((e) => e.id === "ev_all_layers")?.summary).toBe(
      "from live",
    );
    expect(sorted.find((e) => e.id === "ev_recent_wins")?.summary).toBe(
      "from recent",
    );
  });
});
