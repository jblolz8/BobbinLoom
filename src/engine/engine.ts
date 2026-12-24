export {
  parseUserInput,
  instantiateTemplate,
  createInitialPlaythrough,
  createPlaythroughFromSeed,
  createBlankPlaythrough,
  applyCardGreetingToPlaythrough,
  stripSnapshotEmbeddings,
  takeTurnSnapshot,
  restoreSnapshotState,
  ensureMessageTurns,
  buildMockAssistantTurn,
} from "./playthroughFactory";

export type {
  CardGreetingOption,
  ScenarioGreetingSource,
} from "./playthroughFactory";

export { applyStatePatch } from "./stateMutations";

export type { ApplyPatchResult, ApplyStatePatchOptions } from "./stateMutations";

export {
  isHeadAssistantMessage,
  captureRetroactiveSwipeCandidate,
  applyHeadSwipe,
  commitHeadSwipeState,
  syncHeadSwipeActiveMessage,
  removeImageFromHeadSwipeCandidates,
  hasNonActiveSwipeImages,
} from "./headSwipes";

export type { ApplyHeadSwipeResult } from "./headSwipes";

export {
  DEFAULT_CHARACTER_FORMAT,
  NSFW_CHARACTER_FORMAT,
  resolveCharacterFormat,
  formatSections,
  normalizedFormatSectionNames,
  normalizedContentSectionNames,
  buildFormatExample,
  buildFormatRules,
  ensureAllSections,
  missingFormatSections,
  isFormatAligned,
} from "./characterFormat";

export {
  COMPRESSED_EVENT_CAP,
  MEMORY_ROTATION_THRESHOLD,
  MILESTONE_IMPORTANCE_FLOOR,
  PINNED_EVENT_SCORE_BONUS,
  buildMemoryQueryText,
  getAllMemoryEvents,
  cosineSimilarity,
  retrieveMemoriesVector,
  retrieveMemories,
  rotateMemoryEvents,
  scanLorebooks,
  updateTimingStates,
  DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH,
  MAX_LOREBOOK_RECURSION_DEPTH,
  collectLorebookEntries,
  compileLorebookRegexKey,
  makeLorebookTimingKey,
  pruneLorebookTimingStates,
  toActivatedLorebookEntryInfo,
  updateLorebookTimingRecord,
  validateLorebookRegexKey,
} from "./contextBudgeting";

export {
  findMemoryEventById,
  addMemoryEvent,
  updateMemoryEvent,
  deleteMemoryEvent,
  applyMemoryEmbeddings,
} from "./memoryEvents";

export type {
  CreateMemoryEventInput,
  UpdateMemoryEventPatch,
  MemoryEmbeddingUpdate,
} from "./memoryEvents";

export type {
  ActivatedEntry,
  CollectedLorebookEntry,
  LorebookActivationSource,
  LorebookInput,
  LorebookScanOptions,
  TimingStateLookup,
} from "./contextBudgeting";

export {
  VERBATIM_CHAPTER_LIMIT,
  COMPACT_TRIGGER_COUNT,
  IMPORTANCE_FLOOR,
  compareChaptersChronologically,
  reconcileChaptersAfterTruncation,
  findPreviousChapterForOpening,
  metaSummaryIsStale,
  pendingCompactionChapters,
} from "./chapterLifecycle";

export {
  resolveTimelineLineage,
  buildTimelineGraphNodes,
} from "./timelineLineage";

export type {
  TimelineGraphNode,
  TimelineLineageMap,
} from "./timelineLineage";

export { repairMemoryEventTurns } from "./memoryEventRepairs";

export {
  remapPlaythroughIdentity,
  remapPlaythroughImageRefs,
} from "./playthroughIdentity";

export type { RemapPlaythroughIdentityOptions } from "./playthroughIdentity";

export {
  normalizeStringList,
  normalizeIdList,
  convertCharacterBookToLorebook,
  convertLorebooksToCharacterBook,
  collectCharacterGreetings,
  expandCharacterGreetings,
  clampGreetingIndex,
  buildCardGreetingOpening,
  buildCcv2CardPayload,
} from "./ccv2Interop";

export type {
  RawCharacterBook,
  RawCharacterBookEntry,
  Ccv2CardV2Payload,
} from "./ccv2Interop";
