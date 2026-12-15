# Pending Decisions

**Next ID:** DEC-007

- **`DEC-004` `[FEEL/UX]` — Native `<select>` vs Radix `SimpleSelect` for Card Greeting pickers in Playthrough Setup**
  - **Area / Seam:** `src/client/components/views/CreateNewPlaythroughView/SettingStepPanel.tsx`
  - **What's Ready:** Both pickers are wired, theme-tokenized, keyboard accessible, and covered by Happy-DOM tests using native `<select>`.
  - **Human Action Needed:** Decide whether to keep native `<select>` elements for the Greeting Character and Card Greeting pickers or swap them to the Radix-backed `SimpleSelect` popover component during the upcoming UI ergonomics pass.

- **`DEC-005` `[DIRECTION]` — Optional structural decomposition of `CharacterEditor.tsx`**
  - **Area / Seam:** `src/client/components/library/editor/character/CharacterEditor.tsx`
  - **What's Ready:** `CharacterEditor.tsx` is fully functional, typechecked, lint-clean, and test-covered.
  - **Human Action Needed:** Decide whether to split `CharacterEditor.tsx` (~1,850 lines) into focused sub-components (`CharacterInteropSection`, `CharacterOriginalDiffView`, `CharacterTagAiModal`) during the upcoming UI ergonomics/refactor pass.

- **`DEC-006` `[DIRECTION]` — Optional decomposition of `JournalStoryContextCard.tsx` (Story Model & Preset Card)**
  - **Area / Seam:** `src/client/components/views/PlayView/InfoPanel/JournalStoryContextCard.tsx`
  - **What's Ready:** `JournalStoryContextCard.tsx` renders all four Journal context cards (Setting & Scenario, Story Model & Preset, Author's Note, Lorebooks) with shared `providerRegistry` props from `JournalTab` and standalone fallback; all tests pass.
  - **Human Action Needed:** Decide whether to keep Story Model & Preset inside `JournalStoryContextCard.tsx` or extract it into a dedicated sibling card (`JournalStoryOverridesCard.tsx`) during the upcoming UI ergonomics/refactor pass.
