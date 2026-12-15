import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../src/engine/engine";
import type {
  ChatMessage,
  LorebookEntry,
  LorebookFile,
  Playthrough,
  PromptConfig,
} from "../src/schemas";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import { MockProvider, type TurnProvider } from "../src/server/provider";
import {
  buildImpersonateMessages,
  buildMockImpersonateDraft,
  cleanImpersonateDraft,
  impersonatePlayerTurn,
} from "../src/server/provider/impersonate";
import {
  assembleTurnPrompt,
  CONTEXT_SAFETY_RESERVE,
  MAX_TOKEN_CALIBRATION,
  MIN_HISTORY_MESSAGES,
  PROMPT_MESSAGE_OVERHEAD_TOKENS,
} from "../src/server/provider/promptBuilder";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import { turnRoutes } from "../src/server/routes/turns";
import {
  createPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { executeTurn } from "../src/server/turnActions";

const MINIMAL_PROMPT_CONFIG: PromptConfig = {
  modules: { turn: [] },
};

const OOC_HEADER =
  "[OOC DIRECTOR NOTE — THIS TURN ONLY]\n" +
  "Follow this out-of-character direction for this turn only. " +
  "Incorporate it naturally into the narrative without referencing OOC, director notes, or breaking immersion:\n";

const tempDirs: string[] = [];
const fastifyApps: FastifyInstance[] = [];

function makeTempDir(prefix = "bobbinloom-phase9b-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeFixedLengthText(prefix: string, targetLength: number): string {
  if (prefix.length >= targetLength) {
    return prefix.slice(0, targetLength);
  }
  return prefix + "x".repeat(targetLength - prefix.length);
}

function makeChatMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  index: number,
  extra?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    ...extra,
  };
}

function makeLorebookEntry(
  overrides: Partial<LorebookEntry> & Pick<LorebookEntry, "uid" | "content">,
): LorebookEntry {
  return {
    key: [],
    keysecondary: [],
    comment: "",
    constant: false,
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
    order: 100,
    position: 0,
    depth: 4,
    disable: false,
    group: "",
    groupWeight: 100,
    preventRecursion: false,
    excludeRecursion: false,
    delayUntilRecursion: false,
    ...overrides,
  };
}

function extractRequestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeOpenAiJsonResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: { content },
          finish_reason: "stop",
        },
      ],
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

