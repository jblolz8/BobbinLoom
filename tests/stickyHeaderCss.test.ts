import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const HEADER_CSS_PATH = "src/client/components/base/Header/Header.css";
const STACK_CSS_PATH = "src/client/components/base/Stack/Stack.css";
const CARD_CSS_PATH = "src/client/components/base/Card/Card.css";
const CHARACTER_EDITOR_TSX_PATH =
  "src/client/components/library/editor/character/CharacterEditor.tsx";

describe("sticky header and aside CSS contracts", () => {
  it("Header.css styles direct-child elevated-card sticky panel headers with opaque surface, z-index 20, padding, and top corner radii", () => {
    // Arrange
    const headerCss = stripCssComments(readRepoFile(HEADER_CSS_PATH));
    const selector =
      ".base-card--elevated > .base-header--panel.base-header--sticky";

    // Act
    const ruleBlock = extractCssRuleBlock(headerCss, selector);

    // Assert
    expect(ruleBlock).not.toBeNull();
    if (ruleBlock === null) {
      throw new Error(`Missing CSS rule for selector: ${selector}`);
    }
    expectCssDeclaration(ruleBlock, "z-index", "20");
    expectCssDeclaration(ruleBlock, "padding", "0.75rem 1.1rem");
    expectCssDeclaration(ruleBlock, "background", "var(--bg-surface-elevated)");
    expectCssDeclaration(ruleBlock, "border-top-left-radius", "10px");
    expectCssDeclaration(ruleBlock, "border-top-right-radius", "10px");
  });

  it("Header.css wraps :not(.base-header--app) in :where(...) before the modal actions rule so modal headers keep nowrap", () => {
    // Arrange
    const headerCss = stripCssComments(readRepoFile(HEADER_CSS_PATH));
    const whereSelector =
      ".base-header:where(:not(.base-header--app)) .base-header__actions";
    const unwrappedSelector =
      ".base-header:not(.base-header--app) .base-header__actions";
    const modalSelector = ".base-header--modal .base-header__actions";

    // Act
    const whereBlock = extractCssRuleBlock(headerCss, whereSelector);
    const modalBlock = extractCssRuleBlock(headerCss, modalSelector);
    const whereIndex = headerCss.indexOf(whereSelector);
    const modalIndex = headerCss.indexOf(modalSelector);

    // Assert
    expect(headerCss).not.toContain(unwrappedSelector);

    expect(whereBlock).not.toBeNull();
    if (whereBlock === null) {
      throw new Error(`Missing CSS rule for selector: ${whereSelector}`);
    }
    expectCssDeclaration(whereBlock, "flex-wrap", "wrap");
    expectCssDeclaration(whereBlock, "margin-left", "auto");

    expect(modalBlock).not.toBeNull();
    if (modalBlock === null) {
      throw new Error(`Missing CSS rule for selector: ${modalSelector}`);
    }
    expectCssDeclaration(modalBlock, "flex-shrink", "0");
    expectCssDeclaration(modalBlock, "flex-wrap", "nowrap");

    expect(whereIndex).toBeGreaterThanOrEqual(0);
    expect(modalIndex).toBeGreaterThanOrEqual(0);
    expect(whereIndex).toBeLessThan(modalIndex);
  });

  it("Stack.css sticky-aside custom properties stay in sync with CharacterEditor WORKSPACE_BODY_STYLE floors and Card.css containment", () => {
    // Arrange
    const stackCss = stripCssComments(readRepoFile(STACK_CSS_PATH));
    const cardCss = stripCssComments(readRepoFile(CARD_CSS_PATH));
    const characterEditorTsx = readRepoFile(CHARACTER_EDITOR_TSX_PATH);

    // Act
    const stickyAsideBlock = extractCssRuleBlock(
      stackCss,
      ".base-stack--sticky-aside",
    );
    const modalStickyAsideBlock = extractCssRuleBlock(
      stackCss,
      ".base-modal .base-stack--sticky-aside",
    );
    const workspaceStyleBlock =
      characterEditorTsx.match(
        /const WORKSPACE_BODY_STYLE\s*=\s*\{([\s\S]*?)\}/,
      )?.[1] ?? null;
    const fullWidthCardBlock = extractCssRuleBlock(
      cardCss,
      ".base-card--full-width",
    );

    // Assert
    expect(stickyAsideBlock).not.toBeNull();
    if (stickyAsideBlock === null) {
      throw new Error("Missing CSS rule for .base-stack--sticky-aside");
    }
    expectCssDeclaration(
      stickyAsideBlock,
      "top",
      "var(--sticky-aside-top, 1rem)",
    );
    expectCssDeclaration(
      stickyAsideBlock,
      "height",
      "var(--sticky-aside-height, calc(100dvh - 120px))",
    );
    expectCssDeclaration(
      stickyAsideBlock,
      "max-height",
      "var(--sticky-aside-height, calc(100dvh - 120px))",
    );

    expect(modalStickyAsideBlock).not.toBeNull();
    if (modalStickyAsideBlock === null) {
      throw new Error(
        "Missing CSS rule for .base-modal .base-stack--sticky-aside",
      );
    }
    expectCssDeclaration(
      modalStickyAsideBlock,
      "height",
      "var(--sticky-aside-modal-height, calc(80dvh - 8rem))",
    );
    expectCssDeclaration(
      modalStickyAsideBlock,
      "max-height",
      "var(--sticky-aside-modal-height, calc(80dvh - 8rem))",
    );

    expect(workspaceStyleBlock).not.toBeNull();
    if (workspaceStyleBlock === null) {
      throw new Error(
        "Missing WORKSPACE_BODY_STYLE object in CharacterEditor.tsx",
      );
    }
    const stickyAsideTop = extractStyleProperty(
      workspaceStyleBlock,
      "--sticky-aside-top",
    );
    const stickyAsideHeight = extractStyleProperty(
      workspaceStyleBlock,
      "--sticky-aside-height",
    );
    const stickyAsideModalHeight = extractStyleProperty(
      workspaceStyleBlock,
      "--sticky-aside-modal-height",
    );

    expect(stickyAsideTop).not.toBeNull();
    expect(stickyAsideTop).toContain("--editor-header-h");

    expect(stickyAsideHeight).not.toBeNull();
    expect(stickyAsideHeight).toContain("--editor-header-h");
    expect(stickyAsideHeight).toContain("max(240px,");

    expect(stickyAsideModalHeight).not.toBeNull();
    expect(stickyAsideModalHeight).toContain("--editor-header-h");
    expect(stickyAsideModalHeight).toContain("max(240px,");

    expect(fullWidthCardBlock).not.toBeNull();
    if (fullWidthCardBlock === null) {
      throw new Error("Missing CSS rule for .base-card--full-width");
    }
    expectCssDeclaration(fullWidthCardBlock, "container-type", "inline-size");
  });
});

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), "utf8");
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractCssRuleBlock(css: string, selector: string): string | null {
  const pattern = new RegExp(
    `(?:^|[};{])\\s*${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`,
  );
  return css.match(pattern)?.[1] ?? null;
}

function expectCssDeclaration(
  block: string,
  property: string,
  value: string,
): void {
  const pattern = new RegExp(
    `(?:^|;)\\s*${escapeRegExp(property)}\\s*:\\s*${escapeRegExp(value)}\\s*(?:;|$)`,
  );
  expect(block).toMatch(pattern);
}

function extractStyleProperty(block: string, property: string): string | null {
  const pattern = new RegExp(`"${escapeRegExp(property)}"\\s*:\\s*"([^"]+)"`);
  return block.match(pattern)?.[1] ?? null;
}
