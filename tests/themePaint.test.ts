/** The shared theme compiler and the server's first-frame paint.
 *
 *  These are one unit: the client's live apply and the server's first frame both resolve their custom
 *  properties through `src/engine/theme.ts`, and any difference between the two resolutions is a visible
 *  flash on every reload. The compiler's purity matters for the same reason it is shared — `THEME_PRESETS`
 *  is a module singleton both callers read, so a call that wrote into it would poison the next caller.
 *
 *  Pure logic, no DOM: the markup the server emits is asserted as the string it is.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { AppSettings } from "../src/schemas";
import { AppSettingsSchema } from "../src/schemas";
import {
  COVER_ASPECT_VALUES,
  THEME_PRESETS,
  avatarBadgeRadius,
  clampWorkspaceWidthPercent,
  counterpartPresetId,
  effectiveThemeMode,
  presetCardTokens,
  themeRootAttributes,
  themePresetFor,
  themeShapeTokens,
  themeTokens,
} from "../src/engine/theme";
import {
  loadAppSettings,
  saveAppSettings,
} from "../src/server/appSettingsStore";
import { settingsRoutes } from "../src/server/routes/settings";
import {
  injectThemeFirstPaint,
  themeFirstPaint,
} from "../src/server/themeFirstPaint";

const SHELL = `<!doctype html><html lang="en"><head></head><body></body></html>`;

/** Built through the schema so the required/defaulted fields are the ones production would produce. */
function settings(overrides: Record<string, unknown> = {}): AppSettings {
  return AppSettingsSchema.parse({
    schemaVersion: 1,
    avatarShape: "circle",
    coverAspect: "square",
    themeMode: "light",
    themePreset: "default-light",
    ...overrides,
  });
}

const TYPOGRAPHY = [
  "--story-text",
  "--text-primary",
  "--chat-ai-text",
  "--chat-user-text",
  "--story-emphasis",
];

describe("effectiveThemeMode", () => {
  it('follows the device preference on "system", both ways', () => {
    expect(effectiveThemeMode("system", true)).toBe("light");
    expect(effectiveThemeMode("system", false)).toBe("dark");
  });

  it("ignores the device preference once the reader has named a scheme", () => {
    expect(effectiveThemeMode("dark", true)).toBe("dark");
    expect(effectiveThemeMode("light", false)).toBe("light");
  });
});

