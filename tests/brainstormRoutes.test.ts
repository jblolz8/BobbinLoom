import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getBrainstormSession,
  saveBrainstormDraft,
} from "../src/client/api/characters";
import { saveScenarioBrainstormDraft } from "../src/client/api/scenarios";
import { ApiError, parseApiErrorMessage, request } from "../src/client/api/client";
import { saveAppSettings } from "../src/server/appSettingsStore";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import { requestWithRetry, TimeoutError } from "../src/server/provider/openaiClient";
import { selectMessagesForBudget } from "../src/server/provider/promptBuilder";
import { characterRoutes } from "../src/server/routes/characters";
import { scenarioRoutes } from "../src/server/routes/scenarios";
import { sendAiRouteError } from "../src/server/routes/helpers";
import {
  brainstormDraftPath,
  brainstormSessionPath,
} from "../src/server/brainstormSessions";
import {
  createCharacterTemplateRecord,
  createScenario,
} from "../src/server/store";
import { findFolderContainingId } from "../src/server/stores/shared";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test-provider",
    label: "Test Provider",
    apiKey: "test-key",
    baseUrl: "http://localhost:9999/v1",
    model: "test-model",
    temperature: 0.7,
    maxTokens: 1024,
    contextWindow: 4096,
    timeoutMs: 50,
    maxRetries: 2,
    ...overrides,
  };
}

function makeMockReply() {
  let statusCode = 200;
  let payload: unknown = null;
  const reply = {
    code(c: number) {
      statusCode = c;
      return reply;
    },
    send(body: unknown) {
      payload = body;
      return reply;
    },
  };
  return {
    reply: reply as unknown as Parameters<typeof sendAiRouteError>[0],
    getStatus: () => statusCode,
    getPayload: () => payload,
  };
}

