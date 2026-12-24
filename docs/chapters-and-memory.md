---
title: Chapters & memory
section: Playing
order: 30
---

# Chapters & memory

A long conversation cannot be sent to the model in full. BobbinLoom handles that with two
layers: **chapters** you close deliberately, and a **memory event** pipeline that keeps the
events that mattered.

## Chapters

A chapter is a save point. When you close one, the messages since the last chapter are
archived: they stay in the playthrough — you can still open the transcript — but they stop
being sent as chat history and are represented by a summary instead.

**View Transcript** (the button in a chapter's action bar) shows those messages in the chat
panel under a banner naming the chapter, with the composer replaced by **Return to current
chapter**; the transcript opens at the chapter's first message, not at wherever the running
story was scrolled. On a phone the chat panel comes forward, and the Journal is one tap away
with its chapter still open.

**Journal layout (`Story` | `Setup`) & Current Chapter:** The play view's **Journal** tab keeps a pinned **Timeline bar** at the top (`Main Timeline` or active branch name, `From T{N}` fork badge when branched, and the **Timelines** button) above two sub-tabs with subtle warning dots whenever action is needed:
- **Story** — **Media**, **Chapter {N}** (**Current Chapter**), **Earlier Story & Archived Chapters**, **Dramatis Personae**, and **Event Log**.
- **Setup** — **Story Model & Preset**, **Lorebooks**, and **Setting & Scenario**.

In **Journal → Story**, the **Current Chapter** accordion (flagged by an amber dot when messages approach or slip outside the prompt window) shows a **Chapter Window Coverage** strip (`X of Y messages in active prompt` plus calibrated dropped tokens) and a **cause-aware verdict** so you know whether closing will actually reclaim active chat runway (computing reclaimable headroom strictly from kept `chatHistory` tokens, with an explicit check when remaining prompt runway is exhausted), whether fewer than 6 messages are present, or whether a large **Output Reserve** (`maxTokens`) / heavy Fixed Prompt (lorebooks, cast, rules) is the real bottleneck. If the raw chapter transcript itself approaches the chapter summarizer's window, a quiet pre-flight warning appears.

**Close Chapter** asks three things:

- **How the next chapter opens** — `Continuation` (resumes where things left off), `Short time jump`
  (moments later, close by), `Long time jump` (days, weeks or months have passed), or `Custom`,
  where the opening follows your own message. The mode is remembered, so the next close offers it
  again.
- **Opening message** (optional; `Custom` requires one) — an ordinary user message that becomes the
  **first message of the new chapter**. It is not a note about the chapter you are closing: the
  summary describes the past, this describes what comes next. Because it is a real message you can
  read it back, edit it like any other, and a **Retry** on the opening re-opens the chapter with it
  still in play.
- **Text Provider** — one connection for both of the two model calls a close makes (the summary and
  the opening turn). Resolution follows `explicit choice > taskProviders.chapter > playthrough.textProviderId > active`. When left on the default option — **Story / Active connection** when the playthrough pins a custom Story Model, or **Active connection** otherwise — it follows your story's pinned model before falling back to the global active connection. As you switch connections in the dialog, the **Transcript sent to summarizer** pre-flight line updates live (applying story calibration only when the selected summarizer matches the story connection and model), and whenever closing will fold the oldest chapter into **Earlier Story** (`uncompacted chapters + 1 >= 4`), an **Earlier Story compaction** pre-flight notice appears.

After closing, the returned Context Meter usage always meters against your **story-turn** connection (honoring your current `Show Choices` setting), and a chapter-override connection never overwrites your story-turn calibration ratio.

Closing produces:

1. a **summary** of the chapter — a name, a one-line description, and a full summary written
   by the model
2. a **chapter opening** — a fresh assistant message that opens the new chapter in the way the mode
   asks for (and as your opening message describes, when you wrote one), so the chat is never left
   empty and the opening can be retried or edited like any other response
3. a **chapter tag** on the memory events in that chapter's turn range, which keeps the Event
   Log grouped by chapter

A chapter needs at least six visible messages before it can be closed.

Already-closed chapters can be re-summarized from the chat: the **Re-summarize previous
chapter** action re-runs the summary on the same archived transcript and updates the chapter's
name, description and summary, using the same remembered connection. It does not regenerate the
opening — Retry on the opening message does that.

### Summary freshness

A summary is a snapshot of what the chapter said when it was written. Editing an archived message
(open the transcript, **Edit**) leaves the summary describing the older text, so the chapter shows a
note beside it: *"This summary was written before a later edit to this chapter's messages, so it may
no longer match them."*

- **Re-summarize** — the button in that chapter's action bar, beside View Transcript — rewrites the
  summary from the archived messages and clears the note. The chat's own **Re-summarize previous
  chapter** action does exactly the same thing.
- The note's **✕** dismisses it for that edit, not for the chapter: a later edit brings it back,
  because the note is about the edit.
- Nothing is refreshed behind your back and nothing is blocked — the note is information, and the
  transcript stays editable either way.

### Reverting to an earlier chapter

A chapter is a save point in both directions. **Revert** turns the story back to one:

- **Journal → Story → Earlier Story & Archived Chapters → a chapter's accordion → Revert to this Chapter** — every later chapter is
  discarded and this one becomes the running chapter again, its messages live in the chat once
  more.
- **View Transcript → an assistant response → Revert** — the same operation with the cut at that
  response: it and everything after it go, and your own message of that turn stays, so you can
  send it again or Retry it.

Either way the chapter's summary is discarded (closing it again writes a new one) and the world
state returns to how it was when the story reached that point. Nothing is regenerated, so a revert
is instant.

What a revert does **not** undo: closing a chapter runs compaction and stale background-character
pruning right before the next chapter's opening turn captures its snapshot. Reverting to an
*earlier* chapter or archived response restores that earlier snapshot (bringing back characters
dropped by *later* closes and rewinding *later* meta-summaries), while side effects baked into the
snapshot right at your revert boundary—such as background characters pruned when that anchor chapter
closed, or prose already folded into a surviving meta-summary whose dropped chapter IDs are
stripped—remain. There is no undo, so the confirmation offers **Duplicate as backup**, which copies
the playthrough and leaves the revert as a separate, deliberate click.

Images generated in the discarded turns are removed with them (they become unreferenced). A
**manual cover** pointing at one survives: the choice is yours, and it is kept.

### Story So Far

Chapters are injected into the prompt as a `STORY SO FAR` block (`buildStorySoFarSection` always sorts chapters chronologically via `compareChaptersChronologically` so order stays deterministic). To keep that block bounded no
matter how long the story runs, chapters roll up:

- the **three most recent** uncompacted chapters stay in the prompt verbatim
- once there are more than that, the oldest overflow folds into a single rolling
  **meta-summary**
- the first fold seeds the summary directly from that chapter's own summary, with no model
  call
- later folds ask the model to consolidate the existing meta-summary together with the new
  chapters, with high-importance memory events included verbatim

Folding never deletes a chapter: it only changes which form the story takes in the prompt. If a
consolidation call fails, overflow chapters stay out of the meta-summary's folded list so they
remain in `RECENT CHAPTERS` and retry cleanly on the next fold. Both individual **Chapter**
summaries and the rolling **Earlier Story** meta-summary can be edited inline directly in the
Journal tab; when an already-folded chapter is edited or re-summarized, the Earlier Story card
flags itself as stale and offers an explicit **Re-compact Earlier Story** action—nothing
regenerates behind your back.

## Live Journal Context

Beyond chapters and memory events, the Journal's **Setup** sub-tab exposes three live story-context
controls that update mid-story and immediately refresh the Context Meter:

- **Story Model & Preset** — optional per-playthrough pins for a specific Text Provider connection
  (`textProviderId`) and named **Prompt Preset** (`presetId`), defaulting to **Follow Global**
  (active text connection and Working Prompt Config). Switching `textProviderId` resets stored
  `tokenCalibration` so the new tokenizer self-calibrates cleanly.
- **Lorebooks** — an inline checklist to attach or detach lorebooks mid-story, pruning orphaned
  entry timing states on save.
- **Setting & Scenario** — always visible (even if blank at creation) and editable mid-story. Combines a live **Scenario Card** selector (attach, swap, or detach `playthrough.scenarioId` — displaying a non-crashing missing-scenario warning if a linked card was deleted from the library) alongside the per-playthrough **Local Story Hook** (`scenarioDescription`) editor. Both sources compose into `compiledScenario` (feeding the `Scenario` Engine Marker, shielded `{{scenario}}` macro, or fallback `SCENARIO` block in `World & Runtime State` deduplicated under `emittedSurfaces`) and refresh the Context Meter on save.

All live context controls are **preserved across Retry, Truncate, and Revert** so model/preset pins,
lorebook attachments, linked Scenario Card (`scenarioId`), and Local Story Hook edits are never silently wiped by a snapshot rollback. _(Legacy
read-compat: persisted `authorNote` entries on older playthrough JSON files continue to splice into
`Chat History` during prompt assembly even though the Author's Note Journal UI was removed.)_

## Memory events

The model chronicles the story as it unfolds by recording **1–2 Event Log entries per turn**: a short summary, a type (`action`, `dialogue`, `discovery`, `combat`, `milestone`), an importance rating (1–5), and relevant tags. These form the chronological **Event Log** displayed in **Journal → Story** (grouped by chapter, collapsed by default for scannability, with a `SimpleSelect` importance filter: `All`, `1★+`–`5★`) and fuel memory retrieval.

You can also curate the **Event Log** directly in **Journal → Story**:

- **Add, Edit, Delete, and Pin** — create manual events, edit any event's summary, turn, type,
  importance, or tags across both live and compressed layers, delete unwanted entries (automatically
  scrubbing archived chapter references), or **Pin** key events.
- **Curated turn preservation & chapter attribution** — manual events and events whose `turn` was
  explicitly edited are marked `turnCurated` so legacy load-time turn repair never overwrites them,
  and assigning a historical turn automatically attributes the event to its matching archived chapter.
- **Turn stamping & legacy self-healing** — newly AI-generated events are stamped with the executed
  turn number, and older saves without curated flags still self-heal on load against immutable
  assistant message turn logs.

Tags are what make retrieval work — they carry the character names, locations, and active world states or story topics the event belongs to, and the model is instructed to always include them. When a model specifies a character name in `characterInstanceId`, the engine automatically resolves it to the correct character ID.

Events are stored in two active layers (plus a deprecated read-only legacy slot), and older ones rotate down:

| Layer | Holds |
|---|---|
| `memoryEvents` | **Live Memory Events** — everything recent before rotation |
| `memoryLayers.compressed` | **Compressed Memory** — older events kept as a bounded archive |
| `memoryLayers.recent` | *(Deprecated / read-only)* — legacy bucket drained on rotation and retained for older saves |

Rotation is driven by event count, not by turns or messages: once the live set reaches **60
events**, events rotate into the compressed layer using a **3-tier retention policy**:

1. **Pinned events (`pinned: true`)** — 100% exempt from eviction, even if the pinned count exceeds
   the compressed cap.
2. **Unpinned milestones (`importance >= 4`)** — fill remaining slots up to the **50-event** cap
   (newest kept first).
3. **Unpinned routine events (`importance < 4`)** — fill any slots left over after pins and
   milestones.

Rotation is the only thing that retires an event — messages are never hidden to make room for
memory.

Chapters tag the events inside their turn range, and the Journal's Event Log groups them by chapter.

## How memory reaches the prompt

Memory retrieval is relevance-selected rather than "the last N events": candidate events across all
layers are scored by importance, pinning (`+5` bonus within the memory budget), character/world-state
tags, Unicode-aware query-text keyword overlap (`input.raw` + the last 4 visible messages), recency,
and — when a **Memory Embeddings** override is enabled in **Settings → Providers** — cosine
similarity against the query embedding.

- **Default: Disabled — Keyword Only.** Embeddings are off by default so chat-only connections are
  never probed for `/embeddings`.
- **Dedicated Embeddings Override & Backfill.** When you select a text connection (with an optional
  **Embedding Model Override**, e.g. `text-embedding-3-small` or `nomic-embed-text`), new turns and
  event edits compute vectors stamped with `embeddingModel` provenance so switching models never
  mixes incompatible vector spaces. When embeddings are enabled, the Journal Event Log displays a
  live coverage pill (`Vectors ready` or `N/M vectorized`) and a one-click **Backfill / Re-embed All**
  button that chunks updates
  across all memory layers.

The scoring formula, embeddings seam, and token budget are described in
[Prompt architecture](prompt-architecture.md).
