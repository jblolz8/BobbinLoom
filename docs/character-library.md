---
title: Character library
section: Characters
order: 80
---

# Character library

---

## Overview

The character library is a **Booru-style gallery** of reusable character cards —
browse/search by tag, view avatars, import cards from SillyTavern/CCv2 formats,
and run **AI-assisted** workflows on them: automatic **tag suggestion**, an
interactive **brainstorming assistant**, and **CCv2 → BL conversion**.

Everything here lives in the **library** (`data/characters/…`) — a persistent,
editable collection — as opposed to a *playthrough's* cast (which is a private
snapshot of templates). The two connect via **Save to Library** from the sheet UI.

---

## 1. Storage — folder-per-entity

Each character is a **folder** under `data/characters/<slug>/`:

```
data/characters/mira/
  mira.json        # the BL character template record
  mira.png         # optional avatar (shown in the gallery)
  mira.v2.json     # older versions kept under the same lineageId (Save to Library → newVersion)
```

- **`<slug>.json`** — the canonical BL record (see `character-format.md` schema). Cards also support an optional **Variant Title** (`title`, e.g. `"Alice (Winter AU)"`) distinct from the in-story **Character Name** (`name`, `"Alice"`) that the AI sees, plus **Card Family** lineage (`parentId` / `lineageId`) so alternate versions and variants stay grouped as a family tree.
- **`<slug>.bl.json`** — a *sidecar* written transiently when a **CCv2 card is
  imported** but not yet converted. On successful **apply**, the converted record
  becomes `<slug>.json` and the stale `.bl.json` sidecar is removed, so the
  library reads exactly **one** record per card.
- **`<slug>.webp` / `<slug>.png`** — portrait and profile avatar images (automatically transcoded to compact WebP on upload/import when supported, with PNG fallback).
- **`.bak` folders** — corrupt files are quarantined (renamed with a `.bak`
  suffix) rather than failing the whole load; deleted entities are quarantined
  to `<slug>.bak/` so nothing is silently lost.

The store tolerates a corrupt file inside a folder (quarantines it and loads the
rest) and reports the quarantine path in the log.

---

## 2. Tags & taxonomy

Tags are **`string[]`** stored on the character template — either namespaced (`species:fox`, `rating:nsfw`, `theme:enchantress`, `copyright:pokemon`) or standalone (`nsfw`, `elf`, `adventurer`, `submissive`). Tags drive the library's **search + sidebar filtering**, and each tag renders with a color derived from the shared taxonomy configured in **Settings → Tags & Taxonomy** — see [Settings & interface](settings-and-interface.md#tags--taxonomy) for built-in categories, resolution order, and `TagTaxonomyConfig`.

---

## 3. Card import, export & CCv2 conversion

Import accepts **BobbinLoom `.webp` / `.png` cards** (embedded `bobbinloom_chara` payload), **`.charapack` family archives** (bundling a card family tree and avatars), **SillyTavern CCv2 / CCv3 PNG cards** (`ccv3` with `chara` tEXt/iTXt fallback), or **standalone JSON** cards (V1 flat, V2 `chara_card_v2`, V3 `chara_card_v3`, or BL JSON; `system_prompt` and `post_history_instructions` remain excluded so Prompt Presets stay the single prompt-behavior source of truth). The route allows large uploads (`bodyLimit: 25MB`) for high-resolution portraits and family packs. Export is unified under the editor header's **Export** dropdown, supporting `.webp` (default), `.png`, `.json`, standard `chara_card_v2` (`.png` / `.json`) compatibility export, and `.charapack` family tree bundles.

- **4-Tab Editor Studio, Greetings & Embedded Lorebooks:** The character editor uses a 4-tab layout — **Sheet**, **Greetings & Interop**, **Meta & Art**, and (when backed by an imported card) **Original Diff**. Imported cards preserve `personality`, `mesExample`, `firstMes`, and `alternateGreetings` (editable in the **Greetings & Interop** tab and compiled via `Character Personality` / `Chat Examples` Engine Markers or `{{personality}}` / `{{mesExamples}}` macros). Any embedded `character_book` automatically imports into the Lorebook Library and links to the card via `linkedLorebookIds` (and is pre-selected during Playthrough Setup). In **New Playthrough**, cards with a `firstMes` enable **"Start from Card Greeting"** with macro expansion and turn-0 **Head-Turn Swipes** across `alternateGreetings`.

- **Copy to Scenarios (`POST /api/characters/:id/copy-to-scenario`):** Both the Character Library card menu and the Character Editor header include a non-destructive **Copy to Scenarios** action that creates an editable Scenario Card (carrying folded prose, cover art, greetings, linked lorebooks, tags, and preserved CCv2 backup fields) without mutating or deleting the original Character Card — useful for SillyTavern world/scenario cards previously imported into Characters.
- **Dedup:** importing a card whose name+creator already exists as a converted
  BL record is a no-op (`already_converted` notice).
