import { z } from "zod";
import {
  DEFAULT_IMAGE_PROMPT_INSTRUCTION,
  IMAGE_HISTORY_MESSAGES,
  IMAGE_HISTORY_MESSAGES_MAX,
  IMAGE_PROMPT_CHARACTER_LIMIT,
} from "../engine/imageDefaults";

export const ClothingItemSchema = z.object({
  slot: z.string(),
  name: z.string(),
  state: z.string().optional(),
});
export type ClothingItem = z.infer<typeof ClothingItemSchema>;

// ── Lorebook (SillyTavern-compatible World Info) ──
export const LorebookEntrySchema = z.object({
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
}).passthrough();
export type LorebookEntry = z.infer<typeof LorebookEntrySchema>;

export const LorebookFileSchema = z.object({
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
  extensions: z.record(z.any()).optional(),
  format: z.literal("ccv2").optional(),
  cardRef: z
    .object({ file: z.string(), kind: z.enum(["png", "json"]) })
    .optional(),
  cardVersion: z.string().optional(),
  scenario: z.string().optional(),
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

export const ProviderKindSchema = z.enum(["text", "image"]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

/** Endpoint dialect for image connections. `openai` = POST /images/generations
 *  (no negative prompt, 1500-char prompt cap); `venice` = POST /image/generate
 *  (negative_prompt, seed, variants, style_preset, safe_mode); `a1111` =
 *  AUTOMATIC1111 / Forge's native /sdapi/v1 API, served from the WebUI ROOT
 *  (no /v1 prefix), with the checkpoint chosen per request. */
export const ImageApiStyleSchema = z.enum(["openai", "venice", "a1111"]);
export type ImageApiStyle = z.infer<typeof ImageApiStyleSchema>;

/** Which way Forge Couple splits the canvas, in its OWN spelling: the value
 *  goes on the wire verbatim (`direction` in the 17-argument alwayson
 *  payload), so the union is case-sensitive on purpose. */
export const RegionDirectionSchema = z.enum(["Horizontal", "Vertical"]);
export type RegionDirection = z.infer<typeof RegionDirectionSchema>;

export const TextJsonModeSchema = z.enum(["auto", "off"]);
export type TextJsonMode = z.infer<typeof TextJsonModeSchema>;

export const TextProviderSourceSchema = z.enum([
  "openai",
  "openai_compatible",
  "deepseek",
  "openrouter",
  "moonshot",
]);
export type TextProviderSource = z.infer<typeof TextProviderSourceSchema>;

export {
  DEFAULT_PROVIDER_TEST_PROMPT,
  OPTIONAL_TEXT_SAMPLER_KEYS,
  TEXT_PROVIDER_SOURCES,
  TEXT_PROVIDER_SOURCE_IDS,
  TEXT_PROVIDER_SOURCE_LIST,
  TEXT_SAMPLING_PARAMS,
  getSourceParamSpec,
  isBuiltInCloudBaseUrl,
  isParamSupportedBySource,
  resolveTextProviderSource,
  type OptionalTextSamplerKey,
  type TextProviderSourceSpec,
  type TextSamplingParamKey,
  type TextSamplingParamSpec,
} from "../engine/textProviderSources";

export const ProviderConnectionSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  baseUrl: z.string(),
  apiKey: z.string().optional(),
  model: z.string(),
  temperature: z.number(),
  maxTokens: z.number(),
  contextWindow: z.number(),
  // ── optional text sampling & response format controls; omitted on the wire when unset ──
  textSource: TextProviderSourceSchema.optional(),
  topP: z.number().min(0).max(1).optional(),
  minP: z.number().min(0).max(1).optional(),
  topA: z.number().min(0).max(1).optional(),
  topK: z.number().int().min(1).optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
  repetitionPenalty: z.number().min(0).max(3).optional(),
  stop: z.array(z.string()).optional(),
  jsonMode: TextJsonModeSchema.optional(),
  /** Registry v2 discriminator. `.default()` is deliberate and NOT a slip: it
   *  makes `kind` required on the OUTPUT type, so every construction site has
   *  to stamp it and tsc catches the ones that forget. */
  kind: ProviderKindSchema.default("text"),
  // ── image-only; absent on text rows ──
  apiStyle: ImageApiStyleSchema.optional(),
  /** A1111 sampling controls. Absent = the adapter omits the field and the
   *  WebUI applies its own default, which is the right behaviour for a fork
   *  whose defaults the user has already tuned in the WebUI. */
  steps: z.number().int().min(1).max(150).optional(),
  cfgScale: z.number().min(0).max(30).optional(),
  /** Free text, validated against the server's own list in the UI (a fork may
   *  ship samplers we do not know). */
  sampler: z.string().optional(),
  scheduler: z.string().optional(),
  /** Per-connection request timeout in ms. Absent = the dialect default
   *  (10 min for a1111, 180 s otherwise), which the env var can still override. */
  timeoutMs: z.number().int().min(1000).optional(),
  /** Forge Couple regions (a1111 only): give each character in frame its own
   *  attention region so traits stop bleeding between them. Absent = ON: the
   *  normal flow auto-engages, and only when the composed prompt has 2 or more
   *  ` | ` groups AND the WebUI really has the extension (detected, never
   *  assumed); `false` turns regions off for this connection. */
  regionsEnabled: z.boolean().optional(),
  /** Which way the regions split. Absent = Horizontal (blocks map left to
   *  right). */
  regionDirection: RegionDirectionSchema.optional(),
  /** true = ask the provider to blur/moderate adult content. Absent = false:
   *  this app is an adult-content project and the blur is a footgun. */
  safeMode: z.boolean().optional(),
  /** "auto" | "1024x1024" | "1536x1024" | … mapped per adapter. */
  size: z.string().optional(),
  /** Models that reject width/height (Venice qwen-image family) take this. */
  aspectRatio: z.string().optional(),
  /** Text connection that writes the image prompt; absent/null = active text. */
  promptProviderId: z.string().nullable().optional(),
  // Venice-native pass-throughs
  stylePreset: z.string().optional(),
  hideWatermark: z.boolean().optional(),
  variants: z.number().int().min(1).max(4).optional(),
  /** Integer seed sent with every image call this connection makes (Venice's
   *  `seed`). When set, re-rolls of the same prompt are comparable: the same
   *  seed and prompt reproduce the same image. Absent — or 0, which Venice
   *  documents as "pick one at random" — lets the provider choose and stores no
   *  seed on the image. Not every dialect supports one: the OpenAI-compatible
   *  images API has no seed field, so it is simply ignored there. */
  seed: z.number().int().optional(),
  readonly: z.boolean().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  lastActiveAt: z.string().optional(),
});
export type ProviderConnection = z.infer<typeof ProviderConnectionSchema>;

export const ProviderRegistryFileSchema = z.object({
  schemaVersion: z.number().int().min(1).default(2),
  activeTextProviderId: z.string().default(""),
  activeImageProviderId: z.string().default(""),
  /** The text connection that CREATES new playthroughs — the scenario seed and the
   *  opening turn. Absent or null follows whichever text connection is active, the
   *  same rule a connection's `promptProviderId` uses. Optional, so a registry
   *  written before this preference parses untouched. */
  generationTextProviderId: z.string().nullable().optional(),
  /** The text connection that CLOSES chapters — the summary call and the chapter-opening turn.
   *  Optional and nullable for the same reason as the generation preference above: absent or
   *  null follows whichever text connection is active, and a registry written before this
   *  preference exists parses untouched. */
  chapterTextProviderId: z.string().nullable().optional(),
  characterTextProviderId: z.string().nullable().optional(),
  tagTextProviderId: z.string().nullable().optional(),
  /** The text connection used for `/embeddings` requests. Unlike the other task
   *  overrides above, `null` or absent explicitly means **Disabled — Keyword Only**
   *  (never falls back to `activeTextProviderId`) so chat-only models are never probed. */
  embeddingTextProviderId: z.string().nullable().optional(),
  /** Optional embedding model ID override (e.g. `text-embedding-3-small`,
   *  `nomic-embed-text`) sent to `/embeddings` when reusing a chat text connection. */
  embeddingModel: z.string().nullable().optional(),
  testPrompt: z.string().nullable().optional(),
  connections: z.array(ProviderConnectionSchema),
});
export type ProviderRegistryFile = z.infer<typeof ProviderRegistryFileSchema>;

export const CustomCategoryConfigSchema = z.object({
  id: z.string(),
  label: z.string(),
  prefixes: z.array(z.string()).default([]),
  color: z.string(),
  colorLight: z.string().optional(),
  description: z.string().optional(),
});
export type CustomCategoryConfig = z.infer<typeof CustomCategoryConfigSchema>;

export const TagTaxonomyConfigSchema = z.object({
  customCategories: z.array(CustomCategoryConfigSchema).default([]),
  tagOverrides: z.record(z.string()).default({}),
});
export type TagTaxonomyConfig = z.infer<typeof TagTaxonomyConfigSchema>;

export const AvatarShapeSchema = z.enum(["square", "rounded", "circle"]);

/** The shape of every cover frame on the playthrough shelf. A display preference, chosen to
 *  suit the images a story actually produced: generated renders are usually square while
 *  character art is portrait, so the frame follows whichever the user is looking at. */
export const CoverAspectSchema = z.enum(["portrait", "square", "landscape"]);
export type CoverAspect = z.infer<typeof CoverAspectSchema>;
export type AvatarShape = z.infer<typeof AvatarShapeSchema>;

export const WORKSPACE_WIDTH_MIN = 50;
export const WORKSPACE_WIDTH_MAX = 100;
export const WORKSPACE_WIDTH_DEFAULT = 80;
export const WorkspaceWidthPercentSchema = z
  .number()
  .int()
  .min(WORKSPACE_WIDTH_MIN)
  .max(WORKSPACE_WIDTH_MAX);

export const ThemeModeSchema = z.enum(["dark", "light", "system"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const CustomThemeColorsSchema = z.record(z.string());
export type CustomThemeColors = z.infer<typeof CustomThemeColorsSchema>;

export const WorldStateEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
});
export type WorldStateEntry = z.infer<typeof WorldStateEntrySchema>;

export const MODULE_CONTEXTS = ["turn"] as const;
export type ModuleContext = (typeof MODULE_CONTEXTS)[number];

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

/** One entry on the ordered prompt timeline (Prompt Entry or Engine Marker).
 *  All ST timeline fields are strictly `.optional()` (no `.default()`) so existing
 *  typed literals and legacy preset JSON files stay valid without migration noise. */
export const PromptPresetModuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  content: z.string(),
  order: z.number(),
  enabled: z.boolean(),
  role: PromptEntryRoleSchema.optional(),
  marker: z.boolean().optional(),
  /** 0 = relative timeline position, 1 = in-chat depth injection. */
  injectionPosition: z.union([z.literal(0), z.literal(1)]).optional(),
  injectionDepth: z.number().int().min(0).optional(),
  injectionOrder: z.number().int().optional(),
});
export type PromptPresetModule = z.infer<typeof PromptPresetModuleSchema>;

