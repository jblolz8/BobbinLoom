import { describe, expect, it } from "vitest";
import {
  buildMemoryQueryText,
  createInitialPlaythrough,
  parseUserInput,
  retrieveMemoriesVector,
} from "../src/engine/engine";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import {
  LorebookFileSchema,
  type ChatMessage,
  type LorebookFile,
  type MemoryEvent,
  type Playthrough,
  type PromptConfig,
  type PromptPresetModule,
} from "../src/schemas";

const EXPECTED_BREAKDOWN_KEYS = [
  "chatHistory",
  "lorebook",
  "lorebookDepth",
  "memoryEvents",
  "modules",
  "outputFormat",
  "stateSummary",
  "storySoFar",
  "userInput",
] as const;

describe("phase4b retrieval & prompt assembly invariants", () => {
  it("memoryRetrieval_queryTextNaNsDimensionMismatchWhitespaceModelAndUnicode", () => {
    // 1. buildMemoryQueryText boundary checks
    expect(
      buildMemoryQueryText("  Inspect the vault  ", [
        { content: "msg1" },
        { content: "msg2" },
        { content: "  msg3  " },
        { content: "   \n\t " },
        { content: "msg5" },
        { content: "msg6" },
      ]),
    ).toBe("msg3\nmsg5\nmsg6\nInspect the vault");

    expect(
      buildMemoryQueryText("   \n\t ", [
        { content: "m1" },
        { content: "m2" },
        { content: "m3" },
        { content: "m4" },
        { content: "m5" },
      ]),
    ).toBe("m2\nm3\nm4\nm5");

    expect(buildMemoryQueryText("   ", [{ content: "  \n " }])).toBe("");

    // 2. Dimension mismatch & [NaN, 1] query embeddings safely fall back to 0 cosine contribution
    const dimPt = createInitialPlaythrough("Dimension & NaN Guard", undefined, []);
    dimPt.memoryEvents = [
      makeMemoryEvent(dimPt, {
        id: "ev_dim_low",
        turn: 1,
        importance: 1,
        summary: "Cobblestone street",
        embedding: [1, 0],
        embeddingModel: "embed-v1",
      }),
      makeMemoryEvent(dimPt, {
        id: "ev_dim_high",
        turn: 2,
        importance: 4,
        summary: "Beacon lit on tower",
        embedding: [0, 1],
        embeddingModel: "embed-v1",
      }),
    ];

    const mismatchOut = retrieveMemoriesVector(
      dimPt,
      [1, 0, 0],
      "",
      "embed-v1",
    );
    expect(mismatchOut).toContain("Beacon lit on tower");
    expect(mismatchOut).toContain("Cobblestone street");
    expect(mismatchOut).not.toContain("NaN");
    expect(mismatchOut.indexOf("Beacon lit on tower")).toBeLessThan(
      mismatchOut.indexOf("Cobblestone street"),
    );

    const nanQueryOut = retrieveMemoriesVector(
      dimPt,
      [Number.NaN, 1],
      "",
      "embed-v1",
    );
    expect(nanQueryOut).toContain("Beacon lit on tower");
    expect(nanQueryOut).toContain("Cobblestone street");
    expect(nanQueryOut).not.toContain("NaN");
    expect(nanQueryOut.indexOf("Beacon lit on tower")).toBeLessThan(
      nanQueryOut.indexOf("Cobblestone street"),
    );
  });

  it("BUG-030: retrieveMemoriesVector trims whitespace-only activeEmbeddingModel", () => {
    // Adversarial Probe A — Whitespace activeEmbeddingModel: "   " must behave like null
    const wsModelPt = createInitialPlaythrough(
      "Whitespace Model Probe",
      undefined,
      [],
    );
    wsModelPt.memoryEvents = [
      makeMemoryEvent(wsModelPt, {
        id: "ev_b",
        turn: 5,
        importance: 2,
        summary: "Routine walk",
        embedding: [0, 1],
        embeddingModel: undefined,
      }),
      makeMemoryEvent(wsModelPt, {
        id: "ev_a",
        turn: 5,
        importance: 2,
        summary: "Vault secret",
        embedding: [1, 0],
        embeddingModel: "embed-v1",
      }),
    ];

    const wsModelOut = retrieveMemoriesVector(wsModelPt, [1, 0], "", "   ");
    const nullModelOut = retrieveMemoriesVector(wsModelPt, [1, 0], "", null);
    expect(wsModelOut).toContain("Vault secret");
    expect(wsModelOut).toContain("Routine walk");
    expect(wsModelOut.indexOf("Vault secret")).toBeLessThan(
      wsModelOut.indexOf("Routine walk"),
    );
    expect(wsModelOut).toBe(nullModelOut);
  });

  it("BUG-031: NaN event.turn does not poison retrieveMemoriesVector sort transitivity", () => {
    // Adversarial Probe B — event.turn = Number.NaN must not poison sorting
    const nanTurnPt = createInitialPlaythrough("NaN Turn Probe", undefined, []);
    nanTurnPt.memoryEvents = [
      makeMemoryEvent(nanTurnPt, {
        id: "ev-low",
        turn: 1,
        importance: 1,
        summary: "Low priority alley note",
      }),
      makeMemoryEvent(nanTurnPt, {
        id: "ev-nan",
        turn: Number.NaN,
        importance: 2,
        summary: "Corrupted turn note",
      }),
      makeMemoryEvent(nanTurnPt, {
        id: "ev-high",
        turn: 10,
        importance: 5,
        summary: "High priority citadel breakthrough",
      }),
    ];

    const nanTurnOut = retrieveMemoriesVector(nanTurnPt, [], "", null);
    expect(nanTurnOut).toContain("High priority citadel breakthrough");
    expect(nanTurnOut).toContain("Low priority alley note");
    expect(
      nanTurnOut.indexOf("High priority citadel breakthrough"),
    ).toBeLessThan(nanTurnOut.indexOf("Low priority alley note"));
  });

  it("BUG-032: tokenizeQueryText supports Unicode diacritic words during keyword recall", () => {
    // Adversarial Probe C — Unicode diacritic tokenization
    const unicodePt = createInitialPlaythrough("Unicode Probe", undefined, []);
    unicodePt.memoryEvents = [
      makeMemoryEvent(unicodePt, {
        id: "ev-other",
        turn: 3,
        importance: 2,
        summary: "Walked past the wooden fence.",
      }),
      makeMemoryEvent(unicodePt, {
        id: "ev-unicode",
        turn: 3,
        importance: 2,
        summary: "Met the naïve alchemist.",
      }),
    ];

    const unicodeOut = retrieveMemoriesVector(
      unicodePt,
      [],
      "Find the naïve person",
      null,
    );
    expect(unicodeOut).toContain("Met the naïve alchemist.");
    expect(unicodeOut).toContain("Walked past the wooden fence.");
    expect(unicodeOut.indexOf("Met the naïve alchemist.")).toBeLessThan(
      unicodeOut.indexOf("Walked past the wooden fence."),
    );
  });

  it("assembleTurnPrompt_authorNoteMacroBusScenarioDedupAndDisabledToggle", () => {
    const pt = createInitialPlaythrough("AuthorNote Macro Bus", undefined, []);
    pt.scenarioDescription = "Submerged clockwork library.";
    pt.messages = [
      makeChatMessage("m1", "user", "We descend the spiral stair."),
      makeChatMessage("m2", "assistant", "Lanterns flicker under green glass."),
    ];
    pt.authorNote = {
      content: "Tone={{getvar::tone}}; World={{scenario}}; {{unknownNoteMacro}}",
      depth: 1,
      enabled: true,
      role: "system",
    };

    const config: PromptConfig = {
      modules: {
        turn: [
          {
            id: "mod_set_tone",
            name: "Set Tone",
            description: "",
            content: "{{setvar::tone::gothic}}",
            order: 1,
            enabled: true,
            role: "system",
            injectionPosition: 0,
          },
        ],
      },
    };
    const budget = { contextWindow: 65536, reserveOutputTokens: 1200 };
    const input = parseUserInput("I examine the brass astrolabe.");

    const enabledRes = assembleTurnPrompt(input, pt, true, [], budget, config);
    const expectedResolvedNote =
      "Tone=gothic; World=Submerged clockwork library.; {{unknownNoteMacro}}";

    expect(
      enabledRes.messages.some((m) => m.content === expectedResolvedNote),
    ).toBe(true);

    const enabledJoined = enabledRes.messages.map((m) => m.content).join("\n");
    expect(
      enabledJoined.split("Submerged clockwork library.").length - 1,
    ).toBe(1);
    expect(
      enabledRes.messages.some((m) =>
        m.content.includes("SCENARIO\nSubmerged clockwork library."),
      ),
    ).toBe(false);
    expect(
      enabledRes.warnings?.some((w) => /unknownNoteMacro/i.test(w)) ?? false,
    ).toBe(true);
    assertExact9KeyBreakdown(enabledRes.promptUsage);

    const disabledPt: Playthrough = {
      ...pt,
      authorNote: { ...pt.authorNote, enabled: false },
    };
    const disabledRes = assembleTurnPrompt(
      input,
      disabledPt,
      true,
      [],
      budget,
      config,
    );

    expect(
      disabledRes.messages.some((m) => m.content.includes("Tone=gothic")),
    ).toBe(false);
    expect(
      disabledRes.warnings?.some((w) => /unknownNoteMacro/i.test(w)) ?? false,
    ).toBe(false);
    expect(
      disabledRes.messages.some((m) =>
        m.content.includes("SCENARIO\nSubmerged clockwork library."),
      ),
    ).toBe(true);
    assertExact9KeyBreakdown(disabledRes.promptUsage);

    const noScenarioPt: Playthrough = {
      ...disabledPt,
      scenarioDescription: "",
    };
    const noScenarioRes = assembleTurnPrompt(
      input,
      noScenarioPt,
      true,
      [],
      budget,
      config,
    );

    expect(enabledRes.promptUsage.breakdown.modules).toBe(
      disabledRes.promptUsage.breakdown.modules +
        Math.ceil(expectedResolvedNote.length / 4),
    );
    expect(enabledRes.promptUsage.breakdown.stateSummary).toBe(
      noScenarioRes.promptUsage.breakdown.stateSummary,
    );
    expect(disabledRes.promptUsage.breakdown.stateSummary).toBeGreaterThan(
      enabledRes.promptUsage.breakdown.stateSummary,
    );
  });

  it("assembleTurnPrompt_authorNoteAndScenarioExtremeBoundaryMatrix", () => {
    const defaultBudget = { contextWindow: 65536, reserveOutputTokens: 1200 };

    // Case 1: Macro-to-empty authorNote
    const pt1 = createInitialPlaythrough("Boundary Case 1", undefined, []);
    pt1.messages = [
      makeChatMessage("b1_u", "user", "Hello"),
      makeChatMessage("b1_a", "assistant", "Welcome"),
    ];
    pt1.authorNote = {
      content: "{{// silent comment}}{{setvar::mood::tense}}",
      depth: 1,
      enabled: true,
      role: "system",
    };
    const res1 = assembleTurnPrompt(
      parseUserInput("Check door"),
      pt1,
      false,
      [],
      defaultBudget,
      { modules: { turn: [] } },
    );
    expect(res1.messages.every((m) => m.content.trim().length > 0)).toBe(true);
    expect(res1.messages.some((m) => m.content.includes("silent comment"))).toBe(
      false,
    );
    expect(res1.promptUsage.breakdown.modules).toBe(0);
    assertExact9KeyBreakdown(res1.promptUsage);

    // Case 2: Whitespace-only scenarioDescription + explicit SCENARIO marker
    const pt2 = createInitialPlaythrough("Boundary Case 2", undefined, []);
    pt2.scenarioDescription = "   \n  ";
    const config2: PromptConfig = {
      squashSystemMessages: false,
      modules: {
        turn: [
          {
            id: ENGINE_MARKER_IDS.SCENARIO,
            name: "Scenario",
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
            id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
            name: "World & Runtime State",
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
    const res2 = assembleTurnPrompt(
      parseUserInput("Look around"),
      pt2,
      false,
      [],
      defaultBudget,
      config2,
    );
    const res2Baseline = assembleTurnPrompt(
      parseUserInput("Look around"),
      { ...pt2, scenarioDescription: undefined },
      false,
      [],
      defaultBudget,
      config2,
    );
    expect(res2.messages.every((m) => m.content.trim().length > 0)).toBe(true);
    expect(res2.messages.some((m) => m.content.includes("SCENARIO"))).toBe(
      false,
    );
    expect(res2.promptUsage.breakdown.stateSummary).toBe(
      res2Baseline.promptUsage.breakdown.stateSummary,
    );
    assertExact9KeyBreakdown(res2.promptUsage);

    // Case 3: depth: 0 user authorNote lands AFTER current user input.raw
    const pt3 = createInitialPlaythrough("Boundary Case 3", undefined, []);
    pt3.messages = [
      makeChatMessage("b3_u", "user", "First turn"),
      makeChatMessage("b3_a", "assistant", "First reply"),
    ];
    pt3.authorNote = {
      content: "[Post-input cue]",
      depth: 0,
      enabled: true,
      role: "user",
    };
    const res3 = assembleTurnPrompt(
      parseUserInput("Current player input"),
      pt3,
      false,
      [],
      defaultBudget,
      { modules: { turn: [] } },
    );
    const inputIdx3 = res3.messages.findIndex(
      (m) => m.role === "user" && m.content === "Current player input",
    );
    expect(inputIdx3).toBeGreaterThanOrEqual(0);
    expect(res3.messages[inputIdx3 + 1]).toEqual({
      role: "user",
      content: "[Post-input cue]",
    });
    assertExact9KeyBreakdown(res3.promptUsage);

    // Case 4: depth: 9999 under tight budget & empty history
    const pt4 = createInitialPlaythrough("Boundary Case 4", undefined, []);
    pt4.messages = [];
    pt4.authorNote = {
      content: "[Deep note]",
      depth: 9999,
      enabled: true,
      role: "system",
    };
    const res4 = assembleTurnPrompt(
      parseUserInput("Solo turn"),
      pt4,
      false,
      [],
      { contextWindow: 2048, reserveOutputTokens: 1024 },
      { modules: { turn: [] } },
    );
    expect(res4.messages[0]).toEqual({
      role: "system",
      content: "[Deep note]",
    });
    expect(res4.messages[1]).toEqual({
      role: "user",
      content: "Solo turn",
    });
    expect(res4.droppedHistoryChars).toBe(0);
    expect(res4.droppedHistoryMessages).toBe(0);
    assertExact9KeyBreakdown(res4.promptUsage);
  });

  it("assembleTurnPrompt_and_retrieveMemories_seeded240EventMultiModelAndDenseDepthSoak", () => {
    const rng = mulberry32(20260401);
    const pt = createInitialPlaythrough("240-Event Multi-Model Soak");
    const scenarioText = "Sunken obsidian observatory beneath tidal locks.";
    pt.scenarioDescription = scenarioText;
    pt.lorebookIds = ["lb_soak"];

    const queryEmbedding = [1, 0.5, 0.25, 0.125, -0.5, 0.25, 0.125, 0.5];

    // 240 events across compressed (80), recent (80), and memoryEvents (80)
    // with 20 pinned (i % 12 === 0 -> all embed-v2), foreign 1e150 embed-v1, and untagged events.
    const compressed: MemoryEvent[] = [];
    const recent: MemoryEvent[] = [];
    const live: MemoryEvent[] = [];

    for (let i = 0; i < 240; i += 1) {
      const mod3 = i % 3;
      const isPinned = i % 12 === 0;
      let event: MemoryEvent;

      if (mod3 === 0) {
        const vec = Array.from({ length: 8 }, (_, d) =>
          d === 0
            ? Number((0.2 + rng() * 0.8).toFixed(4))
            : Number(((rng() - 0.5) * 0.5).toFixed(4)),
        );
        event = makeMemoryEvent(pt, {
          id: `ev_${String(i).padStart(3, "0")}`,
          turn: 1 + (i % 50),
          importance: isPinned ? 4 : 2 + Math.floor(rng() * 4),
          pinned: isPinned,
          summary: `${isPinned ? "Pinned" : "Archive"} observatory entry ${i} tidal lock lens`,
          tags: ["observatory", "tidal"],
          embedding: vec,
          embeddingModel: "embed-v2",
        });
      } else if (mod3 === 1) {
        const foreignVec = Array.from(
          { length: 8 },
          (_, d) => (d === 0 ? 1e150 : 1e150 * (0.25 + rng() * 0.5)),
        );
        event = makeMemoryEvent(pt, {
          id: `ev_${String(i).padStart(3, "0")}`,
          turn: 1,
          importance: 1,
          pinned: false,
          summary: `Foreign v1 artifact ${i} incompatible scale vector`,
          tags: [],
          embedding: foreignVec,
          embeddingModel: "embed-v1",
        });
      } else {
        const hasVector = i % 6 === 2;
        const untaggedVec = hasVector
          ? Array.from({ length: 8 }, () =>
              Number(((rng() - 0.5) * 0.4).toFixed(4)),
            )
          : undefined;
        event = makeMemoryEvent(pt, {
          id: `ev_${String(i).padStart(3, "0")}`,
          turn: 1 + (i % 30),
          importance: 1 + Math.floor(rng() * 3),
          pinned: false,
          summary: `Untagged memory note ${i} harbour chart`,
          tags: [],
          embedding: untaggedVec,
          embeddingModel: undefined,
        });
      }

      if (i < 80) compressed.push(event);
      else if (i < 160) recent.push(event);
      else live.push(event);
    }

    pt.memoryLayers = { compressed, recent };
    pt.memoryEvents = live;

    // 160 visible messages with deterministic varying lengths
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 160; i += 1) {
      const role: ChatMessage["role"] = i % 2 === 0 ? "user" : "assistant";
      const wordCount = 12 + Math.floor(rng() * 10);
      const body = buildSeededWords(rng, wordCount);
      const triggerHint =
        i >= 152 ? " observatory lens brass gear tidal" : "";
      messages.push(
        makeChatMessage(
          `soak_msg_${i}`,
          role,
          `[MSG_${String(i).padStart(3, "0")}] ${body}${triggerHint}`,
          i + 1,
        ),
      );
    }
    pt.messages = messages;

    const totalVisibleChars = messages.reduce(
      (sum, m) => sum + m.content.length,
      0,
    );

    // 30 lorebook entries: 20 keyword (before/after) + 10 depth (depth 0..5)
    const triggerKeys = ["observatory", "lens", "brass", "gear"];
    const loreEntries: Record<string, unknown> = {};
    for (let i = 0; i < 20; i += 1) {
      const uid = i + 1;
      const isTrigger = i % 3 === 0;
      loreEntries[String(uid)] = {
        uid,
        key: isTrigger
          ? [triggerKeys[i % triggerKeys.length] ?? "observatory"]
          : [`dormant_key_${uid}`],
        content: `Lore keyword ${uid} for {{user}} at tidal gate.`,
        position: i < 10 ? 0 : 1,
        order: 100 + i,
        scanDepth: 8,
      };
    }
    for (let i = 0; i < 10; i += 1) {
      const uid = 21 + i;
      loreEntries[String(uid)] = {
        uid,
        key: ["observatory"],
        constant: i % 2 === 0,
        content: `Lore depth ${uid} cue for {{user}}.`,
        position: 4,
        depth: i % 6,
        order: 100 + i,
        scanDepth: 8,
      };
    }
    const fakeLorebook: LorebookFile = LorebookFileSchema.parse({
      name: "Soak World Lore",
      scanDepth: 8,
      entries: loreEntries,
    });

    // 20 relative preset modules + 12 dense @depth modules (depth 0..5) + markers
    const turnModules: PromptPresetModule[] = [];
    for (let i = 0; i < 10; i += 1) {
      turnModules.push({
        id: `rel_pre_${i}`,
        name: `Pre Module ${i}`,
        description: "",
        content:
          i === 0
            ? "{{setvar::mood::ominous}}{{setvar::lens::aligned}}Rule 0."
            : `Pre guidance ${i} (lens={{getvar::lens}}).`,
        order: i + 1,
        enabled: true,
        role: i % 3 === 0 ? "system" : i % 3 === 1 ? "assistant" : "user",
        injectionPosition: 0,
      });
    }

    turnModules.push(
      {
        id: ENGINE_MARKER_IDS.WORLD_INFO_BEFORE,
        name: "Lorebook Before",
        description: "",
        content: "",
        order: 20,
        enabled: true,
        marker: true,
      },
      {
        id: ENGINE_MARKER_IDS.CHAT_HISTORY,
        name: "Chat History",
        description: "",
        content: "",
        order: 21,
        enabled: true,
        marker: true,
      },
      {
        id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
        name: "World & Runtime State",
        description: "",
        content: "",
        order: 22,
        enabled: true,
        marker: true,
      },
      {
        id: ENGINE_MARKER_IDS.WORLD_INFO_AFTER,
        name: "Lorebook After",
        description: "",
        content: "",
        order: 23,
        enabled: true,
        marker: true,
      },
      {
        id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
        name: "Output Format",
        description: "",
        content: "",
        order: 24,
        enabled: true,
        marker: true,
      },
    );

    for (let i = 0; i < 10; i += 1) {
      turnModules.push({
        id: `rel_post_${i}`,
        name: `Post Module ${i}`,
        description: "",
        content: `Post directive ${i} mood={{getvar::mood}}.`,
        order: 30 + i,
        enabled: true,
        role: "system",
        injectionPosition: 0,
      });
    }

    const depthRoles: Array<"system" | "user" | "assistant"> = [
      "system",
      "user",
      "assistant",
    ];
    for (let d = 0; d <= 5; d += 1) {
      for (let k = 0; k < 2; k += 1) {
        const idx = d * 2 + k;
        turnModules.push({
          id: `depth_mod_${d}_${k}`,
          name: `Depth ${d}.${k}`,
          description: "",
          content: `[DEPTH_${d}_${k}] mood={{getvar::mood}}`,
          order: 50 + idx,
          enabled: true,
          role: depthRoles[idx % depthRoles.length],
          injectionPosition: 1,
          injectionDepth: d,
          injectionOrder: 100 + k * 50,
        });
      }
    }

    pt.authorNote = {
      content: "Author steer [{{scenario}}] mood={{getvar::mood}}",
      depth: 1,
      enabled: true,
      role: "system",
    };

    const config: PromptConfig = {
      modules: { turn: turnModules },
    };

    // Assert retrieveMemoriesVector invariants on the 240-event pool
    const memQueryText = buildMemoryQueryText(
      "observatory tidal lock",
      pt.messages.slice(-4),
    );
    const out1 = retrieveMemoriesVector(
      pt,
      queryEmbedding,
      memQueryText,
      "embed-v2",
    );
    const out3 = retrieveMemoriesVector(
      pt,
      queryEmbedding.map((v) => v * 3),
      memQueryText,
      "embed-v2",
    );

    expect(out1.length).toBeGreaterThan(0);
    expect(out1).toBe(out3);
    expect(out1).not.toContain("NaN");
    expect(out1).not.toContain("Infinity");
    expect(out1).not.toContain("Foreign v1 artifact");

    const selectedLines = out1.split("\n").slice(1);
    expect(selectedLines.length).toBeGreaterThan(0);
    const totalRetrievalTokens = selectedLines.reduce((sum, line) => {
      const summary = line.replace(/^- \[T[^\]]+\] /, "");
      const wordCount = summary.split(/\s+/).length;
      return sum + wordCount * 4 + 10;
    }, 0);
    expect(totalRetrievalTokens).toBeLessThanOrEqual(800);

    // Run assembleTurnPrompt twice identically and verify determinism & conservation
    const input = parseUserInput(
      'I calibrate the brass lens. "Open the lock."',
    );
    const budget = { contextWindow: 8192, reserveOutputTokens: 1024 };
    const options = {
      getLorebook: (id: string) => (id === "lb_soak" ? fakeLorebook : null),
      activeEmbeddingModel: "embed-v2",
    };

    const res1 = assembleTurnPrompt(
      input,
      pt,
      true,
      queryEmbedding,
      budget,
      config,
      options,
    );
    const res2 = assembleTurnPrompt(
      input,
      pt,
      true,
      queryEmbedding,
      budget,
      config,
      options,
    );

    expect(JSON.stringify(res1)).toBe(JSON.stringify(res2));
    assertExact9KeyBreakdown(res1.promptUsage);

    const assembledText = res1.messages.map((m) => m.content).join("\n");
    expect(assembledText.split(scenarioText).length - 1).toBe(1);

    const keptHistoryMessages = res1.messages.filter((m) =>
      m.content.startsWith("[MSG_"),
    );
    const keptHistoryChars = keptHistoryMessages.reduce(
      (sum, m) => sum + m.content.length,
      0,
    );

    expect(res1.droppedHistoryMessages).toBeGreaterThan(0);
    expect(res1.droppedHistoryChars).toBeGreaterThan(0);
    expect(keptHistoryChars + (res1.droppedHistoryChars ?? 0)).toBe(
      totalVisibleChars,
    );
    expect(keptHistoryMessages.length + res1.droppedHistoryMessages).toBe(160);
    expect(res1.promptUsage.breakdown.chatHistory).toBe(
      Math.ceil(keptHistoryChars / 4),
    );
  });
});

function makeMemoryEvent(
  pt: Playthrough,
  overrides: Partial<MemoryEvent> & Pick<MemoryEvent, "id" | "turn" | "importance" | "summary">,
): MemoryEvent {
  return {
    playthroughId: pt.id,
    branchId: pt.branchId,
    type: "action",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeChatMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  turn?: number,
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(turn !== undefined ? { turn } : {}),
  };
}

function assertExact9KeyBreakdown(
  usage: ReturnType<typeof assembleTurnPrompt>["promptUsage"],
): void {
  expect(Object.keys(usage.breakdown).sort()).toEqual([
    ...EXPECTED_BREAKDOWN_KEYS,
  ]);
  const sum = (Object.values(usage.breakdown) as number[]).reduce(
    (acc, n) => acc + n,
    0,
  );
  expect(usage.estimated).toBe(sum);
}

function buildSeededWords(rng: () => number, count: number): string {
  const vocab = [
    "lantern",
    "copper",
    "vault",
    "stair",
    "current",
    "glass",
    "shadow",
    "ledger",
    "echo",
    "pillar",
    "water",
    "chime",
  ];
  const words: string[] = [];
  for (let i = 0; i < count; i += 1) {
    words.push(vocab[Math.floor(rng() * vocab.length)] ?? "vault");
  }
  return words.join(" ");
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
