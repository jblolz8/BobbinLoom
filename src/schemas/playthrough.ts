import { z } from "zod";
import {
  ActivatedLorebookEntryInfoSchema,
  AuthorNoteSchema,
  EntryTimingStateSchema,
  InventoryRefSchema,
  ItemSchema,
  WorldStateEntrySchema,
} from "./common";
import {
  CharacterInstanceSchema,
  CharacterTemplateSchema,
  PlayerCharacterSchema,
} from "./characters";
import {
  CharacterFormatSchema,
  ImageApiStyleSchema,
  ImageGenerationSettingsSchema,
  ImageInstructionModeSchema,
} from "./settings";
import { StatePatchSchema } from "./turn";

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
  /** Compact lorebook activation diagnostics recorded for this turn (omitted when empty). */
  lorebookActivations: z.array(ActivatedLorebookEntryInfoSchema).optional(),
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
    .record(z.string(), EntryTimingStateSchema)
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

/** Pinned deterministic IDs & timestamps captured when a swipe candidate's
 *  `resolvedStatePatch` ran so replaying `< 1 / N >` never mints fresh IDs (ADR-0002). */
export const SwipeDeterministicIdsSchema = z.object({
  worldStateIds: z.array(z.string()).optional(),
  simpleCharacterIds: z.array(z.string()).optional(),
  simpleCharacterTimestamps: z.array(z.string()).optional(),
  updatedAt: z.string().optional(),
});
export type SwipeDeterministicIds = z.infer<typeof SwipeDeterministicIdsSchema>;

/** Sparse state delta used ONLY when retroactively capturing a pre-Phase-9 head
 *  message whose original `statePatch` was never stored. Never clones unchanged
 *  world state, characters, templates, or historical memory events (ADR-0002). */
export const SwipeStateDeltaSchema = z.object({
  worldStateAdded: z.array(WorldStateEntrySchema).optional(),
  worldStateUpdated: z.array(WorldStateEntrySchema).optional(),
  worldStateRemovedIds: z.array(z.string()).optional(),
  playerCharacter: PlayerCharacterSchema.optional(),
  activeCharacters: z.array(z.string()).optional(),
  charactersAdded: z.array(CharacterInstanceSchema).optional(),
  charactersUpdated: z.array(CharacterInstanceSchema).optional(),
  charactersRemovedIds: z.array(z.string()).optional(),
  characterTemplatesAdded: z.array(CharacterTemplateSchema).optional(),
  characterTemplatesUpdated: z.array(CharacterTemplateSchema).optional(),
  characterTemplatesRemovedIds: z.array(z.string()).optional(),
  inventory: z.array(InventoryRefSchema).optional(),
  itemCatalogAdded: z.array(ItemSchema).optional(),
  itemCatalogUpdated: z.array(ItemSchema).optional(),
  itemCatalogRemovedIds: z.array(z.string()).optional(),
});
export type SwipeStateDelta = z.infer<typeof SwipeStateDeltaSchema>;

/** One lightweight deterministic head-turn swipe candidate (ADR-0002).
 *  Re-applied onto the single pre-head `TurnSnapshot` when cycling `< 1 / N >`. */
export const SwipeCandidateSchema = z.object({
  message: ChatMessageSchema,
  choices: z.array(z.string()).optional(),
  resolvedStatePatch: StatePatchSchema.optional(),
  deterministicIds: SwipeDeterministicIdsSchema.optional(),
  newEventArtifacts: z.array(MemoryEventSchema).optional(),
  nextLorebookTimingStates: z
    .record(z.string(), EntryTimingStateSchema)
    .optional(),
  clearLorebookTimingStates: z.boolean().optional(),
  retroactiveDelta: SwipeStateDeltaSchema.optional(),
  characterFormat: CharacterFormatSchema.optional(),
  turn: z.number().optional(),
  metadata: z
    .object({
      applied: z.array(z.string()).optional(),
      rejected: z.array(z.string()).optional(),
      warnings: z.array(z.string()).optional(),
      rawInput: z.string().optional(),
      rawOutput: z.string().optional(),
    })
    .optional(),
});
export type SwipeCandidate = z.infer<typeof SwipeCandidateSchema>;

