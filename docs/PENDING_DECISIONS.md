# Pending Decisions

**Next ID:** DEC-012

## Open Decisions (`DEC-XXX` — Do-Not-Guess Zones)

- **`DEC-007` `[DIRECTION]` — CCv2 Compatibility Export Duplication Between Folded `content` and Preserved `ccv2*` Subfields**
  - **Area / Seam:** `Scenario CCv2 Export` (`src/engine/scenarioCards.ts`, `src/server/scenarioCards/scenarioPackage.ts`)
  - **What's Ready:** `buildScenarioCcv2Input`, `buildCcv2CardPayload` (with empty `system_prompt` and `post_history_instructions`), and `ccv2-png` / `ccv2-json` export routes are implemented and passing tests.
  - **Human Action Needed:** Confirm whether CCv2 compatibility export (`ccv2-png` / `ccv2-json`) should keep emitting folded Scenario `content` in `description` alongside preserved `ccv2Scenario`/`ccv2Personality`/`ccv2MesExample`, or deduplicate them (e.g., clear the subfields when exporting folded content, or prefer `ccv2Content` when content is unchanged).
  - **Recommended Path:** `[Default-Ready]` Keep the current behavior for v1 (folded `content` in `data.description` plus preserved `ccv2Scenario`/`ccv2Personality`/`ccv2MesExample`, with native `.webp` as the lossless round-trip format) unless re-importing exported CCv2 scenarios into SillyTavern shows unwanted field duplication.
  - **Other Viable Path(s):** Emitting `ccv2Content` for `description` loses edits made to folded Scenario `content`; omitting `ccv2Scenario`/`ccv2Personality`/`ccv2MesExample` keeps CCv2 output single-source and avoids double-folding on re-import, but drops separate SillyTavern fields.

- **`DEC-008` `[FEEL/UX]` — Character Brainstorm UI Support for `firstMes` / `alternateGreetings` Proposals**
  - **Area / Seam:** `src/client/components/library/editor/character/BrainstormMessageRow.tsx` & `CharacterEditor.tsx`
  - **What's Ready:** Character Brainstorm scopes `proposedChanges` to its 5 rendered fields so hidden Interop fields are never silently overwritten, while Scenario Brainstorm supports all 7 fields end-to-end.
  - **Human Action Needed:** Decide whether Character Brainstorm should later expose interactive preview/apply rows and Interop-tab notices for `firstMes` and `alternateGreetings` proposals, or stay scoped to the 5 Sheet/Notes/Tags fields.
  - **Recommended Path:** `[Human-Eyes]` Keep Character Brainstorm strictly scoped to its 5 rendered fields (`sections`, `name`, `creatorNotes`, `tags`, `fullContent`) until UX review decides whether Interop greeting edits belong in Character Brainstorm.
  - **Other Viable Path(s):** Extending Character Brainstorm UI to preview/apply `firstMes` and `alternateGreetings` would align with 8-field `includeOriginalCard` input, at the cost of extra cross-tab editor UI complexity.

- **`DEC-009` `[DIRECTION]` — Canonical Tag-Grounding Field Name on `POST /api/scenarios/suggest-tags` (`libraryTags` vs `existingTags`)**
  - **Area / Seam:** `src/server/routes/scenarios.ts` & `src/client/api/scenarios.ts`
  - **What's Ready:** Server route and client API currently accept both `libraryTags` and `existingTags` (canonicalizing and deduplicating them together) with full test coverage.
  - **Human Action Needed:** Confirm whether `POST /api/scenarios/suggest-tags` should standardize on `libraryTags` (matching Characters, Playthroughs, and `EditTagsModal`) and deprecate/remove the `existingTags` alias once Scenario UI is wired.
  - **Recommended Path:** `[Default-Ready]` Standardize public client callers on `libraryTags` (matching Characters/Playthroughs/`EditTagsModal`) while keeping `existingTags` as an accepted server alias or deprecating it in a later cleanup.
  - **Other Viable Path(s):** Keeping both `libraryTags` and `existingTags` avoids breaking any callers expecting `existingTags`, at the cost of a minor synonym in the public payload schema.