describe("ApiError, parseApiErrorMessage, and getBrainstormSession error semantics", () => {
  it("unwraps Fastify JSON { error } into a clean message while preserving rawBody", async () => {
    const raw = JSON.stringify({
      error: "Brainstorming failed: bad gateway",
      code: "E_GW",
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () => new Response(raw, { status: 502 }),
    ) as unknown as typeof fetch;
    try {
      await expect(request("/api/characters/brainstorm")).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 502 &&
          err.message === "Brainstorming failed: bad gateway" &&
          err.rawBody === raw,
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("falls back to plain text or status when body is not JSON", () => {
    expect(parseApiErrorMessage("plain error", 500)).toBe("plain error");
    expect(parseApiErrorMessage("", 504, "Export failed")).toBe("Export failed");
  });

  it("getBrainstormSession returns null on 404 but rejects on 500 or network failure", async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "No brainstorm session" }), {
            status: 404,
          }),
      ) as unknown as typeof fetch;
      await expect(getBrainstormSession("char_missing")).resolves.toBeNull();

      globalThis.fetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Disk I/O error" }), {
            status: 500,
          }),
      ) as unknown as typeof fetch;
      await expect(getBrainstormSession("char_broken")).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 500 &&
          err.message === "Disk I/O error",
      );

      globalThis.fetch = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch;
      await expect(getBrainstormSession("char_offline")).rejects.toThrow(
        "Failed to fetch",
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("TimeoutError vs client abort across openaiClient and sendAiRouteError", () => {
  it("throws TimeoutError without retrying when internal timeoutMs expires", async () => {
    const fetchImpl = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    );

    await expect(
      requestWithRetry(
        makeConfig({ timeoutMs: 25, maxRetries: 2 }),
        fetchImpl as unknown as typeof fetch,
        { model: "m", messages: [] },
      ),
    ).rejects.toBeInstanceOf(TimeoutError);

    // Must not burn a second timeout cycle retrying an upstream timeout.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("prioritizes external client AbortSignal over TimeoutError and does not retry", async () => {
    const external = new AbortController();
    const fetchImpl = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    );

    const promise = requestWithRetry(
      makeConfig({ timeoutMs: 2000, maxRetries: 2 }),
      fetchImpl as unknown as typeof fetch,
      { model: "m", messages: [] },
      "/chat/completions",
      undefined,
      external.signal,
    );
    external.abort();

    await expect(promise).rejects.toSatisfy(
      (err: unknown) => !(err instanceof TimeoutError),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("maps client abort -> 499, TimeoutError -> 504, and other errors -> 502", () => {
    const abortedController = new AbortController();
    abortedController.abort();
    const r1 = makeMockReply();
    sendAiRouteError(
      r1.reply,
      abortedController,
      "Brainstorming",
      new Error("anything"),
    );
    expect(r1.getStatus()).toBe(499);
    expect(r1.getPayload()).toEqual({ error: "Request aborted" });

    const liveController = new AbortController();
    const r2 = makeMockReply();
    sendAiRouteError(
      r2.reply,
      liveController,
      "Brainstorming",
      new TimeoutError(30_000),
    );
    expect(r2.getStatus()).toBe(504);
    expect(r2.getPayload()).toEqual({
      error: "Brainstorming timed out: Provider request timed out after 30s",
    });

    const r3 = makeMockReply();
    // Even if upstream text mentions "abort", a non-aborted client controller must NOT become 499.
    sendAiRouteError(
      r3.reply,
      liveController,
      "Brainstorming",
      new Error("upstream socket aborted"),
    );
    expect(r3.getStatus()).toBe(502);
    expect(r3.getPayload()).toEqual({
      error: "Brainstorming failed: upstream socket aborted",
    });
  });
});

describe("selectMessagesForBudget and brainstormCharacter token/budget/truncation handling", () => {
  it("trims oldest history turns to fit budget while preserving the latest exchange", () => {
    const msgs = [
      { role: "user" as const, content: "a".repeat(400) },
      { role: "assistant" as const, content: "b".repeat(400) },
      { role: "user" as const, content: "c".repeat(40) },
      { role: "assistant" as const, content: "d".repeat(40) },
    ];
    const { history, droppedChars } = selectMessagesForBudget(msgs, 50, 1, 2);
    expect(history).toEqual(msgs.slice(2));
    expect(droppedChars).toBe(800);
  });

  it("strips any orphaned leading assistant message after budget trimming so role alternation stays valid", async () => {
    let sentMessages: Array<{ role: string; content: string }> = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      sentMessages = parsed.messages;
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "Ok." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const provider = new OpenAICompatibleProvider(
      makeConfig({ maxTokens: 500, contextWindow: 1600 }),
      fetchImpl as unknown as typeof fetch,
    );

    // Huge first user message + tiny assistant reply + trailing exchange forces budget trim
    // to drop the huge user turn while initially keeping the tiny assistant reply at index 0.
    await provider.brainstormCharacter({
      character: { name: "Mira", content: "[Species]: Elf" },
      chatHistory: [
        { role: "user", content: "x".repeat(4000) },
        { role: "assistant", content: "short reply" },
        { role: "user", content: "follow up" },
        { role: "assistant", content: "ok" },
      ],
      userMessage: "Final question",
    });

    expect(sentMessages[0]?.role).toBe("system");
    // First non-system message must NEVER be `assistant`.
    expect(sentMessages[1]?.role).toBe("user");
    expect(sentMessages[sentMessages.length - 1]?.content).toBe(
      "Final question",
    );
  });

  it("handles zero history budget cleanly and omits truncation warning when a proposal parsed", async () => {
    let sentMessages: Array<{ role: string; content: string }> = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      sentMessages = parsed.messages;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: {
                content:
                  'Updated likes.\n```json\n{"proposedChanges":{"tags":["elf"]}}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    // Tight context window forces historyBudget === 0.
    const provider = new OpenAICompatibleProvider(
      makeConfig({ maxTokens: 800, contextWindow: 800 }),
      fetchImpl as unknown as typeof fetch,
    );

    const result = await provider.brainstormCharacter({
      character: { name: "Mira", content: "[Species]: Elf" },
      chatHistory: [
        { role: "user", content: "old" },
        { role: "assistant", content: "old reply" },
        { role: "user", content: "recent" },
        { role: "assistant", content: "recent reply" },
      ],
      userMessage: "Trim tags",
    });

    expect(sentMessages[0]?.role).toBe("system");
    expect(sentMessages[1]?.role).toBe("user");
    expect(sentMessages[sentMessages.length - 1]?.content).toBe("Trim tags");
    expect(result.proposedChanges?.tags).toEqual(["elf"]);
    expect(result.reply).not.toContain("max token limit");
  });

  it("respects small config.maxTokens, trims oversized history, and surfaces finish_reason === length", async () => {
    let sentBody: Record<string, unknown> | null = null;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: {
                content:
                  "<think>internal reasoning</think>Partial reply cut off before fence.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const provider = new OpenAICompatibleProvider(
      makeConfig({ maxTokens: 900, contextWindow: 2500 }),
      fetchImpl as unknown as typeof fetch,
    );

    const longHistory = Array.from({ length: 12 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `turn ${i}: ${"x".repeat(600)}`,
    }));

    const result = await provider.brainstormCharacter({
      character: { name: "Mira", content: "[Species]: Elf" },
      chatHistory: longHistory,
      userMessage: "Expand her backstory",
    });

    expect(sentBody).not.toBeNull();
    expect(sentBody!.max_tokens).toBe(900);
    const sentMessages = sentBody!.messages as Array<{
      role: string;
      content: string;
    }>;
    // System + trimmed history (< 12) + user message
    expect(sentMessages.length).toBeLessThan(14);
    expect(sentMessages[0]!.role).toBe("system");
    expect(sentMessages[1]!.role).toBe("user");
    expect(sentMessages[sentMessages.length - 1]!.content).toBe(
      "Expand her backstory",
    );

    expect(result.reply).not.toContain("<think>");
    expect(result.reply).toContain("Partial reply cut off before fence.");
    expect(result.reply).toContain("max token limit");
  });
});

describe("Fastify character brainstorm routes", () => {
  it("handles GET/PUT/DELETE brainstorm session lifecycle and resolves brainstormTextProviderId on POST", async () => {
    const charactersDir = makeTempDir("bobbinloom-route-chars-");
    const settingsDir = makeTempDir("bobbinloom-route-settings-");
    const created = createCharacterTemplateRecord("Route Test", charactersDir);

    saveAppSettings(settingsDir, {
      brainstormTextProviderId: "stored-override-id",
    });

    const requestedProviderIds: Array<string | undefined> = [];
    const mockProviderManager = {
      getProvider: vi.fn((providerId?: string) => {
        requestedProviderIds.push(providerId);
        return {
          brainstormCharacter: vi.fn(async () => ({
            reply: "Hello from mock brainstorm",
            model: "mock-model",
          })),
        } as unknown as ReturnType<
          NonNullable<Parameters<typeof characterRoutes>[1]["providerManager"]>["getProvider"]
        >;
      }),
      getTagProvider: vi.fn(),
    };

    const app = Fastify();
    await app.register(characterRoutes, {
      charactersDir,
      settingsDir,
      providerManager: mockProviderManager as never,
    });
    await app.ready();

    try {
      // Missing session returns 404.
      const missingRes = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(missingRes.statusCode).toBe(404);

      // PUT persists usable messages and drops malformed entries.
      const putRes = await app.inject({
        method: "PUT",
        url: `/api/characters/${created.id}/brainstorm`,
        payload: {
          messages: [
            { id: "m1", role: "user", content: "Idea please" },
            { bad: true },
          ],
        },
      });
      expect(putRes.statusCode).toBe(200);
      expect(putRes.json().messages).toEqual([
        { id: "m1", role: "user", content: "Idea please" },
      ]);

      // GET reads back the stored session.
      const getRes = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json().messages).toHaveLength(1);

      // DELETE clears it so subsequent GET returns 404.
      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(delRes.statusCode).toBe(200);
      const afterDel = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(afterDel.statusCode).toBe(404);

      // POST without providerId falls back to stored `brainstormTextProviderId`.
      const postRes = await app.inject({
        method: "POST",
        url: "/api/characters/brainstorm",
        payload: {
          character: { name: "Route Test", content: "[Species]: Elf" },
          chatHistory: [],
          userMessage: "Refine personality",
        },
      });
      expect(postRes.statusCode).toBe(200);
      expect(postRes.json().reply).toBe("Hello from mock brainstorm");
      expect(requestedProviderIds).toEqual(["stored-override-id"]);
    } finally {
      await app.close();
    }
  });

  it("forwards all 8 original CCv2 fields through POST /api/characters/brainstorm and formats them via formatOriginalCcv2Reference when includeOriginalCard is true", async () => {
    const charactersDir = makeTempDir("bobbinloom-route-ccv2-chars-");
    const settingsDir = makeTempDir("bobbinloom-route-ccv2-settings-");

    const capturedSystemPrompts: string[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      capturedSystemPrompts.push(parsed.messages[0]?.content ?? "");
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "Synced." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const provider = new OpenAICompatibleProvider(
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    const mockProviderManager = {
      getProvider: vi.fn(() => provider),
      getTagProvider: vi.fn(),
    };

    const app = Fastify();
    await app.register(characterRoutes, {
      charactersDir,
      settingsDir,
      providerManager: mockProviderManager as never,
    });
    await app.ready();

    const fullCharacterPayload = {
      name: "Mira",
      content: "[Species]: Elf",
      creatorNotes: "Current note",
      tags: ["elf"],
      ccv2Content: "CHAR_ORIG_DESC",
      scenario: "CHAR_ORIG_SCENARIO",
      personality: "CHAR_ORIG_PERSONALITY",
      mesExample: "CHAR_ORIG_MES_EXAMPLE",
      firstMes: "CHAR_ORIG_FIRST_MES",
      alternateGreetings: ["CHAR_ORIG_ALT_1", "CHAR_ORIG_ALT_2"],
      ccv2CreatorNotes: "CHAR_ORIG_CREATOR_NOTES",
      ccv2Tags: ["orig_tag_1", "orig_tag_2"],
    };

    try {
      const withRes = await app.inject({
        method: "POST",
        url: "/api/characters/brainstorm",
        payload: {
          character: fullCharacterPayload,
          chatHistory: [],
          userMessage: "Compare to source card",
          includeOriginalCard: true,
        },
      });
      expect(withRes.statusCode).toBe(200);

      const withoutRes = await app.inject({
        method: "POST",
        url: "/api/characters/brainstorm",
        payload: {
          character: fullCharacterPayload,
          chatHistory: [],
          userMessage: "Ignore source card",
          includeOriginalCard: false,
        },
      });
      expect(withoutRes.statusCode).toBe(200);

      const promptWith = capturedSystemPrompts[0]!;
      expect(promptWith).toContain("--- ORIGINAL CCV2 CARD (REFERENCE) ---");
      expect(promptWith).toContain("[Original Description]\nCHAR_ORIG_DESC");
      expect(promptWith).toContain("[Original Scenario]\nCHAR_ORIG_SCENARIO");
      expect(promptWith).toContain(
        "[Original Personality]\nCHAR_ORIG_PERSONALITY",
      );
      expect(promptWith).toContain(
        "[Original Example Dialogue]\nCHAR_ORIG_MES_EXAMPLE",
      );
      expect(promptWith).toContain(
        "[Original First Message]\nCHAR_ORIG_FIRST_MES",
      );
      expect(promptWith).toContain("[Original Alternate Greetings]");
      expect(promptWith).toContain("CHAR_ORIG_ALT_1");
      expect(promptWith).toContain("CHAR_ORIG_ALT_2");
      expect(promptWith).toContain(
        "[Original Creator Notes]\nCHAR_ORIG_CREATOR_NOTES",
      );
      expect(promptWith).toContain("[Original Tags]\norig_tag_1, orig_tag_2");

      const promptWithout = capturedSystemPrompts[1]!;
      expect(promptWithout).not.toContain(
        "--- ORIGINAL CCV2 CARD (REFERENCE) ---",
      );
      expect(promptWithout).not.toContain("CHAR_ORIG_DESC");
      expect(promptWithout).not.toContain("CHAR_ORIG_SCENARIO");
      expect(promptWithout).not.toContain("CHAR_ORIG_PERSONALITY");
      expect(promptWithout).not.toContain("CHAR_ORIG_MES_EXAMPLE");
      expect(promptWithout).not.toContain("CHAR_ORIG_FIRST_MES");
      expect(promptWithout).not.toContain("CHAR_ORIG_ALT_1");
      expect(promptWithout).not.toContain("CHAR_ORIG_CREATOR_NOTES");
      expect(promptWithout).not.toContain("orig_tag_1");
    } finally {
      await app.close();
    }
  });

  it("strips unsupported scenario-only keys (summary, firstMes, alternateGreetings) from brainstormCharacter proposedChanges", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: [
                    "Adjusted greeting and name.",
                    "```json",
                    JSON.stringify({
                      proposedChanges: {
                        name: "Mira Vale",
                        summary: "Should be stripped",
                        firstMes: "Should not overwrite hidden Interop tab",
                        alternateGreetings: ["Should be stripped too"],
                      },
                    }),
                    "```",
                  ].join("\n"),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: [
                    "Only greeting edits.",
                    "```json",
                    JSON.stringify({
                      proposedChanges: {
                        summary: "Only summary",
                        firstMes: "Only greeting",
                        alternateGreetings: [],
                      },
                    }),
                    "```",
                  ].join("\n"),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const provider = new OpenAICompatibleProvider(
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    const mixed = await provider.brainstormCharacter({
      character: { name: "Mira", content: "[Species]: Elf" },
      chatHistory: [],
      userMessage: "Tweak name and greetings",
    });
    expect(mixed.proposedChanges).toEqual({ name: "Mira Vale" });
    expect(mixed.proposedChanges).not.toHaveProperty("summary");
    expect(mixed.proposedChanges).not.toHaveProperty("firstMes");
    expect(mixed.proposedChanges).not.toHaveProperty("alternateGreetings");

    const onlyUnsupported = await provider.brainstormCharacter({
      character: { name: "Mira", content: "[Species]: Elf" },
      chatHistory: [],
      userMessage: "Tweak greetings only",
    });
    expect(onlyUnsupported.proposedChanges).toBeUndefined();
  });
});

describe("Brainstorm draft sidecar HTTP routes & client API helpers (Characters & Scenarios)", () => {
  it("supports PUT draft, GET transparent merge (with and without session.json), empty clear semantics, 404 unknown ID, and DELETE keeping draft intact for Characters", async () => {
    const charactersDir = makeTempDir("bobbinloom-draft-chars-");
    const settingsDir = makeTempDir("bobbinloom-draft-char-settings-");
    const created = createCharacterTemplateRecord("Draft Char", charactersDir);

    const app = Fastify();
    await app.register(characterRoutes, { charactersDir, settingsDir });
    await app.ready();

    try {
      // Unknown ID -> 404
      const unknownPut = await app.inject({
        method: "PUT",
        url: "/api/characters/char_missing/brainstorm/draft",
        payload: { content: "nope" },
      });
      expect(unknownPut.statusCode).toBe(404);

      // Invalid body -> 400
      const badPut = await app.inject({
        method: "PUT",
        url: `/api/characters/${created.id}/brainstorm/draft`,
        payload: { content: 123 },
      });
      expect(badPut.statusCode).toBe(400);

      // PUT draft when no session.json exists yet
      const put1 = await app.inject({
        method: "PUT",
        url: `/api/characters/${created.id}/brainstorm/draft`,
        payload: { content: "Draft before any message" },
      });
      expect(put1.statusCode).toBe(200);
      const put1Body = put1.json();
      expect(put1Body.ok).toBe(true);
      expect(typeof put1Body.draftUpdatedAt).toBe("string");

      // GET returns { messages: [], draft, draftUpdatedAt } even without session.json
      const getDraftOnly = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(getDraftOnly.statusCode).toBe(200);
      expect(getDraftOnly.json()).toMatchObject({
        messages: [],
        draft: "Draft before any message",
        draftUpdatedAt: put1Body.draftUpdatedAt,
      });

      // Add a session, then GET transparently merges both messages + draft
      await app.inject({
        method: "PUT",
        url: `/api/characters/${created.id}/brainstorm`,
        payload: {
          messages: [{ id: "m1", role: "user", content: "Hello" }],
        },
      });
      const getMerged = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(getMerged.statusCode).toBe(200);
      expect(getMerged.json()).toMatchObject({
        messages: [{ id: "m1", role: "user", content: "Hello" }],
        draft: "Draft before any message",
        draftUpdatedAt: put1Body.draftUpdatedAt,
      });

      // DELETE session removes session.json ONLY and leaves draft.json untouched!
      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(delRes.statusCode).toBe(200);
      const getAfterDelete = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(getAfterDelete.statusCode).toBe(200);
      expect(getAfterDelete.json()).toMatchObject({
        messages: [],
        draft: "Draft before any message",
        draftUpdatedAt: put1Body.draftUpdatedAt,
      });

      // PUT empty string persists { draft: "", draftUpdatedAt } for multi-device clear
      const putClear = await app.inject({
        method: "PUT",
        url: `/api/characters/${created.id}/brainstorm/draft`,
        payload: { content: "" },
      });
      expect(putClear.statusCode).toBe(200);
      const clearBody = putClear.json();
      expect(Date.parse(clearBody.draftUpdatedAt)).toBeGreaterThan(
        Date.parse(put1Body.draftUpdatedAt),
      );
      const getAfterClear = await app.inject({
        method: "GET",
        url: `/api/characters/${created.id}/brainstorm`,
      });
      expect(getAfterClear.statusCode).toBe(200);
      expect(getAfterClear.json()).toMatchObject({
        messages: [],
        draft: "",
        draftUpdatedAt: clearBody.draftUpdatedAt,
      });
    } finally {
      await app.close();
    }
  });

  it("supports identical brainstorm draft contract on Scenario routes", async () => {
    const scenariosDir = makeTempDir("bobbinloom-draft-scens-");
    const settingsDir = makeTempDir("bobbinloom-draft-scen-settings-");
    const created = createScenario(
      { name: "Draft Scenario", content: "World details" },
      scenariosDir,
    );

    const app = Fastify();
    await app.register(scenarioRoutes, { scenariosDir, settingsDir });
    await app.ready();

    try {
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/scenarios/scen_missing/brainstorm/draft",
            payload: { content: "nope" },
          })
        ).statusCode,
      ).toBe(404);

      const put1 = await app.inject({
        method: "PUT",
        url: `/api/scenarios/${created.id}/brainstorm/draft`,
        payload: { content: "Scenario composer draft" },
      });
      expect(put1.statusCode).toBe(200);
      const { draftUpdatedAt } = put1.json();

      const getDraftOnly = await app.inject({
        method: "GET",
        url: `/api/scenarios/${created.id}/brainstorm`,
      });
      expect(getDraftOnly.statusCode).toBe(200);
      expect(getDraftOnly.json()).toMatchObject({
        messages: [],
        draft: "Scenario composer draft",
        draftUpdatedAt,
      });

      await app.inject({
        method: "PUT",
        url: `/api/scenarios/${created.id}/brainstorm`,
        payload: {
          messages: [{ id: "s1", role: "user", content: "Expand map" }],
        },
      });
      const getMerged = await app.inject({
        method: "GET",
        url: `/api/scenarios/${created.id}/brainstorm`,
      });
      expect(getMerged.statusCode).toBe(200);
      expect(getMerged.json()).toMatchObject({
        messages: [{ id: "s1", role: "user", content: "Expand map" }],
        draft: "Scenario composer draft",
        draftUpdatedAt,
      });

      // DELETE session leaves draft.json intact
      await app.inject({
        method: "DELETE",
        url: `/api/scenarios/${created.id}/brainstorm`,
      });
      const afterDel = await app.inject({
        method: "GET",
        url: `/api/scenarios/${created.id}/brainstorm`,
      });
      expect(afterDel.statusCode).toBe(200);
      expect(afterDel.json()).toMatchObject({
        messages: [],
        draft: "Scenario composer draft",
        draftUpdatedAt,
      });
    } finally {
      await app.close();
    }
  });

  it("saveBrainstormDraft and saveScenarioBrainstormDraft send PUT with optional keepalive: true", async () => {
    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ ok: true, draftUpdatedAt: "2026-12-25T10:00:00.000Z" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    try {
      await saveBrainstormDraft("char_42", "char text", { keepalive: true });
      await saveScenarioBrainstormDraft("scen_99", "scen text");

      expect(calls[0]?.url).toBe("/api/characters/char_42/brainstorm/draft");
      expect(calls[0]?.init?.method).toBe("PUT");
      expect(calls[0]?.init?.keepalive).toBe(true);
      expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
        content: "char text",
      });

      expect(calls[1]?.url).toBe("/api/scenarios/scen_99/brainstorm/draft");
      expect(calls[1]?.init?.method).toBe("PUT");
      expect(calls[1]?.init?.keepalive).toBeUndefined();
      expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
        content: "scen text",
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("PutDraftWithExistingOrCorruptSession_NeverRewritesOrQuarantinesSessionJson", async () => {
    // Arrange
    const charactersDir = makeTempDir("bobbinloom-draft-iso-chars-");
    const scenariosDir = makeTempDir("bobbinloom-draft-iso-scens-");
    const settingsDir = makeTempDir("bobbinloom-draft-iso-settings-");

    const char = createCharacterTemplateRecord("Isolation Char", charactersDir);
    const scen = createScenario(
      { name: "Isolation Scenario", content: "World details" },
      scenariosDir,
    );

    const charFolder = findFolderContainingId(charactersDir, char.id)!;
    const scenFolder = findFolderContainingId(scenariosDir, scen.id)!;
    expect(charFolder).toBeTruthy();
    expect(scenFolder).toBeTruthy();

    const charSessionFile = brainstormSessionPath(charFolder);
    const rawBefore =
      '{"v":1,"updatedAt":"2020-01-01T00:00:00.000Z","messages":[{"id":"m1","role":"user","content":"Keep bytes"}]}';
    mkdirSync(dirname(charSessionFile), { recursive: true });
    writeFileSync(charSessionFile, rawBefore, "utf8");

    const scenSessionFile = brainstormSessionPath(scenFolder);
    mkdirSync(dirname(scenSessionFile), { recursive: true });
    writeFileSync(scenSessionFile, "{corrupt", "utf8");

    const app = Fastify();
    await app.register(characterRoutes, {
      charactersDir,
      scenariosDir,
      settingsDir,
    });
    await app.register(scenarioRoutes, { scenariosDir, settingsDir });

    try {
      await app.ready();

      // Act & Assert — Character sidecar isolation
      const charPut1 = await app.inject({
        method: "PUT",
        url: `/api/characters/${char.id}/brainstorm/draft`,
        payload: { content: "Hot keystroke" },
      });
      expect(charPut1.statusCode).toBe(200);
      expect(charPut1.json()).toEqual({
        ok: true,
        draftUpdatedAt: expect.any(String),
      });

      const charPut2 = await app.inject({
        method: "PUT",
        url: `/api/characters/${char.id}/brainstorm/draft`,
        payload: { content: "" },
      });
      expect(charPut2.statusCode).toBe(200);
      expect(charPut2.json()).toEqual({
        ok: true,
        draftUpdatedAt: expect.any(String),
      });

      expect(readFileSync(charSessionFile, "utf8")).toBe(rawBefore);
      expect(
        readdirSync(charFolder).filter((entry) => entry.includes(".bak")),
      ).toEqual([]);
      expect(
        readdirSync(join(charFolder, "brainstorm")).filter((entry) =>
          entry.includes(".bak"),
        ),
      ).toEqual([]);

      // Act & Assert — Scenario corrupt-session independence
      const scenPut = await app.inject({
        method: "PUT",
        url: `/api/scenarios/${scen.id}/brainstorm/draft`,
        payload: { content: "Still saves" },
      });
      expect(scenPut.statusCode).toBe(200);
      const scenPutBody = scenPut.json();
      expect(scenPutBody).toEqual({
        ok: true,
        draftUpdatedAt: expect.any(String),
      });

      const scenGet = await app.inject({
        method: "GET",
        url: `/api/scenarios/${scen.id}/brainstorm`,
      });
      expect(scenGet.statusCode).toBe(200);
      expect(scenGet.json()).toMatchObject({
        messages: [],
        draft: "Still saves",
        draftUpdatedAt: scenPutBody.draftUpdatedAt,
      });

      expect(readFileSync(scenSessionFile, "utf8")).toBe("{corrupt");
      expect(
        readdirSync(scenFolder).filter((entry) => entry.includes(".bak")),
      ).toEqual([]);
      expect(
        readdirSync(join(scenFolder, "brainstorm")).filter((entry) =>
          entry.includes(".bak"),
        ),
      ).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("ScenarioParityAdversarialPayloadsAndTraversalIds_ValidatesAndRoundTripsSafely", async () => {
    // Arrange
    const charactersDir = makeTempDir("bobbinloom-draft-adv-chars-");
    const scenariosDir = makeTempDir("bobbinloom-draft-adv-scens-");
    const settingsDir = makeTempDir("bobbinloom-draft-adv-settings-");

    const char = createCharacterTemplateRecord("Adversarial Char", charactersDir);
    const scen = createScenario(
      { name: "Adversarial Scenario", content: "World details" },
      scenariosDir,
    );
    const scenFolder = findFolderContainingId(scenariosDir, scen.id)!;
    expect(scenFolder).toBeTruthy();

    const app = Fastify();
    await app.register(characterRoutes, {
      charactersDir,
      scenariosDir,
      settingsDir,
    });
    await app.register(scenarioRoutes, { scenariosDir, settingsDir });

    try {
      await app.ready();

      // Act & Assert — Scenario 400 validation leaves no draft.json behind
      const invalidPayloads: Array<{ payload?: Record<string, unknown> }> = [
        { payload: {} },
        { payload: { content: null } },
        { payload: { content: 123 } },
        {},
      ];
      for (const testCase of invalidPayloads) {
        const res = await app.inject({
          method: "PUT",
          url: `/api/scenarios/${scen.id}/brainstorm/draft`,
          ...(testCase.payload !== undefined ? { payload: testCase.payload } : {}),
        });
        expect(res.statusCode).toBe(400);
        expect(existsSync(brainstormDraftPath(scenFolder))).toBe(false);
      }

      // Act & Assert — Scenario empty-clear parity persists draft.json with monotonic timestamp
      const priorRes = await app.inject({
        method: "PUT",
        url: `/api/scenarios/${scen.id}/brainstorm/draft`,
        payload: { content: "Before send" },
      });
      expect(priorRes.statusCode).toBe(200);
      const prior = priorRes.json();

      const clearRes = await app.inject({
        method: "PUT",
        url: `/api/scenarios/${scen.id}/brainstorm/draft`,
        payload: { content: "" },
      });
      expect(clearRes.statusCode).toBe(200);
      const clear = clearRes.json();

      const afterClearGet = await app.inject({
        method: "GET",
        url: `/api/scenarios/${scen.id}/brainstorm`,
      });
      expect(afterClearGet.statusCode).toBe(200);
      expect(existsSync(brainstormDraftPath(scenFolder))).toBe(true);
      expect(Date.parse(clear.draftUpdatedAt)).toBeGreaterThan(
        Date.parse(prior.draftUpdatedAt),
      );
      expect(afterClearGet.json()).toMatchObject({
        messages: [],
        draft: "",
        draftUpdatedAt: clear.draftUpdatedAt,
      });

      // Act & Assert — Adversarial string round-trip on both Characters and Scenarios
      const adversarialContents = [
        "   \t\r\n",
        "prefix\0suffix",
        "%s %n 100% Normal",
        "<script>alert(1)</script> {{name}} \"'\\",
        "🦊 日本語",
        "\uD800",
      ];
      const entityBases = [
        `/api/characters/${char.id}`,
        `/api/scenarios/${scen.id}`,
      ];
      for (const base of entityBases) {
        for (const input of adversarialContents) {
          const putRes = await app.inject({
            method: "PUT",
            url: `${base}/brainstorm/draft`,
            payload: { content: input },
          });
          expect(putRes.statusCode).toBe(200);

          const getRes = await app.inject({
            method: "GET",
            url: `${base}/brainstorm`,
          });
          expect(getRes.statusCode).toBe(200);
          expect(getRes.json().draft).toBe(input);
        }
      }

      // Act & Assert — Traversal / separator / NUL card IDs return 404 without creating files
      const charEntriesBefore = readdirSync(charactersDir).sort();
      const scenEntriesBefore = readdirSync(scenariosDir).sort();
      const badIds = ["%2e%2e", "..", "card_1%2F..%2Fcard_2", "char%00bad"];
      for (const resource of ["characters", "scenarios"] as const) {
        for (const badId of badIds) {
          const res = await app.inject({
            method: "PUT",
            url: `/api/${resource}/${badId}/brainstorm/draft`,
            payload: { content: "escape" },
          });
          expect(res.statusCode).toBe(404);
        }
      }
      expect(readdirSync(charactersDir).sort()).toEqual(charEntriesBefore);
      expect(readdirSync(scenariosDir).sort()).toEqual(scenEntriesBefore);
    } finally {
      await app.close();
    }
  });

  it("rejects stale out-of-order same-tab (clientId, clientSeq) PUT arrivals without blocking newer writes from another tab/device", async () => {
    const charactersDir = makeTempDir("bobbinloom-seq-chars-");
    const scenariosDir = makeTempDir("bobbinloom-seq-scens-");
    const settingsDir = makeTempDir("bobbinloom-seq-settings-");
    const char = createCharacterTemplateRecord("Seq Char", charactersDir);
    const scen = createScenario(
      { name: "Seq Scen", content: "World" },
      scenariosDir,
    );

    const app = Fastify();
    await app.register(characterRoutes, { charactersDir, settingsDir });
    await app.register(scenarioRoutes, { scenariosDir, settingsDir });
    await app.ready();

    try {
      for (const base of [
        `/api/characters/${char.id}`,
        `/api/scenarios/${scen.id}`,
      ]) {
        // 1. Keepalive clear PUT("", seq=2) arrives FIRST at the server
        const clearRes = await app.inject({
          method: "PUT",
          url: `${base}/brainstorm/draft`,
          headers: {
            "x-brainstorm-client-id": "tab-1",
            "x-brainstorm-client-seq": "2",
          },
          payload: { content: "" },
        });
        expect(clearRes.statusCode).toBe(200);
        const clearTimestamp = clearRes.json().draftUpdatedAt;

        // 2. Stalled pre-send PUT("Old unsent", seq=1) from the SAME tab arrives late -> must no-op!
        const staleRes = await app.inject({
          method: "PUT",
          url: `${base}/brainstorm/draft`,
          headers: {
            "x-brainstorm-client-id": "tab-1",
            "x-brainstorm-client-seq": "1",
          },
          payload: { content: "Old unsent" },
        });
        expect(staleRes.statusCode).toBe(200);
        expect(staleRes.json().draftUpdatedAt).toBe(clearTimestamp);

        const afterStale = await app.inject({
          method: "GET",
          url: `${base}/brainstorm`,
        });
        expect(afterStale.statusCode).toBe(200);
        expect(afterStale.json().draft).toBe("");

        // 3. Another device/tab (tab-2, seq=1) writing later still succeeds cleanly!
        const otherTabRes = await app.inject({
          method: "PUT",
          url: `${base}/brainstorm/draft`,
          headers: {
            "x-brainstorm-client-id": "tab-2",
            "x-brainstorm-client-seq": "1",
          },
          payload: { content: "Fresh edit from device B" },
        });
        expect(otherTabRes.statusCode).toBe(200);

        const afterOtherTab = await app.inject({
          method: "GET",
          url: `${base}/brainstorm`,
        });
        expect(afterOtherTab.statusCode).toBe(200);
        expect(afterOtherTab.json().draft).toBe("Fresh edit from device B");
      }
    } finally {
      await app.close();
    }
  });
});
