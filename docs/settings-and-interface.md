---
title: Settings & interface
section: Interface
order: 130
---

# Settings & interface

Settings opens from the header and is available from anywhere — the home screen and inside a
playthrough alike. It uses a pinned header-anchored horizontal tab strip (with subtle edge-fade
scroll arrows that appear only when tabs overflow on narrower viewports), and panels stay mounted
after their first visit so switching tabs never discards an in-progress draft. The dialog remembers
your last visited tab and provider sub-tab across reopens within the current session (kept in
client memory rather than written to disk), while deep links such as a `TagSidebar` gear button
jump straight to their target tab.

| Tab | What it holds |
|---|---|
| **Providers** | *Text Providers*, *Image Providers*, and *Provider Overrides* (per-workflow connection routing); displays a warning dot whenever a text or image connection draft has unsaved changes |
| **Prompts** | The Working Prompt Config's unified turn timeline (with SillyTavern preset import), character-sheet format, and image prompt block |
| **Regex** | Global and Preset Regex Scripts (Prompt-Only & Display-Only), SillyTavern regex suite JSON import/export, and a live test sandbox |
| **Tags** *(Tags & Taxonomy)* | Shared custom tag categories, colors, and tag overrides with **Characters** and **Playthroughs** (shared with Scenario Cards) built-in reference tabs, live dual-theme previews, and automatic library namespace discovery (reachable directly from any `TagSidebar` gear button) |
| **Chat** | The switches and auto-scroll behaviour that control what the chat displays and how turns run |
| **Interface** | Workspace content width (`50%–100%`), avatar badge shape, cover art frame ratio, card display density, and narrow-screen panel swipe |
| **Appearance** | Theme mode, 5 paired Dark ↔ Light Theme Presets, Smart Light-Mode Adaptation for Display-Only HTML, live theme & typography preview, and the active token showcase |
| **Storage** *(Files & Storage)* | Default card export format (WebP / PNG / JSON), Always Ask Export Format toggle, data directory breakdown, manual orphaned image sweep, and `.bak` backup cleanup |

## Chat

| Switch / Control | Effect |
|---|---|
| Show Choices | Whether responses offer suggested next actions |
| Display Response Generation Time | The stopwatch on each assistant message |
| Display Chat Message Timestamps | The timestamp on each message |
| Display AI Model Name | The model badge on each response |
| Display Message Numbers | Displays turn numbers (`#0`, `#1`, `#2`...) on both user and assistant message bubbles |
| Message Font Size | Adjusts story text scale in chat bubbles (*Small*, *Standard* *(Default)*, *Medium*, *Large*, *Extra Large*) |
| Auto-Scroll on AI Reply | Auto-scroll behavior on response arrival: *Top of Message* (default), *Bottom of Message*, or *Off* |
| Show Context Usage | The context meter below the input |
| Review Image Prompt Before Generating | Whether the image prompt opens for review before the image call |
| Generate Image right after AI Response | Chains an image generation onto each response |
| Always Discard Old Image on Re-send | Whether re-sending an image's request body asks before replacing it |
| Show Debug Accordion | The per-turn debug panel in the chat |

Letting the image prompt be reviewed is the default; turning the review off lets the call run
straight through.

**Always Discard Old Image on Re-send** is off by default, and it is the one image switch that
skips a confirmation rather than changing what is generated. Re-sending an image's request body
replaces the image it came from, so it asks first — switching this on stops the asking, and the
confirmation's own *Always discard old image* checkbox turns it on for you. Editing a request body
does not ask and does not replace anything: that is a save, and it leaves the image alone. See
[Image generation](image-generation.md) → *Editing and re-sending a stored request body*.

## Interface

- **Workspace Content Width** — A clamped slider and number field (`50% – 100%`, default `80%`)
  that controls how much horizontal screen space the Home workspace tabs (**Playthroughs**,
  **Scenarios**, **Characters**, **Lorebooks**, **Personas**, and **Documentation**) occupy on wide screens
  (`> 1100px`). Below `1100px`, workspace pages automatically expand to `100%` of the viewport.
- **Avatar Badge Shape** — How entity identity badges are framed across the Player tab, Detailed Character compact roster, Simple Characters, and Persona selectors: *Square* (`2px`), *Rounded Corner Square* (`8px`, default), or *Circle* (`50%`).
- **Cover Art** — The frame aspect ratio of every cover on the playthrough shelf: *Landscape* (`16:9`, default), *1:1 Square*, or *Portrait* (`2:3`).
- **Shelf Card Display & Library Controls** — Per-library toggles for card density/truncation (playthrough description/tag truncation, character library card fields, and CCv2 auto-convert preferences).
- **Mobile Panels** — **Swipe Between Panels**, whether a horizontal drag moves between the play
  view's panels on narrow screens (`<= 1100px`). On by default, and offered only on viewports where
  the single-panel layout is active; the bottom tab bar works either way.

