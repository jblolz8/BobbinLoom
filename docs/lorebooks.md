---
title: Lorebooks
section: World
order: 55
---

# Lorebooks

A lorebook is reference material the model is given only when it is relevant. Entries sit in a
file, each one keyed to words; when those words appear in the recent conversation, the entry's
text is inserted into the turn's prompt. It's how a setting's rules, places and history get to
the model without living in every prompt forever.

Lorebooks use SillyTavern's World Info format, so a file you already have imports as-is.

## Storage and attachment

```
data/lorebooks/<id>.json    one file per lorebook
```

A playthrough references lorebooks **by id** rather than copying them. Editing a lorebook
therefore affects every playthrough using it, immediately, and the same book can back several
stories. Initial lorebooks are chosen at setup, and you can attach or detach lorebooks mid-story at any time from the **Journal** tab's Live Story Context card (which updates `lorebookIds` and prunes orphaned timing states).

## Entry fields

| Field | What it does |
|---|---|
| `key` | The trigger words. Any one of them matching activates the entry |
| `keysecondary` | A second set of words, used only with `selective` |
| `selective` | Requires the secondary keys to also pass before the entry activates |
| `selectiveLogic` | How the secondary set is judged: 0 any, 1 not all, 2 none, 3 all |
| `content` | The text inserted into the prompt |
| `constant` | Always active, regardless of keywords |
| `order` | Activation and injection priority — lower goes first |
| `position` | Where the entry lands: `0` or `3` before character info (`worldInfoBefore`), `1` or `5`/`6`/`7` after character info (`worldInfoAfter`), `2` or `4` (SillyTavern `@Depth`) spliced into `Chat History` at `depth` (`0..7` preserved via `.passthrough()`) |
| `depth` | For position `2` / `4`, how far up from the latest message (`0` = after current player input, `1` = before it) to inject |
| `scanDepth` | How many recent messages to search (overrides the file's default) |
| `caseSensitive`, `matchWholeWords`, `useRegex` | How the keys are matched |
| `useProbability`, `probability` | Give the entry a chance of activating rather than a certainty |
| `disable` | Switches the entry off without deleting it |
| `sticky` | Keeps the entry active for a number of turns after it last matched |
| `cooldown` | Turns it must stay inactive after firing |
| `delay` | Turns to wait before it can activate at all |

Remaining **entry-level** World Info fields are preserved on import (via loose schema pass-through), so imported entries round-trip intact; top-level file storage currently persists `name`, `scanDepth`, `caseSensitive`, and `matchWholeWords` (preserving extra top-level World Info settings on import is planned for Phase 8A).

## How an entry activates

Every turn, the playthrough's lorebooks are scanned in a fixed order:

1. entries with `disable` are dropped, and the rest are sorted by `order`
2. an entry already sticky from a previous turn activates straight away
3. `constant` entries activate without any keyword
4. keyword entries activate when a primary key matches the scanned messages — and, if
   `selective` is on, when the secondary keys pass their logic
5. an entry with probability enabled rolls against its own percentage

The scanned text is the most recent `scanDepth` messages, per entry or per file, with the
case-sensitivity, whole-word and regex options applied.

Sticky, cooldown and delay are tracked per playthrough, in turn terms: after each turn the
lorebooks are re-scanned against the new conversation and those timers are updated. Retrying a
turn re-derives them from the re-scan rather than restoring a stored value.

## Where it lands in the prompt

Activated entries are grouped by their configured position and injected at the corresponding **Prompt Timeline** slots: `worldInfoBefore` entries (`0`/`3`) land at the **`Lorebook (Before)`** Engine Marker, `worldInfoAfter` entries (`1`/`5`/`6`/`7`) land at the **`Lorebook (After)`** Engine Marker (or after `World & Runtime State` in legacy marker-less presets), and `@Depth` entries (`2`/`4`) are spliced into `Chat History` at their configured depth, ordered by depth and then by `order`.

The context meter reports lorebook content as its own segments, so you can see what a book is
costing on any given turn.

## Lorebooks and scenario generation

Lorebooks also feed new stories. When generating a scenario, the attached books' constant
entries and the entries whose keys appear in your premise are given to the model, within their
own share of the budget, so a generated world starts consistent with what the lorebook already
says about it.

## Importing

Import a SillyTavern World Info JSON file and it becomes a lorebook you can attach to any
playthrough. The library's lorebook surface handles creating, editing, importing and deleting
them, and shows each book's entry count.

## Macros in entries

Entry content may use `{{user}}`, which resolves to the playthrough's player name when the entry
is injected into the prompt. `{{char}}` is left exactly as written: an entry belongs to no single
character, so there is no name to substitute. Put `{{char}}` in a character's own sheet instead.
