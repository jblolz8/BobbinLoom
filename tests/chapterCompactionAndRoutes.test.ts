import Fastify, { type FastifyInstance } from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupEventsByChapter } from "../src/client/engine/journalEvents";
import {
  VERBATIM_CHAPTER_LIMIT,
  chapterSummaryIsStale,
  metaSummaryIsStale,
  pendingCompactionChapters,
  reconcileChaptersAfterTruncation,
} from "../src/engine/chapterLifecycle";
import { parseUserInput, takeTurnSnapshot } from "../src/engine/engine";
import type {
  Chapter,
  ChapterMetaSummary,
  ChatMessage,
  MemoryEvent,
  Playthrough,
  PromptConfig,
  TurnSnapshot,
} from "../src/schemas";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import type {
  ChapterCompactionInput,
  ProviderTurn,
  TurnProvider,
} from "../src/server/provider";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import type { ProviderManager } from "../src/server/providerManager";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  closeChapterAction,
  recompactMetaSummaryAction,
  resummarizeChapterAction,
  updateChapterAction,
  updateMetaSummaryAction,
} from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  editChatMessage,
  executeTurn,
  revertAction,
  truncateChat,
} from "../src/server/turnActions";

const EMPTY_PROMPT_CONFIG: PromptConfig = { modules: { turn: [] } };
const DEFAULT_BUDGET = { contextWindow: 65536, reserveOutputTokens: 1200 };

const tempDirs: string[] = [];
const openApps: FastifyInstance[] = [];

function makeTempDir(prefix = "bobbinloom-compaction-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.useRealTimers();
  while (openApps.length) {
    const app = openApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStubProvider(
  overrides: Partial<TurnProvider> = {},
): TurnProvider {
  return {
    async generateTurn(): Promise<ProviderTurn> {
      return { turn: { narrative: "Stub narrative." } };
    },
    async generateScenarioSeed() {
      throw new Error("not used");
    },
    async summarizeChapter() {
      return {
        name: "Stub Chapter",
        shortDescription: "Stub short",
        fullSummary: "Stub full summary.",
      };
    },
    async compactStorySoFar() {
      return { summary: "Stub compacted story." };
    },
    async embedTexts() {
      return [];
    },
    async generateCharacterSheet() {
      throw new Error("not used");
    },
    async refineCharacterSheet() {
      throw new Error("not used");
    },
    async reformatCharacterSheet() {
      throw new Error("not used");
    },
    async suggestCharacterTags() {
      return [];
    },
    async brainstormCharacter() {
      throw new Error("not used");
    },
    ...overrides,
  };
}

function makeTestProviderConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test_openai",
    label: "Test OpenAI",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "test-model",
    temperature: 0.7,
    maxTokens: 1000,
    contextWindow: 32768,
    maxRetries: 1,
    timeoutMs: 30_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeChapter(
  id: string,
  start: number,
  end: number,
  createdAt: string,
  overrides: Partial<Chapter> = {},
): Chapter {
  return {
    id,
    name: `Chapter ${id}`,
    shortDescription: `Short ${id}`,
    fullSummary: `Full summary for ${id}`,
    turnRange: { start, end },
    messageIds: [],
    memoryEventIds: [],
    createdAt,
    ...overrides,
  };
}

function makeEvent(
  pt: Pick<Playthrough, "id" | "branchId">,
  id: string,
  turn: number,
  importance: number,
  chapterId?: string,
): MemoryEvent {
  return {
    id,
    playthroughId: pt.id,
    branchId: pt.branchId,
    turn,
    type: "milestone",
    summary: `Event ${id} at turn ${turn}`,
    importance,
    tags: ["Test"],
    ...(chapterId ? { chapterId } : {}),
    createdAt: `2026-01-01T00:${String(turn).padStart(2, "0")}:00.000Z`,
  };
}

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  turn: number,
  createdAt: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role,
    content,
    turn,
    createdAt,
    ...overrides,
  };
}

function promptJoinedText(
  assembled: ReturnType<typeof assembleTurnPrompt>,
): string {
  return assembled.messages.map((m) => m.content).join("\n\n");
}

function extractRecentChaptersBlock(promptText: string): string {
  const marker = "RECENT CHAPTERS:\n";
  const start = promptText.indexOf(marker);
  if (start === -1) return "";
  const afterStart = start + marker.length;
  const end = promptText.indexOf("\n\nCURRENT STATE", afterStart);
  return promptText.slice(afterStart, end === -1 ? undefined : end);
}

