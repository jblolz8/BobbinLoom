---
title: Glossary
section: Overview
order: 5
---

# BobbinLoom Glossary

Canonical terms for BobbinLoom's prompting, character cast, and regex systems.

## Prompting

**Prompt Preset**:
A named, saved template containing turn prompt entries, marker order, character-sheet format, image-generation settings, and optional preset-scoped regex scripts.
_Avoid_: bare "preset" (ambiguous with Theme Preset and Style Preset)

**Working Prompt Config**:
The single live global copy of a Prompt Preset that every playthrough reads at generation time; edits apply immediately even before saving back to a named Prompt Preset.
_Avoid_: global preset, "Prompt Preset" on the live editor header

**Prompt Entry**:
An authored prompt block placed on the ordered prompt timeline with a role (`system`, `user`, or `assistant`) and either relative placement or in-chat depth placement.
_Avoid_: Turn Module, `system_prompt` (for non-system roles)

**Engine Marker**:
A BobbinLoom-managed timeline slot (`Chat History`, `Character Description`, `Persona Description`, `Scenario`, `Lorebook Before`, `Lorebook After`, `World & Runtime State`, `Output Format`) whose content is compiled dynamically from playthrough state rather than static user text.
_Avoid_: bare "marker" (collides with role markers or truncation markers)

## Regex

**Regex Script**:
A SillyTavern-compatible find-and-replace rule with placement targets, optional depth bounds (`minDepth`/`maxDepth`), trim strings, and an execution mode.

**Regex Scope**:
Where a Regex Script is stored and enabled: **Global** (applies across all presets) or **Preset** (bundled with and switched alongside a specific Prompt Preset).
_Avoid_: bare "Scope" (collides with Character Manager's Context Scope: `chapter` / `timeline` / `recent`)

**Display-Only**:
A Regex Script execution mode (`markdownOnly` in SillyTavern JSON) that transforms rendered chat output for display without mutating stored messages or outgoing prompts.

**Prompt-Only**:
A Regex Script execution mode (`promptOnly` in SillyTavern JSON) that transforms visible transcript turns during prompt assembly—before history token budgeting—without mutating stored messages or Engine Markers.

## Characters & Cast

**Active (In-Scene)**:
A character currently present in the active scene whose full sheet (for detailed characters) and runtime state are injected into the turn prompt.
_Avoid_: Present (when referring to prompt/state presence)

**Off-Screen (Absent)**:
A known character not currently in the active scene, represented in the prompt by a compact one-line summary rather than their full sheet.
_Avoid_: Inactive (in user-facing docs)

**Detailed Character**:
A character backed by a structured template sheet (`characterTemplates`) with full sections, clothing slots, and version provenance.
_Avoid_: Main cast (when referring to the data tier)

**Simple Character**:
A lightweight named character with a short description and story role that can later be fleshed out into a Detailed Character.
_Avoid_: SimpleNPC, `npcs`
