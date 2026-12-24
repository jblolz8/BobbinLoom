---
title: Glossary
section: Overview
order: 5
---

# BobbinLoom Glossary

Canonical terms for BobbinLoom's prompting, character cast, regex, appearance, chapter, memory, and timeline systems.

## Prompting

**Prompt Preset**:
A named, saved template containing turn prompt entries, marker order, character-sheet format, image-generation settings, and optional preset-scoped regex scripts.
_Avoid_: bare "preset" (ambiguous with Theme Preset and Style Preset)

**Working Prompt Config**:
The single live global copy of a Prompt Preset used by playthroughs that follow global settings (overridden per story whenever a playthrough pins a named Prompt Preset); edits apply immediately even before saving back to a named Prompt Preset.
_Avoid_: global preset, "Prompt Preset" on the live editor header

**Prompt Entry**:
An authored prompt block placed on the ordered prompt timeline with a role (`system`, `user`, or `assistant`) and either relative placement or in-chat depth placement.
_Avoid_: Turn Module, `system_prompt` (for non-system roles)

**Engine Marker**:
A BobbinLoom-managed timeline slot (`Chat History`, `Character Description`, `Character Personality`, `Chat Examples`, `Persona Description`, `Scenario`, `Lorebook Before`, `Lorebook After`, `World & Runtime State`, `Output Format`) whose content is compiled dynamically from playthrough state rather than static user text.
_Avoid_: bare "marker" (collides with role markers or truncation markers)

**Usable Prompt Budget**:
The prompt-token ceiling available before chat history eviction begins (`contextWindow − maxTokens − safety reserve`), distinct from the full model `contextWindow`.
_Avoid_: raw context window (when referring to prompt headroom)

**Token Calibration**:
A provider-and-model-scoped multiplier (`[1, 4]`) learned from real provider prompt token counts to correct `chars/4` under-reporting during prompt budgeting and pre-turn meter displays.
_Avoid_: token scaling factor, static estimate

**OOC Directive**:
A transient, one-shot out-of-character steering note attached to a single turn's prompt and never persisted into chat history, snapshots, or story exports.
_Avoid_: permanent Author's Note, system override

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

## Scenarios

**Scenario Card**:
A reusable worldbuilding, rules, and premise card stored in the Scenario Library (`data/scenarios/<slug>/`) and live-linked to playthroughs by ID (`scenarioId`) without entering the character cast state machine. See [Scenario cards](scenarios.md) and [ADR-0004](adr/0004-scenario-cards-live-links-folding-and-macros.md).
_Avoid_: World Character Card, Scenario Template

**Local Story Hook**:
The optional per-playthrough starting premise or twist (`scenarioDescription`) authored for one specific story, composed alongside any linked Scenario Card without modifying the library card.
_Avoid_: Scenario override, Scenario snapshot

## Appearance & Chat Display

**Theme Preset**:
A paired Dark/Light CSS token palette defining surfaces, borders, typography, accents, and chat bubble colors across the app.
_Avoid_: bare "preset", color theme

**Display-Only HTML**:
Sanitized Option A HTML and Markdown output rendered by the chat display pipeline whenever Display-Only Regex Scripts emit markup.
_Avoid_: regex markdown

**Dialogue Highlight**:
BobbinLoom's automatic `.quote-text` (`--story-quote`) styling of spoken quotes, which yields to explicit colors and weights set by Display-Only HTML.
_Avoid_: dialogue colorizer

**Memory Horizon**:
The subtle hairline divider rendered in the Chat Panel showing the estimated point where older current-chapter messages fall outside the next turn's Usable Prompt Budget.
_Avoid_: truncation bar, archive cutoff

**Head-Turn Swipe**:
An alternate assistant response candidate generated on the latest (head) turn that players can cycle through (`< 1 / N >`) while deterministically replaying its state patch before committing.
_Avoid_: branch, full snapshot retry

**Impersonate**:
An AI authoring assist that drafts a reply in the player character's voice into the composer input without automatically submitting the turn.
_Avoid_: Auto-Play, Continue AI

**Style Preset**:
An image-generation aesthetic preset (such as a Venice AI `style_preset`) configured on an Image Provider connection.
_Avoid_: bare "preset"

## Chapters, Memory & Story Branching

**Prompt Timeline**:
The ordered list of Prompt Entries and Engine Markers compiled into an outgoing turn prompt.
_Avoid_: bare "Timeline" (collides with Event Log and Timeline Tree)

**Event Log**:
The curatable per-turn chronological log of AI-recorded and manual Memory Events displayed in the Journal tab, supporting Add/Edit/Delete/Pin, vector Backfill, and semantic/keyword retrieval.
_Avoid_: Event Timeline, Timeline Highlights, bare "Timeline"

**Author's Note**:
_(Legacy / read-compat; Journal UI removed)_ An optional persisted steering note (`content`, `depth`, `enabled`, `role`) on older playthrough JSON files that remains macro-expanded at render time and spliced into `Chat History` via `@Depth`.
_Avoid_: System Prompt Override, Note Module

**Timelines (Timeline Tree)**:
The family tree of forked playthrough branches rooted at an original story, viewed and switched via the Timeline Tree Graph.
_Avoid_: bare "Timeline" (when ambiguous with Prompt Timeline or Event Log), internal vs. standalone branches

**Chapter**:
An archived save point of messages and its summary (`name`, `shortDescription`, `fullSummary`) that replaces raw transcript turns in `STORY SO FAR`.
_Avoid_: Volume

**Earlier Story (Meta-Summary)**:
The rolling consolidated summary (`storyMetaSummaries`) that folds overflow Chapters beyond the 3 most recent verbatim Chapters in `STORY SO FAR`.

**Live Memory Events**:
The active working set of recent Memory Events (`memoryEvents`) before threshold rotation into Compressed Memory.
_Avoid_: `legacy` (in Debug UI)

**Compressed Memory**:
The bounded archive (`memoryLayers.compressed`) holding rotated Memory Events; the legacy `memoryLayers.recent` bucket is deprecated and retained read-only for older saves.
