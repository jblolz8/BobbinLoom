import { describe, expect, it, vi } from "vitest";
import {
  createBlankPlaythrough,
  createInitialPlaythrough,
  DEFAULT_CHARACTER_FORMAT,
  NSFW_CHARACTER_FORMAT,
  parseUserInput,
} from "../src/engine/engine";
import { DEMO_TEMPLATE } from "../src/engine/demoData";
import {
  OpenAICompatibleProvider,
  assembleTurnPrompt,
  extractJsonPayload,
  repairRawControlChars,
} from "../src/server/openAiCompatibleProvider";
import {
  A1111_DEFAULT_IMAGE_TIMEOUT_MS,
  buildTextSamplingParams,
  normalizeBaseUrl,
  normalizeImageBaseUrl,
  resolveConnectionConfig,
  resolveImageConfig,
} from "../src/server/providerConfig";
import { authHeaders } from "../src/server/httpAuth";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import {
  EMPTY_MODULE_SET,
  PromptConfigSchema,
  ScenarioSeedSchema,
} from "../src/schemas";
import type { ProviderConnection } from "../src/schemas";
import type { CharacterTemplate } from "../src/schemas";
import type { PromptPresetModule } from "../src/schemas";

/** The global prompt config the builder/provider now read. An empty module set is
 *  the neutral default for tests that do not exercise modules. */
const CFG = { modules: { turn: [] } };
/** assembleTurnPrompt's shipped budget, passed explicitly so the config can ride
 *  in the trailing slot without changing any test's budgeting. */
const DEFAULT_BUDGET = { contextWindow: 65536, reserveOutputTokens: 1200 };

function testConfig(
  overrides: Partial<ResolvedProviderConfig>,
): ResolvedProviderConfig {
  return {
    providerId: "custom",
    label: "Test Provider",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "local-model",
    temperature: 0.8,
    maxTokens: 800,
    contextWindow: 32768,
    maxRetries: 1,
    timeoutMs: 120_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The CURRENT STATE region of the volatile tail block — the state summary and
 *  character sheets only. Excludes the OUTPUT FORMAT contract, which legitimately
 *  names "[Clothing]"/"[Personality]" as canonical section names and would
 *  otherwise satisfy sheet-level assertions by accident. */
/** The JSON example the model is told to return: from the first "{" after `marker`
 *  to its MATCHING "}". A `lastIndexOf("}")` heuristic breaks the moment any prompt
 *  text after the example carries a brace — the macro convention ({{char}}/{{user}})
 *  does exactly that, and would silently over-slice into invalid JSON. */
function jsonExampleAfter(prompt: string, marker: string): string {
  const start = prompt.indexOf("{", prompt.indexOf(marker));
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start; i < prompt.length; i++) {
    if (prompt[i] === "{") depth++;
    else if (prompt[i] === "}") {
      depth--;
      if (depth === 0) return prompt.slice(start, i + 1);
    }
  }
  throw new Error(
    "unbalanced braces: the JSON example in this prompt never closes",
  );
}

function currentStateText(
  assembled: ReturnType<typeof assembleTurnPrompt>,
): string {
  const joined = promptText(assembled);
  const start = joined.indexOf("CURRENT STATE\n");
  if (start === -1) return "";
  const end = joined.indexOf("\n\nPARSED INPUT", start);
  return joined.slice(start, end === -1 ? undefined : end);
}

/** Joins every outgoing message so ordering-agnostic content assertions keep working. */
function promptText(assembled: ReturnType<typeof assembleTurnPrompt>): string {
  return assembled.messages.map((m) => m.content).join("\n\n");
}

const VALID_SEED = {
  character: {
    name: "Mira",
    content: "[Species]: Human\n\n[Body]\n- Height: tall",
  },
  startingWorldState: [],
  items: [],
  additionalCharacters: [],
};

describe("ScenarioSeedSchema", () => {
  it("parses seed missing startingWorldState by defaulting to []", () => {
    const seedWithoutFlags = {
      character: VALID_SEED.character,
      items: [],
    };
    const parsed = ScenarioSeedSchema.safeParse(seedWithoutFlags);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.startingWorldState).toEqual([]);
      expect(parsed.data.additionalCharacters).toEqual([]);
    }
  });
});

describe("provider config", () => {
  it("normalizes OpenAI-compatible base URLs", () => {
    expect(normalizeBaseUrl("https://api.deepseek.com")).toBe(
      "https://api.deepseek.com/v1",
    );
    expect(normalizeBaseUrl("https://api.deepseek.com/v1/")).toBe(
      "https://api.deepseek.com/v1",
    );
  });

  it("resolves a connection with BOBBINLOOM_TIMEOUT_MS and a 120s default", () => {
    const conn: ProviderConnection = {
      id: "ds",
      kind: "text",
      label: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      temperature: 0.8,
      maxTokens: 1400,
      contextWindow: 65536,
    };

    const overridden = resolveConnectionConfig(conn, {
      BOBBINLOOM_TIMEOUT_MS: "45000",
    });
    expect(overridden.timeoutMs).toBe(45000);
    expect(overridden.baseUrl).toBe("https://api.deepseek.com/v1");

    const defaulted = resolveConnectionConfig(conn, {});
    expect(defaulted.timeoutMs).toBe(120_000);
  });
});