/** Modules are grouped by prompt context structurally (turn/seed/sheet/summary):
 *  the tab a module is edited under IS its context — no per-module context field.
 *  Legacy presets/snapshots stored modules as a flat array (pre-Aug 2026);
 *  a flat array is treated as turn modules, and a partial record gets its
 *  missing arrays filled with []. */
export const PromptModuleSetSchema = z.preprocess(
  (val) => {
    if (Array.isArray(val)) return { turn: val };
    if (typeof val === "object" && val !== null) {
      return { turn: [], ...(val as Record<string, unknown>) };
    }
    return val;
  },
  z.object({
    turn: z.array(PromptPresetModuleSchema),
  }),
);
export type PromptModuleSet = z.infer<typeof PromptModuleSetSchema>;
export const EMPTY_MODULE_SET: PromptModuleSet = { turn: [] };

// ── Character format (preset-owned sheet structure) ──
// The ordered list of sections a character sheet should contain. Each section
// carries generation guidance (instruction + optional examples) and an optional
// `inline` flag (render as `[Name]: value` on one line instead of a block).
// The list is open-ended: extra sections beyond a preset's list are always
// allowed in sheets — the format drives defaults, order, and guidance, never a
// rejection whitelist.
export const CharacterFormatSectionSchema = z.object({
  name: z.string().min(1),
  order: z.number(),
  instruction: z.string().default(""),
  examples: z.array(z.string()).default([]),
  /** Multi-line sample BODY for this section, as it should appear in a finished
   *  sheet. Unlike `examples` (one entry per line, rendered by buildFormatRules
   *  as the bullet list of expected content), this field may contain real
   *  newlines and is what the sample sheet in generation prompts shows. Empty
   *  falls back to examples[0]. */
  exampleBody: z.string().default(""),
  inline: z.boolean().default(false),
});
export type CharacterFormatSection = z.infer<
  typeof CharacterFormatSectionSchema
>;

export const CharacterFormatSchema = z.object({
  sections: z.array(CharacterFormatSectionSchema).default([]),
});
export type CharacterFormat = z.infer<typeof CharacterFormatSchema>;

// ── Image generation (preset-owned prompt config) ──
// The inner fields carry `.default()` so a PARTIAL block always parses to a
// complete one; the field on the preset/snapshot is `.optional()` with no
// default, so every existing preset and playthrough keeps parsing and read
// sites fall back to DEFAULT_IMAGE_GENERATION_SETTINGS explicitly.
/** Which perspective the image instruction writes from. `pov` is the POV
 *  document the shipped presets have always carried; `scene` swaps the
 *  perspective rules for their third-person counterparts and (at call time)
 *  drops the player from the context. Kept as a field on the block rather than
 *  as extra preset entries, so the instruction text stays one source of truth
 *  (see `applyInstructionMode`). */
export const ImageInstructionModeSchema = z.enum(["pov", "scene"]);
export type ImageInstructionMode = z.infer<typeof ImageInstructionModeSchema>;

