import { describe, expect, it } from "vitest";
import { createInitialPlaythrough, parseUserInput } from "../src/engine/engine";
import { expandMacros, expandUserMacro } from "../src/engine/macros";
import type { TurnStreamEvent } from "../src/engine/turnStreamParser";
import { createTurnStreamParser } from "../src/engine/turnStreamParser";
import type {
  ChatMessage,
  LorebookEntry,
  LorebookFile,
  PromptConfig,
  RegexScript,
} from "../src/schemas";
import { extractJsonPayload } from "../src/server/provider/patchParser";
import type {
  PromptBudget,
  PromptMessage,
} from "../src/server/provider/promptBuilder";
import {
  assembleTurnPrompt,
  estimateTokens,
  MIN_HISTORY_MESSAGES,
  PROMPT_MESSAGE_OVERHEAD_TOKENS,
  selectMessagesForBudget,
} from "../src/server/provider/promptBuilder";

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function coalesceNarrativeEvents(
  events: readonly TurnStreamEvent[],
): TurnStreamEvent[] {
  const merged: TurnStreamEvent[] = [];
  for (const ev of events) {
    const prev = merged[merged.length - 1];
    if (ev.type === "narrative" && prev?.type === "narrative") {
      prev.delta += ev.delta;
    } else {
      merged.push(ev.type === "narrative" ? { ...ev } : ev);
    }
  }
  return merged;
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

function makeLorebookEntry(
  uid: number,
  overrides: Partial<LorebookEntry> = {},
): LorebookEntry {
  return {
    uid,
    key: [],
    keysecondary: [],
    content: "",
    comment: `Entry ${uid}`,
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

function buildTestLorebook(
  bookIndex: number,
  customEntries: Record<number, Partial<LorebookEntry>>,
): LorebookFile {
  const entries: Record<string, LorebookEntry> = {};
  for (let uid = 1; uid <= 20; uid += 1) {
    const defaultPos = (uid + bookIndex) % 5;
    const base: Partial<LorebookEntry> =
      uid <= 7
        ? {
            key: ["obsidian"],
            position: defaultPos,
            group: uid <= 4 ? "weather" : "faction",
            groupWeight: uid * 15 + bookIndex * 10,
            useProbability: true,
            probability: 80,
            content: `Group b${bookIndex} e${uid}.`,
          }
        : uid <= 10
          ? {
              key: ["obsidian"],
              position: defaultPos,
              useProbability: true,
              probability: 55,
              content: `Prob b${bookIndex} e${uid}.`,
            }
          : {
              key: [`dormant-b${bookIndex}-e${uid}`],
              position: defaultPos,
              useProbability: true,
              probability: 60,
              group: uid % 2 === 0 ? "archive" : "",
              groupWeight: 50,
              content: `Dormant b${bookIndex} e${uid}.`,
            };

    entries[String(uid)] = makeLorebookEntry(uid, {
      ...base,
      ...(customEntries[uid] ?? {}),
    });
  }

  return {
    name: `Lorebook ${bookIndex}`,
    scanDepth: 4,
    caseSensitive: false,
    matchWholeWords: false,
    entries,
  };
}

describe("Patch parser, turn stream parser, macros, and prompt builder hardening", () => {
  it("BUG-148: extractJsonPayload extracts prose-prefixed fenced/object JSON before global stripThinkBlocks, preserving inner <thought> tags", () => {
    const caseA =
      'Here is the scene:\n```json\n{"narrative": "She hid <thought>her fear</thought> well.", "choices": ["Wait"]}\n```';
    const caseB =
      'Here is the scene:\n{"narrative": "She wondered <thought>if he knew"}';
    const caseC =
      '<think>plan</think>\nSure, here it is:\n```json\n{"narrative": "A <thought>quiet</thought> pause."}\n```';

    expect(extractJsonPayload(caseA)).toEqual({
      narrative: "She hid <thought>her fear</thought> well.",
      choices: ["Wait"],
    });
    expect(extractJsonPayload(caseB)).toEqual({
      narrative: "She wondered <thought>if he knew",
    });
    expect(extractJsonPayload(caseC)).toEqual({
      narrative: "A <thought>quiet</thought> pause.",
    });
  });

  it("BUG-149: createTurnStreamParser pairs literal UTF-16 surrogates split across push() chunks", () => {
    // Case A: Raw UTF-16 surrogate pair split across chunks
    const parserA = createTurnStreamParser();
    const events1 = parserA.push('{"narrative":"\uD83D');
    for (const ev of events1) {
      if (ev.type === "narrative") {
        expect(hasUnpairedSurrogate(ev.delta)).toBe(false);
      }
    }
    expect(events1).toEqual([]);

    const events2 = parserA.push('\uDE00"}');
    const flushedA = parserA.flush();
    const afterPair = coalesceNarrativeEvents([...events2, ...flushedA]);
    for (const ev of afterPair) {
      if (ev.type === "narrative") {
        expect(hasUnpairedSurrogate(ev.delta)).toBe(false);
      }
    }
    expect(afterPair).toEqual([{ type: "narrative", delta: "😀" }]);

    // Case B: Lone high surrogate at EOF flushes cleanly on flush()
    const parserB = createTurnStreamParser();
    const pushedB = parserB.push('{"narrative":"hi\uD83D');
    const flushedB = parserB.flush();

    expect(pushedB).toEqual([{ type: "narrative", delta: "hi" }]);
    expect(flushedB).toEqual([{ type: "narrative", delta: "\uD83D" }]);

    const concatenatedB = [...pushedB, ...flushedB]
      .filter(
        (ev): ev is Extract<TurnStreamEvent, { type: "narrative" }> =>
          ev.type === "narrative",
      )
      .map((ev) => ev.delta)
      .join("");
    expect(concatenatedB).toBe("hi\uD83D");
  });

  it("turnStreamParser_OpenTagBufferBoundaryAnd20KbThinkStream_LinearAndBounded", () => {
    // Part A: Exact MAX_OPEN_TAG_BUFFER (96) boundary
    for (const n of [84, 85]) {
      const parser = createTurnStreamParser();
      const openPrefix = `<think a="${"x".repeat(n)}"`;
      const input = `${openPrefix}>plan</think>{"narrative":"ok"}`;
      const events: TurnStreamEvent[] = [];

      for (let i = 0; i < input.length; i += 1) {
        const step = parser.push(input[i]);
        if (i < openPrefix.length) {
          expect(step.some((ev) => ev.type === "narrative")).toBe(false);
        }
        events.push(...step);
      }
      events.push(...parser.flush());

      expect(coalesceNarrativeEvents(events)).toEqual([
        { type: "thinking" },
        { type: "narrative", delta: "ok" },
      ]);
    }

    const parser86 = createTurnStreamParser();
    const openPrefix86 = `<think a="${"x".repeat(86)}"`;
    expect(openPrefix86.length).toBe(97);
    const input86 = `${openPrefix86}>plan</think>{"narrative":"ok"}`;
    const events86: TurnStreamEvent[] = [];

    for (let i = 0; i < input86.length; i += 1) {
      const step = parser86.push(input86[i]);
      if (i < 96) {
        expect(step).toEqual([]);
      } else if (i === 96) {
        expect(step).toEqual([{ type: "narrative", delta: openPrefix86 }]);
      }
      events86.push(...step);
    }
    events86.push(...parser86.flush());

    expect(coalesceNarrativeEvents(events86)).toEqual([
      { type: "narrative", delta: input86 },
    ]);

    // Part B: 20 KB <internal_monologue> rolling-tail soak
    const parserLong = createTurnStreamParser();
    const chunk100 = `${"a < b ".repeat(16)}a < `;
    expect(chunk100.length).toBe(100);
    const tail = '</internal_monologue   >{"narrative":"after-long-think"}';

    const t0 = performance.now();
    const longEvents: TurnStreamEvent[] = [];
    longEvents.push(...parserLong.push("<internal_monologue>"));
    for (let i = 0; i < 200; i += 1) {
      const bodyStep = parserLong.push(chunk100);
      expect(bodyStep).toEqual([]);
      longEvents.push(...bodyStep);
    }
    for (let i = 0; i < tail.length; i += 3) {
      longEvents.push(...parserLong.push(tail.slice(i, i + 3)));
    }
    longEvents.push(...parserLong.flush());
    const elapsedMs = performance.now() - t0;

    expect(coalesceNarrativeEvents(longEvents)).toEqual([
      { type: "thinking" },
      { type: "narrative", delta: "after-long-think" },
    ]);
    expect(elapsedMs).toBeLessThan(500);
  });

  it("BUG-150: expandMacros and expandUserMacro treat $&, $$, and $' in character/player names literally", () => {
    const charName = "Mr. $&";
    const playerName = "Cash$$ $'";

    expect(expandMacros("{{char}} pays {{user}}.", charName, playerName)).toBe(
      "Mr. $& pays Cash$$ $'.",
    );
    expect(expandUserMacro("{{char}} greets {{user}}.", playerName)).toBe(
      "{{char}} greets Cash$$ $'.",
    );

    const state = createInitialPlaythrough(
      "Dollar Macro Test",
      {
        id: "persona_dollar",
        name: playerName,
        description: "Persona belonging to {{user}}.",
        bodyType: "average",
        appearance: "Wears a ledger pouch for {{user}}.",
        initialClothing: [],
        isDefault: true,
      },
      [
        {
          id: "tmpl_dollar",
          name: charName,
          version: 1,
          summary: "{{char}} and {{user}}.",
          startingClothing: [],
          content:
            "[Personality]\n{{char}} negotiates carefully with {{user}}.",
        },
      ],
    );
    state.characters[0].memorySummary = "{{char}} remembers {{user}}.";

    const promptConfig: PromptConfig = { modules: { turn: [] } };
    const input = parseUserInput("Inspect the ledger.");
    const assembled = assembleTurnPrompt(
      input,
      state,
      true,
      [],
      { contextWindow: 8192, reserveOutputTokens: 512 },
      promptConfig,
    );

    const fullPrompt = assembled.messages.map((m) => m.content).join("\n");
    expect(fullPrompt).toContain(charName);
    expect(fullPrompt).toContain(playerName);
    expect(fullPrompt).toContain("Mr. $& negotiates carefully with Cash$$ $'.");
    expect(fullPrompt).toContain("Persona belonging to Cash$$ $'.");
    expect(fullPrompt).toContain("Mr. $& remembers Cash$$ $'.");
    expect(fullPrompt).not.toContain("{{char}}");
    expect(fullPrompt).not.toContain("{{user}}");
  });

  it("promptBuilder_LargeHistoryBudgetFencepostAndSeededMultiLorebook_DeterministicAndConservesTokens", () => {
    // Part A: 500-message selectMessagesForBudget fencepost sweep
    const msgLen = 97;
    const scale = 1.37;
    const perMessageCost =
      estimateTokens(msgLen, scale) + PROMPT_MESSAGE_OVERHEAD_TOKENS;
    expect(perMessageCost).toBe(38);

    const messages500: Array<{ role: PromptMessage["role"]; content: string }> =
      [];
    for (let i = 0; i < 500; i += 1) {
      const prefix = `m${String(i).padStart(3, "0")}:`;
      messages500.push({
        role: i % 2 === 0 ? "user" : "assistant",
        content: prefix.padEnd(msgLen, "x"),
      });
    }

    const exact250 = selectMessagesForBudget(
      messages500,
      perMessageCost * 250,
      scale,
    );
    expect(exact250.history.length).toBe(250);
    expect(exact250.droppedMessages).toBe(250);
    expect(exact250.droppedChars).toBe(250 * msgLen);
    expect(exact250.history[0].content).toBe(messages500[250].content);
    expect(exact250.history[249].content).toBe(messages500[499].content);

    const minusOne249 = selectMessagesForBudget(
      messages500,
      perMessageCost * 250 - 1,
      scale,
    );
    expect(minusOne249.history.length).toBe(249);
    expect(minusOne249.droppedMessages).toBe(251);
    expect(minusOne249.droppedChars).toBe(251 * msgLen);
    expect(minusOne249.history[0].content).toBe(messages500[251].content);

    for (const tightBudget of [0, -500]) {
      const floorRes = selectMessagesForBudget(messages500, tightBudget, scale);
      expect(floorRes.history.length).toBe(MIN_HISTORY_MESSAGES);
      expect(floorRes.droppedMessages).toBe(498);
      expect(floorRes.droppedChars).toBe(498 * msgLen);
      expect(floorRes.history[0].content).toBe(messages500[498].content);
      expect(floorRes.history[1].content).toBe(messages500[499].content);
    }

    // Part B: 300-message multi-lorebook seeded determinism & conservation
    const state = createInitialPlaythrough(
      "Scale Lorebook Test",
      {
        id: "persona_scale",
        name: "Alden",
        description: "A cautious archivist.",
        bodyType: "lean",
        appearance: "Ink-stained cuffs.",
        initialClothing: [],
        isDefault: true,
      },
      [
        {
          id: "tmpl_scale",
          name: "Lyra",
          version: 1,
          summary: "Guild cartographer.",
          startingClothing: [],
          content: "[Personality]\nSharp-eyed and concise.",
        },
      ],
    );

    const lorebookMap = new Map<string, LorebookFile>([
      [
        "lb-1",
        buildTestLorebook(1, {
          1: {
            key: ["obsidian"],
            position: 0,
            content: "Obsidian opens starvault.",
          },
          8: {
            key: ["obsidian"],
            position: 1,
            sticky: 2,
            useProbability: false,
            content: "After-gate note.",
          },
          9: {
            key: ["obsidian"],
            position: 3,
            useProbability: false,
            content: "Before-ST note.",
          },
        }),
      ],
      [
        "lb-2",
        buildTestLorebook(2, {
          1: {
            key: ["starvault"],
            position: 2,
            depth: 2,
            cooldown: 1,
            delayUntilRecursion: true,
            content: "Starvault unlocks moonwell.",
          },
          8: {
            key: ["obsidian"],
            position: 2,
            depth: 3,
            useProbability: false,
            content: "Depth-2 note.",
          },
        }),
      ],
      [
        "lb-3",
        buildTestLorebook(3, {
          1: {
            key: ["moonwell"],
            position: 4,
            depth: 1,
            delayUntilRecursion: true,
            content: "Moonwell awaits {{user}}.",
          },
        }),
      ],
    ]);

    state.lorebookIds = ["lb-1", "lb-2", "lb-3"];
    state.authorNote = {
      enabled: true,
      depth: 2,
      content: "Keep tension steady for {{user}}.",
      role: "system",
    };

    const chatMessages: ChatMessage[] = [];
    let visibleIdx = 0;
    for (let i = 0; i < 300; i += 1) {
      const hidden = i % 5 === 0;
      if (hidden) {
        chatMessages.push({
          id: `msg_${i}`,
          role: "assistant",
          content: `hidden-note-${i}`,
          createdAt: "2026-01-01T00:00:00.000Z",
          hidden: true,
        });
      } else {
        const tag = `vis-${String(visibleIdx).padStart(3, "0")}`;
        chatMessages.push({
          id: `msg_${i}`,
          role: visibleIdx % 2 === 0 ? "user" : "assistant",
          content: `${tag} [verbose-tag:extra-context] obsidian signal.`,
          createdAt: "2026-01-01T00:00:00.000Z",
        });
        visibleIdx += 1;
      }
    }
    expect(chatMessages.length).toBe(300);
    expect(chatMessages.filter((m) => m.hidden).length).toBe(60);
    expect(chatMessages.filter((m) => !m.hidden).length).toBe(240);
    state.messages = chatMessages;

    const regexScript: RegexScript = {
      id: "rx_context_saver",
      scriptName: "Prompt-Only Context Saver",
      findRegex: "/\\[verbose-tag:[^\\]]+\\]/g",
      replaceString: "[t]",
      trimStrings: [],
      placement: [1, 2],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: 1,
      maxDepth: 120,
    };

    const promptConfig: PromptConfig = {
      modules: { turn: [] },
      regexScripts: [regexScript],
    };

    const budget: PromptBudget = {
      contextWindow: 4096,
      reserveOutputTokens: 512,
      calibration: 1.73,
    };

    const stateSnapshot = structuredClone(state);
    const configSnapshot = structuredClone(promptConfig);
    const input = parseUserInput("Check the obsidian vault.");

    const t0 = performance.now();
    const run1 = assembleTurnPrompt(
      input,
      state,
      true,
      [],
      budget,
      promptConfig,
      {
        getLorebook: (id) => lorebookMap.get(id) ?? null,
        lorebookRng: mulberry32(4242),
      },
    );
    const run2 = assembleTurnPrompt(
      input,
      state,
      true,
      [],
      budget,
      promptConfig,
      {
        getLorebook: (id) => lorebookMap.get(id) ?? null,
        lorebookRng: mulberry32(4242),
      },
    );
    const elapsedMs = performance.now() - t0;

    expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));
    expect(
      Object.keys(run1.nextLorebookTimingStates ?? {}).length,
    ).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(1000);

    const breakdownSum = (
      Object.values(run1.promptUsage.breakdown) as number[]
    ).reduce((a, b) => a + b, 0);
    expect(breakdownSum).toBe(run1.promptUsage.estimated);

    expect(run1.promptUsage.breakdown.lorebook).toBeGreaterThan(0);
    expect(run1.promptUsage.breakdown.lorebookDepth).toBeGreaterThan(0);
    expect(run1.promptUsage.breakdown.modules).toBeGreaterThan(0);

    // Every visible message is user/assistant and non-system injections are role:"system",
    // so filtering non-system messages minus the trailing current-turn user input isolates `history`.
    const chatRoleMessages = run1.messages.filter(
      (m) => m.role === "user" || m.role === "assistant",
    );
    expect(chatRoleMessages.length).toBeGreaterThanOrEqual(
      MIN_HISTORY_MESSAGES + 1,
    );
    expect(chatRoleMessages[chatRoleMessages.length - 1]).toEqual({
      role: "user",
      content: input.raw,
    });

    const keptHistory = chatRoleMessages.slice(0, -1);
    const keptHistoryChars = keptHistory.reduce(
      (sum, m) => sum + m.content.length,
      0,
    );

    // Depths 1..120 had `[verbose-tag:extra-context]` (27 chars) shortened to `[t]` (3 chars);
    // depths 121..240 remained untransformed (52 chars).
    const expectedTransformedVisibleChars = 120 * 28 + 120 * 52;
    expect(run1.droppedHistoryMessages).toBeGreaterThan(0);
    expect(keptHistory.length + run1.droppedHistoryMessages).toBe(240);
    expect(keptHistoryChars + run1.droppedHistoryChars).toBe(
      expectedTransformedVisibleChars,
    );
    expect(estimateTokens(keptHistoryChars)).toBe(
      run1.promptUsage.breakdown.chatHistory,
    );
    for (const msg of keptHistory) {
      expect(msg.content).toContain("[t]");
      expect(msg.content).not.toContain("[verbose-tag:");
    }

    expect(state).toEqual(stateSnapshot);
    expect(promptConfig).toEqual(configSnapshot);
  });
});
