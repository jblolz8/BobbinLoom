# Pending Decisions

**Next ID:** DEC-004

- **`DEC-003` `[DIRECTION]` — Split stateless HTTP probes out of `providerRegistry.ts` into `providerProbes.ts`**
  - **Area / Seam:** `src/server/providerRegistry.ts` (L838–L1605) & `src/client/api/providers.ts` (L22–L30)
  - **What's Ready:** All bounded provider bug fixes (`BUG-151`, `BUG-169`, `DEC-001`, `DEC-002`) are complete and fully tested in place without widening scope.
  - **Human Action Needed:** Decide whether to schedule a future structural refactor extracting stateless HTTP probe functions and dialect capability parsers out of `src/server/providerRegistry.ts` into a dedicated `src/server/providerProbes.ts` module.
