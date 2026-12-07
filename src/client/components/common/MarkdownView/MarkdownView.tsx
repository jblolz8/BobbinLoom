import React, { useCallback, useMemo, useSyncExternalStore } from "react";
import { preferencesStore } from "../../../stores/preferencesStore";
import {
  containsHtmlMarkup,
  renderDisplayMarkdownHtml,
} from "../../../utils/displayHtml";
import {
  parseMarkdown,
  renderInlineNodes,
  type BlockNode,
} from "../../../utils/markdown";
import { CodeBlock } from "../../base";
import "./MarkdownView.css";

export interface MarkdownViewProps {
  content: string;
  className?: string;
  /** Opt-in Option A Display-Only HTML + Markdown pipeline (enabled strictly at the
   *  story chat boundary after Display-Only regex scripts run; defaults to `false`
   *  so Brainstorm bubbles and Raw mode stay on the pure native React AST path). */
  allowHtml?: boolean;
  /** Chat bubble surface role used to resolve the active light-mode backdrop hex
   *  (`--chat-user-bg` vs `--chat-ai-bg`) during Smart Light-Mode Adaptation. */
  surfaceRole?: "ai" | "user";
}

interface DisplayThemeStoreSnapshot {
  adaptLightMode: boolean;
  aiBgHex: string;
  userBgHex: string;
}

const DEFAULT_DISPLAY_THEME_SNAPSHOT: DisplayThemeStoreSnapshot = {
  adaptLightMode: false,
  aiBgHex: "#ffffff",
  userBgHex: "#eff6ff",
};

let cachedDisplayThemeSnapshot: DisplayThemeStoreSnapshot =
  DEFAULT_DISPLAY_THEME_SNAPSHOT;
const displayThemeListeners = new Set<() => void>();
let unsubscribeThemeStore: (() => void) | null = null;
let lastObservedThemeRevision = -1;

function readGlobalDisplayThemeSnapshot(): DisplayThemeStoreSnapshot {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return DEFAULT_DISPLAY_THEME_SNAPSHOT;
  }
  const root = document.documentElement;
  const isLight = root.getAttribute("data-theme") === "light";
  const adaptEnabled =
    root.getAttribute("data-adapt-display-light") !== "false";
  // Fast exit in Dark mode or when adaptation is opted out — zero getComputedStyle calls.
  if (!isLight || !adaptEnabled) {
    return DEFAULT_DISPLAY_THEME_SNAPSHOT;
  }
  const computed = window.getComputedStyle(root);
  const aiBgHex =
    computed.getPropertyValue("--chat-ai-bg").trim() ||
    root.style.getPropertyValue("--chat-ai-bg").trim() ||
    "#ffffff";
  const userBgHex =
    computed.getPropertyValue("--chat-user-bg").trim() ||
    root.style.getPropertyValue("--chat-user-bg").trim() ||
    "#eff6ff";
  return {
    adaptLightMode: true,
    aiBgHex,
    userBgHex,
  };
}

function refreshDisplayThemeCache(): DisplayThemeStoreSnapshot {
  const next = readGlobalDisplayThemeSnapshot();
  if (
    cachedDisplayThemeSnapshot.adaptLightMode !== next.adaptLightMode ||
    cachedDisplayThemeSnapshot.aiBgHex !== next.aiBgHex ||
    cachedDisplayThemeSnapshot.userBgHex !== next.userBgHex
  ) {
    cachedDisplayThemeSnapshot = next;
  }
  return cachedDisplayThemeSnapshot;
}

function handleGlobalThemeUpdated() {
  const prev = cachedDisplayThemeSnapshot;
  const next = refreshDisplayThemeCache();
  if (next !== prev) {
    for (const listener of displayThemeListeners) {
      listener();
    }
  }
}

