# Known Bugs

**Next ID:** BUG-109

## Open

_(None currently tracked — all Phase 5.6, Phase 6C, Phase 6D, Phase 7, Phase 8A, Phase 8B, and Pre-Phase-9 Simplification bugs `BUG-059`–`BUG-108` are resolved.)_

## Resolved

### BUG-108 — `POST /api/playthroughs/generate` Rejected Explicit `presetId: null` with HTTP 500 (Resolved in Pre-Phase-9 Simplification)
- **Location:** `src/server/routes/playthroughs.ts`
- **Resolution:** Updated `GenerateBody.presetId` to `z.string().nullable().optional()` and switched request validation to `parseRouteBody(...)` so explicit `presetId: null` resolves the unpinned Working Prompt Config and malformed bodies return HTTP 400.

### BUG-107 — `applyViewPreferencesPatch` Updated `viewPreferences.chat` Without Syncing Top-Level `preferencesStore.chat` (Resolved in Pre-Phase-9 Simplification)
- **Location:** `src/client/stores/preferencesStore.ts`
- **Resolution:** Updated `applyViewPreferencesPatch` to synchronize top-level `state.chat` with `nextView.chat`, mark patched keys in `touchedChatKeys`, and invoke `deps.applyMessageFontSize` when `patch.chat.messageFontSize` changes.

### BUG-106 — `exportPlaythroughArchive(..., { includeTimelines: true })` Shipped Unstripped Legacy Snapshot Embeddings on Child Branches (Resolved in Pre-Phase-9 Simplification)
- **Location:** `src/server/playthroughArchive/playthroughPackage.ts`
- **Resolution:** Invoked `stripSnapshotEmbeddings(pt)` on every exported record (root and child timelines) before serializing JSON entries into `.blplay.zip`.

### BUG-105 — `extractChatChoice` and `runStructuredCompletion` Threw Uncaught `TypeError` on Non-String `message.content` (Resolved in Pre-Phase-9 Simplification)
- **Location:** `src/server/provider/structuredCompletion.ts`
- **Resolution:** Added `extractMessageContent(content)` to safely coerce string or OpenAI text-part-array payloads (returning `""` for non-string values like numbers) and guarded `choices` / `finish_reason` in both `extractChatChoice` and `runStructuredCompletion`.

### BUG-104 — `StorySearchBar` Labeled Visible `role: "system"` Search Hits as `"Narrator"` Instead of `"System"` (Resolved in Phase 8B)
- **Location:** `src/client/components/views/PlayView/StorySearchBar.tsx`, `src/engine/storyExport.ts`
- **Resolution:** Exported `speakerLabel` from `src/engine/storyExport.ts` and reused it in `StorySearchBar.tsx` so user, assistant, and system search hits display consistent speaker badges (`<playerName>`, `Narrator`, `System`).

### BUG-103 — `isStructurallyEqual` Was Asymmetric for `undefined` vs `null` Object Properties in `didPromptContextChange` (Resolved in Phase 8B)
- **Location:** `src/client/stores/playthroughLifecycleActions.ts`
- **Resolution:** Tightened null/undefined handling in `isStructurallyEqual` to strict `a === b` whenever either side is `null` or `undefined`, making structural prompt-context comparison strictly symmetric while still ignoring omitted/`undefined` optional keys and non-prompt `embedding`/`embeddingModel`/`images` fields.

### BUG-102 — Whitespace-Only Chapter `fullSummary` Suppressed `shortDescription` Fallback in Story Export (Resolved in Phase 8B)
- **Location:** `src/engine/storyExport.ts`
- **Resolution:** Changed chapter summary resolution in `groupStoryMessages` to `ch.fullSummary?.trim() || ch.shortDescription?.trim() || undefined` so whitespace-only `fullSummary` falls back cleanly to `shortDescription` in both `.md` and `.txt` exports.

### BUG-101 — `retryAssistantTurn` Omitted `hasConcurrentGameplayStateConflict`, Allowing Mid-Retry Inventory/Player/Cast Edits to Be Overwritten (Resolved in Phase 8B)
- **Location:** `src/server/turnActions.ts`
- **Resolution:** Added `hasConcurrentGameplayStateConflict(onDisk, playthrough)` to `retryAssistantTurn`'s locked commit guard so concurrent inventory, player, world-state, or cast edits return `409 Conflict` instead of being clobbered on commit.

### BUG-100 — Concurrent `world-state-action` Edits Were Silently Overwritten by In-Flight `POST /api/turn` / `/api/turn/stream` Commits (Resolved in Phase 8B)
- **Location:** `src/server/turnActions.ts`, `src/server/routes/turns.ts`
- **Resolution:** Included `worldState` in `hasConcurrentGameplayStateConflict(onDisk, baseline)` so concurrent world-state mutations during an in-flight turn or retry return `409 Conflict` cleanly instead of being overwritten by stale baseline state.

