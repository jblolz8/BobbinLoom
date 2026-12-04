import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUILT_IN_CATEGORIES,
  deriveLightColor,
  generateStableColor,
  groupTagsByCategory,
  hexToHsl,
  resolveTagStyle,
  resolveTaxonomyOverride,
  sortTags,
  type TagTaxonomyConfig,
} from "../src/engine/tagTaxonomy";
import {
  PLAYTHROUGH_BUILT_IN_CATEGORIES,
  groupPlaythroughTagsByCategory,
  resolvePlaythroughTagStyle,
  sortPlaythroughTags,
} from "../src/engine/playthroughTagTaxonomy";
import {
  LIBRARY_PREFERENCE_DEFAULTS,
  resolveLibraryPreferences,
} from "../src/client/api/settings";
import {
  adoptLocalPreferences,
  planAdoption,
  resetAdoptionCache,
} from "../src/client/api/settingsAdoption";
import { ViewPreferencesSchema } from "../src/schemas";
import { presetRoutes } from "../src/server/routes/presets";

const tempDirs: string[] = [];
const fastifyApps: Array<ReturnType<typeof Fastify>> = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase5-"));
  tempDirs.push(dir);
  return dir;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const rng = createRng(seed);
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function createWindowStorageStub() {
  const storageMap = new Map<string, string>();
  const dispatchEvent = vi.fn(() => true);
  const localStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, String(value));
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
    clear: () => {
      storageMap.clear();
    },
    key: (index: number) => [...storageMap.keys()][index] ?? null,
    get length() {
      return storageMap.size;
    },
  };
  vi.stubGlobal("window", { localStorage, dispatchEvent });
  return { storageMap, dispatchEvent };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  resetAdoptionCache();
  while (fastifyApps.length > 0) {
    const app = fastifyApps.pop()!;
    await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("phase 5: taxonomy & view preferences", () => {
  it("resolveTaxonomyOverride handles dangling IDs, custom shadowing, standalone keyword precedence, light theme consistency, customBaseOrder divergence, and sortPlaythroughTags idempotency", () => {
    // Dangling override returns null and falls back to "general"
    const danglingCfg: TagTaxonomyConfig = {
      customCategories: [],
      tagOverrides: { foo: "nonexistent_cat" },
    };
    expect(
      resolveTaxonomyOverride("foo", danglingCfg, BUILT_IN_CATEGORIES, false),
    ).toBeNull();
    expect(
      resolveTaxonomyOverride(
        "foo",
        danglingCfg,
        PLAYTHROUGH_BUILT_IN_CATEGORIES,
        false,
      ),
    ).toBeNull();
    expect(resolveTagStyle("foo", danglingCfg).categoryId).toBe("general");
    expect(resolvePlaythroughTagStyle("foo", danglingCfg).categoryId).toBe(
      "general",
    );

    // Custom category with id "theme" shadows built-in "theme" in resolveTaxonomyOverride
    const shadowCfg: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "theme",
          label: "Shadowed Theme",
          prefixes: ["mytheme"],
          color: "#ff5500",
          colorLight: "#aa3300",
        },
      ],
      tagOverrides: { mytag: "theme" },
    };
    const shadowed = resolveTaxonomyOverride(
      "mytag",
      shadowCfg,
      PLAYTHROUGH_BUILT_IN_CATEGORIES,
      false,
    );
    expect(shadowed).not.toBeNull();
    expect(shadowed!.categoryId).toBe("theme");
    expect(shadowed!.categoryLabel).toBe("Shadowed Theme");
    expect(shadowed!.colors.text).toBe("#ff5500");
    expect(shadowed!.colorsLight.text).toBe("#aa3300");

    // Standalone keyword override beats built-in KNOWN_THEME_TAGS in resolvePlaythroughTagStyle
    const keywordOverrideCfg: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "custom_cat",
          label: "Custom Bucket",
          prefixes: ["cust"],
          color: "#12ab34",
        },
      ],
      tagOverrides: {
        horror: "custom_cat",
        hex_tag: "#f472b6",
      },
    };
    const horrorOverride = resolvePlaythroughTagStyle(
      "horror",
      keywordOverrideCfg,
    );
    expect(horrorOverride.categoryId).toBe("custom_cat");
    expect(horrorOverride.categoryLabel).toBe("Custom Bucket");
    expect(horrorOverride.colors.text).toBe("#12ab34");

    // Light theme consistency across built-in, custom category, hex override, dynamic ns_, and general
    const charLightSamples = [
      { tag: "species:elf", expectedCategoryId: "species" },
      { tag: "cust:blade", expectedCategoryId: "custom_cat" },
      { tag: "hex_tag", expectedCategoryId: "custom_override" },
      { tag: "mood:melancholy", expectedCategoryId: "ns_mood" },
      { tag: "plain_trait", expectedCategoryId: "general" },
    ];
    for (const sample of charLightSamples) {
      const lightStyle = resolveTagStyle(
        sample.tag,
        keywordOverrideCfg,
        "light",
      );
      expect(lightStyle.categoryId).toBe(sample.expectedCategoryId);
      expect(lightStyle.colors).toEqual(lightStyle.colorsLight);
      expect(lightStyle.colorsDark).toBeDefined();
      expect(lightStyle.colorsDark!.text).toMatch(/^#[0-9a-f]{6}$/i);

      const darkStyle = resolveTagStyle(
        sample.tag,
        keywordOverrideCfg,
        "dark",
      );
      expect(darkStyle.colors).toEqual(darkStyle.colorsDark);
    }

    const ptLightSamples = [
      { tag: "theme:noir", expectedCategoryId: "theme" },
      { tag: "cust:blade", expectedCategoryId: "custom_cat" },
      { tag: "hex_tag", expectedCategoryId: "custom_override" },
      { tag: "mood:melancholy", expectedCategoryId: "ns_mood" },
      { tag: "plain_trait", expectedCategoryId: "general" },
    ];
    for (const sample of ptLightSamples) {
      const lightStyle = resolvePlaythroughTagStyle(
        sample.tag,
        keywordOverrideCfg,
        "light",
      );
      expect(lightStyle.categoryId).toBe(sample.expectedCategoryId);
      expect(lightStyle.colors).toEqual(lightStyle.colorsLight);
      expect(lightStyle.colorsDark).toBeDefined();
      expect(lightStyle.colorsDark!.text).toMatch(/^#[0-9a-f]{6}$/i);

      const darkStyle = resolvePlaythroughTagStyle(
        sample.tag,
        keywordOverrideCfg,
        "dark",
      );
      expect(darkStyle.colors).toEqual(darkStyle.colorsDark);
    }

    // Grouping order check: customBaseOrder (100 character vs 50 playthrough) before dynamic ns_ (200)
    const groupingCounts = [
      { tag: "dyn:alpha", count: 1 },
      { tag: "cust:beta", count: 1 },
    ];
    const charGroups = groupTagsByCategory(groupingCounts, keywordOverrideCfg);
    const charCustomGroup = charGroups.find((g) => g.id === "custom_cat");
    const charDynGroup = charGroups.find((g) => g.id === "ns_dyn");
    expect(charCustomGroup?.order).toBe(100);
    expect(charDynGroup?.order).toBe(200);
    expect(charGroups.indexOf(charCustomGroup!)).toBeLessThan(
      charGroups.indexOf(charDynGroup!),
    );

    const ptGroups = groupPlaythroughTagsByCategory(
      groupingCounts,
      keywordOverrideCfg,
    );
    const ptCustomGroup = ptGroups.find((g) => g.id === "custom_cat");
    const ptDynGroup = ptGroups.find((g) => g.id === "ns_dyn");
    expect(ptCustomGroup?.order).toBe(50);
    expect(ptDynGroup?.order).toBe(200);
    expect(ptGroups.indexOf(ptCustomGroup!)).toBeLessThan(
      ptGroups.indexOf(ptDynGroup!),
    );

    // sortPlaythroughTags alias deduplication & strict idempotency
    const sorted = sortPlaythroughTags([
      "genre:horror",
      "Horror",
      "theme:horror",
      "location:castle",
      "setting:castle",
      "custom_tag",
    ]);
    expect(sorted).toEqual(["theme:horror", "setting:castle", "custom_tag"]);
    expect(sortPlaythroughTags(sorted)).toEqual(sorted);
  });

  it("handles degenerate whitespace/colon tags, malformed hex overrides, and alphabetical tie-breaking without throwing", () => {
    const degenerateCases = [
      {
        input: "",
        charCategoryId: "general",
        charNamespace: undefined,
        charValue: "",
        ptCategoryId: "general",
        ptNamespace: undefined,
        ptValue: "",
      },
      {
        input: "   ",
        charCategoryId: "general",
        charNamespace: undefined,
        charValue: "",
        ptCategoryId: "general",
        ptNamespace: undefined,
        ptValue: "",
      },
      {
        input: ":",
        charCategoryId: "general",
        charNamespace: undefined,
        charValue: ":",
        ptCategoryId: "general",
        ptNamespace: undefined,
        ptValue: ":",
      },
      {
        input: ":orphan",
        charCategoryId: "general",
        charNamespace: undefined,
        charValue: ":orphan",
        ptCategoryId: "general",
        ptNamespace: undefined,
        ptValue: ":orphan",
      },
      {
        input: "species:",
        charCategoryId: "species",
        charNamespace: "species",
        charValue: "",
        ptCategoryId: "ns_species",
        ptNamespace: "species",
        ptValue: "",
      },
      {
        input: "theme:",
        charCategoryId: "theme",
        charNamespace: "theme",
        charValue: "",
        ptCategoryId: "theme",
        ptNamespace: "theme",
        ptValue: "",
      },
      {
        input: "rating:",
        charCategoryId: "rating_sfw",
        charNamespace: "rating",
        charValue: "",
        ptCategoryId: "ns_rating",
        ptNamespace: "rating",
        ptValue: "",
      },
      {
        input: "species:cat:girl",
        charCategoryId: "species",
        charNamespace: "species",
        charValue: "cat:girl",
        ptCategoryId: "ns_species",
        ptNamespace: "species",
        ptValue: "cat:girl",
      },
    ];

    for (const row of degenerateCases) {
      const charStyle = resolveTagStyle(row.input);
      expect(charStyle.categoryId).toBe(row.charCategoryId);
      expect(charStyle.namespace).toBe(row.charNamespace);
      expect(charStyle.value).toBe(row.charValue);

      const ptStyle = resolvePlaythroughTagStyle(row.input);
      expect(ptStyle.categoryId).toBe(row.ptCategoryId);
      expect(ptStyle.namespace).toBe(row.ptNamespace);
      expect(ptStyle.value).toBe(row.ptValue);
    }

    // Malformed hex override never throws and falls back cleanly
    const badHexCfg: TagTaxonomyConfig = {
      customCategories: [],
      tagOverrides: { odd: "#zzzzzz" },
    };
    const charBadHex = resolveTagStyle("odd", badHexCfg);
    expect(charBadHex.categoryId).toBe("custom_override");
    expect(charBadHex.colorsLight.text.startsWith("#")).toBe(true);
    expect(charBadHex.colors.bg).toMatch(/^rgba\(/);

    const ptBadHex = resolvePlaythroughTagStyle("odd", badHexCfg);
    expect(ptBadHex.categoryId).toBe("custom_override");
    expect(ptBadHex.colorsLight.text.startsWith("#")).toBe(true);
    expect(ptBadHex.colors.bg).toMatch(/^rgba\(/);

    // Tied counts sort alphabetically within each category bucket
    const charGrouped = groupTagsByCategory([
      { tag: "species:zebra", count: 2 },
      { tag: "species:alpaca", count: 2 },
      { tag: "species:lynx", count: 2 },
      { tag: "zeta", count: 3 },
      { tag: "beta", count: 3 },
      { tag: "alpha", count: 5 },
    ]);
    const speciesGroup = charGrouped.find((g) => g.id === "species")!;
    expect(speciesGroup.tags.map((t) => t.tag)).toEqual([
      "species:alpaca",
      "species:lynx",
      "species:zebra",
    ]);
    const charGeneralGroup = charGrouped.find((g) => g.id === "general")!;
    expect(charGeneralGroup.tags.map((t) => t.tag)).toEqual([
      "alpha",
      "beta",
      "zeta",
    ]);

    const ptGrouped = groupPlaythroughTagsByCategory([
      { tag: "theme:noir", count: 2 },
      { tag: "theme:comedy", count: 2 },
      { tag: "theme:horror", count: 2 },
      { tag: "z_custom", count: 4 },
      { tag: "a_custom", count: 4 },
      { tag: "m_custom", count: 9 },
    ]);
    const themeGroup = ptGrouped.find((g) => g.id === "theme")!;
    expect(themeGroup.tags.map((t) => t.tag)).toEqual([
      "theme:comedy",
      "theme:horror",
      "theme:noir",
    ]);
    const ptGeneralGroup = ptGrouped.find((g) => g.id === "general")!;
    expect(ptGeneralGroup.tags.map((t) => t.tag)).toEqual([
      "m_custom",
      "a_custom",
      "z_custom",
    ]);
  });

  it("BUG-033: prototype keys on empty tagOverrides resolve gracefully without throwing", () => {
    const emptyCfg: TagTaxonomyConfig = {
      customCategories: [],
      tagOverrides: {},
    };
    const protoKeys = ["constructor", "CONSTRUCTOR", "__proto__", "toString"];

    for (const key of protoKeys) {
      expect(() => resolveTagStyle(key, emptyCfg)).not.toThrow();
      expect(resolveTagStyle(key, emptyCfg).categoryId).toBe("general");

      expect(() => resolvePlaythroughTagStyle(key, emptyCfg)).not.toThrow();
      expect(resolvePlaythroughTagStyle(key, emptyCfg).categoryId).toBe(
        "general",
      );
    }

    let sortedChar: string[] = [];
    expect(() => {
      sortedChar = sortTags(protoKeys, emptyCfg);
    }).not.toThrow();
    expect(new Set(sortedChar)).toEqual(
      new Set(["__proto__", "constructor", "tostring"]),
    );
    for (const tag of sortedChar) {
      expect(resolveTagStyle(tag, emptyCfg).categoryId).toBe("general");
    }

    let sortedPt: string[] = [];
    expect(() => {
      sortedPt = sortPlaythroughTags(protoKeys, emptyCfg);
    }).not.toThrow();
    expect(new Set(sortedPt)).toEqual(
      new Set(["__proto__", "constructor", "tostring"]),
    );
    for (const tag of sortedPt) {
      expect(resolvePlaythroughTagStyle(tag, emptyCfg).categoryId).toBe(
        "general",
      );
    }

    let groupedPt: ReturnType<typeof groupPlaythroughTagsByCategory> = [];
    expect(() => {
      groupedPt = groupPlaythroughTagsByCategory(
        protoKeys.map((tag) => ({ tag, count: 1 })),
        emptyCfg,
      );
    }).not.toThrow();
    expect(groupedPt).toHaveLength(1);
    expect(groupedPt[0].id).toBe("general");
    expect(groupedPt[0].tags).toHaveLength(4);
  });

  it("handles 500 shuffled tags, 105 custom categories, and seeded color derivation deterministically", () => {
    // 105 custom categories: customBaseOrder divergence between character (100) and playthrough (50)
    const customCategories = Array.from({ length: 105 }, (_, i) => {
      const idx = String(i).padStart(3, "0");
      const r = ((i * 53 + 40) % 200 + 30).toString(16).padStart(2, "0");
      const g = ((i * 97 + 80) % 200 + 30).toString(16).padStart(2, "0");
      const b = ((i * 139 + 120) % 200 + 30).toString(16).padStart(2, "0");
      return {
        id: `custom_${idx}`,
        label: `Custom ${idx}`,
        prefixes: [`c${idx}`],
        color: `#${r}${g}${b}`,
      };
    });
    const cfg105: TagTaxonomyConfig = {
      customCategories,
      tagOverrides: {},
    };

    const customAndDynCounts = [
      ...customCategories.map((cat) => ({
        tag: `${cat.prefixes[0]}:tag`,
        count: 1,
      })),
      { tag: "dyn:tag", count: 1 },
    ];

    const charGroups = groupTagsByCategory(customAndDynCounts, cfg105);
    const char099Idx = charGroups.findIndex((g) => g.id === "custom_099");
    const charDynIdx = charGroups.findIndex((g) => g.id === "ns_dyn");
    const char101Idx = charGroups.findIndex((g) => g.id === "custom_101");
    expect(charGroups[char099Idx].order).toBe(199);
    expect(charGroups[charDynIdx].order).toBe(200);
    expect(charGroups[char101Idx].order).toBe(201);
    expect(char099Idx).toBeLessThan(charDynIdx);
    expect(charDynIdx).toBeLessThan(char101Idx);

    const ptGroups = groupPlaythroughTagsByCategory(customAndDynCounts, cfg105);
    const ptDynIdx = ptGroups.findIndex((g) => g.id === "ns_dyn");
    expect(ptGroups[ptDynIdx].order).toBe(200);
    for (let i = 0; i < 105; i++) {
      const id = `custom_${String(i).padStart(3, "0")}`;
      const idx = ptGroups.findIndex((g) => g.id === id);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(ptGroups[idx].order).toBe(50 + i);
      expect(idx).toBeLessThan(ptDynIdx);
    }

    // 500 messy mixed tags across 6 seeded Fisher-Yates permutations
    const mixedSeedPool = [
      "rating:nsfw",
      "rating:sfw",
      "NSFW",
      "genre:horror",
      "Horror",
      "theme:horror",
      "location:castle",
      "setting:castle",
      "kink:slow_burn",
      "trope:slow_burn",
      "  SPECIES:Cat Girl  ",
      "  CHARACTER:Miku Hatsune ",
      "  COPYRIGHT:Touhou Project ",
      "  ARTIST:Wlop ",
      "  META:CCv2 ",
    ];
    const mixedTags: string[] = [];
    for (let i = 0; i < 500; i++) {
      if (i < mixedSeedPool.length) {
        mixedTags.push(mixedSeedPool[i]);
      } else if (i % 5 === 0) {
        const cat = customCategories[i % customCategories.length];
        const prefix =
          i % 2 === 0 ? cat.prefixes[0].toUpperCase() : cat.prefixes[0];
        mixedTags.push(`  ${prefix}:Item ${i}  `);
      } else if (i % 5 === 1) {
        mixedTags.push(`dyn_${i % 25}:Value ${i}`);
      } else if (i % 5 === 2) {
        mixedTags.push(`  Theme:Motif ${i % 40} `);
      } else if (i % 5 === 3) {
        mixedTags.push(`  Species:Kin ${i % 30} `);
      } else {
        mixedTags.push(`  General Trait ${i} `);
      }
    }
    expect(mixedTags).toHaveLength(500);

    const baselineChar = sortTags(mixedTags, cfg105);
    const baselinePt = sortPlaythroughTags(mixedTags, cfg105);
    expect(sortTags(baselineChar, cfg105)).toEqual(baselineChar);
    expect(sortPlaythroughTags(baselinePt, cfg105)).toEqual(baselinePt);

    for (const seed of [101, 202, 303, 404, 505, 606]) {
      const shuffled = shuffleWithSeed(mixedTags, seed);
      const sortedChar = sortTags(shuffled, cfg105);
      const sortedPt = sortPlaythroughTags(shuffled, cfg105);
      expect(sortedChar).toEqual(baselineChar);
      expect(sortedPt).toEqual(baselinePt);
      expect(sortTags(sortedChar, cfg105)).toEqual(sortedChar);
      expect(sortPlaythroughTags(sortedPt, cfg105)).toEqual(sortedPt);
    }

    // 500 seeded random #rrggbb colors through deriveLightColor
    const colorRng = createRng(42);
    for (let i = 0; i < 500; i++) {
      const hex = `#${Math.floor(colorRng() * 0x1000000)
        .toString(16)
        .padStart(6, "0")}`;
      const derived = deriveLightColor(hex);
      expect(derived).toMatch(/^#[0-9a-f]{6}$/);
      expect(hexToHsl(derived).l).toBeLessThanOrEqual(35);
    }

    // 200 seeded strings through generateStableColor(s, false/true)
    const strRng = createRng(777);
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789_-: ";
    for (let i = 0; i < 200; i++) {
      const len = 1 + Math.floor(strRng() * 24);
      let s = "";
      for (let j = 0; j < len; j++) {
        s += alphabet[Math.floor(strRng() * alphabet.length)];
      }
      const dark1 = generateStableColor(s, false);
      const dark2 = generateStableColor(s, false);
      const light1 = generateStableColor(s, true);
      const light2 = generateStableColor(s, true);
      expect(dark1).toMatch(/^#[0-9a-f]{6}$/);
      expect(light1).toMatch(/^#[0-9a-f]{6}$/);
      expect(dark2).toBe(dark1);
      expect(light2).toBe(light1);
    }
  });

  it("validates planAdoption output against ViewPreferencesSchema, rejects invalid persona localStorage values, and enforces server-wins truth", () => {
    // All 10 library keys adopt cleanly and satisfy ViewPreferencesSchema
    const all10LibraryStorage: Record<string, string> = {
      bobbinloom_library_view_mode: "grid",
      bobbinloom_library_sort_by: "updatedAt",
      bobbinloom_library_sort_dir: "desc",
      bobbinloom_library_sidebar_view_mode: "flat",
      bobbinloom_library_collapsed_categories: JSON.stringify([
        "theme",
        "meta",
      ]),
      bobbinloom_library_search: "dragon",
      bobbinloom_playthrough_view_mode: "list",
      bobbinloom_playthrough_sort_by: "turn",
      bobbinloom_playthrough_sort_dir: "asc",
      persona_library_view_mode: "portrait",
    };

    const planAll = planAdoption(
      {},
      (key) => all10LibraryStorage[key] ?? null,
    );
    expect(planAll.removeKeys).toHaveLength(10);
    expect(new Set(planAll.removeKeys)).toEqual(
      new Set(Object.keys(all10LibraryStorage)),
    );
    expect(ViewPreferencesSchema.safeParse(planAll.write).success).toBe(true);

    // Invalid persona_library_view_mode values are ignored and not scheduled for removal
    for (const badValue of ["", "compact", "GRID", " grid", "portrait\0"]) {
      const badPlan = planAdoption({}, (key) =>
        key === "persona_library_view_mode" ? badValue : null,
      );
      expect(badPlan).toEqual({ write: {}, removeKeys: [] });
    }

    // Default-matched server still wins and schedules stale local key removal
    const serverWinsDefault = planAdoption(
      { library: { personaViewMode: "list" } },
      (key) => (key === "persona_library_view_mode" ? "portrait" : null),
    );
    expect(serverWinsDefault).toEqual({
      write: {},
      removeKeys: ["persona_library_view_mode"],
    });

    // Partial server adopts only missing leaves and schedules all present migrated keys for removal
    const partialStorage: Record<string, string> = {
      bobbinloom_library_view_mode: "list",
      persona_library_view_mode: "portrait",
    };
    const partialPlan = planAdoption(
      { library: { viewMode: "grid" } },
      (key) => partialStorage[key] ?? null,
    );
    expect(partialPlan.write).toEqual({
      library: { personaViewMode: "portrait" },
    });
    expect(new Set(partialPlan.removeKeys)).toEqual(
      new Set(["bobbinloom_library_view_mode", "persona_library_view_mode"]),
    );

    // Partial resolveLibraryPreferences preserves chosen leaf while filling defaults
    const resolved = resolveLibraryPreferences({
      library: { personaSortBy: "name" },
    });
    expect(resolved).toEqual({
      ...LIBRARY_PREFERENCE_DEFAULTS,
      personaSortBy: "name",
    });
    expect(resolved.personaViewMode).toBe("list");
    expect(resolved.personaSortBy).toBe("name");
    expect(resolved.personaSortDir).toBe("asc");
  });

  it("presetRoutes merges persona preferences alongside sibling library/chat leaves and rejects invalid personaSortBy with 400", async () => {
    const settingsDir = makeTempDir();
    const app = Fastify();
    fastifyApps.push(app);
    await app.register(presetRoutes, { settingsDir });
    await app.ready();

    const initialGet = await app.inject({
      method: "GET",
      url: "/api/settings/preferences",
    });
    expect(initialGet.statusCode).toBe(200);
    expect(initialGet.json()).toEqual({ preferences: {} });

    const firstPut = await app.inject({
      method: "PUT",
      url: "/api/settings/preferences",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        library: { viewMode: "grid", playthroughSortBy: "turn" },
        chat: { showDebug: false },
      }),
    });
    expect(firstPut.statusCode).toBe(200);

    const secondPut = await app.inject({
      method: "PUT",
      url: "/api/settings/preferences",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        library: {
          personaViewMode: "portrait",
          personaSortBy: "name",
          personaSortDir: "desc",
        },
      }),
    });
    expect(secondPut.statusCode).toBe(200);

    const expectedMerged = {
      library: {
        viewMode: "grid",
        playthroughSortBy: "turn",
        personaViewMode: "portrait",
        personaSortBy: "name",
        personaSortDir: "desc",
      },
      chat: {
        showDebug: false,
      },
    };

    const mergedGet = await app.inject({
      method: "GET",
      url: "/api/settings/preferences",
    });
    expect(mergedGet.statusCode).toBe(200);
    expect(mergedGet.json()).toEqual({ preferences: expectedMerged });

    const invalidPut = await app.inject({
      method: "PUT",
      url: "/api/settings/preferences",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        library: { personaSortBy: "invalid_sort" },
      }),
    });
    expect(invalidPut.statusCode).toBe(400);

    const afterInvalidGet = await app.inject({
      method: "GET",
      url: "/api/settings/preferences",
    });
    expect(afterInvalidGet.statusCode).toBe(200);
    expect(afterInvalidGet.json()).toEqual({ preferences: expectedMerged });
  });

  it("adoptLocalPreferences end-to-end lifecycle with presetRoutes handles failed PUT rollback, concurrent dedup, partial merges, stale key drop, and steady state", async () => {
    const settingsDir = makeTempDir();
    const app = Fastify();
    fastifyApps.push(app);
    await app.register(presetRoutes, { settingsDir });
    await app.ready();

    const { storageMap } = createWindowStorageStub();

    let getCount = 0;
    let putCount = 0;
    let failNextPut = false;

    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const method = (init?.method ?? "GET").toUpperCase();

        if (url === "/api/settings/preferences") {
          if (method === "GET") getCount += 1;
          if (method === "PUT") {
            putCount += 1;
            if (failNextPut) {
              failNextPut = false;
              return new Response(
                JSON.stringify({ error: "Simulated 500 failure" }),
                {
                  status: 500,
                  headers: { "content-type": "application/json" },
                },
              );
            }
          }
        }

        const res = await app.inject({
          method: method as "GET" | "PUT" | "POST" | "DELETE",
          url,
          headers: init?.headers as Record<string, string> | undefined,
          payload: typeof init?.body === "string" ? init.body : undefined,
        });
        return new Response(res.body, {
          status: res.statusCode,
          headers: { "content-type": "application/json" },
        });
      },
    );

    // Step 1: Failed PUT rollback preserves all localStorage keys and clears inFlight
    storageMap.set("persona_library_view_mode", "grid");
    storageMap.set("bobbinloom_library_view_mode", "list");
    storageMap.set("bobbinloom_library_sort_by", "bogus");
    failNextPut = true;

    await expect(adoptLocalPreferences()).rejects.toThrow(
      /Simulated 500 failure/,
    );
    expect(getCount).toBe(1);
    expect(putCount).toBe(1);
    expect(storageMap.get("persona_library_view_mode")).toBe("grid");
    expect(storageMap.get("bobbinloom_library_view_mode")).toBe("list");
    expect(storageMap.get("bobbinloom_library_sort_by")).toBe("bogus");

    // Step 2: Concurrent dedup & recovery (single GET + single PUT, invalid key left untouched)
    getCount = 0;
    putCount = 0;
    const [outcomeA, outcomeB] = await Promise.all([
      adoptLocalPreferences(),
      adoptLocalPreferences(),
    ]);
    expect(getCount).toBe(1);
    expect(putCount).toBe(1);
    expect(outcomeA).toEqual(outcomeB);
    expect(outcomeA.changed).toBe(true);
    expect(outcomeA.preferences).toEqual({
      library: {
        personaViewMode: "grid",
        viewMode: "list",
      },
    });
    expect(storageMap.has("persona_library_view_mode")).toBe(false);
    expect(storageMap.has("bobbinloom_library_view_mode")).toBe(false);
    expect(storageMap.get("bobbinloom_library_sort_by")).toBe("bogus");

    const serverAfterStep2 = await app.inject({
      method: "GET",
      url: "/api/settings/preferences",
    });
    expect(serverAfterStep2.json()).toEqual({
      preferences: {
        library: {
          personaViewMode: "grid",
          viewMode: "list",
        },
      },
    });

    // Step 3: Sequential partial merge preserves existing leaves
    const step3Res = await fetch("/api/settings/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ library: { personaSortBy: "name" } }),
    });
    expect(step3Res.status).toBe(200);
    expect(await step3Res.json()).toEqual({
      preferences: {
        library: {
          personaViewMode: "grid",
          viewMode: "list",
          personaSortBy: "name",
        },
      },
    });

    // Step 4: Second-device stale key drop issues 0 PUT calls and honors server value
    storageMap.set("persona_library_view_mode", "portrait");
    getCount = 0;
    putCount = 0;
    const staleOutcome = await adoptLocalPreferences();
    expect(staleOutcome.changed).toBe(true);
    expect(staleOutcome.preferences.library?.personaViewMode).toBe("grid");
    expect(storageMap.has("persona_library_view_mode")).toBe(false);
    expect(getCount).toBe(1);
    expect(putCount).toBe(0);

    // Step 5: Steady state issues 0 PUT calls and reports changed: false
    getCount = 0;
    putCount = 0;
    const steadyOutcome = await adoptLocalPreferences();
    expect(steadyOutcome.changed).toBe(false);
    expect(steadyOutcome.preferences).toEqual({
      library: {
        personaViewMode: "grid",
        viewMode: "list",
        personaSortBy: "name",
      },
    });
    expect(getCount).toBe(1);
    expect(putCount).toBe(0);
  });
});
