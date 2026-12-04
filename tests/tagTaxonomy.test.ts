import { describe, expect, it } from "vitest";
import {
  BUILT_IN_CATEGORIES,
  discoverLibraryNamespaces,
  groupTagsByCategory,
  resolveTagStyle,
  sortTags,
  getCategoryOrder,
  deriveLightColor,
  deriveTagColors,
  hexToHsl,
  hslToHex,
  type TagTaxonomyConfig,
} from "../src/engine/tagTaxonomy";
import {
  groupPlaythroughTagsByCategory,
  resolvePlaythroughTagStyle,
  sortPlaythroughTags,
} from "../src/engine/playthroughTagTaxonomy";
import {
  loadAppSettings,
  saveAppSettings,
} from "../src/server/appSettingsStore";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("tagTaxonomy engine", () => {
  describe("resolveTagStyle", () => {
    it("classifies standalone rating tags correctly", () => {
      const nsfwStyle = resolveTagStyle("nsfw");
      expect(nsfwStyle.categoryId).toBe("rating_nsfw");
      expect(nsfwStyle.namespace).toBeUndefined();
      expect(nsfwStyle.value).toBe("nsfw");
      expect(nsfwStyle.colors.text).toBe("#f87171");

      const sfwStyle = resolveTagStyle("sfw");
      expect(sfwStyle.categoryId).toBe("rating_sfw");
      expect(sfwStyle.colors.text).toBe("#4ade80");

      const explicitStyle = resolveTagStyle("explicit");
      expect(explicitStyle.categoryId).toBe("rating_nsfw");

      const safeStyle = resolveTagStyle("safe");
      expect(safeStyle.categoryId).toBe("rating_sfw");
    });

    it("classifies built-in namespace prefixes correctly", () => {
      const speciesStyle = resolveTagStyle("species:cat-girl");
      expect(speciesStyle.categoryId).toBe("species");
      expect(speciesStyle.namespace).toBe("species");
      expect(speciesStyle.value).toBe("cat-girl");
      expect(speciesStyle.categoryLabel).toBe("Species & Race");
      expect(speciesStyle.colors.text).toBe("#22d3ee");

      const copyrightStyle = resolveTagStyle("copyright:my-little-pony");
      expect(copyrightStyle.categoryId).toBe("copyright");
      expect(copyrightStyle.namespace).toBe("copyright");
      expect(copyrightStyle.value).toBe("my-little-pony");
      expect(copyrightStyle.categoryLabel).toBe("Copyright & Franchise");
      expect(copyrightStyle.colors.text).toBe("#c084fc");

      const artistStyle = resolveTagStyle("artist:wlop");
      expect(artistStyle.categoryId).toBe("artist");
      expect(artistStyle.namespace).toBe("artist");
      expect(artistStyle.value).toBe("wlop");
      expect(artistStyle.colors.text).toBe("#fbbf24");

      const characterStyle = resolveTagStyle("char:miku");
      expect(characterStyle.categoryId).toBe("character");
      expect(characterStyle.namespace).toBe("char");
      expect(characterStyle.value).toBe("miku");
      expect(characterStyle.colors.text).toBe("#60a5fa");

      const ratingStyle = resolveTagStyle("rating:nsfw");
      expect(ratingStyle.categoryId).toBe("rating_nsfw");
      expect(ratingStyle.namespace).toBe("rating");
      expect(ratingStyle.value).toBe("nsfw");
      expect(ratingStyle.colors.text).toBe("#f87171");

      const ratingSfwStyle = resolveTagStyle("rating:sfw");
      expect(ratingSfwStyle.categoryId).toBe("rating_sfw");
      expect(ratingSfwStyle.namespace).toBe("rating");
      expect(ratingSfwStyle.value).toBe("sfw");
      expect(ratingSfwStyle.colors.text).toBe("#4ade80");

      const ratingExplicitStyle = resolveTagStyle("rating:explicit");
      expect(ratingExplicitStyle.categoryId).toBe("rating_nsfw");
      expect(ratingExplicitStyle.namespace).toBe("rating");
      expect(ratingExplicitStyle.value).toBe("explicit");

      const ratingSafeStyle = resolveTagStyle("rating:safe");
      expect(ratingSafeStyle.categoryId).toBe("rating_sfw");
      expect(ratingSafeStyle.namespace).toBe("rating");
      expect(ratingSafeStyle.value).toBe("safe");
    });

    it("supports custom user categories and custom namespace prefixes", () => {
      const customConfig: TagTaxonomyConfig = {
        customCategories: [
          {
            id: "faction",
            label: "Faction / Clan",
            prefixes: ["faction", "clan", "house"],
            color: "#e879f9",
          },
        ],
        tagOverrides: {},
      };

      const clanStyle = resolveTagStyle("clan:uchiha", customConfig);
      expect(clanStyle.categoryId).toBe("faction");
      expect(clanStyle.namespace).toBe("clan");
      expect(clanStyle.value).toBe("uchiha");
      expect(clanStyle.categoryLabel).toBe("Faction / Clan");
      expect(clanStyle.colors.text).toBe("#e879f9");

      const houseStyle = resolveTagStyle("house:atreides", customConfig);
      expect(houseStyle.categoryId).toBe("faction");
      expect(houseStyle.value).toBe("atreides");
      expect(houseStyle.colors.text).toBe("#e879f9");
    });

    it("prioritizes specific tag overrides over prefix rules", () => {
      const config: TagTaxonomyConfig = {
        customCategories: [],
        tagOverrides: {
          gore: "rating_nsfw",
          "species:special": "#ff0077",
        },
      };

      const goreStyle = resolveTagStyle("gore", config);
      expect(goreStyle.categoryId).toBe("rating_nsfw");
      expect(goreStyle.colors.text).toBe("#f87171");

      const specialStyle = resolveTagStyle("species:special", config);
      expect(specialStyle.colors.text).toBe("#ff0077");
    });

    it("falls back to stable HSL hashing for un-namespaced general tags", () => {
      const tag1 = resolveTagStyle("solo");
      const tag2 = resolveTagStyle("solo");
      expect(tag1.categoryId).toBe("general");
      expect(tag1.colors.text).toBe(tag2.colors.text);
      expect(tag1.colors.bg).toBe(tag2.colors.bg);
      expect(tag1.colors.border).toBe(tag2.colors.border);
    });

    it("provides calibrated dark and light color palettes for built-in categories", () => {
      const nsfw = resolveTagStyle("rating:nsfw");
      expect(nsfw.colors.text).toBe("#f87171"); // Dark default
      expect(nsfw.colorsLight.text).toBe("#dc2626"); // Light mode

      const sfw = resolveTagStyle("rating:sfw");
      expect(sfw.colors.text).toBe("#4ade80");
      expect(sfw.colorsLight.text).toBe("#16a34a");

      const species = resolveTagStyle("species:cat-girl");
      expect(species.colors.text).toBe("#22d3ee");
      expect(species.colorsLight.text).toBe("#0891b2");

      const copyright = resolveTagStyle("copyright:cyberpunk");
      expect(copyright.colors.text).toBe("#c084fc");
      expect(copyright.colorsLight.text).toBe("#7c3aed");

      const general = resolveTagStyle("solo");
      expect(general.colors.text).toBe("#cbd5e1");
      expect(general.colorsLight.text).toBe("#334155");
    });

    it("respects themeMode parameter when requested", () => {
      const darkStyle = resolveTagStyle("species:dragon", null, "dark");
      expect(darkStyle.colors.text).toBe("#22d3ee");

      const lightStyle = resolveTagStyle("species:dragon", null, "light");
      expect(lightStyle.colors.text).toBe("#0891b2");
      expect(lightStyle.colorsDark?.text).toBe("#22d3ee");
      expect(lightStyle.colorsLight.text).toBe("#0891b2");
    });

    it("supports custom categories with explicit colorLight or auto-derived light colors", () => {
      const customConfig: TagTaxonomyConfig = {
        customCategories: [
          {
            id: "world",
            label: "World",
            prefixes: ["world"],
            color: "#38bdf8",
            colorLight: "#0284c7",
          },
          {
            id: "faction",
            label: "Faction",
            prefixes: ["clan"],
            color: "#e879f9", // No colorLight -> should auto-derive
          },
        ],
        tagOverrides: {},
      };

      const worldStyle = resolveTagStyle("world:azeroth", customConfig);
      expect(worldStyle.colors.text).toBe("#38bdf8");
      expect(worldStyle.colorsLight.text).toBe("#0284c7");

      const clanStyle = resolveTagStyle("clan:uchiha", customConfig);
      expect(clanStyle.colors.text).toBe("#e879f9");
      expect(clanStyle.colorsLight).toBeDefined();
      expect(clanStyle.colorsLight.text.startsWith("#")).toBe(true);
      expect(clanStyle.colorsLight.text).not.toBe("#e879f9");
    });

    it("auto-derives light colors for hex tag overrides", () => {
      const config: TagTaxonomyConfig = {
        customCategories: [],
        tagOverrides: {
          "species:special": "#ff0077",
        },
      };

      const specialStyle = resolveTagStyle("species:special", config);
      expect(specialStyle.colors.text).toBe("#ff0077");
      expect(specialStyle.colorsLight.text).toBeDefined();
      expect(specialStyle.colorsLight.text.startsWith("#")).toBe(true);
    });

    it("derives high contrast light colors accurately using deriveLightColor", () => {
      const lightCyan = deriveLightColor("#22d3ee");
      const hsl = hexToHsl(lightCyan);
      expect(hsl.l).toBeLessThanOrEqual(35); // High contrast darkness
      expect(hsl.s).toBeGreaterThanOrEqual(50); // Vivid saturation preserved
    });
  });

  describe("groupTagsByCategory", () => {
    it("groups a list of tags with counts into ordered category buckets", () => {
      const tagsWithCounts = [
        { tag: "nsfw", count: 10 },
        { tag: "species:elf", count: 8 },
        { tag: "species:cat-girl", count: 5 },
        { tag: "copyright:touhou", count: 4 },
        { tag: "solo", count: 12 },
        { tag: "maid", count: 6 },
      ];

      const groups = groupTagsByCategory(tagsWithCounts);
      const groupIds = groups.map((g) => g.id);

      expect(groupIds).toContain("rating_nsfw");
      expect(groupIds).toContain("species");
      expect(groupIds).toContain("copyright");
      expect(groupIds).toContain("general");

      const speciesGroup = groups.find((g) => g.id === "species");
      expect(speciesGroup?.tags).toHaveLength(2);
      expect(speciesGroup?.tags[0].tag).toBe("species:elf");
      expect(speciesGroup?.tags[1].tag).toBe("species:cat-girl");

      const ratingGroup = groups.find((g) => g.id === "rating_nsfw");
      expect(ratingGroup?.tags).toHaveLength(1);
      expect(ratingGroup?.tags[0].tag).toBe("nsfw");
    });
  });

  describe("discoverLibraryNamespaces", () => {
    it("extracts and tallies unique namespace prefixes from character cards", () => {
      const libraryTags = [
        "species:elf",
        "species:dragon",
        "species:cat-girl",
        "copyright:zelda",
        "copyright:mario",
        "clan:senju",
        "solo",
        "nsfw",
      ];

      const discovered = discoverLibraryNamespaces(libraryTags);
      expect(discovered).toEqual([
        { prefix: "species", count: 3, sampleTag: "species:cat-girl" },
        { prefix: "copyright", count: 2, sampleTag: "copyright:mario" },
        { prefix: "clan", count: 1, sampleTag: "clan:senju" },
      ]);
    });
  });

  describe("appSettingsStore persistence with tagTaxonomy", () => {
    it("saves and loads custom tagTaxonomy configuration", () => {
      const dir = mkdtempSync(join(tmpdir(), "bobbinloom-tax-test-"));
      try {
        const taxonomyConfig: TagTaxonomyConfig = {
          customCategories: [
            {
              id: "world",
              label: "World",
              prefixes: ["world", "realm"],
              color: "#38bdf8",
            },
          ],
          tagOverrides: {
            lewd: "rating_nsfw",
          },
        };

        saveAppSettings(dir, {
          tagTaxonomy: taxonomyConfig,
        });

        const loaded = loadAppSettings(dir);
        expect(loaded.tagTaxonomy).toEqual(taxonomyConfig);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("sortTags", () => {
    it("sorts tags canonically by category priority then alphabetically", () => {
      const unsorted = [
        "solo",
        "species:elf",
        "theme:magic",
        "rating:sfw",
        "artist:wlop",
        "copyright:touhou",
        "species:dragon",
        "char:reimu",
        "meta:bl_v1",
      ];

      const sorted = sortTags(unsorted);

      // Expected order:
      // Rating (rating:sfw) -> Copyright (copyright:touhou) -> Character (char:reimu)
      // -> Species (species:dragon, species:elf) -> Artist (artist:wlop)
      // -> Theme (theme:magic) -> Meta (meta:bl_v1) -> General (solo)
      expect(sorted).toEqual([
        "rating:sfw",
        "copyright:touhou",
        "char:reimu",
        "species:dragon",
        "species:elf",
        "artist:wlop",
        "theme:magic",
        "meta:bl_v1",
        "solo",
      ]);
    });

    it("puts NSFW ratings at the very top (priority order 10)", () => {
      const tags = ["blue_eyes", "nsfw", "species:cat-girl"];
      expect(sortTags(tags)).toEqual(["nsfw", "species:cat-girl", "blue_eyes"]);
    });

    it("handles custom categories and dynamic namespaces correctly", () => {
      const config: TagTaxonomyConfig = {
        customCategories: [
          {
            id: "faction",
            label: "Faction",
            prefixes: ["clan"],
            color: "#f43f5e",
          },
        ],
        tagOverrides: {},
      };

      const tags = [
        "solo",
        "unknown_ns:val",
        "clan:uchiha",
        "rating:sfw",
        "species:human",
      ];
      const sorted = sortTags(tags, config);

      // Rating (20) -> Species (50) -> Custom clan (100) -> Dynamic unknown_ns (200) -> General (999)
      expect(sorted).toEqual([
        "rating:sfw",
        "species:human",
        "clan:uchiha",
        "unknown_ns:val",
        "solo",
      ]);
    });

    it("deduplicates and normalizes tags during sort", () => {
      const tags = [
        " SPECIES:Elf ",
        "species:elf",
        "Rating:SFW",
        "solo",
        " SOLO ",
      ];
      expect(sortTags(tags)).toEqual(["rating:sfw", "species:elf", "solo"]);
    });
  });

  describe("playthroughTagTaxonomy custom categories & overrides", () => {
    const customConfig: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "custom_faction",
          label: "Faction",
          prefixes: ["faction", "clan"],
          color: "#2dd4bf",
          colorLight: "#0d9488",
        },
        {
          id: "custom_override_theme",
          label: "Custom Theme Override",
          prefixes: ["theme"],
          color: "#fb923c",
        },
      ],
      tagOverrides: {
        sandbox: "custom_faction",
        "trope:secret": "#ff0077",
      },
    };

    it("resolves custom categories ahead of built-in playthrough categories and supports tagOverrides by custom ID", () => {
      const faction = resolvePlaythroughTagStyle("faction:solar", customConfig);
      expect(faction.categoryId).toBe("custom_faction");
      expect(faction.categoryLabel).toBe("Faction");
      expect(faction.colors.text).toBe("#2dd4bf");
      expect(faction.colorsLight.text).toBe("#0d9488");

      // Custom category prefix beats built-in `theme:` prefix
      const overriddenTheme = resolvePlaythroughTagStyle(
        "theme:noir",
        customConfig,
      );
      expect(overriddenTheme.categoryId).toBe("custom_override_theme");
      expect(overriddenTheme.colors.text).toBe("#fb923c");

      // Override pointing at a custom category ID
      const sandbox = resolvePlaythroughTagStyle("sandbox", customConfig);
      expect(sandbox.categoryId).toBe("custom_faction");
      expect(sandbox.categoryLabel).toBe("Faction");
      expect(sandbox.colors.text).toBe("#2dd4bf");

      // Direct hex override
      const secret = resolvePlaythroughTagStyle("trope:secret", customConfig);
      expect(secret.colors.text).toBe("#ff0077");
    });

    it("groups and sorts playthrough tags with custom categories before dynamic namespaces and general tags", () => {
      const grouped = groupPlaythroughTagsByCategory(
        [
          { tag: "sandbox", count: 2 },
          { tag: "faction:solar", count: 5 },
          { tag: "setting:academy", count: 3 },
          { tag: "misc_tag", count: 1 },
        ],
        customConfig,
      );

      expect(grouped.map((g) => g.id)).toEqual([
        "setting",
        "custom_faction",
        "general",
      ]);
      const factionGroup = grouped.find((g) => g.id === "custom_faction");
      expect(factionGroup?.tags.map((t) => t.tag)).toEqual([
        "faction:solar",
        "sandbox",
      ]);

      const sorted = sortPlaythroughTags(
        ["misc_tag", "other_ns:x", "faction:solar", "setting:academy"],
        customConfig,
      );
      expect(sorted).toEqual([
        "setting:academy",
        "faction:solar",
        "other_ns:x",
        "misc_tag",
      ]);
    });
  });
});
