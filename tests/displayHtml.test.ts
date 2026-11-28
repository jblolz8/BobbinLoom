import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  DISPLAY_PURIFY_CONFIG,
  containsHtmlMarkup,
  defaultSanitizeHtml,
  highlightDialogueQuotesInEscapedText,
  renderDisplayMarkdownHtml,
} from "../src/client/utils/displayHtml";
import { adaptDisplayHtmlForLightMode } from "../src/client/utils/displayHtmlLightAdapt";
import {
  compositeOver,
  contrastRatio,
  parseCssColor,
} from "../src/engine/colorContrast";
import { applyRegexScripts, REGEX_PLACEMENT } from "../src/engine/regexEngine";
import { presetCardTokens, THEME_PRESETS } from "../src/engine/theme";
import type { RegexScript } from "../src/schemas";

describe("displayHtml (Option A unified Display-Only pipeline)", () => {
  it("detects HTML tags while leaving plain markdown on the fast native AST path", () => {
    expect(containsHtmlMarkup('She whispered, "hello" *softly*.')).toBe(false);
    expect(
      containsHtmlMarkup('<span style="color:#f9e2af">"hello"</span> *softly*.'),
    ).toBe(true);
    expect(containsHtmlMarkup("<details><summary>Info</summary>ok</details>")).toBe(
      true,
    );
  });

  it("preserves Markdown formatting alongside inline dialogue colorizer HTML and highlights non-HTML quotes safely", () => {
    const spy = vi.fn((html: string) => html);
    const input =
      'He smiled *warmly* and said, "Welcome!"\n\n<span style="color:#f9e2af">"Stay sharp,"</span> **she** replied.';

    const html = renderDisplayMarkdownHtml(input, { sanitizeHtml: spy });
    expect(spy).toHaveBeenCalledTimes(1);
    // Markdown emphasis & bold survived alongside HTML span
    expect(html).toContain("<em>warmly</em>");
    expect(html).toContain("<strong>she</strong>");
    // Unwrapped dialogue received `.quote-text` without corrupting `style="color:#f9e2af"`
    expect(html).toContain('<span class="quote-text">"Welcome!"</span>');
    expect(html).toContain('style="color:#f9e2af"');
  });

  it("highlights straight and curly quotes in escaped text without altering other markup", () => {
    expect(highlightDialogueQuotesInEscapedText('Say "hi" and “bye”.')).toBe(
      'Say <span class="quote-text">"hi"</span> and <span class="quote-text">“bye”</span>.',
    );
  });

  it("runs safely in pure Node with default sanitizer omitted, neutralizes unsafe link protocols, and preserves safe https/mailto links", () => {
    expect(renderDisplayMarkdownHtml("")).toBe("");
    expect(defaultSanitizeHtml("<p>pure-node</p>")).toBe("<p>pure-node</p>");

    const input = [
      "[bad](javascript:alert(1))",
      "[bad2](data:text/html,<script>)",
      '[ok](https://example.com "Docs")',
      "[mail](mailto:a@b.com)",
    ].join(" ");

    const html = renderDisplayMarkdownHtml(input);
    expect(html).toContain("<span>bad</span>");
    expect(html).toContain("<span>bad2</span>");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).toContain(
      '<a href="https://example.com" target="_blank" rel="noreferrer" class="message-link" title="Docs">ok</a>',
    );
    expect(html).toContain(
      '<a href="mailto:a@b.com" target="_blank" rel="noreferrer" class="message-link">mail</a>',
    );
  });

  it("isolates fenced and inline code blocks from .quote-text wrapping, escapes code fence language labels, handles empty/multiline quotes, and wraps GFM tables", () => {
    const fenced = '```ts<script>\nconst s = "no quote wrap";\n```';
    const fencedHtml = renderDisplayMarkdownHtml(fenced, {
      sanitizeHtml: (h) => h,
    });
    expect(fencedHtml).toContain("code-block");
    expect(fencedHtml).toContain('data-copy-code="true"');
    expect(fencedHtml).toContain("ts&lt;script&gt;");
    expect(fencedHtml).not.toContain("ts<script>");
    expect(fencedHtml).toContain('"no quote wrap"');
    expect(fencedHtml).not.toContain("quote-text");

    const inlineHtml = renderDisplayMarkdownHtml('`"inline"`', {
      sanitizeHtml: (h) => h,
    });
    expect(inlineHtml).toContain('<code class="inline-code">"inline"</code>');
    expect(inlineHtml).not.toContain("quote-text");

    expect(highlightDialogueQuotesInEscapedText('""')).toBe('""');
    expect(highlightDialogueQuotesInEscapedText("“”")).toBe("“”");
    expect(highlightDialogueQuotesInEscapedText('"line1\nline2"')).toBe(
      '"line1\nline2"',
    );
    expect(
      renderDisplayMarkdownHtml('"5 < 10 & 20 > 3"', {
        sanitizeHtml: (h) => h,
      }),
    ).toContain('<span class="quote-text">"5 &lt; 10 &amp; 20 &gt; 3"</span>');

    const tableHtml = renderDisplayMarkdownHtml(
      "| A | B |\n| - | - |\n| 1 | 2 |",
      { sanitizeHtml: (h) => h },
    );
    expect(tableHtml).toContain(
      '<div class="message-table-wrap"><table class="message-table">',
    );
    expect(tableHtml).toContain("</table></div>");
    expect((tableHtml.match(/<div\b/gi) ?? []).length).toBe(
      (tableHtml.match(/<\/div>/gi) ?? []).length,
    );
  });

  it("remains bit-exact deterministic with zero singleton bleed across 25 Display-Only regex scripts x 100 heterogeneous turns", () => {
    const scripts: RegexScript[] = Array.from({ length: 25 }, (_, i) => {
      const [prefix, findRegex, replaceString]: [string, string, string] =
        i < 10
          ? [
              "badge",
              `/\\[badge-${i}:([^\\]]+)\\]/g`,
              `<span class="st-badge st-badge-${i}">$1</span>`,
            ]
          : i < 20
            ? [
                "panel",
                `/<panel-${i}>([\\s\\S]*?)<\\/panel-${i}>/g`,
                `<div class="st-panel st-panel-${i}">$1</div>`,
              ]
            : [
                "status",
                `/\\[status-${i}:([^\\]]+)\\]/g`,
                `<span style="color:#a6e3a1" data-status="${i}">"$1"</span>`,
              ];

      return {
        id: `rx-${prefix}-${i}`,
        scriptName: `${prefix}-${i}`,
        findRegex,
        replaceString,
        trimStrings: [],
        placement: [REGEX_PLACEMENT.MD_DISPLAY],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: false,
        substituteRegex: 0,
        minDepth: null,
        maxDepth: null,
      };
    });

    const turns = Array.from({ length: 100 }, (_, turn) => {
      const badgeIdx = turn % 10;
      const panelIdx = 10 + (turn % 10);
      const statusIdx = 20 + (turn % 5);
      return [
        `Turn ${turn}: [badge-${badgeIdx}:HP ${100 - turn}] [status-${statusIdx}:Ready]`,
        `<panel-${panelIdx}>"Panel ${turn}" *content*</panel-${panelIdx}>`,
        `Narrator whispered, "Outer “nested” quote" with **unclosed bold`,
        `<details><summary>Log ${turn}</summary>Unclosed detail block`,
        "```ts\n" + `const turn${turn} = "code-ignored";` + "\n```",
        `Inline \`"code-${turn}"\` and [broken](https://example.com/${turn}`,
        `| Turn | Score |\n| - | - |\n| ${turn} | ${turn * 3} |`,
      ].join("\n\n");
    });

    const renderTurn = (raw: string): string => {
      const regexResult = applyRegexScripts(raw, scripts, {
        placement: REGEX_PLACEMENT.MD_DISPLAY,
        mode: "display",
        budgetMs: 5000,
      });
      expect(regexResult.warnings).toEqual([]);
      return renderDisplayMarkdownHtml(regexResult.text, {
        sanitizeHtml: (h) => h,
      });
    };

    const firstTurn = turns[0] ?? "";
    const turn0Before = renderTurn(firstTurn);
    expect(turn0Before).toContain('<span class="st-badge st-badge-0">HP 100</span>');
    expect(turn0Before).toContain('<div class="st-panel st-panel-10">');
    expect(turn0Before).toContain('data-status="20"');
    expect(turn0Before).toContain('<span class="quote-text">');
    expect(turn0Before).toContain('<div class="message-table-wrap">');

    const pass1 = turns.map((turn) => renderTurn(turn));
    const turn0After = renderTurn(firstTurn);
    expect(turn0After).toBe(turn0Before);

    const pass2 = turns.map((turn) => renderTurn(turn));
    expect(pass2).toEqual(pass1);
  });

  it("wraps attributed <table ...> tags symmetrically without unbalanced </div> (BUG-006)", () => {
    const html = renderDisplayMarkdownHtml(
      '<table class="stats"><tr><td>HP</td><td>10</td></tr></table>',
      { sanitizeHtml: (h) => h },
    );
    const openDivCount = (html.match(/<div\b/gi) ?? []).length;
    const closeDivCount = (html.match(/<\/div>/gi) ?? []).length;
    expect(openDivCount).toBe(closeDivCount);
  });

  it("detects self-closing HTML tags without whitespace (<br/>, <hr/>) (BUG-007)", () => {
    expect(containsHtmlMarkup("line1<br/>line2")).toBe(true);
    expect(containsHtmlMarkup("before<hr/>after")).toBe(true);
  });

  it("exports DISPLAY_PURIFY_CONFIG and runs Smart Light-Mode Adaptation after sanitizeHtml only when opted in", () => {
    expect(DISPLAY_PURIFY_CONFIG.FORBID_TAGS).toEqual(
      expect.arrayContaining(["script", "style", "iframe"]),
    );
    expect(DISPLAY_PURIFY_CONFIG.ADD_TAGS).toEqual(
      expect.arrayContaining(["details", "summary", "mark"]),
    );

    const measuredSpan =
      '<span style="color:pink;font-weight:bold;text-shadow:0 0 3px #000;">"Well. Look at that."</span>';

    // Default (adaptLightMode omitted/false): keeps exact original inline styles
    const darkOut = renderDisplayMarkdownHtml(measuredSpan, {
      sanitizeHtml: (h) => h,
    });
    expect(darkOut).toContain("color:pink");
    expect(darkOut).toContain("text-shadow:0 0 3px #000");

    // Light mode opted in: adapts after sanitization
    const order: string[] = [];
    const lightOut = renderDisplayMarkdownHtml(measuredSpan, {
      sanitizeHtml: (h) => {
        order.push("sanitize");
        expect(h).toContain("color:pink");
        return h;
      },
      adaptLightMode: true,
      lightSurfaceBgHex: "#ffffff",
    });
    expect(order).toEqual(["sanitize"]);
    expect(lightOut).not.toContain("color:pink");
    expect(lightOut).not.toContain("text-shadow");
  });
});

