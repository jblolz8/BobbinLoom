---
title: Prompt entries & presets
section: Prompting
order: 100
---

# Prompt entries & presets

Prompt behaviour is configured through **Prompt Presets**: named collections of **Prompt Entries** and **Engine Markers** that can be
toggled, reordered and edited. Playthroughs that follow global settings read the **Working Prompt Config** — a live working copy of a preset's Prompt Entries, character format, image block, and preset regex scripts that
lives in your settings — while any individual playthrough can also pin a saved named **Prompt Preset** in **Journal → Setup → Story Model & Preset**. Editing the Working Prompt Config in Settings
applies immediately to all unpinned stories, saved or not; a Prompt Preset is a named save/load point and per-story pin target.

One thing is not configurable: scenario generation, character-sheet generation and chapter
summarization run on fixed prompts, so the configurable Prompt Timeline surface is the turn.

## The preset model

```ts
type PromptPreset = {
  id: string;
  name: string;
  readonly: boolean;
  modules: PromptModuleSet;
  characterFormat: CharacterFormat;      // the sheet structure
  imageGeneration: ImageGenerationSettings;
  squashSystemMessages?: boolean;        // merge consecutive system messages (default true)
  assistantPrefill?: string;             // optional trailing assistant prefill (skipped when jsonMode !== "off")
  regexScripts?: RegexScript[];          // preset-scoped Prompt-Only / Display-Only regex scripts
};

type PromptModuleSet = {
  turn: PromptPresetModule[];            // unified marker-ordered turn timeline
};

type PromptPresetModule = {
  id: string;
  name: string;
  description: string;
  content: string;
  order: number;
  enabled: boolean;
  role?: "system" | "user" | "assistant";
  marker?: boolean;                      // true for Engine Markers (chatHistory, worldRuntimeState, outputFormat, etc.)
  injectionPosition?: 0 | 1;             // 0 = relative timeline order, 1 = in-chat @Depth
  injectionDepth?: number;               // distance from newest message when injectionPosition === 1
  injectionOrder?: number;               // tie-break order at same depth
};
```

Prompt Entries belong to the turn's unified **Prompt Timeline**. Each entry has a `role` (`system`, `user`, or `assistant`), can be relative (`injectionPosition: 0`) or spliced into `Chat History` at a specific depth (`injectionPosition: 1`), and interleaves with built-in **Engine Markers** (`Lorebook (Before)`, `Persona Description`, `Character Description`, `Character Personality`, `Chat Examples`, `Scenario`, `Lorebook (After)`, `Chat History`, `World & Runtime State`, and `Output Format`). `Chat History`, `World & Runtime State`, and `Output Format` are non-deletable Engine Markers.

### Importing & exporting Prompt Presets

Use **Import Preset** in **Settings → Prompts** to import either a native BobbinLoom `.prompt-preset.json` (exported via **Export**, preserving Working Prompt Config entries, `characterFormat`, `imageGeneration`, and Preset Regex Scripts) or a SillyTavern Chat Completion JSON preset directly:

- Reads `prompts[]` and `prompt_order` (selecting `character_id === 100001`, falling back to `100000` then last).
- Preserves entry roles, enabled states, Engine Markers, in-chat `@Depth` positions, `squash_system_messages`, and `assistant_prefill`.
- Automatically imports bundled `extensions.regex_scripts` into the preset's **Preset Regex Scope** (editable in **Settings → Regex**).
- Ignores bundled sampler settings (`temperature`, `top_p`, `openai_max_tokens`, etc.) so **Provider Connections** remain the single source of truth, and inherits `characterFormat` and `imageGeneration` defaults from your active/Default preset.

## The shipped presets

Two readonly presets ship with the app:

| Prompt Preset | Turn Prompt Entries | Character format |
|---|---|---|
| **Default** | Eight core narrative and style entries (no explicit content entries) | Ten sections |
| **Default (NSFW)** | The same core entries plus *Gritty Style*, *Mature Content*, and *Explicit Content* | The same ten plus `[Sexual Capabilities]` |

Read-only means they can't be *overwritten* — every field is editable as your **Working Prompt Config**, and **Save as New…** keeps your version under its own name. The Prompt Preset you use
is the content control: its Prompt Entries and sheet format decide what every playthrough is
asked to write. Their image blocks differ too; see [Image generation](image-generation.md).

### Default's Turn Prompt Entries

| Prompt Entry | Purpose |
|---|---|
| Core GM | Establishes the narrator/GM role, that the model never speaks for you, and that it works from the state it is given |
| Response Format | Quotes for speech, backticks for thoughts, bold for emphasis |
| User Input Format | How to read what you send |
| Story Theme | Anchors the atmosphere, setting, and character dynamics to the playthrough's assigned tags via `{{playthroughTags}}` |
| Campaign Logic | Consequences, pacing, NPC agency |
| Conflict Narration | Resolve conflict through prose |
| Relationship Dynamics | Relationships move through actions, and a character's own details (wardrobe, likes, dislikes, appetites) change with the story and are recorded |
| Grounded Style | Vivid but controlled prose |

## Template macros (`{{...}}`)

Macros are evaluated sequentially in `prompt_order` at prompt-build time only — stored presets,
sheets, imported cards, and lorebooks keep placeholders verbatim. Expansion is case-insensitive
and tolerates inner spaces (`{{ user }}`).

