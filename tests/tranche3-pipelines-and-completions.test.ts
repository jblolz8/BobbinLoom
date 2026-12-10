import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseBrainstormReply } from "../src/engine/brainstorm";
import { mutatePlaythroughWithPinnedImages } from "../src/server/imagePipeline";
import { isPendingImagePinned } from "../src/server/imageStore";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import {
  formatLengthTruncationHint,
  runChatCompletion,
  runStructuredCompletion,
} from "../src/server/provider/structuredCompletion";
import { settingsRoutes } from "../src/server/routes/settings";
import { createPlaythroughRecord } from "../src/server/store";

const tempDirs: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const TEST_CONFIG: ResolvedProviderConfig = {
  providerId: "test-conn",
  label: "Test Conn",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "test-model",
  apiKey: "sk-test",
  temperature: 0.7,
  maxTokens: 1024,
  contextWindow: 32768,
  timeoutMs: 5000,
  maxRetries: 2,
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Tranche 3 — structuredCompletion.ts, imagePipeline.ts & settings storage routes", () => {
  it("runStructuredCompletion surfaces actionable truncation error on finish_reason='length'", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        choices: [
          {
            finish_reason: "length",
            message: { content: '{"partial": true' },
          },
        ],
      }),
    );

    await expect(
      runStructuredCompletion(TEST_CONFIG, fetchMock, {
        messages: [{ role: "user", content: "Summarize" }],
        jsonObject: true,
        rejectOnLength:
          "summarizeChapter: truncated (finish_reason='length'). Increase Max Tokens.",
        parse: ({ content }) => JSON.parse(content),
      }),
    ).rejects.toThrow(/finish_reason='length'/);

    expect(formatLengthTruncationHint("length", "sentence")).toContain(
      "Max Tokens",
    );
    expect(formatLengthTruncationHint("stop", "sentence")).toBe("");
  });

  it("runStructuredCompletion retries on pre-retry validateContent failure and runChatCompletion preserves non-JSON fenced brainstorm output", async () => {
    let calls = 0;
    const retryFetch = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        return makeJsonResponse({
          choices: [{ finish_reason: "stop", message: { content: "not json" } }],
        });
      }
      return makeJsonResponse({
        choices: [
          {
            finish_reason: "stop",
            message: { content: '{"value":"recovered"}' },
          },
        ],
      });
    });

    const parsed = await runStructuredCompletion(TEST_CONFIG, retryFetch, {
      messages: [{ role: "user", content: "Return json" }],
      jsonObject: true,
      validateContent: (content) =>
        content.includes('"value"') ? null : "Missing value field",
      parse: ({ content }) => JSON.parse(content) as { value: string },
    });
    expect(parsed).toEqual({ value: "recovered" });
    expect(calls).toBe(2);

    const brainstormText = [
      "Here is a sharper personality angle for Mira.",
      "",
      "```json",
      '{ "proposedChanges": { "sections": [ { "header": "Personality", "body": "- Disciplined and wry" } ] } }',
      "```",
    ].join("\n");
    const brainstormFetch = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        choices: [
          { finish_reason: "stop", message: { content: brainstormText } },
        ],
      }),
    );

    const raw = await runChatCompletion(TEST_CONFIG, brainstormFetch, {
      messages: [{ role: "user", content: "Brainstorm" }],
    });
    const reply = parseBrainstormReply(raw.content, ["Personality"]);
    expect(reply.reply).toContain("sharper personality angle");
    expect(reply.proposedChanges?.sections).toEqual([
      { header: "Personality", body: "- Disciplined and wry" },
    ]);
  });

  it("mutatePlaythroughWithPinnedImages pins during commit and always unpins on both success and thrown error", async () => {
    const dir = makeDir("bl-t3-pin-");
    const pt = createPlaythroughRecord(dir, "Image Pin Safety");
    let savedSuccessFile = "";
    let wasPinnedDuringSuccess = false;

    const okFile = await mutatePlaythroughWithPinnedImages({
      dataDir: dir,
      playthroughId: pt.id,
      mutate: (fresh, saveAndPin) => {
        const file = saveAndPin({
          bytes: Buffer.from("fake-webp-success-bytes"),
          mime: "image/webp",
        });
        savedSuccessFile = file;
        wasPinnedDuringSuccess = isPendingImagePinned(file);
        return { state: fresh ?? undefined, result: file };
      },
    });
    expect(okFile).toBe(savedSuccessFile);
    expect(wasPinnedDuringSuccess).toBe(true);
    expect(isPendingImagePinned(savedSuccessFile)).toBe(false);

    let savedErrorFile = "";
    let wasPinnedDuringError = false;
    await expect(
      mutatePlaythroughWithPinnedImages({
        dataDir: dir,
        playthroughId: pt.id,
        mutate: (_fresh, saveAndPin) => {
          const file = saveAndPin({
            bytes: Buffer.from("fake-webp-error-bytes"),
            mime: "image/webp",
          });
          savedErrorFile = file;
          wasPinnedDuringError = isPendingImagePinned(file);
          throw new Error("Simulated commit crash");
        },
      }),
    ).rejects.toThrow("Simulated commit crash");
    expect(wasPinnedDuringError).toBe(true);
    expect(isPendingImagePinned(savedErrorFile)).toBe(false);
  });

  it("relocated settingsRoutes serves GET /api/settings/storage and POST /api/settings/storage/cleanup-backups", async () => {
    const root = makeDir("bl-t3-storage-");
    const app = Fastify();
    await app.register(settingsRoutes, {
      dataDir: join(root, "playthroughs"),
      imagesDir: join(root, "images"),
      settingsDir: root,
      charactersDir: join(root, "characters"),
      personasDir: join(root, "personas"),
      lorebooksDir: join(root, "lorebooks"),
    });
    try {
      const storageRes = await app.inject({
        method: "GET",
        url: "/api/settings/storage",
      });
      expect(storageRes.statusCode).toBe(200);
      expect(typeof (storageRes.json() as { totalBytes: number }).totalBytes).toBe(
        "number",
      );

      const cleanupRes = await app.inject({
        method: "POST",
        url: "/api/settings/storage/cleanup-backups",
      });
      expect(cleanupRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
