# Known Bugs

**Next ID:** BUG-034

All tracked bugs (`BUG-001` through `BUG-033`) are resolved.

## Resolved

### BUG-033 — Prototype Property Tag Names (`constructor`, `__proto__`, `toString`) Crashed Tag Taxonomy Resolvers on `tagOverrides` (Resolved in Phase 5)
- **Location:** `src/engine/tagTaxonomy.ts` (`resolveTagStyle`, `resolveTaxonomyOverride`)
- **Resolution:** Guarded `userConfig.tagOverrides` lookup with `Object.hasOwn(overrides, norm)` and `typeof override === "string"` inside `resolveTaxonomyOverride`, and routed `resolveTagStyle` through the same helper so prototype-key tags resolve cleanly as `general`.

### BUG-032 — `tokenizeQueryText` ASCII-Only Regex Dropped Unicode/Diacritic Words During Keyword Recall (Resolved in Phase 4B)
- **Location:** `src/engine/contextBudgeting.ts`
- **Resolution:** Upgraded `tokenizeQueryText` to normalize with `.normalize("NFC")` and match Unicode letters/numbers via `/[\p{L}\p{N}]{3,}/gu`.

### BUG-031 — Non-Finite `event.turn` / `event.importance` (`NaN`) Poisoned `retrieveMemoriesVector` Sort Transitivity (Resolved in Phase 4B)
- **Location:** `src/engine/contextBudgeting.ts`
- **Resolution:** Guarded `importance` (default `3`) and `turn` (clamped `>= 0`) with `Number.isFinite` inside `scoreEventKeyword` and normalized non-finite scores to `-Infinity` before sorting.

### BUG-030 — `retrieveMemoriesVector` Did Not Trim Whitespace-Only `activeEmbeddingModel`, Silently Excluding Model-Tagged Vectors (Resolved in Phase 4B)
- **Location:** `src/engine/contextBudgeting.ts`
- **Resolution:** Normalized `const normalizedActiveModel = activeEmbeddingModel?.trim() || null;` before checking cross-model compatibility so whitespace-only strings behave identically to `null`.

### BUG-029 — `normalizeEventDraftPayload` Leaked `NaN` Importance and `-0` Turn on Malformed Drafts (Resolved in Phase 4B)
- **Location:** `src/client/engine/journalEvents.ts`
- **Resolution:** Normalized `-0` turns to `+0` and guarded `draft.importance` with `Number.isFinite` (defaulting to `3` before clamping to `1..5`).

### BUG-028 — `updateMemoryEvent` Retained Stale `embeddingModel` Provenance When Replacing `embedding` Without an Explicit Model (Resolved in Phase 4B)
- **Location:** `src/engine/memoryEvents.ts`
- **Resolution:** Cleared `updated.embeddingModel` whenever a non-empty replacement `patch.embedding` is supplied without a truthy `patch.embeddingModel`.

### BUG-027 — Corrupt `/embeddings` Vector Payloads Bypassed Validation and Threw on Persistence Instead of Returning HTTP `502` (Resolved in Phase 4B)
- **Location:** `src/server/openAiCompatibleProvider.ts`, `src/server/memoryEventActions.ts`
- **Resolution:** Validated returned embedding vectors (`Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === "number" && Number.isFinite(n))`) in `OpenAICompatibleProvider.embedTexts` (throwing when `throwOnError: true`) and defensively in `memoryEventActions.ts`, so corrupt upstream payloads cleanly fail with HTTP `502` without corrupting disk state.

### BUG-026 — `PUT /chapters/:chapterId` and `PUT /meta-summary` Returned HTTP `500` on Invalid JSON Field Types (Resolved in Phase 4A)
- **Location:** `src/server/routes/playthroughs.ts`
- **Resolution:** Switched both route body parsers from `.parse()` to `.safeParse()`, returning HTTP `400` with formatted validation details on malformed types.

### BUG-025 — `OpenAICompatibleProvider.summarizeChapter` Leaked Raw JSON into `fullSummary` When JSON `name` Was Whitespace-Only (Resolved in Phase 4A)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Defaulted empty/whitespace-only trimmed `obj.name` to `"Untitled Chapter"` and gated JSON acceptance on `if (fullSummary)` so raw JSON envelopes never leak into `fullSummary`.

### BUG-024 — `cosineSimilarity` Overflowed Extreme Magnitudes to `NaN` and Propagated `NaN` Components (Resolved in Phase 4A)
- **Location:** `src/engine/contextBudgeting.ts`
- **Resolution:** Added non-finite guards and max-absolute component rescaling per vector before accumulating dot product and norms so extreme magnitudes stay finite and `NaN`/non-finite inputs return `0`.

