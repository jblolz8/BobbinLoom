import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OPTIONAL_TEXT_SAMPLER_KEYS,
  TEXT_PROVIDER_SOURCES,
  TEXT_PROVIDER_SOURCE_IDS,
  TEXT_PROVIDER_SOURCE_LIST,
  TEXT_SAMPLING_PARAMS,
  getSourceParamSpec,
  isBuiltInCloudBaseUrl,
  isParamSupportedBySource,
  resolveTextProviderSource,
  type TextSamplingParamKey,
} from "../src/engine/textProviderSources";
import {
  TextProviderSourceSchema,
  type LorebookEntry,
  type LorebookFile,
  type TextProviderSource,
} from "../src/schemas";
import {
  buildTextSamplingParams,
  type ResolvedProviderConfig,
} from "../src/server/providerConfig";
import {
  createConnection,
  deleteConnection,
  duplicateConnection,
  getRegistry,
  updateConnection,
} from "../src/server/providerRegistry";
import {
  buildLorebookContext,
  buildLorebookContextFromEntries,
  lorebookBudgetChars,
} from "../src/server/lorebookContext";

describe("phase55: text provider sources & lorebook context", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase55-"));
    tempDirs.push(dir);
    return dir;
  }

  it("enforces 5-source registry parity, per-source param overrides, and built-in cloud URL matching", () => {
    const schemaIds = [...TextProviderSourceSchema.options].sort();
    const constIds = [...TEXT_PROVIDER_SOURCE_IDS].sort();
    const mapKeys = Object.keys(TEXT_PROVIDER_SOURCES).sort();
    const listIds = TEXT_PROVIDER_SOURCE_LIST.map((s) => s.id).sort();

    expect(schemaIds).toHaveLength(5);
    expect(constIds).toEqual(schemaIds);
    expect(mapKeys).toEqual(schemaIds);
    expect(listIds).toEqual(schemaIds);

    for (const spec of TEXT_PROVIDER_SOURCE_LIST) {
      expect(TEXT_PROVIDER_SOURCES[spec.id]).toBe(spec);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.shortLabel.length).toBeGreaterThan(0);
    }

    const moonshotTemp = getSourceParamSpec("moonshot", "temperature");
    expect(moonshotTemp).toMatchObject({
      min: 0,
      max: 1,
      rangeHint: "0–1",
      defaultPreview: 0.6,
    });

    const openaiTemp = getSourceParamSpec("openai", "temperature");
    expect(openaiTemp).toMatchObject({
      min: 0,
      max: 2,
      rangeHint: "0–2",
      defaultPreview: 0.8,
    });

    expect(isBuiltInCloudBaseUrl("")).toBe(true);
    expect(isBuiltInCloudBaseUrl("   ")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://api.openai.com/v1///")).toBe(true);
    expect(isBuiltInCloudBaseUrl("HTTPS://API.OPENAI.COM/V1")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://api.moonshot.cn")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://api.moonshot.cn/v1/")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://api.moonshot.ai")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://api.moonshot.ai/v1")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://openrouter.ai/api")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://openrouter.ai/api/v1/")).toBe(true);
    expect(isBuiltInCloudBaseUrl("https://api.deepseek.com/v1")).toBe(true);
    expect(isBuiltInCloudBaseUrl("http://localhost:1234/v1")).toBe(false);
    expect(isBuiltInCloudBaseUrl("https://proxy.example.com/v1")).toBe(false);
  });

  it("buildTextSamplingParams gates extended samplers per source and respects stop and jsonMode options", () => {
    const allSamplers = {
      topP: 0.92,
      topK: 40,
      minP: 0.05,
      topA: 0.1,
      frequencyPenalty: 0.25,
      presencePenalty: 0.35,
      repetitionPenalty: 1.15,
      stop: ["END", "\nUser:"],
    };

    for (const strictSource of ["openai", "deepseek", "moonshot"] as const) {
      const strictParams = buildTextSamplingParams(
        makeResolvedConfig({
          textSource: strictSource,
          ...allSamplers,
        }),
      );

      expect(strictParams).toEqual({
        top_p: 0.92,
        frequency_penalty: 0.25,
        presence_penalty: 0.35,
      });
      expect(strictParams).not.toHaveProperty("min_p");
      expect(strictParams).not.toHaveProperty("top_k");
      expect(strictParams).not.toHaveProperty("top_a");
      expect(strictParams).not.toHaveProperty("repetition_penalty");
      expect(strictParams).not.toHaveProperty("stop");
      expect(strictParams).not.toHaveProperty("response_format");
    }

    for (const extendedSource of ["openai_compatible", "openrouter"] as const) {
      const extendedParams = buildTextSamplingParams(
        makeResolvedConfig({
          textSource: extendedSource,
          ...allSamplers,
        }),
      );

      expect(extendedParams).toEqual({
        top_p: 0.92,
        top_k: 40,
        min_p: 0.05,
        top_a: 0.1,
        frequency_penalty: 0.25,
        presence_penalty: 0.35,
        repetition_penalty: 1.15,
      });
      expect(Object.keys(extendedParams)).toHaveLength(
        OPTIONAL_TEXT_SAMPLER_KEYS.length,
      );
    }

    const withStopAndJsonAuto = buildTextSamplingParams(
      makeResolvedConfig({
        textSource: "openai",
        stop: ["STOP_HERE"],
        jsonMode: "auto",
      }),
      { includeStop: true, jsonObject: true },
    );
    expect(withStopAndJsonAuto).toEqual({
      stop: ["STOP_HERE"],
      response_format: { type: "json_object" },
    });

    const withJsonModeOff = buildTextSamplingParams(
      makeResolvedConfig({
        textSource: "openai",
        stop: ["STOP_HERE"],
        jsonMode: "off",
      }),
      { includeStop: false, jsonObject: true },
    );
    expect(withJsonModeOff).toEqual({});
  });

  it("produces deterministic results across 40 source-by-param cells over 1,000 iterations", () => {
    const paramKeys = Object.keys(
      TEXT_SAMPLING_PARAMS,
    ) as TextSamplingParamKey[];
    expect(TEXT_PROVIDER_SOURCE_IDS).toHaveLength(5);
    expect(paramKeys).toHaveLength(8);

    const baseline: Array<{
      source: TextProviderSource;
      paramKey: TextSamplingParamKey;
      supported: boolean;
      spec: ReturnType<typeof getSourceParamSpec>;
    }> = [];

    for (const source of TEXT_PROVIDER_SOURCE_IDS) {
      for (const paramKey of paramKeys) {
        const supported = isParamSupportedBySource(source, paramKey);
        const spec = getSourceParamSpec(source, paramKey);
        expect(spec.key).toBe(paramKey);
        expect(spec.wireKey).toBe(TEXT_SAMPLING_PARAMS[paramKey].wireKey);
        expect(spec.min).toBeLessThanOrEqual(spec.defaultPreview);
        expect(spec.defaultPreview).toBeLessThanOrEqual(spec.max);
        baseline.push({ source, paramKey, supported, spec });
      }
    }

    expect(baseline).toHaveLength(40);

    let mismatches = 0;
    for (let iter = 0; iter < 1000; iter++) {
      let idx = 0;
      for (const source of TEXT_PROVIDER_SOURCE_IDS) {
        for (const paramKey of paramKeys) {
          const expected = baseline[idx++];
          const supported = isParamSupportedBySource(source, paramKey);
          const spec = getSourceParamSpec(source, paramKey);
          if (
            supported !== expected.supported ||
            spec.key !== expected.spec.key ||
            spec.wireKey !== expected.spec.wireKey ||
            spec.min !== expected.spec.min ||
            spec.max !== expected.spec.max ||
            spec.step !== expected.spec.step ||
            spec.defaultPreview !== expected.spec.defaultPreview ||
            spec.rangeHint !== expected.spec.rangeHint
          ) {
            mismatches += 1;
          }
        }
      }
    }
    expect(mismatches).toBe(0);
  });

  it("persists, duplicates, clears via null, and deletes textSource and samplers in ProviderRegistry", () => {
    const dir = makeTempDir();

    const created = createConnection(dir, {
      label: "OpenRouter Primary",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-3.7-sonnet",
      textSource: "openrouter",
      minP: 0.05,
      topK: 40,
      stop: ["END"],
      jsonMode: "off",
    });

    expect(created.textSource).toBe("openrouter");
    expect(created.minP).toBe(0.05);
    expect(created.topK).toBe(40);
    expect(created.stop).toEqual(["END"]);
    expect(created.jsonMode).toBe("off");

    const duplicated = duplicateConnection(dir, created.id);
    expect(duplicated.id).not.toBe(created.id);
    expect(duplicated.textSource).toBe("openrouter");
    expect(duplicated.minP).toBe(0.05);
    expect(duplicated.topK).toBe(40);
    expect(duplicated.stop).toEqual(["END"]);
    expect(duplicated.jsonMode).toBe("off");

    updateConnection(dir, created.id, {
      label: created.label,
      baseUrl: created.baseUrl,
      model: created.model,
      textSource: null,
      minP: null,
      stop: [],
      jsonMode: null,
    });

    const registryAfterUpdate = getRegistry(dir);
    const updatedOriginal = registryAfterUpdate.connections.find(
      (c) => c.id === created.id,
    );
    const untouchedDuplicate = registryAfterUpdate.connections.find(
      (c) => c.id === duplicated.id,
    );

    expect(updatedOriginal).toBeDefined();
    expect(updatedOriginal?.textSource).toBeUndefined();
    expect(updatedOriginal?.minP).toBeUndefined();
    expect(updatedOriginal?.stop).toBeUndefined();
    expect(updatedOriginal?.jsonMode).toBeUndefined();
    expect(updatedOriginal?.topK).toBe(40);

    expect(untouchedDuplicate).toBeDefined();
    expect(untouchedDuplicate?.textSource).toBe("openrouter");
    expect(untouchedDuplicate?.minP).toBe(0.05);
    expect(untouchedDuplicate?.topK).toBe(40);
    expect(untouchedDuplicate?.stop).toEqual(["END"]);
    expect(untouchedDuplicate?.jsonMode).toBe("off");

    deleteConnection(dir, created.id);
    const registryAfterDeleteOne = getRegistry(dir);
    expect(registryAfterDeleteOne.connections.map((c) => c.id)).toEqual([
      duplicated.id,
    ]);
    expect(registryAfterDeleteOne.activeTextProviderId).toBe("");

    deleteConnection(dir, duplicated.id);
    expect(getRegistry(dir).connections).toHaveLength(0);
  });

  it("isolates per-book matching flags, enforces exact N-1/N/N+1 char budgets, and stays deterministic across 240 entries x 50 iterations", () => {
    const books = new Map<string, LorebookFile>([
      [
        "book_a",
        makeLorebookFile("Strict Book A", {
          caseSensitive: true,
          matchWholeWords: true,
          entries: {
            "1": makeLorebookEntry({
              uid: 1,
              key: ["Ward"],
              content: "Book A Ward entry",
              order: 10,
              caseSensitive: false,
              matchWholeWords: false,
            }),
          },
        }),
      ],
      [
        "book_b",
        makeLorebookFile("Loose Book B", {
          caseSensitive: false,
          matchWholeWords: false,
          entries: {
            "2": makeLorebookEntry({
              uid: 2,
              key: ["ember"],
              content: "Book B ember entry",
              order: 20,
              caseSensitive: false,
              matchWholeWords: false,
            }),
          },
        }),
      ],
    ]);
    const lookup = (id: string) => books.get(id) ?? null;

    // Book A must reject wrong case ("ward") and substring ("Wards"), while Book B still matches substring + different case ("EMBERSTONE").
    const isolatedOutput = buildLorebookContext(
      ["book_a", "book_b"],
      "ward Wards EMBERSTONE",
      500,
      lookup,
    );
    expect(isolatedOutput).toContain("Book B ember entry");
    expect(isolatedOutput).not.toContain("Book A Ward entry");

    // Exact match for Book A activates both books cleanly.
    const bothOutput = buildLorebookContext(
      ["book_a", "book_b"],
      "Ward EMBERSTONE",
      500,
      lookup,
    );
    expect(bothOutput).toContain("Book A Ward entry");
    expect(bothOutput).toContain("Book B ember entry");

    // Exact N-1 / N / N+1 char budget boundary.
    const budgetEntries: LorebookEntry[] = [
      makeLorebookEntry({
        uid: 101,
        key: ["alpha"],
        content: "12345",
        order: 1,
      }),
      makeLorebookEntry({
        uid: 102,
        key: ["beta"],
        content: "67890",
        order: 2,
      }),
    ];
    const header = "WORLD LORE (use this to ground your generation):\n";
    expect(
      buildLorebookContextFromEntries(budgetEntries, "alpha beta", 9),
    ).toBe(`${header}12345`);
    expect(
      buildLorebookContextFromEntries(budgetEntries, "alpha beta", 10),
    ).toBe(`${header}12345\n\n67890`);
    expect(
      buildLorebookContextFromEntries(budgetEntries, "alpha beta", 11),
    ).toBe(`${header}12345\n\n67890`);

    // 240-entry x 4-book x 50-iteration determinism soak.
    const soakBooks = new Map<string, LorebookFile>();
    const soakIds: string[] = [];
    for (let b = 0; b < 4; b++) {
      const id = `soak_${b}`;
      soakIds.push(id);
      const entries: Record<string, LorebookEntry> = {};
      for (let i = 0; i < 60; i++) {
        const uid = b * 60 + i + 1;
        entries[String(uid)] = makeLorebookEntry({
          uid,
          key: [i % 3 === 0 ? "citadel" : `token_${uid}`],
          content: `Lore_${b}_${i}_${"x".repeat(18)}`,
          order: uid,
          constant: i % 15 === 0,
          disable: i % 19 === 0,
        });
      }
      soakBooks.set(
        id,
        makeLorebookFile(`Soak Book ${b}`, {
          caseSensitive: b % 2 === 0,
          matchWholeWords: b % 2 === 1,
          entries,
        }),
      );
    }

    const soakLookup = (id: string) => soakBooks.get(id) ?? null;
    const soakBudget = lorebookBudgetChars(1200);
    const baselineSoak = buildLorebookContext(
      soakIds,
      "The citadel gates opened before token_75 and token_140.",
      soakBudget,
      soakLookup,
    );
    expect(baselineSoak.length).toBeGreaterThan(header.length);

    for (let iter = 0; iter < 50; iter++) {
      const run = buildLorebookContext(
        soakIds,
        "The citadel gates opened before token_75 and token_140.",
        soakBudget,
        soakLookup,
      );
      expect(run).toBe(baselineSoak);
    }
  });

  // [Suspected Bug — Standalone it]
  it("BUG-040: resolveTextProviderSource rejects Object.prototype keys and falls back to URL or openai_compatible — see docs/BUGS.md", () => {
    expect(
      resolveTextProviderSource("toString" as unknown as TextProviderSource),
    ).toBe("openai_compatible");
    expect(
      resolveTextProviderSource("constructor" as unknown as TextProviderSource),
    ).toBe("openai_compatible");
    expect(
      resolveTextProviderSource("__proto__" as unknown as TextProviderSource),
    ).toBe("openai_compatible");
    expect(
      resolveTextProviderSource(
        "toString" as unknown as TextProviderSource,
        "https://api.deepseek.com/v1",
      ),
    ).toBe("deepseek");
  });

  // [Suspected Bug — Standalone it]
  it("BUG-040: isParamSupportedBySource and buildTextSamplingParams handle prototype or unknown source strings without throwing — see docs/BUGS.md", () => {
    const protoSource = "toString" as unknown as TextProviderSource;
    const unknownSource = "unknown_vendor" as unknown as TextProviderSource;

    expect(() => isParamSupportedBySource(protoSource, "temperature")).not.toThrow();
    expect(isParamSupportedBySource(protoSource, "temperature")).toBe(false);

    expect(() => isParamSupportedBySource(unknownSource, "topP")).not.toThrow();
    expect(isParamSupportedBySource(unknownSource, "topP")).toBe(false);

    const protoConfig = makeResolvedConfig({
      baseUrl: "http://localhost:1234/v1",
      textSource: protoSource,
      topP: 0.9,
      minP: 0.05,
    });
    expect(() => buildTextSamplingParams(protoConfig)).not.toThrow();
    expect(buildTextSamplingParams(protoConfig)).toEqual({
      top_p: 0.9,
      min_p: 0.05,
    });

    const unknownConfig = makeResolvedConfig({
      baseUrl: "http://localhost:1234/v1",
      textSource: unknownSource,
      topP: 0.9,
      minP: 0.05,
    });
    expect(() => buildTextSamplingParams(unknownConfig)).not.toThrow();
    expect(buildTextSamplingParams(unknownConfig)).toEqual({
      top_p: 0.9,
      min_p: 0.05,
    });
  });

  // [Suspected Bug — Standalone it]
  it("BUG-041: resolveTextProviderSource does not misclassify localhost proxy URLs containing api.openai.com in the path — see docs/BUGS.md", () => {
    expect(
      resolveTextProviderSource(
        null,
        "http://localhost:8080/proxy/api.openai.com/v1",
      ),
    ).toBe("openai_compatible");
    expect(
      resolveTextProviderSource(
        null,
        "http://localhost:8080/proxy/openrouter.ai/api/v1",
      ),
    ).toBe("openai_compatible");
  });

  // [Suspected Bug — Standalone it]
  it("BUG-042: buildLorebookContextFromEntries returns empty string when budgetChars is NaN or derived from lorebookBudgetChars(NaN) — see docs/BUGS.md", () => {
    const entries = [
      makeLorebookEntry({
        uid: 1,
        key: ["dragon"],
        content: "Dragons hoard ancient relics in mountain vaults.",
        constant: true,
      }),
    ];

    expect(
      buildLorebookContextFromEntries(entries, "dragon", Number.NaN),
    ).toBe("");
    expect(
      buildLorebookContextFromEntries(
        entries,
        "dragon",
        lorebookBudgetChars(Number.NaN),
      ),
    ).toBe("");
  });

  // [Suspected Bug — Standalone it]
  it("BUG-042: buildLorebookContextFromEntries returns empty string when budgetChars is 0 and only an empty-content constant entry activates — see docs/BUGS.md", () => {
    const entries = [
      makeLorebookEntry({
        uid: 1,
        key: [],
        content: "",
        constant: true,
      }),
    ];

    expect(buildLorebookContextFromEntries(entries, "anything", 0)).toBe("");
  });

  // [Suspected Bug — Standalone it]
  it("BUG-043: buildLorebookContext handles malformed lorebooks with undefined entries without throwing TypeError — see docs/BUGS.md", () => {
    const malformedBook = {
      name: "Malformed",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: undefined as unknown as LorebookFile["entries"],
    };
    const validBook = makeLorebookFile("Valid", {
      entries: {
        "1": makeLorebookEntry({
          uid: 1,
          key: ["beacon"],
          content: "The coastal beacon guides ships safely.",
        }),
      },
    });
    const books = new Map<string, LorebookFile>([
      ["malformed", malformedBook],
      ["valid", validBook],
    ]);
    const lookup = (id: string) => books.get(id) ?? null;

    expect(() =>
      buildLorebookContext(["malformed"], "beacon", 500, lookup),
    ).not.toThrow();
    expect(buildLorebookContext(["malformed"], "beacon", 500, lookup)).toBe("");

    expect(() =>
      buildLorebookContext(["malformed", "valid"], "beacon", 500, lookup),
    ).not.toThrow();
    expect(
      buildLorebookContext(["malformed", "valid"], "beacon", 500, lookup),
    ).toContain("The coastal beacon guides ships safely.");
  });

  // [Suspected Bug — Standalone it]
  it("BUG-043: buildLorebookContext deduplicates repeated lorebookIds so entries are neither duplicated nor double-charged — see docs/BUGS.md", () => {
    const contentA = "A".repeat(60);
    const contentB = "B".repeat(60);
    const books = new Map<string, LorebookFile>([
      [
        "lb_1",
        makeLorebookFile("Book One", {
          entries: {
            "1": makeLorebookEntry({
              uid: 1,
              key: ["alpha"],
              content: contentA,
              order: 1,
            }),
          },
        }),
      ],
      [
        "lb_2",
        makeLorebookFile("Book Two", {
          entries: {
            "2": makeLorebookEntry({
              uid: 2,
              key: ["beta"],
              content: contentB,
              order: 2,
            }),
          },
        }),
      ],
    ]);
    const lookup = (id: string) => books.get(id) ?? null;

    const single = buildLorebookContext(["lb_1"], "alpha", 1000, lookup);
    const repeated = buildLorebookContext(
      ["lb_1", "lb_1"],
      "alpha",
      1000,
      lookup,
    );
    expect(repeated).toBe(single);

    const exactBudget = buildLorebookContext(
      ["lb_1", "lb_1", "lb_2"],
      "alpha beta",
      120,
      lookup,
    );
    expect(exactBudget).toContain(contentA);
    expect(exactBudget).toContain(contentB);
  });
});

function makeResolvedConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "test-provider",
    label: "Test Provider",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "test-key",
    model: "test-model",
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    maxRetries: 1,
    timeoutMs: 120_000,
    ...overrides,
  };
}

function makeLorebookEntry(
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

function makeLorebookFile(
  name: string,
  overrides: Partial<Omit<LorebookFile, "name">> = {},
): LorebookFile {
  return {
    name,
    scanDepth: 2,
    caseSensitive: false,
    matchWholeWords: false,
    entries: {},
    ...overrides,
  };
}