describe("image provider config", () => {
  const a1111Conn: ProviderConnection = {
    id: "a1111_local",
    kind: "image",
    label: "Local SD",
    baseUrl: "http://127.0.0.1:7860",
    model: "sd_xl_base_1.0.safetensors",
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    apiStyle: "a1111",
  };

  it("normalizes an a1111 base URL to the WebUI ROOT — no /v1 is appended", () => {
    // Appending /v1 here would turn every path into /v1/sdapi/v1/... → 404.
    expect(normalizeImageBaseUrl("http://127.0.0.1:7860", "a1111")).toBe(
      "http://127.0.0.1:7860",
    );
    expect(normalizeImageBaseUrl("http://127.0.0.1:7860/", "a1111")).toBe(
      "http://127.0.0.1:7860",
    );
    expect(normalizeImageBaseUrl("  http://127.0.0.1:7860///  ", "a1111")).toBe(
      "http://127.0.0.1:7860",
    );
    // An a1111 URL that already ends in /v1 is NOT stripped — it is a path.
    expect(normalizeImageBaseUrl("http://127.0.0.1:7860/v1", "a1111")).toBe(
      "http://127.0.0.1:7860/v1",
    );
  });

  it("keeps the OpenAI-style normalization for openai, venice and an absent style", () => {
    expect(
      normalizeImageBaseUrl("https://api.venice.ai/api/v1", "venice"),
    ).toBe("https://api.venice.ai/api/v1");
    expect(normalizeImageBaseUrl("http://localhost:1234", "openai")).toBe(
      "http://localhost:1234/v1",
    );
    // Absent style = openai, the conservative default (same as createImageProvider).
    expect(normalizeImageBaseUrl("http://localhost:1234")).toBe(
      "http://localhost:1234/v1",
    );
  });

  it("defaults an a1111 request to 10 minutes and leaves the other dialects at 180s", () => {
    expect(resolveImageConfig(a1111Conn, {}).timeoutMs).toBe(
      A1111_DEFAULT_IMAGE_TIMEOUT_MS,
    );
    expect(A1111_DEFAULT_IMAGE_TIMEOUT_MS).toBe(600_000);
    expect(
      resolveImageConfig({ ...a1111Conn, apiStyle: "venice" }, {}).timeoutMs,
    ).toBe(180_000);
    expect(
      resolveImageConfig({ ...a1111Conn, apiStyle: "openai" }, {}).timeoutMs,
    ).toBe(180_000);
    // No style at all is the OpenAI lane, not the a1111 one.
    expect(
      resolveImageConfig({ ...a1111Conn, apiStyle: undefined }, {}).timeoutMs,
    ).toBe(180_000);
  });

  it("resolves the timeout connection > env > dialect default", () => {
    // The connection's own value beats both the env var and the dialect default.
    expect(
      resolveImageConfig(
        { ...a1111Conn, timeoutMs: 120_000 },
        { BOBBINLOOM_IMAGE_TIMEOUT_MS: "45000" },
      ).timeoutMs,
    ).toBe(120_000);
    // The env var beats the dialect default…
    expect(
      resolveImageConfig(a1111Conn, { BOBBINLOOM_IMAGE_TIMEOUT_MS: "45000" })
        .timeoutMs,
    ).toBe(45_000);
    expect(
      resolveImageConfig(
        { ...a1111Conn, apiStyle: "venice" },
        { BOBBINLOOM_IMAGE_TIMEOUT_MS: "45000" },
      ).timeoutMs,
    ).toBe(45_000);
    // …and a non-numeric env value falls back to the dialect default.
    expect(
      resolveImageConfig(a1111Conn, { BOBBINLOOM_IMAGE_TIMEOUT_MS: "soon" })
        .timeoutMs,
    ).toBe(600_000);
  });

  it("carries the style-aware base URL and keeps the image retry default at 1", () => {
    const resolved = resolveImageConfig(a1111Conn, {});
    expect(resolved.baseUrl).toBe("http://127.0.0.1:7860");
    expect(resolved.maxRetries).toBe(1);
    expect(resolved.providerId).toBe("a1111_local");

    const venice = resolveImageConfig(
      {
        ...a1111Conn,
        apiStyle: "venice",
        baseUrl: "https://api.venice.ai/api/v1",
      },
      {},
    );
    expect(venice.baseUrl).toBe("https://api.venice.ai/api/v1");
  });

  it("leaves the TEXT connection resolution untouched — still 120s and still /v1-normalized", () => {
    const textConn: ProviderConnection = {
      id: "ds",
      kind: "text",
      label: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      temperature: 0.8,
      maxTokens: 1400,
      contextWindow: 65536,
    };
    const resolved = resolveConnectionConfig(textConn, {});
    expect(resolved.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(resolved.timeoutMs).toBe(120_000);
    expect(
      resolveConnectionConfig(
        { ...textConn, timeoutMs: 240_000 },
        { BOBBINLOOM_TIMEOUT_MS: "45000" },
      ).timeoutMs,
    ).toBe(240_000);
  });
});

describe("authHeaders", () => {
  it("sends no Authorization header when there is no key", () => {
    expect(authHeaders(undefined)).toEqual({});
    expect(authHeaders("")).toEqual({});
    expect(authHeaders("   ")).toEqual({});
    expect(authHeaders("", "a1111")).toEqual({});
  });

  it("sends a colon-less key as Bearer on every dialect — a1111 included", () => {
    expect(authHeaders("sk-token")).toEqual({
      Authorization: "Bearer sk-token",
    });
    expect(authHeaders("Bearer-ish-token", "a1111")).toEqual({
      Authorization: "Bearer Bearer-ish-token",
    });
    expect(authHeaders("sk-token", "venice")).toEqual({
      Authorization: "Bearer sk-token",
    });
  });

  it("sends a `user:pass` key as HTTP Basic for a1111 — the `--api-auth` form", () => {
    // A1111's `--api-auth user:pass` is HTTP Basic, not a bearer token.
    const expected = Buffer.from("alice:s3cret").toString("base64");
    expect(authHeaders("alice:s3cret", "a1111")).toEqual({
      Authorization: `Basic ${expected}`,
    });
  });

  it("keeps Basic off the other dialects even when the key contains a colon", () => {
    // Venice/OpenAI keys never carry a colon; one that does is still a token.
    expect(authHeaders("alice:s3cret", "venice")).toEqual({
      Authorization: "Bearer alice:s3cret",
    });
    expect(authHeaders("alice:s3cret", "openai")).toEqual({
      Authorization: "Bearer alice:s3cret",
    });
    expect(authHeaders("alice:s3cret")).toEqual({
      Authorization: "Bearer alice:s3cret",
    });
  });

  it("trims the key before it is encoded", () => {
    const expected = Buffer.from("alice:s3cret").toString("base64");
    expect(authHeaders("  alice:s3cret  ", "a1111")).toEqual({
      Authorization: `Basic ${expected}`,
    });
    expect(authHeaders("  sk-token  ", "venice")).toEqual({
      Authorization: "Bearer sk-token",
    });
  });
});

describe("OpenAICompatibleProvider", () => {
  it("posts a chat completion request with auth and json mode when supported", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                narrative: "Mira nods once.",
                choices: ["Ask about the gym"],
                statePatch: { worldStateAdd: ["met_mira"] },
              }),
            },
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        temperature: 0.7,
        maxTokens: 900,
      }),
      fetchImpl as unknown as typeof fetch,
    );

    const state = createInitialPlaythrough("Provider Test");
    const parsed = parseUserInput('I say, "Hello."');
    const { turn } = await provider.generateTurn(parsed, state, true, CFG);

    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-key",
    );

    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("deepseek-chat");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages.length).toBeGreaterThan(0);

    expect(turn.narrative).toContain("Mira");
    expect(turn.choices).toEqual(["Ask about the gym"]);
    expect(turn.statePatch?.worldStateAdd).toContain("met_mira");
  });

  it("extracts JSON from a markdown code fence", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content:
                '```json\n{"narrative":"Fenced narrative","statePatch":{"worldStateAdd":["fenced"]}}\n```',
            },
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const { turn } = await provider.generateTurn(
      parseUserInput("Look around"),
      createInitialPlaythrough("Fence Test"),
      false,
      CFG,
    );

    expect(turn.narrative).toBe("Fenced narrative");
    expect(turn.choices).toBeUndefined();
    expect(turn.statePatch?.worldStateAdd).toContain("fenced");
  });

  it("falls back to raw narrative when the provider does not return JSON", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: "This is not JSON." } }],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const { turn } = await provider.generateTurn(
      parseUserInput("Say nothing"),
      createInitialPlaythrough("Fallback Test"),
      true,
      CFG,
    );

    expect(turn.narrative).toBe("This is not JSON.");
    expect(turn.statePatch).toBeUndefined();
  });

  it("retries transient provider failures", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("server error", { status: 500 }))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: '{"narrative":"Recovered"}' } }],
        }),
      );

    const provider = new OpenAICompatibleProvider(
      testConfig({ maxRetries: 1 }),
      fetchImpl as unknown as typeof fetch,
    );

    const { turn } = await provider.generateTurn(
      parseUserInput("Test retry"),
      createInitialPlaythrough("Retry Test"),
      false,
      CFG,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(turn.narrative).toBe("Recovered");
  });

  it("retries once WITHOUT response_format when the server rejects JSON mode (400)", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("unsupported param: response_format", { status: 400 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: '{"narrative":"No json mode"}' } }],
        }),
      );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const { turn } = await provider.generateTurn(
      parseUserInput("hi"),
      createInitialPlaythrough("Fallback Test"),
      true,
      CFG,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const firstInit = (fetchImpl.mock.calls[0] as unknown[])[1] as RequestInit;
    const firstBody = JSON.parse(String(firstInit.body));
    expect(firstBody.response_format).toEqual({ type: "json_object" });
    const secondInit = (fetchImpl.mock.calls[1] as unknown[])[1] as RequestInit;
    const secondBody = JSON.parse(String(secondInit.body));
    expect(secondBody.response_format).toBeUndefined();
    expect(turn.narrative).toBe("No json mode");
  });

  it("surfaces the error when the no-response_format fallback also fails", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("unsupported param: response_format", { status: 400 }),
      )
      .mockResolvedValueOnce(new Response("still broken", { status: 400 }));

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    await expect(
      provider.generateTurn(
        parseUserInput("hi"),
        createInitialPlaythrough("Fallback Test"),
        false,
        CFG,
      ),
    ).rejects.toThrow(/still broken/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reports real prompt usage measured from the assembled prompt", async () => {
    let sentChars = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages?: Array<{ content: string }>;
      };
      sentChars = (body.messages ?? []).reduce(
        (sum, m) => sum + m.content.length,
        0,
      );
      return jsonResponse({
        choices: [
          {
            message: { content: JSON.stringify({ narrative: "Usage probe" }) },
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const state = createInitialPlaythrough("Usage Test");
    const config = {
      modules: {
        turn: [
          {
            id: "mod_test",
            name: "Test module",
            description: "test",
            content: "You are a meticulous test narrator. ".repeat(12),
            order: 1,
            enabled: true,
          },
        ],
      },
    };
    const { turn, promptUsage } = await provider.generateTurn(
      parseUserInput("Check the meter"),
      state,
      false,
      config,
    );

    expect(turn.narrative).toBe("Usage probe");
    expect(promptUsage).toBeDefined();
    if (!promptUsage) return;

    // Total equals the segment sum and tracks the real payload size (chars/4)
    const sumBreakdown = Object.values(promptUsage.breakdown).reduce(
      (a, b) => a + b,
      0,
    );
    expect(promptUsage.estimated).toBe(sumBreakdown);
    expect(promptUsage.estimated).toBeGreaterThan(sentChars / 4 - 64);
    expect(promptUsage.estimated).toBeLessThan(sentChars / 4 + 64);

    // Regression: output format and state summary are real magnitudes, not ~1 token
    expect(promptUsage.breakdown.outputFormat).toBeGreaterThan(1000);
    expect(promptUsage.breakdown.stateSummary).toBeGreaterThan(100);
    expect(promptUsage.breakdown.modules).toBeGreaterThan(0);
  });

  it("scenario-seed prompt embeds a JSON example that parses (escaped newlines in content)", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = body.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                character: {
                  name: "Mira",
                  content: "[Species]: Human\n\n[Body]\n- Height: tall",
                },
                startingWorldState: [],
                items: [],
                additionalCharacters: [],
              }),
            },
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    await provider.generateScenarioSeed({
      name: "Test World",
      setting: "A quiet starting village.",
      allowAdditionalCharacters: true,
    });

    const example = jsonExampleAfter(
      sentPrompt,
      "Return ONLY a JSON object with this exact shape:",
    );

    expect(() => JSON.parse(example)).not.toThrow();
  });

  it("character-sheet prompt embeds a valid JSON example (escaped newlines, no drift)", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = b.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({ content: "[Species]: Human" }),
            },
          },
        ],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    await provider.generateCharacterSheet(
      {
        name: "Shopkeep",
        description: "A friendly shopkeeper.",
        disposition: "friendly",
      },
      "Setting: Town\nContent Rating: mature\nPlayer Character: Hero",
      undefined,
      NSFW_CHARACTER_FORMAT,
    );
    expect(() =>
      JSON.parse(
        jsonExampleAfter(
          sentPrompt,
          "Return ONLY a JSON object with this exact shape:",
        ),
      ),
    ).not.toThrow();
    expect(sentPrompt).toContain("[Species]");
    expect(sentPrompt).toContain("[Sexual Capabilities]");
    expect(sentPrompt).toContain("in this order: [Species]");
  });

  it("asks for a fenced proposal block rather than a JSON envelope", async () => {
    let sentBody: Record<string, unknown> = {};
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      } & Record<string, unknown>;
      sentBody = b;
      sentPrompt = b.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [{ message: { content: "Just an idea." } }],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    await provider.brainstormCharacter(
      {
        character: { name: "Mira", content: "[Species]: Human" },
        chatHistory: [],
        userMessage: "Any ideas?",
        format: DEFAULT_CHARACTER_FORMAT,
      },
      undefined,
    );

    // No response_format: the envelope is gone, and with it the double request some providers cost.
    expect(sentBody.response_format).toBeUndefined();
    expect(sentPrompt).toContain("Markdown");
    expect(sentPrompt).toContain("```json");
    expect(sentPrompt).not.toContain('"reply"');
  });

  it("invites a new section only when the sheet allows one", async () => {
    const prompts: string[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      prompts.push(b.messages[0]?.content ?? "");
      return jsonResponse({ choices: [{ message: { content: "Fine." } }] });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const base = {
      character: { name: "Mira", content: "[Species]: Human" },
      chatHistory: [],
      userMessage: "Anything else?",
    };

    await provider.brainstormCharacter(
      { ...base, format: DEFAULT_CHARACTER_FORMAT },
      undefined,
    );
    expect(prompts[0]).toContain("[Daily Life]");
    expect(prompts[0]).not.toContain("Never invent one");

    await provider.brainstormCharacter(
      { ...base, format: DEFAULT_CHARACTER_FORMAT, allowNewSections: false },
      undefined,
    );
    expect(prompts[1]).toContain("Never invent one");
  });

  it("reads a fenced proposal block, and reports a section the sheet does not have", async () => {
    const reply = [
      "## Two ideas",
      "",
      "- Give her a craft",
      "",
      "```json",
      JSON.stringify({
        proposedChanges: {
          sections: [
            { header: "Likes", body: "- Tea brewing" },
            { header: "Favourite Weather", body: "- Rain" },
          ],
        },
      }),
      "```",
    ].join(String.fromCharCode(10));
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: reply } }] }),
    );
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const result = await provider.brainstormCharacter(
      {
        character: {
          name: "Mira",
          content: "[Species]: Human\n\n[Likes]\n- Nothing",
        },
        chatHistory: [],
        userMessage: "Give her a hobby",
        format: DEFAULT_CHARACTER_FORMAT,
      },
      undefined,
    );

    expect(result.reply).toContain("## Two ideas");
    expect(result.reply).not.toContain("```");
    expect(result.proposedChanges?.sections).toEqual([
      { header: "Likes", body: "- Tea brewing" },
      { header: "Favourite Weather", body: "- Rain" },
    ]);
    // New sections are allowed by default, so nothing is dropped and the addition is named.
    expect(result.unmappedHeaders).toEqual([]);
    expect(result.newSections).toEqual(["Favourite Weather"]);
    expect(typeof result.model).toBe("string");
  });

  it("brainstorm prompt follows the target character format instead of a hardcoded list", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = b.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify({ reply: "ok" }) } }],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    // Default format (10 sections, no [Sexual Capabilities]).
    await provider.brainstormCharacter(
      {
        character: {
          name: "Mira",
          content: "[Species]: Human\n\n[Personality]\n- Cheerful",
        },
        chatHistory: [],
        userMessage: "Make her more mysterious",
        format: DEFAULT_CHARACTER_FORMAT,
      },
      undefined,
    );
    // The format's section order and instructions are injected.
    expect(sentPrompt).toContain("in this order: [Species]");
    expect(sentPrompt).toContain("Communication - Public");
    expect(sentPrompt).toContain(
      "The character's species, ancestry, or type of being.",
    );
    // The Default format has no [Sexual Capabilities], so the assistant must not demand it.
    expect(sentPrompt).not.toContain("[Sexual Capabilities]");
    // Inline sections are explained from the format, not hardcoded Species/Gender only.
    expect(sentPrompt).toContain("Sections marked inline");

    // NSFW format (11 sections) DOES include Sexual Capabilities guidance.
    await provider.brainstormCharacter(
      {
        character: { name: "Mira", content: "[Species]: Human" },
        chatHistory: [],
        userMessage: "Add kinks",
        format: NSFW_CHARACTER_FORMAT,
      },
      undefined,
    );
    expect(sentPrompt).toContain("[Sexual Capabilities]");
    expect(sentPrompt).toContain("Femdom (giving)");
  });

  it("STORY SO FAR injects the meta-summary plus only the most recent verbatim chapters", () => {
    const pt = createInitialPlaythrough("Story So Far Test");
    pt.chapters = [
      {
        id: "ch_1",
        name: "C1",
        shortDescription: "s",
        fullSummary: "FULL1 body",
        turnRange: { start: 1, end: 1 },
        messageIds: [],
        memoryEventIds: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "ch_2",
        name: "C2",
        shortDescription: "s",
        fullSummary: "FULL2 body",
        turnRange: { start: 2, end: 2 },
        messageIds: [],
        memoryEventIds: [],
        createdAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "ch_3",
        name: "C3",
        shortDescription: "s",
        fullSummary: "FULL3 body",
        turnRange: { start: 3, end: 3 },
        messageIds: [],
        memoryEventIds: [],
        createdAt: "2026-01-03T00:00:00.000Z",
      },
      {
        id: "ch_4",
        name: "C4",
        shortDescription: "s",
        fullSummary: "FULL4 body",
        turnRange: { start: 4, end: 4 },
        messageIds: [],
        memoryEventIds: [],
        createdAt: "2026-01-04T00:00:00.000Z",
      },
      {
        id: "ch_5",
        name: "C5",
        shortDescription: "s",
        fullSummary: "FULL5 body",
        turnRange: { start: 5, end: 5 },
        messageIds: [],
        memoryEventIds: [],
        createdAt: "2026-01-05T00:00:00.000Z",
      },
    ];
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1", "ch_2"],
        turnRange: { start: 1, end: 2 },
        summary: "META rolling summary",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ];

    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    const user = promptText(assembled);

    expect(user).toContain("STORY SO FAR:");
    expect(user).toContain("EARLIER STORY:\nMETA rolling summary");
    // Folded chapters (1,2) are NOT injected verbatim.
    expect(user).not.toContain("FULL1 body");
    expect(user).not.toContain("FULL2 body");
    // Only the last 3 uncompacted (ch_3, ch_4, ch_5) are verbatim.
    expect(user).toContain("FULL3 body");
    expect(user).toContain("FULL4 body");
    expect(user).toContain("FULL5 body");
    expect(user).toContain("RECENT CHAPTERS:");
    expect(assembled.promptUsage.breakdown.storySoFar).toBeGreaterThan(0);
  });

  it("STORY SO FAR is omitted entirely when there are no chapters or meta summaries", () => {
    const pt = createInitialPlaythrough("No Chapters Test");
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).not.toContain("STORY SO FAR:");
    expect(assembled.promptUsage.breakdown.storySoFar).toBe(0);
  });

  it("characterFleshOut and characterAddSimple guidance is present in the prompt", () => {
    const pt = createInitialPlaythrough("Guidance Test");
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain("characterFleshOut");
    expect(promptText(assembled)).toContain("characterAddSimple");
  });

  it("sizes the scenario-seed max_tokens off the connection config (with a 4000 floor)", async () => {
    const sentBodies: Array<{ max_tokens?: number }> = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentBodies.push(
        JSON.parse(String(init?.body)) as { max_tokens?: number },
      );
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });

    // Connection configured above the floor → follows the config.
    const provider = new OpenAICompatibleProvider(
      testConfig({ maxTokens: 6000 }),
      fetchImpl as unknown as typeof fetch,
    );
    await provider.generateScenarioSeed({
      name: "Test World",
      setting: "A village.",
      allowAdditionalCharacters: true,
    });

    // Connection configured below the floor → seed still gets the 4000 floor.
    const lowProvider = new OpenAICompatibleProvider(
      testConfig({ maxTokens: 800 }),
      fetchImpl as unknown as typeof fetch,
    );
    await lowProvider.generateScenarioSeed({
      name: "Test World",
      setting: "A village.",
      allowAdditionalCharacters: true,
    });

    expect(sentBodies[0].max_tokens).toBe(6000);
    expect(sentBodies[1].max_tokens).toBe(4000);
  });

  it("retries generateScenarioSeed when the first completion body is empty", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        // Reasoning model cut off before producing a final answer.
        return jsonResponse({ choices: [{ message: { content: "" } }] });
      }
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const seed = await provider.generateScenarioSeed({
      name: "Test World",
      setting: "A village.",
      allowAdditionalCharacters: true,
    });

    expect(calls).toBe(2);
    expect(seed.character.name).toBe("Mira");
  });

  it("retries generateScenarioSeed when the first completion body is not JSON", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        // Proxy returned a 200 with a non-JSON body (e.g. an HTML error page).
        return new Response("<html>gateway hiccup</html>", { status: 200 });
      }
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const seed = await provider.generateScenarioSeed({
      name: "Test World",
      setting: "A village.",
      allowAdditionalCharacters: true,
    });

    expect(calls).toBe(2);
    expect(seed.character.name).toBe("Mira");
  });

  it("retries generateTurn when the completion content is empty, then succeeds", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ choices: [{ message: { content: "" } }] });
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({ narrative: "The mist clears." }),
            },
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const { turn } = await provider.generateTurn(
      parseUserInput("Look around."),
      createInitialPlaythrough("Retry Turn Test"),
      true,
      CFG,
    );

    expect(calls).toBe(2);
    expect(turn.narrative).toBe("The mist clears.");
  });

  it("still degrades to the placeholder when every generateTurn attempt is empty", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: "" } }] }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const { turn } = await provider.generateTurn(
      parseUserInput("Look around."),
      createInitialPlaythrough("Degrade Turn Test"),
      true,
      CFG,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2); // initial + one retry (maxRetries=1)
    expect(turn.narrative).toBe("The provider returned an empty response.");
  });

  it("surfaces finish_reason on the turn result", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: JSON.stringify({ narrative: "All good." }) },
            finish_reason: "stop",
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const result = await provider.generateTurn(
      parseUserInput("hi"),
      createInitialPlaythrough("FR Test"),
      true,
      CFG,
    );

    expect(result.finishReason).toBe("stop");
  });

  it("reports measured usage when the provider returns a usage block", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: JSON.stringify({ narrative: "ok" }) },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 1234,
          completion_tokens: 210,
          total_tokens: 1444,
        },
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const result = await provider.generateTurn(
      parseUserInput("go"),
      createInitialPlaythrough("Usage Test"),
      true,
      CFG,
    );

    expect(result.measuredUsage).toEqual({
      promptTokens: 1234,
      completionTokens: 210,
    });
  });

  it("omits measured usage when the provider reports none", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: JSON.stringify({ narrative: "ok" }) },
            finish_reason: "stop",
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const result = await provider.generateTurn(
      parseUserInput("go"),
      createInitialPlaythrough("No Usage Test"),
      true,
      CFG,
    );

    expect(result.measuredUsage).toBeUndefined();
  });

  it("reports measured usage on the fallback-narrative branch as well", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        // `choices` is a string, so AssistantTurnSchema rejects the shape and the
        // turn comes back through the fallback-narrative branch.
        choices: [
          {
            message: {
              content: JSON.stringify({
                narrative: "Fallback narrative",
                choices: "not-an-array",
              }),
            },
          },
        ],
        usage: { prompt_tokens: 777, completion_tokens: 42 },
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const result = await provider.generateTurn(
      parseUserInput("go"),
      createInitialPlaythrough("Fallback Usage Test"),
      true,
      CFG,
    );

    // The malformed choices are dropped, which only happens on the fallback branch.
    expect(result.turn.narrative).toBe("Fallback narrative");
    expect(result.turn.choices).toBeUndefined();
    expect(result.measuredUsage).toEqual({
      promptTokens: 777,
      completionTokens: 42,
    });
  });

  it("budgets the transcript against the connection's configured context window", async () => {
    /** 15 user/assistant pairs = 30 visible messages. */
    const seedTranscript = () => {
      const state = createInitialPlaythrough("Budget Wiring Test");
      for (let i = 0; i < 15; i += 1) {
        state.messages.push({
          id: `u${i}`,
          role: "user",
          content: `Player turn ${i}.`,
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: i,
        });
        state.messages.push({
          id: `a${i}`,
          role: "assistant",
          content: `Narrator reply ${i}.`,
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: i,
        });
      }
      return state;
    };

    const sentMessagesFor = async (config: ResolvedProviderConfig) => {
      let sent: Array<{ role: string; content: string }> = [];
      const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
        if (String(url).endsWith("/embeddings")) {
          return jsonResponse({ data: [{ embedding: [0.1] }] });
        }
        sent = (
          JSON.parse(String(init?.body)) as {
            messages: Array<{ role: string; content: string }>;
          }
        ).messages;
        return jsonResponse({
          choices: [
            {
              message: { content: JSON.stringify({ narrative: "ok" }) },
              finish_reason: "stop",
            },
          ],
        });
      });
      const provider = new OpenAICompatibleProvider(
        config,
        fetchImpl as unknown as typeof fetch,
      );
      await provider.generateTurn(
        parseUserInput("I look around."),
        seedTranscript(),
        true,
        CFG,
      );
      return sent;
    };

    // 2048-token window with 1000 reserved for the completion: the fixed prompt
    // cost (output contract + state summary) alone exceeds what remains, so only
    // the minimum history window survives. A dropped budget argument would send
    // all 30 messages here instead — that is the regression this pins.
    const tight = await sentMessagesFor(
      testConfig({ contextWindow: 2048, maxTokens: 1000 }),
    );
    // Same transcript against a real 64k window: every seeded message is sent.
    const roomy = await sentMessagesFor(
      testConfig({ contextWindow: 65536, maxTokens: 1000 }),
    );

    expect(tight.length).toBe(4); // newest user/assistant + current user + post-history state/output system (no empty leading system)
    expect(roomy.length).toBe(32); // all 30 seeded + current user + post-history state/output system
    expect(tight.filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(roomy.filter((m) => m.role === "assistant")).toHaveLength(15);
    for (let i = 0; i < 15; i += 1) {
      expect(roomy.some((m) => m.content === `Player turn ${i}.`)).toBe(true);
      expect(roomy.some((m) => m.content === `Narrator reply ${i}.`)).toBe(
        true,
      );
    }
    expect(tight.some((m) => m.content === "Player turn 0.")).toBe(false);
  });

  it("reports truncation explicitly when the scenario seed is cut off at the token limit", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            // Truncated JSON — extraction can't repair unbalanced braces.
            message: { content: '{"character": {"name": "A"' },
            finish_reason: "length",
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    await expect(
      provider.generateScenarioSeed({
        name: "Test World",
        setting: "A village.",
        allowAdditionalCharacters: true,
      }),
    ).rejects.toThrow(/token limit/i);
  });

  it("replaces a blank narrative in valid JSON with the placeholder but keeps the statePatch", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                narrative: "",
                statePatch: { worldStateAdd: ["met_mira"] },
              }),
            },
          },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const { turn } = await provider.generateTurn(
      parseUserInput("hi"),
      createInitialPlaythrough("Blank Narrative Test"),
      true,
      CFG,
    );

    expect(turn.narrative).toBe("The provider returned an empty response.");
    expect(turn.statePatch?.worldStateAdd).toContain("met_mira");
  });

  it("treats whitespace-only narratives as empty", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          { message: { content: JSON.stringify({ narrative: "   " }) } },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const { turn } = await provider.generateTurn(
      parseUserInput("hi"),
      createInitialPlaythrough("Whitespace Test"),
      true,
      CFG,
    );

    expect(turn.narrative).toBe("The provider returned an empty response.");
  });

  it("aborts the in-flight provider request when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal | undefined;
      if (signal?.aborted) {
        return Promise.reject(
          new DOMException("The operation was aborted.", "AbortError"),
        );
      }
      // Hang until the request is aborted — like a slow model call.
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    const promise = provider.generateTurn(
      parseUserInput("hi"),
      createInitialPlaythrough("Abort Test"),
      true,
      CFG,
      controller.signal,
    );

    controller.abort();

    await expect(promise).rejects.toThrow();
    // No retry after the abort — exactly one attempt.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not start a provider request when the caller's signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: JSON.stringify({ narrative: "x" }) } }],
      }),
    );

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    await expect(
      provider.generateTurn(
        parseUserInput("hi"),
        createInitialPlaythrough("PreAbort Test"),
        true,
        CFG,
        controller.signal,
      ),
    ).rejects.toThrow("Request aborted by the client");

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("extractJsonPayload with raw control characters", () => {
  it("parses JSON whose string values contain raw newlines (repair path)", () => {
    const raw = '{"content": "line1\nline2"}';
    const result = extractJsonPayload(raw);
    expect(result).toEqual({ content: "line1\nline2" });
  });

  it("repairs raw newlines inside strings within a markdown fence", () => {
    const raw = "```json\n" + '{"content": "line1\nline2"}' + "\n```";
    const result = extractJsonPayload(raw);
    expect(result).toEqual({ content: "line1\nline2" });
  });

  it("repairs raw newlines when JSON is extracted from surrounding prose", () => {
    const raw =
      "The result is:\n" + '{"content": "line1\nline2"}' + "\nHope that helps.";
    const result = extractJsonPayload(raw);
    expect(result).toEqual({ content: "line1\nline2" });
  });

  it("repairs tab and carriage-return control characters inside strings", () => {
    const raw = '{"a": "x\ty", "b": "u\r\nv"}';
    const result = extractJsonPayload(raw);
    expect(result).toEqual({ a: "x\ty", b: "u\r\nv" });
  });

  it("escapes other control characters inside strings as \\uXXXX", () => {
    const raw = '{"a": "x\u0001y"}';
    const result = extractJsonPayload(raw);
    expect(result).toEqual({ a: "x\u0001y" });
  });

  it("still returns null for non-JSON input", () => {
    expect(extractJsonPayload("This is not JSON.")).toBeNull();
    expect(extractJsonPayload("")).toBeNull();
  });
});

