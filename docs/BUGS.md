# Known Bugs

**Next ID:** BUG-017

All tracked bugs (`BUG-001` through `BUG-016`) are resolved.

## Resolved

### BUG-016 — `injectThemeFirstPaint` Expanded `$'`/`$&`/`` $` `` in `customThemeColors` (Resolved in Phase 3A)
- **Location:** `src/server/themeFirstPaint.ts`
- **Resolution:** Switched `.replace("</head>", ...)` to a replacer callback `() => ...` so `$` sequences inside `customThemeColors` never expand `</head>` or `<body>` into `<style id="theme-first-paint">`.

### BUG-015 — `adaptTextShadowForLightSurface` `softAlpha = 0.26` Tripped `>= 0.25` Dark-Halo Drop on Pass 2 (Resolved in Phase 3A)
- **Location:** `src/client/utils/displayHtmlLightAdapt.ts`
- **Resolution:** Capped softened colored glow alpha at `0.24` (strictly below the `>= 0.25` dark-halo drop threshold) so repeated Light-Mode adaptation passes are strictly idempotent.

### BUG-014 — `adaptForegroundForLightSurface` Quantized Alpha After Binary Search (Resolved in Phase 3A)
- **Location:** `src/engine/colorContrast.ts`
- **Resolution:** Quantized translucent `effectiveAlpha` to 3 decimals before running the contrast binary search so emitted `rgba(...)` values stay strictly fixed-point idempotent on pass 2.

### BUG-013 — `parseCssColor` Accepted Empty-Unit / Empty-Slot `rgb()`/`rgba()`/`hsl()` Tokens as `0` (Resolved in Phase 3A)
- **Location:** `src/engine/colorContrast.ts`, `src/client/utils/displayHtmlLightAdapt.ts`
- **Resolution:** Added strict numeric token validation (`parseFiniteNumber`) and preserved blank comma slots when splitting `rgb`/`rgba`/`hsl` arguments so malformed inputs and masked `rgba(var(--r), ...)` return `null` instead of fabricating dark colors.

### BUG-009 — Inner `.quote-text` (and `em`/`strong`) Overrides Display-Only Regex Inline `color` & `font-weight` (Resolved in Phase 3A)
- **Location:** `src/client/components/common/MarkdownView/MarkdownView.css`
- **Resolution:** Added boundary-matched foreground color (`[style^="color" i]`, `[style*=";color" i]`, `[style*=" color" i]`, `font[color]`, `[class*="bl-tone-"]`) and `font-weight` inheritance rules so explicit Display-Only HTML dialogue styles take precedence over `.quote-text`, `em`, and `strong` without colliding with `background-color`.

### BUG-010 — `displayHtml.ts` Omits `.message-*` Classes, Letting Tailwind v4 Preflight Strip Lists, Blockquotes & HRs (Resolved in Phase 3A)
- **Location:** `src/client/components/common/MarkdownView/MarkdownView.css`
- **Resolution:** Aliased bare `.message-markdown` descendant rules (`p`, `blockquote`, `hr`, `ul`, `ol`, `li::marker`) alongside `.message-*` classes (without `white-space: pre-wrap` on bare `p`) so Display-Only HTML messages retain lists, blockquotes, and scene breaks under Tailwind v4 Preflight.

### BUG-011 — Opening `Settings → Appearance` Silently Wipes Persisted `customThemeColors` from Live DOM (Resolved in Phase 3A)
- **Location:** `src/client/components/settings/AppearanceSettingsPanel.tsx`
- **Resolution:** Retained `customThemeColors` and `adaptDisplayHtmlLightMode` in `AppearanceSettingsPanel` state and forwarded both into every `applyTheme` call.

### BUG-012 — Dark-First Chat Chrome Shadows & Invisible Light-Mode Stripes/Badges (Resolved in Phase 3A)
- **Location:** `src/client/styles/variables.css`, `src/client/components/common/ChatMessageCard/ChatMessageCard.css`, `src/client/components/common/MarkdownView/MarkdownView.css`
- **Resolution:** Added `--shadow-floating`, `--shadow-floating-hover`, and `--table-row-stripe` tokens for dark/light modes, migrated floating button shadows, blockquote/table stripes, and `.message.user .message-number-badge` (`color-mix()`), and added zero-specificity `:where(.message-markdown details/summary/mark)` defaults.

