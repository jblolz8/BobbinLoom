import { describe, expect, it, vi } from "vitest";
import {
  containsHtmlMarkup,
  defaultSanitizeHtml,
  highlightDialogueQuotesInEscapedText,
  renderDisplayMarkdownHtml,
} from "../src/client/utils/displayHtml";
import { applyRegexScripts, REGEX_PLACEMENT } from "../src/engine/regexEngine";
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
});