function subscribeDisplayTheme(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  displayThemeListeners.add(listener);
  if (!unsubscribeThemeStore) {
    refreshDisplayThemeCache();
    lastObservedThemeRevision = preferencesStore.getState().themeRevision;
    unsubscribeThemeStore = preferencesStore.subscribe((state) => {
      if (state.themeRevision !== lastObservedThemeRevision) {
        lastObservedThemeRevision = state.themeRevision;
        handleGlobalThemeUpdated();
      }
    });
  }
  return () => {
    displayThemeListeners.delete(listener);
    if (displayThemeListeners.size === 0 && unsubscribeThemeStore) {
      unsubscribeThemeStore();
      unsubscribeThemeStore = null;
    }
  };
}

function getDisplayThemeSnapshot(): DisplayThemeStoreSnapshot {
  return refreshDisplayThemeCache();
}

function getServerDisplayThemeSnapshot(): DisplayThemeStoreSnapshot {
  return DEFAULT_DISPLAY_THEME_SNAPSHOT;
}

function subscribeNoop(): () => void {
  return () => {};
}

export interface DocMarkdownViewProps {
  /** Pre-rendered safe HTML from `renderDocMarkdown`. */
  html: string;
  /** Called when an internal `.md` link (`a[data-doc-link]`) is clicked. */
  onNavigateDoc?: (slug: string, anchor?: string) => void;
  className?: string;
}

function handleCodeCopyClick(target: EventTarget | null): boolean {
  const copyButton = (target as HTMLElement | null)?.closest(
    "[data-copy-code]",
  );
  if (!copyButton) return false;
  const code =
    copyButton.closest(".code-block")?.querySelector("code")?.textContent ?? "";
  void navigator.clipboard.writeText(code);
  copyButton.setAttribute("data-copied", "true");
  window.setTimeout(() => copyButton.removeAttribute("data-copied"), 2000);
  return true;
}