### BUG-023 — `recompactMetaSummaryAction` Could Resurrect a Concurrently Reverted Chapter & Overwrite Narrowed Meta-Summary (Resolved in Phase 4A)
- **Location:** `src/server/stateActions.ts`
- **Resolution:** After re-reading fresh disk state post-`compactStorySoFar`, verified all compacted `resolvedChapters` still exist in `fresh.chapters` and returned HTTP `409` if a concurrent revert/truncation dropped any of them.

### BUG-022 — `createPlaythroughFromSeed` Omitted `memoryLayers`, Leaking Future Rotated Compressed Events on Branch or Revert (Resolved in Phase 4A)
- **Location:** `src/engine/playthroughFactory.ts`
- **Resolution:** Initialized `memoryLayers: { recent: [], compressed: [] }` in `createPlaythroughFromSeed` and reset `target.memoryLayers` to empty arrays in `restoreSnapshotState` when restoring pre-rotation snapshots with `memoryLayers: undefined`.

### BUG-021 — `scoreEventKeyword` Case-Sensitivity Bug Breaks World-State Tag Matching (Resolved in Phase 4A)
- **Location:** `src/engine/contextBudgeting.ts`
- **Resolution:** Lowercased `tag` before checking `flagSet.has(lowerTag)` so capitalized world-state tags receive the `+4` retrieval bonus consistently.

### BUG-020 — 60-Event Rotation Drops High-Importance Milestones & Blinds Flesh-Out / Tag-Suggestion Readers (Resolved in Phase 4A)
- **Location:** `src/engine/contextBudgeting.ts`, `src/server/stateActions.ts`, `src/server/routes/playthroughs.ts`
- **Resolution:** Exported shared `getAllMemoryEvents` (deduplicated across compressed/recent/live layers with live winning) for `buildFleshOutStoryContext(scope: "timeline")`, `POST /suggest-tags`, compaction, and retrieval; updated `rotateMemoryEvents` to preserve `importance >= 4` milestones ahead of routine events while staying within the 50-event compressed cap and preserving chronological order.

### BUG-019 — Chapter Re-Summarize Targets Wrong Chapter in Archive View, Ignores Compacted Meta-Summaries, & Failed Compaction Drops Chapters (Resolved in Phase 4A)
- **Location:** `src/engine/chapterLifecycle.ts`, `src/server/stateActions.ts`, `src/server/routes/playthroughs.ts`, `src/client/components/views/PlayView/ChatPanel.tsx`, `src/client/components/views/PlayView/InfoPanel/JournalChaptersCard.tsx`
- **Resolution:** Resolved `previousChapter` relative to `viewingChapterId` via `findPreviousChapterForOpening`; moved `target.chapterIds` updates inside the `try` block of `foldOldestChaptersIntoMetaSummaries` so failed folds stay pending; added derived `metaSummaryIsStale` / `pendingCompactionChapters` and an explicit **Re-compact Earlier Story** (`POST /meta-summary/recompact`) + inline edit flow in `JournalChaptersCard`.

### BUG-018 — `Edit → Delete up to here` Inside an Archived Chapter Transcript Corrupts History (Resolved in Phase 4A)
- **Location:** `src/client/components/common/ChatMessageCard/ChatMessageCard.tsx`, `src/client/hooks/usePlaythrough.ts`, `src/server/turnActions.ts`, `src/engine/chapterLifecycle.ts`
- **Resolution:** Hidden `Delete up to here` when `isViewingArchive` is true, invoked `reconcileChaptersAfterTruncation` inside `truncateChat`, and cleared `viewingChapterId` plus transient edit/modal targets via shared `clearTransientViewState()`.

### BUG-017 — Branching from an Archived Chapter Leaves Kept Messages Permanently Hidden & Opens Blank/Locked (Resolved in Phase 4A)
- **Location:** `src/server/store.ts`, `src/engine/chapterLifecycle.ts`, `src/client/hooks/usePlaythrough.ts`
- **Resolution:** Invoked `reconcileChaptersAfterTruncation(clone, { unarchiveTrailingChapter: true })` inside `branchPlaythroughRecord` so branching mid-chapter or at the end of a closed chapter un-archives surviving messages (`hidden = false`, clears orphaned `chapterId` tags) and cleared `viewingChapterId` inside `resetTurnState` and `loadPlaythrough`.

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