/** Head-turn swipe state anchored to the latest assistant message (ADR-0002).
 *  Optional with no `.default()` so pre-Phase-9 playthroughs parse untouched. */
export const HeadSwipeStateSchema = z.object({
  messageId: z.string(),
  activeIndex: z.number().int().min(0),
  candidates: z.array(SwipeCandidateSchema).min(1),
});
export type HeadSwipeState = z.infer<typeof HeadSwipeStateSchema>;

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
    .record(z.string(), EntryTimingStateSchema)
    .optional(),
  chapters: z.array(ChapterSchema).default([]),
  storyMetaSummaries: z.array(ChapterMetaSummarySchema).default([]),
  currentChapterStartedAtTurn: z.number().default(1),
  // Creation-time metadata (for "Start New with same Scenario")
  /** Live-linked Scenario Card ID (ADR-0004). Deliberately outside `TurnSnapshotSchema`
   *  so Retry, Truncate, and Revert preserve it without snapshot bloat. */
  scenarioId: z.string().optional(),
  scenarioDescription: z.string().optional(),
  /** Optional per-playthrough Author's Note spliced at `depth` in chat history.
   *  Deliberately outside `TurnSnapshotSchema` so Retry/Revert never rewinds
   *  player-authored steering notes. Optional with no `.default()`. */
  authorNote: AuthorNoteSchema.optional(),
  /** Optional per-playthrough text provider connection override (ADR-0003).
   *  `null` / `undefined` = follow global active text connection.
   *  Deliberately outside `TurnSnapshotSchema` so Retry/Revert/Swipe never rewind it. */
  textProviderId: z.string().nullable().optional(),
  /** Optional per-playthrough saved Prompt Preset override (ADR-0003).
   *  `null` / `undefined` = follow live global Working Prompt Config.
   *  Deliberately outside `TurnSnapshotSchema` so Retry/Revert/Swipe never rewind it. */
  presetId: z.string().nullable().optional(),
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
  /** Provider + model key (`${providerId}::${model}`) that produced `tokenCalibration`.
   *  Deliberately outside `TurnSnapshotSchema` so retries never rewind it; ignored on
   *  mismatch so provider/model switches never leak a stale tokenizer ratio. */
  tokenCalibrationKey: z.string().optional(),
  /** Lightweight deterministic head-turn swipe candidates anchored to the latest
   *  assistant message (ADR-0002). Optional with no `.default()` so pre-Phase-9
   *  playthroughs and typed literals parse untouched. */
  headSwipeState: HeadSwipeStateSchema.optional(),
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
  source: z.enum(["manual", "latest", "scenario", "cast"]),
  /** `manual` and `latest`: one content-addressed file under data/images/. */
  file: z.string().optional(),
  /** `scenario`: the live-linked Scenario Card whose cover art renders solo (Priority #3, ADR-0004). */
  scenario: z
    .object({
      id: z.string(),
      name: z.string().default(""),
      avatarUpdatedAt: z.number().optional(),
    })
    .optional(),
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

export const InventoryActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    name: z.string().trim().min(1, "Item name cannot be empty").max(120),
    type: z.string().max(60).optional(),
    description: z.string().max(500).optional(),
    stackable: z.boolean().optional(),
    quantity: z.number().int().min(1).max(999999).optional(),
  }),
  z.object({
    action: z.literal("edit"),
    itemId: z.string().min(1),
    quantity: z.number().int().min(1).max(999999).optional(),
    name: z
      .string()
      .trim()
      .min(1, "Item name cannot be empty")
      .max(120)
      .optional(),
    type: z.string().max(60).optional(),
    description: z.string().max(500).optional(),
    stackable: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("remove"),
    itemId: z.string().min(1),
  }),
]);
export type InventoryActionInput = z.infer<typeof InventoryActionSchema>;
