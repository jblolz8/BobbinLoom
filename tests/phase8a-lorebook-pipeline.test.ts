import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../src/engine/engine";
import { REGEX_PLACEMENT } from "../src/engine/regexEngine";
import type {
  ActivatedLorebookEntryInfo,
  LorebookEntry,
  LorebookFile,
  PromptConfig,
  RegexScript,
} from "../src/schemas";
import { buildApp } from "../src/server/index";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import { MockProvider, type EmbeddingProvider } from "../src/server/provider";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import { createProviderManager } from "../src/server/providerManager";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  saveLorebook,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  executeTurn,
  mergeConcurrentPlaythroughEdits,
} from "../src/server/turnActions";

const tempDirs: string[] = [];
const openApps: Array<{ close: () => Promise<void> }> = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase8a-pipe-"));
  tempDirs.push(dir);
  return dir;
}

const MINIMAL_PROMPT_CONFIG: PromptConfig = { modules: { turn: [] } };

afterEach(async () => {
  vi.restoreAllMocks();
  while (openApps.length) {
    const app = openApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 8A Lorebook Pipeline & Route Contracts", () => {
  it("executeTurn_SinglePassPostRegexScanAndTimingCommit_IncludesCurrentInputAndSkipsPostTurnRescan", async () => {
    // Arrange
    const playthrough = createInitialPlaythrough("Pipeline Contract");
    playthrough.messages = [];
    playthrough.lorebookIds = ["lb_pipe"];

    const lorebook = makeLorebook("Pipe Book", [
      makeEntry({
        uid: 1,
        key: ["rewritten-lore-key"],
        sticky: 2,
        cooldown: 0,
        position: 0,
        content: "Secret lore for {{user}}.",
      }),
      makeEntry({
        uid: 2,
        key: ["raw-trigger"],
        sticky: 2,
        cooldown: 0,
        position: 0,
        content: "Raw trigger should not fire.",
      }),
    ]);

    const promptOnlyRegex: RegexScript = {
      id: "rx_1",
      scriptName: "Rewrite trigger",
      findRegex: "/raw-trigger/i",
      replaceString: "rewritten-lore-key",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.USER_INPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: null,
      maxDepth: null,
    };

    const getLorebookSpy = vi.fn((id: string) =>
      id === "lb_pipe" ? lorebook : null,
    );
    const embedTextsSpy = vi.fn(async (_texts: string[]) => [[1, 0]]);
    const embeddingProvider: EmbeddingProvider = {
      providerId: "embed-test-provider",
      model: "embed-test",
      embedTexts: embedTextsSpy,
    };

    // Act
    const res = await executeTurn(
      playthrough,
      "raw-trigger",
      new MockProvider(),
      false,
      65536,
      {
        getLorebook: getLorebookSpy,
        globalRegexScripts: [promptOnlyRegex],
        embeddingProvider,
      },
      MINIMAL_PROMPT_CONFIG,
    );

    // Assert
    const queryEmbedCalls = embedTextsSpy.mock.calls.filter(
      ([texts]) => texts.length === 1 && texts[0] === "raw-trigger",
    );
    expect(queryEmbedCalls).toHaveLength(1);
    expect(embedTextsSpy.mock.calls[0]?.[0]).toEqual(["raw-trigger"]);

    expect(getLorebookSpy).toHaveBeenCalledTimes(1);
    expect(getLorebookSpy).toHaveBeenCalledWith("lb_pipe");

    expect(res.tokenUsage.breakdown.lorebook).toBeGreaterThan(0);
    expect(res.tokenUsage.activatedLorebookEntries).toHaveLength(1);
    const activated = res.tokenUsage.activatedLorebookEntries?.[0];
    expect(activated).toMatchObject({
      lorebookId: "lb_pipe",
      uid: 1,
      source: "keyword",
      matchedKeys: ["rewritten-lore-key"],
      position: 0,
      recursionDepth: 0,
    });
    expect(activated ? "content" in activated : true).toBe(false);
    expect(res.state.messages[1].lorebookActivations).toEqual(
      res.tokenUsage.activatedLorebookEntries,
    );
    expect(
      res.tokenUsage.activatedLorebookEntries?.some((entry) => entry.uid === 2),
    ).toBe(false);

    expect(res.state.lorebookTimingStates).toEqual({
      "lb_pipe:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    });
    expect(
      res.state.snapshots?.[res.state.messages[1].id]?.lorebookTimingStates,
    ).toBeUndefined();
  });

  it("executeTurn_OpenAiCompatibleProviderSinglePassAndStickyProgression_ZeroPostTurnRerollDrift", async () => {
    // Arrange
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narrative: "The wyrm watches silently.",
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 15 },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    const providerConfig: ResolvedProviderConfig = {
      providerId: "test-openai",
      label: "Test OpenAI",
      baseUrl: "https://example.invalid/v1",
      apiKey: "sk-test",
      model: "gpt-test",
      temperature: 0.7,
      maxTokens: 1200,
      contextWindow: 65536,
      maxRetries: 0,
      timeoutMs: 5000,
    };
    const openAiProvider = new OpenAICompatibleProvider(providerConfig);

    const lbA = makeLorebook("Lorebook A", [
      makeEntry({
        uid: 1,
        key: ["dragon"],
        sticky: 2,
        position: 4,
        depth: 1,
        content: "Dragon lore",
      }),
      makeEntry({
        uid: 2,
        key: ["dragon"],
        useProbability: true,
        probability: 60,
        position: 0,
        content: "Prob 60",
      }),
      makeEntry({
        uid: 3,
        key: ["dragon"],
        useProbability: true,
        probability: 40,
        position: 0,
        content: "Prob 40",
      }),
    ]);
    const lbB = makeLorebook("Lorebook B", [
      makeEntry({
        uid: 1,
        key: ["citadel"],
        sticky: 2,
        position: 0,
        content: "Citadel lore",
      }),
    ]);

    const wyrmRegex: RegexScript = {
      id: "rx_wyrm",
      scriptName: "Rewrite wyrm",
      findRegex: "/wyrm/i",
      replaceString: "dragon",
      trimStrings: [],
      placement: [REGEX_PLACEMENT.USER_INPUT],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: null,
      maxDepth: null,
    };

    const getLorebookSpy = vi.fn((id: string) => {
      if (id === "lb-a") return lbA;
      if (id === "lb-b") return lbB;
      return null;
    });

    const playthrough = createInitialPlaythrough("OpenAI Single Pass");
    playthrough.lorebookIds = ["lb-a", "lb-b"];

    // Act — Turn 1 (OpenAICompatibleProvider)
    const res1 = await executeTurn(
      playthrough,
      "Approach the wyrm at the citadel",
      openAiProvider,
      false,
      65536,
      {
        getLorebook: getLorebookSpy,
        globalRegexScripts: [wyrmRegex],
      },
      MINIMAL_PROMPT_CONFIG,
    );

    // Assert — Turn 1
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const requestInit = fetchSpy.mock.calls[0]?.[1];
    const requestBody =
      typeof requestInit?.body === "string" ? requestInit.body : "";
    expect(requestBody).toContain("Dragon lore");
    expect(requestBody).toContain("Prob 60");
    expect(requestBody).toContain("Citadel lore");
    expect(requestBody).not.toContain("Prob 40");

    expect(getLorebookSpy).toHaveBeenCalledTimes(2);
    expect(getLorebookSpy).toHaveBeenCalledWith("lb-a");
    expect(getLorebookSpy).toHaveBeenCalledWith("lb-b");

    const activatedKeys1 = (
      res1.tokenUsage.activatedLorebookEntries ?? []
    ).map((entry) => `${entry.lorebookId}:${entry.uid}`);
    expect(activatedKeys1).toContain("lb-a:1");
    expect(activatedKeys1).toContain("lb-a:2");
    expect(activatedKeys1).toContain("lb-b:1");
    expect(activatedKeys1).not.toContain("lb-a:3");
    expect(res1.state.messages[1].lorebookActivations).toEqual(
      res1.tokenUsage.activatedLorebookEntries,
    );

    expect(res1.state.lorebookTimingStates).toEqual({
      "lb-a:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
      "lb-b:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    });

    // Act — Turn 2 (MockProvider sticky progression)
    const res2 = await executeTurn(
      res1.state,
      "Wait silently",
      new MockProvider(),
      false,
      65536,
      {
        getLorebook: getLorebookSpy,
        globalRegexScripts: [wyrmRegex],
      },
      MINIMAL_PROMPT_CONFIG,
    );

    // Assert — Turn 2
    const stickyA1 = res2.tokenUsage.activatedLorebookEntries?.find(
      (entry) => entry.lorebookId === "lb-a" && entry.uid === 1,
    );
    const stickyB1 = res2.tokenUsage.activatedLorebookEntries?.find(
      (entry) => entry.lorebookId === "lb-b" && entry.uid === 1,
    );
    expect(stickyA1?.source).toBe("sticky");
    expect(stickyB1?.source).toBe("sticky");
    expect(res2.state.lorebookTimingStates?.["lb-a:1"]?.stickyCount).toBe(1);
    expect(res2.state.lorebookTimingStates?.["lb-b:1"]?.stickyCount).toBe(1);
    expect(getLorebookSpy).toHaveBeenCalledTimes(4);
  });

  it("playthroughContext_ConcurrentDetachMergeAndDeterministicContextUsageMeter", async () => {
    // Arrange
    const rootDir = makeTempDir();
    const dataDir = join(rootDir, "playthroughs");
    const lorebooksDir = join(rootDir, "lorebooks");
    const settingsDir = join(rootDir, "settings");
    const personasDir = join(rootDir, "personas");
    const charactersDir = join(rootDir, "characters");

    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir,
      lorebooksDir,
      settingsDir,
      personasDir,
      charactersDir,
      providerManager: createProviderManager(settingsDir),
    });
    openApps.push(app);

    saveLorebook(
      "lb-a",
      makeLorebook("Lorebook A", [
        makeEntry({
          uid: 1,
          key: ["dragon"],
          sticky: 2,
          content: "Dragon lore",
        }),
        makeEntry({
          uid: 2,
          key: ["dragon"],
          useProbability: true,
          probability: 60,
          content: "Prob 60",
        }),
        makeEntry({
          uid: 3,
          key: ["dragon"],
          useProbability: true,
          probability: 40,
          content: "Prob 40",
        }),
      ]),
      lorebooksDir,
    );
    saveLorebook(
      "lb-b",
      makeLorebook("Lorebook B", [
        makeEntry({
          uid: 1,
          key: ["citadel"],
          sticky: 2,
          content: "Citadel lore",
        }),
      ]),
      lorebooksDir,
    );

    const pt = createPlaythroughRecord(
      dataDir,
      "Context Detach & Meter Test",
      undefined,
      undefined,
      ["lb-a", "lb-b"],
      undefined,
      { personasDir, charactersDir },
    );
    pt.messages = [
      {
        id: "m1",
        role: "user",
        content: "dragon citadel",
        createdAt: new Date().toISOString(),
      },
    ];
    pt.lorebookTimingStates = {
      "lb-a:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
      "lb-b:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };
    updatePlaythroughRecord(dataDir, pt);

    const baseline = structuredClone(pt);
    const inFlightNext = structuredClone(pt);
    inFlightNext.lorebookTimingStates = {
      "lb-a:1": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
      "lb-b:1": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    // Act 1 — Detach lb-b via PUT /context
    const putRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { lorebookIds: ["lb-a"] },
    });

    // Assert 1
    expect(putRes.statusCode).toBe(200);
    const putBody = putRes.json() as {
      lorebookIds: string[];
      lorebookTimingStates?: Record<string, unknown>;
    };
    expect(putBody.lorebookIds).toEqual(["lb-a"]);
    expect(putBody.lorebookTimingStates).toEqual({
      "lb-a:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    });
    expect(putBody.lorebookTimingStates?.["lb-b:1"]).toBeUndefined();

    // Act 2 — Merge concurrent detach into in-flight turn state
    const onDiskAfterDetach = getPlaythroughRecord(dataDir, pt.id);
    expect(onDiskAfterDetach).not.toBeNull();
    mergeConcurrentPlaythroughEdits(
      onDiskAfterDetach!,
      inFlightNext,
      baseline,
    );

    // Assert 2
    expect(inFlightNext.lorebookIds).toEqual(["lb-a"]);
    expect(inFlightNext.lorebookTimingStates?.["lb-b:1"]).toBeUndefined();
    expect(inFlightNext.lorebookTimingStates?.["lb-a:1"]).toEqual({
      lastActivatedAt: 1,
      stickyCount: 1,
      cooldownRemaining: 0,
      delayRemaining: 0,
    });

    // Act 3 — Deterministic context-usage meter calls
    const meterRes1 = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/context-usage`,
    });
    const meterRes2 = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/context-usage`,
    });

    // Assert 3
    expect(meterRes1.statusCode).toBe(200);
    expect(meterRes2.statusCode).toBe(200);

    const usage1 = meterRes1.json() as {
      activatedLorebookEntries?: ActivatedLorebookEntryInfo[];
    };
    const usage2 = meterRes2.json() as {
      activatedLorebookEntries?: ActivatedLorebookEntryInfo[];
    };
    expect(usage1.activatedLorebookEntries).toEqual(
      usage2.activatedLorebookEntries,
    );

    const activated = usage1.activatedLorebookEntries ?? [];
    expect(
      activated.find((e) => e.lorebookId === "lb-a" && e.uid === 1)?.source,
    ).toBe("sticky");
    expect(
      activated.find((e) => e.lorebookId === "lb-a" && e.uid === 2)?.source,
    ).toBe("keyword");
    expect(
      activated.some((e) => e.lorebookId === "lb-a" && e.uid === 3),
    ).toBe(false);
    expect(activated.some((e) => e.lorebookId === "lb-b")).toBe(false);
  });

  it("lorebookRoutes_StNullCoercionBlankFilenameMetadataRoundTripAndStrictPutValidation", async () => {
    // Arrange
    const lorebooksDir = join(makeTempDir(), "lorebooks");
    const app = await buildApp({
      logger: false,
      serveStatic: false,
      lorebooksDir,
    });
    openApps.push(app);

    // Act 1 — Import extreme SillyTavern payload with nulls, blank name & ".json" filename
    const importRes = await app.inject({
      method: "POST",
      url: "/api/lorebooks/import",
      payload: {
        filename: ".json",
        contents: {
          id: "hijacked-id",
          name: "   ",
          scanDepth: null,
          caseSensitive: null,
          matchWholeWords: null,
          recursiveScanning: false,
          maxRecursionSteps: 5,
          extensions: { st_meta: "keep" },
          entries: {
            "0": {
              uid: 0,
              key: null,
              keysecondary: null,
              content: null,
              comment: null,
              constant: null,
              selective: null,
              selectiveLogic: null,
              scanDepth: null,
              caseSensitive: null,
              matchWholeWords: null,
              useRegex: null,
              useProbability: null,
              probability: null,
              sticky: null,
              cooldown: null,
              delay: null,
              order: null,
              position: null,
              depth: null,
              disable: null,
              group: null,
              groupWeight: null,
              preventRecursion: null,
              excludeRecursion: null,
              delayUntilRecursion: null,
            },
            bad_null: null,
            bad_arr: ["nope"],
          },
        },
      },
    });

    // Assert 1
    expect(importRes.statusCode).toBe(201);
    const imported = importRes.json() as LorebookFile & {
      id: string;
      recursiveScanning?: boolean;
      maxRecursionSteps?: number;
      extensions?: Record<string, unknown>;
    };
    expect(imported.id).toBe("imported-lorebook");
    expect(imported.name).toBe("Imported Lorebook");
    expect(imported.scanDepth).toBe(2);
    expect(imported.caseSensitive).toBe(false);
    expect(imported.matchWholeWords).toBe(false);
    expect(imported.recursiveScanning).toBe(false);
    expect(imported.maxRecursionSteps).toBe(5);
    expect(imported.extensions).toEqual({ st_meta: "keep" });
    expect(Object.keys(imported.entries)).toEqual(["0"]);
    expect(imported.entries["0"]).toEqual({
      uid: 0,
      key: [],
      keysecondary: [],
      content: "",
      comment: "",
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
    });

    const importedFilePath = join(lorebooksDir, "imported-lorebook.json");
    const rawImportedOnDisk = JSON.parse(
      readFileSync(importedFilePath, "utf8"),
    ) as Record<string, unknown>;
    expect("id" in rawImportedOnDisk).toBe(false);

    // Act & Assert 2 — 400 rejections on invalid import payloads
    const badImportPayloads = [
      { filename: "bad.json", contents: { entries: [] } },
      { filename: "bad.json", contents: {} },
      { filename: "", contents: { entries: {} } },
    ];
    for (const payload of badImportPayloads) {
      const badRes = await app.inject({
        method: "POST",
        url: "/api/lorebooks/import",
        payload,
      });
      expect(badRes.statusCode).toBe(400);
    }

    // Act & Assert 3 — POST /api/lorebooks clamping & id stripping
    const createRes = await app.inject({
      method: "POST",
      url: "/api/lorebooks",
      payload: {
        name: "Edge Book",
        data: {
          id: "forged",
          scanDepth: -5,
          entries: {
            "0": { uid: 0, content: "x", sticky: null },
          },
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as LorebookFile & { id: string };
    expect(created.id).toBe("edge-book");
    expect(created.scanDepth).toBe(0);
    expect(created.entries["0"].sticky).toBe(0);
    const rawEdgeOnDisk = JSON.parse(
      readFileSync(join(lorebooksDir, "edge-book.json"), "utf8"),
    ) as Record<string, unknown>;
    expect("id" in rawEdgeOnDisk).toBe(false);

    // Act & Assert 4 — Strict PUT /api/lorebooks/:id validation & round-trip
    const diskBeforeInvalidPuts = readFileSync(importedFilePath, "utf8");
    const invalidPutPayloads = [
      { entries: { "0": "not-an-object" } },
      { entries: { "0": { uid: 0, position: 8 } } },
      { entries: { "0": { uid: 0, position: -1 } } },
      { entries: { "0": { uid: 0, probability: 101 } } },
      { entries: { "0": { uid: 0, selectiveLogic: 4 } } },
    ];
    for (const payload of invalidPutPayloads) {
      const badPut = await app.inject({
        method: "PUT",
        url: "/api/lorebooks/imported-lorebook",
        payload,
      });
      expect(badPut.statusCode).toBe(400);
    }
    expect(readFileSync(importedFilePath, "utf8")).toBe(diskBeforeInvalidPuts);

    const validPutRes = await app.inject({
      method: "PUT",
      url: "/api/lorebooks/imported-lorebook",
      payload: {
        id: "forged-put",
        recursiveScanning: true,
        maxRecursionSteps: 4,
        entries: {
          "0": { uid: 0, key: ["k"], content: "v", sticky: null },
        },
      },
    });
    expect(validPutRes.statusCode).toBe(200);
    const updated = validPutRes.json() as LorebookFile & {
      recursiveScanning?: boolean;
      maxRecursionSteps?: number;
      extensions?: Record<string, unknown>;
    };
    expect(updated.entries["0"].sticky).toBe(0);
    expect(updated.entries["0"].key).toEqual(["k"]);
    expect(updated.entries["0"].content).toBe("v");
    expect(updated.recursiveScanning).toBe(true);
    expect(updated.maxRecursionSteps).toBe(4);
    expect(updated.extensions).toEqual({ st_meta: "keep" });

    const rawAfterPutOnDisk = JSON.parse(
      readFileSync(importedFilePath, "utf8"),
    ) as Record<string, unknown>;
    expect("id" in rawAfterPutOnDisk).toBe(false);
  });
});

function makeEntry(
  overrides: Partial<LorebookEntry> & { uid: number },
): LorebookEntry {
  return {
    key: [],
    keysecondary: [],
    content: "",
    comment: "",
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
    ...overrides,
  };
}

function makeLorebook(
  name: string,
  entries: LorebookEntry[],
  overrides?: Partial<Omit<LorebookFile, "name" | "entries">>,
): LorebookFile {
  return {
    name,
    scanDepth: 2,
    caseSensitive: false,
    matchWholeWords: false,
    entries: Object.fromEntries(entries.map((entry) => [String(entry.uid), entry])),
    ...overrides,
  };
}
