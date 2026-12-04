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

**Close Chapter** lives in the play view's Journal tab, and asks three things:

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
  the opening turn). Remembered like the mode; the default is **Active connection**, which follows
  whichever text connection is active.

Closing produces:

1. a **summary** of the chapter — a name, a one-line description, and a full summary written
   by the model
2. a **chapter opening** — a fresh assistant message that opens the new chapter in the way the mode
   asks for (and as your opening message describes, when you wrote one), so the chat is never left
   empty and the opening can be retried or edited like any other response
3. a **chapter tag** on the memory events in that chapter's turn range, which keeps the event
   timeline grouped by chapter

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

- **Journal → Chapters → a volume's accordion → Revert to this Chapter** — every later chapter is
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

Chapters are injected into the prompt as a `STORY SO FAR` block. To keep that block bounded no
matter how long the story runs, chapters roll up:

- the **three most recent** uncompacted chapters stay in the prompt verbatim
- once there are more than that, the oldest overflow folds into a single rolling
  **meta-summary**
- the first fold seeds the summary directly from that chapter's own summary, with no model
  call
- later folds ask the model to consolidate the existing meta-summary together with the new
  chapters, with high-importance memory events included verbatim

Folding never deletes a chapter: it only changes which form the story takes in the prompt. If a
consolidation call fails, overflow chapters should stay out of the meta-summary's folded list so
they remain in `RECENT CHAPTERS` and genuinely retry on the next fold (tracked in `BUG-019`). When
an already-folded chapter is edited or re-summarized, re-compacting the rolling meta-summary is an
explicit user action—nothing regenerates behind your back.

## Memory events

The model chronicles the story as it unfolds by recording **1–2 Event Log entries per turn**: a short summary, a type (`action`, `dialogue`, `discovery`, `combat`, `milestone`), an importance rating (1–5), and relevant tags. These form the chronological **Event Log** displayed in the Journal tab and fuel memory retrieval.

In the Journal tab, each event displays a turn badge (`T1`, `T4`, `T11`...) marking the narrative turn on which it occurred. Newly added events are stamped with the executed turn number as they are generated, preserving each event's historical turn as the story advances. Existing playthrough saves are also self-healed on load by cross-referencing event summaries with immutable assistant message turn logs.

Tags are what make retrieval work — they carry the character names, location ids and quest ids the event belongs to, and the model is instructed to always include them. When a model specifies a character name in `characterInstanceId`, the engine automatically resolves it to the correct character ID, and newly added events are stamped with the executed turn number so the Journal Event Log stays synchronized with the narrative.

Events are stored in two active layers (plus a deprecated read-only legacy slot), and older ones rotate down:

| Layer | Holds |
|---|---|
| `memoryEvents` | **Live Memory Events** — everything recent before rotation |
| `memoryLayers.compressed` | **Compressed Memory** — older events kept as a bounded archive |
| `memoryLayers.recent` | *(Deprecated / read-only)* — legacy bucket drained on rotation and retained for older saves |

Rotation is driven by event count, not by turns or messages: once the live set reaches **60
events**, events rotate into the compressed layer (currently capped at **50**; preserving
high-importance/pinned milestones is tracked in `BUG-020` / Phase 4A–4B). Rotation is the only
thing that retires an event — messages are never hidden to make room for memory.

Chapters tag the events inside their turn range, and the Journal's Event Log groups them
by chapter.

## How memory reaches the prompt

Memory retrieval is relevance-selected rather than "the last N events": the current scene is
embedded and candidate events are scored against it by cosine similarity, alongside their
importance and recency, within a fixed share of the prompt budget. The memory segments in the
context meter show how much of the budget they take on any given turn.

The scoring, the embedding call and the fallback when embeddings are unavailable are all
described in [Prompt architecture](prompt-architecture.md).