export const ImageGenerationSettingsSchema = z.object({
  instruction: z.string().default(DEFAULT_IMAGE_PROMPT_INSTRUCTION),
  instructionMode: ImageInstructionModeSchema.default("pov"),
  positivePrefix: z.string().default(""),
  negativePrefix: z.string().default(""),
  // Sourced from the shipped limit so a partial block can never default to a stale
  // number while the presets and the fallback say something else.
  promptCharacterLimit: z
    .number()
    .int()
    .min(0)
    .default(IMAGE_PROMPT_CHARACTER_LIMIT),
  includeState: z.boolean().default(true),
  includeCast: z.boolean().default(true),
  // Same convention as the two flags above: the READ-TIME default is the shipped
  // value, so a snapshot written before these fields existed behaves like a preset
  // that ships them. A playthrough therefore gains history context on its next
  // image with no other change — intended, and documented.
  historyMessages: z
    .number()
    .int()
    .min(0)
    .max(IMAGE_HISTORY_MESSAGES_MAX)
    .default(IMAGE_HISTORY_MESSAGES),
  /** Give the prompt writer ONE earlier answer as a SHAPE reference. OFF by
   *  default: an in-context example anchors a tag model, so it is opt-in. */
  includePreviousAnswer: z.boolean().default(false),
});
export type ImageGenerationSettings = z.infer<
  typeof ImageGenerationSettingsSchema
>;

export const PromptPresetSchema = z.object({
  id: z.string(),
  name: z.string(),
  readonly: z.boolean(),
  modules: PromptModuleSetSchema,
  characterFormat: CharacterFormatSchema.optional(),
  imageGeneration: ImageGenerationSettingsSchema.optional(),
  squashSystemMessages: z.boolean().optional(),
  assistantPrefill: z.string().optional(),
  regexScripts: z.array(RegexScriptSchema).optional(),
});
export type PromptPreset = z.infer<typeof PromptPresetSchema>;

// ── Global prompt config (the single, always-applied working copy) ──
// The live configuration every playthrough reads at generation time. It is a
// full copy of a preset's `modules` / `characterFormat` / `imageGeneration`,
// persisted in app settings, and it may carry UNSAVED edits (it is the draft —
// there is no separate dirty object). "Saved" means the copy has been pushed
// back into a named preset; "dirty" is computed by comparing this to its
// backing preset (`activePresetId`), never stored.
export const PromptConfigSchema = z.object({
  modules: PromptModuleSetSchema,
  characterFormat: CharacterFormatSchema.optional(),
  imageGeneration: ImageGenerationSettingsSchema.optional(),
  squashSystemMessages: z.boolean().optional(),
  assistantPrefill: z.string().optional(),
  regexScripts: z.array(RegexScriptSchema).optional(),
});
export type PromptConfig = z.infer<typeof PromptConfigSchema>;

/** How the NEXT chapter opens, chosen when a chapter is closed.
 *
 *  A zod enum is right here on purpose: this value is chosen by the CLIENT, never written by the
 *  model — the free-form-string rule is about fields the model fills. The matching labels, blurbs
 *  and prompt fragments live with it in `engine/chapterLifecycle.ts`, so the route's enum, the
 *  modal's options and the instruction text cannot drift apart. */
export const ChapterOpeningModeSchema = z.enum([
  "continuation",
  "shortJump",
  "longJump",
  "custom",
]);
export type ChapterOpeningMode = z.infer<typeof ChapterOpeningModeSchema>;

/**
 * The reader's display preferences: every list's view mode and sort, the chat's toggles, the
 * play-nav tabs, the stale-note dismissals. One group per surface that owns one, and every LEAF is
 * optional — a settings file written before a group existed parses untouched (no `dataMigrations`
 * entry) and, more importantly, an ABSENT leaf means "never chosen", which is what lets the one-shot
 * `planAdoption` tell "not migrated yet" from "chosen equal to the default".
 *
 * The wire deliberately carries only what was chosen: `/api/settings/preferences` does not fill
 * defaults the way the appearance route does, and the client resolves them in one place.
 */
/** How many rows a list shows. `"all"` is the engine's sentinel for "show everything" — a real choice
 *  rather than a number, so it is part of the type. */
export const PageSizeSchema = z.union([
  z.number().int().positive(),
  z.literal("all"),
]);

export const AutoScrollBehaviorSchema = z.enum(["start", "bottom", "none"]);
export type AutoScrollBehavior = z.infer<typeof AutoScrollBehaviorSchema>;

export const MessageFontSizeSchema = z.enum([
  "sm",
  "standard",
  "md",
  "lg",
  "xl",
]);
export type MessageFontSize = z.infer<typeof MessageFontSizeSchema>;

export const CharacterContextScopeSchema = z.enum([
  "chapter",
  "timeline",
  "recent",
]);
export type CharacterContextScope = z.infer<typeof CharacterContextScopeSchema>;

export const ExportFormatSchema = z.enum(["webp", "png", "json"]);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

