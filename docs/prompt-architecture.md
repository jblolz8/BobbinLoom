---
title: Prompt architecture
section: Prompting
order: 90
---

# Prompt architecture

How a single game turn becomes a request to the text provider: the message layout, what goes in each slot, and how the token budget decides how much chat history is sent.

Source of truth: `src/server/provider/promptBuilder.ts` (`assembleTurnPrompt`), `src/server/openAiCompatibleProvider.ts` (`generateTurn`), `src/server/turnActions.ts` (`executeTurn`).

---

## The message array

A turn is sent as a real multi-turn chat array driven by the preset's **unified marker-ordered timeline** (defaulting to the cache-friendly BobbinLoom layout below):

```
[system]    relative prompt entries + World Info (Before) + Persona / Character Description
[user]      real player turn                    ┐
[assistant] real narrative turn                 │  Chat History marker: token-budgeted
   …                                            │  visible messages + current input.raw
[role]      in-chat @Depth prompt & lorebook    │  spliced at depth (0 = after input.raw,
            injections (depth/order/role tie)   │  1 = before input.raw, …)
[user]      the player's raw input for this turn┘
[system]    World & Runtime State (memories + STORY SO FAR + CURRENT STATE + PARSED INPUT)
            + Output Format / statePatch contract (Engine Marker)
[assistant] optional assistant_prefill (skipped with warning when jsonMode !== "off")
```

Design rationale, in order of precedence:

1. **Cache-friendly placement by default.** BobbinLoom's shipped Default presets keep stable prompt entries and World Info `before` ahead of `Chat History`, and volatile runtime state + `Output Format` after it, so prefix-caching providers maximize hit rates. Imported SillyTavern presets may freely interleave `system` / `user` / `assistant` entries and Engine Markers in any order.
2. **The transcript is real role messages with `input.raw` inside `Chat History`.** The model sees prior turns as `user` / `assistant` turns, and the player's current turn (`input.raw`) sits as the newest message inside `Chat History`. That lets SillyTavern `depth: 0` injections (such as CoT or internal-state trackers) land *after* `input.raw` while `depth: 1` injections land immediately *before* it.
3. **Consecutive `system` squashing is preset-controlled.** When `squashSystemMessages` is enabled (the default), consecutive `system` messages are merged with `\n`, avoiding adjacent `system` roles that some local runtimes reject.

---

## Where each segment comes from

| Segment | Source | Default Timeline Slot |
|---|---|---|
| Relative Prompt Entries | Effective Prompt Config (`playthrough.presetId` pinned preset or global Working Prompt Config `modules.turn`, `injectionPosition !== 1`), enabled + sorted by `order` | In timeline order (`system` \| `user` \| `assistant`) |
| `worldInfoBefore` marker | `scanLorebooks()`, entries with `position === 0` | Before `Chat History` |
| `personaDescription` / `charDescription` / `charPersonality` / `dialogueExamples` / `scenario` markers | Compiled player profile, active cast sheets, personalities, dialogue examples (ST Group Chat `APPEND` order), and dual-source `compiledScenario` (`<expanded Scenario Card content>\n\n[Local Story Hook]\n<expanded scenarioDescription>`, or whichever is non-empty; Scenario Card `{{char}}` pre-expands to `scenarioCard.name` while Local Story Hook uses active cast names) | Wherever placed in the timeline (deduplicated against `World & Runtime State` under `emittedSurfaces`) |
| `worldInfoAfter` marker | `scanLorebooks()`, entries with `position === 1` | After character/persona info (or tail in legacy presets) |
| `chatHistory` marker | Visible `state.messages` + `input.raw` (with Prompt-Only regexes applied before budgeting) | Middle, as real `user` / `assistant` turns |
| In-chat `@Depth` entries, Author's Note & One-Shot OOC | Prompt entries with `injectionPosition === 1`, lorebook entries with `position === 2` or `4`, enabled per-playthrough `authorNote` (`order: 1000`, legacy read-compat, macro-expanded at render time), and optional transient one-shot `[OOC]` director note (`depth: 1`, `order: 2000`, never persisted) | Spliced into `Chat History` by `depth`, then `order`, then `assistant` → `user` → `system` |
| `worldRuntimeState` marker | Relevant memories + STORY SO FAR (chapters sorted chronologically via `compareChaptersChronologically`) + fallback `SCENARIO` (when not already emitted via marker/macro) + CURRENT STATE + PARSED INPUT (auto-omitting cast/persona already emitted via marker or macro) | After `Chat History` |
| `outputFormat` marker | `buildOutputContract(choicesEnabled, format)` (non-deletable Engine Marker) | Last relative slot by default |
| `assistantPrefill` | Preset-level `assistantPrefill` string | Final `assistant` message (skipped with warning when Text Provider `jsonMode !== "off"`) |

