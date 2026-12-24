---
title: Scenario cards
section: World
order: 52
---

# Scenario cards

A **Scenario Card** is a reusable, open-ended worldbuilding, premise, and rules card (inspired by SillyTavern CCv2/CCv3 "scenario" cards such as *Reversed Gender Roles*, *Anthrostate*, *Specific Fantasy Sandbox*, or *Alien Bacteria Rules*) that immerses a playthrough without being forced into the Character Cast state machine or hardened into keyword-only Lorebook entries.

See [ADR-0004](adr/0004-scenario-cards-live-links-folding-and-macros.md) for the locked architectural decisions behind live-linked ownership, folded CCv2/CCv3 import, solo cover priority, and macro scoping.

- **Composable with Cast & Lorebooks:** A playthrough can pair any optional Persona + optional **Scenario Card** + 0..N Character Cards + 0..N Lorebooks + optional **Local Story Hook** (`scenarioDescription`).
- **Organic NPCs:** Characters mentioned in prose inside a Scenario Card do *not* require upfront Character Sheets—they stay in Scenario context and enter play organically via BobbinLoom's existing `characterAddSimple` → `characterFleshOut` pipeline.

---

## 1. Library, Navigation & Storage

- **Top-level navigation order (Home tabs & PlayView manager modals):**
  **`Playthroughs` → `Scenarios` → `Characters` → `Lorebooks` → `Personas`**
- **Storage layout (folder-per-entity under `data/scenarios/<slug>/`):**
  ```text
  data/scenarios/<slug>/
    <slug>.json                 # canonical ScenarioCard record
    <slug>.webp / <slug>.png    # optional cover art (WebP transcoding with PNG fallback)
    brainstorm/session.json     # persisted AI Scenario Brainstorm chat session
    brainstorm/draft.json       # persisted unsent Brainstorm composer draft + draftUpdatedAt
  ```
  - Corrupt files and deletions quarantine to `.bak` (matching Character Library safety), and `Settings → Files & Storage` accounts for `data/scenarios/` in storage breakdown and `.bak` cleanup.
  - Reuses the shared **Tag Taxonomy** (`Settings → Tags & Taxonomy`, `"playthrough"` scope so Scenario tags match colors/categories when pre-seeding Playthrough tags in Setup), `TagSidebar`, Booru-style gallery filtering, pagination, and cover upload/crop (`ImageCropModal`) pipeline.
  - **Duplicate only:** Simple **Duplicate** action; no Card Family trees (`parentId`/`lineageId`) and no `.charapack` family bundles.

### Data Shape (`ScenarioCardSchema`)

- **Core fields:** `id`, `name`, `summary` (optional short gallery blurb), `content` (freeform Markdown or optional `[Section]` prose), `tags`, `creator`, `creatorNotes`, `createdAt`, `updatedAt`.
- **Card interop & cover fields (all optional):**
  - `spec?: "bobbinloom_scenario"`, `specVersion?: string`, `cardVersion?: string`
  - `firstMes?: string`, `alternateGreetings?: string[]`
  - `linkedLorebookIds?: string[]` (auto-imported from embedded `character_book`)
  - Original CCv2/CCv3 backup for Brainstorm reference, Original Diff, and compatibility export: `ccv2Content?: string` (original `description`), `ccv2Scenario?: string`, `ccv2Personality?: string`, `ccv2MesExample?: string`, `ccv2CreatorNotes?: string`, `ccv2Tags?: string[]`
  - Cover bookkeeping: `customPortrait?: string`, `profileImage?: string`, `avatarUpdatedAt?: number`

### 4-Tab Studio Editor

The Scenario Editor mirrors the Character Editor's 4-tab studio layout:

1. **Content** — Name, optional short Summary, freeform Markdown / optional `[Section]` content editor, Creator & Creator Notes, and Tags (with AI Tag Suggestion grounded in library taxonomy).
2. **Greetings & Lorebooks** — Primary Greeting (`firstMes`), reorderable Alternate Greetings (`alternateGreetings`), and Linked Lorebooks checklist (`linkedLorebookIds`).
3. **Meta & Art** — Cover art preview, Upload Cover (cropped via `ImageCropModal`), Delete Cover, and card version / spec metadata.
4. **Original Diff** _(conditional — shown when the Scenario Card carries preserved CCv2 backup fields)_ — Side-by-side comparison against the preserved original CCv2 fields (`ccv2Content`, `ccv2Scenario`, `ccv2Personality`, `ccv2MesExample`, `ccv2CreatorNotes`, `ccv2Tags`).

The sticky editor header displays an estimated token indicator (`~N tok`), a unified **Export** dropdown (`.webp` default `bobbinloom_scenario`, `.png`, `.json`, plus `chara_card_v2` `.png` / `.json`), Brainstorm toggle, and Save controls. A browser `beforeunload` guard warns against accidental refreshes or tab closes whenever the card has unsaved form edits or an active AI Brainstorm turn is in flight (persisted Brainstorm composer drafts survive reload automatically and do not trigger leave warnings on their own).

---

## 2. Live-Linked Ownership & Playthrough Integration

- **`Playthrough.scenarioId?: string` (Live-Linked):**
  - References a Scenario Card by ID (mirroring `lorebookIds`), resolved at prompt-build time via an injectable `getScenario` seam.
  - **Locked against AI mutation:** Dynamic story consequences live in `worldState`, `chapters`, and `memoryEvents`; editing a Scenario Card in the library immediately updates existing and older playthroughs referencing it.
  - **Excluded from `TurnSnapshotSchema`:** Preserved across Retry, Truncate, and Revert (like `lorebookIds`, `presetId`, and `textProviderId`), adding zero snapshot bloat, and reconciled safely across concurrent mid-turn edits (`mergeConcurrentPlaythroughEdits`).
  - **Graceful degradation:** If a linked Scenario Card is deleted from the library (or absent after `.blplay.zip` import on another machine), the playthrough never crashes—**Journal → Setup → Setting & Scenario** displays a clear missing-scenario warning with swap/detach controls, and `.blplay.zip` import surfaces a non-fatal warning.
- **`Playthrough.scenarioDescription?: string` (Local Story Hook):**
  - Remains the optional per-playthrough local premise/hook/twist editable mid-story in **Journal → Setup → Setting & Scenario**, right alongside the live Scenario Card selector (attach / swap / detach). Saving refreshes the Context Meter automatically.

---

## 3. Playthrough Setup (4-Step Flow)

New Playthrough Setup follows **4 steps**:

**`1. Persona → 2. Scenario → 3. Cast → 4. Setting`**

- **Step 2 (`Scenario`, optional):** Browse/search Scenario Cards (cover, summary, tags, linked lorebooks, and greeting count) or leave unselected (*None / Custom Setting*).
  - Selecting a Scenario Card automatically pre-selects its `linkedLorebookIds` and pre-seeds playthrough `tags` (both remain editable in Step 4, without clobbering manual user edits).
- **Step 4 (`Setting`):**
  - Title (defaults/suggests from the Scenario Card name when untouched) and optional **Local Story Hook** (`scenarioDescription`).
  - **Lorebooks** checklist pre-populated from both Scenario's and Cast's `linkedLorebookIds`.
  - **Start from Card Greeting:** Unified `SimpleSelect` greeting picker offering **Scenario Card greetings first**, followed by any selected Cast members' greetings (`clampGreetingIndex`), seeding turn-0 **Head-Turn Swipes** (`headSwipeState`) across `alternateGreetings` (supporting 0-cast Scenario openings as well as multi-cast stories).
  - **Generate Opening (*Quick* / *Fleshed-out*):** Pre-composes the resolved Scenario Card content + optional Local Story Hook + Cast + Lorebooks into `generateScenarioSeed` (and respects `allowAdditionalCharacters`).
  - **Start Blank:** Links `scenarioId` (and optional `scenarioDescription`) with zero generated messages.