export const ViewPreferencesSchema = z.object({
  /** The Chat tab's display toggles. Leaves mirror the client's own field names one for one, so a
   *  migrated toggle needs no translation table and the hook's per-field writers can send the single
   *  leaf they just changed. */
  chat: z
    .object({
      choicesEnabled: z.boolean().optional(),
      showDebug: z.boolean().optional(),
      showContextUsage: z.boolean().optional(),
      showGenerationTime: z.boolean().optional(),
      showMessageTimestamps: z.boolean().optional(),
      showModelName: z.boolean().optional(),
      showMessageNumbers: z.boolean().optional(),
      imagePromptPreview: z.boolean().optional(),
      autoImageAfterTurn: z.boolean().optional(),
      alwaysDiscardOldImage: z.boolean().optional(),
      autoScrollBehavior: AutoScrollBehaviorSchema.optional(),
      messageFontSize: MessageFontSizeSchema.optional(),
    })
    .optional(),
  library: z
    .object({
      /** The character library's list. Enums rather than bare strings, so a hand-edited settings file
       *  cannot put a layout the UI has no branch for into the store — the route answers 400. */
      viewMode: z.enum(["portrait", "list", "grid"]).optional(),
      sortBy: z.enum(["name", "createdAt", "updatedAt"]).optional(),
      sortDir: z.enum(["asc", "desc"]).optional(),
      sidebarViewMode: z.enum(["grouped", "flat"]).optional(),
      /** Category ids whose sidebar groups are collapsed. An array, not a Set: this is JSON. */
      collapsedCategories: z.array(z.string()).optional(),
      search: z.string().optional(),
      /** The home shelf's cards — a different list from the library's, so its leaves are prefixed
       *  rather than sharing names that would collide with the library's own. */
      playthroughViewMode: z.enum(["grid", "list"]).optional(),
      playthroughSortBy: z.enum(["updatedAt", "name", "turn"]).optional(),
      playthroughSortDir: z.enum(["asc", "desc"]).optional(),
      playthroughLineageFilter: z
        .enum(["parents", "grouped", "children"])
        .optional(),
      playthroughCompactLandscape: z.boolean().optional(),
      playthroughShowFullTitle: z.boolean().optional(),
      playthroughShowAllTags: z.boolean().optional(),
      characterShowFullTitle: z.boolean().optional(),
      characterShowFullComments: z.boolean().optional(),
      characterShowAllTags: z.boolean().optional(),
      characterConvertImmediately: z.boolean().optional(),
      characterConvertProviderId: z.string().optional(),
      /** The persona library's layout and sort order. */
      personaViewMode: z.enum(["portrait", "list", "grid"]).optional(),
      personaSortBy: z.enum(["default", "name"]).optional(),
      personaSortDir: z.enum(["asc", "desc"]).optional(),
    })
    .optional(),
  /** How many rows each list shows, one leaf per pager. Deliberately NOT inside `library`: three of the
   *  five surfaces that page are not the library, and all five share one hook. */
  pageSizes: z
    .object({
      library: PageSizeSchema.optional(),
      lorebook: PageSizeSchema.optional(),
      persona: PageSizeSchema.optional(),
      setupCast: PageSizeSchema.optional(),
      setupLorebook: PageSizeSchema.optional(),
      home: PageSizeSchema.optional(),
    })
    .optional(),
  /** The setup wizard's cast picker. */
  setup: z
    .object({
      castSearch: z.string().optional(),
      castSortBy: z.enum(["name", "createdAt", "updatedAt"]).optional(),
      castSortDir: z.enum(["asc", "desc"]).optional(),
      castViewMode: z.enum(["portrait", "list", "grid"]).optional(),
      showTagFilters: z.boolean().optional(),
      showLorebooks: z.boolean().optional(),
    })
    .optional(),
  /** The play view's cast tab. */
  cast: z
    .object({
      viewMode: z.enum(["portrait", "compact"]).optional(),
      contextScope: CharacterContextScopeSchema.optional(),
      recentCount: z.number().int().min(1).max(50).optional(),
      reviewFleshOut: z.boolean().optional(),
      autoPortraitOnFleshOut: z.boolean().optional(),
    })
    .optional(),
  /** Provider-list sort, one leaf per kind: the text and image lists sit side by side, and one shared
   *  value meant sorting one of them re-sorted the other. */
  providers: z
    .object({
      sortByText: z
        .enum(["lastActiveAt", "label", "updatedAt", "createdAt"])
        .optional(),
      sortDirText: z.enum(["asc", "desc"]).optional(),
      sortByImage: z
        .enum(["lastActiveAt", "label", "updatedAt", "createdAt"])
        .optional(),
      sortDirImage: z.enum(["asc", "desc"]).optional(),
    })
    .optional(),
  nav: z.object({ showPlayNavTabs: z.boolean().optional() }).optional(),
  storage: z
    .object({
      exportFormat: ExportFormatSchema.optional(),
      alwaysAskExportFormat: z.boolean().optional(),
    })
    .optional(),
  /** The Settings dialog's own memory: which tab was open, and which provider kind it was showing. */
  ui: z
    .object({
      settingsTab: z
        .enum([
          "provider",
          "prompts",
          "regex",
          "tags",
          "chat",
          "interface",
          "appearance",
          "storage",
        ])
        .optional(),
      settingsProviderKind: z.enum(["text", "image", "overrides"]).optional(),
    })
    .optional(),
  /** Chapter id → the stale-summary note's dismissal. UI ephemera that happens to grow; it moves
   *  only so nothing preference-shaped is left on the device. */
  staleNoteDismissals: z.record(z.string(), z.string()).optional(),
});
export type ViewPreferences = z.infer<typeof ViewPreferencesSchema>;

