# BobbinLoom Roadmap

Phased roadmap aligned with [ADR-0001](adr/0001-sillytavern-preset-and-regex-architecture.md) and [GLOSSARY.md](GLOSSARY.md).

> **Active Sequencing:** **Phases 0–5.6**, **Phase 6A**, and **Phase 6B** are complete. Next on the **Phase 6 Foundation Modernization** track: **6C** (Client State, Bundle Splitting & Resilience) → **6D** (Tailwind v4 Token Bridge & Component Styling Migration), followed by the feature track: **Phase 7** (Streaming Turns), **Phase 8** (Lorebook Parity, Mid-Story Controls & Story Search/Export), **Phase 9** (Response Swipes & Authoring Loop), and **Phase 10** (CCv2/CCv3 Card Interop & Per-Playthrough Bindings).

---

## Phase 6 — Foundation Modernization (Urgent — Next)

### Phase 6A — Stack Modernization, Security Fixes & Tooling (Completed)
- [x] **Runtime & Core Dependency Upgrades (`npm audit --omit=dev` Clean):** Declared `"engines": { "node": ">=20.9.0" }` (syncing `start.sh` to Node 20.9+), upgraded **Fastify 4 → 5** (`@fastify/cors` 11, `@fastify/static` 11 with Node-20-safe CJS overrides for `content-disposition@2.0.1` and `light-my-request@6.6.0`), **Zod 3 → 4** (native `z.record(z.string(), ...)`, `z.looseObject(...)`, `CharacterFormatSchema` reuse on character AI routes), **Vite 5 → 6.4** (`@vitejs/plugin-react` 4.7), **Vitest 2 → 3.2**, and **React 18 → 19** (`@radix-ui/*`, `lucide-react`, `marked`, `dompurify`, `sharp`, `tailwindcss`, `tsx`, `typescript@5.9`), resolving all 10 production `npm audit` vulnerabilities (Vite 8 / Vitest 5 deferred until the Node engine floor moves to 22+).
- [x] **Linting & Formatting Gate (`Biome`):** Added `biome.json` (`@biomejs/biome` 2.6, Tailwind v4 `tailwindDirectives: true`, 2-space / double-quote baseline, `useExhaustiveDependencies: "warn"`, and strict `src/engine/**` purity import guards) with `lint`, `format`, and `check` scripts, and fixed the `\p{Emoji}` digit-stripping bug in `normalizeTag`.
- [x] **Client/DOM Test Seam (`vitest.config.ts`):** Added standalone multi-project `vitest.config.ts` separating `node` (`tests/**/*.test.ts`, excluding `tests/client/**`) and `client` (`happy-dom` + `@testing-library/react` + `@testing-library/jest-dom/vitest`), removed mismatched `"vitest/globals"` from `tsconfig.json`, and added DOM/regression suites (`tests/client/confirmModal.test.tsx`, `tests/client/select.test.tsx`, `tests/phase6a-regressions.test.ts` — 123 test files / 1,750 passing tests).

### Phase 6B — Server Decomposition, Concurrency Locking & Fast Startup (Completed)
- [x] **Split `store.ts` & `schemas/index.ts` Monoliths:** Split `src/schemas/index.ts` into acyclic Layer-0 domain modules (`common`, `characters`, `imagePromptDefaults`, `textProviderSources`, `settings`, `playthrough`, `turn`) with a Biome `noRestrictedImports` guard (eliminating the `schemas ↔ engine` cycle and duplicate persona clothing schema) and decomposed `src/server/store.ts` into a 4-tier acyclic `src/server/stores/{shared,presets,personas,characters,lorebooks,playthroughs,storage}.ts` layout behind zero-breakage barrel re-exports (breaking `imageStore ↔ store` and `coverResolver ↔ store` cycles and unifying preset persistence).
- [x] **Per-Playthrough Write Lock & Async Hot Paths:** Added `src/server/playthroughLock.ts` (FIFO keyed async mutex, sorted/deduped `withLocks`, `AsyncLocalStorage` re-entrancy guard), upgraded `src/server/persistence.ts` (unique `.tmp.<pid>.<uuid>` async/sync atomic writes, 4KB bounded EOL prefix probe, unified backup/temp filters, startup-only `cleanupStaleTmp`), added ref-counted pending-image sweep pins in `src/server/imageStore.ts`, and wired two-phase unlocked-compute → locked `mutatePlaythroughAsync` commits (with `404`/`409` divergence guards, non-aliasing `mergeConcurrentPlaythroughEdits`, and fixpoint-retried `deletePlaythroughRecordAsync`) across turn, chapter, state, memory-event, character, playthrough, and image routes.
- [x] **Smart Production Launcher Caching (`start.bat` / `start.sh`):** Added `scripts/ensure-build.mjs` (`npm run build:smart`, keeping `npm run build` unconditional) to skip redundant Vite rebuilds when `dist/` is up to date with client-only inputs (`src/{client,engine,schemas}`, `public`, `index.html`, `package.json`, `vite.config.ts`, `tsconfig.json`), plus 17 new Phase 6B unit/concurrency tests (`tests/phase6b-*.test.ts` — 127 test files / 1,767 passing tests).

