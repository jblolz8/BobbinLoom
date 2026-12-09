import { z } from "zod";

export const ClothingItemSchema = z.object({
  slot: z.string(),
  name: z.string(),
  state: z.string().optional(),
});
export type ClothingItem = z.infer<typeof ClothingItemSchema>;

// ── Lorebook (SillyTavern-compatible World Info) ──
// Real SillyTavern exports often serialize optional booleans/numbers as `null`
// (e.g. `"caseSensitive": null`, `"matchWholeWords": null`, `"sticky": null`).
// Coerce `null` → `undefined` so Zod defaults apply cleanly instead of dropping entries.
const nullToUndef = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === null ? undefined : v), schema);

export const LorebookEntrySchema = z.looseObject({
  uid: z.number(),
  key: nullToUndef(z.array(z.string()).default([])),
  keysecondary: nullToUndef(z.array(z.string()).default([])),
  content: nullToUndef(z.string().default("")),
  comment: nullToUndef(z.string().default("")),
  constant: nullToUndef(z.boolean().default(false)),
  selective: nullToUndef(z.boolean().default(false)),
  selectiveLogic: nullToUndef(z.number().int().min(0).max(3).default(0)),
  scanDepth: z.number().int().nullable().default(null),
  caseSensitive: nullToUndef(z.boolean().default(false)),
  matchWholeWords: nullToUndef(z.boolean().default(false)),
  useRegex: nullToUndef(z.boolean().default(false)),
  useProbability: nullToUndef(z.boolean().default(false)),
  probability: nullToUndef(z.number().int().min(0).max(100).default(100)),
  sticky: nullToUndef(z.number().int().min(0).default(0)),
  cooldown: nullToUndef(z.number().int().min(0).default(0)),
  delay: nullToUndef(z.number().int().min(0).default(0)),
  order: nullToUndef(z.number().int().default(100)),
  position: nullToUndef(z.number().int().min(0).max(7).default(0)),
  depth: nullToUndef(z.number().int().min(0).default(4)),
  disable: nullToUndef(z.boolean().default(false)),
  group: nullToUndef(z.string().default("")),
  groupWeight: nullToUndef(z.number().int().default(100)),
  preventRecursion: nullToUndef(z.boolean().default(false)),
  excludeRecursion: nullToUndef(z.boolean().default(false)),
  delayUntilRecursion: nullToUndef(z.boolean().default(false)),
});
export type LorebookEntry = z.infer<typeof LorebookEntrySchema>;

export const LorebookFileSchema = z.looseObject({
  name: z.string().min(1),
  scanDepth: z.number().int().min(0).default(2),
  caseSensitive: z.boolean().default(false),
  matchWholeWords: z.boolean().default(false),
  entries: z.record(z.string(), LorebookEntrySchema).default({}),
});
export type LorebookFile = z.infer<typeof LorebookFileSchema>;

export const LorebookSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  entryCount: z.number().int(),
  scanDepth: z.number().int(),
});
export type LorebookSummary = z.infer<typeof LorebookSummarySchema>;

export const EntryTimingStateSchema = z.object({
  lastActivatedAt: z.number().nullable(),
  stickyCount: z.number().int().min(0),
  cooldownRemaining: z.number().int().min(0),
  delayRemaining: z.number().int().min(0),
});
export type EntryTimingState = z.infer<typeof EntryTimingStateSchema>;

/** Compact per-turn lorebook activation record for ChatDebugAccordion (never stores content). */
export const ActivatedLorebookEntryInfoSchema = z.object({
  lorebookId: z.string(),
  lorebookName: z.string(),
  uid: z.number(),
  comment: z.string(),
  source: z.enum(["keyword", "constant", "sticky", "recursion"]),
  matchedKeys: z.array(z.string()),
  position: z.number().int().min(0).max(7),
  depth: z.number().int().min(0).optional(),
  recursionDepth: z.number().int().min(0),
  group: z.string().optional(),
});
export type ActivatedLorebookEntryInfo = z.infer<
  typeof ActivatedLorebookEntryInfoSchema
>;
// ── End Lorebook schemas ──

export const InventoryRefSchema = z.object({
  itemId: z.string(),
  quantity: z.number(),
  equippedBy: z.string().optional(),
});
export type InventoryRef = z.infer<typeof InventoryRefSchema>;

export const ItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  description: z.string(),
  stackable: z.boolean(),
});
export type Item = z.infer<typeof ItemSchema>;

export const WorldStateEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
});
export type WorldStateEntry = z.infer<typeof WorldStateEntrySchema>;

export const PromptEntryRoleSchema = z.enum(["system", "user", "assistant"]);
export type PromptEntryRole = z.infer<typeof PromptEntryRoleSchema>;

/** SillyTavern-compatible Regex Script (Global or Preset Regex Scope). */
export const RegexScriptSchema = z.object({
  id: z.string(),
  scriptName: z.string(),
  findRegex: z.string(),
  replaceString: z.string().default(""),
  trimStrings: z.array(z.string()).default([]),
  /** ST placement enum: 1 = USER_INPUT, 2 = AI_OUTPUT, 3 = SLASH_COMMAND, 5 = WORLD_INFO, 6 = REASONING. */
  placement: z.array(z.number().int()).default([2]),
  disabled: z.boolean().default(false),
  /** Display-Only mode: transforms rendered chat output without mutating stored messages or prompts. */
  markdownOnly: z.boolean().default(false),
  /** Prompt-Only mode: transforms transcript turns during prompt assembly without mutating stored messages. */
  promptOnly: z.boolean().default(false),
  runOnEdit: z.boolean().default(false),
  /** ST substituteRegex enum: 0 = NONE, 1 = RAW, 2 = ESCAPED. */
  substituteRegex: z.number().int().min(0).max(2).default(0),
  minDepth: z.number().int().nullable().default(null),
  maxDepth: z.number().int().nullable().default(null),
});
export type RegexScript = z.infer<typeof RegexScriptSchema>;

export const ExportFormatSchema = z.enum(["webp", "png", "json"]);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

export const AuthorNoteSchema = z.object({
  content: z.string(),
  depth: z.number().int().min(0),
  enabled: z.boolean(),
  role: PromptEntryRoleSchema.optional(),
});
export type AuthorNote = z.infer<typeof AuthorNoteSchema>;