export const AppSettingsSchema = z.object({
  schemaVersion: z.number().int().min(1).default(1),
  // The preset backing the global prompt config (renamed from defaultPresetId:
  // it no longer means "default for new playthroughs" — there is one active
  // config for everything).
  activePresetId: z.string().optional(),
  /** ID of the user's chosen default persona. Stored in user-settings.json (gitignored)
   *  so changing the default persona never dirties committed persona seed files. */
  defaultPersonaId: z.string().optional(),
  promptConfig: PromptConfigSchema.optional(),
  /** Global Regex Scripts applied across all presets (stored separately from
   *  `promptConfig.regexScripts` so switching presets never wipes Global rules). */
  globalRegexScripts: z.array(RegexScriptSchema).optional(),
  tagTaxonomy: TagTaxonomyConfigSchema.optional(),
  avatarShape: AvatarShapeSchema.optional(),
  coverAspect: CoverAspectSchema.optional(),
  /** Horizontal width percentage (50–100%) for Home workspace pages (Playthroughs, Characters,
   *  Lorebooks, Personas, Docs). Defaults to 80%. */
  workspaceWidthPercent: WorkspaceWidthPercentSchema.optional(),
  themeMode: ThemeModeSchema.optional(),
  themePreset: z.string().optional(),
  customThemeColors: CustomThemeColorsSchema.optional(),
  /** Whether Light Theme Presets automatically soften dark `#000` text-shadows and recalibrate
   *  low-contrast inline foreground colors in Display-Only HTML (sparing dark HUD cards).
   *  Optional so existing settings files parse untouched; absent means enabled (`true`). */
  adaptDisplayHtmlLightMode: z.boolean().optional(),
  /** The last chapter-opening mode the player chose. Optional, so a settings file written before
   *  this preference parses untouched and no `dataMigrations` entry is needed. */
  chapterOpeningMode: ChapterOpeningModeSchema.optional(),
  /** The brainstorm assistant's preferences, optional for the same reason: an old settings file
   *  parses untouched, and `null`/absent means "follow the active connection". */
  brainstormIncludeOriginalCard: z.boolean().optional(),
  brainstormTextProviderId: z.string().nullable().optional(),
  /** Whether the assistant may propose a section the format does not list. True by default: the
   *  sheet machinery appends unknown sections and `isFormatAligned` only checks that the format's own
   *  sections are present and in order, so an addition costs nothing. */
  brainstormAllowNewSections: z.boolean().optional(),
  /** Whether a horizontal swipe moves between the play view's panels on the single-panel layout.
   *  Optional like the other display preferences, so a settings file written before this parses
   *  untouched and no `dataMigrations` entry is needed; absent means on, and the bottom tab bar
   *  works either way. */
  paneSwipeEnabled: z.boolean().optional(),
  /** The reader's display preferences. Optional like every other display field, so a settings file
   *  written before this parses untouched — and each LEAF stays individually absent until it is
   *  actually chosen, which is the signal the one-shot adoption reads. */
  viewPreferences: ViewPreferencesSchema.optional(),
  updatedAt: z.string().optional(),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const MemoryEventSchema = z.object({
  id: z.string(),
  playthroughId: z.string(),
  branchId: z.string(),
  characterInstanceId: z.string().optional(),
  turn: z.number(),
  type: z.string(),
  summary: z.string(),
  importance: z.number(),
  tags: z.array(z.string()),
  chapterId: z.string().optional(),
  /** Cached embedding vector for semantic retrieval. Computed once per event
   *  after the turn that creates it. Absent on older events or when the
   *  embedding API is unavailable — keyword fallback handles those. */
  embedding: z.array(z.number()).optional(),
  /** Embedding model identifier that produced `embedding`, used to prevent
   *  cross-model cosine comparisons and to target stale events during Backfill. */
  embeddingModel: z.string().optional(),
  /** When true, protects this memory event from rotation eviction and grants a
   *  moderate retrieval ranking boost. Optional with no `.default()`. */
  pinned: z.boolean().optional(),
  /** Set when the user explicitly created or edited this event's `turn`, so
   *  legacy `repairMemoryEventTurns` never silently overwrites it on load. */
  turnCurated: z.boolean().optional(),
  createdAt: z.string(),
});
export type MemoryEvent = z.infer<typeof MemoryEventSchema>;

/** One generated image attached to an assistant message. `file` is a
 *  content-addressed name under data/images/ ("<sha256>.<ext>"); the bytes are
 *  shared, never owned, because branching structuredClones messages by value. */
export const MessageImageSchema = z.object({
  /** "<sha256>.<ext>" — content-addressed file under data/images/. */
  file: z.string(),
  prompt: z.string().default(""),
  negativePrompt: z.string().optional(),
  providerId: z.string().default(""),
  model: z.string().default(""),
  seed: z.number().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /** How long the PROMPT side call took, when one ran — the text provider's
   *  half of the result, kept separate from `durationMs` (the render).
   *  With "Review Image Prompt Before Generating" ON, the prompt is written by
   *  the dry-run call and the generate request makes no text call at all, so
   *  the client echoes the measured value back through the generate body for
   *  the ref to carry it. OPTIONAL, and deliberately no `.default()`: a default
   *  makes the field REQUIRED in `z.infer` and breaks every ref literal in the
   *  repo (the zod `.default()` trap). */
  promptDurationMs: z.number().int().nonnegative().optional(),
  /** The prompt call's OWN answer: the model's tag line before the preset's
   *  positive prefix and any clamping were applied. Stored so a later image can be
   *  handed ONE earlier answer as a shape reference, and so the raw answer is
   *  readable without re-parsing the fenced JSON inside `promptResponse`.
   *  OPTIONAL, deliberately no `.default()` — a default makes the field required in
   *  `z.infer` and breaks every ref literal in the repo (the zod `.default()`
   *  trap already documented on the field above). Absent when no text call ran and
   *  nothing was echoed back (the both-overrides path from an older client). */
  writerPrompt: z.string().optional(),
  writerNegative: z.string().optional(),
  /** Diagnostic provenance: the EXACT JSON request body that was sent to the
   *  image provider for this image. Body only — never headers, never the API
   *  key. Present so a stored image can answer "what did we actually send?".
   *  OPTIONAL so every ref written before this field parses untouched. */
  request: z.string().optional(),
  /** Diagnostic provenance for the PROMPT side call: the JSON body sent to the
   *  text provider that wrote this image's prompt. SAME rules as `request` —
   *  body only, never headers, never the API key. Absent when the prompt never
   *  went through the text model (both prompt overrides were supplied).
   *  OPTIONAL so every ref written before this field parses untouched. */
  promptRequest: z.string().optional(),
  /** The prompt side call's RESPONSE, body only, as the text provider returned
   *  it (chat-completion envelope). Truncated before it is stored so a verbose
   *  reasoning model cannot bloat the playthrough record. Optional like the
   *  rest of the provenance fields. */
  promptResponse: z.string().optional(),
  createdAt: z.string(),
});
export type MessageImage = z.infer<typeof MessageImageSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
  createdAt: z.string(),
  editedAt: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  model: z.string().optional(),
  /** OpenAI finish_reason ("stop", "length", …) persisted so truncation survives reload. */
  finishReason: z.string().nullable().optional(),
  hidden: z.boolean().optional(),
  chapterId: z.string().optional(),
  /** The story turn during which this message was added. Enables mapping to TurnSnapshots. */
  turn: z.number().optional(),
  /** Marks the assistant message that opens a new chapter after the previous
   *  chapter was archived. Drives the "Re-summarize previous chapter" action. */
  chapterOpening: z.boolean().optional(),
  /** Generated or attached images on this message (user or assistant messages).
   *  OPTIONAL so every record written before this feature parses untouched. */
  images: z.array(MessageImageSchema).optional(),
  /** What this turn's statePatch actually did, recorded by executeTurn.
   *  OPTIONAL so every message written before this feature parses untouched.
   *  Powers a Debug-panel view that survives a reload, and makes an
   *  emitted-but-rejected patch visible after the fact — patch feedback is
   *  deliberately never re-injected into the prompt. */
  patchInfo: z
    .object({
      applied: z.array(z.string()).default([]),
      rejected: z.array(z.string()).default([]),
      warnings: z.array(z.string()).default([]),
    })
    .optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChapterSchema = z.object({
  id: z.string(),
  name: z.string(),
  shortDescription: z.string(),
  fullSummary: z.string(),
  turnRange: z.object({
    start: z.number(),
    end: z.number(),
  }),
  messageIds: z.array(z.string()),
  memoryEventIds: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
  summaryDurationMs: z.number().int().nonnegative().optional(),
});
export type Chapter = z.infer<typeof ChapterSchema>;

/** Rolling consolidation of older chapters into a single meta-summary. Caps the
 *  unbounded `STORY SO FAR` prompt section: only the most recent chapters are
 *  injected verbatim, everything older collapses into this meta-summary. */
export const ChapterMetaSummarySchema = z.object({
  id: z.string(), // "mch_xxx"
  chapterIds: z.array(z.string()), // ids of the Chapters folded into this meta-summary
  /** Turn range span covered (start = first folded chapter's turnRange.start,
   *  end = last folded chapter's turnRange.end), for display. */
  turnRange: z.object({
    start: z.number(),
    end: z.number(),
  }),
  summary: z.string(), // the rolling meta-summary text (injected into STORY SO FAR)
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ChapterMetaSummary = z.infer<typeof ChapterMetaSummarySchema>;

export const MemoryLayersSchema = z.object({
  recent: z.array(MemoryEventSchema),
  compressed: z.array(MemoryEventSchema),
});
export type MemoryLayers = z.infer<typeof MemoryLayersSchema>;

export const TurnSnapshotSchema = z.object({
  turn: z.number(),
  activeCharacters: z.array(z.string()).default([]),
  worldState: z.array(WorldStateEntrySchema).default([]),
  playerCharacter: PlayerCharacterSchema,
  characters: z.array(CharacterInstanceSchema),
  characterTemplates: z.array(CharacterTemplateSchema),
  inventory: z.array(InventoryRefSchema),
  itemCatalog: z.array(ItemSchema).optional(),
  memoryEvents: z.array(MemoryEventSchema),
  memoryLayers: MemoryLayersSchema.optional(),
  lorebookIds: z.array(z.string()),
  lorebookTimingStates: z
    .record(z.number().or(z.string()), EntryTimingStateSchema)
    .optional(),
  chapters: z.array(ChapterSchema).default([]),
  storyMetaSummaries: z.array(ChapterMetaSummarySchema).default([]),
  currentChapterStartedAtTurn: z.number().default(1),
});
export type TurnSnapshot = z.infer<typeof TurnSnapshotSchema>;

/** The player's manual cover choice for a playthrough: a reference to an image that
 *  already lives in the content-addressed store (`data/images/`). ABSENCE means "no
 *  manual choice" — `resolvePlaythroughCover` then falls back to the story's own
 *  images, then the present cast's portraits, then the placeholder mark.
 *
 *  Deliberately NOT a `TurnSnapshotSchema` field: cover art is presentation, not
 *  world state, so a Retry must not rewind it. */
export const PlaythroughCoverSchema = z.object({
  /** "<sha256>.<ext>" — content-addressed file under data/images/. */
  file: z.string(),
  updatedAt: z.string(),
});
export type PlaythroughCover = z.infer<typeof PlaythroughCoverSchema>;

/** One custom-uploaded image in a playthrough's gallery pool. Stored on the
 *  playthrough record so uploaded reference art and attachments survive orphan
 *  sweeps even when not attached to a specific chat message. */
export const GalleryImageSchema = z.object({
  /** "<sha256>.<ext>" — content-addressed file under data/playthroughs/<id>/images/. */
  file: z.string(),
  /** Optional user-provided label or original filename. */
  label: z.string().optional(),
  createdAt: z.string(),
});
export type GalleryImage = z.infer<typeof GalleryImageSchema>;

export const AuthorNoteSchema = z.object({
  content: z.string(),
  depth: z.number().int().min(0),
  enabled: z.boolean(),
  role: PromptEntryRoleSchema.optional(),
});
export type AuthorNote = z.infer<typeof AuthorNoteSchema>;

export const PlaythroughSchema = z.object({
  schemaVersion: z.number().int().min(1).default(2),
  id: z.string(),
  name: z.string(),
  branchId: z.string(),
  parentBranchId: z.string().optional(),
  rootPlaythroughId: z.string().optional(),
  isTimelineBranch: z.boolean().optional(),
  createdFromTurn: z.number().optional(),
  turn: z.number(),
  worldState: z.array(WorldStateEntrySchema).default([]),
  playerCharacter: PlayerCharacterSchema,
  characters: z.array(CharacterInstanceSchema),
  activeCharacters: z.array(z.string()).default([]),
  characterTemplates: z.array(CharacterTemplateSchema),
  inventory: z.array(InventoryRefSchema),
  itemCatalog: z.array(ItemSchema).optional(),
  memoryEvents: z.array(MemoryEventSchema),
  memoryLayers: MemoryLayersSchema.optional(),
  messages: z.array(ChatMessageSchema),
  snapshots: z.record(z.string(), TurnSnapshotSchema).optional(),
  lorebookIds: z.array(z.string()).default([]),
  lorebookTimingStates: z
    .record(z.number().or(z.string()), EntryTimingStateSchema)
    .optional(),
  chapters: z.array(ChapterSchema).default([]),
  storyMetaSummaries: z.array(ChapterMetaSummarySchema).default([]),
  currentChapterStartedAtTurn: z.number().default(1),
  // Creation-time metadata (for "Start New with same Scenario")
  scenarioDescription: z.string().optional(),
  /** Optional per-playthrough Author's Note spliced at `depth` in chat history.
   *  Deliberately outside `TurnSnapshotSchema` so Retry/Revert never rewinds
   *  player-authored steering notes. Optional with no `.default()`. */
  authorNote: AuthorNoteSchema.optional(),
  personaId: z.string().optional(),
  initialCastIds: z.array(z.string()).optional(),
  // Per-playthrough input draft (client syncs a debounced copy; newer-wins vs
  // localStorage). Optional so pre-draft records parse untouched.
  draft: z.string().optional(),
  draftUpdatedAt: z.string().optional(),
  /** The player's manual cover choice; absence falls back to the resolver chain
   *  (latest image → present cast → placeholder). OPTIONAL, and deliberately no
   *  `.default()`: an additive optional field needs no `dataMigrations` entry and
   *  every record written before covers existed parses untouched. */
  cover: PlaythroughCoverSchema.optional(),
  /** Custom-uploaded images in this playthrough's gallery pool. Optional with no
   *  `.default()` so existing records and typed literals parse untouched. */
  galleryImages: z.array(GalleryImageSchema).optional(),
  /** Optional VNDB-inspired playthrough tags (themes, settings, tropes, general).
   *  Additive optional field so existing playthrough files parse untouched. */
  tags: z.array(z.string()).optional(),
  // Measured/estimated prompt-token ratio from the last turn, fed back into the
  // next turn's budget. Deliberately NOT snapshotted (see TurnSnapshotSchema):
  // it measures the tokenizer, not world state, so a retry must not rewind it.
  tokenCalibration: z.number().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Playthrough = z.infer<typeof PlaythroughSchema>;
export const LoadFailureSchema = z.object({
  id: z.string(),
  name: z.string(),
  reason: z.string(),
  backupPath: z.string().optional(),
});
export type LoadFailure = z.infer<typeof LoadFailureSchema>;

/** Per-card projection for the playthrough list.
 *
 *  Deliberately NOT a `Partial<Playthrough>`: the list response must never carry messages,
 *  snapshots or the catalogs (they are ~90% of a document's bytes and no card reads them), and
 *  every field a card renders belongs here so a missing one is a compile error rather than a
 *  blank card. */
/** A card's RESOLVED cover — what to render, and why that source won.
 *
 *  The stored `cover` is only ever the manual choice; the other sources are derived
 *  at read time. `source` travels on the wire so the UI can offer "Clear custom
 *  cover" for a manual one only. */
export const PlaythroughCoverViewSchema = z.object({
  source: z.enum(["manual", "latest", "cast"]),
  /** `manual` and `latest`: one content-addressed file under data/images/. */
  file: z.string().optional(),
  /** How many present cast have art, BEFORE the cap — a collage shows at most
   *  `COVER_COLLAGE_LIMIT` tiles, and the card says "+N" for the rest rather than
   *  pretending they are not there. */
  characterCount: z.number().optional(),
  /** `cast`: the present cast, in cast order, capped. The client builds each tile's
   *  URL from the character library's avatar route, which is why the id is what travels
   *  rather than a file name; `name` rides along for the tile's letter fallback, for the
   *  case where a character left the library after casting and its art 404s. */
  characters: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().default(""),
        avatarUpdatedAt: z.number().optional(),
        /** Playthrough-local portrait file ("<sha256>.<ext>") when the character has a story portrait. */
        avatarFile: z.string().optional(),
      }),
    )
    .optional(),
});
export type PlaythroughCoverView = z.infer<typeof PlaythroughCoverViewSchema>;

export const PlaythroughBranchSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  turn: z.number(),
  branchId: z.string().optional(),
  parentBranchId: z.string().optional(),
  rootPlaythroughId: z.string().optional(),
  createdFromTurn: z.number().optional(),
  isRoot: z.boolean().optional(),
  updatedAt: z.string(),
});
export type PlaythroughBranchSummary = z.infer<
  typeof PlaythroughBranchSummarySchema
>;

export const PlaythroughSummaryBaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  turn: z.number(),
  castCount: z.number(),
  /** Number of chapters in the playthrough, where the running chapter is counted as 1. */
  chapterCount: z.number().default(1),
  /** Count of media images attached across visible messages in the playthrough. */
  imageCount: z.number().default(0),
  /** Count of non-hidden messages; the card shows "No messages yet" at 0. */
  visibleMessageCount: z.number(),
  /** Last non-hidden message, truncated to 120 chars. Empty when there is none. */
  lastMessagePreview: z.string(),
  isTimelineBranch: z.boolean(),
  /** The resolved cover, or null to render the placeholder. Never null-of-error:
   *  a cover whose file is gone falls through to the next source instead. */
  cover: PlaythroughCoverViewSchema.nullable(),
  tags: z.array(z.string()).default([]),
  updatedAt: z.string(),
  /** Optional lineage & timeline family metadata (present when a playthrough belongs to a multi-branch family or is a child branch). */
  branchId: z.string().optional(),
  parentBranchId: z.string().optional(),
  rootPlaythroughId: z.string().optional(),
  parentName: z.string().optional(),
  rootName: z.string().optional(),
  createdFromTurn: z.number().optional(),
  timelineCount: z.number().optional(),
  branches: z.array(PlaythroughBranchSummarySchema).optional(),
});