describe("repairRawControlChars", () => {
  it("leaves already-escaped sequences untouched", () => {
    const text = '{"content": "line1\\nline2"}';
    expect(repairRawControlChars(text)).toBe(text);
  });

  it("does not alter string values made of plain text", () => {
    const text = '{"a": "hello world"}';
    expect(repairRawControlChars(text)).toBe(text);
  });

  it("leaves newline whitespace between tokens alone", () => {
    const text = '{\n  "a": 1\n}';
    expect(repairRawControlChars(text)).toBe(text);
  });

  it("respects escaped quotes when tracking string boundaries", () => {
    const text = '{"a": "say \\"hi\\"\nnext"}';
    expect(JSON.parse(repairRawControlChars(text))).toEqual({
      a: 'say "hi"\nnext',
    });
  });

  it("does not double-escape already-repaired sequences (idempotent)", () => {
    const repaired = repairRawControlChars('{"a": "x\ny"}');
    expect(repairRawControlChars(repaired)).toBe(repaired);
  });

  it("drops backslashes before invalid escape characters like \\' inside strings", () => {
    const text = '{"a": "Siren\\\'s Lament"}';
    expect(repairRawControlChars(text)).toBe('{"a": "Siren\'s Lament"}');
  });

  it("keeps valid escape sequences while dropping invalid ones", () => {
    const text = '{"a": "Siren\\\'s \\nLament \\"unquoted\\""}';
    // \\' -> ' (dropped), \\n -> kept, \\" -> kept
    expect(repairRawControlChars(text)).toBe(
      '{"a": "Siren\'s \\nLament \\"unquoted\\""}',
    );
  });
});

