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

| `group`, `groupWeight` | Optional mutual-exclusion inclusion group name and relative selection weight (at most one triggered entry per non-empty group activates on a turn) |
| `preventRecursion`, `excludeRecursion`, `delayUntilRecursion` | Control bounded multi-hop recursive scanning (default up to 3 hops, honoring imported ST `recursiveScanning` / `maxRecursionSteps` clamped to `0..10`) |

All **entry-level** and **top-level** World Info fields are preserved on import and duplicate (via loose schema pass-through), so imported SillyTavern files round-trip intact.

## How an entry activates

Every turn, attached lorebooks are scanned in a single pass during prompt assembly (against visible transcript history plus the player's current turn input, post-Prompt-Only regex):

1. entries with `disable` are dropped, and the rest are sorted by `order`
2. an entry already sticky from a previous turn activates straight away
3. `constant` entries activate without any keyword
4. keyword entries (unless `delayUntilRecursion` is set) activate when a primary key matches the scanned messages — and, if `selective` is on, when the secondary keys pass their logic
5. an entry with probability enabled rolls against its own percentage
6. entries sharing a non-empty `group` resolve mutual exclusion (sticky > constant > weighted selection via `groupWeight`)
7. bounded recursive hops (`1..3` by default, honoring `preventRecursion`, `excludeRecursion`, `delayUntilRecursion`, and imported `recursiveScanning`/`maxRecursionSteps`) scan newly activated entry text to trigger follow-on lore

The scanned text is the most recent `scanDepth` messages, per entry or per file, with the
case-sensitivity, whole-word and regex options applied (in **Regex** mode, keys split on line breaks only so quantifiers like `\d{1,3}` stay intact, and invalid regex keys show an inline validation warning rather than silently falling back to substring matching).

Sticky, cooldown and delay timers are keyed per lorebook (`<lorebookId>:<uid>`) and updated directly from the single-pass turn scan (never re-scanned post-turn). Retrying a turn restores `lorebookTimingStates` from the turn's pre-turn snapshot. Activated entries for each turn are recorded in the chat **Debug** accordion, and the Lorebook Editor includes a **Quick Lorebook Scan Tester** for live previewing.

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
