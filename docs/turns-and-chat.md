---
title: Turns & the chat surface
section: Playing
order: 20
---

# Turns & the chat surface

The chat is the game. You write what your character does or says, the model narrates the
world's response, and the engine folds any state changes the model proposed back into the
playthrough.

## Sending a turn

Your message appears immediately as an optimistic bubble while the response generates below
it. The composer's text input dynamically adjusts its height based on your input — starting as a
clean single line and expanding smoothly up to four lines before scrolling, saving vertical screen real estate.
The Send button becomes a red **Cancel** for the duration; cancelling restores your text
and marks the turn as cancelled rather than failing it. When the input box is empty and at least one visible message exists, the button switches to **Continue**, allowing you to ask the model to reply to a trailing player turn, seamlessly resume a `Truncated` (`finishReason: "length"`) response, or advance the scene from the last assistant message without sending a player bubble.

A turn sends the assembled prompt over SSE streaming (`POST /api/turn/stream`, with automatic buffered fallback if a provider rejects streaming — see [Prompt architecture](prompt-architecture.md)). While generating, the reply card shows a pulsing **Thinking…** badge if the model emits reasoning deltas or `<think>` blocks, then streams live Markdown narrative prose as it arrives (keeping the viewport anchored within `160px` of the bottom when **Bottom of Message** auto-scroll is active). Once the turn finishes, the engine applies whatever state patches the model returned, records the final response, refreshes the context meter, and stores a snapshot of the state as it was before the turn. Chat auto-scrolls on completion based on your preference in Settings → Chat (smoothly to the start of the new message by default).

## Message actions

Every message carries a timestamp, and an `(edited)` tag once it has been changed. Assistant
messages also show how long they took to generate and which model produced them.

| Action | Where | What it does |
|---|---|---|
| **Edit** | any message | Opens an inline editor; saving updates the message in place |
| **Retry** | assistant messages | Discards that response and everything after it, rewinds the world to before that turn, and generates a fresh response from the same input. It confirms first, naming what will be lost |
| **Revert** | assistant responses in an archived transcript | Turns the story back to that response: it and everything after it are discarded, the chapter becomes the running chapter again and its summary is discarded. Nothing is regenerated |
| **Truncate** | any message | Confirms, then cuts the chat back to just before that message, discarding everything after it |
| **Branch** | any message | Starts a timeline branch from that point — see [Timelines](timelines.md) |

Because every turn stores its own snapshot, Retry is a real revert: the world state, the cast,
the inventory and the chapter data all roll back with the message, not just the text. Anything you
wrote after that turn goes with it — which is why the confirmation names the messages, turns and
images it will take, and offers **Duplicate as backup** before you commit to it.

The retried turn streams over SSE (`POST /api/playthroughs/:id/retry/stream`, with automatic buffered fallback): the composer locks, its **Cancel** stops it, and
the rest of the play view stays usable. **Nothing is written until the new response arrives**, so a
failed or a cancelled retry leaves the story exactly as it is; while it waits, the response being
replaced is dimmed and (in replace mode on older turns) the messages that will go with it are marked under one line saying how many.
When the story has no restore point for that turn the dialog says so: the messages go, and the new
response is written against the world as it stands now rather than as it was.

A retried turn keeps its character: a chapter opening stays a chapter opening, a hidden
instruction stays hidden.

The **opening message** you can write when closing a chapter (see
[Chapters & memory](chapters-and-memory.md)) is an ordinary user message: editable like any other,
and a **Retry** on the chapter's opening re-generates that opening with it still in play.

### Head-Turn Swipes (`< 1 / N >`)

Retrying the **latest (head)** assistant message — including turn-0 story or card openings — generates a new **Head-Turn Swipe** candidate (`POST /api/playthroughs/:id/retry/stream` with `mode: "swipe"`). Instead of discarding the previous take, `< 1 / N >` controls appear on the head card so you can cycle freely across alternate takes (`POST /api/playthroughs/:id/swipe`), replaying each candidate's deterministic state delta cleanly without cloning full snapshots or re-calling the LLM. Sending your next turn or making a manual mid-story edit commits the active take and collapses the swipe strip.

### Authoring controls (Impersonate, Manual Insert & One-Shot OOC)

Right beside the composer, three lightweight authoring primitives let you steer or hand-craft scenes directly:

- **Impersonate (`POST /api/playthroughs/:id/impersonate`)** — drafts a player-character reply into the input box using your persona and recent context, without sending it until you edit or submit.
- **Manual Message Insert (`POST /api/playthroughs/:id/messages/manual`)** — inserts a hand-written `user` or `assistant` bubble directly into the transcript (with a clean pre-insert snapshot so Retry, Revert, Branch, Truncate, and Export stay consistent).
- **One-Shot OOC Directive** — an optional out-of-character steering note attached to a single turn (`oocDirective` on `/api/turn` and `/api/turn/stream`), injected right before your input at `depth: 1` for that turn only and never persisted into chat history, snapshots, or story exports.

## Suggested choices

When enabled, each response can be followed by a short row of suggested next actions. Clicking
one sends it as your turn. The row only appears when choices were actually produced, and the
toggle lives under **Settings → Chat → Show Choices**.