### Phase 6C — Client State, Bundle Splitting & Resilience (Planned)
- [ ] **Decompose `usePlaythrough.ts` & Eliminate Prop-Drilling:** Break up the 1,862-line `usePlaythrough.ts` god-hook, ~125-prop drilling in `App.tsx`, and ad-hoc `window.dispatchEvent("bobbinloom:...")` buses into clean **Zustand** domain stores (active playthrough/turn loop, chat preferences, image actions, app registries/taxonomy) ready for streaming chunks and response swipes.
- [ ] **Code Splitting & Bundle Slimming:** Break up the monolithic 2.26 MB `dist/assets/index-*.js` bundle with `React.lazy` + `Suspense` boundaries on heavy views/modals (`PlayView`, `SettingsModal`, `CharacterLibrary`, `LorebookLibrary`, `PersonaLibrary`, `DocsView`, `CreateNewPlaythroughView`) and Vite manual chunks.
- [ ] **Error Boundaries & URL State Sync:** Add React `ErrorBoundary` wrappers around the app shell and workspace/modals so runtime faults recover cleanly instead of white-screening, plus lightweight History/URL sync so refreshing mid-story or pressing browser Back preserves the active view/playthrough.

### Phase 6D — Tailwind v4 Semantic Token Bridge & Component Styling Migration (Planned)
- [ ] **Tailwind v4 `@theme inline` Bridge & `cn()` Utility:** Expose all runtime CSS custom properties from `src/client/styles/variables.css` through `@theme inline` in `styles.css` so Tailwind utilities automatically honor all 10 Dark/Light Theme Presets, `customThemeColors`, and SSR `injectThemeFirstPaint`; add a shared `cn()` (`clsx` + `tailwind-merge`) helper for conflict-free `className` composition.
- [ ] **Eliminate the Tailwind v4 `@layer` Trap:** Wrap remaining legacy unlayered `.css` files in `@layer components` during migration so Tailwind `@layer utilities` classes never silently lose specificity battles, then delete each legacy `.css` file as its component migrates.
- [ ] **Incremental Component Migration (`base/` → `common/`):** Migrate `src/client/components/base/` primitives first (with typed variant maps) followed by `src/client/components/common/` (`ChatMessageCard`, `CharacterPortraitDrawer`, `PlayWorkspace`, etc.) into colocated Tailwind utilities directly in `.tsx` for single-file LLM and developer visibility—deliberately retaining `variables.css`, `MarkdownView.css` (Display-Only HTML cascade rules), and unavoidable native-widget/keyframe CSS as scoped pure-CSS islands.
- [ ] **Update CSS Architecture Rule:** Update `.agents/rules/css-architecture.md` to codify the Tailwind v4 + `@theme inline` token standard and define the exact boundaries of the remaining pure-CSS islands.

---

## Phase 7 — Streaming Turn Responses (SSE) & Reasoning Indicator (Planned)
- [ ] **Incremental SSE Turn Streaming:** Add `stream: true` support to `OpenAICompatibleProvider` and `POST /api/turn/stream` SSE endpoint that streams incremental `"narrative"` text (already the first JSON key in `buildOutputContract`) directly into `ChatMessageCard`'s generating bubble while surfacing a `"Thinking…"` cue for reasoning tokens (`delta.reasoning_content`), then applies `statePatch`, `choices`, and persistence on completion (with automatic fallback when an endpoint rejects streaming).

## Phase 8 — Lorebook Diagnostics, ST World Info Parity, Mid-Story Controls & Story Search/Export (Planned)
- [ ] **Lorebook Diagnostics & Quick Scan Tester:** Return `activatedLorebookEntries` (`uid`, `comment`, `source`, `matchedKeys`, `position`) from `assembleTurnPrompt` into `ChatDebugAccordion`, and add a client-side **Quick Lorebook Scan Tester** inside `LorebookEditor` (mirroring `RegexScriptsPanel`).
- [ ] **Bounded ST Recursive Scanning & Inclusion Groups:** Implement bounded recursive scanning (2–3 hops honoring `preventRecursion`, `excludeRecursion`, `delayUntilRecursion`) and `group` / `groupWeight` resolution inside `scanLorebooks`, and expose those 5 fields in `LorebookEditor`.
- [ ] **Mid-Story Player Profile, Inventory & Cast Library Controls:** Expose **Edit Player** (`name`, `description`, `bodyType`, `appearance`, `clothing`) in `PlayerTab` (wired to existing `PUT /api/playthroughs/:id/player`), add manual **Inventory** add/edit/remove (`POST /api/playthroughs/:id/inventory-action`), and add **"Add from Library"** in `CharsTab` (`POST /api/playthroughs/:id/characters/from-library` calling `instantiateTemplate`).
- [ ] **Cross-Chapter Transcript Search, Long-Thread Scaling & Readable Story Export:** Add an in-chat **Search Story** control across live + archived chapter messages with jump-to-message navigation (paired with memoized/virtualized chat rows if needed for long threads), and add human-readable **Export Story (`.md` / `.txt`)** alongside `.blplay.zip` backups.

