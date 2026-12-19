import type { ActivatedLorebookEntryInfo } from "./common";

export type TokenBreakdown = {
  modules: number;
  outputFormat: number;
  lorebook: number;
  storySoFar: number;
  stateSummary: number;
  chatHistory: number;
  memoryEvents: number;
  lorebookDepth: number;
  userInput: number;
};

/** Real token counts reported by the provider for one request. Preferred over
 *  the chars/4 estimate whenever present; absent on providers that don't
 *  return a usage block (many local runtimes). */
export type MeasuredUsage = {
  promptTokens: number;
  completionTokens?: number;
};

export type TokenUsage = {
  estimated: number;
  contextWindow: number;
  breakdown: TokenBreakdown;
  /** Provider-reported token counts for the prompt just sent, when the
   *  provider returns a usage block. Absent before the first turn and on
   *  providers that report none (the estimate is then the only number). */
  measured?: MeasuredUsage;
  /** How many cast members are present vs absent in the current scene
   *  when this usage was measured — makes presence gating observable. */
  castPresence?: { present: number; absent: number };
  /** Characters of visible current-chapter history excluded by the token budget. */
  droppedHistoryChars?: number;
  /** Count of visible current-chapter messages excluded by the token budget. */
  droppedHistoryMessages?: number;
  /** Compact lorebook entries activated during prompt assembly (omitted when empty). */
  activatedLorebookEntries?: ActivatedLorebookEntryInfo[];
  /** Output tokens reserved for the model's completion (`maxTokens`), mirroring `assembleTurnPrompt`. */
  reserveOutputTokens?: number;
  /** Effective self-calibration multiplier (`[1, 4]`) applied to prompt budgeting. */
  calibration?: number;
  /** Calibrated + per-message overhead tokens for visible messages excluded by the budget. */
  droppedHistoryTokens?: number;
};
