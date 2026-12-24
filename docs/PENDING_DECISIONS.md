# Pending Decisions

**Next ID:** DEC-008

## Open Decisions (`DEC-XXX` — Do-Not-Guess Zones)

- **`DEC-007` `[DIRECTION]` — CCv2 Compatibility Export Duplication Between Folded `content` and Preserved `ccv2*` Subfields**
  - **Area / Seam:** `Scenario CCv2 Export` (`src/engine/scenarioCards.ts`, `src/server/scenarioCards/scenarioPackage.ts`)
  - **What's Ready:** `buildScenarioCcv2Input`, `buildCcv2CardPayload` (with empty `system_prompt` and `post_history_instructions`), and `ccv2-png` / `ccv2-json` export routes are implemented and passing tests.
  - **Human Action Needed:** Confirm whether CCv2 compatibility export (`ccv2-png` / `ccv2-json`) should keep emitting folded Scenario `content` in `description` alongside preserved `ccv2Scenario`/`ccv2Personality`/`ccv2MesExample`, or deduplicate them (e.g., clear the subfields when exporting folded content, or prefer `ccv2Content` when content is unchanged).
  - **Recommended Path:** `[Default-Ready]` Keep the current behavior for v1 (folded `content` in `data.description` plus preserved `ccv2Scenario`/`ccv2Personality`/`ccv2MesExample`, with native `.webp` as the lossless round-trip format) unless re-importing exported CCv2 scenarios into SillyTavern shows unwanted field duplication.
  - **Other Viable Path(s):** Emitting `ccv2Content` for `description` loses edits made to folded Scenario `content`; omitting `ccv2Scenario`/`ccv2Personality`/`ccv2MesExample` keeps CCv2 output single-source and avoids double-folding on re-import, but drops separate SillyTavern fields.

---

## Ready to Playtest (Non-Blocking — Human-Only Removal)

- **Scenario Cards Tranche 1.1 — Core Store & Interop (`2026-12-24`)**
  - [ ] Import a SillyTavern CCv2/CCv3 scenario PNG/JSON and verify folded content, auto-linked lorebook, preserved greetings, and excluded `system_prompt`/`post_history_instructions`.
  - [ ] Copy an existing Character Card to Scenarios and verify the original Character Card remains unchanged while the new Scenario Card carries cover art and metadata.
- **Scenario Cards Tranche 1.2 — Playthrough Wiring, Prompt/Macros & Cover Priority #3 (`2026-12-24`)**
  - [ ] Verify a playthrough linked to a Scenario Card with cover art displays the solo Scenario cover on the Playthroughs shelf when no manual or story/gallery image is set, and falls back to cast collage when the Scenario has no cover art.
  - [ ] Verify live attach/swap/detach of a Scenario Card via Journal -> Setup updates Context Meter token usage immediately without rewinding on Retry or Truncate.