## Phase 9 — Response Swipes & Authoring Loop (Planned)
- [ ] **Head-Turn Swipes (`< 1 / N >`):** Support non-destructive candidate alternatives on the latest (head) assistant message — generating new takes against the pre-turn snapshot, cycling `< 1 / N >` in `ChatMessageCard` while cleanly swapping each candidate's `statePatch` outcome, and committing the active selection on the next user turn.
- [ ] **Authoring Primitives (`Impersonate` & Manual / OOC Insert):** Add `/api/playthroughs/:id/impersonate` to draft a `{{user}}` response into `PromptComposer` for editing before sending, plus manual `user`/`assistant` message insertion and optional one-shot `[OOC]` directives aligned with head-turn snapshots.

## Phase 10 — CCv2/CCv3 Pragmatic Card Interop & Per-Playthrough Bindings (Planned)
- [ ] **Pragmatic CCv2/CCv3 Card Interop:** Persist `personality`, `mes_example`, `first_mes`, and `alternate_greetings` on imported character cards (wiring `personality`/`mes_example` into the prompt macro bus/conversion), auto-import bundled `character_book` into the Lorebook Library, offer **"Start from Card Greeting"** in Playthrough Setup, and add standard `chara_card_v2` (`.png` / `.json`) export — while keeping card-level `system_prompt` / `post_history_instructions` excluded/display-only to protect BobbinLoom's Prompt Timeline and JSON Output Format.
- [ ] **Per-Playthrough Text Provider & Prompt Preset Overrides:** Add optional nullable `textProviderId` and `presetId` overrides on `PlaythroughSchema` (`null` = follow global active connection / **Working Prompt Config**, with graceful fallback if unset or deleted), configurable mid-story from PlayView.

## Backlog
- [ ] **ComfyUI API-Workflow Backend & Reference Img2Img:** Add a `comfyui` dialect to `ImageApiStyleSchema` executing user-supplied API-format workflow JSON templates (`{{prompt}}`, `{{negative}}`, `{{seed}}`, `{{width}}`, `{{height}}`, optional `{{reference_image}}`) plus portrait-to-scene reference `img2img` conditioning.

> **Deferred / Dropped:** Raw user-editable prompt templates for auxiliary JSON-contract tasks were dropped because per-workflow provider overrides, `characterFormat`, `imageGeneration`, and per-invocation guidance already cover practical customization without risking JSON schema breakage.

---

## Completed Milestones (Phases 0–5.6)

| Phase | Summary |
| :--- | :--- |
| **Phase 0** | `<think>` CoT JSON hardening (`BUG-001`), `ContextMeter` staleness & `/embeddings` decoupling (`BUG-003`), initial headless test seams. |
| **Phase 1** | Unified Prompt Timeline, true `@Depth` interleaving (`BUG-002`), sequential ST macro bus & deduplication, visible `Output Format` Engine Marker, ST Chat Completion preset importer. |
| **Phase 2** | ST-compatible Regex Engine + dedicated **Regex** Settings tab (Global & Preset scopes), Option A DOMPurify unified Display-Only HTML renderer, scalable `PromptEditorPanel`. |
| **Phase 3A** | Display-Only HTML cascade & Light-Mode Rescue (`BUG-009`–`BUG-016`), `adaptDisplayHtmlForLightMode` + WCAG contrast adaptation, live Regex Sandbox preview. |
| **Phase 4A** | Archived-chapter branching & compaction recovery (`BUG-017`–`BUG-021`), editable Chapter & `Earlier Story` meta-summaries, `droppedHistoryChars` context cue, shared `timelineLineage.ts`. |
| **Phase 4B** | Dedicated Embeddings provider/model override & backfill, curatable Event Log CRUD + eviction pinning, Live Journal Context & per-playthrough **Author's Note**. |
| **Phase 5** | Zero-dependency `.blplay.zip` playthrough archive export/import, `PersonaLibrary` server `ViewPreferences` parity, unified `TagTaxonomyPanel` + `TagSidebar` sync, targeted docs sync. |
| **Phase 5.5** | Auxiliary AI reliability & retry/parsing hardening (`BUG-034`–`BUG-058`), `LorebookEditor` `0`-input & dirty-guard fixes, shared `parseRouteBody`, side-effect-free `buildApp()` test seam. |
| **Phase 5.6** | `playthroughSession.ts` monotonic async-guard seam (`BUG-059`), editor/modal/route hardening (`BUG-060`–`BUG-069`), `Continue AI`, image Seed pinning, Prompt Preset JSON export/import round-trip (120+ suites / 1,741+ tests). |