describe("chapter compaction, lifecycle, routes, and provider boundaries", () => {
  it("10-chapter rolling compaction soak with Ch 6 failure recovery keeps prompt bounded and event groups disjoint", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let clockMs = Date.parse("2026-06-01T00:00:00.000Z");
    const tick = (ms = 1000) => {
      clockMs += ms;
      vi.setSystemTime(clockMs);
    };
    vi.setSystemTime(clockMs);

    const dir = makeTempDir();
    let pt = createPlaythroughRecord(dir, "Ten Chapter Soak");
    let eventCounter = 0;
    let compactionCalls = 0;

    const soakProvider = makeStubProvider({
      async generateTurn(input): Promise<ProviderTurn> {
        tick(500);
        const isOpening = input.raw.startsWith("A new chapter begins.");
        eventCounter += 1;
        const milestoneId = eventCounter;
        eventCounter += 1;
        const routineIdA = eventCounter;
        eventCounter += 1;
        const routineIdB = eventCounter;

        return {
          turn: {
            narrative: isOpening
              ? "A new chapter dawns across the city."
              : `Turn narrative for "${input.raw}".`,
            statePatch: {
              memoryEvents: [
                {
                  type: "milestone",
                  summary: `Key beat #${milestoneId}`,
                  importance: 4,
                  tags: ["Soak", "KeyBeat"],
                },
                {
                  type: "action",
                  summary: `Routine beat #${routineIdA}`,
                  importance: 2,
                  tags: ["Soak"],
                },
                {
                  type: "dialogue",
                  summary: `Routine beat #${routineIdB}`,
                  importance: 2,
                  tags: ["Soak"],
                },
              ],
            },
          },
        };
      },
      async compactStorySoFar(input: ChapterCompactionInput) {
        compactionCalls += 1;
        // Fail compaction on Ch 6 close (2nd LLM compaction call: Ch 4 seeds with 0 calls,
        // Ch 5 is call #1, Ch 6 is call #2).
        if (compactionCalls === 2) {
          throw new Error("Simulated Ch 6 compaction outage");
        }
        const names = input.chapterTranscriptions.map((c) => c.name).join(", ");
        return {
          summary: `Compacted (${names}) | prior=${input.priorSummary ? "yes" : "none"} | events=${input.importantEvents.length}`,
        };
      },
    });

    let ch6State: Playthrough | null = null;

    for (let chapterNum = 1; chapterNum <= 10; chapterNum += 1) {
      for (let t = 1; t <= 3; t += 1) {
        tick(1000);
        const turnResult = await executeTurn(
          pt,
          `Chapter ${chapterNum} turn ${t}`,
          soakProvider,
          false,
        );
        pt = turnResult.state;
        updatePlaythroughRecord(dir, pt);
      }

      tick(1000);
      const closeRes = await closeChapterAction(
        dir,
        pt.id,
        {
          name: `Chapter ${chapterNum}`,
          shortDescription: `Short ${chapterNum}`,
          fullSummary: `Full summary for Chapter ${chapterNum}.`,
        },
        soakProvider,
        false,
      );
      expect(closeRes.ok).toBe(true);
      if (!closeRes.ok) return;
      pt = closeRes.state;

      if (chapterNum === 6) {
        ch6State = structuredClone(pt);
      }
    }

    expect(ch6State).not.toBeNull();
    if (!ch6State) return;

    // On Ch 6 failure: close succeeded, Ch 3 (the overflow chapter) stayed out of meta.chapterIds,
    // and assembleTurnPrompt still renders ALL 4 uncompacted chapters under RECENT CHAPTERS (BUG-019).
    expect(ch6State.chapters).toHaveLength(6);
    expect(ch6State.storyMetaSummaries).toHaveLength(1);
    const ch3Id = ch6State.chapters[2].id;
    expect(ch6State.storyMetaSummaries[0].chapterIds).toEqual([
      ch6State.chapters[0].id,
      ch6State.chapters[1].id,
    ]);
    expect(ch6State.storyMetaSummaries[0].chapterIds).not.toContain(ch3Id);

    const ch6Prompt = promptJoinedText(
      assembleTurnPrompt(
        parseUserInput("What happened recently?"),
        ch6State,
        false,
        [],
        DEFAULT_BUDGET,
        EMPTY_PROMPT_CONFIG,
      ),
    );
    expect(ch6Prompt).toContain("EARLIER STORY:\n");
    const ch6RecentBlock = extractRecentChaptersBlock(ch6Prompt);
    for (const num of [3, 4, 5, 6]) {
      expect(ch6RecentBlock).toContain(`Chapter: Chapter ${num} —`);
    }
    expect(ch6RecentBlock).not.toContain("Chapter: Chapter 1 —");
    expect(ch6RecentBlock).not.toContain("Chapter: Chapter 2 —");

    // After Ch 7 recovery through Ch 10: memory rotation occurred, meta holds Ch 1..Ch 7,
    // and prompt renders EARLIER STORY + exactly 3 RECENT CHAPTERS (Ch 8, Ch 9, Ch 10).
    expect(pt.chapters).toHaveLength(10);
    expect(pt.memoryLayers?.compressed.length ?? 0).toBeGreaterThan(0);
    expect(pt.storyMetaSummaries).toHaveLength(1);
    expect(pt.storyMetaSummaries[0].chapterIds).toEqual(
      pt.chapters.slice(0, 7).map((c) => c.id),
    );

    const ch10Prompt = promptJoinedText(
      assembleTurnPrompt(
        parseUserInput("Proceed onward."),
        pt,
        false,
        [],
        DEFAULT_BUDGET,
        EMPTY_PROMPT_CONFIG,
      ),
    );
    expect(ch10Prompt).toContain("EARLIER STORY:\n");
    const ch10RecentBlock = extractRecentChaptersBlock(ch10Prompt);
    const renderedRecentTitles = ch10RecentBlock
      .split("\n\n")
      .filter((line) => line.startsWith("Chapter: "));
    expect(renderedRecentTitles).toHaveLength(VERBATIM_CHAPTER_LIMIT);
    for (const num of [8, 9, 10]) {
      expect(ch10RecentBlock).toContain(`Chapter: Chapter ${num} —`);
    }
    for (const num of [1, 2, 3, 4, 5, 6, 7]) {
      expect(ch10RecentBlock).not.toContain(`Chapter: Chapter ${num} —`);
    }

    // Event log grouping yields disjoint buckets with no duplicate event IDs.
    const groups = groupEventsByChapter(pt);
    const seenEventIds = new Set<string>();
    const totalEventsAcrossGroups = groups.reduce(
      (sum, g) => sum + g.events.length,
      0,
    );
    for (const group of groups) {
      for (const evt of group.events) {
        expect(seenEventIds.has(evt.id)).toBe(false);
        seenEventIds.add(evt.id);
      }
    }
    expect(seenEventIds.size).toBe(totalEventsAcrossGroups);
    expect(groups.some((g) => g.chapterId === null)).toBe(true);
    expect(groups.some((g) => g.chapterId === "compacted")).toBe(true);
    const uncompactedGroupIds = groups
      .filter((g) => g.chapterId !== null && g.chapterId !== "compacted")
      .map((g) => g.chapterId as string);
    for (const chId of uncompactedGroupIds) {
      expect(pt.storyMetaSummaries[0].chapterIds).not.toContain(chId);
    }
  });

  it("pendingCompactionChapters and reconcileChaptersAfterTruncation partial-meta shrinkage and empty boundaries", () => {
    const dir = makeTempDir();
    const pt = createPlaythroughRecord(dir, "Boundary Lifecycle");

    const ch1 = makeChapter("ch_1", 1, 3, "2026-01-01T00:00:00.000Z", {
      messageIds: ["m_1"],
      fullSummary: "Chapter 1 canonical summary",
    });
    const ch2 = makeChapter("ch_2", 4, 6, "2026-01-02T00:00:00.000Z", {
      messageIds: ["m_2"],
      fullSummary: "Chapter 2 canonical summary",
    });
    const ch3 = makeChapter("ch_3", 7, 9, "2026-01-03T00:00:00.000Z", {
      messageIds: ["m_3"],
      fullSummary: "Chapter 3 canonical summary",
    });
    const ch4 = makeChapter("ch_4", 10, 12, "2026-01-04T00:00:00.000Z", {
      messageIds: ["m_4"],
      fullSummary: "Chapter 4 canonical summary",
    });

    // pendingCompactionChapters boundary cases (including out-of-order input sorting by createdAt)
    expect(pendingCompactionChapters([ch1, ch2, ch3], [])).toEqual([]);
    expect(
      pendingCompactionChapters([ch3, ch1, ch4, ch2], []).map((c) => c.id),
    ).toEqual(["ch_1"]);

    const singleMeta: ChapterMetaSummary[] = [
      {
        id: "mch_1",
        chapterIds: ["ch_1"],
        turnRange: { start: 1, end: 3 },
        summary: ch1.fullSummary,
        createdAt: "2026-01-05T00:00:00.000Z",
        updatedAt: "2026-01-05T00:00:00.000Z",
      },
    ];
    expect(
      pendingCompactionChapters([ch4, ch2, ch3, ch1], singleMeta, 0).map(
        (c) => c.id,
      ),
    ).toEqual(["ch_2", "ch_3", "ch_4"]);

    // reconcileChaptersAfterTruncation: drop 1 of 3 folded chapters (ch_3)
    pt.chapters = [ch1, ch2, ch3];
    pt.storyMetaSummaries = [
      {
        id: "mch_fold3",
        chapterIds: ["ch_1", "ch_2", "ch_3"],
        turnRange: { start: 1, end: 9 },
        summary: "Merged summary of 1, 2, 3",
        createdAt: "2026-01-04T00:00:00.000Z",
        updatedAt: "2026-01-04T00:00:00.000Z",
      },
    ];
    pt.currentChapterStartedAtTurn = 10;
    pt.messages = [
      makeMessage("m_1", "assistant", "one", 2, "2026-01-01T00:00:00.000Z", {
        chapterId: "ch_1",
        hidden: true,
      }),
      makeMessage("m_2", "assistant", "two", 5, "2026-01-02T00:00:00.000Z", {
        chapterId: "ch_2",
        hidden: true,
      }),
      // m_3 omitted to simulate truncation removing ch_3
    ];
    pt.memoryEvents = [
      makeEvent(pt, "ev_keep_ch1", 2, 4, "ch_1"),
      makeEvent(pt, "ev_live_ch3", 8, 3, "ch_3"),
    ];
    pt.memoryLayers = {
      recent: [makeEvent(pt, "ev_recent_ch3", 7, 2, "ch_3")],
      compressed: [makeEvent(pt, "ev_comp_ch3", 9, 4, "ch_3")],
    };

    reconcileChaptersAfterTruncation(pt);

    expect(pt.chapters.map((c) => c.id)).toEqual(["ch_1", "ch_2"]);
    expect(pt.storyMetaSummaries).toHaveLength(1);
    expect(pt.storyMetaSummaries[0].chapterIds).toEqual(["ch_1", "ch_2"]);
    expect(pt.storyMetaSummaries[0].turnRange).toEqual({ start: 1, end: 6 });
    expect(pt.storyMetaSummaries[0].updatedAt).toBe("");
    expect(metaSummaryIsStale(pt.storyMetaSummaries[0], pt.chapters)).toBe(
      true,
    );
    expect(pt.currentChapterStartedAtTurn).toBe(7);

    // Orphaned chapterId untagged across all 3 memory layers; surviving chapterId kept
    expect(
      pt.memoryEvents.find((e) => e.id === "ev_keep_ch1")?.chapterId,
    ).toBe("ch_1");
    expect(
      pt.memoryEvents.find((e) => e.id === "ev_live_ch3")?.chapterId,
    ).toBeUndefined();
    expect(pt.memoryLayers.recent[0].chapterId).toBeUndefined();
    expect(pt.memoryLayers.compressed[0].chapterId).toBeUndefined();

    // Drop down to 1 surviving folded chapter -> resets summary to sole chapter's fullSummary
    pt.messages = pt.messages.filter((m) => m.id !== "m_2");
    reconcileChaptersAfterTruncation(pt);

    expect(pt.chapters.map((c) => c.id)).toEqual(["ch_1"]);
    expect(pt.storyMetaSummaries).toHaveLength(1);
    expect(pt.storyMetaSummaries[0].chapterIds).toEqual(["ch_1"]);
    expect(pt.storyMetaSummaries[0].turnRange).toEqual({ start: 1, end: 3 });
    expect(pt.storyMetaSummaries[0].summary).toBe(ch1.fullSummary);
    expect(pt.storyMetaSummaries[0].updatedAt).toBe(ch1.createdAt);
    expect(metaSummaryIsStale(pt.storyMetaSummaries[0], pt.chapters)).toBe(
      false,
    );
    expect(pt.currentChapterStartedAtTurn).toBe(4);

    // Drop all remaining chapters -> removes storyMetaSummaries and resets currentChapterStartedAtTurn: 1
    pt.messages = [];
    reconcileChaptersAfterTruncation(pt);

    expect(pt.chapters).toEqual([]);
    expect(pt.storyMetaSummaries).toEqual([]);
    expect(pt.currentChapterStartedAtTurn).toBe(1);
    expect(
      pt.memoryEvents.find((e) => e.id === "ev_keep_ch1")?.chapterId,
    ).toBeUndefined();
  });

  it("Fastify chapter and meta routes with fake timers synchronize staleness, clean recompact (priorSummary: null), compressed important events, and prompt assembly", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let clockMs = Date.parse("2026-05-01T10:00:00.000Z");
    const advanceSeconds = (seconds: number) => {
      clockMs += seconds * 1000;
      vi.setSystemTime(clockMs);
    };
    vi.setSystemTime(clockMs);

    const rootDir = makeTempDir();
    const dataDir = join(rootDir, "playthroughs");
    const imagesDir = join(rootDir, "images");

    const pt = createPlaythroughRecord(dataDir, "Routes & Staleness");
    const t0 = new Date(clockMs).toISOString();

    const ch1 = makeChapter("ch_1", 1, 2, t0, {
      messageIds: ["msg_ch1_u", "msg_ch1_a"],
      memoryEventIds: ["evt_comp_ch1"],
      fullSummary: "Original Ch 1 summary",
    });
    const ch2 = makeChapter("ch_2", 3, 4, t0, {
      messageIds: ["msg_ch2_u", "msg_ch2_a"],
      fullSummary: "Original Ch 2 summary",
    });
    const ch3 = makeChapter("ch_3", 5, 6, t0, {
      messageIds: ["msg_ch3_u", "msg_ch3_a"],
      fullSummary: "Original Ch 3 summary",
    });
    const ch4 = makeChapter("ch_4", 7, 8, t0, {
      messageIds: ["msg_ch4_u", "msg_ch4_a"],
      fullSummary: "Recent Ch 4 summary",
    });
    const ch5 = makeChapter("ch_5", 9, 10, t0, {
      messageIds: ["msg_ch5_u", "msg_ch5_a"],
      fullSummary: "Recent Ch 5 summary",
    });
    const ch6 = makeChapter("ch_6", 11, 12, t0, {
      messageIds: ["msg_ch6_u", "msg_ch6_a"],
      fullSummary: "Recent Ch 6 summary",
    });

    pt.turn = 12;
    pt.chapters = [ch1, ch2, ch3, ch4, ch5, ch6];
    pt.currentChapterStartedAtTurn = 13;
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1", "ch_2", "ch_3"],
        turnRange: { start: 1, end: 6 },
        summary: "Initial folded summary of Ch 1-3",
        createdAt: t0,
        updatedAt: t0,
      },
    ];
    pt.messages = [
      makeMessage("msg_ch1_u", "user", "ch1 u", 1, t0, {
        chapterId: "ch_1",
        hidden: true,
      }),
      makeMessage("msg_ch1_a", "assistant", "ch1 a", 2, t0, {
        chapterId: "ch_1",
        hidden: true,
      }),
      makeMessage("msg_ch2_u", "user", "ch2 u", 3, t0, {
        chapterId: "ch_2",
        hidden: true,
      }),
      makeMessage("msg_ch2_a", "assistant", "ch2 a", 4, t0, {
        chapterId: "ch_2",
        hidden: true,
      }),
      makeMessage("msg_ch3_u", "user", "ch3 u", 5, t0, {
        chapterId: "ch_3",
        hidden: true,
      }),
      makeMessage("msg_ch3_a", "assistant", "ch3 a", 6, t0, {
        chapterId: "ch_3",
        hidden: true,
      }),
      makeMessage("msg_ch4_u", "user", "ch4 u", 7, t0, {
        chapterId: "ch_4",
        hidden: true,
      }),
      makeMessage("msg_ch4_a", "assistant", "ch4 a", 8, t0, {
        chapterId: "ch_4",
        hidden: true,
      }),
      makeMessage("msg_ch5_u", "user", "ch5 u", 9, t0, {
        chapterId: "ch_5",
        hidden: true,
      }),
      makeMessage("msg_ch5_a", "assistant", "ch5 a", 10, t0, {
        chapterId: "ch_5",
        hidden: true,
      }),
      makeMessage("msg_ch6_u", "user", "ch6 u", 11, t0, {
        chapterId: "ch_6",
        hidden: true,
      }),
      makeMessage("msg_ch6_a", "assistant", "ch6 a", 12, t0, {
        chapterId: "ch_6",
        hidden: true,
      }),
    ];
    pt.snapshots = {};
    pt.memoryEvents = [];
    pt.memoryLayers = {
      recent: [],
      compressed: [
        makeEvent(pt, "evt_comp_ch1", 2, 4, "ch_1"),
        makeEvent(pt, "evt_comp_ch1_minor", 1, 2, "ch_1"),
      ],
    };
    updatePlaythroughRecord(dataDir, pt);

    const compactionInputs: ChapterCompactionInput[] = [];
    let capturedResummarizeTranscript = "";
    const stubProvider = makeStubProvider({
      async summarizeChapter(transcript) {
        capturedResummarizeTranscript = transcript;
        return {
          name: "Ch 1 Resummarized",
          shortDescription: "Ch 1 updated short",
          fullSummary: "Ch 1 updated full summary",
        };
      },
      async compactStorySoFar(input) {
        compactionInputs.push(input);
        const names = input.chapterTranscriptions.map((c) => c.name).join(" + ");
        return { summary: `Recompacted Clean: ${names}` };
      },
    });
    const stubManager = {
      chapterTextProviderId: () => null,
      getProvider: () => stubProvider,
      getContextWindow: () => 65536,
      getMaxTokens: () => 1200,
    };

    const app = Fastify();
    openApps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      manager: stubManager as unknown as ProviderManager,
    });
    await app.ready();

    // 1. Edit a message inside ch_1 -> chapterSummaryIsStale === true
    advanceSeconds(10);
    const editRes = editChatMessage(
      dataDir,
      pt.id,
      "msg_ch1_a",
      "Edited Ch 1 message content",
    );
    expect(editRes.ok).toBe(true);
    if (!editRes.ok) return;
    expect(
      chapterSummaryIsStale(editRes.state.chapters[0], editRes.state.messages),
    ).toBe(true);

    // 2. Resummarize ch_1 via Fastify route -> chapterSummaryIsStale === false, metaSummaryIsStale === true
    advanceSeconds(10);
    const resummarizeRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/chapters/ch_1/resummarize`,
    });
    expect(resummarizeRes.statusCode).toBe(200);
    expect(capturedResummarizeTranscript).toContain("Edited Ch 1 message content");
    const afterResummarize = resummarizeRes.json() as Playthrough;
    expect(
      chapterSummaryIsStale(
        afterResummarize.chapters[0],
        afterResummarize.messages,
      ),
    ).toBe(false);
    expect(
      metaSummaryIsStale(
        afterResummarize.storyMetaSummaries[0],
        afterResummarize.chapters,
      ),
    ).toBe(true);

    // 3. Recompact meta-summary -> priorSummary: null, includes memoryLayers.compressed important event, metaSummaryIsStale === false
    advanceSeconds(10);
    const recompactRes1 = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/meta-summary/recompact`,
    });
    expect(recompactRes1.statusCode).toBe(200);
    const afterRecompact1 = recompactRes1.json() as Playthrough;
    expect(compactionInputs).toHaveLength(1);
    expect(compactionInputs[0].priorSummary).toBeNull();
    expect(compactionInputs[0].importantEvents.map((e) => e.summary)).toContain(
      "Event evt_comp_ch1 at turn 2",
    );
    expect(
      compactionInputs[0].importantEvents.map((e) => e.summary),
    ).not.toContain("Event evt_comp_ch1_minor at turn 1");
    expect(
      metaSummaryIsStale(
        afterRecompact1.storyMetaSummaries[0],
        afterRecompact1.chapters,
      ),
    ).toBe(false);

    // 4. PUT chapter ch_2 -> metaSummaryIsStale === true
    advanceSeconds(10);
    const putChapterRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/chapters/ch_2`,
      payload: { fullSummary: "Hand-edited Ch 2 full summary" },
    });
    expect(putChapterRes.statusCode).toBe(200);
    const afterPutChapter = putChapterRes.json() as Playthrough;
    expect(
      metaSummaryIsStale(
        afterPutChapter.storyMetaSummaries[0],
        afterPutChapter.chapters,
      ),
    ).toBe(true);

    // 5. PUT meta-summary -> metaSummaryIsStale === false, assembleTurnPrompt shows updated EARLIER STORY & RECENT CHAPTERS
    advanceSeconds(10);
    const putMetaRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/meta-summary`,
      payload: { summary: "Hand-edited Earlier Story prose" },
    });
    expect(putMetaRes.statusCode).toBe(200);
    const afterPutMeta = putMetaRes.json() as Playthrough;
    expect(
      metaSummaryIsStale(
        afterPutMeta.storyMetaSummaries[0],
        afterPutMeta.chapters,
      ),
    ).toBe(false);

    const promptBeforeTruncate = promptJoinedText(
      assembleTurnPrompt(
        parseUserInput("Check context"),
        afterPutMeta,
        false,
        [],
        DEFAULT_BUDGET,
        EMPTY_PROMPT_CONFIG,
      ),
    );
    expect(promptBeforeTruncate).toContain(
      "EARLIER STORY:\nHand-edited Earlier Story prose",
    );
    const recentBeforeTruncate = extractRecentChaptersBlock(
      promptBeforeTruncate,
    );
    expect(recentBeforeTruncate).toContain("Recent Ch 4 summary");
    expect(recentBeforeTruncate).toContain("Recent Ch 5 summary");
    expect(recentBeforeTruncate).toContain("Recent Ch 6 summary");

    // 6. Snapshot-less truncateChat shrinking 3 folded chapters -> 2: updatedAt === "" & metaSummaryIsStale === true
    advanceSeconds(10);
    const truncRes = truncateChat(dataDir, pt.id, "msg_ch3_u", imagesDir);
    expect(truncRes.ok).toBe(true);
    if (!truncRes.ok) return;
    expect(truncRes.state.storyMetaSummaries).toHaveLength(1);
    expect(truncRes.state.storyMetaSummaries[0].chapterIds).toEqual([
      "ch_1",
      "ch_2",
    ]);
    expect(truncRes.state.storyMetaSummaries[0].updatedAt).toBe("");
    expect(
      metaSummaryIsStale(
        truncRes.state.storyMetaSummaries[0],
        truncRes.state.chapters,
      ),
    ).toBe(true);

    // Add a fresh Ch 3 after truncation so final prompt has both updated EARLIER STORY and RECENT CHAPTERS
    advanceSeconds(10);
    let rebuilt = getPlaythroughRecord(dataDir, pt.id)!;
    for (let i = 1; i <= 6; i += 1) {
      advanceSeconds(1);
      rebuilt.turn += 1;
      rebuilt.messages.push(
        makeMessage(
          `msg_new_${i}`,
          i % 2 === 1 ? "user" : "assistant",
          `New chapter line ${i}`,
          rebuilt.turn,
          new Date(clockMs).toISOString(),
        ),
      );
    }
    updatePlaythroughRecord(dataDir, rebuilt);
    advanceSeconds(5);
    const closeNewCh = await closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter 3 Rebuilt",
        shortDescription: "Rebuilt short",
        fullSummary: "Rebuilt recent chapter summary.",
      },
      stubProvider,
      false,
    );
    expect(closeNewCh.ok).toBe(true);

    // 7. Final recompact -> metaSummaryIsStale === false, assembleTurnPrompt reflects updated EARLIER STORY & RECENT CHAPTERS
    advanceSeconds(10);
    const finalRecompactRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/meta-summary/recompact`,
    });
    expect(finalRecompactRes.statusCode).toBe(200);
    const finalState = finalRecompactRes.json() as Playthrough;
    expect(compactionInputs).toHaveLength(2);
    expect(compactionInputs[1].priorSummary).toBeNull();
    expect(
      metaSummaryIsStale(finalState.storyMetaSummaries[0], finalState.chapters),
    ).toBe(false);

    const finalPrompt = promptJoinedText(
      assembleTurnPrompt(
        parseUserInput("Continue story"),
        finalState,
        false,
        [],
        DEFAULT_BUDGET,
        EMPTY_PROMPT_CONFIG,
      ),
    );
    expect(finalPrompt).toContain(
      "EARLIER STORY:\nRecompacted Clean: Ch 1 Resummarized + Chapter ch_2",
    );
    expect(extractRecentChaptersBlock(finalPrompt)).toContain(
      "Chapter: Chapter 3 Rebuilt — Rebuilt recent chapter summary.",
    );
  });

  it("concurrent turn and revert during in-flight resummarizeChapterAction and recompactMetaSummaryAction", async () => {
    // (A) Suspend resummarizeChapterAction on ch_1, advance Turn 8 via executeTurn + updatePlaythroughRecord, resolve -> both preserved
    {
      const dir = makeTempDir();
      const pt = createPlaythroughRecord(dir, "Concurrent Turn A");
      pt.turn = 7;
      pt.currentChapterStartedAtTurn = 5;
      pt.chapters = [
        makeChapter("ch_1", 1, 4, "2026-01-01T00:00:00.000Z", {
          messageIds: ["msg_1_u", "msg_1_a"],
          fullSummary: "Initial ch_1 summary",
        }),
      ];
      pt.messages = [
        makeMessage(
          "msg_1_u",
          "user",
          "Ch 1 user",
          1,
          "2026-01-01T00:00:00.000Z",
          { chapterId: "ch_1", hidden: true },
        ),
        makeMessage(
          "msg_1_a",
          "assistant",
          "Ch 1 assistant",
          2,
          "2026-01-01T00:00:01.000Z",
          { chapterId: "ch_1", hidden: true },
        ),
        makeMessage(
          "msg_7_u",
          "user",
          "Turn 7 user",
          7,
          "2026-01-02T00:00:00.000Z",
        ),
        makeMessage(
          "msg_7_a",
          "assistant",
          "Turn 7 assistant",
          7,
          "2026-01-02T00:00:01.000Z",
        ),
      ];
      updatePlaythroughRecord(dir, pt);

      const started = createDeferred<void>();
      const deferredSummary = createDeferred<{
        name: string;
        shortDescription: string;
        fullSummary: string;
      }>();
      const slowProvider = makeStubProvider({
        async summarizeChapter() {
          started.resolve();
          return deferredSummary.promise;
        },
      });
      const fastTurnProvider = makeStubProvider({
        async generateTurn() {
          return { turn: { narrative: "Turn 8 arrived safely." } };
        },
      });

      const inFlight = resummarizeChapterAction(
        dir,
        pt.id,
        "ch_1",
        slowProvider,
      );
      await started.promise;

      const latest = getPlaythroughRecord(dir, pt.id)!;
      const turn8 = await executeTurn(
        latest,
        "Advance to Turn 8",
        fastTurnProvider,
        false,
      );
      updatePlaythroughRecord(dir, turn8.state);

      deferredSummary.resolve({
        name: "Ch 1 Updated",
        shortDescription: "Updated short",
        fullSummary: "Updated Ch 1 prose",
      });
      const outcome = await inFlight;
      expect(outcome.ok).toBe(true);

      const persisted = getPlaythroughRecord(dir, pt.id)!;
      expect(persisted.turn).toBe(8);
      expect(
        persisted.messages.some((m) => m.content === "Turn 8 arrived safely."),
      ).toBe(true);
      expect(persisted.chapters[0].name).toBe("Ch 1 Updated");
      expect(persisted.chapters[0].fullSummary).toBe("Updated Ch 1 prose");
    }

    // (B) Suspend resummarizeChapterAction on ch_2, run revertAction dropping ch_2, resolve -> { ok: false, status: 404 } without resurrecting ch_2
    {
      const dir = makeTempDir();
      const pt = buildTwoChapterRevertFixture(dir, "Concurrent Revert B");

      const started = createDeferred<void>();
      const deferredSummary = createDeferred<{
        name: string;
        shortDescription: string;
        fullSummary: string;
      }>();
      const slowProvider = makeStubProvider({
        async summarizeChapter() {
          started.resolve();
          return deferredSummary.promise;
        },
      });

      const inFlight = resummarizeChapterAction(
        dir,
        pt.id,
        "ch_2",
        slowProvider,
      );
      await started.promise;

      const rev = revertAction(dir, pt.id, {
        kind: "chapter",
        chapterId: "ch_2",
      });
      expect(rev.ok).toBe(true);

      deferredSummary.resolve({
        name: "Zombie Ch 2",
        shortDescription: "Should not persist",
        fullSummary: "Should not resurrect ch_2",
      });
      const outcome = await inFlight;
      expect(outcome).toEqual({
        ok: false,
        status: 404,
        error: "Chapter not found",
      });

      const persisted = getPlaythroughRecord(dir, pt.id)!;
      expect(persisted.chapters.map((c) => c.id)).toEqual(["ch_1"]);
    }
  });

  it("BUG-023: recompactMetaSummaryAction does not resurrect a concurrently reverted chapter or overwrite narrowed meta-summary", async () => {
    const dir = makeTempDir();
    const pt = buildTwoChapterRevertFixture(dir, "Concurrent Recompact C");

    const started = createDeferred<void>();
    const deferredCompact = createDeferred<{ summary: string }>();
    const slowProvider = makeStubProvider({
      async compactStorySoFar() {
        started.resolve();
        return deferredCompact.promise;
      },
    });

    const inFlight = recompactMetaSummaryAction(dir, pt.id, slowProvider);
    await started.promise;

    const rev = revertAction(dir, pt.id, {
      kind: "chapter",
      chapterId: "ch_2",
    });
    expect(rev.ok).toBe(true);
    if (!rev.ok) return;
    expect(rev.state.chapters.map((c) => c.id)).toEqual(["ch_1"]);
    expect(rev.state.storyMetaSummaries[0].chapterIds).toEqual(["ch_1"]);
    expect(rev.state.storyMetaSummaries[0].summary).toBe(
      "Ch 1 canonical solo summary",
    );

    deferredCompact.resolve({
      summary: "Stale ch_1+ch_2 combined compaction prose",
    });
    await inFlight;

    const persisted = getPlaythroughRecord(dir, pt.id)!;
    expect(persisted.storyMetaSummaries).toHaveLength(1);
    expect(persisted.storyMetaSummaries[0].chapterIds).not.toContain("ch_2");
    expect(persisted.storyMetaSummaries[0].chapterIds).toEqual(["ch_1"]);
    expect(persisted.storyMetaSummaries[0].summary).toBe(
      "Ch 1 canonical solo summary",
    );
  });

  it("chapter/meta action and route boundary errors: 400/404/499/502, 0-LLM seed, legacy unbacked priorSummary, and invalid JSON body types", async () => {
    const rootDir = makeTempDir();
    const dataDir = join(rootDir, "playthroughs");
    const imagesDir = join(rootDir, "images");

    const pt = createPlaythroughRecord(dataDir, "Boundary Errors");
    pt.chapters = [
      makeChapter("ch_1", 1, 2, "2026-01-01T00:00:00.000Z", {
        messageIds: ["m_1"],
        fullSummary: "Seed Ch 1 summary",
      }),
      makeChapter("ch_2", 3, 4, "2026-01-02T00:00:00.000Z", {
        messageIds: ["m_2"],
        fullSummary: "Ch 2 summary",
      }),
      makeChapter("ch_3", 5, 6, "2026-01-03T00:00:00.000Z", {
        messageIds: ["m_3"],
        fullSummary: "Ch 3 summary",
      }),
    ];
    pt.messages = [
      makeMessage("m_1", "assistant", "one", 2, "2026-01-01T00:00:00.000Z", {
        chapterId: "ch_1",
        hidden: true,
      }),
      makeMessage("m_2", "assistant", "two", 4, "2026-01-02T00:00:00.000Z", {
        chapterId: "ch_2",
        hidden: true,
      }),
      makeMessage("m_3", "assistant", "three", 6, "2026-01-03T00:00:00.000Z", {
        chapterId: "ch_3",
        hidden: true,
      }),
    ];
    pt.storyMetaSummaries = [];
    updatePlaythroughRecord(dataDir, pt);

    const compactSpy = vi.fn(async (input: ChapterCompactionInput) => ({
      summary: `Compacted with prior=${input.priorSummary}`,
    }));
    const spyProvider = makeStubProvider({
      compactStorySoFar: compactSpy,
    });

    // 1. recompactMetaSummaryAction returns 400 with 3 chapters and no meta
    const res3Ch = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      spyProvider,
    );
    expect(res3Ch.ok).toBe(false);
    if (!res3Ch.ok) expect(res3Ch.status).toBe(400);
    expect(compactSpy).not.toHaveBeenCalled();

    // 2. recompactMetaSummaryAction performs 0 LLM calls when 4 chapters exist with no meta (seeds ch_1)
    pt.chapters.push(
      makeChapter("ch_4", 7, 8, "2026-01-04T00:00:00.000Z", {
        messageIds: ["m_4"],
        fullSummary: "Ch 4 summary",
      }),
    );
    pt.messages.push(
      makeMessage("m_4", "assistant", "four", 8, "2026-01-04T00:00:00.000Z", {
        chapterId: "ch_4",
        hidden: true,
      }),
    );
    updatePlaythroughRecord(dataDir, pt);

    const res4ChSeed = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      spyProvider,
    );
    expect(res4ChSeed.ok).toBe(true);
    if (!res4ChSeed.ok) return;
    expect(compactSpy).not.toHaveBeenCalled();
    expect(res4ChSeed.state.storyMetaSummaries).toHaveLength(1);
    expect(res4ChSeed.state.storyMetaSummaries[0].chapterIds).toEqual(["ch_1"]);
    expect(res4ChSeed.state.storyMetaSummaries[0].summary).toBe(
      "Seed Ch 1 summary",
    );

    // 3. Passes priorSummary: latest.summary when chapterIds contains a legacy ID missing from chapters
    const withLegacy = res4ChSeed.state;
    withLegacy.storyMetaSummaries[0].chapterIds = ["ch_legacy_missing", "ch_1"];
    withLegacy.storyMetaSummaries[0].summary = "Legacy rolled prose";
    updatePlaythroughRecord(dataDir, withLegacy);

    const legacyRes = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      spyProvider,
    );
    expect(legacyRes.ok).toBe(true);
    expect(compactSpy).toHaveBeenCalledTimes(1);
    expect(compactSpy.mock.calls[0][0].priorSummary).toBe(
      "Legacy rolled prose",
    );

    // 4. Returns 499 when AbortController aborts mid-call (without overwriting persisted record)
    const abortController = new AbortController();
    const abortingProvider = makeStubProvider({
      async compactStorySoFar() {
        abortController.abort();
        return { summary: "Should be discarded" };
      },
    });
    const beforeAbort = getPlaythroughRecord(dataDir, pt.id)!;
    const abortRes = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      abortingProvider,
      abortController.signal,
    );
    expect(abortRes.ok).toBe(false);
    if (!abortRes.ok) expect(abortRes.status).toBe(499);
    expect(getPlaythroughRecord(dataDir, pt.id)?.storyMetaSummaries[0].summary).toBe(
      beforeAbort.storyMetaSummaries[0].summary,
    );

    // 5. Returns 502 on provider throw
    const throwingProvider = makeStubProvider({
      async compactStorySoFar() {
        throw new Error("Upstream compaction 500");
      },
    });
    const throwRes = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      throwingProvider,
    );
    expect(throwRes.ok).toBe(false);
    if (!throwRes.ok) expect(throwRes.status).toBe(502);

    // 6. resummarizeChapterAction returns 404 on unknown chapter and 400 on empty transcript
    const unknownResum = await resummarizeChapterAction(
      dataDir,
      pt.id,
      "ch_unknown",
      spyProvider,
    );
    expect(unknownResum.ok).toBe(false);
    if (!unknownResum.ok) expect(unknownResum.status).toBe(404);

    const emptyTranscriptState = getPlaythroughRecord(dataDir, pt.id)!;
    emptyTranscriptState.chapters.push(
      makeChapter("ch_empty", 9, 10, "2026-01-05T00:00:00.000Z", {
        messageIds: ["m_nonexistent"],
        fullSummary: "Placeholder",
      }),
    );
    updatePlaythroughRecord(dataDir, emptyTranscriptState);
    const emptyResum = await resummarizeChapterAction(
      dataDir,
      pt.id,
      "ch_empty",
      spyProvider,
    );
    expect(emptyResum.ok).toBe(false);
    if (!emptyResum.ok) expect(emptyResum.status).toBe(400);

    // Direct action checks & Fastify route checks
    const stubManager = {
      chapterTextProviderId: () => null,
      getProvider: () => spyProvider,
    };
    const app = Fastify();
    openApps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      manager: stubManager as unknown as ProviderManager,
    });
    await app.ready();

    // 7. PUT /chapters/:id rejects whitespace name/fullSummary (400) and allows shortDescription: "   " -> ""
    const wsName = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/chapters/ch_1`,
      payload: { name: "   " },
    });
    expect(wsName.statusCode).toBe(400);

    const wsFull = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/chapters/ch_1`,
      payload: { fullSummary: " \n\t " },
    });
    expect(wsFull.statusCode).toBe(400);

    const clearShort = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/chapters/ch_1`,
      payload: { shortDescription: "   " },
    });
    expect(clearShort.statusCode).toBe(200);
    const clearedCh1 = (clearShort.json() as Playthrough).chapters.find(
      (c) => c.id === "ch_1",
    );
    expect(clearedCh1?.shortDescription).toBe("");

    // Also confirm updateChapterAction & updateMetaSummaryAction directly
    expect(
      updateChapterAction(dataDir, pt.id, "ch_1", { name: "   " }).ok,
    ).toBe(false);
    expect(updateMetaSummaryAction(dataDir, pt.id, "   ").ok).toBe(false);

    // 8. PUT /meta-summary rejects whitespace (400) and missing meta (404)
    const wsMeta = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/meta-summary`,
      payload: { summary: "   " },
    });
    expect(wsMeta.statusCode).toBe(400);

    const noMetaPt = createPlaythroughRecord(dataDir, "No Meta");
    const missingMetaRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${noMetaPt.id}/meta-summary`,
      payload: { summary: "Valid prose" },
    });
    expect(missingMetaRes.statusCode).toBe(404);
  });

  it("BUG-026: PUT /chapters/:chapterId and PUT /meta-summary return HTTP 400 on invalid JSON field types", async () => {
    const rootDir = makeTempDir();
    const dataDir = join(rootDir, "playthroughs");
    const imagesDir = join(rootDir, "images");

    const pt = createPlaythroughRecord(dataDir, "Invalid JSON Types");
    pt.chapters = [
      makeChapter("ch_1", 1, 2, "2026-01-01T00:00:00.000Z", {
        messageIds: ["m_1"],
        fullSummary: "Ch 1 summary",
      }),
    ];
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1"],
        turnRange: { start: 1, end: 2 },
        summary: "Earlier prose",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    updatePlaythroughRecord(dataDir, pt);

    const stubManager = {
      chapterTextProviderId: () => null,
      getProvider: () => makeStubProvider(),
    };
    const app = Fastify();
    openApps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      manager: stubManager as unknown as ProviderManager,
    });
    await app.ready();

    const badMetaType = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/meta-summary`,
      payload: { summary: 123 },
    });
    expect(badMetaType.statusCode).toBe(400);

    const badChapterType = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/chapters/ch_1`,
      payload: { name: 123 },
    });
    expect(badChapterType.statusCode).toBe(400);
  });

  it("OpenAICompatibleProvider embedTexts, generateTurn embedding fallback, compactStorySoFar, and summarizeChapter boundaries", async () => {
    // 1. embedTexts boundaries
    {
      const fetchSpy = vi.fn(
        async (
          _input: string | URL | Request,
          _init?: RequestInit,
        ): Promise<Response> => jsonResponse({}),
      );
      const provider = new OpenAICompatibleProvider(
        makeTestProviderConfig(),
        fetchSpy as unknown as typeof fetch,
      );

      // Empty array -> 0 fetches
      await expect(provider.embedTexts([])).resolves.toEqual([]);
      expect(fetchSpy).toHaveBeenCalledTimes(0);

      // Pre-aborted signal -> 0 fetches
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        provider.embedTexts(["hello"], preAborted.signal),
      ).resolves.toEqual([]);
      expect(fetchSpy).toHaveBeenCalledTimes(0);

      // 200 valid embeddings
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({
          data: [{ embedding: [0.1, 0.2] }, { embedding: [0.3, 0.4] }],
        }),
      );
      await expect(provider.embedTexts(["a", "b"])).resolves.toEqual([
        [0.1, 0.2],
        [0.3, 0.4],
      ]);

      // 500 -> [] (mockResolvedValue handles retry cleanly)
      const errProvider = new OpenAICompatibleProvider(
        makeTestProviderConfig(),
        vi.fn(
          async () => new Response("server down", { status: 500 }),
        ) as unknown as typeof fetch,
      );
      await expect(errProvider.embedTexts(["a"])).resolves.toEqual([]);

      // 200 HTML body -> []
      const htmlProvider = new OpenAICompatibleProvider(
        makeTestProviderConfig(),
        vi.fn(
          async () =>
            new Response("<html><body>Bad Gateway</body></html>", {
              status: 200,
              headers: { "Content-Type": "text/html" },
            }),
        ) as unknown as typeof fetch,
      );
      await expect(htmlProvider.embedTexts(["a"])).resolves.toEqual([]);

      // 200 {} -> []
      fetchSpy.mockResolvedValueOnce(jsonResponse({}));
      await expect(provider.embedTexts(["a"])).resolves.toEqual([]);

      // Sparse { data: [{}, { embedding: [1, 2] }] } -> [[], [1, 2]]
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({
          data: [{}, { embedding: [1, 2] }],
        }),
      );
      await expect(provider.embedTexts(["a", "b"])).resolves.toEqual([
        [],
        [1, 2],
      ]);
    }

    // 2. generateTurn succeeds when /embeddings returns 500 and /chat/completions returns 200
    {
      const dir = makeTempDir();
      const pt = createPlaythroughRecord(dir, "Embed Fallback Turn");
      pt.messages.push(
        makeMessage(
          "msg_hist_1",
          "user",
          "We approach the obsidian gate.",
          1,
          "2026-01-01T00:00:00.000Z",
        ),
      );

      const calledPaths: string[] = [];
      const fetchImpl = vi.fn(async (url: string | URL | Request) => {
        const urlStr = String(url);
        calledPaths.push(urlStr);
        if (urlStr.endsWith("/embeddings")) {
          return new Response("embeddings unavailable", { status: 500 });
        }
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narrative: "The obsidian gate grinds open.",
                }),
              },
            },
          ],
        });
      });

      const provider = new OpenAICompatibleProvider(
        makeTestProviderConfig(),
        fetchImpl as unknown as typeof fetch,
      );
      const turnRes = await provider.generateTurn(
        parseUserInput("Step inside"),
        pt,
        false,
        EMPTY_PROMPT_CONFIG,
      );

      // Phase 4B: `OpenAICompatibleProvider.generateTurn` never probes `/embeddings`
      // directly; query embeddings are owned by `executeTurn` only when an explicit
      // Embeddings override is configured.
      expect(calledPaths.some((u) => u.endsWith("/embeddings"))).toBe(false);
      expect(calledPaths.some((u) => u.endsWith("/chat/completions"))).toBe(
        true,
      );
      expect(turnRes.turn.narrative).toBe("The obsidian gate grinds open.");
    }

    // 3. compactStorySoFar rejects empty and whitespace-only content
    for (const emptyContent of ["", "   \n\t  "]) {
      const provider = new OpenAICompatibleProvider(
        makeTestProviderConfig(),
        vi.fn(async () =>
          jsonResponse({
            choices: [{ message: { content: emptyContent } }],
          }),
        ) as unknown as typeof fetch,
      );
      await expect(
        provider.compactStorySoFar({
          priorSummary: null,
          chapterTranscriptions: [
            { name: "Ch 1", fullSummary: "Something happened." },
          ],
          importantEvents: [],
        }),
      ).rejects.toThrow(/empty response/i);
    }

    // 4. summarizeChapter: valid JSON, plain prose fallback, choices: [], missing fields, and strict bug probe
    {
      const makeSummaryProvider = (responseBody: unknown) =>
        new OpenAICompatibleProvider(
          makeTestProviderConfig(),
          vi.fn(async () => jsonResponse(responseBody)) as unknown as typeof fetch,
        );

      const validJsonRes = await makeSummaryProvider({
        choices: [
          {
            message: {
              content: JSON.stringify({
                name: "The Crossing",
                shortDescription: "Crossed the flooded river.",
                fullSummary: "At dawn, the company ferried across.",
              }),
            },
          },
        ],
      }).summarizeChapter("USER: Cross river\nASSISTANT: Made it.");
      expect(validJsonRes).toEqual({
        name: "The Crossing",
        shortDescription: "Crossed the flooded river.",
        fullSummary: "At dawn, the company ferried across.",
      });

      const plainProseRes = await makeSummaryProvider({
        choices: [
          {
            message: {
              content: "The company crossed the river before nightfall.",
            },
          },
        ],
      }).summarizeChapter("USER: Cross river\nASSISTANT: Made it.");
      expect(plainProseRes).toEqual({
        name: "Untitled Chapter",
        shortDescription: "",
        fullSummary: "The company crossed the river before nightfall.",
      });

      const emptyChoicesRes = await makeSummaryProvider({
        choices: [],
      }).summarizeChapter("USER: Cross river");
      expect(emptyChoicesRes).toEqual({
        name: "Untitled Chapter",
        shortDescription: "",
        fullSummary: "No summary available.",
      });

      const missingFieldsRes = await makeSummaryProvider({
        choices: [
          {
            message: {
              content: JSON.stringify({ shortDescription: "Only short" }),
            },
          },
        ],
      }).summarizeChapter("USER: Cross river");
      expect(missingFieldsRes.name).toBe("Untitled Chapter");
      expect(missingFieldsRes.fullSummary.length).toBeGreaterThan(0);
    }
  });

  it("BUG-025: OpenAICompatibleProvider.summarizeChapter defaults whitespace-only JSON name to Untitled Chapter without leaking raw JSON", async () => {
    const provider = new OpenAICompatibleProvider(
      makeTestProviderConfig(),
      vi.fn(async () =>
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  name: "   ",
                  shortDescription: "desc",
                  fullSummary: "Real prose summary",
                }),
              },
            },
          ],
        }),
      ) as unknown as typeof fetch,
    );

    const whitespaceNameRes = await provider.summarizeChapter(
      "USER: Cross river\nASSISTANT: Made it.",
    );
    expect(whitespaceNameRes.name).toBe("Untitled Chapter");
    expect(whitespaceNameRes.fullSummary).toBe("Real prose summary");
    expect(whitespaceNameRes.fullSummary).not.toContain('{"name"');
  });
});