export const PlaythroughSummarySchema = PlaythroughSummaryBaseSchema.extend({
  childSummaries: z.array(PlaythroughSummaryBaseSchema).optional(),
});
export type PlaythroughSummary = z.infer<typeof PlaythroughSummarySchema>;

export const PlaythroughListResponseSchema = z.object({
  playthroughs: z.array(PlaythroughSummarySchema),
  failures: z.array(LoadFailureSchema),
  /** Size of the filtered list. The pager's total: the client must not infer it from the array. */
  total: z.number(),
  /** Global tag counts across all non-branch playthroughs for the library TagSidebar. */
  tagCounts: z
    .array(z.object({ tag: z.string(), count: z.number() }))
    .optional(),
});
export type PlaythroughListResponse = z.infer<
  typeof PlaythroughListResponseSchema
>;

export const ParsedUserInputSchema = z.object({
  raw: z.string(),
  actionText: z.string(),
  spokenText: z.array(z.string()),
});
export type ParsedUserInput = z.infer<typeof ParsedUserInputSchema>;

export const InventoryPatchSchema = z.object({
  itemId: z.string(),
  quantity: z.number(),
  equippedBy: z.string().optional(),
});

export const MemoryEventDraftSchema = z.preprocess(
  (val) => {
    if (typeof val === "object" && val !== null) {
      const raw = val as Record<string, unknown>;
      const summary =
        raw.summary ?? raw.event ?? raw.description ?? raw.text ?? "";
      return {
        ...raw,
        summary: typeof summary === "string" ? summary.trim() : String(summary),
      };
    }
    return val;
  },
  z.object({
    characterInstanceId: z.string().optional(),
    type: z.preprocess(
      (v) => (typeof v === "string" && v.trim() ? v.trim() : "event"),
      z.string().default("event"),
    ),
    summary: z.string().min(1),
    importance: z.preprocess((val) => {
      if (typeof val === "number" && !isNaN(val))
        return Math.min(5, Math.max(1, Math.round(val)));
      if (typeof val === "string") {
        const parsed = parseFloat(val);
        if (!isNaN(parsed)) return Math.min(5, Math.max(1, Math.round(parsed)));
        const lower = val.toLowerCase().trim();
        if (lower === "high" || lower === "major") return 4;
        if (lower === "critical" || lower === "pivotal") return 5;
        if (lower === "medium" || lower === "moderate") return 3;
        if (lower === "low" || lower === "minor") return 2;
      }
      return 1;
    }, z.number().default(1)),
    tags: z.preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()).default([])),
  }),
);