describe("themeTokens", () => {
  it("returns the preset's own colours", () => {
    const tokens = themeTokens({ themePreset: "nord-frost" }, "dark");

    expect(tokens["--bg-app"]).toBe("#2e3440");
    expect(tokens["--text-primary"]).toBe("#eceff4");
  });

  it("lets a custom colour override the preset's", () => {
    const tokens = themeTokens(
      {
        themePreset: "nord-frost",
        customThemeColors: { "--bg-app": "#123456", "--chat-ai-bg": "#abcdef" },
      },
      "dark",
    );

    expect(tokens["--bg-app"]).toBe("#123456");
    expect(tokens["--chat-ai-bg"]).toBe("#abcdef");
    expect(tokens["--text-primary"]).toBe("#eceff4");
  });

  it("derives the translucent accent, the highlight and the focus ring from a custom --accent-base", () => {
    // default-dark ships no accent at all, so every accent token here is a derivation.
    const tokens = themeTokens(
      {
        themePreset: "default-dark",
        customThemeColors: { "--accent-base": "#123456" },
      },
      "dark",
    );

    expect(tokens["--accent-base"]).toBe("#123456");
    expect(tokens["--accent-translucent"]).toBe("rgba(18, 52, 86, 0.14)");
    expect(tokens["--accent-highlight"]).toBe("#123456");
    expect(tokens["--input-focus-border"]).toBe("#123456");
    expect(tokens["--input-focus-ring"]).toBe("rgba(18, 52, 86, 0.25)");
  });

  it("derives --ai-accent-translucent from a custom --ai-accent", () => {
    const tokens = themeTokens(
      {
        themePreset: "default-dark",
        customThemeColors: { "--ai-accent": "#ff0000" },
      },
      "dark",
    );

    expect(tokens["--ai-accent-translucent"]).toBe("rgba(255, 0, 0, 0.14)");
  });

  it("keeps the translucent accents a preset already ships, rather than re-deriving them", () => {
    // nord-frost and emerald-archive spell out both accents and both focus values; the reader replacing
    // --accent-base must not drag them off the preset's palette.
    const tokens = themeTokens(
      {
        themePreset: "nord-frost",
        customThemeColors: { "--accent-base": "#123456" },
      },
      "dark",
    );

    expect(tokens["--accent-translucent"]).toBe("rgba(136, 192, 208, 0.16)");
    expect(tokens["--input-focus-border"]).toBe("#88c0d0");
    expect(tokens["--input-focus-ring"]).toBe("rgba(136, 192, 208, 0.25)");

    const emerald = themeTokens(
      {
        themePreset: "emerald-archive",
        customThemeColors: { "--ai-accent": "#ff0000" },
      },
      "dark",
    );

    expect(emerald["--ai-accent-translucent"]).toBe("rgba(52, 211, 153, 0.16)");
  });

  it("fills in the story, interface and chat typography a preset leaves out, per scheme", () => {
    // No shipped preset omits these, so the fallback branch is only reachable with a bare one.
    THEME_PRESETS.push({
      id: "test-bare",
      name: "Bare",
      description: "",
      mode: "dark",
      colors: {},
    });
    try {
      const dark = themeTokens({ themePreset: "test-bare" }, "dark");
      const light = themeTokens({ themePreset: "test-bare" }, "light");

      for (const property of TYPOGRAPHY) {
        expect(dark[property], `${property} in dark`).toBeTruthy();
        expect(light[property], `${property} in light`).toBeTruthy();
        expect(dark[property], property).not.toBe(light[property]);
      }
    } finally {
      THEME_PRESETS.pop();
    }
  });

  it("is pure: the same input gives equal values and the preset is left untouched", () => {
    const presetColorsBefore = JSON.stringify(THEME_PRESETS[0].colors);
    const input = {
      themePreset: THEME_PRESETS[0].id,
      customThemeColors: { "--accent-base": "#123456" },
    };

    const first = themeTokens(input, "dark");
    const second = themeTokens(input, "dark");

    expect(second).toEqual(first);
    expect(JSON.stringify(THEME_PRESETS[0].colors)).toBe(presetColorsBefore);
    // A copy, not the preset's own map — the server spreads these straight into CSS.
    expect(themeTokens({ themePreset: THEME_PRESETS[0].id }, "dark")).not.toBe(
      THEME_PRESETS[0].colors,
    );
  });
});

describe("themePresetFor", () => {
  it("returns the chosen preset, whatever the mode", () => {
    expect(themePresetFor("dark", "midnight-purple").id).toBe(
      "midnight-purple",
    );
    expect(themePresetFor("light", "nord-frost").id).toBe("nord-frost");
  });

  it("falls back per mode for an unknown id and for no id at all", () => {
    expect(themePresetFor("dark", "no-such-preset").id).toBe("default-dark");
    expect(themePresetFor("light", "no-such-preset").id).toBe("default-light");
    expect(themePresetFor("dark", undefined).id).toBe("default-dark");
    expect(themePresetFor("light").id).toBe("default-light");
    expect(themePresetFor("dark", "").mode).toBe("dark");
  });
});