export const DocMarkdownView = React.memo(function DocMarkdownView({
  html,
  onNavigateDoc,
  className = "",
}: DocMarkdownViewProps) {
  /** Cross-page links in the docs are markdown links; intercept them here so a
   *  click loads the page in place instead of navigating the whole app away.
   *  Copy buttons arrive the same way (the body is injected HTML, so the
   *  control's "copied" state is a DOM attribute rather than React state). */
  const handleContentClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (handleCodeCopyClick(event.target)) return;

      const link = (event.target as HTMLElement).closest("a[data-doc-link]");
      if (!link || !onNavigateDoc) return;
      event.preventDefault();
      const target = link.getAttribute("data-doc-link") ?? "";
      const [file, anchor] = target.split("#");
      onNavigateDoc(file.replace(/\.md$/i, ""), anchor);
    },
    [onNavigateDoc],
  );

  return (
    <div
      className={`doc-markdown ${className}`.trim()}
      onClick={handleContentClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

export const MarkdownView = React.memo(function MarkdownView({
  content,
  className = "",
  allowHtml = false,
  surfaceRole = "ai",
}: MarkdownViewProps) {
  const useHtmlPipeline = allowHtml && containsHtmlMarkup(content);
  const displayTheme = useSyncExternalStore(
    useHtmlPipeline ? subscribeDisplayTheme : subscribeNoop,
    useHtmlPipeline ? getDisplayThemeSnapshot : getServerDisplayThemeSnapshot,
    getServerDisplayThemeSnapshot,
  );
  const surfaceBgHex =
    surfaceRole === "user" ? displayTheme.userBgHex : displayTheme.aiBgHex;
  const sanitizedHtml = useMemo(
    () =>
      useHtmlPipeline
        ? renderDisplayMarkdownHtml(content, {
            adaptLightMode: displayTheme.adaptLightMode,
            lightSurfaceBgHex: surfaceBgHex,
          })
        : null,
    [content, useHtmlPipeline, displayTheme.adaptLightMode, surfaceBgHex],
  );
  const blocks = useMemo(
    () => (useHtmlPipeline ? [] : parseMarkdown(content)),
    [content, useHtmlPipeline],
  );

  const handleHtmlClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      handleCodeCopyClick(event.target);
    },
    [],
  );

  if (useHtmlPipeline && sanitizedHtml !== null) {
    return (
      <div
        className={`message-markdown ${className}`.trim()}
        onClick={handleHtmlClick}
        dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
      />
    );
  }

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className={`message-markdown ${className}`.trim()}>
      {blocks.map((block: BlockNode, index: number) => {
        switch (block.type) {
          case "paragraph":
            return (
              <p key={`block-${index}`} className="message-paragraph">
                {renderInlineNodes(block.children, `p-${index}`)}
              </p>
            );

          case "blockquote":
            return (
              <blockquote key={`block-${index}`} className="message-blockquote">
                {block.paragraphs && block.paragraphs.length > 1
                  ? block.paragraphs.map((para, pIdx) => (
                      <p key={`bq-p-${pIdx}`}>
                        {renderInlineNodes(para, `bq-${index}-${pIdx}`)}
                      </p>
                    ))
                  : renderInlineNodes(block.children, `bq-${index}`)}
              </blockquote>
            );

          case "hr":
            return <hr key={`block-${index}`} className="message-hr" />;

          case "heading": {
            // A reply's headings are a reader's signposts, not document structure: an h1 in a chat
            // bubble would outrank the panel title, so they render three steps down.
            const HeadingTag =
              block.level <= 2 ? "h3" : block.level <= 4 ? "h4" : "h5";
            return (
              <HeadingTag
                key={`block-${index}`}
                className={`message-heading message-heading--${block.level}`}
              >
                {renderInlineNodes(block.children, `h-${index}`)}
              </HeadingTag>
            );
          }

          case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            const listKindClass = block.ordered
              ? "message-ordered-list"
              : "message-unordered-list";
            const prefix = block.ordered ? "ol" : "ul";
            return (
              <ListTag
                key={`block-${index}`}
                className={`message-list ${listKindClass}`}
              >
                {block.items.map((item, itemIdx) => {
                  const nested = block.sublists?.[itemIdx];
                  return (
                    <li key={`li-${itemIdx}`}>
                      {renderInlineNodes(item, `${prefix}-${index}-${itemIdx}`)}
                      {nested && nested.length > 0
                        ? nested.map((sub, subIdx) => {
                            const SubTag = sub.ordered ? "ol" : "ul";
                            const subKindClass = sub.ordered
                              ? "message-ordered-list"
                              : "message-unordered-list";
                            return (
                              <SubTag
                                key={`sub-${itemIdx}-${subIdx}`}
                                className={`message-list message-sublist ${subKindClass}`}
                              >
                                {sub.items.map((subItem, sItemIdx) => (
                                  <li key={`sli-${sItemIdx}`}>
                                    {renderInlineNodes(
                                      subItem,
                                      `${prefix}-${index}-${itemIdx}-sub-${subIdx}-${sItemIdx}`,
                                    )}
                                  </li>
                                ))}
                              </SubTag>
                            );
                          })
                        : null}
                    </li>
                  );
                })}
              </ListTag>
            );
          }

          case "table":
            return (
              <div key={`block-${index}`} className="message-table-wrap">
                <table className="message-table">
                  <thead>
                    <tr>
                      {block.headers.map((headerCells, colIdx) => {
                        const align = block.alignments[colIdx] ?? undefined;
                        return (
                          <th
                            key={`th-${colIdx}`}
                            style={align ? { textAlign: align } : undefined}
                          >
                            {renderInlineNodes(
                              headerCells,
                              `th-${index}-${colIdx}`,
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  {block.rows.length > 0 ? (
                    <tbody>
                      {block.rows.map((row, rowIdx) => (
                        <tr key={`tr-${rowIdx}`}>
                          {row.map((cellNodes, colIdx) => {
                            const align = block.alignments[colIdx] ?? undefined;
                            return (
                              <td
                                key={`td-${colIdx}`}
                                style={align ? { textAlign: align } : undefined}
                              >
                                {renderInlineNodes(
                                  cellNodes,
                                  `td-${index}-${rowIdx}-${colIdx}`,
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  ) : null}
                </table>
              </div>
            );

          case "codeBlock":
            return (
              <CodeBlock
                key={`block-${index}`}
                code={block.code}
                language={block.language}
              />
            );

          default:
            return null;
        }
      })}
    </div>
  );
});

export default MarkdownView;
