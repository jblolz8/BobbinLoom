---
title: Scenario Cards (Planned)
section: Planned
order: 999
---

# Scenario Cards — Implementation Spec (Planned)

> **Status:** Planned (agreed pre-implementation spec; see [ADR-0004](../adr/0004-scenario-cards-live-links-folding-and-macros.md)). Living reference docs remain strictly truthful to currently shipped code until this milestone lands, at which point this spec graduates into `docs/scenarios.md` and living docs sync.

## 1. Purpose & Core Model

A **Scenario Card** is a reusable, open-ended worldbuilding, premise, and rules card (inspired by SillyTavern CCv2/CCv3 "scenario" cards such as *Reversed Gender Roles*, *Anthrostate*, *Specific Fantasy Sandbox*, or *Alien Bacteria Rules*) that immerses a playthrough without being forced into the Character Cast state machine or hardened into keyword-only Lorebook entries.

- **Composable with Cast & Lorebooks:** A playthrough can pair any optional Persona + optional **Scenario Card** + 0..N Character Cards + 0..N Lorebooks + optional **Local Story Hook**.
- **Organic NPCs:** Characters mentioned in prose inside a Scenario Card do *not* require upfront Character Sheets—they stay in Scenario context and enter play organically via BobbinLoom's existing `characterAddSimple` → `characterFleshOut` pipeline.

---

## 2. Library, Navigation & Storage

- **Top-level navigation order (Home tabs & PlayView modal managers):**
  **`Playthroughs` → `Scenarios` → `Characters` → `Lorebooks` → `Personas`**
- **Storage layout (folder-per-entity under `data/scenarios/<slug>/`):**
  ```text
  data/scenarios/<slug>/
    <slug>.json                 # canonical ScenarioCard record
    <slug>.webp / <slug>.png    # optional cover art (WebP transcoding with PNG fallback)
    brainstorm/session.json     # persisted AI Scenario Brainstorm chat session
  ```
  - Corrupt files and deletions quarantine to `.bak` (matching Character Library safety).
  - Reuses the shared **Tag Taxonomy** (`Settings → Tags & Taxonomy`), `TagSidebar`, Booru-style gallery filtering, pagination, and cover upload/crop pipeline.
  - **Duplicate only (v1):** Simple **Duplicate** action; no Card Family trees (`parentId`/`lineageId`) and no `.charapack` family bundles in v1.

### Data Shape (`ScenarioCardSchema`)

- **Core fields:** `id`, `name`, `summary` (optional short gallery blurb), `content` (the **main course** — freeform Markdown or optional `[Section]` prose), `tags`, `creator`, `creatorNotes`, `createdAt`, `updatedAt`.
- **Card interop & cover fields (all optional, no `.default()` traps):**
  - `spec?: "bobbinloom_scenario"`, `specVersion?: string`, `cardVersion?: string`
  - `firstMes?: string`, `alternateGreetings?: string[]`
  - `linkedLorebookIds?: string[]` (auto-imported from embedded `character_book`)
  - Original CCv2/CCv3 backup for Brainstorm reference & re-export: `ccv2Content?: string` (original `description`), `ccv2Scenario?: string`, `ccv2Personality?: string`, `ccv2MesExample?: string`, `ccv2CreatorNotes?: string`, `ccv2Tags?: string[]`
  - Cover bookkeeping: `customPortrait?: string`, `profileImage?: string`, `avatarUpdatedAt?: number` (or dedicated `coverImage` matching the existing avatar/cover resolver conventions).

---

## 3. Live-Linked Ownership & Playthrough Integration