## Appearance

- **Theme Mode & Paired Presets** — *Dark Mode*, *Light Mode*, or *Follow System*. The ten shipped
  presets are arranged as five **Dark ↔ Light counterpart pairs** in a two-column grid, and
  switching between Dark and Light modes automatically flips the active preset to its counterpart:

| Dark Preset | Light Counterpart | Character |
|---|---|---|
| **Bobbin Classic Dark** | **Studio Light** | Deep slate navy ↔ crisp daylight slate & royal blue |
| **Nord Frost** | **Polar Mist** | Arctic slate & frost cyan ↔ cool glacier daylight |
| **Amber Hearth** | **Warm Parchment** | Candlelit espresso & amber ↔ sunlit cream vellum & terracotta |
| **Emerald Archive** | **Matcha & Cream** | Phosphor CRT terminal green ↔ botanical sage & warm clay |
| **Midnight Violet** | **Sakura Blossom** | Obsidian plum & neon orchid ↔ soft petal blush & plum rose |

- **Self-Contained Preset Cards** — Every Theme Preset card scopes its own surface, border, text, accent,
  `"Quotes"`, and `**Bold**` tokens, so light presets preview accurately while in dark mode and
  vice versa.
- **Live Theme & Typography Preview** — Renders sample assistant and player chat cards with
  emphasis, italics, `"spoken dialogue"`, and UI badges using the active Theme Preset.
- **Theme Color Palette (Active Tokens)** — An always-visible read-only reference of all active theme
  tokens grouped by functional category, each with a full-width preview stage.
- **Adapt Display-Only HTML in Light Mode** — Enabled by default in Light Theme Presets; softens harsh dark `text-shadow` halos and recalibrates low-contrast foreground hues emitted by Display-Only Regex Scripts while sparing self-painted dark HUD cards.
- **First-Frame Server Paint** — Theme tokens, `data-theme`, `data-adapt-display-light`, `data-avatar-shape`,
  `data-cover-aspect`, and `--workspace-max-width` are compiled through `src/engine/theme.ts` and
  injected into `index.html` (`#theme-first-paint`) on every request, so reloads paint the exact
  active theme and layout width on the very first frame without flicker.

### Cast and Character Manager

Preferences on the PlayView's Chars tab are saved per profile and remembered across sessions:

- **Cast view mode** — Portrait card view or Compact profile view
- **Context scope** — Story context fed to the Character Manager (`Current Chapter (All)`, `Event Log`, or `Recent Messages`)
- **Recent message count** — When using the *Recent Messages* scope, how many recent messages to include (default: 8, up to 50)
- **Review fleshed-out sheet & Auto-generate portrait** — Controls whether promoting a Simple Character pauses for sheet review and whether newly generated/fleshed-out characters automatically kick off a portrait render

Everything here applies immediately and is stored with your other runtime settings.

## Prompts (Working Prompt Config & pinned presets)

The **Prompts** tab edits the global **Working Prompt Config**; switching presets copies the chosen
preset into it. Unpinned playthroughs read this live Working Prompt Config on every turn, so
tweaks take effect immediately — including from the home screen, where no playthrough is open.
Playthroughs pinned to a saved named **Prompt Preset** (via per-playthrough overrides) read that
saved preset directly instead, so global scratchpad edits never leak into pinned stories.

Details of the modules themselves are in [Prompt modules](prompt-modules.md).

## Tags & Taxonomy

`src/engine/tagTaxonomy.ts` resolves raw tag strings (namespaced such as `species:fox` or standalone such as `elf`) into a styled, categorized `TagStyle` — namespace, category, label, and colors — shared across libraries. **Built-in categories** ship with prefix lists and hex colors:

| Category | Prefixes |
|---|---|
| Rating: NSFW | `rating` (+ standalone `nsfw`, `explicit`, `lewd`, `18+`, …) |
| Rating: SFW | `rating` (+ standalone `sfw`, `safe`, `general_audience`, …) |
| Copyright & Franchise | `copyright`, `franchise`, `series`, `origin`, `fandom`, `universe`, `anime`, `game`, `novel` |
| Character & Persona | `character`, `char`, `persona`, `who` |
| Species & Race | `species`, `race`, `monster`, `creature`, `beast`, `subspecies` |
| Artist & Creator | `artist`, `creator`, `author`, `illustrator`, `circle` |
| Theme & Class | `theme`, `class`, `role`, `element`, `genre`, `setting`, `job`, `archetype`, `style`, `magic` |
| Meta & System | `meta`, `source`, `status`, `version`, `bl`, `ccv2`, `format` |
| General | (no prefix) — catch-all |

