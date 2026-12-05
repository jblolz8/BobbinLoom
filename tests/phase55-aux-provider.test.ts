import { describe, expect, it, vi } from "vitest";
import { SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY } from "../src/engine/playthroughTagTaxonomy";
import type { CharacterFormat } from "../src/schemas";
import {
  OpenAICompatibleProvider,
  extractSheetContentFromOutput,
  parseTagsFromModelOutput,
} from "../src/server/openAiCompatibleProvider";
import {
  TimeoutError,
  requestWithRetry,
} from "../src/server/provider/openaiClient";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";

function testConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "custom",
    label: "Test Provider",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "local-model",
    temperature: 0.7,
    maxTokens: 1200,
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

describe("phase55 auxiliary provider methods & parsers", () => {
  it("convertCharacterSheet enforces max_tokens >= 4000, omits stop, sends json_object, embeds card metadata/feedback, and retries invalid sheets", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      sentBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (calls === 1) {
        return jsonResponse({
          choices: [
            {
              message: {
                content: "Here is some commentary instead of a sheet.",
              },
              finish_reason: "stop",
            },
          ],
        });
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                content:
                  "[Species]: Anthro Fox\n\n[Personality]\n- Sly and watchful.",
              }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({
        maxTokens: 1200,
        stop: ["END"],
        jsonMode: "auto",
        maxRetries: 1,
      }),
      fetchImpl as unknown as typeof fetch,
    );

    const result = await provider.convertCharacterSheet({
      name: "Kitsune Scout",
      content: "A sly fox spirit wandering the frontier.",
      scenario: "Snowbound mountain shrine",
      creatorNotes: "Keep dialogue playful and sharp.",
      tags: ["species:fox", "trickster"],
      feedback: "Emphasize her brass bell collar in Clothing.",
    });

    expect(result).toBe(
      "[Species]: Anthro Fox\n\n[Personality]\n- Sly and watchful.",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sentBodies[0].max_tokens).toBeGreaterThanOrEqual(4000);
    expect(sentBodies[0]).not.toHaveProperty("stop");
    expect(sentBodies[0].response_format).toEqual({ type: "json_object" });

    const prompt = String(
      (sentBodies[0].messages as Array<{ content: string }>)[0]?.content ?? "",
    );
    expect(prompt).toContain("Kitsune Scout");
    expect(prompt).toContain("Snowbound mountain shrine");
    expect(prompt).toContain("Keep dialogue playful and sharp.");
    expect(prompt).toContain("species:fox, trickster");
    expect(prompt).toContain("Emphasize her brass bell collar in Clothing.");
  });

  it("refineCharacterSheet and reformatCharacterSheet embed target format/feedback and report finish_reason length when truncated without a valid sheet", async () => {
    const targetFormat: CharacterFormat = {
      sections: [
        {
          name: "Species",
          order: 1,
          instruction: "Single species label",
          examples: ["Owlkin"],
          exampleBody: "",
          inline: true,
        },
        {
          name: "Quirks",
          order: 2,
          instruction: "Memorable habits",
          examples: ["- Polishes brass goggles when nervous"],
          exampleBody: "- Polishes brass goggles when nervous",
          inline: false,
        },
      ],
    };

    const sentPrompts: string[] = [];
    const responses: Response[] = [
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                content:
                  "[Species]: Owlkin\n\n[Quirks]\n- Polishes brass goggles constantly.",
              }),
            },
            finish_reason: "stop",
          },
        ],
      }),
      jsonResponse({
        choices: [
          {
            message: {
              content: '{"content": "Cut off mid-sentence before closing',
            },
            finish_reason: "length",
          },
        ],
      }),
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                content: "[Species]: Owlkin\n\n[Quirks]\n- Collects buttons.",
              }),
            },
            finish_reason: "stop",
          },
        ],
      }),
      jsonResponse({
        choices: [
          {
            message: {
              content: '{"content": "Truncated before any section headers',
            },
            finish_reason: "length",
          },
        ],
      }),
    ];

    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompts.push(body.messages[0]?.content ?? "");
      return responses.shift()!;
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({ maxRetries: 0 }),
      fetchImpl as unknown as typeof fetch,
    );

    const refined = await provider.refineCharacterSheet(
      "[Species]: Owlkin\n\n[Quirks]\n- Quietly observant",
      "Original owl thief lore",
      "Make her quirks more nervous",
      "Tavern intrigue",
      undefined,
      targetFormat,
    );
    expect(refined).toContain("[Quirks]");
    expect(sentPrompts[0]).toContain("[Quirks]");
    expect(sentPrompts[0]).toContain("Polishes brass goggles when nervous");
    expect(sentPrompts[0]).toContain("Make her quirks more nervous");
    expect(sentPrompts[0]).toContain("Original owl thief lore");
    expect(sentPrompts[0]).toContain("Tavern intrigue");

    await expect(
      provider.refineCharacterSheet(
        "[Species]: Owlkin",
        "Original owl thief lore",
        "Expand quirks",
        "(no additional context)",
        undefined,
        targetFormat,
      ),
    ).rejects.toThrow(/finish_reason:\s*"length"/i);

    const reformatted = await provider.reformatCharacterSheet(
      "Legacy sheet prose about Owlkin habits",
      targetFormat,
      undefined,
      "Merge hobby bullets into Quirks",
    );
    expect(reformatted).toContain("Collects buttons.");
    expect(sentPrompts[2]).toContain("[Species]");
    expect(sentPrompts[2]).toContain("[Quirks]");
    expect(sentPrompts[2]).toContain("Merge hobby bullets into Quirks");
    expect(sentPrompts[2]).toContain(
      "Legacy sheet prose about Owlkin habits",
    );

    await expect(
      provider.reformatCharacterSheet(
        "Legacy sheet prose",
        targetFormat,
        undefined,
        "Merge hobby bullets into Quirks",
      ),
    ).rejects.toThrow(/finish_reason:\s*"length"/i);
  });

  it("suggestPlaythroughTags injects built-in taxonomy, filters case/whitespace built-in duplicates from custom shelf tags, and falls back without response_format", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      sentBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (calls === 1) {
        return jsonResponse({
          choices: [
            {
              message: {
                content: "I cannot emit structured JSON right now.",
              },
              finish_reason: "stop",
            },
          ],
        });
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                tags: [
                  "theme:cosmic_horror",
                  "setting:temple",
                  "custom:clockwork_mystery",
                ],
              }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({ jsonMode: "auto" }),
      fetchImpl as unknown as typeof fetch,
    );

    const result = await provider.suggestPlaythroughTags({
      name: "Sunken Observatory",
      storyContext: "Investigating cosmic horrors under a flooded abbey.",
      currentTags: ["theme:horror"],
      guidance: "Focus on cosmic dread",
      libraryTags: [
        "  THEME:DARK_FANTASY ",
        "Setting:Dungeon",
        "trope:SLOW_BURN",
        "custom:clockwork_mystery",
        "deep_sea_expedition",
      ],
    });

    expect(result).toEqual([
      "theme:cosmic_horror",
      "setting:temple",
      "custom:clockwork_mystery",
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sentBodies[0].response_format).toEqual({ type: "json_object" });
    expect(sentBodies[1]).not.toHaveProperty("response_format");

    const userPrompt = String(
      (sentBodies[0].messages as Array<{ role: string; content: string }>)[1]
        ?.content ?? "",
    );
    expect(userPrompt).toContain(SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.theme[0]);
    expect(userPrompt).toContain(
      SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.setting[0],
    );
    expect(userPrompt).toContain(SUGGESTED_PLAYTHROUGH_TAGS_BY_CATEGORY.trope[0]);

    const customHeader = "--- ADDITIONAL CUSTOM TAGS USED ON SHELF ---";
    const contextHeader = "--- PLAYTHROUGH STORY CONTEXT ---";
    const customSection = userPrompt.slice(
      userPrompt.indexOf(customHeader) + customHeader.length,
      userPrompt.indexOf(contextHeader),
    );
    expect(customSection).toContain("custom:clockwork_mystery");
    expect(customSection).toContain("deep_sea_expedition");
    expect(customSection).not.toMatch(
      /theme:dark_fantasy|setting:dungeon|trope:slow_burn/i,
    );
  });

  it("generateNewCharacter handles simple and detailed tiers, think blocks, clothing trimming/filtering, and requestWithRetry 400 capability fallback", async () => {
    const simpleBodies: Array<Record<string, unknown>> = [];
    const simpleFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      simpleBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      return jsonResponse({
        choices: [
          {
            message: {
              content:
                '<think>Drafting simple NPC\n{"name": "IgnoreMe"}</think>\n' +
                JSON.stringify({
                  name: "  Bramwell  ",
                  storyRole: "  Innkeeper ",
                  description: " A broad-shouldered host. ",
                  mood: " jovial ",
                  towardPlayer: " welcoming ",
                  clothing: [
                    { slot: " Top ", name: " Linen Shirt ", state: " clean " },
                    { slot: "Legs", name: "Wool Trousers" },
                    "not-an-object",
                    42,
                    null,
                    { name: "Missing Slot" },
                    { slot: "Feet" },
                  ],
                }),
            },
          },
        ],
      });
    });

    const simpleProvider = new OpenAICompatibleProvider(
      testConfig({ maxTokens: 2000 }),
      simpleFetch as unknown as typeof fetch,
    );
    const simpleResult = await simpleProvider.generateNewCharacter({
      tier: "simple",
      prompt: "Friendly tavern keeper",
      storyContext: "Bustling harbor inn.",
    });

    expect(simpleResult).toEqual({
      name: "Bramwell",
      storyRole: "Innkeeper",
      description: "A broad-shouldered host.",
      mood: "jovial",
      towardPlayer: "welcoming",
      clothing: [
        { slot: "Top", name: "Linen Shirt", state: "clean" },
        { slot: "Legs", name: "Wool Trousers", state: undefined },
      ],
      sheetContent: undefined,
    });
    const simplePrompt = String(
      (simpleBodies[0].messages as Array<{ content: string }>)[0]?.content ?? "",
    );
    expect(simplePrompt).toContain("Simple NPC");
    expect(simplePrompt).not.toContain('"sheetContent"');

    const detailedBodies: Array<Record<string, unknown>> = [];
    let detailedCalls = 0;
    const detailedFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      detailedCalls += 1;
      detailedBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (detailedCalls === 1) {
        return new Response("Unrecognized parameters", { status: 400 });
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content:
                "<think>Building detailed archivist</think>\n" +
                JSON.stringify({
                  name: "Vesper",
                  storyRole: "Archivist",
                  description: "Keeper of sealed ledgers.",
                  clothing: [{ slot: "Top", name: "Velvet Coat" }],
                  sheetContent:
                    "[Species]: Human\n\n[Personality]\n- Secretive and precise.",
                }),
            },
          },
        ],
      });
    });

    const detailedProvider = new OpenAICompatibleProvider(
      testConfig({
        topP: 0.9,
        minP: 0.05,
        topK: 40,
        repetitionPenalty: 1.1,
        jsonMode: "auto",
      }),
      detailedFetch as unknown as typeof fetch,
    );
    const detailedResult = await detailedProvider.generateNewCharacter({
      tier: "detailed",
      storyContext: "Sunken archive beneath the citadel.",
    });

    expect(detailedFetch).toHaveBeenCalledTimes(2);
    expect(detailedBodies[0]).toMatchObject({
      response_format: { type: "json_object" },
      min_p: 0.05,
      top_k: 40,
      repetition_penalty: 1.1,
      top_p: 0.9,
    });
    expect(detailedBodies[1]).not.toHaveProperty("response_format");
    expect(detailedBodies[1]).not.toHaveProperty("min_p");
    expect(detailedBodies[1]).not.toHaveProperty("top_k");
    expect(detailedBodies[1]).not.toHaveProperty("repetition_penalty");
    expect(detailedBodies[1].top_p).toBe(0.9);
    expect(detailedResult.sheetContent).toBe(
      "[Species]: Human\n\n[Personality]\n- Secretive and precise.",
    );

    const directBodies: Array<Record<string, unknown>> = [];
    let directCalls = 0;
    const directFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      directCalls += 1;
      directBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      if (directCalls === 1) {
        return new Response("Unsupported optional fields", { status: 400 });
      }
      return jsonResponse({ ok: true });
    });

    const directResp = await requestWithRetry(
      testConfig({ maxRetries: 1 }),
      directFetch as unknown as typeof fetch,
      {
        model: "local-model",
        messages: [{ role: "user", content: "ping" }],
        temperature: 0.7,
        response_format: { type: "json_object" },
        min_p: 0.05,
        top_k: 40,
        repetition_penalty: 1.1,
      },
    );
    expect(directResp.ok).toBe(true);
    expect(directBodies).toHaveLength(2);
    expect(directBodies[1]).not.toHaveProperty("response_format");
    expect(directBodies[1]).not.toHaveProperty("min_p");
    expect(directBodies[1]).not.toHaveProperty("top_k");
    expect(directBodies[1]).not.toHaveProperty("repetition_penalty");
    expect(directBodies[1].temperature).toBe(0.7);
  });

  it("extractSheetContentFromOutput supports canonical/alias JSON, section objects, unfenced markdown, and broken single-field quotes; compactStorySoFar consolidates context and throws on empty response", async () => {
    expect(
      extractSheetContentFromOutput(
        '{"content": "  [Species]: Elf\\n\\n[Body]\\n- Height: 5\'8\\"  "}',
      ),
    ).toBe('[Species]: Elf\n\n[Body]\n- Height: 5\'8"');

    expect(
      extractSheetContentFromOutput(
        '{"sheetContent": "[Species]: Dwarf\\n\\n[Personality]\\n- Steadfast"}',
      ),
    ).toBe("[Species]: Dwarf\n\n[Personality]\n- Steadfast");

    expect(
      extractSheetContentFromOutput(
        '{"Species": "Fox", "Body": ["Height: 5\'5\\"", "- Build: Lithe"]}',
      ),
    ).toBe('[Species]: Fox\n\n[Body]\n- Height: 5\'5"\n- Build: Lithe');

    expect(
      extractSheetContentFromOutput(
        "Sure, here is the sheet:\n[Species]: Wolf\n[Personality]\n- Loyal to the pack",
      ),
    ).toBe("[Species]: Wolf\n[Personality]\n- Loyal to the pack");

    expect(extractSheetContentFromOutput("Only one:\n[Species]: Wolf")).toBeNull();

    expect(
      extractSheetContentFromOutput(
        '{"content": "[Species]: Fox\\n[Body]\\n- Height: 5\'7""}',
      ),
    ).toBe('[Species]: Fox\n[Body]\n- Height: 5\'7"');

    const sentPrompts: string[] = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      sentPrompts.push(body.messages[0]?.content ?? "");
      if (calls === 1) {
        return jsonResponse({
          choices: [
            {
              message: {
                content:
                  "  They sailed across the Mist Sea with the Brass Astrolabe.  ",
              },
            },
          ],
        });
      }
      return jsonResponse({
        choices: [{ message: { content: "   " } }],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const compacted = await provider.compactStorySoFar({
      priorSummary: "The party escaped the sunken vault.",
      chapterTranscriptions: [
        {
          name: "Chapter 2",
          fullSummary: "They sailed across the Mist Sea.",
        },
      ],
      importantEvents: [
        {
          type: "quest",
          summary: "Recovered the Brass Astrolabe",
          importance: 8,
          turn: 14,
        },
      ],
    });

    expect(compacted).toEqual({
      summary: "They sailed across the Mist Sea with the Brass Astrolabe.",
    });
    expect(sentPrompts[0]).toContain("The party escaped the sunken vault.");
    expect(sentPrompts[0]).toContain(
      "- Chapter 2: They sailed across the Mist Sea.",
    );
    expect(sentPrompts[0]).toContain(
      "- T14 [quest] Recovered the Brass Astrolabe",
    );

    await expect(
      provider.compactStorySoFar({
        priorSummary: null,
        chapterTranscriptions: [],
        importantEvents: [],
      }),
    ).rejects.toThrow(/compactStorySoFar: empty response/i);
  });

  it("BUG-044: requestWithRetry keeps response_format and min_p stripped on Attempt 1 retry after 400 fallback returns an invalid sheet — see docs/BUGS.md", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sentBodies.push(body);
      if (calls === 1) {
        return new Response("Unsupported parameter: min_p", { status: 400 });
      }
      if (calls === 2) {
        return jsonResponse({
          choices: [
            {
              message: { content: "Invalid prose that is not a sheet." },
              finish_reason: "stop",
            },
          ],
        });
      }
      if ("response_format" in body || "min_p" in body) {
        return new Response("Unsupported parameter: min_p", { status: 400 });
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                content:
                  "[Species]: Elf\n\n[Personality]\n- Calm and observant.",
              }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({ maxRetries: 1, minP: 0.05, jsonMode: "auto" }),
      fetchImpl as unknown as typeof fetch,
    );

    const sheet = await provider.convertCharacterSheet({
      name: "Lyra",
      content: "Elven scout from the silver woods.",
    });

    expect(sheet).toBe("[Species]: Elf\n\n[Personality]\n- Calm and observant.");
    expect(sentBodies).toHaveLength(3);
    expect(sentBodies[0]).toHaveProperty("response_format");
    expect(sentBodies[0]).toHaveProperty("min_p", 0.05);
    expect(sentBodies[1]).not.toHaveProperty("response_format");
    expect(sentBodies[1]).not.toHaveProperty("min_p");
    expect(sentBodies[2]).not.toHaveProperty("response_format");
    expect(sentBodies[2]).not.toHaveProperty("min_p");
  });

  it("BUG-045: suggestCharacterTags and suggestPlaythroughTags do not parse OpenAI envelope keys when choices[0].message.content is null — see docs/BUGS.md", async () => {
    const envelopeNullContent = {
      id: "chatcmpl-123",
      object: "chat.completion",
      created: 1700000000,
      model: "local-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: null },
          finish_reason: "stop",
        },
      ],
    };

    const fetchImpl = vi.fn(async () => jsonResponse(envelopeNullContent));
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    await expect(
      provider.suggestCharacterTags(
        { name: "Mira", content: "[Species]: Fox" },
        [],
      ),
    ).rejects.toThrow(/did not return any recognized tags/i);

    await expect(
      provider.suggestPlaythroughTags({
        name: "Northern Watch",
        storyContext: "Winter patrol along the border.",
      }),
    ).rejects.toThrow(/did not return any recognized tags/i);
  });

  it("BUG-046: suggestCharacterTags fails fast on HTTP 401 Unauthorized and TimeoutError without issuing a duplicate Attempt 2 — see docs/BUGS.md", async () => {
    const authFetch = vi.fn(
      async () => new Response("Invalid API key", { status: 401 }),
    );
    const authProvider = new OpenAICompatibleProvider(
      testConfig({ maxRetries: 1 }),
      authFetch as unknown as typeof fetch,
    );

    await expect(
      authProvider.suggestCharacterTags(
        { name: "Mira", content: "[Species]: Fox" },
        [],
      ),
    ).rejects.toThrow(/401/);
    expect(authFetch).toHaveBeenCalledTimes(1);

    const timeoutFetch = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        }),
    );
    const timeoutProvider = new OpenAICompatibleProvider(
      testConfig({ timeoutMs: 1, maxRetries: 1 }),
      timeoutFetch as unknown as typeof fetch,
    );

    await expect(
      timeoutProvider.suggestCharacterTags(
        { name: "Mira", content: "[Species]: Fox" },
        [],
      ),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(timeoutFetch).toHaveBeenCalledTimes(1);
  });

  it("BUG-046: suggestCharacterTags with an already-aborted AbortSignal does not run Attempt 2 and makes 0 fetch calls — see docs/BUGS.md", async () => {
    const controller = new AbortController();
    controller.abort();

    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: JSON.stringify({ tags: ["elf"] }) } }],
      }),
    );
    const provider = new OpenAICompatibleProvider(
      testConfig({ maxRetries: 1 }),
      fetchImpl as unknown as typeof fetch,
    );
    const executeRequestSpy = vi.spyOn(
      provider as unknown as {
        executeRequest: (...args: unknown[]) => Promise<Response>;
      },
      "executeRequest",
    );

    await expect(
      provider.suggestCharacterTags(
        { name: "Mira", content: "[Species]: Fox" },
        [],
        controller.signal,
      ),
    ).rejects.toThrow(/abort/i);

    expect(fetchImpl).toHaveBeenCalledTimes(0);
    expect(executeRequestSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("BUG-047: parseTagsFromModelOutput preserves apostrophes inside JSON arrays without breaking JSON or leaking brackets — see docs/BUGS.md", () => {
    expect(parseTagsFromModelOutput('["hero\'s_blade", "mage"]')).toEqual([
      "hero's_blade",
      "mage",
    ]);
  });

  it("BUG-048: generateNewCharacter rejects an empty JSON object instead of fabricating Mysterious Stranger — see docs/BUGS.md", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: "{}" } }],
      }),
    );
    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    await expect(
      provider.generateNewCharacter({
        tier: "simple",
        storyContext: "A quiet tavern at dusk.",
      }),
    ).rejects.toThrow();
  });

  it("BUG-048: generateNewCharacter with tier detailed rejects responses missing sheetContent and content — see docs/BUGS.md", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                name: "Kael",
                storyRole: "Alchemist",
                description: "A soot-stained apothecary.",
                mood: "focused",
                towardPlayer: "curious",
                clothing: [{ slot: "Top", name: "Leather apron" }],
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

    await expect(
      provider.generateNewCharacter({
        tier: "detailed",
        storyContext: "An alchemy shop.",
      }),
    ).rejects.toThrow();
  });

  it("BUG-049: compactStorySoFar strips think reasoning blocks and rejects unclosed think-only responses as empty — see docs/BUGS.md", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({
          choices: [
            {
              message: {
                content:
                  "<think>Internal planning: keep Turn 5 details.</think>\nThe party forged an alliance with the guild.",
              },
            },
          ],
        });
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: "<think>only thoughts cut off before closing tag",
            },
          },
        ],
      });
    });

    const provider = new OpenAICompatibleProvider(
      testConfig({}),
      fetchImpl as unknown as typeof fetch,
    );

    const compacted = await provider.compactStorySoFar({
      priorSummary: "Earlier expedition.",
      chapterTranscriptions: [],
      importantEvents: [],
    });
    expect(compacted).toEqual({
      summary: "The party forged an alliance with the guild.",
    });

    await expect(
      provider.compactStorySoFar({
        priorSummary: "Earlier expedition.",
        chapterTranscriptions: [],
        importantEvents: [],
      }),
    ).rejects.toThrow(/compactStorySoFar: empty response/i);
  });

  it("BUG-050: extractSheetContentFromOutput does not capture trailing sibling JSON properties after an unescaped quote — see docs/BUGS.md", () => {
    const extracted = extractSheetContentFromOutput(
      '{"content": "[Species]: Fox\\n[Body]\\n- Height: 5\'7"", "notes": "done"}',
    );

    expect(extracted).toBe('[Species]: Fox\n[Body]\n- Height: 5\'7"');
    expect(extracted).not.toContain("notes");
    expect(extracted).not.toContain("done");
  });
});