describe("resolveConnectionConfig", () => {
  const conn: ProviderConnection = {
    id: "local_lmstudio",
    kind: "text",
    label: "Local",
    baseUrl: "http://localhost:1234",
    apiKey: "abc",
    model: "my-model",
    temperature: 0.5,
    maxTokens: 900,
    contextWindow: 32768,
  };
  it("maps a connection to a resolved config (normalizing the base URL)", () => {
    const cfg = resolveConnectionConfig(conn, {});
    expect(cfg.providerId).toBe("local_lmstudio");
    expect(cfg.baseUrl).toBe("http://localhost:1234/v1");
    expect(cfg.apiKey).toBe("abc");
    expect(cfg.model).toBe("my-model");
    expect(cfg.temperature).toBe(0.5);
    expect(cfg.timeoutMs).toBe(120_000);
  });
  it("honors timeout/retries env overrides", () => {
    const cfg = resolveConnectionConfig(conn, {
      BOBBINLOOM_TIMEOUT_MS: "30000",
      BOBBINLOOM_MAX_RETRIES: "3",
    });
    expect(cfg.timeoutMs).toBe(30000);
    expect(cfg.maxRetries).toBe(3);
  });
});

describe("presence-gated character injection", () => {
  const CLOTHED_TEMPLATE: CharacterTemplate = {
    id: "char_aya",
    name: "Aya",
    version: 1,
    summary: "Quiet swordswoman",
    startingClothing: [],
    content: [
      "[Species]: Human",
      "",
      "[Clothing]",
      "- Top: Torn silk blouse",
      "- Legs: Leather pants",
      "",
      "[Personality]",
      "- Quiet observer.",
    ].join("\n"),
  };

  it("renders active characters with their full sheet and no INACTIVE block", () => {
    const pt = createInitialPlaythrough("Presence Present Test");
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain(
      "ACTIVE CHARACTER [Detailed Character]: Mira",
    );
    expect(promptText(assembled)).toContain(
      "- Values competence, honesty, and self-control.",
    );
    expect(promptText(assembled)).not.toContain("INACTIVE CHARACTERS");
  });

  it("demotes inactive characters to a one-liner and withholds the full sheet", () => {
    const pt = createInitialPlaythrough("Presence Absent Test");
    const miraId = pt.characters[0].id;
    pt.activeCharacters = [];
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain("INACTIVE CHARACTERS");
    expect(promptText(assembled)).toContain(
      `- [Detailed Character] Mira (${miraId})`,
    );
    // Full sheet withheld for the inactive character.
    expect(promptText(assembled)).not.toContain(
      "- Values competence, honesty, and self-control.",
    );
    expect(promptText(assembled)).not.toContain("[RUNTIME STATE]");
  });

  it("includes towardPlayer brackets in the inactive line only when non-neutral", () => {
    const pt = createInitialPlaythrough("Presence Toward Test");
    const miraId = pt.characters[0].id;
    pt.activeCharacters = [];
    pt.characters[0].towardPlayer = "wary";
    const wary = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(wary)).toContain(`[Role: Stranger] [wary] —`);
    pt.characters[0].towardPlayer = "neutral";
    const neutral = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(neutral)).toContain(`[Role: Stranger] —`);
    expect(promptText(neutral)).not.toContain("[neutral]");
  });

  it("appends conditions to the inactive line only when non-empty", () => {
    const pt = createInitialPlaythrough("Presence Conditions Test");
    pt.activeCharacters = [];
    pt.characters[0].conditions = ["🤕 wounded"];
    const wounded = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    // The OUTPUT FORMAT contract's own guidance quotes "(e.g. \"🤕 wounded\")",
    // so the character's condition line must be checked in CURRENT STATE only.
    expect(currentStateText(wounded)).toContain("🤕 wounded");
    pt.characters[0].conditions = [];
    const clean = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(currentStateText(clean)).not.toContain("🤕 wounded");
  });

  it("treats a blank playthrough with all characters active as fully present", () => {
    const pt = createBlankPlaythrough("Presence Blank Test", undefined, [
      DEMO_TEMPLATE,
    ]);
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain(
      "ACTIVE CHARACTER [Detailed Character]: Mira",
    );
    expect(promptText(assembled)).not.toContain("INACTIVE CHARACTERS");
  });

  it("keeps all instance ids in the Allowed IDs line regardless of presence", () => {
    const pt = createInitialPlaythrough("Presence AllowedIds Test", undefined, [
      DEMO_TEMPLATE,
      CLOTHED_TEMPLATE,
    ]);
    pt.activeCharacters = [pt.characters[0].id];
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain(
      `Characters: ${pt.characters[0].id}, ${pt.characters[1].id}`,
    );
    expect(promptText(assembled)).toContain("INACTIVE CHARACTERS");
  });

  it("omits the raw [Clothing] section and renders a derived line when structured clothing exists", () => {
    const pt = createInitialPlaythrough("Presence Clothing Test", undefined, [
      CLOTHED_TEMPLATE,
    ]);
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain(
      "ACTIVE CHARACTER [Detailed Character]: Aya",
    );
    // Sheet-level assertions target the CURRENT STATE region: the OUTPUT FORMAT
    // contract also lists "[Clothing]"/"[Personality]" as canonical section names.
    expect(currentStateText(assembled)).not.toContain("[Clothing]");
    expect(promptText(assembled)).toContain(
      "Clothing: Top: Torn silk blouse; Legs: Leather pants",
    );
    // The rest of the sheet is still injected verbatim.
    expect(currentStateText(assembled)).toContain("[Personality]");
    expect(promptText(assembled)).toContain("Quiet observer.");
  });

  it("injects the blob unchanged when the character wears no structured clothing", () => {
    const pt = createInitialPlaythrough("Presence NoClothing Test");
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain(
      "ACTIVE CHARACTER [Detailed Character]: Mira",
    );
    expect(promptText(assembled)).toContain("[Species]: Human");
    expect(currentStateText(assembled)).toContain("[Personality]");
    expect(promptText(assembled)).toContain(
      "- Values competence, honesty, and self-control.",
    );
  });

  it("documents the active/inactive character rules and characterClothing* patches in the system prompt", () => {
    const pt = createInitialPlaythrough("Presence System Test");
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain(
      "characterClothingAdd/Remove/SetState/Set: manage a character's worn clothing.",
    );
    expect(promptText(assembled)).toContain(
      'The "Clothing" section is managed via characterClothing* patches',
    );
    expect(promptText(assembled)).toContain(
      "Active characters are present in the scene. Inactive characters are off-screen.",
    );
    expect(promptText(assembled)).toContain(
      "Inactive characters can still be affected by statePatch",
    );
    expect(promptText(assembled)).toContain(
      "While a character is off-screen they may evolve",
    );
  });
});