### BUG-099 — `migratePlaythrough` v1 → v2 Threw Uncaught `TypeError` on Corrupt `worldState` or `null` `characters` (Resolved in Phase 8A)
- **Location:** `src/server/dataMigrations.ts`
- **Resolution:** Guarded `Array.isArray(stateObj.worldState)` before migrating `flags`/`quests` (leaving corrupt non-array `worldState` for `PlaythroughSchema.safeParse` rejection), filtered valid character objects before extracting `activeCharacters` IDs across root and snapshots, guarded non-object raw inputs, and wrapped `runChain` in `try/catch` returning `{ ok: false, reason }` so corrupt saves quarantine cleanly.

### BUG-098 — `checkTiming` Blocked Active `sticky` Entries Whenever `cooldown > 0` Was Also Set (Resolved in Phase 8A)
- **Location:** `src/engine/lorebookScanner.ts`
- **Resolution:** Allowed `checkTiming` to pass immediately when `timing && timing.stickyCount > 0` so active sticky turns complete before `cooldownRemaining` suppresses re-activation.

### BUG-097 — Lorebook Entries with `delay > 0` Were Permanently Locked Out Across Turns (Resolved in Phase 8A)
- **Location:** `src/engine/lorebookScanner.ts`
- **Resolution:** Retained a `delayRemaining: 0` timing marker in `advanceEntryTimingState` once a `delay > 0` entry finishes waiting instead of dropping the state to `null` (which caused `checkTiming` to treat `undefined` as an unstarted delay lockout on the next turn).

### BUG-096 — `LorebookEditor` Split Regex Keys on Commas, Snapped Empty Numeric Inputs & Exported Stale Entry Edits (Resolved in Phase 8A)
- **Location:** `src/client/engine/lorebookEntries.ts`, `src/client/components/library/editor/lorebook/LorebookEditor.tsx`, `src/client/components/library/editor/lorebook/NumericDraftInput.tsx`, `src/engine/lorebookScanner.ts`
- **Resolution:** Switched `splitLorebookKeys` / `joinLorebookKeys` to newline-only splitting when `useRegex` is enabled (returning `false` on invalid regexes instead of silent substring fallback + surfacing inline regex error banners), extracted `NumericDraftInput` preserving empty focused drafts and syncing external props, added `!lorebook.name.trim()` guard to `Save Entry`, and routed Save/Export/Scan Tester through a single memoized `effectiveLorebook = mergeLorebookEntryDraft(...)`.

### BUG-095 — Cross-Lorebook Numeric UID Collisions in `lorebookTimingStates` (Resolved in Phase 8A)
- **Location:** `src/engine/lorebookScanner.ts`, `src/server/provider/promptBuilder.ts`, `src/server/turnActions.ts`, `src/server/stateActions.ts`
- **Resolution:** Keyed timing states canonically as `${lorebookId}:${entry.uid}` via `updateLorebookTimingRecord` (with automatic read fallback from legacy bare numeric UID keys) and unified detach/concurrent-merge pruning through `pruneLorebookTimingStates`.

