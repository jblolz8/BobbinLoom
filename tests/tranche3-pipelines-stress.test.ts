import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mutatePlaythroughWithPinnedImages } from "../src/server/imagePipeline";
import {
  isPendingImagePinned,
  sweepOrphansInDataDir,
} from "../src/server/imageStore";
import {
  extractChatChoice,
  runChatCompletion,
  runStructuredCompletion,
} from "../src/server/provider/structuredCompletion";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  playthroughImagesDir,
} from "../src/server/store";

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
});

const TEST_CONFIG: ResolvedProviderConfig = {
  providerId: "custom",
  label: "Test Provider",
  baseUrl: "http://localhost:1234/v1",
  apiKey: "test-key",
  model: "local-model",
  temperature: 0.7,
  maxTokens: 512,
  contextWindow: 32768,
  maxRetries: 4,
  timeoutMs: 5000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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

function generateExtractChatChoiceFuzzCases(
  seed: number,
  count: number,
): string[] {
  const rng = mulberry32(seed);
  const reasons: Array<string | null> = ["stop", "length", "content_filter", null];
  const pads = ["", " ", "  ", "\t", "\n", "\r\n", " \t\n "];
  const cases: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const category = i % 6;
    const reason = reasons[Math.floor(rng() * reasons.length)];

    if (category === 0) {
      // Truncated JSON fragments
      const template = JSON.stringify({
        choices: [
          {
            message: { content: `fragment-${Math.floor(rng() * 1000)}` },
            finish_reason: reason,
          },
        ],
      });
      const cut = Math.floor(rng() * Math.max(1, template.length - 1));
      cases.push(template.slice(0, cut));
    } else if (category === 1) {
      // Scalar JSON literals
      const pick = Math.floor(rng() * 5);
      if (pick === 0) cases.push("null");
      else if (pick === 1) cases.push("true");
      else if (pick === 2) cases.push("false");
      else if (pick === 3) cases.push(String(Math.floor(rng() * 10000) - 5000));
      else cases.push(JSON.stringify(`scalar-${Math.floor(rng() * 1000)}`));
    } else if (category === 2) {
      // Array roots
      const pick = Math.floor(rng() * 3);
      if (pick === 0) cases.push("[]");
      else if (pick === 1) {
        cases.push(JSON.stringify([Math.floor(rng() * 10), "two", null]));
      } else {
        cases.push(JSON.stringify([{ message: { content: "ignored" } }]));
      }
    } else if (category === 3) {
      // Missing / empty / null / non-array choices
      const variant = Math.floor(rng() * 5);
      if (variant === 0) cases.push("{}");
      else if (variant === 1) cases.push('{"choices":[]}');
      else if (variant === 2) cases.push('{"choices":null}');
      else if (variant === 3) cases.push('{"choices":"not-array"}');
      else cases.push(JSON.stringify({ choices: Math.floor(rng() * 99) }));
    } else if (category === 4) {
      // Null or absent message/content
      const variant = Math.floor(rng() * 3);
      if (variant === 0) {
        cases.push(
          JSON.stringify({
            choices: [{ message: { content: null }, finish_reason: reason }],
          }),
        );
      } else if (variant === 1) {
        cases.push(
          JSON.stringify({
            choices: [{ message: {}, finish_reason: reason }],
          }),
        );
      } else {
        cases.push(JSON.stringify({ choices: [{ finish_reason: reason }] }));
      }
    } else {
      // Padded content strings
      const left = pads[Math.floor(rng() * pads.length)];
      const right = pads[Math.floor(rng() * pads.length)];
      const core =
        rng() < 0.2
          ? ""
          : `payload-${Math.floor(rng() * 10000)}-${Math.floor(rng() * 99)}`;
      cases.push(
        JSON.stringify({
          choices: [
            {
              message: { content: `${left}${core}${right}` },
              finish_reason: reason,
            },
          ],
        }),
      );
    }
  }

  return cases;
}

type ExtractChatChoiceOutput = ReturnType<typeof extractChatChoice>;

const EXTRACT_CHAT_CHOICE_CASES: Array<[string, ExtractChatChoiceOutput]> = [
  ["", { rawContent: "", content: "", finishReason: null }],
  ["not-json", { rawContent: "", content: "", finishReason: null }],
  ["null", { rawContent: "", content: "", finishReason: null }],
  ["[1,2,3]", { rawContent: "", content: "", finishReason: null }],
  ["{}", { rawContent: "", content: "", finishReason: null }],
  ['{"choices":[]}', { rawContent: "", content: "", finishReason: null }],
  ['{"choices":null}', { rawContent: "", content: "", finishReason: null }],
  [
    '{"choices":"not-array"}',
    { rawContent: "", content: "", finishReason: null },
  ],
  [
    '{"choices":[{"message":{"content":null},"finish_reason":"length"}]}',
    { rawContent: "", content: "", finishReason: "length" },
  ],
  [
    '{"choices":[{"message":{"content":"  padded answer \\n"},"finish_reason":"stop"}]}',
    {
      rawContent: "  padded answer \n",
      content: "padded answer",
      finishReason: "stop",
    },
  ],
];

