# BobbinLoom Roadmap

Phased roadmap aligned with [ADR-0001](adr/0001-sillytavern-preset-and-regex-architecture.md) and [GLOSSARY.md](GLOSSARY.md).

> **Active Sequencing:** **Phases 0–5.6**, **Phase 6 (6A–6D Foundation Modernization)**, **Phase 7 (Streaming Turn Responses)**, **Phase 8 (8A Lorebook Engine Parity & Diagnostics + 8B Mid-Story Controls, PlayView Sync Seams & Story Search/Export)**, **Phase 9 (9A Head-Turn Swipes & Streaming Retry + 9B Authoring Primitives: Impersonate, Manual Insert & One-Shot OOC)**, **Phase 10 (10A Pragmatic CCv2/CCv3 Card Interop + 10B Per-Playthrough Text Provider & Prompt Preset Overrides)**, and **Scenario Cards** ([docs/scenarios.md](scenarios.md), [ADR-0004](adr/0004-scenario-cards-live-links-folding-and-macros.md)) are complete. Previous backlog item (**ComfyUI API-Workflow Backend & Reference Img2Img**) remains **Paused**.

---

## Planned & Backlog
- [x] **Scenario Cards:** Dedicated Scenario Library (`Playthroughs`, `Scenarios`, `Characters`, `Lorebooks`, `Personas`), live-linked `scenarioId` + per-playthrough Local Story Hook (`scenarioDescription`), 4-step Setup (`Persona → Scenario → Cast → Setting`), solo Scenario cover at Priority #3, direct-editable folded CCv2/CCv3 import & greeting swipes, standalone `ADR-0003`-compliant AI Tagging & Brainstorm, plus Full Parity for Character Brainstorm `includeOriginalCard`. See [docs/scenarios.md](scenarios.md) and [ADR-0004](adr/0004-scenario-cards-live-links-folding-and-macros.md).
- [ ] **[Paused] ComfyUI API-Workflow Backend & Reference Img2Img:** Add a `comfyui` dialect to `ImageApiStyleSchema` executing user-supplied API-format workflow JSON templates (`{{prompt}}`, `{{negative}}`, `{{seed}}`, `{{width}}`, `{{height}}`, optional `{{reference_image}}`) plus portrait-to-scene reference `img2img` conditioning.

> **Deferred / Dropped:** Raw user-editable prompt templates for auxiliary JSON-contract tasks were dropped because per-workflow provider overrides, `characterFormat`, `imageGeneration`, and per-invocation guidance already cover practical customization without risking JSON schema breakage.

---

## Completed Milestones (Phases 0–10B)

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
| **Phase 5.6** | `playthroughSession.ts` monotonic async-guard seam (`BUG-059`), editor/modal/route hardening (`BUG-060`–`BUG-069`), `Continue AI`, image Seed pinning, Prompt Preset JSON export/import round-trip. |
| **Phase 6A** | Node 20.9+ stack upgrades (Fastify 5, Zod 4, Vite 6.4, Vitest 3.2, React 19), Biome lint/purity gate, multi-project `vitest.config.ts` (`node` + `happy-dom` `client`). |
| **Phase 6B** | Decomposed `schemas/` & 4-tier acyclic `server/stores/`, FIFO per-playthrough write locks (`playthroughLock.ts`), two-phase atomic persistence, smart `ensure-build.mjs` launcher caching. |
| **Phase 6C** | Replaced `usePlaythrough.ts` with vanilla-factory Zustand stores (`preferencesStore` / `playthroughStore`), 84.8% smaller initial bundle via lazy views & `manualChunks`, `ErrorBoundary`, and URL state sync (`BUG-070`–`BUG-076`). |
| **Phase 6D** | Tailwind v4 `@theme inline` token bridge, `@layer` cascade fixes, 17 Tier-A stylesheets migrated to utilities + `cn()`, updated CSS architecture rules (`BUG-077`–`BUG-086`). |
| **Phase 7** | Pure `turnStreamParser.ts` SSE & incremental JSON narrative/reasoning parser, `POST /api/turn/stream` with automatic buffered fallback, leaf `LiveGeneratingResponse` streaming UI (`BUG-087`–`BUG-092`). |
| **Phase 8A** | Pure `lorebookScanner.ts` single-pass scan with composite `${lorebookId}:${uid}` timing keys, bounded ST recursive scanning & inclusion groups, lorebook diagnostics & quick scan tester (`BUG-093`–`BUG-099`). |
| **Phase 8B** | Centralized `refreshContextUsage` & revision observers, mid-story Edit Profile / Inventory / Add from Library controls, cross-chapter Story Search & `.md`/`.txt` Story Export (`BUG-100`–`BUG-104`). |
| **Phase 9A** | ADR-0002 deterministic Head-Turn Swipes (`< 1 / N >`), SSE streaming retry/swipe (`POST .../retry/stream`, `.../swipe`), `React.memo` isolation (`BUG-170`–`BUG-172`). |
| **Phase 9B** | Standalone `Impersonate` (`POST .../impersonate`), atomic Manual Message Insert (`POST .../messages/manual`), and transient one-shot `[OOC]` directive steering (`BUG-173`–`BUG-175`). |
| **Phase 10A** | Pragmatic CCv2/CCv3 card interop (`ccv3` fallback, `character_book` auto-import & `linkedLorebookIds`, `Start from Card Greeting` + opening swipes, `chara_card_v2` export, `BUG-176`–`BUG-177`). |
| **Phase 10B** | Per-playthrough `textProviderId` & `presetId` pins (excluded from snapshots, preserved across branching/merges), single-snapshot `ProviderManager` resolution, Live Journal Story Model & Preset selectors. |
| **Context Meter & Chapter UX** | Hybrid A+B Context Meter (hatched Output/Safety Reserve, `usableBudget` headroom, 3-state provenance, unified interactive popover, pre-drop pill), Chat Panel Memory Horizon hairline, provider-scoped `tokenCalibrationKey`, unified story-turn metering, and Current Chapter coverage strip, cause-aware verdict & live summarizer pre-flight (`BUG-190`–`BUG-191`). |
| **Scenario Cards** | Dedicated Scenario Library (`data/scenarios/<slug>/`), 4-tab Studio Editor, direct-editable folded CCv2/CCv3 import/export + Copy-to-Scenarios, live-linked `Playthrough.scenarioId` + Local Story Hook (`scenarioDescription`), 4-step Setup (`Persona → Scenario → Cast → Setting`), solo Scenario cover at Priority #3, shielded dual-source `compiledScenario` macros, standalone `ADR-0003` Scenario AI Tagging & Brainstorm, and full 8-field CCv2 `includeOriginalCard` parity for Character Brainstorm (`BUG-199`–`BUG-203`, `BUG-205`–`BUG-210`). |
