---
title: Character format
section: Characters
order: 70
---

# Character format

---

## Core principle

A character is a **stable prose sheet** (template) plus a **thin runtime state** (instance). The engine owns all state; the LLM narrates changes and proposes patches.

Three tracks, by weight:

| Track | Shape | Where it lives | Prompt treatment |
|---|---|---|---|
| **Detailed Character** | `CharacterTemplate` (static sheet) + `CharacterInstance` (runtime state) | Playthrough (templates also mirrored in the library `data/characters/<slug>/<slug>.json`, with older versions as `<slug>.v<N>.json`) | Full sheet when **Active (In-Scene)**, one-line when **Off-Screen (Absent)** |
| **Player** | `PlayerCharacter` (flat, no template/instance split) | Playthrough | Always full |
| **Simple Character** | Lightweight `CharacterInstance` (no template sheet) | Playthrough | Compact profile when **Active (In-Scene)**, one-line when **Off-Screen (Absent)** |

---

## 1. Character Template — the stable sheet

```ts
type CharacterTemplate = {
  id: string;
  lineageId?: string;   // version-family key for Save to Library (newVersion)
  name: string;
  version: number;
  content: string;      // the [Section] prose blob (below)
  summary: string;      // one-line "who they are" — powers the absent representation
  startingClothing: ClothingItem[]; // base outfit (transient states cleared on save)
  // — library / CCv2 metadata (all optional) —
  spec?: string;        // "bobbinloom_chara" for BL-native records
  creatorNotes?: string;
  creator?: string;
  tags?: string[];      // library tags, e.g. "species:fox", "rating:nsfw" (see character-library.md)
  extensions?: Record<string, unknown>;
  format?: "ccv2";      // present while backed by an un-converted CCv2 card
  cardRef?: { file: string; kind: "png" | "json" };
  cardVersion?: string;
  scenario?: string;
  ccv2Content?: string;        // original card content (kept after conversion)
  ccv2CreatorNotes?: string;
  ccv2Tags?: string[];
  // — record / avatar bookkeeping (all optional) —
  specVersion?: string;
  title?: string;
  customPortrait?: string;     // uploaded portrait filename
  profileImage?: string;       // uploaded profile-crop filename
  avatarUpdatedAt?: number;    // bumped on every avatar change, drives client cache-busting
  createdAt?: string;
  updatedAt?: string;
};
```

- `content` is a **text blob** with `[Section]` headers. The canonical sections are defined by the active preset's **character format** (see §1a below) — the shipped Default is `Species, Gender, Body, Appearance, Clothing, Personality, Communication - Public, Communication - Private, Likes, Dislikes` (10 sections); Default (NSFW) adds `Sexual Capabilities`. **Any additional headers are allowed** — models invent `[Voice]`/`[Quirks]` and that richness is a feature. `splitContentSections`/`joinContentSections` are exact inverses.
- `summary` is a real field because the absent one-liner needs a stable line; fallback for old templates is the first non-stub `[Personality]` bullet (`summaryFromContent`).
- `Playthrough.characterFormat` exists on the playthrough schema but is not read: the format
  always resolves from the **global prompt config**, so one edit reaches every playthrough's next
  turn. The field is kept for shape stability, not consulted.
- Templates are **never mutated during play**. Each playthrough keeps a private clone in `characterTemplates[]`; in-play sheet edits touch the clone, and the library copy only changes on explicit **Save to Library** (`saveToLibraryAction`, update = upsert by id in `data/characters/<slug>/<slug>.json`, newVersion = new id + `version = max + 1` saved as `<slug>.v<N>.json` under the same `lineageId`).
- **Library storage is folder-per-entity** — `data/characters/<slug>/<slug>.json` plus optional avatar, versioned siblings, and a transient `<slug>.bl.json` sidecar for imported-but-unconverted CCv2 cards. See `character-library.md`.
- **Seed sync:** the committed library seed `data/characters/mira/mira.json` and the code-level `DEMO_TEMPLATE` (`src/engine/demoData.ts`, used as the default cast for fresh playthroughs) must be kept identical — update both when changing Mira's sheet.