- **`Playthrough.scenarioId?: string` (Live-Linked):**
  - References a Scenario Card by ID (mirroring `lorebookIds`), resolved at prompt-build time via a `lookupScenario` seam.
  - **Locked against AI mutation:** Dynamic story consequences live in `worldState`, `chapters`, and `memoryEvents`; editing a Scenario Card in the library immediately updates existing and older playthroughs referencing it.
  - **Excluded from `TurnSnapshotSchema`:** Preserved across Retry, Truncate, and Revert (like `lorebookIds`, `presetId`, and `textProviderId`), adding zero snapshot bloat.
  - **Graceful degradation:** If a linked Scenario Card is deleted from the library (or absent after `.blplay.zip` import on another machine), the playthrough never crashes—**Journal → Setup** displays a clear missing-scenario warning with attach/swap/detach controls, and `.blplay.zip` import may surface a non-fatal warning.
- **`Playthrough.scenarioDescription?: string` (Local Story Hook):**
  - Preserved as the optional per-playthrough local premise/hook/twist editable mid-story in **Journal → Setup → Setting & Scenario**, right alongside the live Scenario Card selector (attach / swap / detach).

---

## 4. Playthrough Setup (4-Step Flow)

New Playthrough Setup expands from 3 steps to **4 steps**:

**`1. Persona → 2. Scenario → 3. Cast → 4. Setting`**

- **Step 2 (`Scenario`, optional):** Browse/search Scenario Cards (cover, summary, tags, linked lorebooks, greeting count) or leave unselected (*None / Custom Setting*).
  - Selecting a Scenario Card automatically pre-selects its `linkedLorebookIds` and pre-seeds playthrough `tags` (both remain editable in Step 4).
- **Step 4 (`Setting`):**
  - Title (may suggest/default from Scenario name if blank) and optional **Local Story Hook** (`scenarioDescription`).
  - **Lorebooks** checklist pre-populated from both Scenario's and Cast's `linkedLorebookIds`.
  - **Start from Greeting:** Unified `SimpleSelect` greeting picker offering **Scenario Card greetings first**, followed by any selected Cast members' greetings (`clampGreetingIndex`), seeding turn-0 **Head-Turn Swipes** (`headSwipeState`) across `alternateGreetings`.
  - **Generate Opening (*Quick* / *Fleshed-out*):** Passes the resolved Scenario Card content + optional Local Story Hook + Cast + Lorebooks into `generateScenarioSeed` (and respects `allowAdditionalCharacters`).
  - **Start Blank:** Links `scenarioId` (and optional `scenarioDescription`) with zero generated messages.
  - **Bundled UI copy fix:** Update stale helper copy at `SettingStepPanel.tsx:L658` (*"Later turns follow the active connection."*) to note pinned `textProviderId` precedence.

---

## 5. Cover Art Priority Chain

Updated resolution order in `src/server/coverResolver.ts`:

1. **Manual cover** (`playthrough.cover`)
2. **Latest story/gallery image** (newest non-hidden message image, then `playthrough.galleryImages`)
3. **Linked Scenario Card cover** (when `playthrough.scenarioId` resolves to a Scenario Card with cover art — rendered **solo**, never mixed with cast portraits)
4. **Present cast collage** (up to 4 active cast portraits)
5. **Placeholder** (monochrome BobbinLoom mark)

---

## 6. Prompt Composition & Macro Contract

- **Scenario Card macros:** Before composing `compiledScenario` (and when expanding Scenario greetings), expand `{{user}}` → player character name and **`{{char}}` → Scenario Card's `name`**.
- **Local Story Hook macros:** `playthrough.scenarioDescription` keeps standard turn-level macro expansion (`{{user}}`, `{{char}}` = active cast names).
- **Dual-source `compiledScenario` composition (`promptBuilder.ts`):**
  - Both present: `<expanded Scenario Card content>\n\n[Local Story Hook]\n<expanded scenarioDescription>`
  - Only one present: that block alone (no empty wrapper).
  - Feeds the `Scenario` Engine Marker (`ENGINE_MARKER_IDS.SCENARIO`), `{{scenario}}` macro, and fallback `SCENARIO` block in `World & Runtime State`, deduplicated together under `emittedSurfaces.has("scenario")`.
  - Benefits from prefix caching under default presets (where `Scenario` sits ahead of `Chat History`) and displays accurately in the Context Meter.