export const WorldStateAddEntrySchema = z.preprocess(
  (val) => {
    if (typeof val === "string") {
      return val.trim();
    }
    if (typeof val === "object" && val !== null) {
      const raw = val as Record<string, unknown>;
      const name = raw.name ?? raw.title ?? raw.state ?? "";
      const description = raw.description ?? raw.desc ?? raw.summary ?? "";
      return {
        name: typeof name === "string" ? name.trim() : String(name),
        description:
          typeof description === "string"
            ? description.trim()
            : String(description),
      };
    }
    return val;
  },
  z.union([
    z.string().min(1),
    z.object({
      name: z.string().min(1),
      description: z.string().default(""),
    }),
  ]),
);

export const CharacterConditionsEntrySchema = z.preprocess(
  (val) => {
    if (typeof val === "object" && val !== null) {
      const raw = val as Record<string, unknown>;
      const characterId = raw.characterId ?? raw.id ?? raw.character;
      let conditions = raw.conditions ?? raw.condition;
      if (typeof conditions === "string") {
        conditions = [conditions.trim()];
      } else if (Array.isArray(conditions)) {
        conditions = conditions.map((c) => String(c).trim()).filter(Boolean);
      } else {
        conditions = [];
      }
      return {
        characterId:
          typeof characterId === "string" ? characterId.trim() : characterId,
        conditions,
      };
    }
    return val;
  },
  z.object({
    characterId: z.string(),
    conditions: z.array(z.string()),
  }),
);

export const CharacterFlagsEntrySchema = z.preprocess(
  (val) => {
    if (typeof val === "object" && val !== null) {
      const raw = val as Record<string, unknown>;
      const characterId = raw.characterId ?? raw.id ?? raw.character;
      let flags = raw.flags ?? raw.flag;
      if (typeof flags === "string") {
        flags = [flags.trim()];
      } else if (Array.isArray(flags)) {
        flags = flags.map((f) => String(f).trim()).filter(Boolean);
      } else {
        flags = [];
      }
      return {
        characterId:
          typeof characterId === "string" ? characterId.trim() : characterId,
        flags,
      };
    }
    return val;
  },
  z.object({
    characterId: z.string(),
    flags: z.array(z.string()),
  }),
);