/**
 * Seeds a two-chapter playthrough with pre-turn snapshots on each assistant turn
 * so `revertAction` on `ch_2` cleanly rewinds to the end of `ch_1`.
 */
function buildTwoChapterRevertFixture(
  dir: string,
  title: string,
): Playthrough {
  const pt = createPlaythroughRecord(dir, title);
  pt.messages = [];
  pt.turn = 0;
  pt.snapshots = {};

  const pushTurn = (
    label: string,
    opts: { hiddenUser?: boolean; chapterOpening?: boolean } = {},
  ) => {
    const turnNumber = pt.turn + 1;
    const snap: TurnSnapshot = takeTurnSnapshot(pt);
    const uId = `msg_u${turnNumber}`;
    const aId = `msg_a${turnNumber}`;
    pt.messages.push(
      makeMessage(
        uId,
        "user",
        `user ${label} ${turnNumber}`,
        turnNumber,
        `2026-01-01T00:${String(turnNumber).padStart(2, "0")}:00.000Z`,
        opts.hiddenUser ? { hidden: true } : {},
      ),
      makeMessage(
        aId,
        "assistant",
        `assistant ${label} ${turnNumber}`,
        turnNumber,
        `2026-01-01T00:${String(turnNumber).padStart(2, "0")}:01.000Z`,
        opts.chapterOpening ? { chapterOpening: true } : {},
      ),
    );
    pt.turn = turnNumber;
    pt.snapshots = { ...(pt.snapshots ?? {}), [aId]: snap };
  };

  // Chapter 1: turns 1-3
  pushTurn("ch1");
  pushTurn("ch1");
  pushTurn("ch1");
  const ch1 = makeChapter("ch_1", 1, 3, "2026-01-01T01:00:00.000Z", {
    messageIds: pt.messages.map((m) => m.id),
    fullSummary: "Ch 1 canonical solo summary",
  });
  for (const m of pt.messages) {
    m.chapterId = ch1.id;
    m.hidden = true;
  }
  pt.chapters = [ch1];
  pt.currentChapterStartedAtTurn = 4;

  // Chapter 2: turns 4-6
  const ch2StartIdx = pt.messages.length;
  pushTurn("ch2 opening", { hiddenUser: true, chapterOpening: true });
  pushTurn("ch2");
  pushTurn("ch2");
  const ch2Msgs = pt.messages.slice(ch2StartIdx).filter((m) => !m.hidden);
  const ch2 = makeChapter("ch_2", 4, 6, "2026-01-01T02:00:00.000Z", {
    messageIds: ch2Msgs.map((m) => m.id),
    fullSummary: "Ch 2 summary",
  });
  for (const m of ch2Msgs) {
    m.chapterId = ch2.id;
    m.hidden = true;
  }
  pt.chapters = [ch1, ch2];
  pt.currentChapterStartedAtTurn = 7;
  pt.storyMetaSummaries = [
    {
      id: "mch_1",
      chapterIds: ["ch_1", "ch_2"],
      turnRange: { start: 1, end: 6 },
      summary: "Compacted Ch 1 + Ch 2",
      createdAt: "2026-01-01T02:05:00.000Z",
      updatedAt: "2026-01-01T02:05:00.000Z",
    },
  ];

  // Live Chapter 3 opening: turn 7
  pushTurn("ch3 opening", { hiddenUser: true, chapterOpening: true });

  updatePlaythroughRecord(dir, pt);
  return pt;
}