| Macro | Purpose / Resolves to | Supported in |
|---|---|---|
| `{{playthroughTags}}` | The playthrough's assigned tags sorted by category, or `"determined by the scenario and story so far"` when no tags are assigned | Turn prompt entries |
| `{{user}}` | The player character's name | Turn prompt entries, Scenario Cards & greetings, legacy read-compat Author's Note, character sheets & memory lines, off-screen one-liners, player fields, lorebooks, image cast |
| `{{char}}` / `{{group}}` | Owning character's name inside per-character sheets/memories/one-liners, the Scenario Card's `name` inside Scenario Card `content` and Scenario greetings (pre-expanded before turn composition), or active cast names in turn-level entries and Local Story Hooks (`{{char}}` stays literal on shared surfaces with no single owner such as lorebooks, player fields, image frames, and flesh-out prompts) | Turn prompt entries, Scenario Cards & greetings, legacy read-compat Author's Note, character sheets, memory lines, off-screen one-liners |
| `{{description}}` / `{{charDescription}}` | Active cast sheets compiled in ST Group Chat `APPEND` order (auto-deduplicated from `World & Runtime State`) | Turn prompt entries |
| `{{persona}}` | Player persona profile (auto-deduplicated from `World & Runtime State`) | Turn prompt entries |
| `{{scenario}}` / `{{personality}}` / `{{mesExamples}}` / `{{lastMessage}}` / `{{lastCharMessage}}` | Dual-source compiled scenario (`<expanded Scenario Card content>\n\n[Local Story Hook]\n<expanded scenarioDescription>`, shielded against double-evaluation and deduplicated with the `Scenario` Engine Marker / fallback `SCENARIO` block), active cast traits/dialogue examples, and recent message text | Turn prompt entries |
| `{{maxContext}}` / `{{maxResponse}}` | Active connection's context window and max response tokens | Turn prompt entries |
| `{{setvar::k::v}}` / `{{getvar::k}}` / `{{addvar::k::n}}` / `{{incvar::k}}` / `{{decvar::k}}` / `{{hasvar::k}}` / `{{deletevar::k}}` | Turn-scoped sequential prompt variables for modular presets | Turn prompt entries |
| `{{// comment}}` / `{{trim}}` / `{{random::a::b}}` / `{{roll::1d20}}` | Prompt comments, whitespace trimming, random choice, and dice rolls | Turn prompt entries |

Unknown `{{...}}` macros stay literal and emit a non-blocking warning in the turn Debug panel.

## The character sheet format

The **Character Sheet** tab is a sections editor, not a Prompt Entry list. Sheet structure — which
sections exist, their order, whether each is inline or block, and the instruction and examples
the model gets — belongs to the preset's `characterFormat`, and that format is the sheet's
authoritative contract. Whether `[Sexual Capabilities]` exists is a property of the format.

See [Character format](character-format.md) for what the sections themselves mean.

## Configuring

1. Open **Settings → Prompts** (edits apply live to your **Working Prompt Config**)
2. Pick a Prompt Preset from the dropdown, create one with **Save as New…**, or use **Import Preset** / **Export** for native `.prompt-preset.json` and SillyTavern Chat Completion JSON presets
3. On **Turn**: filter or toggle Prompt Entries, drag the grip to reorder entries and Engine Markers, edit an entry's name, `role`, relative vs. `@Depth` placement, and content, add new entries, or tune **SillyTavern Prompt Options** (`squashSystemMessages`, `assistantPrefill`)
4. On **Character Sheet**: edit the section list — name, `inline`, the model instruction and an
   optional example body — and reorder sections by dragging the grip
5. On **Image Generation**: edit the image instruction and its mode, the prefixes, the
   character limit, the history count and the inclusion flags
6. **Save** writes the Working Prompt Config back to the selected preset; **Load/Reload** discards unsaved edits
   and re-copies the preset

Switching presets copies the chosen preset over the global configuration, and asks first if you
have unsaved edits.

## Where it is stored

```
data/prompt-presets.json       shipped read-only presets — tracked in the repo
data/user-prompt-presets.json  your saved custom presets — gitignored runtime data
data/user-settings.json        the global configuration: active preset id, prompt config,
                               and the rest of your runtime overrides
```

## Design principles

- **Prompt Presets own their entries and format.** Each preset carries its own copy of every
  Prompt Entry's content, order, role, depth, and enabled state, plus its own sheet format, image block, and Preset Regex Scripts.
- **The Working Prompt Config is the global default.** Unpinned playthroughs read it live (so edits reach them on the next turn), while playthroughs with a pinned `presetId` resolve that saved Prompt Preset directly (falling back gracefully to Working Prompt Config if the pinned preset is deleted).
- **Shipped presets are immutable.** You copy them to customize.
- **Prompt Entries are passive text with sequential prompt-build macros.** Stored presets keep macros verbatim; at prompt-build time the engine evaluates the verified ST macro subset sequentially in `prompt_order` (runtime placeholders, turn-scoped `{{setvar}}`/`{{getvar}}` variables, `{{random}}`, `{{roll}}`) without executing arbitrary code.
- **Format drives structure, Prompt Entries drive tone.** The sheet contract comes from
  `characterFormat`; the JSON output contract lives in the reorderable, non-deletable **`Output Format`** Engine Marker on the Prompt Timeline (with optional `assistantPrefill` appended after post-history entries when `jsonMode` is `off`).
