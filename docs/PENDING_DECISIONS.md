# Pending Decisions

**Next ID:** DEC-010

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