## 1a. Character format — the preset-owned sheet contract

What a sheet looks like is **configurable per preset**, not hardcoded. Each preset carries a `characterFormat`:

```ts
type CharacterFormat = { sections: CharacterFormatSection[] };
type CharacterFormatSection = {
  name: string;             // the [Header] text
  order: number;            // display order (1-based); generated sheets follow it
  instruction: string;      // guidance to the model for this section's content
  examples: string[];       // expected content, ONE ENTRY PER LINE. buildFormatRules
                            // renders these as the bullet list under this section
  exampleBody: string;      // the sample sheet BODY for this section — multi-line is
                            // expected. buildFormatExample embeds it in the sample sheet
                            // every generation prompt carries; empty → examples[0]
  inline: boolean;          // true → rendered `[Name]: value` on one line; false → block form
};
```

- **The list is open, never a whitelist.** Sheets may contain any extra headers; the format drives defaults, order, stubbing, and generation guidance. `ensureAllSections`/`missingFormatSections`/`isFormatAligned` operate over it without touching non-format sections.
- **Generation is format-driven.** `generateCharacterSheet`/`refineCharacterSheet`/`reformatCharacterSheet` build their example blob and section rules from the resolved format (`buildFormatExample`/`buildFormatRules`) instead of a static example.
- **Stubbing follows the format.** `ensureAllSections(content, format)` guarantees every format section exists in format order, stubbing absent ones as `(not established)` using the section's `inline` flag, preserving extra sections at the end. Used after NPC promotion and library conversion so drafts always match the target format.
- **Fallback.** A preset or the global config without a `characterFormat` resolves to the shipped 10-section `DEFAULT_CHARACTER_FORMAT` (so old data keeps working; no migration needed). The format is read from the **global prompt config**, not snapshotted per playthrough.
- **Editing the format** happens in Settings → Prompts → Character Sheet tab (add/remove/rename/reorder sections, toggle `inline`, set instruction + example). Reorder by dragging the ⋮⋮ grip — the pointer-based drag works on both mouse and touch. The Examples field types freely and normalizes (trim + collapse blank lines, one example per line) on blur, and the **Sample sheet body** field beside it is committed verbatim — it holds real newlines, which is how a four-bullet section is *shown* to the model rather than only described to it. A read-only preset's format is still fully editable as the working config; use "Save as New…" to keep it under a name.
- **Migrating existing sheets.** The library's **"Update into Newer Format with AI"** button (visible in a card's edit view when its sheet doesn't match the selected format) restructures a stored BL sheet into the target format with a preview/accept diff — it never overwrites blindly. "Convert to BL" for CCv2 cards also targets the selected format (defaults to the active preset).

## 2. Character Instance — the runtime state

```ts
type CharacterInstance = {
  id: string;
  templateId: string;
  playthroughId: string;
  branchId: string;
  name: string;
  mood: string;                // default "neutral"
  towardPlayer: string;        // default "neutral" — the always-on relationship anchor
  memorySummary: string;       // kept deliberately (see Memory model)
  conditions: string[];        // e.g. "🤕 wounded" — carried into the absent one-liner
  flags: string[];             // story truth switches
  clothing: ClothingItem[];    // runtime outfit (see Structured clothing)
  createdAt: string;
  updatedAt: string;
};
```

Instantiation (`instantiateTemplate`) seeds `clothing` from `template.startingClothing`, falling back to parsing the `[Clothing]` section of `content`. Mood/towardPlayer start `"neutral"`; memorySummary defaults to a neutral line (promoted NPCs seed from their first personality bullet).

## 3. Structured clothing — single source of truth

