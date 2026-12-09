import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  getAddableLibraryTemplates,
  isTemplateLibraryStale,
  partitionCast,
} from "../src/client/engine/castSelectors";
import { ITEMS } from "../src/engine/demoData";
import {
  createBlankPlaythrough,
  createInitialPlaythrough,
} from "../src/engine/playthroughFactory";
import {
  buildStoryExportFileName,
  formatPlaythroughAsMarkdown,
  formatPlaythroughAsText,
  isVisibleStoryMessage,
} from "../src/engine/storyExport";
import {
  STORY_SEARCH_MAX_QUERY,
  STORY_SEARCH_MIN_QUERY,
  searchPlaythroughMessages,
} from "../src/engine/storySearch";
import type {
  Chapter,
  CharacterInstance,
  CharacterTemplate,
  ChatMessage,
  Playthrough,
} from "../src/schemas";
import { playthroughArchiveRoutes } from "../src/server/routes/playthroughArchive";
import {
  createPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";

const FIXED_ISO = "2026-01-01T00:00:00.000Z";

function makeChapter(
  overrides: Partial<Chapter> & { id: string; name: string },
): Chapter {
  return {
    shortDescription: "",
    fullSummary: "",
    turnRange: { start: 1, end: 1 },
    messageIds: [],
    memoryEventIds: [],
    createdAt: FIXED_ISO,
    ...overrides,
  };
}

function makeMessage(
  overrides: Partial<ChatMessage> & {
    id: string;
    role: ChatMessage["role"];
    content: string;
  },
): ChatMessage {
  return {
    createdAt: FIXED_ISO,
    ...overrides,
  };
}

function makeTemplate(
  overrides: Partial<CharacterTemplate> & { id: string; name: string },
): CharacterTemplate {
  return {
    version: 1,
    content: "[Personality]\nCalm and observant.",
    summary: "Default summary",
    startingClothing: [],
    ...overrides,
  };
}

function makeCharacter(
  overrides: Partial<CharacterInstance> & { id: string; name: string },
): CharacterInstance {
  return {
    playthroughId: "play_test",
    branchId: "branch_test",
    storyRole: "Companion",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary: `${overrides.name} remembers the road.`,
    conditions: [],
    flags: [],
    clothing: [],
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

function buildDeterministicScalePlaythrough(seed: number): Playthrough {
  const rng = mulberry32(seed);
  const pt = createInitialPlaythrough("Scale Soak Chronicle");
  pt.id = "play_scale_8088";
  pt.branchId = "branch_scale_8088";
  pt.createdAt = FIXED_ISO;
  pt.updatedAt = FIXED_ISO;
  pt.playerCharacter.name = "Lyra";

  const chapters: Chapter[] = [];
  const messages: ChatMessage[] = [];
  let seq = 0;

  // 30 archived chapters x 15 messages = 450 messages
  for (let chNum = 1; chNum <= 30; chNum += 1) {
    const chapterId = `ch_${chNum}`;
    const chMsgIds: string[] = [];
    for (let j = 0; j < 15; j += 1) {
      seq += 1;
      const msgId = `msg_arch_${chNum}_${j}`;
      chMsgIds.push(msgId);
      const isWhitespace = j === 14;
      const hasStarlight = !isWhitespace && j % 3 === 0;
      const doubleStarlight = hasStarlight && j === 6;
      const content = isWhitespace
        ? "   \n\t  "
        : doubleStarlight
          ? `Chapter ${chNum} entry ${j}: starlight spills over starlight banners.`
          : hasStarlight
            ? `Chapter ${chNum} entry ${j}: starlight glints on stone.`
            : `Chapter ${chNum} entry ${j}: wind crosses the ridge (${Math.floor(rng() * 1000)}).`;
      messages.push(
        makeMessage({
          id: msgId,
          role: j % 2 === 0 ? "user" : "assistant",
          content,
          hidden: true,
          chapterId,
          turn: seq,
        }),
      );
    }
    chapters.push(
      makeChapter({
        id: chapterId,
        name: `Chapter ${chNum}`,
        shortDescription: `Short ${chNum}`,
        fullSummary: `Full summary for chapter ${chNum}.`,
        turnRange: { start: seq - 14, end: seq },
        messageIds: chMsgIds,
      }),
    );
  }

  // 5 orphaned chapterIds x 10 messages = 50 messages
  for (let o = 1; o <= 5; o += 1) {
    const orphanId = `ch_orphan_${o}`;
    for (let j = 0; j < 10; j += 1) {
      seq += 1;
      const content =
        j % 2 === 0
          ? `Orphan ${o}-${j}: starlight reflected in broken glass.`
          : `Orphan ${o}-${j}: forgotten ledger fragment (${Math.floor(rng() * 1000)}).`;
      messages.push(
        makeMessage({
          id: `msg_orphan_${o}_${j}`,
          role: j % 2 === 0 ? "assistant" : "user",
          content,
          hidden: true,
          chapterId: orphanId,
          turn: seq,
        }),
      );
    }
  }

  // 50 synthetic hidden prompts (hidden: true, no chapterId)
  for (let k = 0; k < 50; k += 1) {
    seq += 1;
    messages.push(
      makeMessage({
        id: `msg_syn_${k}`,
        role: "user",
        content: `SYNTHETIC_HIDDEN_MARKER starlight Continue AI instruction ${k}`,
        hidden: true,
        turn: seq,
      }),
    );
  }

  // 50 live messages (5 whitespace-only + 45 prose)
  for (let k = 0; k < 50; k += 1) {
    seq += 1;
    const isWhitespace = k < 5;
    const hasStarlight = !isWhitespace && k % 3 === 0;
    const content = isWhitespace
      ? "  \n  "
      : hasStarlight
        ? `Live turn ${k}: starlight gathers beside starlight towers.`
        : `Live turn ${k}: footsteps echo down the stair (${Math.floor(rng() * 1000)}).`;
    messages.push(
      makeMessage({
        id: `msg_live_${k}`,
        role: k % 2 === 0 ? "user" : "assistant",
        content,
        hidden: k % 4 === 0 ? false : undefined,
        turn: seq,
      }),
    );
  }

  pt.chapters = chapters;
  pt.messages = shuffleInPlace(messages, rng);
  return pt;
}

describe("Story export visibility, filename slugs & factory catalogs", () => {
  it.each<{
    label: string;
    msg: Pick<ChatMessage, "hidden" | "chapterId">;
    expected: boolean;
  }>([
    {
      label: "hidden undefined without chapterId",
      msg: { hidden: undefined, chapterId: undefined },
      expected: true,
    },
    {
      label: "hidden false without chapterId",
      msg: { hidden: false, chapterId: undefined },
      expected: true,
    },
    {
      label: "archived message (hidden true with chapterId)",
      msg: { hidden: true, chapterId: "ch_1" },
      expected: true,
    },
    {
      label: "synthetic hidden (hidden true with undefined chapterId)",
      msg: { hidden: true, chapterId: undefined },
      expected: false,
    },
    {
      label: "synthetic hidden (hidden true with empty chapterId)",
      msg: { hidden: true, chapterId: "" },
      expected: false,
    },
  ])("isVisibleStoryMessage ($label) -> $expected", ({ msg, expected }) => {
    expect(isVisibleStoryMessage(msg)).toBe(expected);
  });

  it.each<{
    label: string;
    name: string;
    format: "md" | "txt";
    expected: string;
  }>([
    { label: "empty string", name: "", format: "md", expected: "story.md" },
    {
      label: "whitespace and dashes only",
      name: "   ---   ",
      format: "txt",
      expected: "story.txt",
    },
    {
      label: "emoji and non-ASCII",
      name: "🧵✨日本語タイトル",
      format: "md",
      expected: "story.md",
    },
    {
      label: "64-char slice stripping trailing dash",
      name: `${"a".repeat(63)} tail`,
      format: "md",
      expected: `${"a".repeat(63)}.md`,
    },
    {
      label: "path traversal and quote/newline chars",
      name: '../../etc/passwd"\r\n',
      format: "txt",
      expected: "etc-passwd.txt",
    },
  ])(
    "buildStoryExportFileName ($label, $format) -> $expected",
    ({ name, format, expected }) => {
      expect(buildStoryExportFileName(name, format)).toBe(expected);
    },
  );

  it("initializes itemCatalog as a deep-cloned copy of ITEMS and leaves blank playthrough empty", () => {
    const initial = createInitialPlaythrough("Default");
    const blank = createBlankPlaythrough("Blank");

    expect(initial.itemCatalog).toEqual(ITEMS);
    expect(initial.itemCatalog).not.toBe(ITEMS);
    expect(blank.itemCatalog).toEqual([]);
  });
});

describe("formatPlaythroughAsMarkdown & formatPlaythroughAsText", () => {
  it("formats scenario, archived/orphaned/live chapters, speaker labels, options, and empty/short titles", () => {
    const pt = createInitialPlaythrough("Sky Spire: Act II");
    pt.scenarioDescription = "Mist over the spire.";
    pt.playerCharacter.name = "Lyra";
    pt.chapters = [
      makeChapter({
        id: "ch_1",
        name: "Arrival",
        fullSummary: "Entered the spire.",
        shortDescription: "Short",
        messageIds: ["m1"],
      }),
    ];
    pt.messages = [
      makeMessage({
        id: "m1",
        role: "user",
        content: "I step onto the narrow skybridge.",
        hidden: true,
        chapterId: "ch_1",
        turn: 1,
      }),
      makeMessage({
        id: "m2",
        role: "assistant",
        content: "Wind hums through brass rigging.",
        hidden: true,
        chapterId: "ch_orphan",
        turn: 2,
      }),
      makeMessage({
        id: "m3",
        role: "user",
        content: "Continue AI amber lantern",
        hidden: true,
        turn: 3,
      }),
      makeMessage({
        id: "m4",
        role: "assistant",
        content: "A distant bell rings above the clouds.",
        turn: 4,
      }),
    ];

    const md = formatPlaythroughAsMarkdown(pt);
    expect(md).toContain("# Sky Spire: Act II");
    expect(md).toContain("## Scenario");
    expect(md).toContain("Mist over the spire.");
    expect(md).toContain("## Chapter 1: Arrival");
    expect(md).toContain("> Entered the spire.");
    expect(md).toContain("## Archived Chapter (ch_orphan)");
    expect(md).toContain("## Chapter 2 (Current)");
    expect(md).toContain("### Lyra");
    expect(md).toContain("### Narrator");
    expect(md).toContain("I step onto the narrow skybridge.");
    expect(md).toContain("Wind hums through brass rigging.");
    expect(md).toContain("A distant bell rings above the clouds.");
    expect(md).not.toContain("Continue AI amber lantern");

    const mdNoExtras = formatPlaythroughAsMarkdown(pt, {
      includeChapterSummaries: false,
      includeScenario: false,
    });
    expect(mdNoExtras).not.toContain("## Scenario");
    expect(mdNoExtras).not.toContain("Mist over the spire.");
    expect(mdNoExtras).not.toContain("> Entered the spire.");
    expect(mdNoExtras).toContain("I step onto the narrow skybridge.");
    expect(mdNoExtras).toContain("Wind hums through brass rigging.");
    expect(mdNoExtras).toContain("A distant bell rings above the clouds.");
    expect(mdNoExtras).not.toContain("Continue AI amber lantern");

    const txt = formatPlaythroughAsText(pt);
    expect(txt).toContain("SCENARIO");
    expect(txt).toContain("Mist over the spire.");
    expect(txt).toContain("Chapter 1: Arrival");
    expect(txt).toContain("Summary: Entered the spire.");
    expect(txt).toContain("Archived Chapter (ch_orphan)");
    expect(txt).toContain("Chapter 2 (Current)");
    expect(txt).toContain("[Lyra]");
    expect(txt).toContain("[Narrator]");
    expect(txt).toContain("I step onto the narrow skybridge.");
    expect(txt).toContain("Wind hums through brass rigging.");
    expect(txt).toContain("A distant bell rings above the clouds.");
    expect(txt).not.toContain("Continue AI amber lantern");

    const txtNoExtras = formatPlaythroughAsText(pt, {
      includeChapterSummaries: false,
      includeScenario: false,
    });
    expect(txtNoExtras).not.toContain("SCENARIO");
    expect(txtNoExtras).not.toContain("Summary: Entered the spire.");
    expect(txtNoExtras).toContain("I step onto the narrow skybridge.");
    expect(txtNoExtras).toContain("Wind hums through brass rigging.");
    expect(txtNoExtras).toContain("A distant bell rings above the clouds.");
    expect(txtNoExtras).not.toContain("Continue AI amber lantern");

    const emptyPt = createBlankPlaythrough("");
    emptyPt.playerCharacter.name = "   ";
    emptyPt.messages = [];
    emptyPt.chapters = [];
    expect(formatPlaythroughAsMarkdown(emptyPt)).toBe("# Untitled Story\n");
    expect(formatPlaythroughAsText(emptyPt)).toBe(
      "Untitled Story\n==============\n",
    );

    const shortTitlePt = createBlankPlaythrough("A");
    shortTitlePt.messages = [];
    shortTitlePt.chapters = [];
    expect(formatPlaythroughAsText(shortTitlePt)).toBe("A\n===\n");

    const wsPlayerPt = createBlankPlaythrough("Fallback Speaker");
    wsPlayerPt.playerCharacter.name = "   ";
    wsPlayerPt.messages = [
      makeMessage({
        id: "m_ws_player",
        role: "user",
        content: "Hello into the dark.",
        turn: 1,
      }),
    ];
    expect(formatPlaythroughAsMarkdown(wsPlayerPt)).toContain("### Player");
    expect(formatPlaythroughAsText(wsPlayerPt)).toContain("[Player]");
  });

  it("BUG-102: whitespace-only chapter fullSummary falls back cleanly to shortDescription in story export", () => {
    const pt = createInitialPlaythrough("Dawn Ledger");
    pt.chapters = [
      makeChapter({
        id: "ch_ws",
        name: "Dawn",
        fullSummary: "   \n  ",
        shortDescription: "Caravan arrives at dawn",
        messageIds: ["m_ws"],
      }),
    ];
    pt.messages = [
      makeMessage({
        id: "m_ws",
        role: "assistant",
        content: "Bells chime along the east gate.",
        hidden: true,
        chapterId: "ch_ws",
        turn: 1,
      }),
    ];

    const md = formatPlaythroughAsMarkdown(pt);
    const txt = formatPlaythroughAsText(pt);

    expect(md).toContain("> Caravan arrives at dawn");
    expect(txt).toContain("Summary: Caravan arrives at dawn");
  });
});

describe("searchPlaythroughMessages boundaries & 600-message deterministic soak", () => {
  it("enforces min/max query length, literal matching, non-overlapping counts, and chapter visibility/labels", () => {
    expect(STORY_SEARCH_MIN_QUERY).toBe(2);
    expect(STORY_SEARCH_MAX_QUERY).toBe(120);

    const pt = createInitialPlaythrough("Search Fixture");
    pt.chapters = [
      makeChapter({
        id: "ch_1",
        name: "Arrival",
        messageIds: ["m_ch1"],
      }),
    ];
    pt.messages = [
      makeMessage({
        id: "m_ch1",
        role: "user",
        content: "ab stone lantern arrival",
        hidden: true,
        chapterId: "ch_1",
        turn: 1,
      }),
      makeMessage({
        id: "m_orphan",
        role: "assistant",
        content: "orphan lantern echo",
        hidden: true,
        chapterId: "ch_orphan",
        turn: 2,
      }),
      makeMessage({
        id: "m_live",
        role: "assistant",
        content: "current lantern glow",
        turn: 3,
      }),
      makeMessage({
        id: "m_syn",
        role: "user",
        content: "Continue AI lantern prompt",
        hidden: true,
        turn: 4,
      }),
      makeMessage({
        id: "m_ws",
        role: "assistant",
        content: "   \n\t   ",
        turn: 5,
      }),
      makeMessage({
        id: "m_120z",
        role: "assistant",
        content: `${"x".repeat(120)}z`,
        turn: 6,
      }),
      makeMessage({
        id: "m_119",
        role: "assistant",
        content: "x".repeat(119),
        turn: 7,
      }),
      makeMessage({
        id: "m_regex_lit",
        role: "assistant",
        content: "a.*b",
        turn: 8,
      }),
      makeMessage({
        id: "m_regex_other",
        role: "assistant",
        content: "axxxb",
        turn: 9,
      }),
      makeMessage({
        id: "m_repeat",
        role: "assistant",
        content: "a".repeat(200),
        turn: 10,
      }),
    ];

    for (const shortQuery of ["", "   ", "a", " a "]) {
      const res = searchPlaythroughMessages(pt, shortQuery);
      expect(res.totalMatches).toBe(0);
      expect(res.hits).toEqual([]);
    }

    const minHit = searchPlaythroughMessages(pt, "ab");
    expect(minHit.totalMatches).toBe(1);
    expect(minHit.hits.map((h) => h.messageId)).toEqual(["m_ch1"]);

    const maxQueryRes = searchPlaythroughMessages(
      pt,
      `   ${"x".repeat(120)}z`,
    );
    expect(maxQueryRes.query).toHaveLength(STORY_SEARCH_MAX_QUERY);
    expect(maxQueryRes.totalMatches).toBe(1);
    expect(maxQueryRes.hits.map((h) => h.messageId)).toEqual(["m_120z"]);

    const regexLit = searchPlaythroughMessages(pt, ".*");
    expect(regexLit.totalMatches).toBe(1);
    expect(regexLit.hits.map((h) => h.messageId)).toEqual(["m_regex_lit"]);

    expect(() =>
      searchPlaythroughMessages(pt, "[.*+?^${}()|[\\]\\\\]"),
    ).not.toThrow();
    expect(
      searchPlaythroughMessages(pt, "[.*+?^${}()|[\\]\\\\]").totalMatches,
    ).toBe(0);

    expect(searchPlaythroughMessages(pt, "aa").totalMatches).toBe(100);
    expect(searchPlaythroughMessages(pt, "aaa").totalMatches).toBe(66);

    const lanternRes = searchPlaythroughMessages(pt, "lantern");
    expect(lanternRes.totalMatches).toBe(3);
    expect(
      lanternRes.hits.map((h) => ({
        messageId: h.messageId,
        chapterLabel: h.chapterLabel,
      })),
    ).toEqual([
      { messageId: "m_ch1", chapterLabel: "Ch. 1: Arrival" },
      { messageId: "m_orphan", chapterLabel: "Archived Chapter" },
      { messageId: "m_live", chapterLabel: "Current Chapter" },
    ]);
    expect(
      lanternRes.hits.some(
        (h) => h.messageId === "m_syn" || h.messageId === "m_ws",
      ),
    ).toBe(false);
  });

  it("maintains ordering, exclusion, and bit-identical determinism across a 600-message 30-chapter soak", () => {
    const ptA = buildDeterministicScalePlaythrough(8088);
    const ptB = buildDeterministicScalePlaythrough(8088);

    expect(ptA.messages).toHaveLength(600);
    expect(ptA.chapters).toHaveLength(30);

    const resA = searchPlaythroughMessages(ptA, "starlight");
    const resB = searchPlaythroughMessages(ptB, "starlight");
    const mdA = formatPlaythroughAsMarkdown(ptA);
    const mdB = formatPlaythroughAsMarkdown(ptB);
    const txtA = formatPlaythroughAsText(ptA);
    const txtB = formatPlaythroughAsText(ptB);

    expect(resA).toEqual(resB);
    expect(mdA).toBe(mdB);
    expect(txtA).toBe(txtB);

    expect(resA.hits.length).toBeGreaterThan(0);
    expect(resA.totalMatches).toBe(
      resA.hits.reduce((sum, hit) => sum + hit.matchCount, 0),
    );
    expect(resA.totalMatches).toBeGreaterThan(resA.hits.length);

    expect(resA.hits.some((h) => h.messageId.startsWith("msg_syn_"))).toBe(
      false,
    );
    expect(
      searchPlaythroughMessages(ptA, "SYNTHETIC_HIDDEN_MARKER"),
    ).toMatchObject({
      totalMatches: 0,
      hits: [],
    });
    expect(mdA).not.toContain("SYNTHETIC_HIDDEN_MARKER");
    expect(txtA).not.toContain("SYNTHETIC_HIDDEN_MARKER");

    const mdHeaders = mdA
      .split("\n")
      .filter((line) => line.startsWith("## "));
    expect(mdHeaders).toHaveLength(36);
    for (let i = 0; i < 30; i += 1) {
      expect(mdHeaders[i]).toBe(`## Chapter ${i + 1}: Chapter ${i + 1}`);
    }
    expect(new Set(mdHeaders.slice(30, 35))).toEqual(
      new Set(
        [
          "ch_orphan_1",
          "ch_orphan_2",
          "ch_orphan_3",
          "ch_orphan_4",
          "ch_orphan_5",
        ].map((id) => `## Archived Chapter (${id})`),
      ),
    );
    expect(mdHeaders[35]).toBe("## Chapter 31 (Current)");

    const txtLines = txtA.split("\n");
    const txtHeaders: string[] = [];
    for (let i = 0; i < txtLines.length - 1; i += 1) {
      const line = txtLines[i];
      if (
        line.length > 0 &&
        txtLines[i + 1] === "-".repeat(Math.max(3, line.length))
      ) {
        txtHeaders.push(line);
      }
    }
    expect(txtHeaders).toHaveLength(36);
    for (let i = 0; i < 30; i += 1) {
      expect(txtHeaders[i]).toBe(`Chapter ${i + 1}: Chapter ${i + 1}`);
    }
    expect(new Set(txtHeaders.slice(30, 35))).toEqual(
      new Set(
        [
          "ch_orphan_1",
          "ch_orphan_2",
          "ch_orphan_3",
          "ch_orphan_4",
          "ch_orphan_5",
        ].map((id) => `Archived Chapter (${id})`),
      ),
    );
    expect(txtHeaders[35]).toBe("Chapter 31 (Current)");
  });
});

describe("GET /api/playthroughs/:id/export-story", () => {
  const tempRoots: string[] = [];
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    while (apps.length > 0) {
      const app = apps.pop()!;
      await app.close();
    }
    while (tempRoots.length > 0) {
      const root = tempRoots.pop()!;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("serves Markdown/Text exports with proper headers and rejects invalid formats or missing IDs", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "bl-export-route-"));
    tempRoots.push(tempRoot);
    const dataDir = join(tempRoot, "playthroughs");
    const imagesDir = join(tempRoot, "images");
    const personasDir = join(tempRoot, "personas");
    const charactersDir = join(tempRoot, "characters");

    const pt = createPlaythroughRecord(
      dataDir,
      "Glass Spire Chronicle",
      undefined,
      undefined,
      undefined,
      "Twin moons over glass arches.",
      { personasDir, charactersDir },
    );
    pt.chapters = [
      makeChapter({
        id: "ch_1",
        name: "Gatehouse",
        shortDescription: "Crossed the gate",
        fullSummary: "Crossed the glass gatehouse.",
        messageIds: ["m_arch"],
      }),
    ];
    pt.messages = [
      makeMessage({
        id: "m_arch",
        role: "user",
        content: "We unlatch the frost-covered gate.",
        hidden: true,
        chapterId: "ch_1",
        turn: 1,
      }),
      makeMessage({
        id: "m_syn",
        role: "user",
        content: "Continue AI hidden prompt",
        hidden: true,
        turn: 2,
      }),
      makeMessage({
        id: "m_live",
        role: "assistant",
        content: "Lantern light warms the courtyard.",
        turn: 3,
      }),
    ];
    updatePlaythroughRecord(dataDir, pt);

    const app = Fastify({ logger: false });
    apps.push(app);
    await app.register(playthroughArchiveRoutes, { dataDir, imagesDir });

    const expectedMdName = buildStoryExportFileName(pt.name, "md");
    const expectedTxtName = buildStoryExportFileName(pt.name, "txt");
    const expectedMdBody = formatPlaythroughAsMarkdown(pt);
    const expectedTxtBody = formatPlaythroughAsText(pt);

    const defaultRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/export-story`,
    });
    expect(defaultRes.statusCode).toBe(200);
    expect(String(defaultRes.headers["content-type"])).toMatch(
      /^text\/markdown; charset=utf-8/i,
    );
    expect(String(defaultRes.headers["content-disposition"])).toContain(
      expectedMdName,
    );
    expect(defaultRes.body).toBe(expectedMdBody);

    const mdRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/export-story?format=md`,
    });
    expect(mdRes.statusCode).toBe(200);
    expect(String(mdRes.headers["content-type"])).toMatch(
      /^text\/markdown; charset=utf-8/i,
    );
    expect(String(mdRes.headers["content-disposition"])).toContain(
      expectedMdName,
    );
    expect(mdRes.body).toBe(expectedMdBody);

    const txtRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/export-story?format=txt`,
    });
    expect(txtRes.statusCode).toBe(200);
    expect(String(txtRes.headers["content-type"])).toMatch(
      /^text\/plain; charset=utf-8/i,
    );
    expect(String(txtRes.headers["content-disposition"])).toContain(".txt");
    expect(String(txtRes.headers["content-disposition"])).toContain(
      expectedTxtName,
    );
    expect(txtRes.body).toBe(expectedTxtBody);

    for (const badQuery of ["?format=pdf", "?format="]) {
      const badRes = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${pt.id}/export-story${badQuery}`,
      });
      expect(badRes.statusCode).toBe(400);
      expect(badRes.json()).toEqual({ error: "format must be 'md' or 'txt'" });
    }

    const missingRes = await app.inject({
      method: "GET",
      url: "/api/playthroughs/play_missing_id/export-story",
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json()).toEqual({ error: "Playthrough not found" });
  });
});

