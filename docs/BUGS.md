# Known Bugs

**Next ID:** BUG-009

All tracked bugs (`BUG-001` through `BUG-008`) are resolved.

## Resolved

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