describe("themeShapeTokens and avatarBadgeRadius", () => {
  it("maps each avatar shape to its badge radius", () => {
    expect(avatarBadgeRadius("circle")).toBe("50%");
    expect(avatarBadgeRadius("square")).toBe("2px");
    expect(avatarBadgeRadius("rounded")).toBe("8px");
  });

  it("defaults to the rounded badge, the landscape frame, and 80% workspace width", () => {
    expect(themeShapeTokens({})).toEqual({
      "--avatar-badge-radius": avatarBadgeRadius("rounded"),
      "--cover-art-aspect": COVER_ASPECT_VALUES.landscape,
      "--workspace-max-width": "80%",
    });
    expect(themeShapeTokens({})).toEqual({
      "--avatar-badge-radius": "8px",
      "--cover-art-aspect": "16 / 9",
      "--workspace-max-width": "80%",
    });
  });

  it("carries the chosen shape, aspect, and clamped workspace width when provided", () => {
    expect(
      themeShapeTokens({
        avatarShape: "square",
        coverAspect: "portrait",
        workspaceWidthPercent: 92,
      }),
    ).toEqual({
      "--avatar-badge-radius": "2px",
      "--cover-art-aspect": "2 / 3",
      "--workspace-max-width": "92%",
    });
    expect(
      themeShapeTokens({ avatarShape: "circle", coverAspect: "square" })[
        "--cover-art-aspect"
      ],
    ).toBe("1 / 1");
    expect(clampWorkspaceWidthPercent(30)).toBe(50);
    expect(clampWorkspaceWidthPercent(120)).toBe(100);
    expect(clampWorkspaceWidthPercent(undefined)).toBe(80);
  });
});