afterEach(async () => {
  while (fastifyApps.length > 0) {
    const app = fastifyApps.pop();
    if (app) {
      await app.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  vi.restoreAllMocks();
});

describe("Phase 9B impersonate & OOC stress tests", () => {
  it("impersonateRoute_RoutesThroughGenerationTaskProviderAndFallsBackToMockWhenOnlyImageConfigured", async () => {
    // Arrange
    const root = makeTempDir();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const settingsDir = join(root, "settings");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });
    mkdirSync(settingsDir, { recursive: true });

    const fetchSpy = vi.fn<typeof fetch>();
    const manager = new ProviderManager(settingsDir, {}, fetchSpy);
    const app = Fastify();
    fastifyApps.push(app);
    await app.register(turnRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      manager,
    });

    const pt = createPlaythroughRecord(dataDir, "Task Routing Story");

    // Subcase A: image-only active connection falls back to mock impersonate without calling fetch
    const imgConn = manager.createConnection({
      label: "Image Only Connection",
      kind: "image",
      apiStyle: "openai",
      baseUrl: "http://127.0.0.1:9001/v1",
      model: "gpt-image-1",
    });
    manager.setActiveConnection(imgConn.id);

    // Act A
    const resA = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: { guidance: "check the brass lock" },
    });

    // Assert A
    expect(resA.statusCode).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    const bodyA = resA.json() as {
      draft: string;
      durationMs: number;
      model?: string;
    };
    expect(bodyA.model).toBe("mock");
    expect(bodyA.draft).toContain("check the brass lock");

    // Subcase B: taskProviders.generation overrides active text connection
    const activeConn = manager.createConnection({
      label: "Active Text Connection",
      kind: "text",
      baseUrl: "http://active.local/v1",
      model: "active-model",
    });
    const genConn = manager.createConnection({
      label: "Gen Override Connection",
      kind: "text",
      baseUrl: "http://gen-override.local/v1",
      model: "gen-override-model",
    });
    manager.setActiveConnection(activeConn.id);
    manager.setTaskProviderOverrides({ generation: genConn.id });

    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    fetchSpy.mockImplementationOnce(async (input, init) => {
      capturedUrl = extractRequestUrl(input);
      capturedInit = init;
      return makeOpenAiJsonResponse("I test the latch quietly.");
    });

    // Act B
    const resB = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: {},
    });

    // Assert B
    expect(resB.statusCode).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(
      capturedUrl.startsWith("http://gen-override.local/v1/chat/completions"),
    ).toBe(true);
    expect(capturedUrl.startsWith("http://active.local")).toBe(false);

    const parsedReq = JSON.parse(
      typeof capturedInit?.body === "string" ? capturedInit.body : "{}",
    ) as {
      model?: string;
    };
    expect(parsedReq.model).toBe("gen-override-model");

    const bodyB = resB.json() as {
      draft: string;
      durationMs: number;
      model?: string;
    };
    expect(bodyB.model).toBe("gen-override-model");
    expect(bodyB.draft).toBe("I test the latch quietly.");
  });

  it("BUG-173: cleanImpersonateDraft and impersonatePlayerTurn strip empty code fences instead of returning literal backticks — see docs/BUGS.md", async () => {
    expect(cleanImpersonateDraft("```text\n\n```", "Kael")).toBe("");
    expect(cleanImpersonateDraft("```text\n```", "Kael")).toBe("");
    expect(cleanImpersonateDraft("```\n```", "Kael")).toBe("");

    const kaelPt = createInitialPlaythrough("Kael Empty Fence Story");
    kaelPt.playerCharacter.name = "Kael";
    const resolvedConfig: ResolvedProviderConfig = {
      providerId: "test_text",
      label: "Test Text",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "",
      model: "test-model",
      temperature: 0.7,
      maxTokens: 512,
      contextWindow: 32768,
      maxRetries: 0,
      timeoutMs: 5000,
    };

    const emptyFenceFetch = vi.fn<typeof fetch>(async () =>
      makeOpenAiJsonResponse("```text\n\n```"),
    );
    await expect(
      impersonatePlayerTurn(
        resolvedConfig,
        { playthrough: kaelPt },
        emptyFenceFetch,
      ),
    ).rejects.toThrow(/empty/i);
  });

  it("cleanImpersonateDraft_And_buildImpersonateMessages_MetacharsAndBudgetBoundaries", async () => {
    // 1. cleanImpersonateDraft edge cases (regex metachars, CRLF, unclosed <think>)
    expect(
      cleanImpersonateDraft(
        "<think>hmm</think>\nDr. K [V2]:   ",
        "Dr. K [V2]",
      ),
    ).toBe("");
    expect(
      cleanImpersonateDraft(
        "```markdown\r\nDr. K [V2]: I check the crate.\r\n```",
        "Dr. K [V2]",
      ),
    ).toBe("I check the crate.");
    expect(
      cleanImpersonateDraft(
        "Dr X K 9V2: I check the crate.",
        "Dr. K [V2]",
      ),
    ).toBe("Dr X K 9V2: I check the crate.");
    expect(
      cleanImpersonateDraft("<think>cut off mid-thought", "   "),
    ).toBe("");

    // 2. impersonatePlayerTurn rejects empty cleaned drafts with /empty/i
    const kaelPt = createInitialPlaythrough("Kael Story");
    kaelPt.playerCharacter.name = "Kael";
    const resolvedConfig: ResolvedProviderConfig = {
      providerId: "test_text",
      label: "Test Text",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "",
      model: "test-model",
      temperature: 0.7,
      maxTokens: 512,
      contextWindow: 32768,
      maxRetries: 0,
      timeoutMs: 5000,
    };

    const prefixOnlyFetch = vi.fn<typeof fetch>(async () =>
      makeOpenAiJsonResponse("Kael:   "),
    );
    await expect(
      impersonatePlayerTurn(
        resolvedConfig,
        { playthrough: kaelPt },
        prefixOnlyFetch,
      ),
    ).rejects.toThrow(/empty/i);

    // 3. Blank playerName + whitespace guidance + non-visible-only history fallback
    const blankPt = createInitialPlaythrough("Blank Story");
    blankPt.playerCharacter.name = "   ";
    blankPt.messages = [
      makeChatMessage("m_arch", "user", "ARCHIVED_MARKER_TEXT", 0, {
        chapterId: "ch_1",
      }),
      makeChatMessage("m_hidden", "system", "HIDDEN_MARKER_TEXT", 1, {
        hidden: true,
      }),
      makeChatMessage("m_blank", "assistant", "   \n\t  ", 2),
    ];

    const mockDraft = buildMockImpersonateDraft(blankPt, "   \n\t  ");
    expect(mockDraft).not.toContain("I pause for a moment to .");
    expect(mockDraft.trim().length).toBeGreaterThan(0);

    const fallbackMsgs = buildImpersonateMessages(
      blankPt,
      "   \n\t  ",
      32768,
      512,
    );
    expect(fallbackMsgs).toHaveLength(2);
    expect(fallbackMsgs.map((m) => m.role)).toEqual(["system", "user"]);
    expect(fallbackMsgs[0].content).toContain("Player");
    expect(fallbackMsgs[1].content).toContain("Player");
    expect(fallbackMsgs[0].content).not.toContain("ARCHIVED_MARKER_TEXT");
    expect(fallbackMsgs[0].content).not.toContain("HIDDEN_MARKER_TEXT");

    // 4. Scale & deterministic 4096-token cap on 400-message playthrough
    const rng = mulberry32(1337);
    const scalePt = createInitialPlaythrough("Scale Story");
    scalePt.playerCharacter.name = "Kael";
    const scaleMessages: ChatMessage[] = [];
    for (let i = 0; i < 400; i += 1) {
      const roll = rng();
      const role: ChatMessage["role"] = i % 2 === 0 ? "user" : "assistant";
      if (roll < 0.2) {
        scaleMessages.push(
          makeChatMessage(`m_${i}`, role, `[ARCHIVED_${i}] Old chapter line.`, i, {
            chapterId: "ch_old",
          }),
        );
      } else if (roll < 0.35) {
        scaleMessages.push(
          makeChatMessage(`m_${i}`, "system", `[HIDDEN_${i}] Hidden note.`, i, {
            hidden: true,
          }),
        );
      } else if (roll < 0.45) {
        scaleMessages.push(makeChatMessage(`m_${i}`, role, "   \n  ", i));
      } else {
        const len = 80 + Math.floor(rng() * 321); // 80..400 chars
        scaleMessages.push(
          makeChatMessage(
            `m_${i}`,
            role,
            makeFixedLengthText(`[VIS_${i}] `, len),
            i,
          ),
        );
      }
    }
    scalePt.messages = scaleMessages;

    const call1 = buildImpersonateMessages(
      scalePt,
      "inspect the crate",
      128_000,
      1024,
    );
    const call2 = buildImpersonateMessages(
      scalePt,
      "inspect the crate",
      128_000,
      1024,
    );
    expect(call1).toEqual(call2);

    const scaleHistory = call1.slice(1, -1);
    expect(scaleHistory.length).toBeGreaterThan(0);
    for (const msg of scaleHistory) {
      expect(msg.content.trim().length).toBeGreaterThan(0);
      expect(msg.content).not.toContain("[ARCHIVED_");
      expect(msg.content).not.toContain("[HIDDEN_");
    }
    const scaleHistoryTokens = scaleHistory.reduce(
      (sum, m) =>
        sum + Math.ceil(m.content.length / 4) + PROMPT_MESSAGE_OVERHEAD_TOKENS,
      0,
    );
    expect(scaleHistoryTokens).toBeLessThanOrEqual(4096);

    // 5. Exact 4096-token boundary pair (8176 vs 8177 chars)
    const boundaryPt = createInitialPlaythrough("Boundary Story");
    boundaryPt.playerCharacter.name = "Kael";
    const olderExact = makeFixedLengthText("OLD_", 8176); // 2044 + 4 = 2048 tokens
    const newerExact = makeFixedLengthText("NEW_", 8176); // 2044 + 4 = 2048 tokens
    boundaryPt.messages = [
      makeChatMessage("b_1", "user", olderExact, 0),
      makeChatMessage("b_2", "assistant", newerExact, 1),
    ];

    const msgsFitBoth = buildImpersonateMessages(
      boundaryPt,
      undefined,
      128_000,
      1024,
    );
    expect(msgsFitBoth).toHaveLength(4);
    expect(msgsFitBoth.slice(1, -1)).toHaveLength(2);

    const olderOver = makeFixedLengthText("OLD_", 8177); // 2045 + 4 = 2049 tokens -> 4097 total
    boundaryPt.messages = [
      makeChatMessage("b_1", "user", olderOver, 0),
      makeChatMessage("b_2", "assistant", newerExact, 1),
    ];
    const msgsDropOlder = buildImpersonateMessages(
      boundaryPt,
      undefined,
      128_000,
      1024,
    );
    expect(msgsDropOlder).toHaveLength(3);
    expect(msgsDropOlder.slice(1, -1)).toHaveLength(1);
    expect(msgsDropOlder[1].content).toBe(newerExact);

    // 6. Zero usable budget keeps strictly 1 newest visible message (MIN_IMPERSONATE_HISTORY_MESSAGES = 1)
    expect(Math.max(0, 512 - 256 - CONTEXT_SAFETY_RESERVE)).toBe(0);
    const zeroBudgetPt = createInitialPlaythrough("Zero Budget Story");
    zeroBudgetPt.playerCharacter.name = "Kael";
    zeroBudgetPt.messages = [
      makeChatMessage("z_1", "user", "First visible line.", 0),
      makeChatMessage("z_2", "assistant", "Second visible line.", 1),
      makeChatMessage("z_3", "user", "Newest visible line.", 2),
    ];
    const msgsZero = buildImpersonateMessages(zeroBudgetPt, undefined, 512, 256);
    expect(msgsZero).toHaveLength(3);
    expect(msgsZero.slice(1, -1)).toHaveLength(1);
    expect(msgsZero[1].content).toBe("Newest visible line.");
  });

  it("assembleTurnPrompt_OocOrderingMacroEscapingCalibrationBudgetFloorAndRevert", () => {
    // Subcase A: Empty history + depth-1 ordering + regex-special playerCharacter.name
    const ptA: Playthrough = createInitialPlaythrough("Depth & Escaping");
    ptA.messages = [];
    ptA.playerCharacter.name = "Aria $& $1 $$";
    ptA.authorNote = {
      enabled: true,
      content: "Author note for {{user}}.",
      depth: 1,
      role: "system",
    };
    ptA.lorebookIds = ["lb_1"];

    const lorebook: LorebookFile = {
      name: "Depth Ordering Book",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "1": makeLorebookEntry({
          uid: 1,
          constant: true,
          position: 2,
          depth: 1,
          order: 100,
          content: "Depth one lore",
        }),
        "2": makeLorebookEntry({
          uid: 2,
          constant: true,
          position: 2,
          depth: 0,
          order: 100,
          content: "Depth zero lore",
        }),
      },
    };
    const getLorebook = (id: string): LorebookFile | null =>
      id === "lb_1" ? lorebook : null;

    const userRawA = "I inspect the vault door.";
    const parsedInputA = {
      raw: userRawA,
      actionText: userRawA,
      spokenText: [],
    };
    const oocTextA = "Keep {{user}} / {{ user }} safe and leave {{char}} literal.";

    const unsquashed = assembleTurnPrompt(
      parsedInputA,
      ptA,
      true,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      { ...MINIMAL_PROMPT_CONFIG, squashSystemMessages: false },
      { getLorebook, oocDirective: oocTextA },
    );

    const oocMsg = unsquashed.messages.find((m) =>
      m.content.includes("[OOC DIRECTOR NOTE — THIS TURN ONLY]"),
    );
    expect(oocMsg).toBeDefined();
    expect(oocMsg!.content).toContain(
      "Keep Aria $& $1 $$ / Aria $& $1 $$ safe and leave {{char}} literal.",
    );
    expect(oocMsg!.content).not.toContain("{{user}}");
    expect(oocMsg!.content).not.toContain("{{ user }}");

    expect(
      (unsquashed.warnings ?? []).some((w) =>
        w.includes("Unrecognized macros"),
      ),
    ).toBe(false);

    const idxDepth1 = unsquashed.messages.findIndex((m) =>
      m.content.includes("Depth one lore"),
    );
    const idxAuthor = unsquashed.messages.findIndex((m) =>
      m.content.includes("Author note for Aria $& $1 $$."),
    );
    const idxOoc = unsquashed.messages.findIndex((m) =>
      m.content.includes("[OOC DIRECTOR NOTE — THIS TURN ONLY]"),
    );
    const idxUser = unsquashed.messages.findIndex(
      (m) => m.role === "user" && m.content === userRawA,
    );
    const idxDepth0 = unsquashed.messages.findIndex((m) =>
      m.content.includes("Depth zero lore"),
    );

    expect(idxDepth1).toBeGreaterThanOrEqual(0);
    expect(idxAuthor).toBeGreaterThan(idxDepth1);
    expect(idxOoc).toBeGreaterThan(idxAuthor);
    expect(idxUser).toBeGreaterThan(idxOoc);
    expect(idxDepth0).toBeGreaterThan(idxUser);

    // Repeat with squashSystemMessages: true
    const squashed = assembleTurnPrompt(
      parsedInputA,
      ptA,
      true,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      { ...MINIMAL_PROMPT_CONFIG, squashSystemMessages: true },
      { getLorebook, oocDirective: oocTextA },
    );

    const squashedUserIdx = squashed.messages.findIndex(
      (m) => m.role === "user" && m.content === userRawA,
    );
    expect(squashedUserIdx).toBeGreaterThan(0);
    const preUserSys = squashed.messages[squashedUserIdx - 1];
    expect(preUserSys.role).toBe("system");
    const posLore = preUserSys.content.indexOf("Depth one lore");
    const posAuthor = preUserSys.content.indexOf(
      "Author note for Aria $& $1 $$.",
    );
    const posOoc = preUserSys.content.indexOf(
      "[OOC DIRECTOR NOTE — THIS TURN ONLY]",
    );
    expect(posLore).toBeGreaterThanOrEqual(0);
    expect(posAuthor).toBeGreaterThan(posLore);
    expect(posOoc).toBeGreaterThan(posAuthor);

    // Subcase B: Calibrated tight budget + 4000-char OOC + MIN_HISTORY_MESSAGES=2 floor + revert
    const rngB = mulberry32(9001);
    const ptB = createInitialPlaythrough("Calibrated Budget Story");
    ptB.playerCharacter.name = "AriaVale";
    const generatedMsgs: ChatMessage[] = [];
    // Mix 20 hidden + 100 visible (~160 chars each) deterministically via mulberry32(9001)
    let hiddenLeft = 20;
    let visibleLeft = 100;
    for (let i = 0; i < 120; i += 1) {
      const remaining = hiddenLeft + visibleLeft;
      const pickHidden =
        hiddenLeft > 0 && (visibleLeft === 0 || rngB() < hiddenLeft / remaining);
      if (pickHidden) {
        hiddenLeft -= 1;
        generatedMsgs.push(
          makeChatMessage(`hb_${i}`, "system", `[HIDDEN_B_${i}]`, i, {
            hidden: true,
          }),
        );
      } else {
        visibleLeft -= 1;
        const role: ChatMessage["role"] =
          visibleLeft % 2 === 0 ? "user" : "assistant";
        const jitter = Math.floor(rngB() * 11) - 5; // 155..165 (~160 chars)
        generatedMsgs.push(
          makeChatMessage(
            `vb_${i}`,
            role,
            makeFixedLengthText(`[VIS_B_${i}] `, 160 + jitter),
            i,
          ),
        );
      }
    }
    ptB.messages = generatedMsgs;

    const userInputB = {
      raw: "I look down the corridor.",
      actionText: "I look down the corridor.",
      spokenText: [],
    };
    const ooc4000Prefix = "Protect {{user}} quietly ";
    const ooc4000 =
      ooc4000Prefix + "k".repeat(4000 - ooc4000Prefix.length);
    expect(ooc4000).toHaveLength(4000);
    const expandedOoc4000 = ooc4000.replace("{{user}}", ptB.playerCharacter.name);
    const expectedOocFullContent = OOC_HEADER + expandedOoc4000;

    // Calibration clamping check at 10_240: calibration 5.5 === MAX_TOKEN_CALIBRATION (4) bit-for-bit
    const tight10kClamped = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      { contextWindow: 10_240, reserveOutputTokens: 512, calibration: 5.5 },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: ooc4000 },
    );
    const tight10kExactMax = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      {
        contextWindow: 10_240,
        reserveOutputTokens: 512,
        calibration: MAX_TOKEN_CALIBRATION,
      },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: ooc4000 },
    );
    expect(tight10kClamped.messages).toEqual(tight10kExactMax.messages);
    expect(tight10kClamped.promptUsage).toEqual(tight10kExactMax.promptUsage);

    // Tight-budget OOC eviction & unscaled metering check (under 20_480 so baseline retains history above MIN_HISTORY_MESSAGES before OOC)
    const baseline = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      { contextWindow: 20_480, reserveOutputTokens: 512, calibration: 5.5 },
      MINIMAL_PROMPT_CONFIG,
    );
    const withOoc55 = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      { contextWindow: 20_480, reserveOutputTokens: 512, calibration: 5.5 },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: ooc4000 },
    );
    const withOocMax = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      {
        contextWindow: 20_480,
        reserveOutputTokens: 512,
        calibration: MAX_TOKEN_CALIBRATION,
      },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: ooc4000 },
    );
    expect(withOoc55.messages).toEqual(withOocMax.messages);
    expect(withOoc55.promptUsage).toEqual(withOocMax.promptUsage);

    expect(withOoc55.droppedHistoryMessages).toBeGreaterThan(
      baseline.droppedHistoryMessages,
    );
    expect(withOoc55.promptUsage.breakdown.modules).toBeGreaterThan(
      baseline.promptUsage.breakdown.modules,
    );
    // Unscaled Math.ceil(chars / 4) basis (NOT multiplied by 4x calibration)
    expect(withOoc55.promptUsage.breakdown.modules).toBe(
      Math.ceil(expectedOocFullContent.length / 4),
    );

    const breakdownKeys = Object.keys(withOoc55.promptUsage.breakdown);
    expect(breakdownKeys).toHaveLength(9);
    const breakdownSum = Object.values(withOoc55.promptUsage.breakdown).reduce(
      (sum, n) => sum + n,
      0,
    );
    expect(withOoc55.promptUsage.estimated).toBe(breakdownSum);
    expect(
      withOoc55.messages.some(
        (m) =>
          m.content.includes("[OOC DIRECTOR NOTE — THIS TURN ONLY]") &&
          m.content.includes("Protect AriaVale quietly"),
      ),
    ).toBe(true);

    // Ultra-tight budget (fixedCost > usable = 0): MIN_HISTORY_MESSAGES (2) newest visible messages + OOC remain
    expect(Math.max(0, 1024 - 512 - CONTEXT_SAFETY_RESERVE)).toBe(0);
    const ultraTight = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      {
        contextWindow: 1024,
        reserveOutputTokens: 512,
        calibration: MAX_TOKEN_CALIBRATION,
      },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: ooc4000 },
    );

    const newestTwoVisible = ptB.messages
      .filter((m) => !m.hidden)
      .slice(-MIN_HISTORY_MESSAGES);
    expect(newestTwoVisible).toHaveLength(MIN_HISTORY_MESSAGES);
    for (const visibleMsg of newestTwoVisible) {
      expect(
        ultraTight.messages.some((m) => m.content === visibleMsg.content),
      ).toBe(true);
    }
    expect(
      ultraTight.messages.some((m) =>
        m.content.includes("[OOC DIRECTOR NOTE — THIS TURN ONLY]"),
      ),
    ).toBe(true);

    // Revert check: omitting oocDirective produces byte-identical messages and promptUsage to baseline
    const reverted = assembleTurnPrompt(
      userInputB,
      ptB,
      true,
      [],
      { contextWindow: 20_480, reserveOutputTokens: 512, calibration: 5.5 },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: undefined },
    );
    expect(reverted.messages).toEqual(baseline.messages);
    expect(reverted.promptUsage).toEqual(baseline.promptUsage);
  });

  it("executeTurnAndTurnRoutes_OocFallbackMeteringMax4000AndFailureZeroPollution", async () => {
    // Part 1: executeTurn with MockProvider + spy TurnProvider
    const mockProvider = new MockProvider();
    const basePt = createInitialPlaythrough("ExecuteTurn OOC Metering");

    const omittedExec = await executeTurn(
      structuredClone(basePt),
      "I listen at the door.",
      mockProvider,
      true,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    const whitespaceExec = await executeTurn(
      structuredClone(basePt),
      "I listen at the door.",
      mockProvider,
      true,
      32768,
      { oocDirective: "   \n\t  " },
      MINIMAL_PROMPT_CONFIG,
    );
    const activeOocExec = await executeTurn(
      structuredClone(basePt),
      "I listen at the door.",
      mockProvider,
      true,
      32768,
      { oocDirective: "Keep the hallway silent." },
      MINIMAL_PROMPT_CONFIG,
    );

    expect(whitespaceExec.tokenUsage).toEqual(omittedExec.tokenUsage);
    expect(activeOocExec.tokenUsage.breakdown.modules).toBeGreaterThan(
      omittedExec.tokenUsage.breakdown.modules,
    );

    const msgsSerialized = JSON.stringify(activeOocExec.state.messages);
    const snapshotsSerialized = JSON.stringify(
      activeOocExec.state.snapshots ?? {},
    );
    expect(msgsSerialized).not.toContain("Keep the hallway silent.");
    expect(msgsSerialized).not.toContain("OOC DIRECTOR NOTE");
    expect(snapshotsSerialized).not.toContain("Keep the hallway silent.");
    expect(snapshotsSerialized).not.toContain("OOC DIRECTOR NOTE");

    // Verify spy TurnProvider.generateTurn receives undefined as 11th arg for whitespace oocDirective
    const spyTarget: TurnProvider = new MockProvider();
    const generateTurnSpy = vi.spyOn(spyTarget, "generateTurn");
    await executeTurn(
      structuredClone(basePt),
      "I check the latch.",
      spyTarget,
      true,
      32768,
      { oocDirective: "   \n  " },
      MINIMAL_PROMPT_CONFIG,
    );
    expect(generateTurnSpy).toHaveBeenCalledTimes(1);
    expect(generateTurnSpy.mock.calls[0]?.[10]).toBeUndefined();

    // Part 2: Fastify turnRoutes backed by OpenAICompatibleProvider
    const root = makeTempDir();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const settingsDir = join(root, "settings");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });
    mkdirSync(settingsDir, { recursive: true });

    const fetchSpy = vi.fn<typeof fetch>();
    const manager = new ProviderManager(
      settingsDir,
      { BOBBINLOOM_MAX_RETRIES: "0" },
      fetchSpy,
    );
    const textConn = manager.createConnection({
      label: "Route OOC Text",
      kind: "text",
      baseUrl: "http://127.0.0.1:9002/v1",
      model: "ooc-route-model",
      contextWindow: 32768,
      maxTokens: 512,
    });
    manager.setActiveConnection(textConn.id);
    expect(manager.getProvider()).toBeInstanceOf(OpenAICompatibleProvider);

    const app = Fastify();
    fastifyApps.push(app);
    await app.register(turnRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      manager,
    });

    const routePt = createPlaythroughRecord(dataDir, "OOC Route Story");
    const routeBaseline = structuredClone(routePt);

    // 2a. POST /api/turn with 4000-char oocDirective -> 200 and directive appears in upstream prompt
    const maxOoc = "z".repeat(4000);
    let capturedMaxOocMessages: Array<{ role: string; content: string }> = [];
    fetchSpy.mockImplementationOnce(async (_input, init) => {
      const parsed = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        messages?: Array<{ role: string; content: string }>;
      };
      capturedMaxOocMessages = parsed.messages ?? [];
      return makeOpenAiJsonResponse(
        JSON.stringify({ narrative: "The hall echoes softly." }),
      );
    });

    const maxRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: routePt.id,
        input: "I step inside.",
        oocDirective: maxOoc,
      },
    });
    expect(maxRes.statusCode).toBe(200);
    expect(
      capturedMaxOocMessages.some((m) => m.content.includes(maxOoc)),
    ).toBe(true);

    // 2b. POST /api/turn: whitespace oocDirective produces identical upstream messages to omitted
    const captureBufferedMessages = async (
      oocDirective?: string,
    ): Promise<Array<{ role: string; content: string }>> => {
      updatePlaythroughRecord(dataDir, structuredClone(routeBaseline));
      let captured: Array<{ role: string; content: string }> = [];
      fetchSpy.mockImplementationOnce(async (_input, init) => {
        const parsed = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as {
          messages?: Array<{ role: string; content: string }>;
        };
        captured = parsed.messages ?? [];
        return makeOpenAiJsonResponse(
          JSON.stringify({ narrative: "Buffered turn complete." }),
        );
      });
      const res = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: routePt.id,
          input: "I scan the doorway.",
          ...(oocDirective !== undefined ? { oocDirective } : {}),
        },
      });
      expect(res.statusCode).toBe(200);
      return captured;
    };

    const turnOmittedMessages = await captureBufferedMessages(undefined);
    const turnWhitespaceMessages = await captureBufferedMessages("   \n\t  ");
    expect(turnWhitespaceMessages).toEqual(turnOmittedMessages);

    // 2c. POST /api/turn/stream: whitespace oocDirective produces identical upstream messages to omitted
    const captureStreamMessages = async (
      oocDirective?: string,
    ): Promise<Array<{ role: string; content: string }>> => {
      updatePlaythroughRecord(dataDir, structuredClone(routeBaseline));
      let captured: Array<{ role: string; content: string }> = [];
      fetchSpy.mockImplementationOnce(async (_input, init) => {
        const parsed = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as {
          messages?: Array<{ role: string; content: string }>;
          stream?: boolean;
        };
        expect(parsed.stream).toBe(true);
        captured = parsed.messages ?? [];
        const ssePayload = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    narrative: "Streamed turn complete.",
                  }),
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 12 },
          })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(ssePayload, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });
      const res = await app.inject({
        method: "POST",
        url: "/api/turn/stream",
        payload: {
          playthroughId: routePt.id,
          input: "I scan the doorway.",
          ...(oocDirective !== undefined ? { oocDirective } : {}),
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("event: done");
      return captured;
    };

    const streamOmittedMessages = await captureStreamMessages(undefined);
    const streamWhitespaceMessages = await captureStreamMessages("   \n\t  ");
    expect(streamWhitespaceMessages).toEqual(streamOmittedMessages);

    // 2d. POST /api/turn when upstream returns HTTP 502 with secret OOC: non-200 error & zero disk pollution
    updatePlaythroughRecord(dataDir, structuredClone(routeBaseline));
    const ptFilePath = join(dataDir, routePt.id, `${routePt.id}.json`);
    const beforeBytes = readFileSync(ptFilePath);
    expect(beforeBytes.toString("utf8")).not.toContain(
      "FAILED_TURN_OOC_SECRET",
    );

    fetchSpy.mockImplementation(
      async () => new Response("Bad Gateway", { status: 502 }),
    );
    const failRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: routePt.id,
        input: "I force the gate.",
        oocDirective: "FAILED_TURN_OOC_SECRET",
      },
    });
    expect(failRes.statusCode).not.toBe(200);
    expect(failRes.statusCode).toBeGreaterThanOrEqual(400);

    const afterBytes = readFileSync(ptFilePath);
    expect(Buffer.compare(afterBytes, beforeBytes)).toBe(0);
    expect(afterBytes.toString("utf8")).not.toContain(
      "FAILED_TURN_OOC_SECRET",
    );
  });
});