`PARSED INPUT` (the action/spoken split) lives inside `World & Runtime State` rather than mutating the final user message, so the player's turn stays verbatim for edit and retry fidelity. Prompt-Only regex scripts run on visible transcript messages and `input.raw` *after* `parseUserInput` and *before* `selectHistory`, freeing real token budget without ever mutating Engine Markers.

### What is never sent

`hidden` means "not part of the outgoing prompt". Two things set it:

- **Chapter archiving** — `closeChapterAction` sets `hidden = true` and tags `chapterId`, so an archived chapter reaches the model only through STORY SO FAR.
- **Synthetic user messages** — the chapter-opening instruction and the "Continue" flow's continuation instruction are recorded `hidden` so `retryAssistantTurn` can still find a preceding user message and its snapshot.

There is **no count-based ghosting**. History size is governed by the token budget below, never by a message count.

---

## The token budget

```
usable        = contextWindow − reserveOutputTokens − CONTEXT_SAFETY_RESERVE
fixedCost     = tokens(stable block) + tokens(tail block) + tokens(raw input)
historyBudget = max(0, usable − fixedCost)
```

If `fixedCost` alone exceeds `usable`, `historyBudget` floors at 0 and `MIN_HISTORY_MESSAGES = 2` still guarantees the newest exchange is sent. Dropping the immediately preceding turn would leave the model with no immediate context at all, which is worse than a slightly oversized prompt.

`reserveOutputTokens` is the connection's `maxTokens` (the same value sent as `max_tokens`), so a prompt that fills the window can still produce a completion. Without this reservation a full prompt yields `finish_reason: "length"` truncation.

| Constant | Value | Meaning |
|---|---|---|
| `CONTEXT_SAFETY_RESERVE` | 512 | chat-template framing, role markers, estimator drift |
| `MIN_HISTORY_MESSAGES` | 2 | always-send floor |
| `PROMPT_MESSAGE_OVERHEAD_TOKENS` | 4 | per-message role/separator cost |

`contextWindow`, `maxTokens`, `jsonMode`, and the calibration identity key come from the playthrough's resolved **story-turn connection** (`resolveStoryMeteringConfig` honoring `playthrough.textProviderId > active`), not from preset defaults or auxiliary task overrides. `ProviderManager` falls back to 32768 when a connection has no configured window.

**`contextWindow` ≠ `maxTokens` — never conflate them.** `maxTokens` (`reserveOutputTokens`) is the completion cap reserved for the model's reply; `contextWindow` is total model window width (the full bar width in the Context Meter), while `usable = max(0, contextWindow − reserveOutputTokens − CONTEXT_SAFETY_RESERVE)` is the **Usable Prompt Budget** that drives prompt headroom (`remaining`), `% prompt` (`runwayPct`), warning tones, and history eviction.

### History selection

`selectHistory(state, budgetTokens)` walks visible messages from the newest backwards, keeping whole messages while they fit, and returns them oldest-first. Characteristics worth knowing:

- Selection is by token budget only. Chapter boundaries are not respected — a window can start mid-chapter.
- The remainder is reported as `droppedHistoryChars` and `droppedHistoryMessages` on `PromptUsage`, plus calibrated + per-message overhead `droppedHistoryTokens` on the sibling `PromptBudgetMeta` (forwarded into `TokenUsage` from `src/schemas/usage.ts`). These drive the Context Meter's clickable warning pill, the Chat Panel's **Memory Horizon** hairline divider, and the Journal's Current Chapter coverage strip & cause-aware verdict.
- Because archived messages are `hidden` and excluded here, the transcript is always the current chapter's messages. Older material reaches the model as STORY SO FAR, not as raw turns.

---

## Measuring: 3-state provenance & Hybrid A+B Context Meter

`TokenUsage` (`src/schemas/usage.ts`) carries `estimated` (unscaled `chars/4`), `contextWindow`, `breakdown`, optional `measured` (`promptTokens > 0`), and the 3 optional budget fields from `PromptBudgetMeta` (`reserveOutputTokens`, `calibration`, `droppedHistoryTokens`). `deriveMeterTotals` (`src/client/utils/meterTotals.ts`) resolves **three explicit provenance states**:

- **`measured`** — the provider's real `usage.prompt_tokens` (`> 0`) from the turn that just ran (`· measured` in the footer). Absent before the first turn, on endpoints that omit usage (or return `prompt_tokens <= 0`), and on read-only metering refreshes (`GET /api/playthroughs/:id/context-usage` and post-close `/close-chapter`).
- **`calibrated` (`~cal ×N.N`)** — pre-turn estimate scaled by the playthrough's active `tokenCalibration` (`Math.ceil(estimated * calibration)`) whenever `measured` is absent and `calibration > 1`, so post-reload/edit/swipe/close-chapter readouts stay consistent with server eviction math.
- **`estimated` (`~est`)** — uncalibrated `chars/4` estimate when neither `measured` nor a matching `calibration > 1` exists.

The **Hybrid A+B Context Meter** (`ContextMeter.tsx`) renders all 9 breakdown segments scaled by `total / estimated` (for **both** `measured` and `calibrated` states so bar tiling always agrees with the footer total), transparent prompt headroom (`remaining = max(0, usableBudget - total)`), and a hatched right-hand **Output & Safety Reserve** band (`reserveOutputTokens + 512`) inside the full `contextWindow` width. Hovering or clicking anywhere on the bar opens a unified interactive `<Tooltip>` breakdown popover. When `droppedHistoryMessages === 0` and runway drops low (`runwayPct >= 85` or `usableBudget >= 4000 && remaining <= 2000`), a proactive amber `preDropWarning` pill warns before eviction begins and routes straight to **Journal → Story → Current Chapter**.

### The estimator under-reports punctuation-dense prompts

`chars/4` assumes ~4 characters per token, which holds for English prose and fails badly for this prompt. The OUTPUT FORMAT contract is ~10K characters of JSON punctuation plus emoji-bearing examples, which tokenizes at roughly 2.5–3 chars/token. Measured on a representative prompt: **estimate 4218 vs real 7421 — a 1.76× under-report**, concentrated in the segment that dominates the prompt.

This matters because the budget is computed from the estimate: an 8192-token connection with 1200 reserved output believes a 4218-token prompt fits in 6480 usable tokens while the real request is 7421 and overflows the window.

### Self-calibration & provider-scoped provenance

The budget corrects itself from measured usage. After every story turn that reports a positive `usage.prompt_tokens > 0`, `executeTurn` stores both the ratio and its provider/model identity key on the playthrough:

```
state.tokenCalibration    = clampCalibration(measured.promptTokens / promptUsage.estimated)
state.tokenCalibrationKey = `${providerId}::${model}`
```

`OpenAICompatibleProvider.generateTurn`, `GET /api/playthroughs/:id/context-usage`, and `POST /api/playthroughs/:id/close-chapter` all resolve calibration via `resolveEffectiveCalibration(playthrough, calibrationKey)`, which honors `tokenCalibration` **only** when `tokenCalibrationKey === calibrationKey` and otherwise safely falls back to `1`.

- **Zero-token guard:** Both buffered and streaming usage parsers require `prompt_tokens > 0` (rejecting `0` or non-finite placeholders) so a zero-valued usage block never clobbers a valid ratio to `1`.
- **Switch & chapter-close isolation:** Changing `playthrough.textProviderId` (directly in `updatePlaythroughContextAction` or concurrently in `mergeConcurrentPlaythroughEdits`) clears both `tokenCalibration` and `tokenCalibrationKey`. When `POST /close-chapter` runs on a different connection/model than the story provider — or when `playthrough.textProviderId` switches concurrently during `summarizeChapter` (`expectedStoryTextProviderId`) — `closeChapterAction` passes `skipCalibrationUpdate: true` so the chapter-opening turn never poisons story-turn calibration.
- **Unified story-turn metering:** Both `GET /context-usage` and `POST /close-chapter` post-close metering run through the shared `meterPlaythroughPrompt` helper using the playthrough's story-turn provider (`jsonMode`, `choicesEnabled`, `contextWindow`, `maxTokens`), never a chapter-summarizer override.

`clampCalibration` clamps to `[MIN_TOKEN_CALIBRATION, MAX_TOKEN_CALIBRATION]` = `[1, 4]` and returns 1 for a missing or non-finite value.