- **`DEC-010` `[FEEL/UX]` — PlayView InfoPanel Shortcut to Open Linked Scenario Card in Scenario Library Modal**
  - **Area / Seam:** `PlayView.tsx` & `InfoPanel / JournalStoryContextCard.tsx`
  - **What's Ready:** `ScenarioLibrary variant="dialog"` modal host (with `initialEditingId` support and `scenariosRevision` refresh on close) is wired and working in `PlayView`.
  - **Human Action Needed:** Decide whether to add an "Open in Scenario Library" edit shortcut on the linked Scenario Card inside PlayView's `Journal -> Setup` tab (matching `CharsTab`'s `onOpenLibrary` for cast members) or launch Scenarios solely from `AppHeader` nav tabs during PlayView.
  - **Recommended Path:** `[Default-Ready]` Keep launching Scenarios from `AppHeader` nav tabs unless quick in-Journal editing feels desirable during playtest.
  - **Other Viable Path(s):** Passing `openScenarioManager` down to `InfoPanel` adds one-click edit access for the active playthrough's linked Scenario Card, at the cost of extra `InfoPanel` prop threading.

- **`DEC-011` `[FEEL/UX]` — Distinguish Persistent Initial Lorebook Load Error From Pending Loading State in `ScenarioGreetingsTab`**
  - **Area / Seam:** `ScenarioEditor.tsx` & `ScenarioGreetingsTab.tsx` lorebook loading UX
  - **What's Ready:** `ScenarioEditor` and `ScenarioGreetingsTab` track `lorebooksLoaded`, suppress false `"Missing:"` badges while pending or after transient failures, and automatically refetch on `onLorebooksUpdated`.
  - **Human Action Needed:** Decide whether persistent initial `listLorebooks()` failures should remain on the `"Loading lorebooks…"` placeholder or display a non-blocking error banner with a manual retry button while still suppressing false `"Missing:"` badges.
  - **Recommended Path:** `[Default-Ready]` Keep suppressing `"Missing:"` badges when `lorebooksLoaded` is false, and optionally show a subtle `"Could not load lorebooks — Retry"` state after an initial fetch failure.
  - **Other Viable Path(s):** Keep the minimal `"Loading lorebooks…"` placeholder for transient-failure simplicity if manual retry is not needed.

---

## Ready to Playtest (Non-Blocking — Human-Only Removal)

- **Scenario Cards Tranche 1.1 — Core Store & Interop (`2026-12-24`)**
  - [ ] Import a SillyTavern CCv2/CCv3 scenario PNG/JSON and verify folded content, auto-linked lorebook, preserved greetings, and excluded `system_prompt`/`post_history_instructions`.
  - [ ] Copy an existing Character Card to Scenarios and verify the original Character Card remains unchanged while the new Scenario Card carries cover art and metadata.
- **Scenario Cards Tranche 1.2 — Playthrough Wiring, Prompt/Macros & Cover Priority #3 (`2026-12-24`)**
  - [ ] Verify a playthrough linked to a Scenario Card with cover art displays the solo Scenario cover on the Playthroughs shelf when no manual or story/gallery image is set, and falls back to cast collage when the Scenario has no cover art.
  - [ ] Verify live attach/swap/detach of a Scenario Card via Journal -> Setup updates Context Meter token usage immediately without rewinding on Retry or Truncate.
- **Scenario Cards Tranche 2 — Scenario AI Assistants & Character Brainstorm Full Parity (`2026-12-24`)**
  - [ ] Open an imported CCv2 Character Card in Character Editor -> Brainstorm -> toggle "Include Original CCv2 Card" on and confirm the AI sees all 8 original CCv2 fields while Apply All only touches visible Sheet/Notes/Tags fields (never silently overwriting hidden Interop greetings).
  - [ ] Exercise Scenario AI Tag Suggestion and Scenario AI Brainstorm (with live and mock providers) in the Scenario Editor and confirm sessions persist across reloads.
