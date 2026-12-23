# Pending Decisions

**Next ID:** DEC-007

- **`DEC-005` `[DIRECTION]` — Optional structural decomposition of `CharacterEditor.tsx`**
  - **Area / Seam:** `src/client/components/library/editor/character/CharacterEditor.tsx`
  - **What's Ready:** `CharacterEditor.tsx` is fully functional, typechecked, lint-clean, and test-covered.
  - **Human Action Needed:** Decide whether to split `CharacterEditor.tsx` (~1,850 lines) into focused sub-components (`CharacterInteropSection`, `CharacterOriginalDiffView`, `CharacterTagAiModal`) during the upcoming UI ergonomics/refactor pass.

- **`DEC-006` `[DIRECTION]` — Optional decomposition of `JournalStoryContextCard.tsx` (Story Model & Preset Card)**
  - **Area / Seam:** `src/client/components/views/PlayView/InfoPanel/JournalStoryContextCard.tsx`
  - **What's Ready:** `JournalStoryContextCard.tsx` renders all four Journal context cards (Setting & Scenario, Story Model & Preset, Author's Note, Lorebooks) with shared `providerRegistry` props from `JournalTab` and standalone fallback; all tests pass.
  - **Human Action Needed:** Decide whether to keep Story Model & Preset inside `JournalStoryContextCard.tsx` or extract it into a dedicated sibling card (`JournalStoryOverridesCard.tsx`) during the upcoming UI ergonomics/refactor pass.