`ClothingItem = { slot: string; name: string; state?: string }` (same shape as the player's).

- **Structured clothing is authoritative.** The `[Clothing]` section in `content` is only a *generation scaffold*: the sheet generator writes slot bullets, the engine parses them into data on ingest, and for every BL sheet the **prompt never injects the raw section** — it renders a derived `Clothing: Top: torn blouse (wet); …` line instead (same format as the player). The section is dropped **whether or not** anything parsed, so a character wearing nothing cannot leak the section body or a `(not established)` stub into the context. Such a character simply has no `Clothing:` line.
- **`Clothing` means garments.** Bullets are `- Slot: garment`, one garment per bullet, drawn from the format's slot vocabulary (Head, Ears, Neck, Top, Top Underwear, Arms, Hands, Hips, Bottom, Pelvis, Legs, Feet). The character's own surface — skin, fur, scales, slime membrane, a ghost's translucency — belongs in `[Body]`/`[Appearance]`, never as a garment. A character who wears nothing has no bullets here: there is no "None" convention, because there is nothing to declare.
- **No catch-all slots.** Every `- X: Y` bullet becomes its own structured item and the patch ops address items by slot, so several garments merged into one `- Additional: …` bullet are a single item that can never be updated individually. The section keeps its header with an empty body so the sheet still conforms to the format; an empty body is a legitimate state, not an unfilled one.
- **In-play editing is a plain content field.** The Info Panel character editor treats the whole sheet as one content blob — no per-section widgets. On save the engine re-parses `[Clothing]` slot bullets back into structured clothing, so editing the sheet is always the honest way to change the outfit.
- Model patches: `characterClothingAdd` (one item per slot), `characterClothingRemove` (by slot), `characterClothingSetState`, `characterClothingSet` (whole outfit). `characterSectionUpdate` with section `"Clothing"` is **redirected** into a full structured replace.
- Save to Library stores the current outfit as `startingClothing` with transient `state` cleared.

## 4. Presence gating — the scene rule

A cast character is **present** iff their id is in `playthrough.activeCharacters`.

- **Active (In-Scene)** → full sheet (`ACTIVE CHARACTER [Detailed Character]:` / `ACTIVE CHARACTER [Simple Character]:`) + `[RUNTIME STATE]` (mood, toward player, clothing line, conditions, flags, memory) injected verbatim.
- **Off-Screen (Absent)** → one-liner under `INACTIVE CHARACTERS (off-screen — full details withheld):`
  `- [Detailed Character] Name (id) [Role: ...] [towardPlayer] — summary, conditions [Flags: ...]`
  (towardPlayer only when non-neutral; conditions/flags only when non-empty; block omitted when nobody is away). Solo character portraits generated or uploaded in-story are tracked on `character.avatars` and restored across turn snapshots — see [Image generation](image-generation.md).
- **1-Click Presence Toggle:** You can manually toggle any cast member between active in-scene and off-screen anytime by clicking their presence badge (`● In Scene` / `○ Off-Screen`) on their card in the Chars tab, or via the scene presence toggle in their editor modal.
- **Gating is prompt-view only.** The `Allowed IDs` roster lists every instance id every turn, and all patches (`characterMood`, `characterConditions*` including `Replace`, `characterFlags*`, `characterMemory`, `characterClothing*`, `characterSectionUpdate`, `characterSectionRemove`, `characterSectionRename`) work on present AND absent characters. Engine state is always complete.
- **Incremental sheet edits are present-gated.** The bullet-level patch actions `characterSectionItemAdd` / `characterSectionItemRemove` / `characterSectionItemReplace` mutate individual bullets of a section (add a discovered Like, remove a no-longer-true trait, evolve a personality bullet) and are **gated to present characters** — an absent character's sections aren't in context, so item-level edits reject.
- **Whole-section ops work anywhere, on any header.** `characterSectionUpdate` inserts/rewrites a whole section (used for full rewrites, freeform `Communication` sections, and absent characters) — any header is accepted, not just the format's. `characterSectionRemove` deletes a whole section (removing `[Clothing]` also clears structured clothing). `characterSectionRename` renames a header while preserving its body (renaming *to* `[Clothing]` re-derives structured clothing from the renamed body). All section/Clothing edits reject read-only CCv2 sheets; `Clothing` item routes through the structured `characterClothing*` pipeline.
- Off-screen evolution is **model-driven**: the system prompt permits the model to evolve absent characters' mood/conditions/flags via patches; no engine timers.
- **The sheet's growth is legible in the Info panel.** Info → Chars → **Full Sheet** shows each section with the turn that last changed it, read back out of that turn's `patchInfo.applied` (`section item replaced: Mika → [Personality] …`) — nothing is stored a second time, so a reverted story takes its marks with it. Each section is also marked against the library card the character came from (`changed`/`new since the library`), with a two-pane comparison and a per-section **Restore the original**. A section the log doesn't mention simply carries no mark: an unparsed line never becomes a claim.
- **A revert takes the sheets with it.** A turn snapshot holds `characterTemplates`, and a delete-and-rewind restores the snapshot of the first assistant message in the deleted block — so a sheet the story (or a hand edit) grew after that point goes back, and the confirm dialog says which characters it takes back (`N character sheets rewound to this point — Mika`), which ones were added after the point and therefore *go* (`added after this point, sheet and all`), and which come back. Those three are separate facts on purpose: a sheet that did not exist at the restore point does not "rewind". With no snapshot at the anchor (`approximate`) nothing is claimed about the sheets at all, and the dialog says the sheets stay as they are.
- Simple Characters render compactly; stale ones (never named in a chapter's messages or memory events, never active in a scene) are pruned at chapter close with a visible "faded from the story" note. Simple Characters can be edited via the dedicated Simple Character Editor modal, or promoted into **Detailed Characters** with full format sheets via **Flesh Out** (or the `characterFleshOut` patch).

## 5. Memory model

- **Episodic:** playthrough-wide `memoryEvents` with `characterInstanceId` tags, retrieved per turn by semantic query (embedding) with keyword fallback (`retrieveMemoriesVector`), layered into `recent`/`compressed`. Retrieval is probabilistic — events surface only when relevant to the recent context.
- **Anchor:** `instance.memorySummary` is deliberately **kept** as the always-on relationship line (the retrieval system can't guarantee a character's current stance is recalled). Mood + towardPlayer do the same job more cheaply in the absent one-liner.
- Tagging rule for the model: always tag events with character names — untagged events won't be recalled in the right context.

## 6. Prompting model

Injection order per character: template sheet (present only) → runtime state → memory anchor → (absent: one-liner). The full template, full memory log, and relationship history are never injected every turn. The state summary is built by `summarizePlaythrough`; the estimator prices present characters at full-sheet cost and absent characters as a capped one-liner, with `castPresence {present, absent}` exposed on `TokenUsage` for the Debug tab.

## Macros

Macros are expanded **at prompt-build time only** — stored presets, sheets, imported cards and
library records keep the macros verbatim.

| Macro | Resolves to | Where it resolves |
|---|---|---|
| `{{char}}` | The owning character's name inside per-character surfaces, or the active cast names in turn-level prompts | Character sheets, character memory lines, off-screen one-liners, **Turn Prompt Entries**, and **Author's Note** |
| `{{user}}` | The playthrough's player name | Everything above, plus lorebook entries, the player's own fields, and the image cast block |
| `{{playthroughTags}}` | The playthrough's assigned tags sorted by category (e.g. `theme: dark romance, setting: modern day, and trope: femdom`), or `"determined by the scenario and story so far"` when untagged | Turn Prompt Entries |

`{{char}}` stays **literal** on surfaces where no single character or turn cast applies — such as lorebook entries, the player's own block, image frames, or character-flesh-out prompts. For the full sequential macro bus supported in Turn Prompt Entries and Author's Note (`{{group}}`, `{{description}}`, `{{persona}}`, `{{scenario}}`, `{{setvar}}`/`{{getvar}}`, `{{random}}`, `{{roll}}`), see [Prompt modules](prompt-modules.md#template-macros-).

Expansion is case-insensitive and tolerates spaces inside the braces (`{{ user }}`). The sheet
format's own rules tell the model to keep both macros exactly as written rather than resolving
them into a literal name, so a sheet stays portable between players.
