import { z } from "zod";

export const ClothingItemSchema = z.object({
  slot: z.string(),
  name: z.string(),
  state: z.string().optional(),
});
export type ClothingItem = z.infer<typeof ClothingItemSchema>;

// ── Lorebook (SillyTavern-compatible World Info) ──
export const LorebookEntrySchema = z.looseObject({
  uid: z.number(),
  key: z.array(z.string()).default([]),
  keysecondary: z.array(z.string()).default([]),
  content: z.string().default(""),
  comment: z.string().default(""),
  constant: z.boolean().default(false),
  selective: z.boolean().default(false),
  selectiveLogic: z.number().int().min(0).max(3).default(0),
  scanDepth: z.number().int().nullable().default(null),
  caseSensitive: z.boolean().default(false),
  matchWholeWords: z.boolean().default(false),
  useRegex: z.boolean().default(false),
  useProbability: z.boolean().default(false),
  probability: z.number().int().min(0).max(100).default(100),
  sticky: z.number().int().min(0).default(0),
  cooldown: z.number().int().min(0).default(0),
  delay: z.number().int().min(0).default(0),
  order: z.number().int().default(100),
  position: z.number().int().min(0).max(7).default(0),
  depth: z.number().int().min(0).default(4),
  disable: z.boolean().default(false),
  group: z.string().default(""),
  groupWeight: z.number().int().default(100),
  preventRecursion: z.boolean().default(false),
  excludeRecursion: z.boolean().default(false),
  delayUntilRecursion: z.boolean().default(false),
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
