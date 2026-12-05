import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getLorebookPositionOptions,
  parseNonNegativeInt,
  parseNullableNonNegativeInt,
} from "../src/client/engine/lorebookEntries";
import { buildApp } from "../src/server/index";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { ProviderManager } from "../src/server/providerManager";
import { lorebookRoutes } from "../src/server/routes/lorebooks";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { requestWithRetry } from "../src/server/provider/openaiClient";
import { closeChapterAction, worldStateAction } from "../src/server/stateActions";
import {
  createBlankPlaythroughRecord,
  createCharacterTemplateRecord,
  createPersonaRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import type { TurnProvider } from "../src/server/provider";
import type { LorebookFile } from "../src/schemas";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeProviderConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test_conn",
    label: "Test",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "test-model",
    temperature: 0.7,
    maxTokens: 1200,
    contextWindow: 32768,
    maxRetries: 0,
    timeoutMs: 10000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 5.5 hotfixes & headless test seams", () => {
  it("BUG-034: worldStateAction and POST /world-state-action support add, reject blank name with 400, and preserve edit/delete", async () => {
    const dataDir = makeTempDir("bl-p55-ws-data-");
    const settingsDir = makeTempDir("bl-p55-ws-settings-");
    const pt = createBlankPlaythroughRecord(dataDir, "World State Add");

    // Direct action test
    const blankRes = worldStateAction(dataDir, pt.id, "new", "add", "   ", "desc");
    expect(blankRes).toEqual({
      ok: false,
      status: 400,
      error: "World State name is required",
    });

    const addRes = worldStateAction(
      dataDir,
      pt.id,
      undefined,
      "add",
      "  Blood Moon Rising ",
      "  The sky glows crimson. ",
    );
    expect(addRes.ok).toBe(true);
    if (addRes.ok) {
      expect(addRes.state.worldState).toHaveLength(1);
      expect(addRes.state.worldState[0].name).toBe("Blood Moon Rising");
      expect(addRes.state.worldState[0].description).toBe("The sky glows crimson.");
    }

    // Route test
    const app = Fastify();
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      manager: new ProviderManager(settingsDir),
    });

    const routeAdd = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/world-state-action`,
      payload: {
        worldStateId: "new",
        action: "add",
        name: "Port Blockade",
        description: "Ships cannot depart.",
      },
    });
    expect(routeAdd.statusCode).toBe(200);
    const updated = routeAdd.json();
    expect(updated.worldState).toHaveLength(2);
    expect(updated.worldState[1].name).toBe("Port Blockade");

    const routeBlank = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/world-state-action`,
      payload: { action: "add", name: "   " },
    });
    expect(routeBlank.statusCode).toBe(400);

    await app.close();
  });

  it("BUG-035: generateNewCharacter raises max_tokens >= 4000, and summarizeChapter/compactStorySoFar raise >= 2048 and reject truncation", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];

    const genProvider = new OpenAICompatibleProvider(
      makeProviderConfig({ maxTokens: 1200 }),
      vi.fn(async (_url, init) => {
        capturedBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  name: "Lyra",
                  storyRole: "Scholar",
                  description: "A keen archivist.",
                }),
              },
            },
          ],
        });
      }) as unknown as typeof fetch,
    );
    await genProvider.generateNewCharacter({
      tier: "simple",
      storyContext: "Library",
    });
    expect(Number(capturedBodies[0].max_tokens)).toBeGreaterThanOrEqual(4000);

    // summarizeChapter raises max_tokens >= 2048 and rejects finish_reason === "length"
    const truncBodies: Array<Record<string, unknown>> = [];
    const truncSummaryProvider = new OpenAICompatibleProvider(
      makeProviderConfig({ maxTokens: 1200 }),
      vi.fn(async (_url, init) => {
        truncBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({
          choices: [
            {
              finish_reason: "length",
              message: {
                content: '{"name":"Broken","fullSummary":"Cut off mid-sent',
              },
            },
          ],
        });
      }) as unknown as typeof fetch,
    );
    await expect(
      truncSummaryProvider.summarizeChapter("USER: Hi\nASSISTANT: Hello"),
    ).rejects.toThrow(/finish_reason='length'/i);
    expect(Number(truncBodies[0].max_tokens)).toBeGreaterThanOrEqual(2048);

    // compactStorySoFar raises max_tokens >= 2048 and rejects finish_reason === "length"
    const compactBodies: Array<Record<string, unknown>> = [];
    const truncCompactProvider = new OpenAICompatibleProvider(
      makeProviderConfig({ maxTokens: 1200 }),
      vi.fn(async (_url, init) => {
        compactBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({
          choices: [
            {
              finish_reason: "length",
              message: { content: "Cut off story summary..." },
            },
          ],
        });
      }) as unknown as typeof fetch,
    );
    await expect(
      truncCompactProvider.compactStorySoFar({
        priorSummary: null,
        chapterTranscriptions: [
          { name: "Ch 1", fullSummary: "Events occurred." },
        ],
        importantEvents: [],
      }),
    ).rejects.toThrow(/finish_reason='length'/i);
    expect(Number(compactBodies[0].max_tokens)).toBeGreaterThanOrEqual(2048);
  });

  it("BUG-036 & @Depth 4: lorebookEntries helpers preserve 0 inputs and expose ST @Depth position 4 + imported ST positions", () => {
    expect(parseNonNegativeInt("0", 100)).toBe(0);
    expect(parseNonNegativeInt("0", 4)).toBe(0);
    expect(parseNonNegativeInt("0", 100, 100)).toBe(0);
    expect(parseNonNegativeInt("", 100)).toBe(100);
    expect(parseNonNegativeInt("abc", 4)).toBe(4);
    expect(parseNonNegativeInt("-5", 4)).toBe(0);
    expect(parseNonNegativeInt("150", 100, 100)).toBe(100);

    expect(parseNullableNonNegativeInt("0")).toBe(0);
    expect(parseNullableNonNegativeInt("")).toBeNull();
    expect(parseNullableNonNegativeInt("  ")).toBeNull();

    const stdOpts = getLorebookPositionOptions(4);
    expect(stdOpts.some((o) => o.value === "4")).toBe(true);
    expect(stdOpts.some((o) => o.value === "2")).toBe(true);

    const st3Opts = getLorebookPositionOptions(3);
    expect(st3Opts.some((o) => o.value === "3")).toBe(true);
    expect(st3Opts.find((o) => o.value === "3")?.label).toContain("#3");
  });

  it("BUG-038: closeChapterAction surfaces non-fatal opening turn failure via warnings while keeping chapter archived", async () => {
    const dataDir = makeTempDir("bl-p55-close-");
    const pt = createBlankPlaythroughRecord(dataDir, "Close Warning Test");
    pt.turn = 3;
    pt.messages = Array.from({ length: 6 }, (_, i) => ({
      id: `m_${i}`,
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Turn content ${i}`,
      createdAt: new Date().toISOString(),
      turn: Math.floor(i / 2) + 1,
    }));
    updatePlaythroughRecord(dataDir, pt);

    const failingOpeningProvider = {
      generateTurn: vi.fn(async () => {
        throw new Error("Upstream 503 during opening scene");
      }),
    } as unknown as TurnProvider;

    const result = await closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter One",
        shortDescription: "First arc",
        fullSummary: "They set off at dawn.",
      },
      failingOpeningProvider,
      true,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.chapters).toHaveLength(1);
      expect(result.warnings).toBeDefined();
      expect(result.warnings?.[0]).toContain("Upstream 503 during opening scene");
    }
    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted?.chapters).toHaveLength(1);
  });

  it("generateScenarioSeed expands {{user}} macro in lorebook context via preferences.playerName and lookupLorebook seam", async () => {
    let capturedPrompt = "";
    const provider = new OpenAICompatibleProvider(
      makeProviderConfig(),
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        capturedPrompt = body.messages?.[0]?.content ?? "";
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  character: { name: "Kael", content: "[Species]: Human\n[Personality]\n- Brave" },
                  startingWorldState: [],
                  items: [],
                  openingText: "Welcome.",
                  openingChoices: [],
                }),
              },
            },
          ],
        });
      }) as unknown as typeof fetch,
    );

    const lorebook: LorebookFile = {
      name: "Realm",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "1": {
          uid: 1,
          key: ["citadel"],
          keysecondary: [],
          content: "The guards salute {{user}} at the Citadel gates.",
          comment: "Citadel",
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
        },
      },
    };

    await provider.generateScenarioSeed(
      {
        name: "Siege",
        setting: "Arriving at the Citadel",
        allowAdditionalCharacters: true,
        playerName: "Rowan",
      },
      ["lb_realm"],
      undefined,
      undefined,
      (id) => (id === "lb_realm" ? lorebook : null),
    );

    expect(capturedPrompt).toContain("The guards salute Rowan at the Citadel gates.");
    expect(capturedPrompt).not.toContain("salute {{user}}");
  });

  it("PUT /api/lorebooks/:id validates schema/entries (400 on malformed) and preserves passthrough ST metadata", async () => {
    const lorebooksDir = makeTempDir("bl-p55-lb-");
    const app = Fastify();
    await app.register(lorebookRoutes, { lorebooksDir });

    const created = await app.inject({
      method: "POST",
      url: "/api/lorebooks",
      payload: { name: "Test Lorebook" },
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();

    // Malformed entries -> 400
    const badEntries = await app.inject({
      method: "PUT",
      url: `/api/lorebooks/${id}`,
      payload: { entries: "not-an-object" },
    });
    expect(badEntries.statusCode).toBe(400);

    // Invalid entry field type -> 400
    const badEntryField = await app.inject({
      method: "PUT",
      url: `/api/lorebooks/${id}`,
      payload: { entries: { "1": { uid: 1, content: 12345 } } },
    });
    expect(badEntryField.statusCode).toBe(400);

    // Valid update with ST @Depth 4 & passthrough metadata -> 200
    const validUpdate = await app.inject({
      method: "PUT",
      url: `/api/lorebooks/${id}`,
      payload: {
        name: "Updated Lorebook",
        scanDepth: 0,
        entries: {
          "1": {
            uid: 1,
            key: ["guild"],
            content: "Guild law.",
            position: 4,
            depth: 0,
            stCustomFlag: true,
          },
        },
      },
    });
    expect(validUpdate.statusCode).toBe(200);
    const saved = validUpdate.json();
    expect(saved.scanDepth).toBe(0);
    expect(saved.entries["1"].position).toBe(4);
    expect(saved.entries["1"].depth).toBe(0);
    expect(saved.entries["1"].stCustomFlag).toBe(true);

    await app.close();
  });

  it("buildApp() boots side-effect-free with isolated temp directories and serves /api/health + isolated CRUD", async () => {
    const dataDir = makeTempDir("bl-app-data-");
    const imagesDir = makeTempDir("bl-app-img-");
    const settingsDir = makeTempDir("bl-app-settings-");
    const charactersDir = makeTempDir("bl-app-chars-");
    const personasDir = makeTempDir("bl-app-personas-");
    const lorebooksDir = makeTempDir("bl-app-lb-");

    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      personasDir,
      lorebooksDir,
      providerManager: new ProviderManager(settingsDir),
    });

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true, name: "bobbinloom" });

    // Isolated lorebook + character + persona CRUD
    const lbRes = await app.inject({
      method: "POST",
      url: "/api/lorebooks",
      payload: { name: "Isolated Book" },
    });
    expect(lbRes.statusCode).toBe(201);
    const lbList = await app.inject({ method: "GET", url: "/api/lorebooks" });
    expect(lbList.json()).toHaveLength(1);

    const charRes = await app.inject({
      method: "POST",
      url: "/api/characters",
      payload: { name: "Isolated Hero" },
    });
    expect(charRes.statusCode).toBe(201);
    const charList = await app.inject({ method: "GET", url: "/api/characters" });
    expect(charList.json()).toHaveLength(1);

    const personaRes = await app.inject({
      method: "POST",
      url: "/api/personas",
      payload: { name: "Isolated Player" },
    });
    expect(personaRes.statusCode).toBe(201);
    const personaList = await app.inject({ method: "GET", url: "/api/personas" });
    expect(personaList.json()).toHaveLength(1);

    await app.close();
  });

  it("requestWithRetry retries transient 429/503 after 400 capability strip, and requestTagsFromMessages does not double-retry exhausted 503s", async () => {
    // 1) 400 strips response_format/min_p -> next call hits transient 503 -> retries stripped body -> 200
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetch400Then503Then200 = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({ error: "min_p unsupported" }, 400);
      })
      .mockImplementationOnce(async (_url, init) => {
        seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({ error: "transient overload" }, 503);
      })
      .mockImplementationOnce(async (_url, init) => {
        seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({
          choices: [{ message: { content: '{"ok":true}' } }],
        });
      });

    const originalBody: Record<string, unknown> = {
      model: "local",
      messages: [{ role: "user", content: "hi" }],
      response_format: { type: "json_object" },
      min_p: 0.05,
    };
    const res = await requestWithRetry(
      makeProviderConfig({ maxRetries: 1 }),
      fetch400Then503Then200,
      originalBody,
    );
    expect(res.ok).toBe(true);
    expect(fetch400Then503Then200).toHaveBeenCalledTimes(3);
    expect(seenBodies[0].min_p).toBe(0.05);
    expect(seenBodies[1].min_p).toBeUndefined();
    expect(seenBodies[1].response_format).toBeUndefined();
    expect(seenBodies[2].min_p).toBeUndefined();
    expect(originalBody.response_format).toEqual({ type: "json_object" });

    // 2) Exhausted 503 in suggestCharacterTags fails after 1 + maxRetries (NOT 2 * (1 + maxRetries))
    const fetch503 = vi.fn<typeof fetch>(async () =>
      jsonResponse({ error: "upstream down" }, 503),
    );
    const provider = new OpenAICompatibleProvider(
      makeProviderConfig({ maxRetries: 1 }),
      fetch503,
    );
    await expect(
      provider.suggestCharacterTags({ name: "Mira", content: "Scout" }, []),
    ).rejects.toThrow(/503/);
    expect(fetch503).toHaveBeenCalledTimes(2);

    // 3) jsonMode: "off" returning 200 with 0 tags does not repeat an identical request
    const fetchEmpty = vi.fn<typeof fetch>(async () =>
      jsonResponse({ choices: [{ message: { content: "" } }] }),
    );
    const noJsonProvider = new OpenAICompatibleProvider(
      makeProviderConfig({ jsonMode: "off", maxRetries: 0 }),
      fetchEmpty,
    );
    await expect(
      noJsonProvider.suggestCharacterTags({ name: "Mira", content: "Scout" }, []),
    ).rejects.toThrow(/recognized tags/i);
    expect(fetchEmpty).toHaveBeenCalledTimes(1);
  });

  it("closeChapterAction aborts cleanly during compaction without archiving chapter or pruning characters on disk", async () => {
    const dataDir = makeTempDir("bl-p55-abort-close-");
    const pt = createBlankPlaythroughRecord(dataDir, "Abort Close Test");
    pt.turn = 20;
    pt.currentChapterStartedAtTurn = 18;
    // Seed 4 prior chapters with Ch 1 already in storyMetaSummaries and Ch 2-4
    // verbatim so closing Ch 5 triggers compactStorySoFar on Ch 2.
    pt.chapters = [1, 2, 3, 4].map((n) => ({
      id: `ch_prior_${n}`,
      name: `Chapter ${n}`,
      shortDescription: `Arc ${n}`,
      fullSummary: `Events of chapter ${n}.`,
      turnRange: { start: (n - 1) * 4 + 1, end: n * 4 },
      messageIds: [],
      memoryEventIds: [],
      createdAt: new Date().toISOString(),
    }));
    pt.storyMetaSummaries = [
      {
        id: "mch_seed",
        summary: "Events of chapter 1.",
        chapterIds: ["ch_prior_1"],
        turnRange: { start: 1, end: 4 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    pt.characters.push({
      id: "inst_stale_guard",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Fading Guard",
      storyRole: "Guard",
      description: "Stands at the gate",
      mood: "neutral",
      towardPlayer: "neutral",
      memorySummary: "Stood watch.",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    pt.messages = Array.from({ length: 6 }, (_, i) => ({
      id: `m_${i}`,
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Quiet scene ${i}`,
      createdAt: new Date().toISOString(),
      turn: 18 + Math.floor(i / 2),
    }));
    updatePlaythroughRecord(dataDir, pt);

    const controller = new AbortController();
    const abortingProvider = {
      compactStorySoFar: vi.fn(async () => {
        controller.abort();
        throw new Error("Request aborted by the client");
      }),
      generateTurn: vi.fn(async () => {
        throw new Error("should not reach opening turn");
      }),
    } as unknown as TurnProvider;

    const result = await closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter Four",
        shortDescription: "Should not persist",
        fullSummary: "Cancelled mid-compaction.",
      },
      abortingProvider,
      true,
      32768,
      controller.signal,
    );

    expect(result).toEqual({
      ok: false,
      status: 499,
      error: "Request aborted by the client",
    });
    const onDisk = getPlaythroughRecord(dataDir, pt.id);
    expect(abortingProvider.compactStorySoFar).toHaveBeenCalledTimes(1);
    expect(onDisk?.chapters).toHaveLength(4);
    expect(onDisk?.characters.some((c) => c.id === "inst_stale_guard")).toBe(
      true,
    );
  });

  it("buildApp() resolves persona and cast exclusively from injected temp dirs on POST /api/playthroughs", async () => {
    const dataDir = makeTempDir("bl-hermetic-data-");
    const imagesDir = makeTempDir("bl-hermetic-img-");
    const settingsDir = makeTempDir("bl-hermetic-settings-");
    const charactersDir = makeTempDir("bl-hermetic-chars-");
    const personasDir = makeTempDir("bl-hermetic-personas-");
    const lorebooksDir = makeTempDir("bl-hermetic-lb-");

    const persona = createPersonaRecord("Hermetic Traveler", undefined, personasDir);
    const ally = createCharacterTemplateRecord("Hermetic Companion", charactersDir);

    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      personasDir,
      lorebooksDir,
      providerManager: new ProviderManager(settingsDir),
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Hermetic Story",
        blank: true,
        personaId: persona.id,
        castIds: [ally.id],
      },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created.playerCharacter.name).toBe("Hermetic Traveler");
    expect(created.characters.some((c: { name: string }) => c.name === "Hermetic Companion")).toBe(true);

    await app.close();
  });

  it("lorebook routes guard array entries on import/PUT, and character PUT persists explicit empty-string clears", async () => {
    const dataDir = makeTempDir("bl-clear-data-");
    const imagesDir = makeTempDir("bl-clear-img-");
    const settingsDir = makeTempDir("bl-clear-settings-");
    const charactersDir = makeTempDir("bl-clear-chars-");
    const personasDir = makeTempDir("bl-clear-personas-");
    const lorebooksDir = makeTempDir("bl-clear-lb-");

    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir,
      imagesDir,
      settingsDir,
      charactersDir,
      personasDir,
      lorebooksDir,
      providerManager: new ProviderManager(settingsDir),
    });

    // 1) POST /api/lorebooks/import skips array entries cleanly instead of spreading them
    const imported = await app.inject({
      method: "POST",
      url: "/api/lorebooks/import",
      payload: {
        filename: "array-test.json",
        contents: {
          name: "Array Test",
          entries: {
            "1": ["not", "an", "entry"],
            "2": { uid: 2, key: ["valid"], content: "Valid lore." },
          },
        },
      },
    });
    expect(imported.statusCode).toBe(201);
    const importedLb = imported.json();
    expect(Object.keys(importedLb.entries)).toEqual(["2"]);

    // 2) PUT /api/lorebooks/:id rejects array entries with 400
    const badPut = await app.inject({
      method: "PUT",
      url: `/api/lorebooks/${importedLb.id}`,
      payload: { entries: { "1": ["bad"] } },
    });
    expect(badPut.statusCode).toBe(400);

    // 3) PUT /api/playthroughs/:id/characters/:characterId persists cleared empty strings
    const pt = createBlankPlaythroughRecord(dataDir, "Clear Field Test");
    pt.characters.push({
      id: "inst_simple_1",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Bram",
      storyRole: "Old Role",
      description: "Old Description",
      mood: "guarded",
      towardPlayer: "wary",
      memorySummary: "Old Memory",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    updatePlaythroughRecord(dataDir, pt);

    const clearRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/characters/inst_simple_1`,
      payload: {
        name: "Bram",
        storyRole: "",
        description: "",
        memorySummary: "",
      },
    });
    expect(clearRes.statusCode).toBe(200);
    const updatedChar = clearRes
      .json()
      .characters.find((c: { id: string }) => c.id === "inst_simple_1");
    expect(updatedChar.storyRole).toBe("");
    expect(updatedChar.description).toBe("");
    expect(updatedChar.memorySummary).toBe("");

    await app.close();
  });
});