describe("tranche3 pipelines & structuredCompletion stress", () => {
  describe("extractChatChoice handles malformed JSON, non-object roots, missing/null choices, null content, and whitespace trimming", () => {
    it.each(EXTRACT_CHAT_CHOICE_CASES)(
      "normalizes edge payload case #%#",
      (rawOutput, expected) => {
        expect(extractChatChoice(rawOutput)).toEqual(expected);
      },
    );

    it("handles 100 deterministic mulberry32(9001) fuzz payloads exception-free with bit-identical repeatability", () => {
      const runAInputs = generateExtractChatChoiceFuzzCases(9001, 100);
      const runBInputs = generateExtractChatChoiceFuzzCases(9001, 100);

      expect(runAInputs).toHaveLength(100);
      expect(runAInputs).toEqual(runBInputs);

      for (let i = 0; i < runAInputs.length; i += 1) {
        const resultA = extractChatChoice(runAInputs[i]);
        const resultB = extractChatChoice(runBInputs[i]);

        expect(typeof resultA.rawContent).toBe("string");
        expect(resultA.content).toBe(resultA.rawContent.trim());
        expect(resultA).toEqual(resultB);
      }
    });
  });

  it("BUG-105: extractChatChoice handles non-string message.content (number / content-part array) without TypeError", () => {
    const numericResult = extractChatChoice(
      '{"choices":[{"message":{"content":123},"finish_reason":"stop"}]}',
    );
    expect(numericResult).toEqual({
      rawContent: "",
      content: "",
      finishReason: "stop",
    });

    const partArrayResult = extractChatChoice(
      '{"choices":[{"message":{"content":[{"type":"text","text":"hi"}]},"finish_reason":"stop"}]}',
    );
    expect(typeof partArrayResult.rawContent).toBe("string");
    expect(typeof partArrayResult.content).toBe("string");
    expect(partArrayResult.content).toBe(partArrayResult.rawContent.trim());
    expect(partArrayResult.finishReason).toBe("stop");
  });

  it("runStructuredCompletion short-circuits validateContent retries on finish_reason='length' when rejectOnLength is set, and respects pre-aborted AbortSignal", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            finish_reason: "length",
            message: { content: '{"partial":' },
          },
        ],
      }),
    );
    const parse = vi.fn((result: { content: string }) => result.content);

    await expect(
      runStructuredCompletion(
        TEST_CONFIG,
        fetchMock as unknown as typeof fetch,
        {
          messages: [{ role: "user", content: "Return JSON" }],
          validateContent: (c) => (c.includes('"ok"') ? null : "Missing ok"),
          rejectOnLength: "Truncated by length",
          parse,
        },
      ),
    ).rejects.toThrow("Truncated by length");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(parse).not.toHaveBeenCalled();

    const controller = new AbortController();
    controller.abort();
    const abortedFetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            finish_reason: "stop",
            message: { content: '{"ok":true}' },
          },
        ],
      }),
    );

    await expect(
      runStructuredCompletion(
        TEST_CONFIG,
        abortedFetchMock as unknown as typeof fetch,
        {
          messages: [{ role: "user", content: "Return JSON" }],
          parse: (r) => r.content,
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow();

    await expect(
      runChatCompletion(
        TEST_CONFIG,
        abortedFetchMock as unknown as typeof fetch,
        {
          messages: [{ role: "user", content: "Hello" }],
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow();

    expect(abortedFetchMock).toHaveBeenCalledTimes(0);
  });

  it("runStructuredCompletion capability-strip 400 + validateContent retry exhaustion calls parse once on final exhausted payload", async () => {
    const config: ResolvedProviderConfig = {
      ...TEST_CONFIG,
      maxRetries: 2,
    };
    let callCount = 0;
    const sentBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      callCount += 1;
      sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (callCount === 1) {
        return new Response("unsupported response_format", { status: 400 });
      }
      return jsonResponse({
        choices: [
          {
            finish_reason: "stop",
            message: { content: "still-bad" },
          },
        ],
      });
    });

    const parse = vi.fn(({ content }: { content: string }) => ({
      final: content,
    }));

    const output = await runStructuredCompletion(
      config,
      fetchMock as unknown as typeof fetch,
      {
        messages: [{ role: "user", content: "Return structured JSON" }],
        jsonObject: true,
        validateContent: () => "Always invalid",
        parse,
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(config.maxRetries + 2);
    expect(sentBodies[0].response_format).toEqual({ type: "json_object" });
    expect(sentBodies[1].response_format).toBeUndefined();
    expect(sentBodies[2].response_format).toBeUndefined();
    expect(sentBodies[3].response_format).toBeUndefined();

    expect(parse).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "still-bad",
        rawContent: "still-bad",
        finishReason: "stop",
        rawOutput: expect.any(String),
      }),
    );
    expect(output).toEqual({ final: "still-bad" });
  });

  it("mutatePlaythroughWithPinnedImages ref-counted overlapping same-hash commits and partial failure protect in-flight pins against concurrent sweepOrphansInDataDir", async () => {
    const root = mkdtempSync(join(tmpdir(), "bl-pipelines-stress-"));
    tempDirs.push(root);
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });

    const hermeticDirs = {
      personasDir: join(root, "personas"),
      charactersDir: join(root, "characters"),
    };
    const pt1 = createPlaythroughRecord(
      dataDir,
      "Pinned Playthrough 1",
      undefined,
      undefined,
      undefined,
      undefined,
      hermeticDirs,
    );
    const pt2 = createPlaythroughRecord(
      dataDir,
      "Pinned Playthrough 2",
      undefined,
      undefined,
      undefined,
      undefined,
      hermeticDirs,
    );

    const bytesA = Buffer.from("shared-image-payload-bytes");
    let fileA = "";

    let enteredResolve!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const releasePromise = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });

    let p1Settled = false;
    const p1 = mutatePlaythroughWithPinnedImages({
      dataDir,
      playthroughId: pt1.id,
      mutate: async (fresh, saveAndPin) => {
        expect(fresh).not.toBeNull();
        fileA = saveAndPin({ bytes: bytesA, mime: "image/webp" });
        enteredResolve();
        await releasePromise;
        fresh!.galleryImages = [
          {
            file: fileA,
            label: "p1",
            createdAt: new Date().toISOString(),
          },
        ];
        return { state: fresh!, result: fileA };
      },
    }).finally(() => {
      p1Settled = true;
    });

    try {
      await enteredPromise;
      expect(fileA).toMatch(/^[a-f0-9]{64}\.webp$/);

      // While p1 is paused prior to committing <pt1.id>.json, fileA is pinned and protected from sweep.
      expect(isPendingImagePinned(fileA)).toBe(true);
      expect(sweepOrphansInDataDir(dataDir, imagesDir)).toBe(0);
      expect(
        existsSync(join(playthroughImagesDir(dataDir, pt1.id), fileA)),
      ).toBe(true);

      // Overlapping pt2 save+pin increments refcount 1 -> 2, then throws -> decrements 2 -> 1.
      await expect(
        mutatePlaythroughWithPinnedImages({
          dataDir,
          playthroughId: pt2.id,
          mutate: (_fresh, saveAndPin) => {
            const pt2File = saveAndPin({ bytes: bytesA, mime: "image/webp" });
            expect(pt2File).toBe(fileA);
            throw new Error("pt2 commit aborted");
          },
        }),
      ).rejects.toThrow("pt2 commit aborted");

      // Immediately after pt2 aborts while p1 is still paused, refcount remains 1 (still pinned).
      expect(isPendingImagePinned(fileA)).toBe(true);
      expect(sweepOrphansInDataDir(dataDir, imagesDir)).toBe(0);
      expect(
        existsSync(join(playthroughImagesDir(dataDir, pt1.id), fileA)),
      ).toBe(true);

      // Release p1: commits galleryImages reference and unpins 1 -> 0.
      releaseResolve();
      const committedFile = await p1;
      expect(committedFile).toBe(fileA);
      expect(isPendingImagePinned(fileA)).toBe(false);

      // Final sweep removes pt2's unreferenced copy of fileA while keeping pt1's committed copy.
      expect(sweepOrphansInDataDir(dataDir, imagesDir)).toBe(1);
      expect(
        existsSync(join(playthroughImagesDir(dataDir, pt1.id), fileA)),
      ).toBe(true);
      expect(
        existsSync(join(playthroughImagesDir(dataDir, pt2.id), fileA)),
      ).toBe(false);
      expect(
        getPlaythroughRecord(dataDir, pt1.id)?.galleryImages?.map(
          (img) => img.file,
        ),
      ).toEqual([fileA]);
    } finally {
      if (!p1Settled) {
        releaseResolve();
        await p1.catch(() => {});
      }
    }
  });
});