### BUG-004 — `collectLorebookSegments` Dropped ST World Info Positions `3, 5, 6, 7` (Resolved)
- **Location:** `src/server/provider/promptBuilder.ts`
- **Resolution:** Replaced literal `position === 0` / `position === 1` checks with `isLorebookBeforePosition` and `isLorebookAfterPosition` to match `renderLorebookSegments` and `LorebookEntrySchema` (`0..7`).

### BUG-005 — `{{setvar}}` Storing Unknown Macros Leaked `\uE000MACRO_0\uE001` Sentinel Cross-Entry (Resolved)
- **Location:** `src/engine/macros.ts`
- **Resolution:** Unshielded sentinel placeholders inside `setvar`/`addvar` before writing into the per-turn variable map.

### BUG-006 — `renderDisplayMarkdownHtml` Emitted Unbalanced `</div>` on Attributed `<table ...>` Tags (Resolved)
- **Location:** `src/client/utils/displayHtml.ts`
- **Resolution:** Matched `<table(\s[^>]*)?>` symmetrically so both bare GFM tables and attributed HTML tables receive matching `<div class="message-table-wrap">...</div>` wrappers.

### BUG-007 — `containsHtmlMarkup` Missed Self-Closing Tags Without Whitespace (`<br/>`, `<hr/>`) (Resolved)
- **Location:** `src/client/utils/displayHtml.ts`
- **Resolution:** Updated `HTML_TAG_RE` to allow optional trailing `\/?` before `>`.

### BUG-008 — `extractJsonPayload` Stripped/Truncated `<thought>` Inside JSON Strings After Outer `<think>` Wrappers (Resolved)
- **Location:** `src/engine/jsonRepair.ts`, `src/server/provider/patchParser.ts`
- **Resolution:** Added `stripLeadingThinkBlocks` and retried direct/fenced JSON parsing after stripping only leading outer reasoning blocks before falling back to global `stripThinkBlocks`.

### BUG-001 — `<think>` CoT Blocks Poison Turn JSON Extraction & Unsurfaced `finishReason` (Resolved in Phase 0)
- **Location:** `src/engine/jsonRepair.ts`, `src/server/provider/patchParser.ts`, `src/server/openAiCompatibleProvider.ts`, `src/server/turnActions.ts`, `src/client/components/common/ChatMessageCard/ChatMessageCard.tsx`
- **Resolution:** Hardened `stripThinkBlocks` for `<think|thinking|thought|thoughts|reasoning|internal_monologue>` including orphan closing tags and unclosed truncated tags; invoked `stripThinkBlocks` inside `extractJsonPayload` and the narrative fallback; persisted `finishReason` on assistant `ChatMessage` and surfaced a `Truncated` badge when `finishReason === "length"`.

### BUG-002 — ST World Info `@Depth` Entries Silently Dropped on Import & Lorebook Depth Not Interleaved (Resolved in Phase 0–1)
- **Location:** `src/schemas/index.ts`, `src/server/provider/promptBuilder.ts`, `src/engine/promptTimeline.ts`
- **Resolution:** Widened `LorebookEntrySchema` (`position` `0..7` + `.passthrough()`) and unified `position === 2` / `position === 4` depth entries into the shared `spliceDepthInjections` timeline injector.

### BUG-003 — `ContextMeter` Goes Stale After Settings/Truncate & Blocks on `/embeddings` Retries (Resolved in Phase 0)
- **Location:** `src/client/hooks/usePlaythrough.ts`, `src/client/components/views/PlayView/PlayView.tsx`, `src/server/routes/playthroughs.ts`
- **Resolution:** Refreshed `getContextUsage` on `SettingsModal` close and `confirmTruncate`, and decoupled read-only context-usage and chapter-close estimation from live `/embeddings` network calls.