### BUG-094 — Post-Turn Lorebook Re-Scan Ignored Lorebook Defaults & Re-Rolled Probability (Resolved in Phase 8A)
- **Location:** `src/server/turnActions.ts`, `src/server/provider/promptBuilder.ts`, `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Eliminated the second post-turn `scanLorebooks` call in `executeTurn`, committing `nextLorebookTimingStates` directly from `assembleTurnPrompt` → `ProviderTurn` (with a single pre-push `assembleTurnPrompt` fallback for `MockProvider`/stubs that don't assemble prompts).

### BUG-093 — Lorebooks Missed Current User Turn Input (1-Turn Trigger Lag) (Resolved in Phase 8A)
- **Location:** `src/server/provider/promptBuilder.ts`, `src/server/turnActions.ts`
- **Resolution:** Moved `collectLorebookSegments` after Prompt-Only Regex inside `assembleTurnPrompt` and appended `{ role: "user", content: effectiveInputRaw }` (whenever non-blank) to `scanMessages` so keywords in the player's current input activate immediately on turn 1.

### BUG-092 — `sendTurnStream` Discarded Already-Received `event: done` When Trailing `reader.read()` Threw `AbortError` (Resolved in Phase 7)
- **Location:** `src/client/api/playthroughs.ts`
- **Resolution:** Added an `if (finalResponse) return finalResponse;` guard at the top of `sendTurnStream`'s `catch` block (after cancelling the reader) so a late client abort after a committed `event: done` payload landed preserves the server-committed turn.

### BUG-091 — Invalid Numeric `error.status` (e.g. `0`) Shadowed Valid HTTP `error.code` (e.g. `401`) in `extractUpstreamError` (Resolved in Phase 7)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Validated candidate HTTP error statuses (`Number.isInteger(v) && v >= 400 && v <= 599`) before choosing `obj.status` over `obj.code` so `401`/`403`/`429` error envelopes preserve `NonRetryableHttpError` classification.

### BUG-090 — Leading Orphan `</think>` Before JSON Stripped Inner `<thought>...</thought>` Prose in `extractJsonPayload` (Resolved in Phase 7)
- **Location:** `src/engine/jsonRepair.ts`
- **Resolution:** Added leading orphan closing reasoning tags (`<\\/(?:${THINK_TAG_NAMES})\\s*>`) to `LEADING_CLOSED_THINK_RE` inside `stripLeadingThinkBlocks` so `extractJsonPayload` parses JSON on the first pass without stripping inner `<thought>` story tags.

### BUG-089 — Escaped JSON Object Keys Corrupted Depth-1 `"narrative"` Matching in `createTurnStreamParser` (Resolved in Phase 7)
- **Location:** `src/engine/turnStreamParser.ts`
- **Resolution:** Decoded standard RFC 8259 JSON escapes and `\uXXXX` unicode escapes while accumulating depth-1 object keys so `"narr\u0061tive"` matches `"narrative"` and `"nar\rative"` never false-matches.

### BUG-088 — Multi-Line JSON Opening on a Markdown Fence Header Line Dropped Its First Line During Streaming (Resolved in Phase 7)
- **Location:** `src/engine/turnStreamParser.ts`
- **Resolution:** Evaluated `SINGLE_LINE_FENCE_JSON_RE` ahead of `eolIdx` in `drainPreambleAndThink` so fences like ```` ```json {"narrative":"...",\n"choices":[]}``` ```` strip only the fence header and stream the opening JSON line verbatim.

### BUG-087 — Split Self-Closing `<think/>` and Split Closing `</think >` Tags Leaked Raw Markup into `plain_text` Stream (Resolved in Phase 7)
- **Location:** `src/engine/turnStreamParser.ts`
- **Resolution:** Updated `couldBeLeadingThinkTagPrefix` to retain opening tag prefixes ending in `/` (`<think/`) and closing tag prefixes with trailing whitespace (`</think `) in preamble until `>` arrives.

### BUG-086 — `AvatarBadge` Allowed Negative Numeric `size` Values in Inline Dimensions (Resolved in Phase 6D)
- **Location:** `src/client/components/base/AvatarBadge/AvatarBadge.tsx`
- **Resolution:** Clamped finite numeric `size` values in `resolveSizePx` to `Math.max(16, size)` (defaulting non-finite numbers to `36`) so inline `width`/`height` styles stay positive.

### BUG-085 — `CharacterAvatar` Omitted `.trim()` Before Extracting Fallback Initial Letter (Resolved in Phase 6D)
- **Location:** `src/client/components/base/CharacterAvatar/CharacterAvatar.tsx`
- **Resolution:** Trimmed `displayName` before taking `.charAt(0).toUpperCase() || "?"` so leading or whitespace-only names render a real initial or `"?"` instead of `" "`.

### BUG-084 — `resolveModelInfo` Stripped Provider Prefix Before Matching `ollama`/`openrouter` & Checked `"llama"` Before `"ollama"` (Resolved in Phase 6D)
- **Location:** `src/client/components/base/ModelIcon/ModelIcon.tsx`
- **Resolution:** Extracted `classifyModelFamily()` checking `"ollama"` ahead of `"llama"` and falling back to full model string matching when the stripped model segment resolves to `"generic"`.

### BUG-083 — `resolveModelInfo` Returned Empty `displayName` on Trailing-Slash Inputs (`"openai/"`, `"/"`) (Resolved in Phase 6D)
- **Location:** `src/client/components/base/ModelIcon/ModelIcon.tsx`
- **Resolution:** Split slash-delimited model strings by trimming and filtering empty segments, falling back to `"AI Model"` when no non-empty segments exist.

### BUG-082 — `ModelBadge` Rendered a Blank-Title `"AI Model"` Chip for Whitespace-Only `model` Strings (Resolved in Phase 6D)
- **Location:** `src/client/components/base/ModelIcon/ModelIcon.tsx`
- **Resolution:** Guarded `ModelBadge` with `if (!model?.trim()) return null;`.

### BUG-081 — Interactive `AvatarBadge` (`role="button"`) Ignored `Enter` and `Space` Keyboard Activation (Resolved in Phase 6D)
- **Location:** `src/client/components/base/AvatarBadge/AvatarBadge.tsx`
- **Resolution:** Added an `onKeyDown` handler when `onClick` is provided that prevents default scroll and activates the button on `Enter` or `Space`.

### BUG-080 — `StatusMessage` with `variant="inline"` + `autoCollapseDetail` Silently Truncated Content Without Disclosure (Resolved in Phase 6D)
- **Location:** `src/client/components/base/StatusMessage/StatusMessage.tsx`
- **Resolution:** Scoped `autoCollapseDetail` truncation to `variant === "banner"` so inline status messages never silently discard text without a Details button.

### BUG-079 — `TagRow` `useEffect` Clamped Measured `visibleCount` Upward to `resolvedInitialMax` on Narrow `tags` Updates (Resolved in Phase 6D)
- **Location:** `src/client/components/base/TagRow/TagRow.tsx`
- **Resolution:** Restricted the upward fallback clamp in `useEffect` to pre-measurement (`!isClient`), clamping only downward (`Math.min(prev, tags.length)`) once client `useLayoutEffect` measurement is active.

### BUG-078 — `ContextMeter` Leaked `document` `pointerdown` Listener & Resurrected Pinned Tooltip When `tokenUsage` Became `null` (Resolved in Phase 6D)
- **Location:** `src/client/components/common/ContextMeter/ContextMeter.tsx`
- **Resolution:** Added a reset `useEffect` clearing `isPinned` and `activeSegment` whenever `tokenUsage` becomes `null` and guarded the `pointerdown` listener registration on `isPinned && Boolean(tokenUsage)`.

### BUG-077 — `ContextMeter` Divided by Zero on `contextWindow <= 0`, Emitting `NaN%` / `Infinity%` and Non-Finite Segment Widths (Resolved in Phase 6D)
- **Location:** `src/client/components/common/ContextMeter/ContextMeter.tsx`
- **Resolution:** Normalized `safeWindow = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 0` and guarded percentage, segment width, and remaining-space calculations against zero/negative windows.

### BUG-076 — `ErrorBoundary.componentDidUpdate` Omitted `prevState.hasError` Guard, Causing Double-Throw When Navigating to a Broken View (Resolved in Phase 6C)
- **Location:** `src/client/components/common/ErrorBoundary/ErrorBoundary.tsx`
- **Resolution:** Tracked `hasError: boolean` in state and guarded `componentDidUpdate(prevProps, prevState)` with `prevState.hasError && this.state.hasError` so a newly mounted throwing child with changed `resetKeys` does not immediately reset and throw twice.

### BUG-075 — `ErrorBoundary.render()` Used Truthiness (`!error`) Instead of Explicit `hasError`, Bypassing Fallback on Falsy Throws (Resolved in Phase 6C)
- **Location:** `src/client/components/common/ErrorBoundary/ErrorBoundary.tsx`
- **Resolution:** Switched `ErrorBoundaryState` to `{ hasError: boolean; error: unknown }` so falsy thrown values (such as `""`) render the fallback UI cleanly instead of re-rendering broken children.

### BUG-074 — `createPreferencesStore.resetForTests()` Zeroed `taxonomyVersion` and Lacked a Hydration Epoch Fence (Resolved in Phase 6C)
- **Location:** `src/client/stores/preferencesStore.ts`
- **Resolution:** Added monotonic `hydrateVersion` fencing in `hydratePreferences()` and incremented both `hydrateVersion` and `taxonomyVersion` inside `resetForTests()` so pre-reset pending promises cannot clobber post-reset state.

### BUG-073 — `createPlaythroughStore.resetForTests()` Zeroed `loadSeq` and `contextUsageSeq`, Enabling Pre-Reset Pending Promise Collisions (Resolved in Phase 6C)
- **Location:** `src/client/stores/playthroughStore.ts`
- **Resolution:** Updated `resetForTests()` to monotonically advance `beginPlaythroughLoad(runtime.session)`, `advancePlaythroughSession(runtime.session, null)`, and `runtime.contextUsageSeq += 1` instead of zeroing counters.

### BUG-072 — `parseStRegexArray` Leaked `-0` for Fractional Negative Depths via `Math.trunc(-0.5)` (Resolved in Phase 6C)
- **Location:** `src/engine/regexEngine.ts`
- **Resolution:** Normalized truncated `minDepth` and `maxDepth` values with `Math.trunc(val) || 0` so `-0` becomes canonical `0`.

### BUG-071 — `resolveDraft` Let Corrupt `draftUpdatedAt` (`NaN`) Beat Valid Local Drafts (Resolved in Phase 6C)
- **Location:** `src/client/engine/playthroughSession.ts`
- **Resolution:** Guarded `new Date(draftUpdatedAt).getTime()` with `Number.isFinite(parsedServerAt) ? parsedServerAt : 0` so unparseable server timestamps never poison `local.at > serverAt`.

### BUG-070 — `readLocalDraft` Accepted Non-Finite `Infinity` Timestamps, Permanently Poisoning `resolveDraft` (Resolved in Phase 6C)
- **Location:** `src/client/engine/playthroughSession.ts`
- **Resolution:** Added `!Number.isFinite(parsed.at)` rejection in `readLocalDraft` so non-finite timestamps return `null`.

### BUG-069 — `parseOptionalSeed("-0")` Returned Negative Zero (`-0`) Instead of Canonical `0` (Resolved in Phase 5.6)
- **Location:** `src/client/engine/editorDrafts.ts`
- **Resolution:** Normalized `parsed === 0 ? 0 : parsed` so `parseOptionalSeed("-0")` returns positive `0` (`Object.is(value, 0) === true`).

### BUG-068 — `parseContentDispositionFilename` Trimmed Before Stripping NUL/CR/LF, Leaking Whitespace Filenames (Resolved in Phase 5.6)
- **Location:** `src/client/utils/download.ts`
- **Resolution:** Updated `stripPathSeparators` to strip `[\r\n\0]` before calling `.trim()`, so control-character-wrapped whitespace falls back cleanly to the default filename.

### BUG-067 — `personaSlugs` / `characterSlugs` / `listCharacterTemplates` Scanned Timestamped `.bak.<ts>` Quarantine Folders (Resolved in Phase 5.6)
- **Location:** `src/server/store.ts`
- **Resolution:** Replaced `!e.name.endsWith(".bak")` with `!isBackupEntryName(e.name) && !isTempEntryName(e.name)` across `personaSlugs`, `characterSlugs`, and `listCharacterTemplates` so repeated delete-and-recreate cycles never scan `.bak.<timestamp>` folders.

### BUG-066 — `createPersonaRecord` Allowed Alphabetical Default Hijack When Sole Persona Passed `isDefault: false` (Resolved in Phase 5.6)
- **Location:** `src/server/store.ts`
- **Resolution:** Changed `wantDefault` to `Boolean(initial?.isDefault) || personas.length === 0` so the first/sole persona always persists `defaultPersonaId` in `user-settings.json`.

### BUG-065 — `truncateChat` Bypassed `planDeletion` and Left Synthetic Hidden Continue AI Prompts Dangling (Resolved in Phase 5.6)
- **Location:** `src/server/turnActions.ts`
- **Resolution:** Wired `planDeletion(playthrough, messageId)` into `truncateChat` (`deleteFrom(playthrough, plan.truncationIndex)`) so truncating a Continue AI assistant bubble also folds in its paired synthetic `hidden: true` user instruction.

### BUG-064 — `GET /api/characters/:id/avatar?type=bogus` Used Unwrapped Zod `.parse()`, Returning HTTP 500 (Resolved in Phase 5.6)
- **Location:** `src/server/routes/characters.ts`
- **Resolution:** Migrated query validation onto shared `parseRouteBody(..., "character avatar query")` so invalid `type` values return HTTP `400`.

### BUG-063 — `PersonaLibrary` / `PersonaEditor` Discarded Unsaved Edits Without Confirmation (Resolved in Phase 5.6)
- **Location:** `src/client/components/library/editor/persona/PersonaEditor.tsx`, `src/client/components/library/PersonaLibrary.tsx`, `src/client/engine/editorDrafts.ts`
- **Resolution:** Extracted full-field `isPersonaFormDirty`, wired `unsavedGuardRef` + `<ConfirmModal>` across Back to List, Cancel, Dialog Close, and Escape, keyed editor resets on `persona?.id ?? "new"`, and added rollback on failed default-persona toggles.

### BUG-062 — `CharacterEditor` Error Badge Misclassification, Creation Banner Wipe & Non-Atomic Create Stubs (Resolved in Phase 5.6)
- **Location:** `src/client/components/library/editor/character/CharacterEditor.tsx`, `src/client/components/library/editor/persona/PersonaEditor.tsx`, `src/server/store.ts`, `src/server/routes/characters.ts`, `src/server/routes/personas.ts`
- **Resolution:** Replaced `isStatusError` substring checks with structured `EditorStatus`, preserved post-create banners across `"new"` → `savedId`, deferred `setInitialForm` until after `await onSaved`, and extended `POST /api/characters` & `POST /api/personas` (with `ClothingItemSchema` + `parseRouteBody`) into atomic single-request creates.

### BUG-061 — Image Generation & Prompt Re-Run Errors Hidden Behind Open `ImagePromptModal` (Resolved in Phase 5.6)
- **Location:** `src/client/components/views/PlayView/ImagePromptModal.tsx`, `src/client/components/views/PlayView/InfoPanel/CharacterPortraitModal.tsx`, `src/client/components/views/PlayView/ChatPanel.tsx`, `src/client/hooks/usePlaythrough.ts`
- **Resolution:** Added inline `<StatusMessage tone="err">` + `disabled={generating}` close guard to `ImagePromptModal`, kept the modal open during modal-triggered generation until success, split `promptError` from parent error state in `CharacterPortraitModal`, and aborted in-flight portrait prompt re-runs on modal close.

### BUG-060 — `DetailedCharacterEditor` Silently Discarded Cleared Fields (Resolved in Phase 5.6)
- **Location:** `src/client/components/views/PlayView/InfoPanel/DetailedCharacterEditor.tsx`, `src/client/components/views/PlayView/InfoPanel/CharsTab.tsx`, `src/client/engine/editorDrafts.ts`, `src/server/routes/characters.ts`
- **Resolution:** Extracted `detailedCharacterFormToPayload` emitting explicit `""` for cleared optional fields, removed `"Stranger"` re-injection on empty `storyRole`, re-baselined `initialForm` with normalized fields & derived clothing, resolved `liveEditingChar` in `CharsTab`, and reused `ClothingItemSchema` on `EditCharacterBody.clothing` so `state` is preserved.

### BUG-059 — Cross-Playthrough Async Overwrite & Unaborted Turn/Image Requests on Switch (Resolved in Phase 5.6)
- **Location:** `src/client/engine/playthroughSession.ts`, `src/client/hooks/usePlaythrough.ts`, `src/client/components/views/PlayView/ChatPanel.tsx`, `src/client/components/views/PlayView/PlayView.tsx`
- **Resolution:** Introduced a monotonic `sessionEpoch` + per-slot (`turn`/`image`/`action`) + `loadSeq` fence, aborted all in-flight controllers and cleared transient/modal state in `resetTurnState`/`loadPlaythrough`, preserved in-flight `sendingMessage` drafts via `resolveDraftToFlushOnSwitch`, unified `isImageActionBusy` across all image actions, fenced `ChatPanel` local overlays, and routed `PlayView`'s last-playthrough delete through `resetTurnState(null, [], { skipDraftFlush: true })`.

### BUG-058 — `POST /api/playthroughs/:id/suggest-tags` Transcript Budget Bypass (`<= 4` Messages) & Spurious Omission Banner (Resolved in Phase 5.5)
- **Location:** `src/server/routes/playthroughs.ts`
- **Resolution:** Enforced `MAX_CHAT_CHARS = 24,000` even when `formatted.length <= 4` (tail-slicing with omission header), and gated the omission banner on `omitted > 0` when `formatted.length > 4`.

### BUG-057 — `POST /api/playthroughs/:id/close-chapter` Called `provider.summarizeChapter` Before Enforcing 6-Message Minimum (Resolved in Phase 5.5)
- **Location:** `src/server/routes/playthroughs.ts`, `src/server/stateActions.ts`
- **Resolution:** Exported shared `MIN_CHAPTER_MESSAGES = 6` and `collectCloseableChapterMessages(playthrough)` and enforced `< 6` messages (HTTP `400`) in `/close-chapter` before calling `provider.summarizeChapter`.

### BUG-056 — `PUT /api/playthroughs/:id/player` Accepted Empty / Whitespace-Only Player Name (Resolved in Phase 5.5)
- **Location:** `src/server/routes/playthroughs.ts`
- **Resolution:** Tightened `EditPlayerBody.name` to `z.string().trim().min(1, "Player name cannot be empty").optional()` and parsed via `parseRouteBody`, returning HTTP `400` without mutating the stored name.

### BUG-055 — 8 Auxiliary Playthrough Routes Used Unwrapped Zod `.parse()`, Returning HTTP `500` Instead of `400` (Resolved in Phase 5.5)
- **Location:** `src/server/routes/playthroughs.ts`, `src/server/routes/helpers.ts`
- **Resolution:** Added shared `parseRouteBody(schema, raw, reply, label)` helper in `routes/helpers.ts` and migrated all 8 auxiliary playthrough routes (plus lorebook routes) off unwrapped `.parse()`.

### BUG-054 — `buildFleshOutStoryContext` Boundary Leaks (`recentCount <= 0` & Empty `character.name`) (Resolved in Phase 5.5)
- **Location:** `src/server/stateActions.ts`
- **Resolution:** Guarded `scope: "recent"` with `count > 0 ? ...slice(-count) : []` and gated timeline character-name matching on `charNameLower.length > 0`.

### BUG-053 — `generateNewCharacterAction` Persisted Blank Detailed Templates and Malformed Blank Clothing Items (Resolved in Phase 5.5)
- **Location:** `src/server/stateActions.ts`
- **Resolution:** Validated `normalizedContentSectionNames(rawSheet).length > 0` on `tier: "detailed"` (returning HTTP `502` on blank/sectionless sheets) and stripped clothing entries with empty trimmed `slot` or `name`.

### BUG-052 — `generateNewCharacterAction` Duplicate-Name Collision Counter Stalled at `(2)` (Resolved in Phase 5.5)
- **Location:** `src/server/stateActions.ts`
- **Resolution:** Replaced the single `if` check with a `while (existingNames.has(...))` increment loop so 3rd+ duplicate names increment cleanly (`(2)`, `(3)`, `(4)`, ...).

### BUG-051 — `fleshOutCharacterAction` Overwrote Turn 0 Pre-Turn Snapshot, Leaking Turn-1 Characters on `retryAssistantTurn` (Resolved in Phase 5.5)
- **Location:** `src/server/stateActions.ts`
- **Resolution:** Removed the `?? snapshotsList[snapshotsList.length - 1]` fallback in both `fleshOutCharacterAction` and `revertToSimpleCharacterAction` so pre-turn snapshots from earlier turns are never mutated.

### BUG-050 — `extractSheetContentFromOutput` Greedy Broken-Envelope Regex Captured Trailing Sibling JSON Properties (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Replaced the greedy broken-envelope regex with prefix + sibling-key boundary detection (`"\s*,\s*"[A-Za-z_][\w-]*"\s*:`) before falling back to closing `"}` extraction.

### BUG-049 — `compactStorySoFar` Never Stripped `<think>` Blocks, Leaking Reasoning into `Earlier Story` (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Applied `stripThinkBlocks(rawContent).trim()` inside `compactStorySoFar` so `<think>...</think>` blocks are stripped and unclosed `<think>`-only outputs throw an empty-response error.

### BUG-048 — `generateNewCharacter` Accepted Empty `{}` as `"Mysterious Stranger"` and Detailed Tier Missing `sheetContent` (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Required a non-empty `name` (rejecting `{}`), filtered blank clothing items, and threw an actionable error on `tier: "detailed"` when neither `sheetContent` nor `content` is present.

### BUG-047 — `parseTagsFromModelOutput` Mangled Apostrophes Inside Top-Level JSON Arrays (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Attempted strict `JSON.parse` and `parseStrictOrRepaired` on Strategy 2 `[...]` matches before falling back to single-quote replacement, preserving apostrophes like `"hero's_blade"`.

### BUG-046 — `requestTagsFromMessages` Swallowed `401`, `TimeoutError`, and `AbortSignal` into Duplicate Attempt 2 (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Checked `signal?.aborted` upfront and rethrew immediately inside Attempt 1's `catch` on `signal?.aborted`, `TimeoutError`, or `NonRetryableHttpError`.

### BUG-045 — `requestTagsFromMessages` Leaked OpenAI Envelope JSON Keys as Tags When `content` Was `null` (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Unified response parsing in `extractTagContent(rawText)` so parsed OpenAI `"choices"` envelopes never fall back to `rawText` when `content` is `null`.

### BUG-044 — `requestWithRetry` Re-Sent Stripped Optional Parameters on Validation Retry AND Retried Non-Retryable 4xx Errors (Resolved in Phase 5.5)
- **Location:** `src/server/provider/openaiClient.ts`
- **Resolution:** Reassigned local `body = fallbackBody` on 400/422/404 capability strip (without mutating the caller's `body`), and introduced `NonRetryableHttpError` so non-retryable HTTP statuses (`401`/`403`/failed fallback) break out of the retry loop immediately.

### BUG-043 — `buildLorebookContext` Crashed on Malformed `entries: undefined` and Duplicated Repeated `lorebookIds` (Resolved in Phase 5.5)
- **Location:** `src/server/lorebookContext.ts`
- **Resolution:** Deduplicated `lorebookIds` via `new Set(lorebookIds)` and guarded `lb.entries && typeof lb.entries === "object"` before `Object.values`.

### BUG-042 — `buildLorebookContextFromEntries` Bypassed Budget on `NaN` and Emitted Bare Header on `budgetChars = 0` Empty Entries (Resolved in Phase 5.5)
- **Location:** `src/server/lorebookContext.ts`
- **Resolution:** Guarded `Number.isFinite(budgetChars) && budgetChars > 0` in `lorebookBudgetChars` / `buildLorebookContextFromEntries` and skipped blank-content entries.

### BUG-041 — Substring URL Matching in `resolveTextProviderSource` Misclassified Localhost Proxy URLs (Resolved in Phase 5.5)
- **Location:** `src/engine/textProviderSources.ts`
- **Resolution:** Parsed `URL.hostname` via `extractUrlHostname` and matched exact/suffix cloud hostnames so localhost proxy URLs resolve to `"openai_compatible"`.

### BUG-040 — Prototype-Key & Unknown-Source Crashes in `textProviderSources.ts` (Resolved in Phase 5.5)
- **Location:** `src/engine/textProviderSources.ts`
- **Resolution:** Replaced `in` checks and unchecked indexing with `Object.hasOwn(TEXT_PROVIDER_SOURCES, ...)` across `resolveTextProviderSource`, `isParamSupportedBySource`, and `getSourceParamSpec`.

### BUG-039 — `PlayerTab` Swallowed All Condition/Flag Save Failures (Resolved in Phase 5.5)
- **Location:** `src/client/components/views/PlayView/InfoPanel/PlayerTab.tsx`
- **Resolution:** Consolidated all 6 condition/flag handlers into a shared `runPlayerEdit` helper with `try/catch/finally` and a dismissible inline error banner.

### BUG-038 — `CloseChapterModal` Was Uncancellable and Swallowed Chapter-Opening Turn Failures (Resolved in Phase 5.5)
- **Location:** `src/client/components/modals/CloseChapterModal.tsx`, `src/client/components/views/PlayView/InfoPanel/JournalChaptersCard.tsx`, `src/client/api/playthroughs.ts`, `src/server/stateActions.ts`, `src/server/routes/playthroughs.ts`
- **Resolution:** Wired `AbortSignal` through `closeChapter` / `resummarizeChapter` with an active Cancel button during loading, and returned non-fatal `warnings?: string[]` from `closeChapterAction` / `POST /close-chapter` surfaced as a dismissible banner in `JournalChaptersCard`.

### BUG-037 — `SimpleCharacterEditor` "Flesh Out" Silently Discarded Unsaved Edits (Resolved in Phase 5.5)
- **Location:** `src/client/components/views/PlayView/InfoPanel/SimpleCharacterEditor.tsx`
- **Resolution:** Made `handleSave` return `Promise<boolean>` and updated **Flesh Out** (labeled **Save & Flesh Out** when dirty) to save unsaved edits before closing and launching Flesh Out, staying open with inline errors if save fails.

### BUG-036 — `LorebookEditor` Blocked Entering `0` on Order/Depth/Probability and Dialog Close Dropped Unsaved Edits (Resolved in Phase 5.5)
- **Location:** `src/client/engine/lorebookEntries.ts`, `src/client/components/library/editor/lorebook/LorebookEditor.tsx`, `src/client/components/library/LorebookLibrary.tsx`
- **Resolution:** Extracted pure `lorebookEntries.ts` helpers with `parseNonNegativeInt` / `parseNullableNonNegativeInt` so `0` (including `@Depth 0`) is preserved, exposed ST `@Depth` position `4` (plus imported `3`/`5`/`6`/`7`), and wired `onDirtyChange` into `LorebookLibrary`'s dialog close confirmation guard.

### BUG-035 — Auxiliary AI `max_tokens` Starvation and Silent Truncated-JSON Chapter Archival (Resolved in Phase 5.5)
- **Location:** `src/server/openAiCompatibleProvider.ts`
- **Resolution:** Fixed `generateNewCharacter` to `Math.max(4000, this.config.maxTokens)`, raised `summarizeChapter` & `compactStorySoFar` floors to `Math.max(2048, this.config.maxTokens)`, rejected `finish_reason === "length"`, and failed cleanly on invalid chapter-summary JSON instead of archiving raw JSON as `"Untitled Chapter"`.

### BUG-034 — "Add World State" in `ScenePanel` Failed 100% of the Time (Resolved in Phase 5.5)
- **Location:** `src/client/components/views/PlayView/ScenePanel.tsx`, `src/client/hooks/usePlaythrough.ts`, `src/server/routes/playthroughs.ts`, `src/server/stateActions.ts`
- **Resolution:** Added `"add"` support to `WorldStateActionBody` and `worldStateAction` (handled before lookup with trimmed non-empty name validation), and updated `handleWorldStateAction` to return `Promise<string | null>` so `ScenePanel` keeps the Add modal open with inline error feedback on failure.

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