**Resolution order** (`resolveTagStyle`): user **tag overrides** → namespaced `rating:*` → standalone ratings → prefix match against **custom categories** → prefix match against **built-in** categories → unrecognized prefix (dynamically generated stable color) → General. A raw tag's `namespace` is the part before the first `:`, its `value` the part after.

The taxonomy is **user-configurable** in **Settings → Tags & Taxonomy** and persisted under `tagTaxonomy` in `data/user-settings.json` (with committed `data/settings.json` as the shipped-default template):

```ts
type TagTaxonomyConfig = {
  customCategories: Array<{ id; label; prefixes: string[]; color; description? }>;
  tagOverrides: Record<string, string>; // rawTag -> categoryId OR hex color
};
```

- **Custom categories** — define your own prefix sets with a color; matching tags group under them in the sidebar and filter UI.
- **Tag overrides** — pin a specific tag to a category id, or give it a custom hex color directly.
- User overrides and custom categories evaluate before built-in categories, so customizations always win.

## The layout

The app is a single shell: a header, then a three-panel play view — scene on the left, chat in
the middle, character and journal panels on the right.

Everything is designed to collapse at one breakpoint, **1100px**:

- the header's navigation tabs collapse to a row below the brand
- panel labels become icons
- the home workspace pages expand from `--workspace-max-width` (`50%–100%`) to `100%` of the viewport
- the play view switches to one panel at a time, chosen by a compact tab bar at the bottom of the
  screen (icon beside the panel name, 44px plus the safe area)
- panels that are not selected are hidden rather than unmounted, so scroll position and
  in-progress edits survive a tab switch
- an action whose result lives in another panel brings that panel forward: **View Transcript**
  in the Journal opens the chat panel, because on a phone the transcript would otherwise be
  written into a panel that is not on screen
- **Panels can be swiped** — left for the next one (Scene → Chat → Info), right for the previous,
  stopping at the ends rather than wrapping. The drag has to be clearly sideways before it counts as
  one — about twice as horizontal as it is vertical, and past a short travel — and if it turns
  vertical after that it goes back to being a scroll. Once it counts, the panel follows your finger
  and the neighbour comes in behind it; releasing past about 40% of the panel, or throwing it, lands
  on that panel, and a short or slow drag springs back. Tapping a tab swaps panels with a 150ms
  slide. A panel's own horizontal controls keep the gesture: a swipe starting on a code block, on the
  info panel's tab strip, or on the screen's left edge does what it would normally do. With
  **reduced motion** set, panels do not follow the finger — a swipe still changes the panel, without
  the movement. **Swipe Between Panels** in Settings turns the gesture off entirely, and the bottom
  tab bar is how panels are chosen then; it is always there, switched on or off

Full-screen dialogs on small screens use the dynamic viewport height so the browser's own
chrome can't crop them, and the scrollable region inside a dialog is the only thing that
scrolls — the header and action bars stay put.

## Interaction conventions

A few patterns are consistent across every surface:

- **Destructive actions confirm** in the app's own dialog, never the browser's — deleting a
  playthrough, a character, a preset or an image all ask first
- **Every dialog follows one contract** — a labelled `role="dialog"` with `aria-modal`, Escape and
  the backdrop to dismiss it (the backdrop only on a press that starts there, so a drag out of a
  field does not throw the dialog away), Tab contained inside it, and focus handed to the dialog's
  first stop — which in a destructive dialog is the safe action, and in the rename dialog is the
  name field. When it closes, focus goes back to whatever opened it. Its action row reads the same
  everywhere, too: the confirming action first, any secondary actions beside it (**Duplicate as
  backup** in the revert and retry dialogs), and **Cancel last** — at the right end of the row on a
  desktop, and the last full-width button once the row stacks on a phone. Dialogs may **stack** (a
  discard guard over the character sheet): only the top one traps focus, answers Escape and lets its
  backdrop dismiss it, and the ones beneath stay inert. Below 680px the character sheet and Settings
  are full-screen sheets — `100dvh` with a pinned header, a scrolling body and the action row in reach.
- **Nested dropdown `Escape` guard** — when a `SimpleSelect` dropdown is open inside a `Modal`, pressing `Escape` closes the dropdown first without dismissing the enclosing modal.
- **A gesture works everywhere it appears** — the ⋮ menu on a playthrough card is the same menu
  in the save/load list; the same pager component drives every paginated list
- **Compact controls are real controls** — inline remove buttons, tag chips and menu triggers
  keep their hitbox and support keyboard activation
- **Tag and category colours** come from the shared taxonomy, so custom categories and overrides
  apply live across the Scenario Library, Character Library, Playthrough Shelf, Cast Picker, and Scene Overview
  immediately after saving in **Settings → Tags & Taxonomy**