describe("CCv2 runtime macros (D10)", () => {
  const CCV2_TEMPLATE: CharacterTemplate = {
    id: "tmpl_ccv2_macro",
    name: "Mira",
    version: 1,
    summary: "",
    startingClothing: [],
    content: "{{char}} loves {{user}}",
    format: "ccv2",
  };

  const BL_MACRO_TEMPLATE: CharacterTemplate = {
    id: "tmpl_bl_macro",
    name: "Mira",
    version: 1,
    summary: "",
    startingClothing: [],
    content: "{{Char}} greets {{User}} warmly.",
  };

  it("expands {{char}}/{{user}} for a CCv2-backed sheet at prompt build time", () => {
    const pt = createInitialPlaythrough("CCv2 Macro Test", undefined, [
      CCV2_TEMPLATE,
    ]);
    pt.playerCharacter.name = "Anon";
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    // Sheet is rendered verbatim + macros expanded (D6/D10).
    expect(promptText(assembled)).toContain(
      "ACTIVE CHARACTER [Detailed Character]: Mira",
    );
    expect(promptText(assembled)).toContain("Mira loves Anon");
    // Raw macros never leak into the prompt.
    expect(promptText(assembled)).not.toContain("{{char}}");
    expect(promptText(assembled)).not.toContain("{{user}}");
  });

  it("expands macros in BL sheets too (shared path, case-insensitive)", () => {
    const pt = createInitialPlaythrough("BL Macro Test", undefined, [
      BL_MACRO_TEMPLATE,
    ]);
    pt.playerCharacter.name = "Anon";
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain("Mira greets Anon warmly.");
    expect(promptText(assembled)).not.toContain("{{Char}}");
  });

  it("expands macros in the inactive-character one-liner summary", () => {
    const pt = createInitialPlaythrough("CCv2 Absent Macro Test", undefined, [
      CCV2_TEMPLATE,
    ]);
    pt.playerCharacter.name = "Anon";
    pt.activeCharacters = [];
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      pt,
      true,
      [],
      DEFAULT_BUDGET,
      CFG,
    );
    expect(promptText(assembled)).toContain("INACTIVE CHARACTERS");
    expect(promptText(assembled)).not.toContain("{{char}}");
  });
});

