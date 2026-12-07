import { z } from "zod";
import { TEXT_PROVIDER_SOURCE_IDS } from "./textProviderSources";
import {
  DEFAULT_IMAGE_PROMPT_INSTRUCTION,
  IMAGE_HISTORY_MESSAGES,
  IMAGE_HISTORY_MESSAGES_MAX,
  IMAGE_PROMPT_CHARACTER_LIMIT,
} from "./imagePromptDefaults";
import {
  ExportFormatSchema,
  PromptEntryRoleSchema,
  RegexScriptSchema,
} from "./common";
import {
  WORKSPACE_WIDTH_DEFAULT,
  WORKSPACE_WIDTH_MAX,
  WORKSPACE_WIDTH_MIN,
} from "./workspaceWidthDefaults";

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

export const TextProviderSourceSchema = z.enum(TEXT_PROVIDER_SOURCE_IDS);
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
} from "./textProviderSources";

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
  tagOverrides: z.record(z.string(), z.string()).default({}),
});
export type TagTaxonomyConfig = z.infer<typeof TagTaxonomyConfigSchema>;

export const AvatarShapeSchema = z.enum(["square", "rounded", "circle"]);

/** The shape of every cover frame on the playthrough shelf. A display preference, chosen to
 *  suit the images a story actually produced: generated renders are usually square while
 *  character art is portrait, so the frame follows whichever the user is looking at. */
export const CoverAspectSchema = z.enum(["portrait", "square", "landscape"]);
export type CoverAspect = z.infer<typeof CoverAspectSchema>;
export type AvatarShape = z.infer<typeof AvatarShapeSchema>;

export {
  WORKSPACE_WIDTH_DEFAULT,
  WORKSPACE_WIDTH_MAX,
  WORKSPACE_WIDTH_MIN,
};
export const WorkspaceWidthPercentSchema = z
  .number()
  .int()
  .min(WORKSPACE_WIDTH_MIN)
  .max(WORKSPACE_WIDTH_MAX);

export const ThemeModeSchema = z.enum(["dark", "light", "system"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const CustomThemeColorsSchema = z.record(z.string(), z.string());
export type CustomThemeColors = z.infer<typeof CustomThemeColorsSchema>;

export const MODULE_CONTEXTS = ["turn"] as const;
export type ModuleContext = (typeof MODULE_CONTEXTS)[number];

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

/** Prompt modules for a preset's unified turn timeline.
 *  Legacy flat arrays are normalized into `{ turn }` and partial records
 *  default `turn` to `[]`. */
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