**The floor of 1 is deliberate.** `chars/4` is treated as a *lower bound* on true size. A model that appears to tokenize more efficiently than `chars/4` must never be used as an excuse to pack more history in: over-admitting risks a provider error or silent truncation, while under-admitting only costs a little context.

**The reported `promptUsage.breakdown` / `promptUsage.estimated` must stay strictly unscaled.** The ratio's denominator is `promptUsage.estimated`; scaling `promptUsage` would make `estimated` converge on `measured`, so the next turn's ratio would decay toward 1 and disable calibration. Budget metadata (`reserveOutputTokens`, `calibration`, `droppedHistoryTokens`) therefore rides beside `promptUsage` in `PromptBudgetMeta` rather than mutating `promptUsage`.

Both `tokenCalibration` and `tokenCalibrationKey` are **deliberately excluded from `TurnSnapshot` and `PROMPT_CONTEXT_KEYS`**. They measure the connection's tokenizer, not world state, so retries never rewind them and calibration updates never trigger redundant `/context-usage` polls.

Verified on an 8192-token connection with 1200 reserved: uncalibrated the prompt admitted 30 history messages whose real cost (7779) exceeded the 6480 usable budget; calibrated it admitted 18 and fit.

---

## Memory retrieval is relevance-selected

`retrieveMemoriesVector(state, queryEmbedding, queryText?, activeEmbeddingModel?)` merges all three memory layers (`memoryEvents`, `memoryLayers.recent`, `memoryLayers.compressed`), deduped by id, and scores every event:

```
importance * 3
  + 5  if event.pinned === true
  + 8  if it belongs to a character currently in the cast
  + 3  additional bonus if that character is currently Active (In-Scene)
  + 6  per tag matching a current character name (case-insensitive)
  + 4  per tag matching an active world state id
  + 4  per tag matching an active world state name (case-insensitive)
  + 2.5 per matched Unicode query token (up to 4 tokens = +10) from input.raw + last 4 visible messages
  + min(turn / 5, 5)                      recency
  + cosineSimilarity(queryEmbedding, event.embedding) * 10   (only when activeEmbeddingModel & vector length match)
```

