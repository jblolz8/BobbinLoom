import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/client/api/client";
import {
  brainstormScenario as apiBrainstormScenario,
  deleteScenarioBrainstormSession,
  getScenarioBrainstormSession,
  saveScenarioBrainstormSession,
  suggestScenarioTags as apiSuggestScenarioTags,
} from "../src/client/api/scenarios";
import { BRAINSTORM_MESSAGE_LIMIT } from "../src/engine/brainstorm";
import { formatOriginalCcv2Reference } from "../src/engine/ccv2Interop";
import { SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY } from "../src/engine/playthroughTagTaxonomy";
import { brainstormSessionPath } from "../src/server/brainstormSessions";
import { buildApp } from "../src/server/index";
import {
  OpenAICompatibleProvider,
  parseTagsFromModelOutput,
} from "../src/server/openAiCompatibleProvider";
import { MockProvider } from "../src/server/provider";
import {
  CONTEXT_SAFETY_RESERVE,
  estimateTokens,
} from "../src/server/provider/promptBuilder";
import { brainstormScenario } from "../src/server/provider/scenarioBrainstorm";
import {
  buildMockScenarioTags,
  suggestScenarioTags,
} from "../src/server/provider/scenarioTagSuggest";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import { loadAppSettings, saveAppSettings } from "../src/server/routes/helpers";
import { scenarioRoutes } from "../src/server/routes/scenarios";
import { settingsRoutes } from "../src/server/routes/settings";
import {
  createBlankPlaythroughRecord,
  createScenario,
  scenarioFolderForId,
  setPlaythroughTagsRecord,
} from "../src/server/store";

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "prov-scenario",
    label: "Scenario Test Provider",
    apiKey: "test-key",
    baseUrl: "http://localhost:9999/v1",
    model: "test-scenario-model",
    temperature: 0.7,
    maxTokens: 1024,
    contextWindow: 4096,
    timeoutMs: 200,
    maxRetries: 0,
    ...overrides,
  };
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ADR-0003 frozen TurnProvider contract", () => {
  it("keeps TurnProvider frozen with scenario AI helpers exposed strictly as standalone functions", () => {
    const mock = new MockProvider() as unknown as Record<string, unknown>;
    const live = new OpenAICompatibleProvider(
      makeConfig(),
      vi.fn() as unknown as typeof fetch,
    ) as unknown as Record<string, unknown>;

    expect(typeof suggestScenarioTags).toBe("function");
    expect(typeof brainstormScenario).toBe("function");
    expect(mock.suggestScenarioTags).toBeUndefined();
    expect(mock.brainstormScenario).toBeUndefined();
    expect(live.suggestScenarioTags).toBeUndefined();
    expect(live.brainstormScenario).toBeUndefined();
  });
});