describe("themeFirstPaint", () => {
  it("names the scheme, the shape and the aspect, and paints one :root[data-theme] block", () => {
    const { attributes, markup } = themeFirstPaint(settings());

    expect(attributes).toBe(
      'data-theme="light" data-avatar-shape="circle" data-cover-aspect="square" data-adapt-display-light="true"',
    );
    expect(markup).toContain('<style id="theme-first-paint">');
    expect(markup.match(/:root\[data-theme\]\{/g)).toHaveLength(1);
    expect(markup).toContain("--avatar-badge-radius:50%");
    expect(markup).toContain("--cover-art-aspect:1 / 1");
    expect(markup).toContain("--workspace-max-width:80%");
    expect(markup).toContain("--text-primary:#0f172a");
    // A fixed scheme needs neither the media query nor the attribute script.
    expect(markup).not.toContain("@media");
    expect(markup).not.toContain("<script");
  });

  it("paints the dark base when the reader has never chosen a mode", () => {
    const { attributes, markup } = themeFirstPaint(
      settings({ themeMode: undefined, themePreset: undefined }),
    );

    expect(attributes).toContain('data-theme="dark"');
    expect(markup).toContain("--text-primary:#eceff4");
  });

  it('ships both schemes plus the attribute script for themeMode "system"', () => {
    // No preset, so each scheme resolves its own default and the two blocks are distinguishable.
    const { attributes, markup } = themeFirstPaint(
      settings({
        themeMode: "system",
        themePreset: undefined,
        avatarShape: "rounded",
        coverAspect: "landscape",
      }),
    );

    expect(attributes).toBe(
      'data-theme="dark" data-avatar-shape="rounded" data-cover-aspect="landscape" data-adapt-display-light="true"',
    );
    expect(markup.match(/:root\[data-theme\]\{/g)).toHaveLength(2);

    const [base, media] = markup.split("@media (prefers-color-scheme: light)");
    expect(media).toBeTruthy();
    // The dark resolution is the base, the light one lives inside the query — and both carry the shapes.
    expect(base).toContain("--text-primary:#eceff4");
    expect(media).toContain("--text-primary:#0f172a");
    expect(media).toContain("--avatar-badge-radius:8px");
    expect(base).toContain("--avatar-badge-radius:8px");
    expect(markup).toContain("<script>(function(){try{if(window.matchMedia");
    expect(markup).toContain(
      'document.documentElement.setAttribute("data-theme","light")',
    );
  });
});

describe("injectThemeFirstPaint", () => {
  it("adds the attributes to the html tag and the style block before </head>", () => {
    const html = injectThemeFirstPaint(SHELL, settings());

    expect(html.match(/<html/g)).toHaveLength(1);
    expect(html).toContain(
      '<html lang="en" data-theme="light" data-avatar-shape="circle" data-cover-aspect="square" data-adapt-display-light="true">',
    );
    expect(html.indexOf('<style id="theme-first-paint">')).toBeGreaterThan(-1);
    expect(html.indexOf('<style id="theme-first-paint">')).toBeLessThan(
      html.indexOf("</head>"),
    );
    expect(html.match(/<\/head>/g)).toHaveLength(1);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<body></body>");
  });

  it("returns a shell with no html tag or head unchanged, rather than mangling it", () => {
    const bare = `<div id="root"></div>`;

    expect(injectThemeFirstPaint(bare, settings())).toBe(bare);
  });

  it("leaves a document with no </head> alone apart from the attributes", () => {
    const headless = `<!doctype html><html lang="en"><body><div id="root"></div></body></html>`;

    const html = injectThemeFirstPaint(headless, settings());

    expect(html).toContain('data-theme="light"');
    expect(html).toContain('<body><div id="root"></div></body>');
    expect(html).not.toContain("<style");
  });
});

describe("presetCardTokens and extended preset tokens", () => {
  it("scopes self-contained surface, text, accent, and story tokens for every preset regardless of active mode", () => {
    const studioLight = THEME_PRESETS.find((p) => p.id === "default-light")!;
    const classicDark = THEME_PRESETS.find((p) => p.id === "default-dark")!;

    const lightTokens = presetCardTokens(studioLight);
    const darkTokens = presetCardTokens(classicDark);

    // Studio Light card carries its own light surface and dark text even when rendered inside a dark page
    expect(lightTokens["--bg-panel"]).toBe("#f8fafc");
    expect(lightTokens["--bg-surface-elevated"]).toBe("#ffffff");
    expect(lightTokens["--text-primary"]).toBe("#0f172a");
    expect(lightTokens["--accent-base"]).toBe("#2563eb");

    // Classic Dark card carries its own dark surface and light text even when rendered inside a light page
    expect(darkTokens["--bg-panel"]).toBe("#151923");
    expect(darkTokens["--bg-surface-elevated"]).toBe("#1c2230");
    expect(darkTokens["--text-primary"]).toBe("#eceff4");
    expect(darkTokens["--accent-base"]).toBe("#2b4b7b");

    for (const preset of THEME_PRESETS) {
      const tokens = presetCardTokens(preset);
      expect(tokens["--bg-panel"]).toMatch(/^#/);
      expect(tokens["--bg-surface-elevated"]).toMatch(/^#/);
      expect(tokens["--border-main"]).toMatch(/^#/);
      expect(tokens["--text-primary"]).toMatch(/^#/);
      expect(tokens["--text-secondary"]).toMatch(/^#/);
      expect(tokens["--accent-base"]).toMatch(/^#/);
      expect(tokens["--story-quote"]).toMatch(/^#/);
      expect(tokens["--story-emphasis"]).toMatch(/^#/);
    }
  });

  it("includes blockquote, system chat, and timeline tokens on custom palettes", () => {
    for (const id of [
      "nord-frost",
      "warm-parchment",
      "midnight-purple",
      "emerald-archive",
      "amber-hearth",
      "matcha-cream",
      "polar-mist",
      "sakura-blossom",
    ]) {
      const tokens = themeTokens({ themePreset: id }, "dark");
      expect(
        tokens["--story-blockquote-border"],
        `${id} blockquote border`,
      ).toBeTruthy();
      expect(
        tokens["--story-blockquote-bg"],
        `${id} blockquote bg`,
      ).toBeTruthy();
      expect(
        tokens["--story-blockquote-text"],
        `${id} blockquote text`,
      ).toBeTruthy();
      expect(tokens["--chat-system-bg"], `${id} chat system bg`).toBeTruthy();
      expect(
        tokens["--timeline-node-active-border"],
        `${id} timeline active border`,
      ).toBeTruthy();
    }
  });

  it("pairs Dark and Light presets in alternating columns and flips counterparts via counterpartPresetId", () => {
    expect(THEME_PRESETS).toHaveLength(10);
    for (let i = 0; i < THEME_PRESETS.length; i += 2) {
      const darkPreset = THEME_PRESETS[i];
      const lightPreset = THEME_PRESETS[i + 1];
      expect(darkPreset.mode).toBe("dark");
      expect(lightPreset.mode).toBe("light");
      expect(counterpartPresetId(darkPreset.id, "light")).toBe(lightPreset.id);
      expect(counterpartPresetId(lightPreset.id, "dark")).toBe(darkPreset.id);
      expect(counterpartPresetId(darkPreset.id, "dark")).toBe(darkPreset.id);
      expect(counterpartPresetId(lightPreset.id, "light")).toBe(lightPreset.id);
    }
  });

  it("emits data-adapt-display-light on first-frame root attributes (default true, false when disabled)", () => {
    const defaultAttrs = themeRootAttributes({ mode: "light" });
    expect(defaultAttrs["data-adapt-display-light"]).toBe("true");

    const disabledAttrs = themeRootAttributes({
      mode: "light",
      adaptDisplayHtmlLightMode: false,
    });
    expect(disabledAttrs["data-adapt-display-light"]).toBe("false");
  });
});

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-themepaint-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("theme first-paint adversarial, transition, and appearance route coverage", () => {
  it("injectThemeFirstPaint_SystemCounterpartAndClampedWidth_PreservesShellAndEscapesAttrs", () => {
    const bareShell = "<html><head></head><body>BODY_SENTINEL</body></html>";
    const systemSettings = settings({
      themeMode: "system",
      themePreset: "polar-mist",
      adaptDisplayHtmlLightMode: false,
    });

    const html = injectThemeFirstPaint(bareShell, systemSettings);

    expect(html.match(/BODY_SENTINEL/g)).toHaveLength(1);
    expect(html.match(/<\/head>/g)).toHaveLength(1);
    expect(html.match(/<html/g)).toHaveLength(1);
    expect(html).toContain(
      '<html data-theme="dark" data-avatar-shape="circle" data-cover-aspect="square" data-adapt-display-light="false">',
    );
    expect(html).toContain('data-adapt-display-light="false"');

    const [base, media] = html.split("@media (prefers-color-scheme: light)");
    expect(media).toBeTruthy();
    expect(base).toContain("--bg-app:#2e3440");
    expect(media).toContain("--bg-app:#eaf0f6");

    expect(
      injectThemeFirstPaint(bareShell, {
        ...settings(),
        workspaceWidthPercent: 49,
      }),
    ).toContain("--workspace-max-width:50%");
    expect(
      injectThemeFirstPaint(bareShell, {
        ...settings(),
        workspaceWidthPercent: 50,
      }),
    ).toContain("--workspace-max-width:50%");
    expect(
      injectThemeFirstPaint(bareShell, {
        ...settings(),
        workspaceWidthPercent: 120,
      }),
    ).toContain("--workspace-max-width:100%");
  });

  it("BUG-016: injectThemeFirstPaint preserves literal $'/$&/$` in customThemeColors without duplicating </head>/<body>", () => {
    const bareShell = "<html><head></head><body>BODY_SENTINEL</body></html>";
    const adversarialSettings = settings({
      themeMode: "system",
      themePreset: "polar-mist",
      adaptDisplayHtmlLightMode: false,
      customThemeColors: { "--note": "/* $' $& $` $$ */" },
    });

    const html = injectThemeFirstPaint(bareShell, adversarialSettings);

    expect(html.match(/BODY_SENTINEL/g)).toHaveLength(1);
    expect(html.match(/<\/head>/g)).toHaveLength(1);
    expect(html.match(/<html/g)).toHaveLength(1);
    const [base, media] = html.split("@media (prefers-color-scheme: light)");
    expect(media).toBeTruthy();
    expect(base).toContain("--note:/* $' $& $` $$ */");
    expect(media).toContain("--note:/* $' $& $` $$ */");
  });

  it("themeFirstPaint_SystemModeCounterpartAndCustomColorTransitions_MatchesEngineAndPreservesPresetSingleton", () => {
    const dir = tempDir();
    const presetsBefore = JSON.stringify(THEME_PRESETS);

    // 1. system + nord-frost -> dark base uses nord-frost, @media uses polar-mist
    saveAppSettings(dir, {
      themeMode: "system",
      themePreset: "nord-frost",
    });
    const step1 = loadAppSettings(dir);
    const html1 = injectThemeFirstPaint(SHELL, step1);
    const [base1, media1] = html1.split("@media (prefers-color-scheme: light)");
    expect(media1).toBeTruthy();
    expect(html1).toContain('data-adapt-display-light="true"');
    const step1DarkTokens = themeTokens(
      {
        themePreset: counterpartPresetId("nord-frost", "dark"),
        customThemeColors: step1.customThemeColors,
      },
      "dark",
    );
    const step1LightTokens = themeTokens(
      {
        themePreset: counterpartPresetId("nord-frost", "light"),
        customThemeColors: step1.customThemeColors,
      },
      "light",
    );
    expect(base1).toContain(`--bg-app:${step1DarkTokens["--bg-app"]}`);
    expect(base1).toContain("--bg-app:#2e3440");
    expect(media1).toContain(`--bg-app:${step1LightTokens["--bg-app"]}`);
    expect(media1).toContain("--bg-app:#eaf0f6");

    // 2. system + warm-parchment + adaptDisplayHtmlLightMode:false + custom --accent-base
    saveAppSettings(dir, {
      themeMode: "system",
      themePreset: "warm-parchment",
      adaptDisplayHtmlLightMode: false,
      customThemeColors: { "--accent-base": "#123456" },
    });
    const step2 = loadAppSettings(dir);
    const html2 = injectThemeFirstPaint(SHELL, step2);
    const [base2, media2] = html2.split("@media (prefers-color-scheme: light)");
    expect(media2).toBeTruthy();
    expect(html2).toContain('data-adapt-display-light="false"');
    const step2DarkTokens = themeTokens(
      {
        themePreset: counterpartPresetId("warm-parchment", "dark"),
        customThemeColors: step2.customThemeColors,
      },
      "dark",
    );
    const step2LightTokens = themeTokens(
      {
        themePreset: counterpartPresetId("warm-parchment", "light"),
        customThemeColors: step2.customThemeColors,
      },
      "light",
    );
    expect(base2).toContain(`--bg-app:${step2DarkTokens["--bg-app"]}`);
    expect(base2).toContain("--bg-app:#13110e");
    expect(base2).toContain("--accent-base:#123456");
    expect(media2).toContain(`--bg-app:${step2LightTokens["--bg-app"]}`);
    expect(media2).toContain("--bg-app:#ede3d5");
    expect(media2).toContain("--accent-base:#123456");

    // 3. system + nonexistent-preset -> falls back to default-dark base & default-light @media
    saveAppSettings(dir, {
      themeMode: "system",
      themePreset: "nonexistent-preset",
    });
    const step3 = loadAppSettings(dir);
    const html3 = injectThemeFirstPaint(SHELL, step3);
    const [base3, media3] = html3.split("@media (prefers-color-scheme: light)");
    expect(media3).toBeTruthy();
    const step3DarkTokens = themeTokens(
      {
        themePreset: "default-dark",
        customThemeColors: step3.customThemeColors,
      },
      "dark",
    );
    const step3LightTokens = themeTokens(
      {
        themePreset: "default-light",
        customThemeColors: step3.customThemeColors,
      },
      "light",
    );
    expect(base3).toContain(
      `--text-primary:${step3DarkTokens["--text-primary"]}`,
    );
    expect(base3).toContain("--text-primary:#eceff4");
    expect(base3).toContain(`--story-quote:${step3DarkTokens["--story-quote"]}`);
    expect(media3).toContain(
      `--text-primary:${step3LightTokens["--text-primary"]}`,
    );
    expect(media3).toContain("--text-primary:#0f172a");
    expect(media3).toContain("--bg-app:#eef2f6");

    // 4. light + sakura-blossom -> single :root[data-theme] block, no @media, no <script>
    saveAppSettings(dir, {
      themeMode: "light",
      themePreset: "sakura-blossom",
    });
    const step4 = loadAppSettings(dir);
    const html4 = injectThemeFirstPaint(SHELL, step4);
    expect(html4).toContain('data-theme="light"');
    expect(html4.match(/:root\[data-theme\]\{/g)).toHaveLength(1);
    expect(html4).not.toContain("@media");
    expect(html4).not.toContain("<script");
    expect(html4).toContain("--bg-app:#f5e8ee");
    expect(html4).toContain("--text-primary:#2a1220");

    expect(JSON.stringify(THEME_PRESETS)).toBe(presetsBefore);
  });

  it("appearanceRoutes_LegacyLoadToggleRejectReloadAndFirstPaint_RetainsCustomColorsAndLightAdaptFlag", async () => {
    const dir = tempDir();
    const settingsPath = join(dir, "user-settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({
        schemaVersion: 1,
        themeMode: "dark",
        themePreset: "default-dark",
        customThemeColors: { "--accent-base": "#336699" },
      }),
      "utf8",
    );

    const app = Fastify();
    try {
      await app.register(settingsRoutes, { settingsDir: dir });

      const getRes = await app.inject({
        method: "GET",
        url: "/api/settings/appearance",
      });
      expect(getRes.statusCode).toBe(200);
      const initial = getRes.json() as {
        adaptDisplayHtmlLightMode?: boolean;
        customThemeColors?: Record<string, string>;
      };
      expect(initial.adaptDisplayHtmlLightMode).toBe(true);
      expect(initial.customThemeColors).toEqual({ "--accent-base": "#336699" });

      const putRes = await app.inject({
        method: "PUT",
        url: "/api/settings/appearance",
        payload: {
          adaptDisplayHtmlLightMode: false,
          workspaceWidthPercent: 92,
          themeMode: "system",
          themePreset: "nord-frost",
        },
      });
      expect(putRes.statusCode).toBe(200);
      const updated = putRes.json() as {
        adaptDisplayHtmlLightMode?: boolean;
        workspaceWidthPercent?: number;
        themeMode?: string;
        themePreset?: string;
        customThemeColors?: Record<string, string>;
      };
      expect(updated.adaptDisplayHtmlLightMode).toBe(false);
      expect(updated.workspaceWidthPercent).toBe(92);
      expect(updated.themeMode).toBe("system");
      expect(updated.themePreset).toBe("nord-frost");
      expect(updated.customThemeColors).toEqual({ "--accent-base": "#336699" });

      const rawBeforeInvalid = readFileSync(settingsPath);

      const invalidAdaptRes = await app.inject({
        method: "PUT",
        url: "/api/settings/appearance",
        payload: { adaptDisplayHtmlLightMode: "false" },
      });
      expect(invalidAdaptRes.statusCode).toBe(400);
      expect(readFileSync(settingsPath).equals(rawBeforeInvalid)).toBe(true);

      const invalidWidthRes = await app.inject({
        method: "PUT",
        url: "/api/settings/appearance",
        payload: { workspaceWidthPercent: 49 },
      });
      expect(invalidWidthRes.statusCode).toBe(400);
      expect(readFileSync(settingsPath).equals(rawBeforeInvalid)).toBe(true);
    } finally {
      await app.close();
    }

    const reloadedApp = Fastify();
    try {
      await reloadedApp.register(settingsRoutes, { settingsDir: dir });

      const putLightRes = await reloadedApp.inject({
        method: "PUT",
        url: "/api/settings/appearance",
        payload: { themeMode: "light" },
      });
      expect(putLightRes.statusCode).toBe(200);
    } finally {
      await reloadedApp.close();
    }

    const reloaded = loadAppSettings(dir);
    expect(reloaded.adaptDisplayHtmlLightMode).toBe(false);
    expect(reloaded.workspaceWidthPercent).toBe(92);
    expect(reloaded.customThemeColors?.["--accent-base"]).toBe("#336699");
    expect(reloaded.themeMode).toBe("light");

    const html = injectThemeFirstPaint(SHELL, reloaded);
    expect(html).toContain('data-adapt-display-light="false"');
    expect(html).toContain("--workspace-max-width:92%");
    expect(html).toContain('data-theme="light"');
    expect(html).toContain("--accent-base:#336699");
  });
});