describe("castSelectors", () => {
  it("partitionCast separates inScene/offScreen and detailed/simple while ignoring orphan IDs", () => {
    expect(partitionCast([], undefined)).toEqual({
      inScene: [],
      offScreen: [],
      detailed: [],
      simple: [],
    });

    const c1 = makeCharacter({ id: "inst_1", name: "Mira", templateId: "t_1" });
    const c2 = makeCharacter({
      id: "inst_2",
      name: "Guard",
      templateId: undefined,
    });
    const c3 = makeCharacter({ id: "inst_3", name: "Clerk", templateId: "" });
    const c4 = makeCharacter({ id: "inst_4", name: "Vesper", templateId: "t_4" });

    const partitioned = partitionCast(
      [c1, c2, c3, c4],
      ["inst_1", "inst_2", "inst_orphan"],
    );

    expect(partitioned.inScene).toEqual([c1, c2]);
    expect(partitioned.offScreen).toEqual([c3, c4]);
    expect(partitioned.detailed).toEqual([c1, c4]);
    expect(partitioned.simple).toEqual([c2, c3]);
  });

  it("isTemplateLibraryStale ignores metadata changes and flags content/summary/startingClothing diffs", () => {
    const baseTemplate = makeTemplate({
      id: "tmpl_mira",
      name: "Mira",
      content: "[Personality]\nStoic.",
      summary: "Swordswoman",
      startingClothing: [{ slot: "Top", name: "Training tunic" }],
      tags: ["fighter"],
      creator: "alice",
      creatorNotes: "v1 notes",
      avatarUpdatedAt: 1000,
    });

    const charWithTemplate = makeCharacter({
      id: "inst_mira",
      name: "Mira",
      templateId: "tmpl_mira",
    });
    const simpleChar = makeCharacter({
      id: "inst_simple",
      name: "Guard",
      templateId: undefined,
    });

    expect(
      isTemplateLibraryStale(simpleChar, [baseTemplate], [baseTemplate]),
    ).toBe(false);
    expect(
      isTemplateLibraryStale(charWithTemplate, [], [baseTemplate]),
    ).toBe(false);
    expect(
      isTemplateLibraryStale(charWithTemplate, [baseTemplate], []),
    ).toBe(false);

    const metadataOnlyUpdate = makeTemplate({
      ...baseTemplate,
      tags: ["fighter", "veteran"],
      creator: "bob",
      creatorNotes: "updated notes",
      avatarUpdatedAt: 9999,
    });
    expect(
      isTemplateLibraryStale(
        charWithTemplate,
        [baseTemplate],
        [metadataOnlyUpdate],
      ),
    ).toBe(false);

    expect(
      isTemplateLibraryStale(
        charWithTemplate,
        [baseTemplate],
        [makeTemplate({ ...baseTemplate, content: "[Personality]\nWarm." })],
      ),
    ).toBe(true);

    expect(
      isTemplateLibraryStale(
        charWithTemplate,
        [baseTemplate],
        [makeTemplate({ ...baseTemplate, summary: "Captain of the watch" })],
      ),
    ).toBe(true);

    expect(
      isTemplateLibraryStale(
        charWithTemplate,
        [baseTemplate],
        [
          makeTemplate({
            ...baseTemplate,
            startingClothing: [{ slot: "Top", name: "Ceremonial coat" }],
          }),
        ],
      ),
    ).toBe(true);
  });

  it("getAddableLibraryTemplates excludes unconverted CCv2 and cast duplicates, keeps converted cards, filters, and sorts by displayTitle", () => {
    const rawCcv2 = makeTemplate({
      id: "tmpl_ccv2",
      name: "Unconverted",
      format: "ccv2",
    });
    const alreadyCast = makeTemplate({
      id: "tmpl_cast",
      name: "Already In Cast",
    });
    const convertedUndefinedFormat = makeTemplate({
      id: "tmpl_conv_undef",
      name: "Zelda",
      title: "Alpha Converted",
      ccv2Content: "raw ccv2 text",
      format: undefined,
    });
    const convertedBobbinloomFormat = {
      ...makeTemplate({
        id: "tmpl_conv_bl",
        name: "Mina",
        title: "   ",
        ccv2Content: "raw ccv2 text",
      }),
      format: "bobbinloom",
    } as unknown as CharacterTemplate;
    const nativeBl = makeTemplate({
      id: "tmpl_native",
      name: "Bram",
      title: "Bravo Native",
      tags: ["knight"],
    });

    const library = [
      rawCcv2,
      alreadyCast,
      convertedUndefinedFormat,
      convertedBobbinloomFormat,
      nativeBl,
    ];
    const cast = [
      makeCharacter({
        id: "inst_1",
        name: "Already In Cast",
        templateId: "tmpl_cast",
      }),
      makeCharacter({
        id: "inst_2",
        name: "Simple NPC",
        templateId: undefined,
      }),
    ];

    const unfiltered = getAddableLibraryTemplates(library, cast, "   ");
    expect(unfiltered.map((t) => t.id)).toEqual([
      "tmpl_conv_undef",
      "tmpl_native",
      "tmpl_conv_bl",
    ]);

    expect(getAddableLibraryTemplates(library, cast).map((t) => t.id)).toEqual([
      "tmpl_conv_undef",
      "tmpl_native",
      "tmpl_conv_bl",
    ]);

    expect(
      getAddableLibraryTemplates(library, cast, "tag:knight").map((t) => t.id),
    ).toEqual(["tmpl_native"]);

    expect(
      getAddableLibraryTemplates(library, cast, "converted").map((t) => t.id),
    ).toEqual(["tmpl_conv_undef"]);
  });
});
