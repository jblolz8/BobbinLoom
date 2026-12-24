---
title: Playthroughs
section: Playing
order: 10
---

# Playthroughs

A playthrough is one story: its world, its cast, its chat history and its save points. The app
opens on the home screen, which lists every playthrough you have.

## The playthrough shelf

Each item shows a cover image, the playthrough's name, turn count, cast size, when it was last
touched, story tags, and a two-line preview of the most recent message. The **⋮** menu offers
**Timelines**, **Rename**, **Edit Tags** (with AI story tag suggestion), **Export Archive**,
**Export Story (.md)**, **Export Story (.txt)** (plus **Export Timeline Tree** when branches exist),
**Duplicate**, and **Delete**. The shelf header
also includes **Import** beside **New Playthrough** to restore a `.blplay.zip` archive or a bare
`.json` playthrough backup.

**Rename** opens a small dialog with the current name selected, so typing replaces it: Enter saves,
Escape or Cancel leaves it alone, and a failure is reported in the dialog that asked. The name on a
card is also the card's navigation target — clicking anywhere on the card opens the playthrough, the
**⋮** menu sits above that clickable area, and **Tab** reaches the name, where Enter or Space opens
the story. Neither one can steal the other's keystrokes: an empty or blank name is refused rather
than sent.

Two view modes, switched by the toolbar's **Grid** / **List** buttons and remembered per device:
**Grid** shows the cover as a wide banner above the text, **List** shows it as a small thumbnail
beside the title. The lineage filter switches between **Parents** (root stories only), **Grouped**
(root stories with their child timeline branches nested underneath), and **Branches** (child
timeline branches only) — see [Timelines](timelines.md). **Search** matches the name, the sort
control orders by updated date, name or turn, and the pager keeps a page size of its own.

The whole shelf — search, sort, view modes, pager, the **⋮** menu — is also inside the play view,
behind **Save / Load** in its header, where picking an item switches to that story. It is the
same shelf in both places, so an item behaves identically wherever it is rendered.

## Cover art

A playthrough wears the first of these that exists:

| Priority | Source | When it applies |
|---|---|---|
| 1 | **A picture you picked** | Chosen by hand in **Gallery Media** |
| 2 | **The latest image** | The newest image on a non-hidden message, falling back to the newest file in `playthrough.galleryImages` |
| 3 | **Linked Scenario Card cover** | When `playthrough.scenarioId` resolves to a Scenario Card with cover art — rendered **solo**, never mixed into the cast collage |
| 4 | **The present cast** | No images and no Scenario cover: a collage of the active characters in the scene, in cast order — up to four, with a **+N** count for the rest |
| 5 | **The placeholder** | Nothing to show — the monochrome BobbinLoom mark |

A cover **fills** its frame, and the frame's shape comes from **Cover Art** in
[Settings → Interface](settings-and-interface.md): **Portrait** (2:3), **1:1 Square**, or
**Landscape** (16:9), Landscape by default. Pick the shape that matches the images you actually
generate and nothing gets cropped.

Collage tiles are the exception: each one shows the whole portrait centred over a **blurred copy
of itself**, because cutting a character out of their own art is worse than a soft edge. The
tiles divide the frame the way the frame has room for: a row in Landscape and Square, a **stacked
column in Portrait**, and quadrants once there are four characters.

**Gallery Media** — in the play view's **Journal → Story → Media** — lists every image the
story has produced, newest first, each with the chapter and turn it came from. **Use as cover**
sets the pick and **Clear custom cover** hands the item back to the automatic chain. Removing an
image that happens to be the cover asks first and says so, and the cover then falls back to the
next source.

Covers are library metadata, not story state: changing one is never recorded as play, and it is
not part of a snapshot. A duplicated playthrough or a timeline branch starts with the same
cover, because the field travels with the document.

The header's five tabs — **Playthroughs**, **Scenarios**, **Characters**, **Lorebooks**, **Personas** — switch the home
screen between the playthrough list and the four libraries. Inside a playthrough those same
tabs open the matching manager as a dialog.

## Starting a new playthrough

**New Playthrough** opens a four-step setup: **persona → scenario → cast → setting**.

| Step | What you choose |
|---|---|
| Persona | The player character to copy into this playthrough. Optional — you can play without one |
| Scenario | Optional **Scenario Card** from your Scenario Library (see [Scenario cards](scenarios.md)) to live-link worldbuilding/rules; selecting one pre-selects its `linkedLorebookIds`, pre-seeds playthrough `tags`, and suggests a default title |
| Cast | Which characters from your library start in the story. Defaults to empty; the picker never pre-selects for you |
| Setting | The title, optional **Local Story Hook** (`scenarioDescription`), lorebooks (pre-populated from Scenario + Cast), and opening mode |

A few other things live on the setting step:

- **Start from Card Greeting** — whenever the linked Scenario Card and/or one or more selected cast cards define a `firstMes` (and optional `alternateGreetings`), unified `SimpleSelect` pickers list **Scenario Card greetings first** followed by Cast greetings (safely clamped via `clampGreetingIndex`) to seed turn 0 directly with **Head-Turn Swipes** and macro expansion (supporting 0-cast Scenario openings as well as multi-cast stories), skipping seed generation.
- **Opening mode** — *Quick start* uses the generated scenario's opening text as the first
  message and spends no extra call; *Fleshed-out opening* generates a written scene grounded
  in the setting and the cast.
- **Generate opening choices** (off by default) — also produce the first set of suggested
  choices alongside the opening.
- **Allow AI to invent additional characters** — toggles whether scenario generation may seed
  extra lead/background characters beyond the cast you selected.