describe("suggestScenarioTags standalone helper", () => {
  it("returns deterministic offline mock tags grounded in existingTags when config is null", async () => {
    const input = {
      name: "Clockwork Metro",
      summary: "Steampunk underground rail mystery.",
      content: "Brass tunnels beneath a foggy Victorian city.",
      currentTags: ["setting:underground"],
      existingTags: ["theme:steampunk", "setting:victorian", "custom:rail"],
    };

    const a = await suggestScenarioTags(input, null);
    const b = await suggestScenarioTags(input, null);

    expect(a.tags).toEqual(b.tags);
    expect(a.tags.length).toBeGreaterThan(0);
    expect(a.tags).toContain("setting:underground");
    expect(a.tags).toContain("theme:steampunk");
    expect(a.model).toBe("mock");
  });

  it("calls the provider over ResolvedProviderConfig, grounds in existingTags, and parses tags including <think> stripping", async () => {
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
              finish_reason: "stop",
              message: {
                content:
                  '<think>Analyze setting</think>{"tags":["theme:steampunk","setting:underground","custom:rail"]}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await suggestScenarioTags(
      {
        name: "Clockwork Metro",
        summary: "Brass rail network.",
        content: "Midnight trains beneath the foundry.",
        creatorNotes: "Keep mystery front and center.",
        currentTags: ["theme:mystery"],
        guidance: "Focus on urban transit tropes.",
        existingTags: ["custom:rail", "theme:steampunk"],
      },
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    expect(result.tags).toEqual([
      "theme:steampunk",
      "setting:underground",
      "custom:rail",
    ]);
    expect(result.model).toBe("test-scenario-model");
    expect(sentBody).not.toBeNull();
    const sentPrompt = JSON.stringify(sentBody!.messages);
    expect(sentPrompt).toContain("Clockwork Metro");
    expect(sentPrompt).toContain("Brass rail network.");
    expect(sentPrompt).toContain("custom:rail");
    expect(sentPrompt).toContain("Focus on urban transit tropes.");
  });

  it("rejects immediately when AbortSignal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      suggestScenarioTags(
        { name: "Aborted", content: "Test" },
        null,
        fetch,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("brainstormScenario standalone helper", () => {
  it("returns deterministic offline mock brainstorm response when config is null", async () => {
    const input = {
      scenario: {
        name: "Sunken Observatory",
        summary: "Underwater star dome.",
        content: "Coral clings to brass lenses.",
        tags: ["setting:underwater"],
      },
      chatHistory: [],
      userMessage: "Tighten the opening hook",
    };

    const a = await brainstormScenario(input, null);
    const b = await brainstormScenario(input, null);

    expect(a.reply).toBe(b.reply);
    expect(a.reply.length).toBeGreaterThan(0);
    expect(a.model).toBe("mock");
  });

  it("parses structured proposals for name, summary, content/sections, creatorNotes, tags, firstMes, and alternateGreetings", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: [
                  "Here is a full pass on the observatory scenario.",
                  "",
                  "```json",
                  JSON.stringify({
                    proposedChanges: {
                      name: "Abyssal Observatory",
                      summary: "A deep-sea astronomical dome.",
                      sections: [
                        {
                          header: "Description",
                          body: "Salt-crusted lenses peer through abyssal currents.",
                        },
                      ],
                      creatorNotes: "Emphasize creaking pressure.",
                      tags: ["theme:mystery", "setting:underwater"],
                      firstMes: "Bioluminescence blooms beyond the dome glass.",
                      alternateGreetings: [
                        "A distant whale song rattles the brass deck.",
                        "The airlock gauge ticks down.",
                      ],
                    },
                  }),
                  "```",
                ].join("\n"),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const out = await brainstormScenario(
      {
        scenario: {
          name: "Sunken Observatory",
          summary: "Old summary",
          content: "[Description]\nOld text\n\n[Rules]\nKeep pressure stable.",
        },
        chatHistory: [],
        userMessage: "Polish the scenario card and add greetings",
      },
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    expect(out.reply).toBe("Here is a full pass on the observatory scenario.");
    expect(out.model).toBe("test-scenario-model");
    expect(out.proposedChanges).toEqual({
      name: "Abyssal Observatory",
      summary: "A deep-sea astronomical dome.",
      sections: [
        {
          header: "Description",
          body: "Salt-crusted lenses peer through abyssal currents.",
        },
      ],
      creatorNotes: "Emphasize creaking pressure.",
      tags: ["theme:mystery", "setting:underwater"],
      firstMes: "Bioluminescence blooms beyond the dome glass.",
      alternateGreetings: [
        "A distant whale song rattles the brass deck.",
        "The airlock gauge ticks down.",
      ],
    });
  });

  it("includes all 8 original CCv2 fields via formatOriginalCcv2Reference when includeOriginalCard is true, and omits them when false", async () => {
    const capturedSystemPrompts: string[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      capturedSystemPrompts.push(body.messages[0]?.content ?? "");
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "Noted." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const fullScenario = {
      name: "Clockwork Metro",
      content: "Folded metro world.",
      ccv2Content: "ORIG_DESC_MARKER",
      ccv2Scenario: "ORIG_SCEN_MARKER",
      ccv2Personality: "ORIG_PERS_MARKER",
      ccv2MesExample: "ORIG_MES_MARKER",
      firstMes: "ORIG_FIRST_MES_MARKER",
      alternateGreetings: ["ORIG_ALT_1_MARKER", "ORIG_ALT_2_MARKER"],
      ccv2CreatorNotes: "ORIG_NOTES_MARKER",
      ccv2Tags: ["orig_tag_alpha", "orig_tag_beta"],
    };

    await brainstormScenario(
      {
        scenario: fullScenario,
        chatHistory: [],
        userMessage: "Check original intent",
        includeOriginalCard: true,
      },
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    await brainstormScenario(
      {
        scenario: fullScenario,
        chatHistory: [],
        userMessage: "Skip original intent",
        includeOriginalCard: false,
      },
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    const withOriginal = capturedSystemPrompts[0]!;
    expect(withOriginal).toContain("--- ORIGINAL CCV2 CARD (REFERENCE) ---");
    expect(withOriginal).toContain("[Original Description]\nORIG_DESC_MARKER");
    expect(withOriginal).toContain("[Original Scenario]\nORIG_SCEN_MARKER");
    expect(withOriginal).toContain("[Original Personality]\nORIG_PERS_MARKER");
    expect(withOriginal).toContain(
      "[Original Example Dialogue]\nORIG_MES_MARKER",
    );
    expect(withOriginal).toContain(
      "[Original First Message]\nORIG_FIRST_MES_MARKER",
    );
    expect(withOriginal).toContain("[Original Alternate Greetings]");
    expect(withOriginal).toContain("ORIG_ALT_1_MARKER");
    expect(withOriginal).toContain("ORIG_ALT_2_MARKER");
    expect(withOriginal).toContain(
      "[Original Creator Notes]\nORIG_NOTES_MARKER",
    );
    expect(withOriginal).toContain(
      "[Original Tags]\norig_tag_alpha, orig_tag_beta",
    );

    const withoutOriginal = capturedSystemPrompts[1]!;
    expect(withoutOriginal).not.toContain(
      "--- ORIGINAL CCV2 CARD (REFERENCE) ---",
    );
    expect(withoutOriginal).not.toContain("ORIG_DESC_MARKER");
    expect(withoutOriginal).not.toContain("ORIG_SCEN_MARKER");
    expect(withoutOriginal).not.toContain("ORIG_PERS_MARKER");
    expect(withoutOriginal).not.toContain("ORIG_MES_MARKER");
    expect(withoutOriginal).not.toContain("ORIG_NOTES_MARKER");
    expect(withoutOriginal).not.toContain("orig_tag_alpha");
  });

  it("trims oversized history and strips orphaned leading assistant messages", async () => {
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

    await brainstormScenario(
      {
        scenario: { name: "Budget Test", content: "Short world." },
        chatHistory: [
          { role: "user", content: "x".repeat(4000) },
          { role: "assistant", content: "short reply" },
          { role: "user", content: "follow up" },
          { role: "assistant", content: "ok" },
        ],
        userMessage: "Final ask",
      },
      makeConfig({ maxTokens: 500, contextWindow: 1600 }),
      fetchImpl as unknown as typeof fetch,
    );

    expect(sentMessages[0]?.role).toBe("system");
    expect(sentMessages[1]?.role).toBe("user");
    expect(sentMessages[sentMessages.length - 1]?.content).toBe("Final ask");
  });
});

describe("Scenario AI & Brainstorm Session HTTP routes", () => {
  it("routes POST /api/scenarios/suggest-tags via resolveTaskProviderConfig('tag', providerId) + getFetchImpl and grounds in scenario + playthrough tags", async () => {
    const root = makeTempDir("bl-scen-ai-tags-");
    const scenariosDir = join(root, "scenarios");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");

    createScenario(
      {
        name: "Existing World",
        content: "Already in library.",
        tags: ["custom:airship", "theme:steampunk"],
      },
      scenariosDir,
    );
    const pt = createBlankPlaythroughRecord(
      dataDir,
      "Playthrough One",
      undefined,
      [],
      undefined,
      undefined,
      {
        personasDir: join(root, "personas"),
        charactersDir: join(root, "characters"),
      },
    );
    setPlaythroughTagsRecord(dataDir, pt.id, ["setting:sky_citadel"]);

    let sentPrompt = "";
    const customFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentPrompt = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content:
                  '{"tags":["theme:steampunk","custom:airship","setting:sky_citadel"]}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const resolvedCalls: Array<{ task: string; providerId?: string | null }> =
      [];
    const mockProviderManager = {
      resolveTaskProviderConfig: vi.fn(
        (task: string, providerId?: string | null) => {
          resolvedCalls.push({ task, providerId });
          return makeConfig();
        },
      ),
      getFetchImpl: vi.fn(() => customFetch as unknown as typeof fetch),
    };

    const app = Fastify();
    apps.push(app);
    await app.register(scenarioRoutes, {
      scenariosDir,
      dataDir,
      settingsDir,
      providerManager: mockProviderManager as never,
    });
    await app.ready();

    const res = await app.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: {
        providerId: "prov-tag-override",
        name: "Dirigible Guild",
        summary: "Cloud-top smugglers.",
        content: "Brass airships patrol the sky citadel.",
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().tags).toEqual([
      "theme:steampunk",
      "custom:airship",
      "setting:sky_citadel",
    ]);
    expect(resolvedCalls).toEqual([
      { task: "tag", providerId: "prov-tag-override" },
    ]);
    expect(sentPrompt).toContain("custom:airship");
    expect(sentPrompt).toContain("setting:sky_citadel");
  });

  it("routes POST /api/scenarios/brainstorm via resolveTaskProviderConfig('brainstorm', providerId) + getFetchImpl and supports session CRUD with 404 for unknown scenario IDs", async () => {
    const root = makeTempDir("bl-scen-ai-brainstorm-");
    const scenariosDir = join(root, "scenarios");
    const settingsDir = join(root, "settings");
    const created = createScenario(
      {
        name: "Sunken Archive",
        content: "Submerged library of glass scrolls.",
      },
      scenariosDir,
    );

    let sentPrompt = "";
    const customFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentPrompt = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content:
                  'Added a hook.\n```json\n{"proposedChanges":{"summary":"Flooded library of ancient glass scrolls.","firstMes":"Water laps against the marble steps."}}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const resolvedCalls: Array<{ task: string; providerId?: string | null }> =
      [];
    const mockProviderManager = {
      resolveTaskProviderConfig: vi.fn(
        (task: string, providerId?: string | null) => {
          resolvedCalls.push({ task, providerId });
          return makeConfig();
        },
      ),
      getFetchImpl: vi.fn(() => customFetch as unknown as typeof fetch),
    };

    const app = Fastify();
    apps.push(app);
    await app.register(scenarioRoutes, {
      scenariosDir,
      settingsDir,
      providerManager: mockProviderManager as never,
    });
    await app.ready();

    // 1. POST /api/scenarios/brainstorm
    const brainstormRes = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: {
        providerId: "prov-brainstorm-1",
        scenario: {
          name: created.name,
          content: created.content,
          ccv2Content: "ORIG_ARCHIVE_DESC",
          ccv2Scenario: "ORIG_ARCHIVE_SCEN",
        },
        chatHistory: [{ role: "user", content: "Earlier note" }],
        userMessage: "Add a summary and opening greeting",
        includeOriginalCard: true,
      },
    });
    expect(brainstormRes.statusCode).toBe(200);
    const brainstormBody = brainstormRes.json();
    expect(brainstormBody.reply).toBe("Added a hook.");
    expect(brainstormBody.proposedChanges).toEqual({
      summary: "Flooded library of ancient glass scrolls.",
      firstMes: "Water laps against the marble steps.",
    });
    expect(resolvedCalls).toEqual([
      { task: "brainstorm", providerId: "prov-brainstorm-1" },
    ]);
    expect(sentPrompt).toContain("ORIG_ARCHIVE_DESC");
    expect(sentPrompt).toContain("ORIG_ARCHIVE_SCEN");

    // 2. Session routes: missing scenario ID -> 404 on GET, PUT, DELETE
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/scenarios/scen_missing/brainstorm",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/scenarios/scen_missing/brainstorm",
          payload: {
            messages: [{ id: "m1", role: "user", content: "hi" }],
          },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/scenarios/scen_missing/brainstorm",
        })
      ).statusCode,
    ).toBe(404);

    // 3. Existing scenario with no session yet -> GET 404
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/scenarios/${created.id}/brainstorm`,
        })
      ).statusCode,
    ).toBe(404);

    // 4. PUT writes data/scenarios/<slug>/brainstorm/session.json
    const putRes = await app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}/brainstorm`,
      payload: {
        messages: [
          { id: "m1", role: "user", content: "Expand factions" },
          { bogus: true },
        ],
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().messages).toEqual([
      { id: "m1", role: "user", content: "Expand factions" },
    ]);

    const folder = scenarioFolderForId(created.id, scenariosDir);
    expect(folder).not.toBeNull();
    expect(existsSync(brainstormSessionPath(folder!))).toBe(true);

    // 5. GET reads persisted session back
    const getRes = await app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/brainstorm`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().messages).toHaveLength(1);

    // 6. DELETE removes session file and subsequent GET returns 404
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/scenarios/${created.id}/brainstorm`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true });
    expect(existsSync(brainstormSessionPath(folder!))).toBe(false);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/scenarios/${created.id}/brainstorm`,
        })
      ).statusCode,
    ).toBe(404);
  });

  it("buildApp wires providerManager into scenarioRoutes so mock-mode AI endpoints work end-to-end", async () => {
    const root = makeTempDir("bl-scen-app-wiring-");
    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir: join(root, "playthroughs"),
      settingsDir: join(root, "settings"),
      charactersDir: join(root, "characters"),
      scenariosDir: join(root, "scenarios"),
      personasDir: join(root, "personas"),
      lorebooksDir: join(root, "lorebooks"),
    });
    apps.push(app);
    await app.ready();

    const tagRes = await app.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: {
        name: "Mock Realm",
        content: "A fantasy castle in the clouds.",
      },
    });
    expect(tagRes.statusCode).toBe(200);
    expect(Array.isArray(tagRes.json().tags)).toBe(true);
    expect(tagRes.json().tags.length).toBeGreaterThan(0);

    const bsRes = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: {
        scenario: { name: "Mock Realm", content: "Castle in the clouds." },
        chatHistory: [],
        userMessage: "Add a twist",
      },
    });
    expect(bsRes.statusCode).toBe(200);
    expect(typeof bsRes.json().reply).toBe("string");
    expect(bsRes.json().model).toBe("mock");
  });
});

describe("client scenario AI & brainstorm session API helpers", () => {
  it("calls the expected endpoints and maps 404 -> null vs 500 -> ApiError on getScenarioBrainstormSession", async () => {
    const origFetch = globalThis.fetch;
    try {
      const calls: Array<{ url: string; method: string; body?: string }> = [];
      globalThis.fetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = init?.method ?? "GET";
          calls.push({
            url,
            method,
            body: typeof init?.body === "string" ? init.body : undefined,
          });
          if (url === "/api/scenarios/suggest-tags") {
            return new Response(
              JSON.stringify({ tags: ["theme:fantasy"], model: "mock" }),
              { status: 200 },
            );
          }
          if (url === "/api/scenarios/brainstorm") {
            return new Response(
              JSON.stringify({ reply: "Looks great.", model: "mock" }),
              { status: 200 },
            );
          }
          if (url === "/api/scenarios/scen_missing/brainstorm") {
            return new Response(
              JSON.stringify({ error: "No brainstorm session" }),
              { status: 404 },
            );
          }
          if (url === "/api/scenarios/scen_err/brainstorm") {
            return new Response(JSON.stringify({ error: "Disk failure" }), {
              status: 500,
            });
          }
          if (url === "/api/scenarios/scen_1/brainstorm" && method === "PUT") {
            return new Response(
              JSON.stringify({
                v: 1,
                updatedAt: "2026-12-24T00:00:00.000Z",
                messages: [{ id: "1", role: "user", content: "hi" }],
              }),
              { status: 200 },
            );
          }
          if (
            url === "/api/scenarios/scen_1/brainstorm" &&
            method === "DELETE"
          ) {
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          return new Response("{}", { status: 200 });
        },
      ) as unknown as typeof fetch;

      const tagsOut = await apiSuggestScenarioTags({
        name: "Test",
        content: "Body",
      });
      expect(tagsOut.tags).toEqual(["theme:fantasy"]);

      const bsOut = await apiBrainstormScenario({
        scenario: { name: "Test", content: "Body" },
        chatHistory: [],
        userMessage: "Help",
      });
      expect(bsOut.reply).toBe("Looks great.");

      await expect(
        getScenarioBrainstormSession("scen_missing"),
      ).resolves.toBeNull();

      await expect(
        getScenarioBrainstormSession("scen_err"),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiError && err.status === 500,
      );

      const saved = await saveScenarioBrainstormSession("scen_1", [
        { id: "1", role: "user", content: "hi" },
      ]);
      expect(saved.messages).toHaveLength(1);

      const deleted = await deleteScenarioBrainstormSession("scen_1");
      expect(deleted).toEqual({ ok: true });

      expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        "POST /api/scenarios/suggest-tags",
        "POST /api/scenarios/brainstorm",
        "GET /api/scenarios/scen_missing/brainstorm",
        "GET /api/scenarios/scen_err/brainstorm",
        "PUT /api/scenarios/scen_1/brainstorm",
        "DELETE /api/scenarios/scen_1/brainstorm",
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  const rng = mulberry32(seed);
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

describe("Scenario AI contract, boundary, and ADR-0003 integration tests", () => {
  it("emits byte-identical 8-field CCv2 reference across Character and Scenario brainstorm, honors ccv2* precedence/fallbacks, renumbers sparse lists, and omits blank blocks", async () => {
    // Arrange
    const marker = "--- ORIGINAL CCV2 CARD (REFERENCE) ---\n";
    const capturedPrompts: string[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      capturedPrompts.push(body.messages[0]?.content ?? "");
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "Noted." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const provider = new OpenAICompatibleProvider(
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    const sharedFields = {
      ccv2Content: "ORIG_DESC",
      firstMes: "ORIG_FIRST",
      alternateGreetings: ["", "  First real  ", "\t", "Second real"],
      ccv2CreatorNotes: "ORIG_NOTES",
      ccv2Tags: ["  ", "tag_alpha", "", " tag_beta "],
    };
    const expectedRef = formatOriginalCcv2Reference({
      ...sharedFields,
      scenario: "ORIG_SCEN",
      personality: "ORIG_PERS",
      mesExample: "ORIG_MES",
    });

    const charInput = {
      character: {
        name: "Ref Character",
        content: "Active character sheet.",
        ...sharedFields,
        scenario: "ORIG_SCEN",
        personality: "ORIG_PERS",
        mesExample: "ORIG_MES",
      },
      chatHistory: [],
      userMessage: "Check reference",
      includeOriginalCard: true,
    };
    const scenInput = {
      scenario: {
        name: "Ref Scenario",
        content: "Active scenario sheet.",
        ...sharedFields,
        ccv2Scenario: "ORIG_SCEN",
        ccv2Personality: "ORIG_PERS",
        ccv2MesExample: "ORIG_MES",
      },
      chatHistory: [],
      userMessage: "Check reference",
      includeOriginalCard: true,
    };

    // Act
    await provider.brainstormCharacter(charInput);
    await provider.brainstormCharacter(charInput);
    await brainstormScenario(
      scenInput,
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );
    await brainstormScenario(
      scenInput,
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );

    // Assert
    const tails = capturedPrompts.map((prompt) => {
      const idx = prompt.indexOf(marker);
      expect(idx).toBeGreaterThanOrEqual(0);
      return prompt.slice(idx + marker.length);
    });
    expect(tails).toHaveLength(4);
    for (const tail of tails) {
      expect(tail).toBe(expectedRef);
    }
    expect(expectedRef).toContain("1. First real\n\n2. Second real");
    expect(expectedRef).toContain("tag_alpha, tag_beta");

    const dualRef = formatOriginalCcv2Reference({
      ccv2Scenario: "BACKUP_SCEN",
      scenario: "LIVE_SCEN",
      ccv2Personality: "BACKUP_PERS",
      personality: "LIVE_PERS",
      ccv2MesExample: "BACKUP_MES",
      mesExample: "LIVE_MES",
    });
    expect(dualRef).toContain("BACKUP_SCEN");
    expect(dualRef).toContain("BACKUP_PERS");
    expect(dualRef).toContain("BACKUP_MES");
    expect(dualRef).not.toContain("LIVE_SCEN");
    expect(dualRef).not.toContain("LIVE_PERS");
    expect(dualRef).not.toContain("LIVE_MES");

    const fallbackRef = formatOriginalCcv2Reference({
      ccv2Scenario: "  \t ",
      scenario: "Live fallback scenario",
      ccv2Personality: "\n ",
      personality: "Live fallback personality",
      ccv2MesExample: "   ",
      mesExample: "Live fallback dialogue",
    });
    expect(fallbackRef).toContain(
      "[Original Scenario]\nLive fallback scenario",
    );
    expect(fallbackRef).toContain(
      "[Original Personality]\nLive fallback personality",
    );
    expect(fallbackRef).toContain(
      "[Original Example Dialogue]\nLive fallback dialogue",
    );

    const blankFields = {
      ccv2Content: "   ",
      ccv2Scenario: "\t",
      scenario: "  ",
      ccv2Personality: "\n",
      personality: "",
      ccv2MesExample: "   ",
      mesExample: "",
      firstMes: "  ",
      alternateGreetings: ["", "   ", "\t"],
      ccv2CreatorNotes: "  ",
      ccv2Tags: ["", "   "],
    };
    expect(formatOriginalCcv2Reference(blankFields)).toBe("");

    capturedPrompts.length = 0;
    await provider.brainstormCharacter({
      character: {
        name: "Blank Character",
        content: "Body.",
        ...blankFields,
      },
      chatHistory: [],
      userMessage: "Check blank ref",
      includeOriginalCard: true,
    });
    await brainstormScenario(
      {
        scenario: {
          name: "Blank Scenario",
          content: "Body.",
          ...blankFields,
        },
        chatHistory: [],
        userMessage: "Check blank ref",
        includeOriginalCard: true,
      },
      makeConfig(),
      fetchImpl as unknown as typeof fetch,
    );
    expect(capturedPrompts).toHaveLength(2);
    for (const prompt of capturedPrompts) {
      expect(prompt).not.toContain("--- ORIGINAL CCV2 CARD (REFERENCE) ---");
    }
  });

  it("enforces brainstormScenario section gating, freeform content truncation notice, exact historyBudget tipping point, and all-assistant stripping", async () => {
    // Arrange — Part A: section gating & freeform truncation notice
    const makeReplyFetch = (content: string, finishReason: string) =>
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: finishReason,
                  message: { content },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );

    const sectionedReply = [
      "Drafted updates.",
      "```json",
      JSON.stringify({
        proposedChanges: {
          sections: [
            { header: "Description", body: "Updated description." },
            { header: "Secret Faction", body: "Hidden guild details." },
          ],
        },
      }),
      "```",
    ].join("\n");
    const sectionedScenario = {
      name: "Sectioned Realm",
      content: "[Description]\nOld\n\n[Rules]\nStable",
    };

    // Act — Part A
    const disallowed = await brainstormScenario(
      {
        scenario: sectionedScenario,
        chatHistory: [],
        userMessage: "Add a secret faction",
        allowNewSections: false,
      },
      makeConfig(),
      makeReplyFetch(sectionedReply, "stop") as unknown as typeof fetch,
    );
    const allowedByDefault = await brainstormScenario(
      {
        scenario: sectionedScenario,
        chatHistory: [],
        userMessage: "Add a secret faction",
      },
      makeConfig(),
      makeReplyFetch(sectionedReply, "stop") as unknown as typeof fetch,
    );
    const truncatedWithProposal = await brainstormScenario(
      {
        scenario: {
          name: "Freeform Realm",
          content: "Just freeform world prose.",
        },
        chatHistory: [],
        userMessage: "Rewrite world prose",
      },
      makeConfig(),
      makeReplyFetch(
        '```json\n{ "proposedChanges": { "content": "Rewritten freeform world." } }\n```',
        "length",
      ) as unknown as typeof fetch,
    );
    const truncatedProseOnly = await brainstormScenario(
      {
        scenario: {
          name: "Freeform Realm",
          content: "Just freeform world prose.",
        },
        chatHistory: [],
        userMessage: "Brainstorm hooks",
      },
      makeConfig(),
      makeReplyFetch(
        "Here are some initial world ideas that cut off",
        "length",
      ) as unknown as typeof fetch,
    );

    // Assert — Part A
    expect(disallowed.proposedChanges).toEqual({
      sections: [{ header: "Description", body: "Updated description." }],
    });
    expect(disallowed.unmappedHeaders).toEqual(["Secret Faction"]);
    expect(disallowed.newSections).toEqual([]);

    expect(allowedByDefault.proposedChanges).toEqual({
      sections: [
        { header: "Description", body: "Updated description." },
        { header: "Secret Faction", body: "Hidden guild details." },
      ],
    });
    expect(allowedByDefault.unmappedHeaders).toEqual([]);
    expect(allowedByDefault.newSections).toEqual(["Secret Faction"]);

    expect(truncatedWithProposal.proposedChanges).toEqual({
      fullContent: "Rewritten freeform world.",
    });
    expect(truncatedWithProposal.reply).not.toContain("max token limit");

    expect(truncatedProseOnly.proposedChanges).toBeUndefined();
    expect(truncatedProseOnly.reply).toContain("max token limit");

    // Arrange — Part B: exact historyBudget tipping point
    const alternating60 = Array.from({ length: 60 }, (_, idx) => ({
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: (idx % 2 === 0 ? "u" : "a").repeat(80),
    }));
    expect(estimateTokens(80, 1) + 4).toBe(24);
    expect(alternating60.length * (estimateTokens(80, 1) + 4)).toBe(1440);

    const userMessage = "Check exact tipping point";
    const scenarioWithCcv2 = {
      name: "Budget Tipping Realm",
      content: "Short world.",
      ccv2Content: "Original description payload for budget delta.",
      ccv2Scenario: "Original scenario payload.",
      ccv2Personality: "Original personality payload.",
      ccv2MesExample: "Original dialogue payload.",
      firstMes: "Original opening greeting.",
      alternateGreetings: ["Alternate one", "Alternate two"],
      ccv2CreatorNotes: "Original creator notes.",
      ccv2Tags: ["tag_one", "tag_two"],
    };

    const runCapture = async (
      contextWindow: number,
      includeOriginalCard: boolean,
      chatHistory: Array<{ role: "user" | "assistant"; content: string }>,
    ) => {
      let sentMessages: Array<{ role: string; content: string }> = [];
      const captureFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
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
      await brainstormScenario(
        {
          scenario: scenarioWithCcv2,
          chatHistory,
          userMessage,
          includeOriginalCard,
        },
        makeConfig({ contextWindow, maxTokens: 512 }),
        captureFetch as unknown as typeof fetch,
      );
      return sentMessages;
    };

    // Act — Part B
    const probeMessages = await runCapture(65536, false, alternating60);
    const baseSysPrompt = probeMessages[0]?.content ?? "";
    const baseFixed =
      estimateTokens(baseSysPrompt.length) +
      estimateTokens(userMessage.length) +
      512 +
      CONTEXT_SAFETY_RESERVE;

    const atExactBudget = await runCapture(
      baseFixed + 1440,
      false,
      alternating60,
    );
    const oneTokenShort = await runCapture(
      baseFixed + 1439,
      false,
      alternating60,
    );
    const withOriginalCard = await runCapture(
      baseFixed + 1440,
      true,
      alternating60,
    );
    const zeroBudgetAssistants = await runCapture(512, false, [
      { role: "user", content: "earlier question" },
      { role: "assistant", content: "assistant reply 1" },
      { role: "assistant", content: "assistant reply 2" },
    ]);

    // Assert — Part B
    expect(atExactBudget).toHaveLength(62);
    expect(atExactBudget[1]?.role).toBe("user");

    expect(oneTokenShort).toHaveLength(60);
    expect(oneTokenShort[1]?.role).toBe("user");

    expect(withOriginalCard.length).toBeLessThan(62);
    expect(withOriginalCard[1]?.role).toBe("user");

    expect(zeroBudgetAssistants).toHaveLength(2);
    expect(zeroBudgetAssistants[0]?.role).toBe("system");
    expect(zeroBudgetAssistants[1]).toEqual({
      role: "user",
      content: userMessage,
    });
  });

  it("enforces tag length bounds, maxTokens=4000 floor, no-retry length rejection, and deterministic mock tag floor/phrase bounds", async () => {
    // Arrange & Act — parseTagsFromModelOutput bounds
    const bounded = parseTagsFromModelOutput(
      JSON.stringify({
        tags: ["a".repeat(49), "b".repeat(50), "   ", 123, "#Theme:Horror"],
      }),
    );

    // Assert — parseTagsFromModelOutput bounds
    expect(bounded).toEqual(["a".repeat(49), "theme:horror"]);

    // Arrange — suggestScenarioTags maxTokens floor + length rejection
    let sentMaxTokens: unknown;
    const lengthFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      sentMaxTokens = body.max_tokens;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: { content: '{"tags":["theme:steampunk"]}' },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const invalidStopFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({ tags: ["x".repeat(50), "   "] }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    // Act & Assert — suggestScenarioTags
    await expect(
      suggestScenarioTags(
        { name: "Clockwork", content: "Brass sky." },
        makeConfig({ maxTokens: 0, maxRetries: 2 }),
        lengthFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/truncated due to max_tokens/i);
    expect(sentMaxTokens).toBe(4000);
    expect(lengthFetch).toHaveBeenCalledTimes(1);

    await expect(
      suggestScenarioTags(
        { name: "Clockwork", content: "Brass sky." },
        makeConfig({ maxTokens: 0, maxRetries: 2 }),
        invalidStopFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/did not return any recognized tags/i);

    // Arrange — buildMockScenarioTags determinism, floor, and phrase length bounds
    const allBuiltIns = [
      ...SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.theme,
      ...SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.setting,
      ...SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.trope,
    ];
    expect(allBuiltIns).toHaveLength(120);
    const shuffledBuiltIns = deterministicShuffle(allBuiltIns, 1337);
    const existingTags = [
      "custom:ai",
      "custom:elf",
      "  ",
      "CUSTOM:ELF",
      ...shuffledBuiltIns,
    ];

    // Act & Assert — determinism & normalization
    const detInput = {
      name: "Steampunk Underground",
      content: "Mystery aboard a Victorian dungeon train.",
      existingTags,
    };
    const mockA = buildMockScenarioTags(detInput);
    const mockB = buildMockScenarioTags(detInput);
    expect(mockA).toEqual(mockB);
    expect(new Set(mockA).size).toBe(mockA.length);
    for (const tag of mockA) {
      expect(tag).toBe(tag.trim().toLowerCase());
    }

    // Empty corpus floor behavior
    expect(
      buildMockScenarioTags({
        name: "",
        content: "",
        currentTags: [],
        existingTags,
      }),
    ).toHaveLength(3);
    expect(
      buildMockScenarioTags({
        name: "",
        content: "",
        currentTags: ["user:one", "user:two"],
        existingTags,
      }),
    ).toHaveLength(3);
    expect(
      buildMockScenarioTags({
        name: "",
        content: "",
        currentTags: ["user:one", "user:two", "user:three"],
        existingTags,
      }),
    ).toEqual(["user:one", "user:two", "user:three"]);

    // 2-char vs 3-char bare phrase matching (seed 3 currentTags so the <3 fallback pad does not pull existingTags[0])
    const phraseResult = buildMockScenarioTags({
      name: "ai elf",
      content: "",
      currentTags: ["seed:one", "seed:two", "seed:three"],
      existingTags,
    });
    expect(phraseResult).not.toContain("custom:ai");
    expect(phraseResult).toContain("custom:elf");

    // Full matching corpus at currentTags.length === 7 returns 8 tags
    const sevenCurrent = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"];
    expect(
      buildMockScenarioTags({
        name: "Steampunk Underground Academy",
        content: "Horror and mystery in a Victorian dungeon.",
        currentTags: sevenCurrent,
        existingTags,
      }),
    ).toHaveLength(8);
  });

  it("BUG-206: parseTagsFromModelOutput falls through to comma splitter and returns bogus JSON syntax tokens when all JSON tags are filtered out — see docs/BUGS.md", () => {
    expect(
      parseTagsFromModelOutput(
        JSON.stringify({ tags: ["", "   ", 42, null, "x".repeat(50)] }),
      ),
    ).toEqual([]);
  });

  it("BUG-207: parseTagsFromModelOutput falls back to rawContent and leaks draft tags inside reasoning-only or unclosed <think> blocks — see docs/BUGS.md", () => {
    expect(
      parseTagsFromModelOutput(
        '<think>{"tags":["wrong:leak","draft:maybe"]}</think>',
      ),
    ).toEqual([]);
    expect(
      parseTagsFromModelOutput(
        '<think>{"tags":["wrong:leak"]}</think>Sorry, I cannot tag this.',
      ),
    ).toEqual([]);
    expect(
      parseTagsFromModelOutput('<think>{"tags":["unclosed:reasoning"]}'),
    ).toEqual([]);
  });

  it("BUG-208: buildMockScenarioTags checks cap after add(candidate), overshooting 8-tag cap when currentTags.length >= 8 — see docs/BUGS.md", () => {
    const existingTags = ["theme:steampunk", "setting:underground"];
    const eightTags = Array.from({ length: 8 }, (_, idx) => `t${idx + 1}`);
    const nineTags = Array.from({ length: 9 }, (_, idx) => `t${idx + 1}`);

    expect(
      buildMockScenarioTags({
        name: "Clockwork Metro",
        content: "A steampunk underground rail network.",
        currentTags: eightTags,
        existingTags,
      }),
    ).toHaveLength(8);
    expect(
      buildMockScenarioTags({
        name: "Clockwork Metro",
        content: "A steampunk underground rail network.",
        currentTags: nineTags,
        existingTags,
      }),
    ).toHaveLength(9);
  });

  it("enforces ADR-0003 task provider precedence, legacy brainstormTextProviderId clearing, stale resurrection fence, and deletion degradation across real ProviderManager + routes", async () => {
    // Arrange
    const root = makeTempDir("bl-scen-adr0003-");
    const scenariosDir = join(root, "scenarios");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");

    const recordedModels: string[] = [];
    const stubFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        model?: string;
        messages?: unknown;
      };
      recordedModels.push(String(body.model ?? ""));
      const isTagSuggest = JSON.stringify(body.messages ?? []).includes(
        "BUILT-IN TAXONOMY",
      );
      const content = isTagSuggest
        ? '{"tags":["theme:noir"]}'
        : 'Ok.\n```json\n{"proposedChanges":{"summary":"Refined."}}\n```';
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const manager = new ProviderManager(
      settingsDir,
      {},
      stubFetch as unknown as typeof fetch,
    );
    const app = Fastify();
    apps.push(app);
    await app.register(settingsRoutes, { settingsDir, manager });
    await app.register(scenarioRoutes, {
      scenariosDir,
      dataDir,
      settingsDir,
      providerManager: manager,
    });
    await app.ready();

    const provA = manager.createConnection({
      label: "Prov A",
      baseUrl: "http://localhost:9991/v1",
      model: "model-a",
      apiKey: "k",
      kind: "text",
    });
    const provB = manager.createConnection({
      label: "Prov B",
      baseUrl: "http://localhost:9992/v1",
      model: "model-b",
      apiKey: "k",
      kind: "text",
    });
    manager.setActiveConnection(provA.id);
    saveAppSettings(settingsDir, { brainstormTextProviderId: provB.id });

    const brainstormPayload = {
      scenario: { name: "Noir Harbor", content: "Rain-slicked piers." },
      chatHistory: [],
      userMessage: "Refine summary",
    };
    const tagPayload = {
      name: "Noir Harbor",
      content: "Rain-slicked piers.",
    };

    // Step 1: legacy brainstormTextProviderId fallback on omitted / whitespace providerId
    const s1Omitted = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: brainstormPayload,
    });
    const s1Whitespace = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: { ...brainstormPayload, providerId: "   " },
    });
    expect(s1Omitted.statusCode).toBe(200);
    expect(s1Whitespace.statusCode).toBe(200);
    expect(recordedModels.slice(-2)).toEqual(["model-b", "model-b"]);

    // Step 2: PUT /api/settings/brainstorm clears legacy field and records explicit null override
    const s2Put = await app.inject({
      method: "PUT",
      url: "/api/settings/brainstorm",
      payload: { textProviderId: null },
    });
    expect(s2Put.statusCode).toBe(200);
    expect(loadAppSettings(settingsDir).brainstormTextProviderId).toBeUndefined();
    expect(manager.hasExplicitTaskProvider("brainstorm")).toBe(true);

    // Step 3: stale legacy field cannot resurrect over explicit null; explicit request override wins
    saveAppSettings(settingsDir, { brainstormTextProviderId: provB.id });
    const s3Blank = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: { ...brainstormPayload, providerId: "   " },
    });
    const s3Override = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: { ...brainstormPayload, providerId: provB.id },
    });
    expect(s3Blank.statusCode).toBe(200);
    expect(s3Override.statusCode).toBe(200);
    expect(recordedModels.slice(-2)).toEqual(["model-a", "model-b"]);

    // Step 4: explicit task overrides route both brainstorm and suggest-tags to model-b
    const s4Put = await app.inject({
      method: "PUT",
      url: "/api/settings/brainstorm",
      payload: { textProviderId: provB.id },
    });
    expect(s4Put.statusCode).toBe(200);
    manager.setTaskProviderOverrides({ tag: provB.id });
    const s4Brainstorm = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: brainstormPayload,
    });
    const s4Tags = await app.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: tagPayload,
    });
    expect(s4Brainstorm.statusCode).toBe(200);
    expect(s4Tags.statusCode).toBe(200);
    expect(recordedModels.slice(-2)).toEqual(["model-b", "model-b"]);

    // Step 5: deleting provB clears both task overrides and degrades cleanly to active provA
    manager.deleteConnection(provB.id);
    expect(manager.taskProviderId("brainstorm")).toBeNull();
    expect(manager.taskProviderId("tag")).toBeNull();
    const s5Brainstorm = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: brainstormPayload,
    });
    const s5Tags = await app.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: tagPayload,
    });
    expect(s5Brainstorm.statusCode).toBe(200);
    expect(s5Tags.statusCode).toBe(200);
    expect(recordedModels.slice(-2)).toEqual(["model-a", "model-a"]);

    // Step 6: deleting provA degrades cleanly to offline mock mode
    const callsBeforeMock = recordedModels.length;
    manager.deleteConnection(provA.id);
    const s6Brainstorm = await app.inject({
      method: "POST",
      url: "/api/scenarios/brainstorm",
      payload: brainstormPayload,
    });
    const s6Tags = await app.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: tagPayload,
    });
    expect(s6Brainstorm.statusCode).toBe(200);
    expect(s6Brainstorm.json().model).toBe("mock");
    expect(s6Tags.statusCode).toBe(200);
    expect(s6Tags.json().model).toBe("mock");
    expect(recordedModels).toHaveLength(callsBeforeMock);
  });

  it("enforces scenario brainstorm session HTTP caps (120/121), odd-offset trim, all-assistant floor, empty vs stale v:2, and traversal id rejection", async () => {
    // Arrange
    const root = makeTempDir("bl-scen-session-caps-");
    const scenariosDir = join(root, "scenarios");
    const created = createScenario(
      { name: "Session Caps World", content: "Test content." },
      scenariosDir,
    );
    const app = Fastify();
    apps.push(app);
    await app.register(scenarioRoutes, { scenariosDir });
    await app.ready();

    const makeAlternating = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `m${idx}`,
        role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `msg ${idx}`,
      }));

    // Act & Assert — 120 accepted & trimmed to m60..m119
    const put120 = await app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}/brainstorm`,
      payload: { messages: makeAlternating(BRAINSTORM_MESSAGE_LIMIT * 2) },
    });
    expect(put120.statusCode).toBe(200);
    const saved120 = put120.json().messages as Array<{
      id: string;
      role: string;
    }>;
    expect(saved120).toHaveLength(BRAINSTORM_MESSAGE_LIMIT);
    expect(saved120[0]).toMatchObject({ id: "m60", role: "user" });
    expect(saved120[59]?.id).toBe("m119");

    // 121 rejected with 400 and leaves prior 60-message session intact
    const put121 = await app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}/brainstorm`,
      payload: { messages: makeAlternating(BRAINSTORM_MESSAGE_LIMIT * 2 + 1) },
    });
    expect(put121.statusCode).toBe(400);
    expect(put121.json().error).toMatch(/Invalid scenario brainstorm session/i);

    const getAfter121 = await app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/brainstorm`,
    });
    expect(getAfter121.statusCode).toBe(200);
    const after121Msgs = getAfter121.json().messages as Array<{
      id: string;
      role: string;
    }>;
    expect(after121Msgs).toHaveLength(BRAINSTORM_MESSAGE_LIMIT);
    expect(after121Msgs[0]?.id).toBe("m60");
    expect(after121Msgs[59]?.id).toBe("m119");

    // 61 alternating messages starting with "user" trims to 59 starting on "user"
    const put61 = await app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}/brainstorm`,
      payload: { messages: makeAlternating(61) },
    });
    expect(put61.statusCode).toBe(200);
    const saved61 = put61.json().messages as Array<{
      id: string;
      role: string;
    }>;
    expect(saved61).toHaveLength(59);
    expect(saved61[0]?.role).toBe("user");

    // 65 all-assistant messages collapses to floor of 1
    const put65Assistants = await app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}/brainstorm`,
      payload: {
        messages: Array.from({ length: 65 }, (_, idx) => ({
          id: `a${idx}`,
          role: "assistant" as const,
          content: `reply ${idx}`,
        })),
      },
    });
    expect(put65Assistants.statusCode).toBe(200);
    expect(put65Assistants.json().messages).toHaveLength(1);

    // Empty session persists as 200 { messages: [] } vs stale v:2 file -> 404
    const putEmpty = await app.inject({
      method: "PUT",
      url: `/api/scenarios/${created.id}/brainstorm`,
      payload: { messages: [] },
    });
    expect(putEmpty.statusCode).toBe(200);
    const getEmpty = await app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/brainstorm`,
    });
    expect(getEmpty.statusCode).toBe(200);
    expect(getEmpty.json().messages).toEqual([]);

    const folder = scenarioFolderForId(created.id, scenariosDir);
    expect(folder).not.toBeNull();
    writeFileSync(
      brainstormSessionPath(folder!),
      JSON.stringify({
        v: 2,
        updatedAt: "2026-12-24T00:00:00.000Z",
        messages: [{ id: "m1", role: "user", content: "future" }],
      }),
      "utf8",
    );
    const getStale = await app.inject({
      method: "GET",
      url: `/api/scenarios/${created.id}/brainstorm`,
    });
    expect(getStale.statusCode).toBe(404);

    // Path traversal IDs rejected across GET, PUT, and DELETE
    for (const method of ["GET", "PUT", "DELETE"] as const) {
      const res = await app.inject({
        method,
        url: "/api/scenarios/..%2F..%2Fetc/brainstorm",
        ...(method === "PUT" ? { payload: { messages: [] } } : {}),
      });
      expect(res.statusCode).toBe(404);
    }
  });

  it("reads playthrough tags strictly read-only without creating missing dataDir or quarantining malformed JSON", async () => {
    const root = makeTempDir("bl-scen-readonly-tags-");
    const scenariosDir = join(root, "scenarios");
    const missingDataDir = join(root, "never-created-playthroughs");
    const corruptDataDir = join(root, "corrupt-playthroughs");
    mkdirSync(corruptDataDir, { recursive: true });
    const badFlatPath = join(corruptDataDir, "bad-playthrough.json");
    writeFileSync(badFlatPath, "{ not valid json", "utf8");

    const mockProviderManager = {
      resolveTaskProviderConfig: vi.fn(() => null),
      getFetchImpl: vi.fn(() => fetch),
    };

    // 1. Missing dataDir stays absent (zero mkdir side effect)
    const app1 = Fastify();
    apps.push(app1);
    await app1.register(scenarioRoutes, {
      scenariosDir,
      dataDir: missingDataDir,
      providerManager: mockProviderManager as never,
    });
    await app1.ready();

    const resMissing = await app1.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: { name: "Quiet Harbor", content: "Foggy docks." },
    });
    expect(resMissing.statusCode).toBe(200);
    expect(existsSync(missingDataDir)).toBe(false);

    // 2. Malformed playthrough JSON is never renamed/quarantined to .bak
    const app2 = Fastify();
    apps.push(app2);
    await app2.register(scenarioRoutes, {
      scenariosDir,
      dataDir: corruptDataDir,
      providerManager: mockProviderManager as never,
    });
    await app2.ready();

    const resCorrupt = await app2.inject({
      method: "POST",
      url: "/api/scenarios/suggest-tags",
      payload: { name: "Quiet Harbor", content: "Foggy docks." },
    });
    expect(resCorrupt.statusCode).toBe(200);
    expect(existsSync(badFlatPath)).toBe(true);
    expect(
      readdirSync(corruptDataDir).filter((f) => f.includes(".bak")),
    ).toEqual([]);
  });

  it("rejects PUT /api/scenarios/:id/brainstorm with 404 when the scenario folder JSON fails ScenarioCardSchema", async () => {
    const root = makeTempDir("bl-scen-invalid-put-");
    const scenariosDir = join(root, "scenarios");
    const brokenFolder = join(scenariosDir, "broken-world");
    mkdirSync(brokenFolder, { recursive: true });
    // Has matching id so findFolderContainingId finds it, but fails ScenarioCardSchema (missing required fields).
    writeFileSync(
      join(brokenFolder, "broken-world.json"),
      JSON.stringify({ id: "scen_broken_schema" }),
      "utf8",
    );

    const app = Fastify();
    apps.push(app);
    await app.register(scenarioRoutes, { scenariosDir });
    await app.ready();

    const res = await app.inject({
      method: "PUT",
      url: "/api/scenarios/scen_broken_schema/brainstorm",
      payload: {
        messages: [{ id: "m1", role: "user", content: "Hello" }],
      },
    });
    expect(res.statusCode).toBe(404);
    expect(existsSync(brainstormSessionPath(brokenFolder))).toBe(false);
  });

  it("accepts clean CSV tags in parseTagsFromModelOutput Strategy 4 while rejecting mixed prose and bracket fragments", () => {
    expect(
      parseTagsFromModelOutput("dark fantasy, dungeon, slow burn"),
    ).toEqual(["dark fantasy", "dungeon", "slow burn"]);
    expect(
      parseTagsFromModelOutput("Sorry, I cannot tag this., dungeon"),
    ).toEqual([]);
    expect(parseTagsFromModelOutput("theme:noir, [draft]")).toEqual([]);
  });

  it("canonicalizes built-in tags out of EXISTING LIBRARY TAGS in suggestScenarioTags and rejects brainstormScenario immediately on pre-aborted signal", async () => {
    let sentUserPrompt = "";
    const tagFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      sentUserPrompt = body.messages[1]?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: '{"tags":["theme:horror","custom:clockwork"]}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    await suggestScenarioTags(
      {
        name: "Clockwork Crypt",
        content: "Haunted gears.",
        existingTags: [
          "horror",
          "theme:dark fantasy",
          "custom:clockwork",
          "Custom:Clockwork",
        ],
      },
      makeConfig(),
      tagFetch as unknown as typeof fetch,
    );

    const customSectionIdx = sentUserPrompt.indexOf(
      "--- EXISTING LIBRARY TAGS (FOR CONSISTENCY) ---",
    );
    expect(customSectionIdx).toBeGreaterThan(-1);
    const customSection = sentUserPrompt.slice(customSectionIdx);
    expect(customSection).toContain("custom:clockwork");
    expect(customSection).not.toContain("theme:horror");
    expect(customSection).not.toContain("theme:dark_fantasy");
    expect(customSection).not.toContain("dark fantasy");

    // brainstormScenario pre-aborted signal rejects immediately with AbortError and zero fetch calls
    const abortController = new AbortController();
    abortController.abort();
    const neverFetch = vi.fn();
    await expect(
      brainstormScenario(
        {
          scenario: { name: "Aborted", content: "World." },
          chatHistory: [],
          userMessage: "Rewrite",
        },
        makeConfig(),
        neverFetch as unknown as typeof fetch,
        abortController.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(neverFetch).not.toHaveBeenCalled();
  });
});