---

## 4. Cover Art Priority Chain

`resolvePlaythroughCover` (`src/server/coverResolver.ts`) resolves playthrough covers in this order:

1. **Manual cover** (`playthrough.cover`)
2. **Latest story/gallery image** (newest non-hidden message image, then `playthrough.galleryImages`)
3. **Linked Scenario Card cover** (when `playthrough.scenarioId` resolves to a Scenario Card with cover art — rendered **solo**, never mixed with cast portraits)
4. **Present cast collage** (up to 4 active cast portraits)
5. **Placeholder** (monochrome BobbinLoom mark)

---

## 5. Prompt Composition & Macro Contract

- **Scenario Card macros:** Before composing `compiledScenario` (and when expanding Scenario greetings), `composeScenarioContext` expands `{{user}}` → player character name and **`{{char}}` → Scenario Card's `name`** in a single non-re-scanning pass.
- **Local Story Hook macros:** `playthrough.scenarioDescription` keeps standard turn-level macro expansion (`{{user}}`, `{{char}}` = active cast names).
- **Dual-source `compiledScenario` composition (`promptBuilder.ts`):**
  - Both present: `<expanded Scenario Card content>\n\n[Local Story Hook]\n<expanded scenarioDescription>`
  - Only one present: that block alone (no empty wrapper).
  - Feeds the `Scenario` Engine Marker (`ENGINE_MARKER_IDS.SCENARIO`), `{{scenario}}` macro (shielded with collision-free sentinels in `src/engine/macros.ts` so inline `{{scenario}}` produces byte-identical output with zero 8-pass double-evaluation), and fallback `SCENARIO` block in `World & Runtime State`, deduplicated together under `emittedSurfaces.has("scenario")`.
  - Auxiliary story consumers (`impersonate`, `imageContext`, `buildFleshOutStoryContext`, playthrough tag suggestion, `buildOpeningPrompt`, and story export) all resolve the same dual-source scenario text via `resolvePlaythroughScenarioText`.

---

## 6. CCv2/CCv3 Import, Folding, Export & Copy from Characters

- **Import (`POST /api/scenarios/import`):** Accepts native BobbinLoom `.webp`/`.png` (`bobbinloom_scenario`), `.json`, or SillyTavern CCv2/CCv3/V1 `.png`/`.json` (25 MB limit).
  - **No conversion gate:** Imported CCv2/CCv3 cards become immediately editable, playable Scenario Cards.
  - **Clean content folding:** Non-empty `description`, `scenario`, `personality`, and `mes_example` fold cleanly into `content` (with normalized LF line endings and labeled `[Section]` headers when multiple fields are present), while preserving raw original CCv2 fields (`ccv2Content`, `ccv2Scenario`, `ccv2Personality`, `ccv2MesExample`, `ccv2CreatorNotes`, `ccv2Tags`) for Brainstorm reference, Original Diff, and compatibility export.
  - Preserves `firstMes` and `alternateGreetings`; auto-imports embedded `character_book` into the Lorebook Library and attaches via `linkedLorebookIds`.
  - **Security invariant:** `system_prompt` and `post_history_instructions` are strictly excluded on import—and raw PNG/WebP cover buffers are stripped of embedded card metadata chunks before persisting on disk—so Prompt Presets remain the single prompt-behavior source of truth.
- **Copy to Scenarios (`POST /api/characters/:id/copy-to-scenario`):** Available non-destructively from both the Character Library menu and the Character Editor header, creating an editable Scenario Card (carrying folded prose, cover art, greetings, linked lorebooks, tags, and preserved CCv2 backups) without mutating or deleting the original Character Card.
- **Export (`GET /api/scenarios/:id/export`):** Native `.webp` (default, embedded `bobbinloom_scenario` `BLOM` chunk), `.png`, `.json`, plus `chara_card_v2` (`ccv2-png` / `ccv2-json`) compatibility export with embedded linked lorebooks as `character_book`.

---