- **Text Provider & Character Flesh Out Provider** (bottom of the step) — which text connection writes this playthrough's
  world and opening scene (`taskProviders.generation`), plus the character-flesh-out connection selector (`taskProviders.character`). Each lists your connections with **Current active text provider** as
  the default so it *follows* whichever connection is active rather than pinning today's.
  This is a creation-time choice — turns after the opening follow the playthrough's pinned **Story Model**
  (`textProviderId`, configurable in **Journal → Setup → Story Model & Preset**) when set, or the global
  active text connection otherwise. A choice whose connection has been deleted falls back to the
  active one instead of failing the generation.

**Start Blank** skips generation entirely. You get a minimal playthrough — no generated scenario
seed or starter data (while still linking any chosen Scenario Card / Local Story Hook) — and your
first message is the world-building.

With the premise in hand, generation produces a scenario seed: a lead character, a starting
world state, some items, and a background roster of three to six minor characters.
Characters from your cast picker are instantiated alongside the generated cast.

## What a playthrough holds

A playthrough is one JSON document. The parts you'll see while playing:

| Field | What it is |
|---|---|
| `playerCharacter` | You — name, description, body type, appearance, clothing, conditions, flags |
| `characters` | Detailed and simple characters in the story: mood, attitude toward you, memory summary, clothing, conditions, flags |
| `characterTemplates` | A local copy of each detailed character's sheet, so the story keeps its own version |
| `messages` | The chat, including hidden instruction messages and per-message metadata |
| `chapters` | Closed chapters, each with its transcript, summary and turn range |
| `storyMetaSummaries` | Older chapters rolled into a bounded rolling summary |
| `memoryEvents`, `memoryLayers` | The memory pipeline — see [Chapters & memory](chapters-and-memory.md) |
| `itemCatalog` | The world's items |
| `worldState`, `inventory` | World state |
| `tags` | Theme, setting, and trope tags — used to filter the shelf and expanded into turn prompts via `{{playthroughTags}}` |
| `lorebookIds`, `lorebookTimingStates` | Attached lorebooks and their per-entry timers |
| `snapshots` | One restore point per turn, which is what makes Retry possible |
| `scenarioId`, `scenarioDescription`, `personaId`, `initialCastIds` | Live-linked Scenario Card ID (`scenarioId`, excluded from turn snapshots) plus the per-playthrough Local Story Hook (`scenarioDescription`) and creation-time metadata kept so a scenario can be replayed |
| `draft`, `draftUpdatedAt` | Your unsent input for this playthrough |
| `branchId`, `parentBranchId`, `rootPlaythroughId`, `isTimelineBranch`, `createdFromTurn` | Timeline placement — see [Timelines](timelines.md) |

## Drafts

Whatever you have typed but not sent is kept per playthrough. The client syncs it on a
debounce and the newest write wins, so a half-written message survives a reload, a tab
switch, or moving between playthroughs. Sending the message clears it.

## Duplicating

**Duplicate** deep-clones the entire playthrough — messages, snapshots, chapters, world state —
under a new id and a fresh branch identity, and appends `(copy)` to the name. The clone is an
exact standalone checkpoint you can take in a different direction without touching the original.

## Exporting & importing playthrough archives

Every playthrough can be exported as a portable **`.blplay.zip`** archive via the card's **⋮** menu:

- **Export Archive** (`GET /api/playthroughs/:id/export`) — bundles the single playthrough record
  (`playthrough.json`), a `manifest.json`, and every image referenced by its messages, cover, or
  snapshots (`images/<sha256>.<ext>`, stored uncompressed to avoid wasted CPU on already-compressed
  WebP/PNG/JPG bytes).
- **Export Story (`.md` / `.txt`)** (`GET /api/playthroughs/:id/export-story?format=md|txt`, also available directly from the in-chat toolbar) — downloads a clean, readable prose transcript covering all archived chapters (with summaries) and live messages while omitting synthetic hidden system instructions.
- **Export Timeline Tree** (`GET /api/playthroughs/:id/export?includeTimelines=true`) — shown
  whenever the playthrough belongs to a multi-branch timeline family; bundles the root story and
  every branch together with all referenced images so an entire branching story transfers intact.

**Import** (`POST /api/playthroughs/import`, button beside **New Playthrough** on both the Home
shelf and the Play View Save/Load dialog) accepts either a `.blplay.zip` archive or a bare
`<id>.json` playthrough backup uploaded as raw bytes (no base64 JSON inflation):

- Always mints fresh `play_` and `branch_` IDs across the root record, characters, memory events,
  memory layers, and snapshots so importing never overwrites an existing local story.
- For multi-branch Timeline Tree archives, remaps parent/root lineage links across the imported
  tree while isolating it cleanly from any existing copy.
- Extracts bundled images directly into each imported playthrough's `images/` folder and runs the
  standard schema migration + turn-repair pipeline on load. If an imported playthrough references a
  `scenarioId` not present in the local Scenario Library, import still succeeds non-fatally,
  preserves `scenarioId`, and surfaces a warning (matching the missing-scenario indicator in
  **Journal → Setup → Setting & Scenario**).

## Where it is stored

```
data/playthroughs/<id>/<id>.json       one folder per playthrough — a timeline branch is its own
data/playthroughs/<id>/images/         per-playthrough content-addressed images (<sha256>.<ext>)
```

Records are validated on load, and newer fields are filled in with defaults rather than
rejected, so a playthrough written by an older build still opens. When a persisted shape
changes, a versioned migration step maps the old shape onto the new one instead of discarding
the file.
