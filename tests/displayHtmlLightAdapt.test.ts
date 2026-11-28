import { describe, expect, it } from "vitest";
import { adaptDisplayHtmlForLightMode } from "../src/client/utils/displayHtmlLightAdapt";
import { contrastRatio } from "../src/engine/colorContrast";
import { THEME_PRESETS, presetCardTokens } from "../src/engine/theme";

describe("displayHtmlLightAdapt (Smart Light-Mode Adaptation)", () => {
  it("darkens FF5 Measured Dialogue pink foreground and removes harsh #000 text-shadow on light bubbles", () => {
    const input =
      '<p><span style="color:pink;font-weight:bold;letter-spacing:0.8px;text-shadow:0 0 3px #000, 1px 1px 2px #000;"><span class="quote-text">"Well. Look at that."</span></span></p>';

    const adapted = adaptDisplayHtmlForLightMode(input, {
      surfaceBgHex: "#ffffff",
    });

    expect(adapted).not.toContain("text-shadow");
    expect(adapted).not.toContain("#000");
    expect(adapted).toContain("font-weight:bold");
    expect(adapted).toContain("letter-spacing:0.8px");
    const colorMatch = /color:(#[0-9a-f]{6})/i.exec(adapted);
    expect(colorMatch).not.toBeNull();
    expect(contrastRatio(colorMatch![1], "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("softens colored Shout glows instead of leaving neon yellow blurs", () => {
    const input =
      '<span style="color:yellow;font-size:1.15em;font-weight:900;text-shadow:0 0 6px yellow;">"WAIT!"</span>';

    const adapted = adaptDisplayHtmlForLightMode(input, {
      surfaceBgHex: "#fcf9f4",
    });

    const colorMatch = /color:(#[0-9a-f]{6})/i.exec(adapted);
    expect(colorMatch).not.toBeNull();
    expect(contrastRatio(colorMatch![1], "#fcf9f4")).toBeGreaterThanOrEqual(4.5);
    expect(adapted).toContain("text-shadow:0 0 6px rgba(");
  });

  it("spares self-painted dark HUD cards (FF5 Relationship Bars and Menu Master summary)", () => {
    const relBarHtml =
      '<div style="background:rgba(24,24,37,0.8);border:1px solid #45475a;">' +
      '<div style="color:#cdd6f4;">Mira ⟷ Player</div>' +
      '<span style="color:#a6e3a1;text-shadow:1px 1px 2px #000;">BOND: +10</span>' +
      "</div>";

    const adaptedBar = adaptDisplayHtmlForLightMode(relBarHtml, {
      surfaceBgHex: "#ffffff",
    });

    // Inside opaque dark card: light foreground and dark shadow stay completely untouched
    expect(adaptedBar).toContain("color:#cdd6f4");
    expect(adaptedBar).toContain("color:#a6e3a1");
    expect(adaptedBar).toContain("text-shadow:1px 1px 2px #000");

    const menuMasterHtml =
      '<details style="background:rgba(20,20,30,0.4);border-radius:6px;">' +
      '<summary style="background:linear-gradient(90deg, #313244, #1e1e2e);color:#cdd6f4;">INTERNAL STATES</summary>' +
      '<b style="color:#f9e2af;">Quest Log</b>' +
      "</details>";

    const adaptedMenu = adaptDisplayHtmlForLightMode(menuMasterHtml, {
      surfaceBgHex: "#ffffff",
    });

    // Dark gradient summary stays untouched
    expect(adaptedMenu).toContain("color:#cdd6f4");
    // Translucent outer <details> body is NOT a dark card, so #f9e2af highlight gets adapted
    expect(adaptedMenu).not.toContain("color:#f9e2af");
  });

  it("adapts legacy <font color=...> tags outside dark cards and leaves HTML comments intact", () => {
    const input =
      '<!-- GFX_START --><font color="cyan">"System online."</font>';
    const adapted = adaptDisplayHtmlForLightMode(input, {
      surfaceBgHex: "#ffffff",
    });
    expect(adapted).toContain("<!-- GFX_START -->");
    const colorMatch = /color="(#[0-9a-f]{6})"/i.exec(adapted);
    expect(colorMatch).not.toBeNull();
    expect(contrastRatio(colorMatch![1], "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("adaptDisplayHtmlForLightMode_IdentifierMaskingAttributeIsolationAndDollarTraps_PreservesNonStyleText", () => {
    expect(adaptDisplayHtmlForLightMode("", { surfaceBgHex: "#ffffff" })).toBe(
      "",
    );
    expect(
      adaptDisplayHtmlForLightMode("plain text without tags", {
        surfaceBgHex: "#ffffff",
      }),
    ).toBe("plain text without tags");

    // 1. Identifier masking: URLs with dark/black segments, custom properties, and CSS vars
    const maskedHtml =
      '<div style="background:url(/themes/dark(1)/black.png);--card-black:#000;">' +
      '<span style="color:pink">url-dark-child</span>' +
      "</div>" +
      '<div style="background:url(/black-card.png);background-color:var(--card-black);">' +
      '<span style="color:var(--card-black);text-shadow:0 0 6px var(--glow-gold);">var-glow</span>' +
      '<span style="color:yellow">url-black-child</span>' +
      "</div>" +
      '<div style="background:rgba(var(--r), 255, 0, 0.8);">' +
      '<span style="color:rgba(var(--r), 255, 0, 0.8);text-shadow:0 0 6px rgba(var(--r), 255, 0, 0.8);">dynamic-rgba</span>' +
      '<span style="color:pink">rgba-var-child</span>' +
      "</div>";

    const adaptedMasked = adaptDisplayHtmlForLightMode(maskedHtml, {
      surfaceBgHex: "#ffffff",
    });

    expect(adaptedMasked).toContain("background:url(/themes/dark(1)/black.png)");
    expect(adaptedMasked).toContain("--card-black:#000");
    expect(adaptedMasked).toContain("background:url(/black-card.png)");
    expect(adaptedMasked).toContain("background-color:var(--card-black)");
    expect(adaptedMasked).toContain("color:var(--card-black)");
    expect(adaptedMasked).toContain("text-shadow:0 0 6px var(--glow-gold)");
    expect(adaptedMasked).toContain(
      "background:rgba(var(--r), 255, 0, 0.8)",
    );
    expect(adaptedMasked).toContain("color:rgba(var(--r), 255, 0, 0.8)");
    expect(adaptedMasked).toContain(
      "text-shadow:0 0 6px rgba(var(--r), 255, 0, 0.8)",
    );

    for (const label of ["url-dark-child", "url-black-child"]) {
      const adaptedColor = extractSpanColor(adaptedMasked, label);
      expect(adaptedColor).not.toBe("pink");
      expect(adaptedColor).not.toBe("yellow");
      expect(contrastRatio(adaptedColor, "#ffffff")).toBeGreaterThanOrEqual(
        4.5,
      );
    }

    // 2. Sibling attribute isolation and `$` replacement-pattern traps on the same tag
    const trapHtml =
      '<span data-style="color:pink" ' +
      'data-raw="color:pink;text-shadow:0 0 3px #000" ' +
      'data-color="yellow" ' +
      'title="style=\'color:yellow\'" ' +
      'data-template="$1 $& $\' $` $$" ' +
      'style="color:pink;text-shadow:0 0 3px #000">$1 $& $\' $` $$</span>';

    const adaptedTrap = adaptDisplayHtmlForLightMode(trapHtml, {
      surfaceBgHex: "#ffffff",
    });

    expect(adaptedTrap).toContain('data-style="color:pink"');
    expect(adaptedTrap).toContain(
      'data-raw="color:pink;text-shadow:0 0 3px #000"',
    );
    expect(adaptedTrap).toContain('data-color="yellow"');
    expect(adaptedTrap).toContain('title="style=\'color:yellow\'"');
    expect(adaptedTrap).toContain('data-template="$1 $& $\' $` $$"');
    expect(adaptedTrap).toContain('>$1 $& $\' $` $$</span>');

    const realStyleMatch = /(?:^|\s)style="([^"]*)"/.exec(adaptedTrap);
    expect(realStyleMatch).not.toBeNull();
    expect(realStyleMatch![1]).not.toContain("text-shadow");
    expect(realStyleMatch![1]).not.toContain("#000");
    const realColorMatch = /color:(#[0-9a-f]{6})/i.exec(realStyleMatch![1]);
    expect(realColorMatch).not.toBeNull();
    expect(contrastRatio(realColorMatch![1], "#ffffff")).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it("BUG-013: rgba(var(--r), ...) masks var() cleanly without misclassifying as a dark card", () => {
    const html =
      '<div style="background:rgba(var(--r), 255, 0, 0.8);">' +
      '<span style="color:pink">rgba-var-child</span>' +
      "</div>";
    const adapted = adaptDisplayHtmlForLightMode(html, {
      surfaceBgHex: "#ffffff",
    });
    const adaptedColor = extractSpanColor(adapted, "rgba-var-child");
    expect(adaptedColor).not.toBe("pink");
    expect(contrastRatio(adaptedColor, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("adaptDisplayHtmlForLightMode_NestedSurfaceStackVoidTagsAndUnclosedRecovery_PreservesLightDarkBoundaries", () => {
    const surfaceBgHex = "#fcf9f4";
    const html =
      '<span style="color:pink">lead</span>' +
      '<div style="background:linear-gradient(90deg, #313244, #1e1e2e);">' +
      '<span style="color:#cdd6f4">dark-title</span>' +
      '<div style="background:transparent"><span style="color:#f9e2af">transparent-child</span></div>' +
      '<section style="background:#ffffff"><b><i>' +
      '<span style="color:yellow">light-inset</span>' +
      '<hr style="background:#111"/><img alt="x" style="background:#000"><br>' +
      '<span style="color:pink">after-void</span>' +
      "</section>" +
      '<span style="color:#a6e3a1">back-in-dark</span><u>' +
      "</div>" +
      "</div></article>" +
      '<div style="background:rgba(20,20,30,0.4)">' +
      '<span style="color:#f9e2af">mid-light</span>' +
      '<div style="background:rgba(20,20,30,0.7)"><span style="color:#f9e2af">crossed-dark</span></div>' +
      '<span style="color:#f9e2af">after-inner</span>' +
      "</div>" +
      '<span style="color:cyan">tail</span>';

    const adapted = adaptDisplayHtmlForLightMode(html, { surfaceBgHex });

    // 1. Root lead adapted against #fcf9f4
    const leadColor = extractSpanColor(adapted, "lead");
    expect(leadColor).not.toBe("pink");
    expect(contrastRatio(leadColor, surfaceBgHex)).toBeGreaterThanOrEqual(4.5);

    // 2. Inside dark gradient HUD: dark-title & transparent-child preserved
    expect(adapted).toContain('<span style="color:#cdd6f4">dark-title</span>');
    expect(adapted).toContain(
      '<span style="color:#f9e2af">transparent-child</span>',
    );

    // Light inset adapted against #ffffff; void tags do not push dark stack frames
    const insetColor = extractSpanColor(adapted, "light-inset");
    expect(insetColor).not.toBe("yellow");
    expect(contrastRatio(insetColor, "#ffffff")).toBeGreaterThanOrEqual(4.5);

    const afterVoidColor = extractSpanColor(adapted, "after-void");
    expect(afterVoidColor).not.toBe("pink");
    expect(contrastRatio(afterVoidColor, "#ffffff")).toBeGreaterThanOrEqual(
      4.5,
    );

    // </section> unwinds unclosed <b><i> back to dark HUD
    expect(adapted).toContain(
      '<span style="color:#a6e3a1">back-in-dark</span><u>',
    );

    // 3. </div> + stray orphan </div></article> leave __root__ intact
    expect(adapted).toContain("</div></div></article>");

    // 4. Nested translucent overlays: outer light -> inner crossed dark -> outer light
    const midLightColor = extractSpanColor(adapted, "mid-light");
    expect(midLightColor).not.toBe("#f9e2af");
    expect(contrastRatio(midLightColor, surfaceBgHex)).toBeGreaterThanOrEqual(
      4.5,
    );

    expect(adapted).toContain(
      '<span style="color:#f9e2af">crossed-dark</span>',
    );

    const afterInnerColor = extractSpanColor(adapted, "after-inner");
    expect(afterInnerColor).toBe(midLightColor);

    // 5. Tail back at root light surface
    const tailColor = extractSpanColor(adapted, "tail");
    expect(tailColor).not.toBe("cyan");
    expect(contrastRatio(tailColor, surfaceBgHex)).toBeGreaterThanOrEqual(4.5);
  });

  it("DisplayHtmlLightAdapt_RepeatedPassesAcrossPresetSurfaces_IsStrictlyIdempotent", () => {
    const fixtures: string[] = [
      '<p><span style="color:pink">Pastel rose line</span></p>',
      '<span style="color:pink;font-weight:bold;text-shadow:0 0 3px #000, 1px 1px 2px #000;">Measured</span>',
      '<font size="3" color="cyan">Legacy cyan</font>',
      "<font color='#f9e2af'>Legacy hex</font>",
      '<div style="background:rgba(24,24,37,0.85);border:1px solid #45475a;"><div style="color:#cdd6f4;">Mira</div><span style="color:#a6e3a1;text-shadow:1px 1px 2px #000;">BOND: +10</span></div>',
      '<details style="background:rgba(20,20,30,0.4);border-radius:6px;"><summary style="background:linear-gradient(90deg, #313244, #1e1e2e);color:#cdd6f4;">INTERNAL STATES</summary><b style="color:#f9e2af;">Quest Log</b></details>',
      '<div style="background:linear-gradient(90deg, rgba(203,166,247,0.25), transparent);"><span style="color:#cba6f7;">Translucent gradient</span></div>',
      '<div style="background:linear-gradient(135deg, #1e1e2e, #11111b);"><span style="color:#f5e0dc;">Dark gradient card</span></div>',
      '<span style="color:var(--story-quote);text-shadow:0 0 6px var(--glow-gold), 0 0 3px #000;">Custom glow</span>',
      '<p style="color:#0f172a;font-weight:600;">Already dark ink</p>',
      '<span style="color:rgba(255, 215, 0, 0.85);">Translucent gold</span>',
      '<div style="background:#181825;"><span style="color:#cdd6f4;">HUD</span><div style="background:#ffffff;"><span style="color:yellow;">Note</span><hr style="background:#000"/><br></div><span style="color:#a6e3a1;">End</span></div>',
      '<!-- GFX --><span data-style="color:pink" data-template="$1 $&" style="color:orange;text-shadow:0 0 2px #000;">$1 $& text</span>',
      '<span style="color:inherit;text-shadow:none;background:transparent;">Inherited</span>',
    ];
    expect(fixtures).toHaveLength(14);

    const lightPresets = THEME_PRESETS.filter((p) => p.mode === "light");
    expect(lightPresets).toHaveLength(5);

    const surfaces = lightPresets.flatMap((preset) => {
      const tokens = presetCardTokens(preset);
      return [
        { label: `${preset.id}:ai`, hex: tokens["--chat-ai-bg"] },
        { label: `${preset.id}:user`, hex: tokens["--chat-user-bg"] },
      ];
    });
    expect(surfaces).toHaveLength(10);

    const contrastSettings: Array<number | undefined> = [undefined, 7.0];

    for (const surface of surfaces) {
      for (const minContrast of contrastSettings) {
        const opts =
          minContrast === undefined
            ? { surfaceBgHex: surface.hex }
            : { surfaceBgHex: surface.hex, minContrast };

        for (let idx = 0; idx < fixtures.length; idx++) {
          const pass1 = adaptDisplayHtmlForLightMode(fixtures[idx], opts);
          const pass2 = adaptDisplayHtmlForLightMode(pass1, opts);
          expect(
            pass2,
            `fixture #${idx} on ${surface.label} (minContrast=${minContrast ?? "default"})`,
          ).toBe(pass1);
        }
      }
    }
  });

  it("BUG-015: adaptTextShadowForLightSurface keeps softened colored glows strictly idempotent across passes", () => {
    const glowFixtures: string[] = [
      '<span style="color:yellow;font-weight:900;text-shadow:0 0 6px yellow;">"WAIT!"</span>',
      '<span style="color:pink;text-shadow:0 0 8px pink;">Soft glow</span>',
      '<span style="color:#94e2d5;text-shadow:1px 1px 2px #000, 0 0 6px cyan, 0 0 12px rgba(255, 255, 0, 0.5);">Multi-layer</span>',
      '<span style="color:yellow !important;text-shadow:0 0 4px #000 !important, 0 0 6px gold !important;">Important</span>',
      '<span style="color:hsl(60, 100%, 75%);text-shadow:0 0 5px hsla(300, 100%, 80%, 0.9);">Pastel HSL</span>',
      '<div class="turn"><p><span style="color:pink;text-shadow:0 0 4px #000;">"Hold on,"</span> <font color="plum">she said</font>.</p><div style="background:rgba(17,17,27,0.9);color:#cdd6f4;"><span style="color:#fab387;">HP 88/100</span></div><div style="background:rgba(249,226,175,0.2);"><span style="color:#f9e2af;text-shadow:0 0 5px #f9e2af;">Buff</span></div></div>',
    ];
    const lightPresets = THEME_PRESETS.filter((p) => p.mode === "light");
    const surfaces = lightPresets.flatMap((preset) => {
      const tokens = presetCardTokens(preset);
      return [
        { label: `${preset.id}:ai`, hex: tokens["--chat-ai-bg"] },
        { label: `${preset.id}:user`, hex: tokens["--chat-user-bg"] },
      ];
    });
    for (const surface of surfaces) {
      for (const minContrast of [undefined, 7.0] as Array<number | undefined>) {
        const opts =
          minContrast === undefined
            ? { surfaceBgHex: surface.hex }
            : { surfaceBgHex: surface.hex, minContrast };
        for (let idx = 0; idx < glowFixtures.length; idx++) {
          const pass1 = adaptDisplayHtmlForLightMode(glowFixtures[idx], opts);
          const pass2 = adaptDisplayHtmlForLightMode(pass1, opts);
          expect(
            pass2,
            `glow fixture #${idx} on ${surface.label} (minContrast=${minContrast ?? "default"})`,
          ).toBe(pass1);
        }
      }
    }
  });

  it("DisplayHtmlLightAdapt_LargeHudAndUnbalancedTagSoak_ZeroStackOrRegexBleedUnder200ms", () => {
    const hudBlock =
      '<div style="background:linear-gradient(90deg, #313244, #1e1e2e);">' +
      '<span style="color:#cdd6f4">HUD-STATUS</span>' +
      '<span style="color:#a6e3a1;text-shadow:1px 1px 2px #000">OK</span>' +
      "</div>" +
      '<p><span style="color:pink;text-shadow:0 0 3px #000">Prose dialogue line</span> ' +
      '<font color="cyan">status</font></p>' +
      '<hr style="background:#000"/><img alt="icon" style="background:#111"><br>';

    const megaHtml = hudBlock.repeat(120);
    expect(megaHtml.length).toBeGreaterThanOrEqual(40_000);

    const start = performance.now();
    const adaptedMega = adaptDisplayHtmlForLightMode(megaHtml, {
      surfaceBgHex: "#ffffff",
    });
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(150);
    expect(adaptedMega).toContain(
      '<span style="color:#cdd6f4">HUD-STATUS</span>',
    );
    expect(adaptedMega).toContain(
      '<span style="color:#a6e3a1;text-shadow:1px 1px 2px #000">OK</span>',
    );
    expect(adaptedMega).not.toContain("color:pink");
    expect(adaptedMega).not.toContain('color="cyan"');

    const proseColor = extractSpanColor(adaptedMega, "Prose dialogue line");
    expect(contrastRatio(proseColor, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    const fontMatch = /<font color="(#[0-9a-f]{6})">status<\/font>/i.exec(
      adaptedMega,
    );
    expect(fontMatch).not.toBeNull();
    expect(contrastRatio(fontMatch![1], "#ffffff")).toBeGreaterThanOrEqual(4.5);

    // 150 unbalanced/malformed HTML turns soak
    const surfaceBgHex = "#fcf9f4";
    const turn0 =
      '<p><span style="color:pink;text-shadow:0 0 3px #000">baseline-lead</span></p>' +
      '<div style="background:#1e1e2e"><span style="color:#cdd6f4">hud</span></div>' +
      '<span style="color:yellow">baseline-tail</span>';
    const turn0Before = adaptDisplayHtmlForLightMode(turn0, { surfaceBgHex });

    for (let i = 0; i < 150; i++) {
      const tailShape =
        i % 3 === 0
          ? "</div></b>"
          : i % 3 === 1
            ? '<b><i><div style="background:#000">'
            : '<b><i><span style="color:pink';
      const malformed =
        "</div></section></article>" +
        `<span style="color:pink">root-lead-${i}</span>` +
        "<b><i><span>" +
        `<div style="background:#181825"><span style="color:#cdd6f4">dark-${i}</span>` +
        `<div style="background:#ffffff"><span style="color:yellow">light-cut-${i}</span>` +
        tailShape;

      const adaptedMalformed = adaptDisplayHtmlForLightMode(malformed, {
        surfaceBgHex,
      });

      const rootLeadColor = extractSpanColor(
        adaptedMalformed,
        `root-lead-${i}`,
      );
      expect(rootLeadColor).not.toBe("pink");
      expect(contrastRatio(rootLeadColor, surfaceBgHex)).toBeGreaterThanOrEqual(
        4.5,
      );

      expect(adaptedMalformed).toContain(
        `<span style="color:#cdd6f4">dark-${i}</span>`,
      );

      const lightCutColor = extractSpanColor(
        adaptedMalformed,
        `light-cut-${i}`,
      );
      expect(lightCutColor).not.toBe("yellow");
      expect(contrastRatio(lightCutColor, "#ffffff")).toBeGreaterThanOrEqual(
        4.5,
      );
    }

    const turn0After = adaptDisplayHtmlForLightMode(turn0, { surfaceBgHex });
    expect(turn0After).toBe(turn0Before);

    const postSoakRoot = adaptDisplayHtmlForLightMode(
      '<span style="color:cyan">post-soak</span>',
      { surfaceBgHex },
    );
    const postSoakColor = extractSpanColor(postSoakRoot, "post-soak");
    expect(contrastRatio(postSoakColor, surfaceBgHex)).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});

function extractSpanColor(html: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `<span style="(?:[^"]*;)?\\s*color:\\s*([^;"]+)(?:;[^"]*)?">${escaped}</span>`,
    "i",
  );
  const match = re.exec(html);
  expect(match, `expected <span> for "${label}"`).not.toBeNull();
  return match![1].trim();
}