describe("turn prompt modules + hardcoded tone", () => {
  it("injects turn-context modules into the turn prompt; the scenario-seed prompt uses the hardcoded neutral tone (no module system)", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = body.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const turnModule: PromptPresetModule = {
      id: "mod_turn",
      name: "Turn tone",
      description: "test",
      content: "TURN MARKER",
      order: 98,
      enabled: true,
    };

    await provider.generateScenarioSeed(
      {
        name: "Test World",
        setting: "A quiet starting village.",
        allowAdditionalCharacters: true,
      },
      undefined,
    );
    expect(sentPrompt).toContain("Write in a neutral tone");
    expect(sentPrompt).not.toContain("TURN MARKER");

    const state = createInitialPlaythrough("Context Isolation");
    const config = { modules: { turn: [turnModule] } };
    const assembled = assembleTurnPrompt(
      parseUserInput("go"),
      state,
      true,
      [],
      DEFAULT_BUDGET,
      config,
    );
    expect(promptText(assembled)).toContain("TURN MARKER");
  });

  it("makes the scenario-seed prompt cast-aware and names the lead companion", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = body.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    await provider.generateScenarioSeed({
      name: "Test World",
      setting: "A quiet starting village.",
      cast: [{ name: "Mira", summary: "a fox companion" }],
      allowAdditionalCharacters: true,
    });
    expect(sentPrompt).toContain("EXISTING CAST");
    expect(sentPrompt).toContain("Mira");
    expect(sentPrompt).toContain("a fox companion");
    expect(sentPrompt).toContain("lead companion is Mira");
  });

  it("character-sheet prompt is format-driven (no sheet-context module injection)", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = b.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({ content: "[Species]: Human" }),
            },
          },
        ],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );
    await provider.generateCharacterSheet(
      { name: "Shopkeep", description: "A friendly shopkeeper." },
      "Setting: Town",
    );
    expect(sentPrompt).toContain("[Species]");
    expect(sentPrompt).toContain("in this order: [Species]");
  });

  it("scenario-seed section-header guidance is format-driven (NSFW includes Sexual Capabilities)", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = b.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    // Default format (10 sections, no Sexual Capabilities).
    await provider.generateScenarioSeed(
      {
        name: "World",
        setting: "A quiet village.",
        allowAdditionalCharacters: true,
      },
      undefined,
      undefined,
      DEFAULT_CHARACTER_FORMAT,
    );
    expect(sentPrompt).toContain(
      "Use the standard section headers, in this order: [Species], [Gender], [Body]",
    );
    expect(sentPrompt).not.toContain("Sexual Capabilities");

    // NSFW format (11 sections).
    await provider.generateScenarioSeed(
      {
        name: "World",
        setting: "A quiet village.",
        allowAdditionalCharacters: true,
      },
      undefined,
      undefined,
      NSFW_CHARACTER_FORMAT,
    );
    expect(sentPrompt).toContain("[Sexual Capabilities]");
  });

  it("scenario-seed prompt carries the format rules, so new-playthrough sheets get the same guidance as the other paths", async () => {
    let sentPrompt = "";
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompt = b.messages[0]?.content ?? "";
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(VALID_SEED) } }],
      });
    });
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    await provider.generateScenarioSeed(
      {
        name: "World",
        setting: "A quiet village.",
        allowAdditionalCharacters: true,
      },
      undefined,
      undefined,
      DEFAULT_CHARACTER_FORMAT,
    );

    // The per-section guidance, not just the sample sheet blob. This path used to be
    // the only creation path without buildFormatRules, and its sheets came out at one
    // bullet for Personality / Communication / Sexual Capabilities.
    expect(sentPrompt).toContain(
      "Use the standard section headers, in this order:",
    );
    expect(sentPrompt).toContain("4-6 bullets");
    // The Clothing convention rides along once, and the old three-slot line is gone.
    expect(sentPrompt).toContain("one garment per bullet");
    expect(sentPrompt).toContain("never invent a catch-all slot");
    expect(sentPrompt).not.toContain(
      "(- Top: ..., - Bottom: ..., - Feet: ...)",
    );
    // The multi-bullet sample body is what the model imitates. This phrase exists only
    // in the Clothing exampleBody, never in its one-line examples.
    expect(sentPrompt).toContain("Two dot stud earrings");
    // And the macro convention ships with the same rules, so a sheet written by this
    // path keeps {{char}}/{{user}} instead of hardcoding names.
    expect(sentPrompt).toContain("{{char}}");
    expect(sentPrompt).toContain("{{user}}");
    expect(sentPrompt).toContain("Never resolve or rewrite");

    // And the embedded JSON example is still valid JSON, despite the braces the
    // macro line adds after it.
    expect(() =>
      JSON.parse(
        jsonExampleAfter(
          sentPrompt,
          "Return ONLY a JSON object with this exact shape:",
        ),
      ),
    ).not.toThrow();
  });

  it("normalizes a legacy flat-array module set into turn modules", () => {
    const parsed = PromptConfigSchema.parse({
      modules: [
        {
          id: "mod_legacy",
          name: "Legacy module",
          description: "test",
          content: "content",
          order: 1,
          enabled: true,
        },
      ],
    });
    expect(parsed.modules.turn).toHaveLength(1);
    expect(parsed.modules.turn[0].id).toBe("mod_legacy");
  });

  it("buildTextSamplingParams only emits configured sampler fields and respects jsonMode off", async () => {
    expect(
      buildTextSamplingParams(testConfig({}), { jsonObject: true }),
    ).toEqual({
      response_format: { type: "json_object" },
    });
    expect(
      buildTextSamplingParams(testConfig({ jsonMode: "off" }), {
        jsonObject: true,
      }),
    ).toEqual({});
    expect(
      buildTextSamplingParams(testConfig({ jsonMode: "auto" }), {
        jsonObject: false,
      }),
    ).toEqual({});

    const full = buildTextSamplingParams(
      testConfig({
        topP: 0.92,
        minP: 0.05,
        topK: 40,
        frequencyPenalty: 0.25,
        presencePenalty: 0.4,
        repetitionPenalty: 1.08,
        stop: ["Player:", "\nUser:"],
      }),
      { includeStop: true, jsonObject: true },
    );
    expect(full).toEqual({
      top_p: 0.92,
      min_p: 0.05,
      top_k: 40,
      frequency_penalty: 0.25,
      presence_penalty: 0.4,
      repetition_penalty: 1.08,
      stop: ["Player:", "\nUser:"],
      response_format: { type: "json_object" },
    });

    const sentBodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      sentBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (calls === 1) {
        return new Response("Unrecognized request argument: min_p", {
          status: 400,
        });
      }
      return jsonResponse({
        choices: [
          {
            message: { content: JSON.stringify({ narrative: "Recovered!" }) },
            finish_reason: "stop",
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({
        topP: 0.9,
        minP: 0.05,
        topK: 40,
        repetitionPenalty: 1.1,
        frequencyPenalty: 0.2,
      }),
      fetchImpl as unknown as typeof fetch,
    );
    const { turn } = await provider.generateTurn(
      parseUserInput("hi"),
      createInitialPlaythrough("Extended Sampler Fallback"),
      true,
      CFG,
    );
    expect(turn.narrative).toBe("Recovered!");
    expect(sentBodies[0].min_p).toBe(0.05);
    expect(sentBodies[0].top_k).toBe(40);
    expect(sentBodies[0].repetition_penalty).toBe(1.1);
    expect(sentBodies[1].min_p).toBeUndefined();
    expect(sentBodies[1].top_k).toBeUndefined();
    expect(sentBodies[1].repetition_penalty).toBeUndefined();
    expect(sentBodies[1].top_p).toBe(0.9);
    expect(sentBodies[1].frequency_penalty).toBe(0.2);
  });
});