## Images in chat

AI scene images can be generated for any **assistant** message and are stored with it (keeping its prompt, the provider and model that made it, and its seed). You can also **attach** uploaded files or existing gallery images to **any** message (user or assistant).

From the chat you can:

- generate an image for an assistant message, optionally editing the prompt first in the image prompt modal
- attach an uploaded or gallery image to any user or assistant message
- open any image in the viewer, retry generation, or inspect/edit and re-send its stored request body
- delete a single image, or sweep orphaned files from **Settings → Files & Storage**

Prompt construction, the provider dialects and the storage layout are covered in
[Image generation](image-generation.md).

## How messages render

By default, message text goes through the app's fast native markdown renderer: paragraphs, bullet and
numbered lists, fenced code, blockquotes, bold/italic, inline code, and accent-styled spoken
dialogue (`"..."`).

When **Display-Only** Regex Scripts (configured in **Settings → Regex**) rewrite a message to emit
HTML markup (such as styled HUD cards or colored dialogue spans), the message renders through the
unified `marked` + tag-safe `.quote-text` + DOMPurify sanitizer pipeline (preserving inline
`style="..."` attributes while stripping `<script>` and `<style>` tags). Explicit inline colors and
font weights set by Display-Only HTML take precedence over BobbinLoom's automatic **Dialogue
Highlight** (`.quote-text`), and in Light Theme Presets **Smart Light-Mode Adaptation** softens harsh
dark `text-shadow` halos and recalibrates low-contrast foreground hues while preserving self-painted
dark HUD cards. Any message modified by a Display-Only regex displays a **Raw / Rendered** toggle in
its header so you can inspect the original text at any time.

Assistant messages that hit the model's output token cap (`finishReason: "length"`) also display a
**Truncated** warning badge in the message header.

When **Display Message Numbers** is enabled in Settings → Chat, each user and assistant message
bubble displays its sequential index (`#0`, `#1`, `#2`...). **Message Font Size** adjusts story
typography density across `ChatPanel`, and the Scene Overview displays the total turn count along
with a breakdown of player and assistant turns.

## Searching & exporting the story

At the top of the chat panel, a compact toolbar provides two reading utilities:

- **Search Story**: Searches across all visible live and archived chapter messages (excluding synthetic hidden system prompts), displaying match snippets with chapter and speaker badges (`<playerName>`, `Narrator`, `System`). Clicking a result — or stepping with Previous/Next — jumps directly to that message and automatically switches chapters when a hit lives in an archived chapter.
- **Export Story**: Downloads a clean, human-readable transcript of the entire story (including chapter headings and summaries) as **Markdown (`.md`)** or **Plain Text (`.txt`)** directly from the chat toolbar — or from any playthrough card's **⋮** menu via `GET /api/playthroughs/:id/export-story?format=md|txt`.

## The debug box

When the debug panel is enabled for the chat, each turn exposes three tabs:

| Tab | Shows |
|---|---|
| **Patch** | The state changes the model asked for — which were applied, which were rejected, and any warnings |
| **Output** | The raw response the provider returned |
| **Input** | The message array that was actually sent |

Patch results are surfaced here and to you only. They are not fed back to the model on later
turns — the prompt teaches the model the valid shapes up front instead, so a rejected action
does not turn into a retry loop.

## The context meter & Memory Horizon

Below the input sits the **Context Meter**: a stacked bar spanning your model's full context window, with the right-hand **Output & Safety Reserve** (`maxTokens + 512`) shown as a hatched band so you can see both total model capacity and your **Usable Prompt Budget**. Hovering or clicking anywhere on the bar opens one unified breakdown popover listing all 9 prompt segments (Modules, Output Format, Lorebook, Story So Far, State Summary, Chat History, Memory Events, Lorebook Depth, and User Input), prompt used, remaining prompt runway, reserves, and measurement provenance:

- **`measured`** — real `usage.prompt_tokens` reported by the provider on the last turn.
- **`~cal ×N.N`** — pre-turn estimate scaled by the connection's self-calibration ratio after reloads, edits, swipes, or chapter closes (no model call).
- **`~est`** — uncalibrated `chars/4` estimate before a measured turn has run on the active connection.

When prompt runway drops low (`>= 85%` of usable budget or `<= 2.0k` left on windows `>= 4k`) — or once earlier messages actually fall outside the prompt window — the meter shows a clickable warning pill (`Low runway · Consider closing chapter →` or `N outside (~X tok) → Journal`) that switches directly to **Journal → Story → Current Chapter**.

If older messages in the current chapter slip outside the prompt window while you keep playing, the live chat panel also renders a quiet **Memory Horizon** hairline divider (`Above: outside next prompt (est.) · N msgs`) right at the estimated cutoff and lightly dims cards above it so you can see at a glance which beats the model no longer sees verbatim (suppressed while viewing an archived chapter's **View Transcript**). Clicking either the Context Meter pill or the Memory Horizon pill jumps straight to **Journal → Story → Current Chapter** — switching to the info pane on mobile, expanding the **Current Chapter** accordion, and highlighting it with a brief pulse. How budgeting and self-calibration work is detailed in [Prompt architecture](prompt-architecture.md).