## 7. AI Workflows (`ADR-0003` Compliant)

Per [ADR-0003](adr/0003-server-owned-settings-task-providers-and-frozen-turn-provider.md), **`TurnProvider` stays frozen**. Scenario AI helpers run as standalone functions over `ResolvedProviderConfig` + `structuredCompletion.ts` / `brainstormRunner.ts`, resolved via `ProviderManager.resolveTaskProviderConfig(...)`:

- **AI Scenario Tag Suggestion (`POST /api/scenarios/suggest-tags`):** Routes through `taskProviders.tag` (with optional per-request `providerId`), grounding proposals in canonicalized library taxonomy tags.
- **AI Scenario Brainstorming Assistant (`POST /api/scenarios/brainstorm`):**
  - Routes through `taskProviders.brainstorm` (with optional per-request `providerId`), persisted per saved card at `data/scenarios/<slug>/brainstorm/session.json` (`GET`/`PUT`/`DELETE /api/scenarios/:id/brainstorm`), sharing brainstorm settings (`includeOriginalCard`, `textProviderId`, `confirmReset`).
  - **Persistent composer drafts (`brainstorm/draft.json`):** Unsent prompts mirror instantaneously to `localStorage` and debounce-sync to `PUT /api/scenarios/:id/brainstorm/draft` (`brainstorm/draft.json`, merged transparently on `GET /api/scenarios/:id/brainstorm`) using newest-timestamp-wins resolution across tabs and devices (with sequenced clears and `keepalive` flushes on unload). Brand-new unsaved cards persist under a `:new` browser key that promotes to the saved card on Save and clears on explicit Discard. Resetting/clearing the chat (`DELETE /api/scenarios/:id/brainstorm`) clears `session.json` only and keeps your current composer draft intact.
  - Freeform-friendly editing: supports Markdown prose and optional `[Section]` headers, proposing structured updates to `name`, `summary`, `content` (section edits or full replacement), `creatorNotes`, `tags`, and greetings (`firstMes`, `alternateGreetings`).
  - When `includeOriginalCard` is enabled, sends all 8 preserved original CCv2 fields (`ccv2Content`, `ccv2Scenario`, `ccv2Personality`, `ccv2MesExample`, `firstMes`, `alternateGreetings`, `ccv2CreatorNotes`, `ccv2Tags`) via the shared `formatOriginalCcv2Reference` formatter (matching Character Brainstorm's full parity).

---

## 8. API Surface (Scenario Library)

| Method & path | Purpose |
|---|---|
| `GET /api/scenarios`, `GET /api/scenarios/:id` | List or read Scenario Cards |
| `POST /api/scenarios`, `PUT/DELETE /api/scenarios/:id` | Create, update, or quarantine-delete (`.bak`) a Scenario Card |
| `POST /api/scenarios/:id/duplicate` | Simple duplicate (including cover art) |
| `GET/POST/DELETE /api/scenarios/:id/cover` | Stream, upload/transcode, or remove Scenario cover art |
| `POST /api/scenarios/import` | Import native `bobbinloom_scenario` or CCv2/CCv3/V1 `.webp`/`.png`/`.json` (25 MB limit) |
| `GET /api/scenarios/:id/export` | Export `.webp` (default), `.png`, `.json`, `ccv2-png`, or `ccv2-json` |
| `POST /api/scenarios/suggest-tags` | Standalone AI tag suggestion (`taskProviders.tag`) |
| `POST /api/scenarios/brainstorm` | Standalone AI brainstorming assistant (`taskProviders.brainstorm`) |
| `GET/PUT/DELETE /api/scenarios/:id/brainstorm` | Read (including merged draft), save, or clear persisted brainstorm session (`DELETE` keeps composer draft intact) |
| `PUT /api/scenarios/:id/brainstorm/draft` | Atomically persist or clear unsent brainstorm composer draft (`brainstorm/draft.json`) |
| `POST /api/characters/:id/copy-to-scenario` | Non-destructively copy a Character Card into the Scenario Library |