- **Avatar:** the imported PNG is served as the character's avatar via
  `GET /api/characters/:id/avatar`; non-PNG / non-CCv2 records 404 and the
  client falls back to a letter placeholder. The path is resolved from the
  record, never the request, so the slug can't read arbitrary files.
- **Read-only sheets:** a character backed by an un-converted CCv2 card has a
  **read-only sheet** — `content`/`clothing` edits are rejected (both at the
  engine `applyStatePatch` level and the PUT route). Runtime fields (mood,
  towardPlayer, memorySummary, conditions, flags) and name remain
  editable.
- **Not cast-selectable:** CCv2 cards are **disabled in the Setup cast picker**
  (with a "Convert to BL first to be able to select" warning) and `resolveCast`
  skips them server-side, so they can never enter a playthrough cast. Convert the
  card to BL before you can start a scenario with it.

### Conversion (`POST /api/characters/:id/convert`)

Two actions, driven by the two-pane diff UI:

- `generate` — ask the LLM to draft the BL sheet from the CCv2 content, with
  optional `feedback` + `currentContent` for targeted retries. An optional
  `format` targets a specific character format (defaults to the active preset's).
- `apply` — commit a generated `content` (the diff's edited pane), update the
  record, and remove the stale `.bl.json` sidecar.

The UI shows a **true two-pane git-style side-by-side diff** (BL / Original /
Both tabs) before applying. A **format picker** beside the action lets you choose
which preset's sheet structure to target, defaulting to the active preset.

### Reformat (`POST /api/characters/:id/reformat`)

For **native BL records** whose sheet no longer matches the selected format, the
edit view shows **"Update into Newer Format with AI"**. It restructures the stored
sheet into the target format with the same preview/accept diff flow — never a
blind overwrite:

- `generate` — restructure the sheet into the target `format`; optional
  `feedback` + `currentContent` for targeted retries.
- `apply` — commit the accepted `content` to the record.

CCv2 sheets are rejected here ("convert to BL first").

---

## 4. AI tag suggestion

`POST /api/characters/suggest-tags` → `provider.suggestCharacterTags(...)`.

Takes the sheet (`name`, `content`), optional `creatorNotes`, `currentTags`,
`guidance`, and the **existing library taxonomy** (`libraryTags`) as context, and
returns `string[]` of suggested tags. The model proposes tags consistent with the
existing library vocabulary (so it doesn't invent wildly off-taxonomy tags).

---

## 5. AI character brainstorming assistant

`POST /api/characters/brainstorm` -> `provider.brainstormCharacter(...)`.

An **interactive, chat-style** refinement session for a character card, opened from the editor's
brainstorm button. Request:

```ts
{
  character: {
    name; content; creatorNotes?; tags?;
    ccv2Content?; scenario?; personality?; mesExample?;
    firstMes?; alternateGreetings?; ccv2CreatorNotes?; ccv2Tags?;
  },
  chatHistory: [{ role: "user"|"assistant"; content }],  // multi-turn; a reply's proposals are
                                                         // folded back in as a fenced block
  userMessage: string,
  includeOriginalCard?: boolean,     // attach all 8 preserved original CCv2 fields via formatOriginalCcv2Reference
  allowNewSections?: boolean,        // may a section the format does not list be proposed
  providerId?: string,               // which connection to think with; absent = the active one
  format?: CharacterFormat           // the section guidance the assistant should follow
}
```

Response:

```ts
{
  reply: string,                    // prose, rendered as markdown
  proposedChanges?: {
    sections?: ProposedSectionChange[];  // [{ header, body }] - editable sheet sections
    name?: string;
    creatorNotes?: string;
    tags?: string[];
    fullContent?: string;                // whole-sheet replacement, shown behind a fold
  },
  unmappedHeaders?: string[],       // proposed sections that were dropped (see below)
  newSections?: string[],           // proposed sections kept as additions, for the card to mark
  model?: string                    // shown as a badge, so a reply is attributable
}
```

### The reply contract

The model is asked for **markdown prose** followed by exactly one fenced `json` block holding
`proposedChanges`. Every `json` fence is stripped from what the reader sees, and a model that still
answers with the old whole-JSON envelope is read rather than shown - a wall of JSON in a chat
bubble is never the outcome. No `response_format` is requested, so the assistant works with
providers that reject it.

### Sections outside the format

`allowNewSections` (default **true**) decides what happens to a `[Cat Traits]` or `[Daily Life]`
the sheet has no room for:

- **Allowed** - the section is kept, listed by the card with a **New section** marker, and applying
  it appends it to the end of the sheet. This is safe: `applySectionChanges` adds unknown headers
  after the known ones, and `isFormatAligned` only asks that the format's own sections are present
  and in order, so an addition never triggers the reformat prompt.
- **Not allowed** - the section is dropped and reported to the reader as *"Not on this sheet, so
  left out: ..."*, which is the behaviour before the setting existed.

Either way, a proposed header that *nearly* matches a real section is applied **to that section**,
never beside it: an exact match ignoring case and punctuation (`likes`, `[LIkes]`) or a name joined
by a connector (`Likes & Dislikes`, `Personality and Voice`, `Personality: Voice`) resolves to the
canonical header. A name that merely starts with one - `[House Cat]` next to a `[House]` section -
does not, because a bare space means a different name rather than the same one with a clause. The
prompt agrees with the setting: when additions are allowed the assistant is invited to propose a
section of its own; when they are not, it is told never to invent one.

### Settings

`GET`/`PUT /api/settings/brainstorm` - stored in `AppSettings`, surfaced by the panel's settings
button:

| Field | Default | Meaning |
| --- | --- | --- |
| `includeOriginalCard` | `false` | attach all 8 preserved original CCv2 fields (`ccv2Content`, `scenario`, `personality`, `mesExample`, `firstMes`, `alternateGreetings`, `ccv2CreatorNotes`, `ccv2Tags`) via `formatOriginalCcv2Reference` (full parity with Scenario Brainstorm) |
| `textProviderId` | `null` | connection to brainstorm with; `null` = the active one |
| `allowNewSections` | `true` | see above |
| `confirmReset` | `true` | ask before resetting the brainstorm session (`brainstormConfirmReset`) |

### The conversation

Messages render as markdown (headings, lists, bold, quotes) and carry **Copy**, **Edit** (user
messages), **Regenerate** (latest reply), and **Revert & Retry** (earlier replies). Editing a user
message truncates what follows and re-asks only when that message was the last one; Revert & Retry
confirms when later messages would be dropped. Sessions persist beside each saved character on disk
at `data/characters/<slug>/brainstorm/session.json` — an unsaved new character keeps its discard
warning, and the editor attaches a browser `beforeunload` guard whenever card edits are unsaved or
an AI Brainstorm turn is in flight. Unsent composer prompts persist independently via an instant
`localStorage` mirror paired with a debounced `PUT /api/characters/:id/brainstorm/draft` sidecar at
`data/characters/<slug>/brainstorm/draft.json` (transparently merged on
`GET /api/characters/:id/brainstorm` with newest-timestamp-wins cross-device sync). New unsaved
cards hold drafts under a `:new` key that migrates to the saved card on Save and clears on explicit
Discard; Reset / Clear Chat (`DELETE /api/characters/:id/brainstorm`) clears `session.json` only
and keeps the current composer draft intact. Applying proposals writes into the editor's draft, so
neither sheet edits nor uncommitted applied flags reach disk until the character is saved.

---

## 6. API surface (character library)

| Method & path | Purpose |
|---|---|
| `GET /api/characters` | list templates |
| `GET/POST /api/characters`, `PUT/DELETE /api/characters/:id` | CRUD |
| `POST /api/characters/import` | import BL `.webp`/`.png`, `.charapack`, or CCv2/CCv3 PNG/JSON card (25MB bodyLimit) |
| `GET /api/characters/:id/export` | export card as `.webp`, `.png`, `.json`, or `.charapack` family bundle |
| `POST /api/characters/:id/export-ccv2` | export card as standard `chara_card_v2` JSON or PNG |
| `POST /api/characters/:id/copy-to-scenario` | non-destructively copy card into the Scenario Library (`data/scenarios/`) |
| `GET /api/characters/:id/avatar` | serve card avatar (`.webp` / `.png`) |
| `POST /api/characters/:id/convert` | CCv2→BL `generate` / `apply` |
| `POST /api/characters/:id/reformat` | BL sheet → target format `generate` / `apply` |
| `POST /api/characters/suggest-tags` | AI tag suggestion |
| `POST /api/characters/brainstorm` | AI brainstorming assistant |
| `GET/PUT/DELETE /api/characters/:id/brainstorm` | Read (including merged draft), save, or clear persisted brainstorm session (`DELETE` keeps composer draft intact) |
| `PUT /api/characters/:id/brainstorm/draft` | Atomically persist or clear unsent brainstorm composer draft (`brainstorm/draft.json`) |
| `PUT /api/playthroughs/:id/characters/:characterId` | edit runtime/template fields (guards read-only CCv2 sheets) |
| `POST /api/playthroughs/:id/characters/:characterId/save-to-library` | Save to Library (`update`/`newVersion`) |

**The library card is the origin.** A playthrough's cast member carries the card's id but its own copy of
the sheet, so the story can grow it without touching the card (and two timelines can grow it differently).
Writing back is therefore an explicit choice in the sheet dialog, offered when the two have diverged:
`update` overwrites the card every future playthrough starts from, `newVersion` keeps the original and
mints a version beside it. The dialog shows the comparison before either.

---

## Data files

- `data/characters/<slug>/` — library records, avatars, versioned templates.
- `data/user-settings.json` — runtime overrides: the **global prompt config** (`activePresetId` + `promptConfig`), `tagTaxonomy` (custom categories + tag overrides), theme/avatar shape. Gitignored; `data/settings.json` is the shipped-default template only.
