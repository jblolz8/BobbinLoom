import { describe, expect, it } from "vitest";
import {
  adaptForegroundForLightSurface,
  compositeOver,
  compositeRgb,
  contrastRatio,
  hexToHsl,
  hexToRgba,
  hslToHex,
  isDarkColor,
  parseCssColor,
  relativeLuminance,
  relativeLuminanceRgb,
} from "../src/engine/colorContrast";
import { THEME_PRESETS, presetCardTokens } from "../src/engine/theme";

describe("colorContrast (pure leaf color & WCAG utilities)", () => {
  it("parses hex, rgb/rgba, hsl/hsla, transparent, and CSS named colors", () => {
    expect(parseCssColor("#f0a")).toEqual({ r: 255, g: 0, b: 170, a: 1 });
    expect(parseCssColor("#ff00aa80")?.a).toBeCloseTo(128 / 255, 3);
    expect(parseCssColor("rgb(10, 20, 30)")).toEqual({
      r: 10,
      g: 20,
      b: 30,
      a: 1,
    });
    expect(parseCssColor("rgba(24, 24, 37, 0.8)")).toEqual({
      r: 24,
      g: 24,
      b: 37,
      a: 0.8,
    });
    expect(parseCssColor("rgb(255 128 0 / 50%)")).toEqual({
      r: 255,
      g: 128,
      b: 0,
      a: 0.5,
    });
    expect(parseCssColor("hsl(0, 100%, 50%)")).toEqual({
      r: 255,
      g: 0,
      b: 0,
      a: 1,
    });
    expect(parseCssColor("pink")).toEqual({ r: 255, g: 192, b: 203, a: 1 });
    expect(parseCssColor("cyan")).toEqual({ r: 0, g: 255, b: 255, a: 1 });
    expect(parseCssColor("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor("var(--story-quote)")).toBeNull();
    expect(parseCssColor("inherit")).toBeNull();
  });

  it("composites translucent colors accurately over light backdrops", () => {
    // Menu Master outer <details>: rgba(20,20,30,0.4) over #ffffff -> light/mid slate (not dark card)
    const menuMasterDetails = compositeOver(
      parseCssColor("rgba(20, 20, 30, 0.4)")!,
      "#ffffff",
    );
    expect(isDarkColor(menuMasterDetails, 0.22)).toBe(false);

    // Relationship Bars card: rgba(24,24,37,0.8) over #ffffff -> dark card
    const relBarCard = compositeOver(
      parseCssColor("rgba(24, 24, 37, 0.8)")!,
      "#ffffff",
    );
    expect(isDarkColor(relBarCard, 0.22)).toBe(true);
  });

  it("maintains hexToRgba / hexToHsl / hslToHex round-trip behavior", () => {
    expect(hexToRgba("#3b82f6", 0.5)).toBe("rgba(59, 130, 246, 0.5)");
    expect(hexToRgba("invalid", 0.2)).toBe("rgba(148, 163, 184, 0.2)");
    const hsl = hexToHsl("#2563eb");
    expect(hsl.h).toBeGreaterThanOrEqual(215);
    expect(hsl.h).toBeLessThanOrEqual(225);
    expect(hslToHex(0, 100, 50)).toBe("#ff0000");
  });

  it("recalibrates dark-first ST pastel colors to >= 4.5:1 on light surfaces while keeping readable inks unchanged", () => {
    const pastels = [
      "pink",
      "yellow",
      "cyan",
      "gold",
      "violet",
      "salmon",
      "orchid",
      "plum",
      "#f9e2af",
      "#94e2d5",
      "#cba6f7",
      "#fab387",
    ];
    for (const fg of pastels) {
      const adapted = adaptForegroundForLightSurface(fg, "#ffffff", 4.5);
      expect(adapted, `${fg} should be adapted`).not.toBeNull();
      expect(
        contrastRatio(adapted!, "#ffffff"),
        `${fg} -> ${adapted} contrast`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Already readable dark ink returns null (unchanged)
    expect(adaptForegroundForLightSurface("#1e293b", "#ffffff", 4.5)).toBeNull();
    expect(adaptForegroundForLightSurface("inherit", "#ffffff", 4.5)).toBeNull();
  });

  it("computes WCAG 2.1 luminance and validates all 10 shipped Theme Presets have legible core story contrast", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBe(1);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);

    for (const preset of THEME_PRESETS) {
      const tokens = presetCardTokens(preset);
      const surfaceBg = tokens["--bg-surface-elevated"];
      const primaryText = tokens["--text-primary"];
      const quoteColor = tokens["--story-quote"];
      const emphasisColor = tokens["--story-emphasis"];

      expect(
        contrastRatio(primaryText, surfaceBg),
        `${preset.id} primary text vs surface`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(quoteColor, surfaceBg),
        `${preset.id} --story-quote vs surface`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        contrastRatio(emphasisColor, surfaceBg),
        `${preset.id} --story-emphasis vs surface`,
      ).toBeGreaterThanOrEqual(3.5);
    }
  });

  it("parseCssColor_BoundaryAndMalformedInputs_ClampsValidAndRejectsInvalid", () => {
    // Valid boundary coercions
    expect(parseCssColor("rgb(100%, 50%, 0%)")).toEqual({
      r: 255,
      g: 128,
      b: 0,
      a: 1,
    });
    expect(parseCssColor("rgba(300, -25, 128, 1.5)")).toEqual({
      r: 255,
      g: 0,
      b: 128,
      a: 1,
    });
    expect(parseCssColor("rgba(255, 0, 0, -0.25)")).toEqual({
      r: 255,
      g: 0,
      b: 0,
      a: 0,
    });
    expect(parseCssColor("hsl(-60deg, 150%, 50%)")).toEqual({
      r: 255,
      g: 0,
      b: 255,
      a: 1,
    });
    expect(parseCssColor("hsl(720, 100%, 50%)")).toEqual({
      r: 255,
      g: 0,
      b: 0,
      a: 1,
    });

    // Invalid / malformed inputs must all return null
    const malformedInputs = [
      "",
      "#12",
      "#12345",
      "#zzzzzz",
      "rgb(NaN, 0, 0)",
      "rgb(Infinity, 0, 0)",
    ];
    for (const input of malformedInputs) {
      expect(
        parseCssColor(input),
        `Malformed input ${JSON.stringify(input)} should return null`,
      ).toBeNull();
    }
  });

  it("BUG-013: parseCssColor rejects empty-unit/empty-slot rgb/rgba/hsl channels as null", () => {
    const emptySlotAndUnitMalformedInputs = [
      "hsl(deg, %, %)",
      "rgb(%, %, %)",
      "rgba(255, 0, 0, %)",
      "rgba(, 255, 0, 0.5)",
      "rgba(        , 255, 0, 0.8)",
    ];
    for (const input of emptySlotAndUnitMalformedInputs) {
      expect(
        parseCssColor(input),
        `Malformed input ${JSON.stringify(input)} should return null`,
      ).toBeNull();
    }
  });

  it("adaptForegroundForLightSurface_ZeroAlphaAchromaticAndTranslucentSurfaces_BehavesDeterministically", () => {
    // Zero-alpha foregrounds are invisible and must not be adapted
    const zeroAlphaInputs = [
      "transparent",
      "rgba(255, 255, 0, 0)",
      "#00000000",
      "hsla(60, 100%, 50%, 0)",
    ];
    for (const fg of zeroAlphaInputs) {
      expect(
        adaptForegroundForLightSurface(fg, "#ffffff", 4.5),
        `Zero-alpha input ${fg} should return null`,
      ).toBeNull();
    }

    // Achromatic light foregrounds stay neutral (r === g === b) and reach >= 4.5:1
    const achromaticInputs = [
      "#ffffff",
      "rgb(220, 220, 220)",
      "hsl(0, 0%, 85%)",
    ];
    for (const fg of achromaticInputs) {
      const adapted = adaptForegroundForLightSurface(fg, "#ffffff", 4.5);
      expect(adapted, `Achromatic ${fg} should be adapted`).not.toBeNull();
      const parsed = parseCssColor(adapted!);
      expect(parsed, `Adapted ${adapted} should be parseable`).not.toBeNull();
      expect(parsed!.r).toBe(parsed!.g);
      expect(parsed!.g).toBe(parsed!.b);
      expect(
        contrastRatio(adapted!, "#ffffff"),
        `Achromatic ${fg} -> ${adapted} contrast`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Translucent reachable foreground preserves alpha and meets composited contrast >= 4.5:1
    const translucentReachable = adaptForegroundForLightSurface(
      "rgba(255, 192, 203, 0.85)",
      "#ffffff",
      4.5,
    );
    expect(translucentReachable).not.toBeNull();
    expect(translucentReachable!).toMatch(/^rgba\(\d+, \d+, \d+, 0\.85\)$/);
    const compositedReachable = compositeOver(
      parseCssColor(translucentReachable!)!,
      "#ffffff",
    );
    expect(contrastRatio(compositedReachable, "#ffffff")).toBeGreaterThanOrEqual(
      4.5,
    );

    // Translucent unreachable foreground clamps cleanly to black with original alpha
    expect(
      adaptForegroundForLightSurface("rgba(255, 255, 0, 0.15)", "#ffffff", 4.5),
    ).toBe("rgba(0, 0, 0, 0.15)");

    // Translucent and fallback surfaceBgHex values resolve against composited-over-white backdrop
    const surfaceCases = [
      "rgba(0, 0, 0, 0.1)",
      "rgba(248, 250, 252, 0.85)",
      "transparent",
      "not-a-color",
    ];
    for (const bg of surfaceCases) {
      const adapted = adaptForegroundForLightSurface("yellow", bg, 4.5);
      expect(adapted, `yellow on ${bg} should be adapted`).not.toBeNull();
      const parsedBg = parseCssColor(bg);
      const backdrop = parsedBg
        ? compositeOver(parsedBg, "#ffffff")
        : "#ffffff";
      expect(
        contrastRatio(adapted!, backdrop),
        `yellow -> ${adapted} vs backdrop ${backdrop} (from ${bg})`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("ColorContrast_All148NamedColorsAndSeededHslMatrix_MaintainsMonotonicityAndIdempotence", () => {
    const lightPresets = THEME_PRESETS.filter((p) => p.mode === "light");
    const darkPresets = THEME_PRESETS.filter((p) => p.mode === "dark");
    expect(lightPresets).toHaveLength(5);
    expect(darkPresets).toHaveLength(5);

    for (const preset of darkPresets) {
      const elevated = presetCardTokens(preset)["--bg-surface-elevated"];
      expect(
        isDarkColor(elevated),
        `Dark preset ${preset.id} elevated surface ${elevated}`,
      ).toBe(true);
    }
    for (const preset of lightPresets) {
      const elevated = presetCardTokens(preset)["--bg-surface-elevated"];
      expect(
        isDarkColor(elevated),
        `Light preset ${preset.id} elevated surface ${elevated}`,
      ).toBe(false);
    }

    const lightSurfaces = lightPresets.flatMap((preset) => {
      const tokens = presetCardTokens(preset);
      return [tokens["--chat-ai-bg"], tokens["--chat-user-bg"]];
    });
    expect(lightSurfaces).toHaveLength(10);

    // All 148 standard CSS Color Level 4 named colors
    const cssNamedColors = [
      "aliceblue",
      "antiquewhite",
      "aqua",
      "aquamarine",
      "azure",
      "beige",
      "bisque",
      "black",
      "blanchedalmond",
      "blue",
      "blueviolet",
      "brown",
      "burlywood",
      "cadetblue",
      "chartreuse",
      "chocolate",
      "coral",
      "cornflowerblue",
      "cornsilk",
      "crimson",
      "cyan",
      "darkblue",
      "darkcyan",
      "darkgoldenrod",
      "darkgray",
      "darkgreen",
      "darkgrey",
      "darkkhaki",
      "darkmagenta",
      "darkolivegreen",
      "darkorange",
      "darkorchid",
      "darkred",
      "darksalmon",
      "darkseagreen",
      "darkslateblue",
      "darkslategray",
      "darkslategrey",
      "darkturquoise",
      "darkviolet",
      "deeppink",
      "deepskyblue",
      "dimgray",
      "dimgrey",
      "dodgerblue",
      "firebrick",
      "floralwhite",
      "forestgreen",
      "fuchsia",
      "gainsboro",
      "ghostwhite",
      "gold",
      "goldenrod",
      "gray",
      "green",
      "greenyellow",
      "grey",
      "honeydew",
      "hotpink",
      "indianred",
      "indigo",
      "ivory",
      "khaki",
      "lavender",
      "lavenderblush",
      "lawngreen",
      "lemonchiffon",
      "lightblue",
      "lightcoral",
      "lightcyan",
      "lightgoldenrodyellow",
      "lightgray",
      "lightgreen",
      "lightgrey",
      "lightpink",
      "lightsalmon",
      "lightseagreen",
      "lightskyblue",
      "lightslategray",
      "lightslategrey",
      "lightsteelblue",
      "lightyellow",
      "lime",
      "limegreen",
      "linen",
      "magenta",
      "maroon",
      "mediumaquamarine",
      "mediumblue",
      "mediumorchid",
      "mediumpurple",
      "mediumseagreen",
      "mediumslateblue",
      "mediumspringgreen",
      "mediumturquoise",
      "mediumvioletred",
      "midnightblue",
      "mintcream",
      "mistyrose",
      "moccasin",
      "navajowhite",
      "navy",
      "oldlace",
      "olive",
      "olivedrab",
      "orange",
      "orangered",
      "orchid",
      "palegoldenrod",
      "palegreen",
      "paleturquoise",
      "palevioletred",
      "papayawhip",
      "peachpuff",
      "peru",
      "pink",
      "plum",
      "powderblue",
      "purple",
      "rebeccapurple",
      "red",
      "rosybrown",
      "royalblue",
      "saddlebrown",
      "salmon",
      "sandybrown",
      "seagreen",
      "seashell",
      "sienna",
      "silver",
      "skyblue",
      "slateblue",
      "slategray",
      "slategrey",
      "snow",
      "springgreen",
      "steelblue",
      "tan",
      "teal",
      "thistle",
      "tomato",
      "turquoise",
      "violet",
      "wheat",
      "white",
      "whitesmoke",
      "yellow",
      "yellowgreen",
    ];
    expect(cssNamedColors).toHaveLength(148);

    for (const name of cssNamedColors) {
      for (const bg of lightSurfaces) {
        const adapted = adaptForegroundForLightSurface(name, bg, 4.5);
        if (adapted !== null) {
          expect(
            contrastRatio(adapted, bg),
            `${name} on ${bg} -> ${adapted}`,
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            adaptForegroundForLightSurface(adapted, bg, 4.5),
            `Second pass for ${name} on ${bg} -> ${adapted}`,
          ).toBeNull();
        }
      }
    }

    // 400 mulberry32(1337) seeded (h, s, l, a) samples + explicit boundary alpha a = 0.5504
    const rng = mulberry32(1337);
    const matrixCases: Array<{ color: string; bg: string; isOpaque: boolean }> =
      [];

    for (let i = 0; i < 400; i++) {
      const h = Math.floor(rng() * 360);
      const s = Math.floor(rng() * 101);
      const l = Math.floor(rng() * 101);
      const alphaRoll = rng();
      const bg = lightSurfaces[i % lightSurfaces.length];

      if (i % 2 === 0) {
        matrixCases.push({
          color: `hsl(${h}, ${s}%, ${l}%)`,
          bg,
          isOpaque: true,
        });
      } else {
        const a = Math.round((0.1 + alphaRoll * 0.8999) * 10000) / 10000;
        matrixCases.push({
          color: `hsla(${h}, ${s}%, ${l}%, ${a})`,
          bg,
          isOpaque: false,
        });
      }
    }

    const boundaryAlphaCases: Array<{
      color: string;
      bg: string;
      isOpaque: boolean;
    }> = [
      { color: "rgba(255, 255, 0, 0.5504)", bg: "#ffffff", isOpaque: false },
      { color: "rgba(255, 255, 153, 0.5504)", bg: "#ffffff", isOpaque: false },
      { color: "rgba(255, 192, 203, 0.5504)", bg: "#ffffff", isOpaque: false },
      { color: "hsla(60, 100%, 80%, 0.5504)", bg: "#ffffff", isOpaque: false },
      { color: "hsla(350, 100%, 88%, 0.5504)", bg: "#ffffff", isOpaque: false },
    ];
    matrixCases.push(...boundaryAlphaCases);

    for (const { color, bg, isOpaque } of matrixCases) {
      const step1 = adaptForegroundForLightSurface(color, bg, 4.5);

      if (isOpaque) {
        const adapted3 = adaptForegroundForLightSurface(color, bg, 3.0);
        const adapted7 = adaptForegroundForLightSurface(color, bg, 7.0);
        if (adapted3 !== null || step1 !== null || adapted7 !== null) {
          const lum3 = relativeLuminance(adapted3 ?? color);
          const lum45 = relativeLuminance(step1 ?? color);
          const lum7 = relativeLuminance(adapted7 ?? color);
          expect(
            lum7,
            `Monotonicity lum(7.0) <= lum(4.5) for ${color} on ${bg}`,
          ).toBeLessThanOrEqual(lum45);
          expect(
            lum45,
            `Monotonicity lum(4.5) <= lum(3.0) for ${color} on ${bg}`,
          ).toBeLessThanOrEqual(lum3);
        }
      }

      if (isOpaque && step1 !== null && !isUnreachableBlack(step1, bg, 4.5)) {
        expect(
          adaptForegroundForLightSurface(step1, bg, 4.5),
          `Idempotency failed for ${color} on ${bg} -> ${step1}`,
        ).toBeNull();
      }
    }
  });

  it("BUG-014: adaptForegroundForLightSurface quantizes alpha before binary search for translucent pass-2 idempotency", () => {
    const translucentCases = [
      { color: "hsla(27, 2%, 74%, 0.8514)", bg: "#f3dce6" },
      { color: "rgba(255, 255, 0, 0.5504)", bg: "#ffffff" },
      { color: "rgba(255, 255, 153, 0.5504)", bg: "#ffffff" },
      { color: "rgba(255, 192, 203, 0.5504)", bg: "#ffffff" },
      { color: "hsla(60, 100%, 80%, 0.5504)", bg: "#ffffff" },
      { color: "hsla(350, 100%, 88%, 0.5504)", bg: "#ffffff" },
    ];
    for (const { color, bg } of translucentCases) {
      const step1 = adaptForegroundForLightSurface(color, bg, 4.5);
      expect(step1, `${color} on ${bg} should adapt`).not.toBeNull();
      if (step1 !== null && !isUnreachableBlack(step1, bg, 4.5)) {
        expect(
          adaptForegroundForLightSurface(step1, bg, 4.5),
          `Idempotency failed for ${color} on ${bg} -> ${step1}`,
        ).toBeNull();
      }
    }
  });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isUnreachableBlack(
  adaptedColor: string,
  surfaceBgHex: string,
  minRatio: number,
): boolean {
  const fg = parseCssColor(adaptedColor);
  const bg = parseCssColor(surfaceBgHex);
  if (!fg || !bg) return false;
  if (fg.r !== 0 || fg.g !== 0 || fg.b !== 0) return false;

  const effectiveBg =
    bg.a < 1
      ? compositeRgb(bg, { r: 255, g: 255, b: 255 })
      : { r: bg.r, g: bg.g, b: bg.b };
  const compositedBlack = compositeRgb(fg, effectiveBg);
  const fgLum = relativeLuminanceRgb(
    compositedBlack.r,
    compositedBlack.g,
    compositedBlack.b,
  );
  const bgLum = relativeLuminanceRgb(effectiveBg.r, effectiveBg.g, effectiveBg.b);
  const blackRatio =
    (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
  return blackRatio < minRatio;
}