---

## 7. CCv2/CCv3 Import, Folding, Export & Cross-Library Helper

- **Import (`POST /api/scenarios/import`):** Accepts BobbinLoom `.webp`/`.png` (`bobbinloom_scenario`), `.json`, or SillyTavern CCv2/CCv3 `.png`/`.json` (25 MB limit).
  - **No forced conversion gate:** Imported CCv2/CCv3 cards become immediately editable, playable Scenario Cards.
  - **Clean content folding:** Non-empty `description`, `scenario`, `personality`, and `mes_example` fold cleanly into `content` (as labeled sections/blocks when multiple exist), while preserving the raw original CCv2 fields (`ccv2Content`, `ccv2Scenario`, `ccv2Personality`, `ccv2MesExample`, `ccv2CreatorNotes`, `ccv2Tags`) for Brainstorm reference and diffing.
  - Preserves `firstMes` and `alternateGreetings`; auto-imports embedded `character_book` into the Lorebook Library and attaches via `linkedLorebookIds`.
  - **Security invariant:** `system_prompt` and `post_history_instructions` remain strictly excluded on import so Prompt Presets remain the single prompt-behavior source of truth.
- **Cross-library helper:** Add a **"Copy to Scenarios"** (or **"Move to Scenarios"**) action on Character Cards so cards previously imported into the Character Library can transition cleanly into Scenarios without re-uploading.
- **Export:** Native `.webp` (default, embedded `bobbinloom_scenario` payload), `.png`, `.json`, plus `chara_card_v2` (`.png` / `.json`) compatibility export.

---

## 8. AI Workflows & Full-Parity Brainstorm (`ADR-0003` Compliant)

Per [ADR-0003](../adr/0003-server-owned-settings-task-providers-and-frozen-turn-provider.md), **`TurnProvider` stays frozen**. All new Scenario AI endpoints must be implemented as **standalone functions** over `ResolvedProviderConfig` + `structuredCompletion.ts`, reusing existing `taskProviders` routing slots:

- **AI Scenario Tag Suggestion (`POST /api/scenarios/suggest-tags`):** Routes through `taskProviders.tag` (with optional per-request `providerId`), grounding proposals in the existing library taxonomy.
- **AI Scenario Brainstorming Assistant (`POST /api/scenarios/brainstorm`):**
  - Routes through `taskProviders.brainstorm` (with optional per-request `providerId`), persisted per saved card at `data/scenarios/<slug>/brainstorm/session.json`, sharing brainstorm settings (`includeOriginalCard`, `textProviderId`, `confirmReset`).
  - Freeform-friendly editing: proposes structured updates to `name`, `summary`, `content` (section edits or full replacement), `creatorNotes`, `tags`, and greetings (`firstMes`, `alternateGreetings`).
  - When `includeOriginalCard` is enabled, sends the full preserved original CCv2 fields (`description`, `scenario`, `personality`, `mesExample`, `firstMes`, `alternateGreetings`, `ccv2CreatorNotes`, `ccv2Tags`) so the assistant understands the source card's full intent.
- **Character Card Brainstorm Full Parity (Bundled Upgrade):**
  - Upgrade Character Brainstorm's `includeOriginalCard` path (`useCharacterBrainstorm.ts`, `routes/characters.ts`, `openAiCompatibleProvider.ts`) from sending `ccv2Content` (`description`) alone to sending all preserved original CCv2 fields (`ccv2Content`, `scenario`, `personality`, `mesExample`, `firstMes`, `alternateGreetings`, `ccv2CreatorNotes`, `ccv2Tags`), bringing Character Brainstorm into full parity with Scenario Brainstorm and matching `BrainstormSettingsModal.tsx`'s copy.
