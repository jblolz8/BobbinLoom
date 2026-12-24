# Known Bugs

**Next ID:** BUG-211

## Open

- **`BUG-204` — Shielded inner macro wrapped by outer unknown macro emits raw PUA sentinel in `unknownMacros` warning (`src/engine/macros.ts:L330-L335`)**
  - **Discovery:** Foundry `strengthen`/`deep` Final Gate (Tranche 1 Scenario Cards).
  - **Symptom:** When a prompt template wraps a shielded inner macro inside an outer unknown macro (e.g. `{{ {{scenario}} }}` or `{{ {{trim}} }}`), `splitMacroParts` lowercases the sentinel token (`M0` -> `m0`, `T` -> `t`) and the `default:` branch records the raw PUA sentinel (`{{\uE000m0\uE000}}` / `{{\uE000t\uE000}}`) in `unknownMacros`, which surfaces in `turn.patchInfo.warnings`.
  - **Recommended Fix:** Unshield `rawInner` (preserving original case before lowercasing/recording) when constructing the `unknownMacros` entry in `evaluateSingleMacro`, or record the unshielded display form in `unknownMacros` without altering macro evaluation order.