- **Scenario Cards Tranche 3.1 — Navigation, Scenario Library & Studio Editor (`2026-12-24`)**
  - [ ] Open Home view and verify tab order (`Playthroughs`, `Scenarios`, `Characters`, `Lorebooks`, `Personas`, `Docs`) and `?tab=scenarios` deep-link + browser Back/Forward.
  - [ ] In Scenarios tab and inside PlayView's Scenarios manager modal, create, duplicate, import (`.webp`/`.png`/`.json` CCv2 or native), filter by Playthrough taxonomy tags, and delete a Scenario Card via `ConfirmModal`.
  - [ ] In `ScenarioEditor`, verify sticky header (`~N tok` badge, Export dropdown for `.webp`/`.png`/`.json`/CCv2 `.png`/CCv2 `.json`), Tab 1 Content + AI Tag Suggestion, Tab 2 Greetings reorder + Linked Lorebooks checklist, Tab 3 Cover upload/crop/delete, Tab 4 Original Diff on an imported CCv2 card, and Scenario Brainstorm side panel apply/reset flows.
  - [ ] In Character Library menu and Character Editor header, click **Copy to Scenarios** and verify a new Scenario Card appears in Scenarios without mutating or deleting the original Character Card.
- **Scenario Cards Tranche 3.2 — 4-Step Setup & Journal Live-Link (`2026-12-24`)**
  - [ ] Open Create New Playthrough and step through `1. Persona -> 2. Scenario -> 3. Cast -> 4. Setting`; verify selecting a Scenario Card pre-fills linked lorebooks, playthrough tags, and default title (without overwriting a manually typed title), and that Start from Card Greeting lists Scenario greetings first before Cast greetings.
  - [ ] Open PlayView -> Journal -> Setup -> Setting & Scenario; attach, swap, and detach a Scenario Card mid-story and confirm the Context Meter updates and Local Story Hook edits persist cleanly.
  - [ ] Delete a Scenario Card linked to an existing playthrough (or import a playthrough referencing a missing `scenarioId`) and verify Journal -> Setup displays the Missing-Scenario Warning with the missing ID and 1-click Detach without crashing.
  - [ ] Open Setup via "Start New with Same Scenario" on a playthrough with both linked Scenario Card and Cast lorebooks and verify both linked lorebooks remain selected in Step 4.
- **Scenario Cards Tranche 3 Hardening — Client Races & Edge Cases (`2026-12-24`)**
  - [ ] Disable "Allow sections outside the current structure" in Character Brainstorm settings, then run Scenario Brainstorm and verify new `[Section]` proposals still arrive cleanly.
  - [ ] In Scenario Library -> Meta & Art, trigger a failed cover upload after clicking Apply in `ImageCropModal` and confirm the error banner displays inside the open crop modal without losing framing.
  - [ ] In PlayView -> Journal -> Setup, initiate a Scenario/Lorebooks save and switch playthroughs before it settles to confirm the destination playthrough is untouched.
- **Brainstorm Composer Drafts & Editor `beforeunload` Safety (`2026-12-25`)**
  - [ ] Open a Character Card and Scenario Card, type an unsent prompt in AI Brainstorm, refresh (`F5`), and confirm the draft restores immediately without triggering a browser leave warning.
  - [ ] Confirm browser `beforeunload` warns when card fields are dirty or an AI Brainstorm turn is in flight, and clears once saved or cancelled.
  - [ ] Start a brand-new unsaved Character or Scenario, type a Brainstorm draft, refresh to verify `:new` recovery, then Save to confirm migration to the saved card (and Discard Changes on a new card clears `:new`).
  - [ ] Open the same card in two tabs, send a Brainstorm prompt in Tab A, and reload Tab B to confirm the newer empty server draft clears Tab B's stale local draft.
  - [ ] Reset / Clear Chat on a card with an unsent composer draft and confirm the chat history clears while the composer draft remains untouched.
