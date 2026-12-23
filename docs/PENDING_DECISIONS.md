# Pending Decisions

**Next ID:** DEC-007

- **`DEC-006` `[DIRECTION]` — Optional decomposition of `JournalStoryContextCard.tsx` (Story Model & Preset Card)**
  - **Area / Seam:** `src/client/components/views/PlayView/InfoPanel/JournalStoryContextCard.tsx`
  - **What's Ready:** `JournalStoryContextCard.tsx` renders all four Journal context cards (Setting & Scenario, Story Model & Preset, Author's Note, Lorebooks) with shared `providerRegistry` props from `JournalTab` and standalone fallback; all tests pass.
  - **Human Action Needed:** Decide whether to keep Story Model & Preset inside `JournalStoryContextCard.tsx` or extract it into a dedicated sibling card (`JournalStoryOverridesCard.tsx`) during the upcoming UI ergonomics/refactor pass.
