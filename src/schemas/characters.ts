import { z } from "zod";
import { ClothingItemSchema } from "./common";

export const CharacterTemplateSchema = z.object({
  id: z.string(),
  lineageId: z.string().optional(),
  /** Optional parent card ID linking character variants into a Parent -> Child/Sibling family tree. */
  parentId: z.string().optional(),
  name: z.string(),
  version: z.number(),
  content: z.string(),
  summary: z.string().default(""),
  startingClothing: z.array(ClothingItemSchema).default([]),
  // CCv2 card metadata. ALL fields are .optional() (NO .default()) — typed
  // literals like DEMO_TEMPLATE must keep parsing; zod .default() would make
  // fields REQUIRED in the output type. Writes stamp explicitly
  // (createCharacterTemplateRecord, importCharacterCard); readers use
  // (t.tags ?? []) / (t.extensions ?? {}).
  spec: z.literal("bobbinloom_chara").optional(),
  specVersion: z.string().optional(),
  title: z.string().optional(),
  creatorNotes: z.string().optional(),
  creator: z.string().optional(),
  tags: z.array(z.string()).optional(),
  extensions: z.record(z.string(), z.any()).optional(),
  format: z.literal("ccv2").optional(),
  cardRef: z
    .object({ file: z.string(), kind: z.enum(["png", "json"]) })
    .optional(),
  cardVersion: z.string().optional(),
  scenario: z.string().optional(),
  personality: z.string().optional(),
  mesExample: z.string().optional(),
  firstMes: z.string().optional(),
  alternateGreetings: z.array(z.string()).optional(),
  linkedLorebookIds: z.array(z.string()).optional(),
  ccv2Content: z.string().optional(),
  ccv2CreatorNotes: z.string().optional(),
  ccv2Tags: z.array(z.string()).optional(),
  customPortrait: z.string().optional(),
  profileImage: z.string().optional(),
  avatarUpdatedAt: z.number().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type CharacterTemplate = z.infer<typeof CharacterTemplateSchema>;

export const CharacterPortraitSchema = z.object({
  /** "<sha256>.<ext>" — content-addressed file under data/playthroughs/<id>/images/. */
  file: z.string(),
  /** Story turn when this portrait was generated or uploaded. */
  turn: z.number().optional(),
  /** Chapter ID if generated/uploaded during a chapter that was later closed, or active chapter context. */
  chapterId: z.string().optional(),
  prompt: z.string().default(""),
  negativePrompt: z.string().optional(),
  providerId: z.string().default(""),
  model: z.string().default(""),
  seed: z.number().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  promptDurationMs: z.number().int().nonnegative().optional(),
  writerPrompt: z.string().optional(),
  writerNegative: z.string().optional(),
  request: z.string().optional(),
  promptRequest: z.string().optional(),
  promptResponse: z.string().optional(),
  createdAt: z.string(),
});
export type CharacterPortrait = z.infer<typeof CharacterPortraitSchema>;

export const CharacterInstanceSchema = z.object({
  id: z.string(),
  templateId: z.string().optional(),
  playthroughId: z.string(),
  branchId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  storyRole: z.string().default("Stranger"),
  mood: z.string(),
  towardPlayer: z.string(),
  memorySummary: z.string(),
  conditions: z.array(z.string()),
  flags: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  clothing: z.array(ClothingItemSchema).default([]),
  /** Active playthrough-local portrait file ("<sha256>.<ext>") in data/playthroughs/<id>/images/.
   *  Overrides the global library template avatar for this playthrough timeline. */
  avatarFile: z.string().optional(),
  /** Chronological history of portraits generated or uploaded for this character in this timeline.
   *  Snapshotted per turn so branching or reverting restores the character's portrait state at that turn. */
  avatars: z.array(CharacterPortraitSchema).optional(),
  /** Story turn on which this character was promoted from a Simple NPC to a Detailed Character.
   *  Used to display the same-turn "Revert to Simple" failsafe button while `playthrough.turn === fleshedOutAtTurn`. */
  fleshedOutAtTurn: z.number().int().nonnegative().optional(),
  /** Snapshot of the Simple NPC's state right before promotion so a same-turn "Revert to Simple"
   *  can restore their exact pre-flesh-out memorySummary, description, storyRole, and clothing. */
  preFleshOutState: z
    .object({
      description: z.string().optional(),
      storyRole: z.string(),
      memorySummary: z.string(),
      clothing: z.array(ClothingItemSchema),
    })
    .optional(),
});
export type CharacterInstance = z.infer<typeof CharacterInstanceSchema>;

export const PlayerCharacterSchema = z.object({
  name: z.string(),
  description: z.string(),
  bodyType: z.string(),
  appearance: z.string(),
  clothing: z.array(ClothingItemSchema),
  conditions: z.array(z.string()),
  flags: z.array(z.string()),
});
export type PlayerCharacter = z.infer<typeof PlayerCharacterSchema>;

export const PlayerPersonaSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string(),
  bodyType: z.string(),
  appearance: z.string(),
  initialClothing: z.array(ClothingItemSchema),
  isDefault: z.boolean(),
  customPortrait: z.string().optional(),
  profileImage: z.string().optional(),
  avatarUpdatedAt: z.number().optional(),
});
export type PlayerPersona = z.infer<typeof PlayerPersonaSchema>;