export const StatePatchSchema = z.object({
  worldStateAdd: z
    .preprocess(
      (val) => (Array.isArray(val) ? val : val ? [val] : []),
      z.array(WorldStateAddEntrySchema),
    )
    .optional(),
  worldStateRemove: z
    .preprocess(
      (val) =>
        Array.isArray(val) ? val : typeof val === "string" ? [val] : [],
      z.array(z.string()),
    )
    .optional(),
  worldStateUpdate: z
    .preprocess(
      (val) =>
        Array.isArray(val) ? val : val && typeof val === "object" ? [val] : [],
      z.array(
        z.object({
          id: z.string(),
          name: z.string().optional(),
          description: z.string().optional(),
        }),
      ),
    )
    .optional(),
  // Targeted detailed-character patches (keyed by characterId)
  characterMood: z
    .preprocess(
      (val) =>
        Array.isArray(val) ? val : val && typeof val === "object" ? [val] : [],
      z.array(
        z.object({
          characterId: z.string(),
          mood: z.string(),
        }),
      ),
    )
    .optional(),
  characterSectionUpdate: z
    .array(
      z.object({
        characterId: z.string(),
        section: z.string(),
        content: z.string(),
      }),
    )
    .optional(),
  characterSectionItemAdd: z
    .array(
      z.object({
        characterId: z.string(),
        section: z.string(),
        item: z.string(),
      }),
    )
    .optional(),
  characterSectionItemRemove: z
    .array(
      z.object({
        characterId: z.string(),
        section: z.string(),
        item: z.string(),
      }),
    )
    .optional(),
  characterSectionItemReplace: z
    .array(
      z.object({
        characterId: z.string(),
        section: z.string(),
        from: z.string(),
        to: z.string(),
      }),
    )
    .optional(),
  characterSectionRemove: z
    .array(
      z.object({
        characterId: z.string(),
        section: z.string(),
      }),
    )
    .optional(),
  characterSectionRename: z
    .array(
      z.object({
        characterId: z.string(),
        from: z.string(),
        to: z.string(),
      }),
    )
    .optional(),
  characterTowardPlayer: z
    .preprocess(
      (val) =>
        Array.isArray(val) ? val : val && typeof val === "object" ? [val] : [],
      z.array(
        z.object({
          characterId: z.string(),
          towardPlayer: z.string(),
        }),
      ),
    )
    .optional(),
  characterMemory: z
    .preprocess(
      (val) =>
        Array.isArray(val) ? val : val && typeof val === "object" ? [val] : [],
      z.array(
        z.object({
          characterId: z.string(),
          memorySummary: z.string(),
        }),
      ),
    )
    .optional(),
  characterConditionsAdd: z
    .preprocess(
      (val) => (Array.isArray(val) ? val : val ? [val] : []),
      z.array(CharacterConditionsEntrySchema),
    )
    .optional(),
  characterConditionsRemove: z
    .preprocess(
      (val) => (Array.isArray(val) ? val : val ? [val] : []),
      z.array(CharacterConditionsEntrySchema),
    )
    .optional(),
  characterConditionsReplace: z
    .array(
      z.object({
        characterId: z.string(),
        from: z.string(),
        to: z.string(),
      }),
    )
    .optional(),
  characterConditionsUpdate: z
    .array(
      z.object({
        characterId: z.string(),
        from: z.string(),
        to: z.string(),
      }),
    )
    .optional(),
  characterFlagsAdd: z
    .preprocess(
      (val) => (Array.isArray(val) ? val : val ? [val] : []),
      z.array(CharacterFlagsEntrySchema),
    )
    .optional(),
  characterFlagsRemove: z
    .preprocess(
      (val) => (Array.isArray(val) ? val : val ? [val] : []),
      z.array(CharacterFlagsEntrySchema),
    )
    .optional(),
  // Scene & Character presence patches
  characterEnterScene: z
    .preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()))
    .optional(),
  characterExitScene: z
    .preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()))
    .optional(),
  characterUpdateRole: z
    .array(
      z.object({
        characterId: z.string(),
        storyRole: z.string(),
      }),
    )
    .optional(),
  characterAddSimple: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        storyRole: z.string(),
      }),
    )
    .optional(),
  characterFleshOut: z
    .object({
      characterId: z.string(),
      content: z.string().optional(),
      memorySummary: z.string().optional(),
    })
    .optional(),
  inventoryAdd: z.array(InventoryPatchSchema).optional(),
  inventoryRemove: z.array(InventoryPatchSchema).optional(),
  itemAdd: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        type: z.string(),
        description: z.string(),
        quantity: z.number().int().min(1).default(1),
        stackable: z.boolean().optional(),
      }),
    )
    .optional(),
  itemUpdate: z
    .array(
      z.object({
        itemId: z.string(),
        name: z.string().optional(),
        type: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .optional(),

  memoryEvents: z
    .preprocess(
      (val) =>
        Array.isArray(val) ? val : val && typeof val === "object" ? [val] : [],
      z.array(MemoryEventDraftSchema),
    )
    .optional(),
  // Player-specific patches
  playerConditionsAdd: z
    .preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()))
    .optional(),
  playerConditionsRemove: z
    .preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()))
    .optional(),
  playerConditionsReplace: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
      }),
    )
    .optional(),
  playerConditionsUpdate: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
      }),
    )
    .optional(),
  playerClothingAdd: z.array(ClothingItemSchema).optional(),
  playerClothingRemove: z.array(z.object({ slot: z.string() })).optional(),
  playerClothingSetState: z
    .array(z.object({ slot: z.string(), state: z.string() }))
    .optional(),
  characterClothingAdd: z
    .array(
      z.object({
        characterId: z.string(),
        items: z.array(ClothingItemSchema),
      }),
    )
    .optional(),
  characterClothingRemove: z
    .array(
      z.object({
        characterId: z.string(),
        slots: z.array(z.string()),
      }),
    )
    .optional(),
  characterClothingSetState: z
    .array(
      z.object({
        characterId: z.string(),
        items: z.array(z.object({ slot: z.string(), state: z.string() })),
      }),
    )
    .optional(),
  characterClothingSet: z
    .array(
      z.object({
        characterId: z.string(),
        items: z.array(ClothingItemSchema),
      }),
    )
    .optional(),
  playerFlagsAdd: z
    .preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()))
    .optional(),
  playerFlagsRemove: z
    .preprocess((val) => {
      if (Array.isArray(val))
        return val.map((v) => String(v).trim()).filter(Boolean);
      if (typeof val === "string" && val.trim()) return [val.trim()];
      return [];
    }, z.array(z.string()))
    .optional(),
});
export type StatePatch = z.infer<typeof StatePatchSchema>;

export const AssistantTurnSchema = z.object({
  narrative: z.string(),
  choices: z.array(z.string()).optional(),
  statePatch: StatePatchSchema.optional(),
});
export type AssistantTurn = z.infer<typeof AssistantTurnSchema>;

export const ScenarioPreferencesSchema = z.object({
  name: z.string().min(1).default("New Adventure"),
  setting: z.string().optional(),
  cast: z
    .array(
      z.object({
        name: z.string(),
        summary: z.string().optional(),
      }),
    )
    .optional(),
  allowAdditionalCharacters: z.boolean().default(true),
  generateOpeningChoices: z.boolean().optional(),
});
export type ScenarioPreferences = z.infer<typeof ScenarioPreferencesSchema>;

export const ScenarioSeedCharacterSchema = z.object({
  name: z.string(),
  content: z.string(),
});

export const ScenarioSeedItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  description: z.string(),
  quantity: z.number().int().min(1).default(1),
});

export const ScenarioSeedSchema = z.object({
  character: ScenarioSeedCharacterSchema.optional().default({
    name: "",
    content: "",
  }),
  startingWorldState: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
      }),
    )
    .default([]),
  items: z.array(ScenarioSeedItemSchema),
  additionalCharacters: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        storyRole: z.string().optional(),
      }),
    )
    .default([]),
  openingText: z.string().optional(),
  choices: z.array(z.string()).optional(),
});
export type ScenarioSeed = z.infer<typeof ScenarioSeedSchema>;