The highest-scoring events win until the budget is exhausted. Both query-text keyword matching and optional `/embeddings` queries share `buildMemoryQueryText(input.raw, visibleMessages)` (the current turn's raw input plus the **last 4 visible messages**).

Consequences:

- Selection changes every turn. It is keyword-heavy against *current* state, so the memory block is volatile by construction and belongs in the tail.
- Only a few events fit. `MEMORY_RETRIEVAL_BUDGET = 800` is charged as `wordCount * 4 + 10` per event — an estimate in *characters* compared against a number named "budget", so the effective ceiling is roughly a third of what it reads as: measured, **4 events out of 40 stored** (~270 real tokens). Pinned events receive a `+5` ranking bonus within this budget rather than bypassing it unconditionally.
- Older chapters reach the model mainly through STORY SO FAR, not through this list. If a beat must survive, it belongs in a chapter summary (or pinned in the Event Log).
- The candidate pool is bounded by 3-tier `rotateMemoryEvents` (`MEMORY_ROTATION_THRESHOLD = 60` live events, compressed layer capped at 50 for unpinned events while preserving 100% of `pinned` events and prioritizing `importance >= 4` milestones over routine events).

**Embeddings default to `Disabled — Keyword Only`.** `OpenAICompatibleProvider.generateTurn` never probes `/embeddings` directly. Instead, `ProviderManager.getEmbeddingProvider()` returns an `EmbeddingProvider` only when the user explicitly selects a connection (and optional model override) in **Settings → Providers → Overrides → Memory Embeddings** (`embeddingTextProviderId` / `embeddingModel`), and `executeTurn` computes pre-turn query embeddings and stamps post-turn event vectors (`embedding` + `embeddingModel`) through that seam. Read-only meter routes (`GET /api/playthroughs/:id/context-usage` and post-close metering) always pass `queryEmbedding = []` and use `ProviderManager.activeEmbeddingModel()` so refreshing the Context Meter never blocks on network calls or decrypts secrets.

---

## Side calls: the image prompt is not part of a turn

Image generation needs a text model, but its call to that model is a **side call**, not a
turn (`src/server/provider/imagePrompt.ts`):

- It builds its own two-message request — `system` = the preset's image instruction as
  read in the block's `instructionMode` (POV or Scene), one `user` message of a history
  window + scene text + world state + present cast, plus ONE earlier answer as a shape
  reference when the preset asks for it — and sends it straight to the connection that
  writes image prompts (the image connection's `promptProviderId`, else the active text
  connection). What each block carries, and what it deliberately withholds:
  [`image-generation.md`](image-generation.md). Nothing is appended to the message array above and nothing
  from it enters the transcript.
- It therefore does **not** touch the turn counter, snapshots, world state, the token
  meter, or `tokenCalibration`, and it writes no playthrough record.
- It does consume the text connection's tokens, for its own request: `temperature: 0.7`
  and `max_tokens: <the connection's own maxTokens>`. It has no ceiling of its own — the
  old `min(maxTokens, 600)` made a reasoning model spend the whole budget before the
  answer started and answer with empty content at `finish_reason: length`.
- It is not a `TurnProvider` method. Adding one there would force a stub into every turn
  mock for a call that has nothing to do with turns.

**The image-prompt configuration is preset-owned, not a prompt module.** The module set
(`modules.turn`) stays turn-only: the image instruction and its mode, the
positive/negative prefixes, the character limit, the history count and the
`includeState` / `includeCast` / `includePreviousAnswer` flags live in a separate
`imageGeneration` block on the preset. At call time each image route resolves the
playthrough's effective prompt config (`resolvePlaythroughPromptConfig(settingsDir, playthrough.presetId).promptConfig.imageGeneration`) — reading the playthrough's pinned **Prompt Preset** when `presetId` is set, or the live global **Working Prompt Config** when unpinned (never snapshotted per playthrough). Fields, resolution order
and the shipped values: [`image-generation.md`](image-generation.md).

---

## Debugging a prompt

The **Debug** panel in the chat view:

- **Input** — the raw request body. This is the authoritative view of what was sent: check the role sequence, that the tail `system` message is second-to-last, and that the final message is the player's input.
- **Output** — the raw response body, including `finish_reason` and `usage`.
- **Patch** — which `statePatch` operations were applied, which were rejected, and any warnings. The same record is persisted on the assistant message (`patchInfo`), so the panel still shows the last turn's result after a reload. This is a **record, not an input**: patch feedback remains non-injected by design.

---

## Invariants to preserve

- **`hidden` gates the prompt, not just the UI.** Anything newly hidden disappears from the transcript *and* from chapter archiving (`stateActions.ts` archives `!m.hidden && !m.chapterId`). A message hidden without a `chapterId` is therefore unarchivable and invisible to the player, so hidden messages carry their chapter with them.
- **History size is a token budget, not a message count.** Nothing in the pipeline caps the transcript at a fixed number of messages — the budget decides what is sent. The state field is `chatHistory`.
- **A bigger window must not resurrect ghosting.** Retaining messages in `state.messages` is cheap; what gets *sent* is the budget's job.
- **`promptUsage.estimated` and `promptUsage.breakdown` stay strictly unscaled (`chars/4`).** Carry `reserveOutputTokens`, `calibration`, and calibrated `droppedHistoryTokens` on the sibling `PromptBudgetMeta` / `TokenUsage` (`src/schemas/usage.ts`) so self-calibration never decays toward 1.
- **`tokenCalibration` is always provider+model scoped via `tokenCalibrationKey` and excluded from turn snapshots.** Mismatches fall back to `1`; `prompt_tokens <= 0` is never treated as a measurement; switching `textProviderId` (directly or mid-turn) clears both fields; `POST /close-chapter` skips calibration updates whenever the chapter provider differs from the story provider or the story pin changes during summarization; and both fields remain excluded from `TurnSnapshotSchema` and `PROMPT_CONTEXT_KEYS` so Retry/Revert/Swipe never rewinds calibration or triggers spurious context-usage reloads.
- **Story-turn metering never uses auxiliary task providers.** `GET /context-usage` and post-close `POST /close-chapter` both meter via `meterPlaythroughPrompt` (`playthrough.textProviderId > active`, honoring `jsonMode` and `choicesEnabled`), and client streaming turns/retries fence stale `/context-usage` polls with `contextUsageSeq` while refreshing if preferences/revisions changed mid-flight.

## Macro expansion is a render-time step

Prompt macros are resolved sequentially in `prompt_order` at prompt-build time only and never mutated in stored data. See the canonical macro matrix in [`prompt-modules.md`](prompt-modules.md#template-macros-).