describe("displayHtml FF5 suite, CSS contracts, and light-mode pipeline guarantees", () => {
  it("renderDisplayMarkdownHtml_RealFf5Suite_AdaptsLightSurfacesPreservesDarkCardsAndIsIdempotent", () => {
    const ff5Scripts = buildCanonicalFf5Scripts();
    const rawMessage = [
      "[tremble]My hands are shaking.[/tremble] [measured]Well. Look at that.[/measured]",
      '[whisper]Stay close.[/whisper] [shout]WAIT![/shout] She turned and said, "Follow my lead."',
      "The notebook marked ==Key Clue== beside *faint footprints*.",
      "[menu-master:INTERNAL STATES]Quest Log: Active[/menu-master]",
      "[menu-purple:ARCANA STATUS]Mana Surge[/menu-purple]",
      "[rel-pos:Mira ⟷ Player|+10]",
    ].join("\n\n");

    const regexResult = applyRegexScripts(rawMessage, ff5Scripts, {
      placement: REGEX_PLACEMENT.MD_DISPLAY,
      mode: "display",
      budgetMs: 5000,
    });
    expect(regexResult.warnings).toEqual([]);
    expect(regexResult.appliedCount).toBe(9);

    // Dark mode (adaptLightMode: false): preserves original pastel colors & #000 shadows
    const darkHtml = renderDisplayMarkdownHtml(regexResult.text, {
      sanitizeHtml: (h) => h,
      adaptLightMode: false,
    });
    expect(darkHtml).toContain("color:#89dceb;text-shadow:0 0 3px #000;");
    expect(darkHtml).toContain(
      "color:pink;font-weight:bold;letter-spacing:0.8px;text-shadow:0 0 3px #000, 1px 1px 2px #000;",
    );
    expect(darkHtml).toContain(
      "color:#b4befe;font-style:italic;font-size:0.92em;text-shadow:0 0 2px #000;",
    );
    expect(darkHtml).toContain(
      "color:yellow;font-size:1.15em;font-weight:900;text-shadow:0 0 6px yellow;",
    );
    expect(darkHtml).toContain("color:#f9e2af;text-shadow:1px 1px 2px #000;");
    expect(darkHtml).toContain("<em>faint footprints</em>");
    expect(darkHtml).toContain("color:#cdd6f4");
    expect(darkHtml).toContain("color:#a6e3a1;text-shadow:1px 1px 2px #000");

    // Light mode: Studio Light (default-light) & Warm Parchment (AI + User surfaces)
    const surfaces = [
      { presetId: "default-light", role: "ai", bgHex: "#ffffff" },
      { presetId: "default-light", role: "user", bgHex: "#e6effa" },
      { presetId: "warm-parchment", role: "ai", bgHex: "#fcf9f4" },
      { presetId: "warm-parchment", role: "user", bgHex: "#eadbc8" },
    ] as const;

    const tones = ["tremble", "measured", "whisper", "shout", "universal"] as const;
    for (const { presetId, role, bgHex } of surfaces) {
      const lightHtml = renderDisplayMarkdownHtml(regexResult.text, {
        sanitizeHtml: (h) => h,
        adaptLightMode: true,
        lightSurfaceBgHex: bgHex,
      });

      for (const tone of tones) {
        const spanMatch = new RegExp(
          `<span[^>]*data-ff5="${tone}"[^>]*style="([^"]*)"`,
          "i",
        ).exec(lightHtml);
        expect(spanMatch, `${presetId}/${role} missing ${tone} span`).not.toBeNull();
        const styleAttr = spanMatch![1];
        expect(styleAttr, `${presetId}/${role} ${tone} shadow`).not.toContain("#000");
        if (tone === "shout") {
          expect(styleAttr).toContain("text-shadow:0 0 6px rgba(");
        } else {
          expect(styleAttr).not.toContain("text-shadow");
        }
        const colorMatch = /color:(#[0-9a-f]{6})/i.exec(styleAttr);
        expect(colorMatch, `${presetId}/${role} ${tone} color`).not.toBeNull();
        expect(
          contrastRatio(colorMatch![1], bgHex),
          `${presetId}/${role} ${tone} contrast`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      // Highlights adapted against composited highlight surface
      const markMatch = /<mark class="ff5-highlight" style="([^"]*)">/i.exec(
        lightHtml,
      );
      expect(markMatch).not.toBeNull();
      expect(markMatch![1]).not.toContain("color:#f9e2af");
      const markColor = /color:(#[0-9a-f]{6})/i.exec(markMatch![1]);
      expect(markColor).not.toBeNull();
      const markSurface = compositeOver(
        parseCssColor("rgba(249,226,175,0.22)")!,
        bgHex,
      );
      expect(
        contrastRatio(markColor![1], markSurface),
        `${presetId}/${role} highlight contrast`,
      ).toBeGreaterThanOrEqual(4.5);

      // Relationship Bars dark HUD card spared completely
      expect(lightHtml).toContain('<div style="color:#cdd6f4;">Mira ⟷ Player</div>');
      expect(lightHtml).toContain(
        '<span style="color:#a6e3a1;text-shadow:1px 1px 2px #000;">BOND: +10</span>',
      );

      // Menu Master & Menu Purple dark <summary> gradients spared; translucent bodies adapted
      expect(lightHtml).toContain(
        "background:linear-gradient(90deg, #313244, #1e1e2e);color:#cdd6f4;",
      );
      expect(lightHtml).toContain(
        "background:linear-gradient(90deg, #3b2d5e, #231942);color:#e9d5ff;",
      );
      const menuMasterBody = /<b style="([^"]*)">Quest Log: Active<\/b>/i.exec(
        lightHtml,
      );
      expect(menuMasterBody).not.toBeNull();
      expect(menuMasterBody![1]).not.toContain("#f9e2af");
      const menuPurpleBody = /<span style="([^"]*)">Mana Surge<\/span>/i.exec(
        lightHtml,
      );
      expect(menuPurpleBody).not.toBeNull();
      expect(menuPurpleBody![1]).not.toContain("#cba6f7");
    }
  });

  it("BUG-015: renderDisplayMarkdownHtml keeps FF5 Shout colored text-shadow glow idempotent on second light-mode pass", () => {
    const shoutHtml = renderDisplayMarkdownHtml(
      '<span class="ff5-dialogue" data-ff5="shout" style="color:yellow;font-size:1.15em;font-weight:900;text-shadow:0 0 6px yellow;">"WAIT!"</span>',
      {
        sanitizeHtml: (h) => h,
        adaptLightMode: true,
        lightSurfaceBgHex: "#e6effa",
      },
    );
    expect(shoutHtml).toContain("text-shadow:0 0 6px rgba(");
    expect(
      adaptDisplayHtmlForLightMode(shoutHtml, { surfaceBgHex: "#e6effa" }),
      "default-light/user second-pass idempotency on FF5 Shout",
    ).toBe(shoutHtml);
  });

  it("MarkdownViewCss_DisplayOnlyContracts_MatchesRendererAndPurifyAllowlist", () => {
    const cssPath = fileURLToPath(
      new URL(
        "../src/client/components/common/MarkdownView/MarkdownView.css",
        import.meta.url,
      ),
    );
    const css = readFileSync(cssPath, "utf8");

    // BUG-010: bare selectors emitted by marked Display-Only pipeline
    expect(css).toMatch(/\.message-markdown\s+p\s*\{/);
    expect(css).toMatch(/\.message-markdown\s+blockquote\s*\{/);
    expect(css).toMatch(/\.message-markdown\s+hr\s*\{/);
    expect(css).toMatch(/\.message-markdown\s+ul\s*\{[^}]*list-style:\s*disc;/);
    expect(css).toMatch(/\.message-markdown\s+ol\s*\{[^}]*list-style:\s*decimal;/);
    expect(css).toMatch(
      /\.message-markdown\s+ul\s+ul\s*\{[^}]*list-style:\s*circle;/,
    );
    expect(css).toContain(".message-markdown :is(ul, ol) li::marker");

    // BUG-009: boundary-matched color yield selectors (no unguarded `[style*="color"`)
    expect(css).toContain('[style^="color" i]');
    expect(css).toContain('[style*=";color" i]');
    expect(css).toContain('[style*=" color" i]');
    expect(css).not.toContain('[style*="color"');
    expect(css).not.toMatch(/\[style\*=["']color/i);

    // Every tag in DISPLAY_PURIFY_CONFIG.ADD_TAGS has a zero-specificity :where() rule
    const addTags = Array.isArray(DISPLAY_PURIFY_CONFIG.ADD_TAGS)
      ? DISPLAY_PURIFY_CONFIG.ADD_TAGS
      : [];
    expect(addTags).toEqual(
      expect.arrayContaining(["details", "summary", "mark"]),
    );
    for (const tag of addTags) {
      expect(css).toContain(`:where(.message-markdown ${tag})`);
    }
  });

  it("displayHtmlPipeline_RegexSanitizeLightModeToggleSequence_MaintainsSingletonPurityAndPostSanitizeAdaptation", () => {
    const toggleScripts: RegexScript[] = [
      makeDisplayScript({
        id: "ff5-toggle-universal",
        scriptName: "Universal",
        findRegex: '/(?<=^|[.!?,—]\\s)"([^"<>\\n]+)"/gm',
        replaceString:
          '<span class="ff5-dialogue" data-dollar="$\' $&" style="color:#f9e2af;text-shadow:0 0 3px #000;">"$1"</span>',
      }),
      makeDisplayScript({
        id: "ff5-toggle-unsafe",
        scriptName: "UnsafeDarkWrapper",
        findRegex: "/\\[unsafe\\]([\\s\\S]*?)\\[\\/unsafe\\]/g",
        replaceString:
          '<div class="unsafe-card" onclick="alert(1)" style="background:#000000;"><span class="exposed-text" data-dollar="$\' $&" style="color:#f9e2af;">$1</span></div>',
      }),
    ];

    const rawMessage = [
      'She smiled, "Keep $\' and $& verbatim!" before reading *carefully*.',
      "[unsafe]Hidden $' cost and $& bonus[/unsafe]",
    ].join("\n\n");

    const regexResult = applyRegexScripts(rawMessage, toggleScripts, {
      placement: REGEX_PLACEMENT.MD_DISPLAY,
      mode: "display",
      budgetMs: 5000,
    });
    expect(regexResult.warnings).toEqual([]);

    const sawDarkBgBeforeSanitize: boolean[] = [];
    const mockSanitize = (html: string): string => {
      sawDarkBgBeforeSanitize.push(html.includes("background:#000000"));
      return html
        .replace(/\s+onclick="[^"]*"/gi, "")
        .replace(/background:#000000;?/gi, "");
    };

    // 1. Dark pass 1
    const darkPass1 = renderDisplayMarkdownHtml(regexResult.text, {
      sanitizeHtml: mockSanitize,
      adaptLightMode: false,
    });
    expect(darkPass1).not.toContain("onclick");
    expect(darkPass1).not.toContain("background:#000000");
    expect(darkPass1).toContain("color:#f9e2af;text-shadow:0 0 3px #000;");
    expect(darkPass1).toContain('data-dollar="$\' $&"');
    expect(darkPass1).toContain("Keep $' and $&amp; verbatim!");
    expect(darkPass1).toContain("Hidden $' cost and $& bonus");

    // 2. Light pass (#fcf9f4) — sanitizer strips dark wrapper bg BEFORE adaptation runs
    const warmLightPass = renderDisplayMarkdownHtml(regexResult.text, {
      sanitizeHtml: mockSanitize,
      adaptLightMode: true,
      lightSurfaceBgHex: "#fcf9f4",
    });
    expect(warmLightPass).not.toContain("onclick");
    expect(warmLightPass).not.toContain("color:#f9e2af");
    expect(warmLightPass).not.toContain("#000");
    expect(warmLightPass).toContain('data-dollar="$\' $&"');
    expect(warmLightPass).toContain("Keep $' and $&amp; verbatim!");
    expect(warmLightPass).toContain("Hidden $' cost and $& bonus");

    const warmExposedColor =
      /<span class="exposed-text"[^>]*style="[^"]*color:(#[0-9a-f]{6})/i.exec(
        warmLightPass,
      );
    expect(warmExposedColor).not.toBeNull();
    expect(contrastRatio(warmExposedColor![1], "#fcf9f4")).toBeGreaterThanOrEqual(
      4.5,
    );

    const warmDialogueColor =
      /<span class="ff5-dialogue"[^>]*style="[^"]*color:(#[0-9a-f]{6})/i.exec(
        warmLightPass,
      );
    expect(warmDialogueColor).not.toBeNull();
    expect(
      contrastRatio(warmDialogueColor![1], "#fcf9f4"),
    ).toBeGreaterThanOrEqual(4.5);

    // 3. Polar Mist light pass (#eaf0f6)
    const polarLightPass = renderDisplayMarkdownHtml(regexResult.text, {
      sanitizeHtml: mockSanitize,
      adaptLightMode: true,
      lightSurfaceBgHex: "#eaf0f6",
    });
    const polarExposedColor =
      /<span class="exposed-text"[^>]*style="[^"]*color:(#[0-9a-f]{6})/i.exec(
        polarLightPass,
      );
    expect(polarExposedColor).not.toBeNull();
    expect(
      contrastRatio(polarExposedColor![1], "#eaf0f6"),
    ).toBeGreaterThanOrEqual(4.5);
    expect(polarLightPass).toContain('data-dollar="$\' $&"');
    expect(polarLightPass).toContain("Keep $' and $&amp; verbatim!");

    // 4. Dark pass 2 — bit-exact equal to Dark pass 1 (zero singleton/marked bleed)
    const darkPass2 = renderDisplayMarkdownHtml(regexResult.text, {
      sanitizeHtml: mockSanitize,
      adaptLightMode: false,
    });
    expect(darkPass2).toBe(darkPass1);
    expect(sawDarkBgBeforeSanitize).toEqual([true, true, true, true]);
  });

  it("DisplayHtml_Full25ScriptFf5SuiteWithLightModeAdapt_IsDeterministicAcrossLightPresets", () => {
    const lightPresets = THEME_PRESETS.filter((preset) => preset.mode === "light");
    expect(lightPresets).toHaveLength(5);

    const lightSurfaces = lightPresets.flatMap((preset) => {
      const tokens = presetCardTokens(preset);
      return [
        {
          presetId: preset.id,
          role: "ai" as const,
          bgHex: tokens["--chat-ai-bg"],
        },
        {
          presetId: preset.id,
          role: "user" as const,
          bgHex: tokens["--chat-user-bg"],
        },
      ];
    });
    expect(lightSurfaces).toHaveLength(10);
    for (const surface of lightSurfaces) {
      expect(surface.bgHex).toMatch(/^#[0-9a-f]{6}$/i);
    }

    const scripts = buildFull25Ff5Scripts();
    expect(scripts).toHaveLength(25);

    const nextRand = createSeededRng(42);
    const tonePool = ["tremble", "measured", "whisper", "shout"] as const;
    const turns = Array.from({ length: 60 }, (_, turn) => {
      const toneA = tonePool[Math.floor(nextRand() * tonePool.length)];
      const toneB = tonePool[Math.floor(nextRand() * tonePool.length)];
      const badgeIdx = Math.floor(nextRand() * 8);
      const panelIdx = Math.floor(nextRand() * 7);
      const useMintHighlight = nextRand() >= 0.5;
      const highlightText = useMintHighlight
        ? `++Mint Signal ${turn}++`
        : `==Gold Clue ${turn}==`;

      return [
        `Turn ${turn} [badge-${badgeIdx}:HP ${100 - turn}] ${highlightText} *carefully*`,
        `[${toneA}]Line A for turn ${turn}.[/${toneA}] [${toneB}]Line B for turn ${turn}.[/${toneB}] She said, "Keep steady at turn ${turn}."`,
        `Narrator whispered "Plain quote ${turn}" near \`"inline-${turn}"\``,
        `<panel-${panelIdx}>Sector ${turn} telemetry online</panel-${panelIdx}>`,
        `[menu-master:HUD ${turn}]Objective ${turn}: Active[/menu-master]`,
        `[rel-pos:Mira ⟷ Player|+${turn + 1}]`,
        "```ts\n" + `const turn${turn} = "code-ignored-${turn}";` + "\n```",
      ].join("\n\n");
    });

    const renderTurn = (turn: number): string => {
      const surface = lightSurfaces[turn % lightSurfaces.length];
      const regexResult = applyRegexScripts(turns[turn], scripts, {
        placement: REGEX_PLACEMENT.MD_DISPLAY,
        mode: "display",
        budgetMs: 5000,
      });
      expect(regexResult.warnings).toEqual([]);

      const html = renderDisplayMarkdownHtml(regexResult.text, {
        sanitizeHtml: (h) => h,
        adaptLightMode: true,
        lightSurfaceBgHex: surface.bgHex,
      });

      const codeMatch =
        /<pre class="code-block-pre"><code>([\s\S]*?)<\/code><\/pre>/i.exec(
          html,
        );
      expect(codeMatch).not.toBeNull();
      expect(codeMatch![1]).toContain(`"code-ignored-${turn}"`);
      expect(codeMatch![1]).not.toContain("quote-text");

      expect(html).toContain("color:#cdd6f4");
      expect(html).toContain("color:#a6e3a1;text-shadow:1px 1px 2px #000");

      const dialogueMatches = [
        ...html.matchAll(
          /<span class="ff5-dialogue"[^>]*style="([^"]*)"/gi,
        ),
      ];
      expect(dialogueMatches.length).toBeGreaterThanOrEqual(3);
      for (const match of dialogueMatches) {
        const styleAttr = match[1];
        expect(styleAttr).not.toContain("#000");
        const colorMatch = /color:(#[0-9a-f]{6})/i.exec(styleAttr);
        expect(
          colorMatch,
          `${surface.presetId}/${surface.role} turn ${turn}`,
        ).not.toBeNull();
        expect(
          contrastRatio(colorMatch![1], surface.bgHex),
          `${surface.presetId}/${surface.role} turn ${turn}`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      return html;
    };

    const pass1 = turns.map((_, turn) => renderTurn(turn));
    const pass2 = turns.map((_, turn) => renderTurn(turn));
    expect(pass2).toEqual(pass1);
  });
});

function makeDisplayScript(
  overrides: Partial<RegexScript> &
    Pick<RegexScript, "id" | "scriptName" | "findRegex" | "replaceString">,
): RegexScript {
  return {
    trimStrings: [],
    placement: [REGEX_PLACEMENT.MD_DISPLAY],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
    ...overrides,
  };
}

function buildCanonicalFf5Scripts(): RegexScript[] {
  return [
    makeDisplayScript({
      id: "ff5-tremble",
      scriptName: "Tremble",
      findRegex: "/\\[tremble\\]([^\\n[\\]]+)\\[\\/tremble\\]/gi",
      replaceString:
        '<span class="ff5-dialogue" data-ff5="tremble" style="color:#89dceb;text-shadow:0 0 3px #000;">"$1"</span>',
    }),
    makeDisplayScript({
      id: "ff5-measured",
      scriptName: "Measured",
      findRegex: "/\\[measured\\]([^\\n[\\]]+)\\[\\/measured\\]/gi",
      replaceString:
        '<span class="ff5-dialogue" data-ff5="measured" style="color:pink;font-weight:bold;letter-spacing:0.8px;text-shadow:0 0 3px #000, 1px 1px 2px #000;">"$1"</span>',
    }),
    makeDisplayScript({
      id: "ff5-whisper",
      scriptName: "Whisper",
      findRegex: "/\\[whisper\\]([^\\n[\\]]+)\\[\\/whisper\\]/gi",
      replaceString:
        '<span class="ff5-dialogue" data-ff5="whisper" style="color:#b4befe;font-style:italic;font-size:0.92em;text-shadow:0 0 2px #000;">"$1"</span>',
    }),
    makeDisplayScript({
      id: "ff5-shout",
      scriptName: "Shout",
      findRegex: "/\\[shout\\]([^\\n[\\]]+)\\[\\/shout\\]/gi",
      replaceString:
        '<span class="ff5-dialogue" data-ff5="shout" style="color:yellow;font-size:1.15em;font-weight:900;text-shadow:0 0 6px yellow;">"$1"</span>',
    }),
    makeDisplayScript({
      id: "ff5-universal",
      scriptName: "Universal",
      findRegex: '/(?<=^|[.!?,—]\\s)"([^"<>\\n]+)"/gm',
      replaceString:
        '<span class="ff5-dialogue" data-ff5="universal" style="color:#f9e2af;text-shadow:1px 1px 2px #000;">"$1"</span>',
    }),
    makeDisplayScript({
      id: "ff5-menu-master",
      scriptName: "Menu Master",
      findRegex: "/\\[menu-master:([^\\]]+)\\]([\\s\\S]*?)\\[\\/menu-master\\]/g",
      replaceString:
        '<details class="ff5-menu-master" style="background:rgba(20,20,30,0.4);border-radius:6px;"><summary style="background:linear-gradient(90deg, #313244, #1e1e2e);color:#cdd6f4;">$1</summary><b style="color:#f9e2af;">$2</b></details>',
    }),
    makeDisplayScript({
      id: "ff5-menu-purple",
      scriptName: "Menu Purple",
      findRegex: "/\\[menu-purple:([^\\]]+)\\]([\\s\\S]*?)\\[\\/menu-purple\\]/g",
      replaceString:
        '<details class="ff5-menu-purple" style="background:rgba(49,38,74,0.35);border:1px solid #cba6f7;border-radius:6px;"><summary style="background:linear-gradient(90deg, #3b2d5e, #231942);color:#e9d5ff;">$1</summary><span style="color:#cba6f7;">$2</span></details>',
    }),
    makeDisplayScript({
      id: "ff5-highlights",
      scriptName: "Highlights",
      findRegex: "/==([^=\\n]+)==/g",
      replaceString:
        '<mark class="ff5-highlight" style="background:rgba(249,226,175,0.22);color:#f9e2af;">$1</mark>',
    }),
    makeDisplayScript({
      id: "ff5-rel-positive",
      scriptName: "Relationship Bars (Positive)",
      findRegex: "/\\[rel-pos:([^|\\]]+)\\|([^\\]]+)\\]/g",
      replaceString:
        '<div class="ff5-rel-bar" style="background:rgba(24,24,37,0.8);border:1px solid #45475a;border-radius:8px;padding:8px;"><div style="color:#cdd6f4;">$1</div><span style="color:#a6e3a1;text-shadow:1px 1px 2px #000;">BOND: $2</span></div>',
    }),
  ];
}

function buildFull25Ff5Scripts(): RegexScript[] {
  const canonical = buildCanonicalFf5Scripts();
  const extraHighlight = makeDisplayScript({
    id: "ff5-highlights-mint",
    scriptName: "Highlights Mint",
    findRegex: "/\\+\\+([^+\\n]+)\\+\\+/g",
    replaceString:
      '<mark class="ff5-highlight-mint" style="background:rgba(166,227,161,0.22);color:#a6e3a1;">$1</mark>',
  });
  const badges = Array.from({ length: 8 }, (_, idx) =>
    makeDisplayScript({
      id: `ff5-badge-${idx}`,
      scriptName: `Badge ${idx}`,
      findRegex: `/\\[badge-${idx}:([^\\]]+)\\]/g`,
      replaceString: `<span class="st-badge st-badge-${idx}" style="color:#94e2d5;background:rgba(148,226,213,0.16);border:1px solid #94e2d5;padding:0 4px;">$1</span>`,
    }),
  );
  const panels = Array.from({ length: 7 }, (_, idx) =>
    makeDisplayScript({
      id: `ff5-panel-${idx}`,
      scriptName: `Panel ${idx}`,
      findRegex: `/<panel-${idx}>([\\s\\S]*?)<\\/panel-${idx}>/g`,
      replaceString: `<div class="st-panel st-panel-${idx}" style="border-left:2px solid #89b4fa;color:#89b4fa;">$1</div>`,
    }),
  );
  return [...canonical, extraHighlight, ...badges, ...panels];
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
