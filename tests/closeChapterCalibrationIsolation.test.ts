/** Calibration isolation, re-keying, fallback, compaction, and concurrency guards
 *  for `POST /api/playthroughs/:id/close-chapter`.
 *
 *  All transport is stubbed via `vi.stubGlobal("fetch", ...)` before constructing
 *  `ProviderManager` (which captures `fetchImpl` in its constructor), so zero sockets
 *  are opened and every test runs deterministically against isolated temp dirs. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Playthrough, TokenUsage } from "../src/schemas";
import { ProviderManager } from "../src/server/providerManager";
import { formatCalibrationKey } from "../src/server/provider/promptBuilder";
import {
  createConnection,
  setActiveConnection,
  updateConnection,
} from "../src/server/providerRegistry";
import type { ProviderConnectionDraft } from "../src/server/providerRegistry";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  createBlankPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";

const MODEL_CONTENT = JSON.stringify({
  name: "The Closed Chapter",
  shortDescription: "A chapter that ended.",
  fullSummary: "Everything that happened in the chapter that ended.",
  narrative: "The next chapter opens.",
  statePatch: {},
  choices: [],
});

const COMPACTED_SUMMARY = "Earlier compacted story.";

type CloseChapterResponse = {
  state: Playthrough;
  tokenUsage: TokenUsage;
  warnings?: string[];
};

type TokenUsagePayload = {
  prompt_tokens: number;
  completion_tokens: number;
};

type RecordedRequest = {
  url: string;
  body: string;
  isEmbedding: boolean;
  isCompaction: boolean;
};

type TestHarness = {
  root: string;
  settingsDir: string;
  dataDir: string;
  app: FastifyInstance;
  manager: ProviderManager;
};

const activeHarnesses: TestHarness[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()!;
    try {
      await h.app.close();
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  }
});

function makeJsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function makeTextDraft(
  id: string,
  label: string,
  model: string,
  baseUrl: string,
  contextWindow: number,
  maxTokens: number,
): ProviderConnectionDraft {
  return {
    id,
    label,
    model,
    baseUrl,
    contextWindow,
    maxTokens,
    temperature: 0.7,
    kind: "text",
  };
}

function requestUrlOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestBodyOf(init?: RequestInit): string {
  return typeof init?.body === "string" ? init.body : "";
}

function isEmbeddingRequest(url: string, body: string): boolean {
  return url.includes("/embeddings") || body.includes('"input"');
}

function isCompactionRequest(body: string): boolean {
  return body.includes("CHAPTERS TO FOLD IN:");
}

function createMessages(count: number, startTurn: number, seqStart: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `msg_${seqStart + index}`,
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `message ${seqStart + index}`,
    createdAt: new Date(
      Date.UTC(2026, 0, 1, 0, 0, seqStart + index),
    ).toISOString(),
    turn: startTurn + Math.floor(index / 2),
  }));
}

function seedPlaythrough(
  dataDir: string,
  name: string,
  options: {
    textProviderId: string;
    tokenCalibration?: number;
    tokenCalibrationKey?: string;
  },
): Playthrough {
  const pt = createBlankPlaythroughRecord(dataDir, name);
  pt.messages = createMessages(8, 1, 0);
  pt.turn = 4;
  pt.textProviderId = options.textProviderId;
  if (options.tokenCalibration !== undefined) {
    pt.tokenCalibration = options.tokenCalibration;
  } else {
    delete pt.tokenCalibration;
  }
  if (options.tokenCalibrationKey !== undefined) {
    pt.tokenCalibrationKey = options.tokenCalibrationKey;
  } else {
    delete pt.tokenCalibrationKey;
  }
  updatePlaythroughRecord(dataDir, pt);
  return pt;
}

function appendVisibleMessages(
  dataDir: string,
  playthroughId: string,
  count: number,
  seqStart: number,
): void {
  const pt = getPlaythroughRecord(dataDir, playthroughId);
  if (!pt) {
    throw new Error(`Expected playthrough ${playthroughId} on disk`);
  }
  const startTurn = pt.turn + 1;
  pt.messages.push(...createMessages(count, startTurn, seqStart));
  pt.turn = startTurn + Math.ceil(count / 2) - 1;
  updatePlaythroughRecord(dataDir, pt);
}

async function createHarness(
  seedConnections: (settingsDir: string) => void,
): Promise<TestHarness> {
  const root = mkdtempSync(join(tmpdir(), "bobbinloom-cal-iso-"));
  const settingsDir = join(root, "settings");
  const dataDir = join(root, "playthroughs");
  seedConnections(settingsDir);

  const manager = new ProviderManager(settingsDir);
  const app = Fastify();
  app.register(playthroughRoutes, {
    dataDir,
    settingsDir,
    imagesDir: join(root, "images"),
    charactersDir: join(root, "characters"),
    personasDir: join(root, "personas"),
    lorebooksDir: join(root, "lorebooks"),
    manager,
  });
  await app.ready();

  const harness: TestHarness = { root, settingsDir, dataDir, app, manager };
  activeHarnesses.push(harness);
  return harness;
}

function postCloseChapter(
  app: FastifyInstance,
  playthroughId: string,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: "POST",
    url: `/api/playthroughs/${playthroughId}/close-chapter`,
    payload,
  });
}

describe("POST /api/playthroughs/:id/close-chapter calibration isolation", () => {
  it("postCloseChapter_CrossProviderAndSameModelDifferentId_IsolatesStoryCalibrationAndMetersAgainstStoryProvider", async () => {
    // Arrange
    const requests: RecordedRequest[] = [];
    const fetchMock = vi.fn(
      async (
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = requestUrlOf(input);
        const body = requestBodyOf(init);
        const embedding = isEmbeddingRequest(url, body);
        const compaction = isCompactionRequest(body);
        requests.push({ url, body, isEmbedding: embedding, isCompaction: compaction });
        if (embedding) {
          return makeJsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
        }
        return makeJsonResponse({
          choices: [{ message: { content: MODEL_CONTENT }, finish_reason: "stop" }],
          usage: { prompt_tokens: 9500, completion_tokens: 40 },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    let storyId = "";
    let chapterId = "";
    let mirrorId = "";
    const h = await createHarness((settingsDir) => {
      const story = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_story",
          "Story",
          "story-v1",
          "http://story.local/v1",
          12000,
          1000,
        ),
      );
      const chapter = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_chapter",
          "Chapter",
          "chapter-v1",
          "http://chapter.local/v1",
          65536,
          2048,
        ),
      );
      const mirror = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_mirror",
          "Mirror",
          "story-v1",
          "http://mirror.local/v1",
          32768,
          2048,
        ),
      );
      storyId = story.id;
      chapterId = chapter.id;
      mirrorId = mirror.id;
      setActiveConnection(settingsDir, story.id);
    });

    const storyKey = formatCalibrationKey(storyId, "story-v1");
    const ptA = seedPlaythrough(h.dataDir, "Case A Cross Provider", {
      textProviderId: storyId,
      tokenCalibration: 2.2,
      tokenCalibrationKey: storyKey,
    });
    const ptB = seedPlaythrough(h.dataDir, "Case B Same Model Different Id", {
      textProviderId: storyId,
      tokenCalibration: 2.2,
      tokenCalibrationKey: storyKey,
    });

    // Act — Case A: different providerId and different model
    requests.length = 0;
    const resA = await postCloseChapter(h.app, ptA.id, {
      openingMode: "continuation",
      providerId: chapterId,
    });
    const chatUrlsA = requests
      .filter((r) => !r.isEmbedding)
      .map((r) => r.url);

    // Act — Case B: same model name ("story-v1"), different providerId
    requests.length = 0;
    const resB = await postCloseChapter(h.app, ptB.id, {
      openingMode: "continuation",
      providerId: mirrorId,
    });
    const chatUrlsB = requests
      .filter((r) => !r.isEmbedding)
      .map((r) => r.url);

    // Assert
    for (const [pt, res, chatUrls, expectedBase] of [
      [ptA, resA, chatUrlsA, "http://chapter.local/v1/"],
      [ptB, resB, chatUrlsB, "http://mirror.local/v1/"],
    ] as const) {
      expect(res.statusCode).toBe(200);
      expect(chatUrls.length).toBeGreaterThanOrEqual(2);
      expect(chatUrls.every((url) => url.startsWith(expectedBase))).toBe(true);

      const payload = res.json() as CloseChapterResponse;
      const persisted = getPlaythroughRecord(h.dataDir, pt.id);
      expect(persisted).not.toBeNull();

      expect(payload.state.tokenCalibration).toBe(2.2);
      expect(payload.state.tokenCalibrationKey).toBe(storyKey);
      expect(persisted!.tokenCalibration).toBe(2.2);
      expect(persisted!.tokenCalibrationKey).toBe(storyKey);

      expect(payload.tokenUsage.contextWindow).toBe(12000);
      expect(payload.tokenUsage.reserveOutputTokens).toBe(1000);
      expect(payload.tokenUsage.calibration).toBe(2.2);
      expect(payload.tokenUsage.measured).toBeUndefined();

      const breakdownValues = Object.values(payload.tokenUsage.breakdown);
      expect(breakdownValues).toHaveLength(9);
      expect(payload.tokenUsage.estimated).toBe(
        breakdownValues.reduce((sum, tokens) => sum + tokens, 0),
      );
    }
  });

  it("postCloseChapter_SameConnectionModelEdited_ReKeysCalibrationAndClampsIntoRange", async () => {
    // Arrange
    const fetchMock = vi.fn(
      async (
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = requestUrlOf(input);
        const body = requestBodyOf(init);
        if (isEmbeddingRequest(url, body)) {
          return makeJsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
        }
        return makeJsonResponse({
          choices: [{ message: { content: MODEL_CONTENT }, finish_reason: "stop" }],
          usage: { prompt_tokens: 50000, completion_tokens: 30 },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    let storyId = "";
    let storyLabel = "";
    let storyBaseUrl = "";
    const h = await createHarness((settingsDir) => {
      const story = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_story",
          "Story",
          "story-v1",
          "http://story.local/v1",
          12000,
          1000,
        ),
      );
      storyId = story.id;
      storyLabel = story.label;
      storyBaseUrl = story.baseUrl;
      setActiveConnection(settingsDir, story.id);
    });

    const oldKey = formatCalibrationKey(storyId, "story-v1");
    const newKey = formatCalibrationKey(storyId, "story-v2");
    const pt = seedPlaythrough(h.dataDir, "Model Edited Story", {
      textProviderId: storyId,
      tokenCalibration: 1.6,
      tokenCalibrationKey: oldKey,
    });

    updateConnection(h.settingsDir, storyId, {
      label: storyLabel,
      baseUrl: storyBaseUrl,
      model: "story-v2",
    });

    // Act
    const res = await postCloseChapter(h.app, pt.id, {
      openingMode: "continuation",
    });

    // Assert
    expect(res.statusCode).toBe(200);
    const payload = res.json() as CloseChapterResponse;
    const persisted = getPlaythroughRecord(h.dataDir, pt.id);
    expect(persisted).not.toBeNull();

    expect(persisted!.tokenCalibrationKey).toBe(newKey);
    expect(payload.state.tokenCalibrationKey).toBe(newKey);
    expect(payload.state.tokenCalibration).toBeGreaterThanOrEqual(1);
    expect(payload.state.tokenCalibration).toBeLessThanOrEqual(4);
    expect(payload.state.tokenCalibration).toBe(4);
    expect(persisted!.tokenCalibration).toBe(4);
    expect(payload.tokenUsage.calibration).toBe(payload.state.tokenCalibration);
    expect(payload.tokenUsage.contextWindow).toBe(12000);
  });

  it("postCloseChapter_MalformedOrNonTextProviderOverride_FallsBackCleanlyToStoryConnection", async () => {
    // Arrange
    const requests: RecordedRequest[] = [];
    const fetchMock = vi.fn(
      async (
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = requestUrlOf(input);
        const body = requestBodyOf(init);
        const embedding = isEmbeddingRequest(url, body);
        const compaction = isCompactionRequest(body);
        requests.push({ url, body, isEmbedding: embedding, isCompaction: compaction });
        if (embedding) {
          return makeJsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
        }
        return makeJsonResponse({
          choices: [{ message: { content: MODEL_CONTENT }, finish_reason: "stop" }],
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    let storyId = "";
    let imageId = "";
    const h = await createHarness((settingsDir) => {
      const story = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_story",
          "Story",
          "story-v1",
          "http://story.local/v1",
          12000,
          1000,
        ),
      );
      const otherActive = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_other_active",
          "Other Active",
          "other-v1",
          "http://other.local/v1",
          24000,
          1500,
        ),
      );
      const imgConn = createConnection(settingsDir, {
        id: "conn_image",
        label: "Image",
        model: "sdxl",
        baseUrl: "http://image.local/v1",
        kind: "image",
        apiStyle: "openai",
      });
      storyId = story.id;
      imageId = imgConn.id;
      setActiveConnection(settingsDir, otherActive.id);
    });

    const storyKey = formatCalibrationKey(storyId, "story-v1");
    const cases = [
      { label: "whitespace override", providerId: "   " },
      { label: "deleted override", providerId: "conn_does_not_exist" },
      { label: "image override", providerId: imageId },
    ];

    for (const testCase of cases) {
      const pt = seedPlaythrough(h.dataDir, testCase.label, {
        textProviderId: storyId,
        tokenCalibration: 1.8,
        tokenCalibrationKey: storyKey,
      });

      // Act
      requests.length = 0;
      const res = await postCloseChapter(h.app, pt.id, {
        openingMode: "continuation",
        providerId: testCase.providerId,
      });

      // Assert
      expect(res.statusCode).toBe(200);
      const chatUrls = requests
        .filter((r) => !r.isEmbedding)
        .map((r) => r.url);
      expect(chatUrls.length).toBeGreaterThanOrEqual(2);
      expect(
        chatUrls.every((url) => url.startsWith("http://story.local/v1/")),
      ).toBe(true);

      const payload = res.json() as CloseChapterResponse;
      const persisted = getPlaythroughRecord(h.dataDir, pt.id);
      expect(persisted).not.toBeNull();
      expect(payload.tokenUsage.contextWindow).toBe(12000);
      expect(persisted!.tokenCalibration).toBe(1.8);
      expect(persisted!.tokenCalibrationKey).toBe(storyKey);
    }
  });

  it("postCloseChapter_FourConsecutiveCrossProviderCloses_TriggersCompactionOnFourthWithoutCalibrationDrift", async () => {
    // Arrange
    let currentUsage: TokenUsagePayload = {
      prompt_tokens: 12000,
      completion_tokens: 40,
    };
    let compactionCalls = 0;
    const fetchMock = vi.fn(
      async (
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = requestUrlOf(input);
        const body = requestBodyOf(init);
        if (isEmbeddingRequest(url, body)) {
          return makeJsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
        }
        if (isCompactionRequest(body)) {
          compactionCalls += 1;
          return makeJsonResponse({
            choices: [
              { message: { content: COMPACTED_SUMMARY }, finish_reason: "stop" },
            ],
            usage: currentUsage,
          });
        }
        return makeJsonResponse({
          choices: [{ message: { content: MODEL_CONTENT }, finish_reason: "stop" }],
          usage: currentUsage,
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    let storyId = "";
    let chapterId = "";
    const h = await createHarness((settingsDir) => {
      const story = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_story",
          "Story",
          "story-v1",
          "http://story.local/v1",
          12000,
          1000,
        ),
      );
      const chapter = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_chapter",
          "Chapter",
          "chapter-v1",
          "http://chapter.local/v1",
          65536,
          2048,
        ),
      );
      storyId = story.id;
      chapterId = chapter.id;
      setActiveConnection(settingsDir, story.id);
    });

    const storyKey = formatCalibrationKey(storyId, "story-v1");
    const pt = seedPlaythrough(h.dataDir, "Four Consecutive Closes", {
      textProviderId: storyId,
      tokenCalibration: 2.4,
      tokenCalibrationKey: storyKey,
    });

    const wildPromptTokens = [12000, 200, 11000, 150];
    let lastPayload: CloseChapterResponse | undefined;

    // Act & Assert
    for (let closeIndex = 0; closeIndex < wildPromptTokens.length; closeIndex += 1) {
      if (closeIndex > 0) {
        appendVisibleMessages(h.dataDir, pt.id, 6, 100 + closeIndex * 10);
      }
      currentUsage = {
        prompt_tokens: wildPromptTokens[closeIndex],
        completion_tokens: 40,
      };

      const res = await postCloseChapter(h.app, pt.id, {
        openingMode: "continuation",
        providerId: chapterId,
      });

      expect(res.statusCode).toBe(200);
      const payload = res.json() as CloseChapterResponse;
      lastPayload = payload;

      expect(payload.state.tokenCalibration).toBe(2.4);
      expect(payload.state.tokenCalibrationKey).toBe(storyKey);
      expect(payload.tokenUsage.contextWindow).toBe(12000);
      expect(payload.tokenUsage.calibration).toBe(2.4);

      const expectedMetaCount = closeIndex < 3 ? 0 : 1;
      expect(payload.state.storyMetaSummaries?.length ?? 0).toBe(
        expectedMetaCount,
      );
      expect(payload.state.chapters?.length ?? 0).toBe(closeIndex + 1);
    }

    // First meta-summary fold (chapter 1 overflow at close 4) seeds directly with zero LLM calls.
    expect(compactionCalls).toBe(0);
    expect(lastPayload?.state.storyMetaSummaries?.[0].chapterIds).toEqual([
      lastPayload?.state.chapters?.[0].id,
    ]);
  });

  it("postCloseChapter_ConcurrentTextProviderSwitchDuringSummarize_DoesNotPersistStaleForeignCalibrationKey", async () => {
    // Arrange
    let storyId = "";
    let otherId = "";
    let ptId = "";
    let dataDirRef = "";
    let chatCallCount = 0;

    const fetchMock = vi.fn(
      async (
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = requestUrlOf(input);
        const body = requestBodyOf(init);
        if (isEmbeddingRequest(url, body)) {
          return makeJsonResponse({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
        }
        chatCallCount += 1;
        if (chatCallCount === 1) {
          expect(url.startsWith("http://story.local/v1/")).toBe(true);
          const current = getPlaythroughRecord(dataDirRef, ptId);
          if (!current) {
            throw new Error(`Expected playthrough ${ptId} on disk during summarize`);
          }
          current.textProviderId = otherId;
          delete current.tokenCalibration;
          delete current.tokenCalibrationKey;
          updatePlaythroughRecord(dataDirRef, current);
          return makeJsonResponse({
            choices: [{ message: { content: MODEL_CONTENT }, finish_reason: "stop" }],
          });
        }
        return makeJsonResponse({
          choices: [{ message: { content: MODEL_CONTENT }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4500, completion_tokens: 30 },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const h = await createHarness((settingsDir) => {
      const story = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_story",
          "Story",
          "story-v1",
          "http://story.local/v1",
          12000,
          1000,
        ),
      );
      const other = createConnection(
        settingsDir,
        makeTextDraft(
          "conn_other",
          "Other",
          "other-v1",
          "http://other.local/v1",
          16384,
          1024,
        ),
      );
      storyId = story.id;
      otherId = other.id;
      setActiveConnection(settingsDir, story.id);
    });

    dataDirRef = h.dataDir;
    const pt = seedPlaythrough(h.dataDir, "Concurrent Provider Switch", {
      textProviderId: storyId,
      tokenCalibration: 2.4,
      tokenCalibrationKey: formatCalibrationKey(storyId, "story-v1"),
    });
    ptId = pt.id;

    // Act
    const res = await postCloseChapter(h.app, pt.id, {
      openingMode: "continuation",
    });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(chatCallCount).toBe(2);
    const persisted = getPlaythroughRecord(h.dataDir, pt.id);
    expect(persisted).not.toBeNull();
    expect(persisted!.textProviderId).toBe(otherId);
    expect(persisted!.tokenCalibration).toBeUndefined();
    expect(persisted!.tokenCalibrationKey).toBeUndefined();
  });
});
