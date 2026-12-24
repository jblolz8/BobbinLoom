import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  applyHeadSwipe,
  applyStatePatch,
  buildMemoryQueryText,
  captureRetroactiveSwipeCandidate,
  commitHeadSwipeState,
  getAllMemoryEvents,
  hasNonActiveSwipeImages,
  isHeadAssistantMessage,
  parseUserInput,
  pruneLorebookTimingStates,
  reconcileChaptersAfterTruncation,
  restoreSnapshotState,
  rotateMemoryEvents,
  syncHeadSwipeActiveMessage,
  takeTurnSnapshot,
} from "../engine/engine";
import {
  planDeletion,
  planRevert,
  retryAnchorMessageId,
  type RevertAnchor,
} from "../engine/chapterRevert";
import type {
  ActivatedLorebookEntryInfo,
  ChatMessage,
  LorebookFile,
  MemoryEvent,
  Playthrough,
  PromptConfig,
  RegexScript,
  ScenarioCard,
  ScenarioSeed,
  StatePatch,
  SwipeCandidate,
  TextJsonMode,
  TokenBreakdown,
  TokenUsage,
  TurnSnapshot,
} from "../schemas";
export type { TokenBreakdown, TokenUsage };
import type {
  EmbeddingProvider,
  MeasuredUsage,
  PromptBudgetMeta,
  PromptUsage,
  PromptUsageBreakdown,
  TurnProvider,
  TurnStreamEvent,
} from "./provider";
import {
  getLorebook,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  mutatePlaythroughAsync,
  resolvePlaythroughScenarioText,
  updatePlaythroughRecord,
} from "./store";
import { buildFleshOutStoryContext } from "./stateActions";
import {
  ensureAllSections,
  normalizedContentSectionNames,
} from "../engine/characterFormat";
import { seedMemorySummary } from "../engine/characterSections";
import { sweepOrphansInDataDir } from "./imageStore";
import {
  assembleTurnPrompt,
  clampCalibration,
  resolveEffectiveCalibration,
} from "./provider/promptBuilder";

/** Single server builder for `TokenUsage`, used by `executeTurn`, `GET /context-usage`,
 *  and `POST /close-chapter` so overflow counts and cast presence stay uniform. */
export function buildTokenUsage(
  promptUsage: PromptUsage,
  contextWindow: number,
  playthrough: Pick<Playthrough, "characters" | "activeCharacters">,
  measuredUsage?: MeasuredUsage,
  budgetMeta?: PromptBudgetMeta,
): TokenUsage {
  const present = playthrough.characters.filter((c) =>
    playthrough.activeCharacters.includes(c.id),
  ).length;
  const absent = playthrough.characters.length - present;
  return {
    estimated: promptUsage.estimated,
    contextWindow,
    breakdown: promptUsage.breakdown,
    castPresence: { present, absent },
    ...(measuredUsage ? { measured: measuredUsage } : {}),
    ...(promptUsage.droppedHistoryChars && promptUsage.droppedHistoryChars > 0
      ? { droppedHistoryChars: promptUsage.droppedHistoryChars }
      : {}),
    ...(promptUsage.droppedHistoryMessages &&
    promptUsage.droppedHistoryMessages > 0
      ? { droppedHistoryMessages: promptUsage.droppedHistoryMessages }
      : {}),
    ...(promptUsage.activatedLorebookEntries &&
    promptUsage.activatedLorebookEntries.length > 0
      ? { activatedLorebookEntries: promptUsage.activatedLorebookEntries }
      : {}),
    ...(budgetMeta !== undefined
      ? {
          reserveOutputTokens: budgetMeta.reserveOutputTokens,
          calibration: budgetMeta.calibration,
          ...(budgetMeta.droppedHistoryTokens > 0
            ? { droppedHistoryTokens: budgetMeta.droppedHistoryTokens }
            : {}),
        }
      : {}),
  };
}

export type TurnExecution = {
  state: Playthrough;
  narrative: string;
  choices?: string[];
  applied: string[];
  rejected: string[];
  warnings: string[];
  tokenUsage: TokenUsage;
  durationMs?: number;
  model?: string;
  /** Raw request body sent to the provider — for the Debug → Input tab. */
  rawInput?: string;
  /** Raw response body from the provider — for the Debug → Output tab. */
  rawOutput?: string;
  /** OpenAI finish_reason ("stop", "length", …) — surfaces truncation diagnostics. */
  finishReason?: string | null;
  /** Lightweight deterministic swipe bundle for this turn (ADR-0002). */
  swipeCandidate?: SwipeCandidate;
};

export type RetryMode = "swipe" | "replace";

export type RetryAssistantTurnOptions = {
  mode?: RetryMode;
  onStreamEvent?: (event: TurnStreamEvent) => void;
  reserveOutputTokens?: number;
  jsonMode?: TextJsonMode;
  calibrationKey?: string;
  /** Injectable scenario lookup for fallback prompt metering & inline character flesh-out. */
  getScenario?: (id: string) => ScenarioCard | null;
  /** Optional preloaded playthrough + validated target (used by `/retry/stream`
   *  after pre-hijack validation to avoid a redundant synchronous disk read). */
  preloaded?: {
    playthrough: Playthrough;
    validated: ValidatedRetryTarget;
  };
};

export type SelectSwipeOutcome =
  | { ok: true; state: Playthrough; choices?: string[] }
  | ActionFailure;

export type ActionFailure = {
  ok: false;
  status: number;
  error: string;
};

export type RetryOutcome = (TurnExecution & { ok: true }) | ActionFailure;
export type EditOutcome = { ok: true; state: Playthrough } | ActionFailure;
export type InsertManualMessageOutcome =
  | { ok: true; state: Playthrough; message: ChatMessage }
  | ActionFailure;

/** Optional flags that change how executeTurn appends messages. */
export type TurnOptions = {
  characterProvider?: TurnProvider;
  contextWindow?: number;
  /** Hide the synthetic user message (used by chapter-opening turns, where
   *  the "instruction" should not appear in the chat). The hidden message is
   *  still recorded so retryAssistantTurn can find a preceding user message
   *  and its snapshot. */
  hideUserMessage?: boolean;
  /** Mark the assistant message as the opening of a new chapter. Drives the
   *  "Re-summarize previous chapter" action in the chat UI. */
  chapterOpening?: boolean;
  /** When false, strips any AI-invented `charactersAdded` from the turn's statePatch. */
  allowAdditionalCharacters?: boolean;
  /** External abort signal (e.g. client disconnect) — forwarded to the
   *  provider so in-flight model calls stop and nothing is persisted. */
  signal?: AbortSignal;
  /** Injectable lorebook lookup for headless tests (defaults to disk `getLorebook`). */
  getLorebook?: (id: string) => LorebookFile | null;
  /** Injectable scenario lookup for fallback prompt assembly & inline character flesh-out. */
  getScenario?: (id: string) => ScenarioCard | null;
  /** Global Regex Scripts (stored in AppSettings) applied on Prompt-Only fallback metering. */
  globalRegexScripts?: RegexScript[];
  /** Explicit embeddings provider seam (`null`/absent = Disabled — Keyword Only).
   *  When set, `executeTurn` computes the pre-turn query embedding and embeds
   *  newly created memory events using this provider instead of probing the chat model. */
  embeddingProvider?: EmbeddingProvider | null;
  /** Optional incremental stream callback (`thinking` / `narrative` deltas) forwarded
   *  to `provider.generateTurn` during SSE streaming turns. */
  onStreamEvent?: (event: TurnStreamEvent) => void;
  /** When true, builds and returns a lightweight deterministic `swipeCandidate`
   *  bundle on `TurnExecution` (used by head-turn swipe generation). */
  captureSwipeCandidate?: boolean;
  /** Transient one-shot `[OOC]` director note injected for this turn's prompt
   *  only — NEVER persisted into messages, snapshots, or story export. */
  oocDirective?: string;
  /** Active connection's `maxTokens` reserve & `jsonMode` for fallback assembly parity. */
  reserveOutputTokens?: number;
  jsonMode?: TextJsonMode;
  /** Provider + model identity key (`${providerId}::${model}`) for `tokenCalibrationKey`. */
  calibrationKey?: string;
  /** Skip updating `tokenCalibration` (e.g. chapter-override opening turn using a non-story provider). */
  skipCalibrationUpdate?: boolean;
};

function memoryEventsEqual(a: MemoryEvent, b: MemoryEvent): boolean {
  if (
    a.id !== b.id ||
    a.playthroughId !== b.playthroughId ||
    a.branchId !== b.branchId ||
    a.characterInstanceId !== b.characterInstanceId ||
    a.turn !== b.turn ||
    a.type !== b.type ||
    a.summary !== b.summary ||
    a.importance !== b.importance ||
    a.chapterId !== b.chapterId ||
    a.embeddingModel !== b.embeddingModel ||
    a.pinned !== b.pinned ||
    a.turnCurated !== b.turnCurated ||
    a.createdAt !== b.createdAt
  ) {
    return false;
  }
  if (a.tags.length !== b.tags.length) return false;
  for (let i = 0; i < a.tags.length; i++) {
    if (a.tags[i] !== b.tags[i]) return false;
  }
  const aEmb = a.embedding;
  const bEmb = b.embedding;
  if (aEmb === bEmb) return true;
  if (!aEmb || !bEmb || aEmb.length !== bEmb.length) return false;
  for (let i = 0; i < aEmb.length; i++) {
    if (aEmb[i] !== bEmb[i]) return false;
  }
  return true;
}

/** If background character portrait generation, Live Journal Context edits
 *  (`scenarioDescription`, `authorNote`, `lorebookIds`), or Event Log
 *  CRUD/backfill saved to disk while an LLM turn was in flight, merge those
 *  concurrent changes into `nextState` before writing so neither operation
 *  clobbers the other. */
export function mergeConcurrentPlaythroughEdits(
  onDisk: Playthrough,
  nextState: Playthrough,
  baseline?: Playthrough,
): void {
  const baseCharMap = baseline
    ? new Map(baseline.characters.map((c) => [c.id, c]))
    : null;

  for (const nextChar of nextState.characters) {
    const diskChar = onDisk.characters.find((c) => c.id === nextChar.id);
    if (!diskChar) continue;

    if (baseCharMap) {
      const baseChar = baseCharMap.get(nextChar.id);
      if (!baseChar) continue;

      const baseFiles = new Set((baseChar.avatars ?? []).map((a) => a.file));
      const diskFiles = new Set((diskChar.avatars ?? []).map((a) => a.file));
      const nextFiles = new Set((nextChar.avatars ?? []).map((a) => a.file));

      // Only apply portrait additions/deletions that happened concurrently on disk vs baseline
      // (avoids resurrecting portraits rewound by retryAssistantTurn or deleted mid-turn).
      const addedOnDisk = (diskChar.avatars ?? []).filter(
        (a) => !baseFiles.has(a.file) && !nextFiles.has(a.file),
      );
      const deletedOnDisk = new Set<string>();
      for (const file of baseFiles) {
        if (!diskFiles.has(file)) deletedOnDisk.add(file);
      }

      const avatarFileChangedOnDisk =
        diskChar.avatarFile !== baseChar.avatarFile;

      if (
        addedOnDisk.length === 0 &&
        deletedOnDisk.size === 0 &&
        !avatarFileChangedOnDisk
      ) {
        continue;
      }

      const surviving = (nextChar.avatars ?? []).filter(
        (a) => !deletedOnDisk.has(a.file),
      );
      const mergedAvatars = [...surviving, ...addedOnDisk];
      if (mergedAvatars.length > 0) {
        nextChar.avatars = mergedAvatars;
      } else {
        delete nextChar.avatars;
      }

      if (avatarFileChangedOnDisk) {
        if (diskChar.avatarFile) {
          nextChar.avatarFile = diskChar.avatarFile;
        } else {
          delete nextChar.avatarFile;
        }
      } else if (
        nextChar.avatarFile &&
        deletedOnDisk.has(nextChar.avatarFile)
      ) {
        const fallback = mergedAvatars[mergedAvatars.length - 1]?.file;
        if (fallback) nextChar.avatarFile = fallback;
        else delete nextChar.avatarFile;
      }

      const minTurn =
        addedOnDisk.length > 0
          ? Math.min(...addedOnDisk.map((a) => a.turn ?? nextState.turn))
          : nextState.turn;

      if (nextState.snapshots) {
        for (const snap of Object.values(nextState.snapshots)) {
          if (snap.turn >= minTurn) {
            const snapChar = snap.characters.find((c) => c.id === nextChar.id);
            if (snapChar) {
              if (nextChar.avatarFile) snapChar.avatarFile = nextChar.avatarFile;
              else delete snapChar.avatarFile;
              if (nextChar.avatars && nextChar.avatars.length > 0) {
                snapChar.avatars = structuredClone(nextChar.avatars);
              } else {
                delete snapChar.avatars;
              }
            }
          }
        }
      }
      continue;
    }

    // Fallback when no baseline is provided (legacy callers): additive portrait merge.
    if (!diskChar.avatarFile && !(diskChar.avatars && diskChar.avatars.length)) {
      continue;
    }
    const nextFiles = new Set((nextChar.avatars ?? []).map((a) => a.file));
    const addedFromDisk = (diskChar.avatars ?? []).filter(
      (a) => !nextFiles.has(a.file),
    );

    if (
      addedFromDisk.length === 0 &&
      diskChar.avatarFile === nextChar.avatarFile
    ) {
      continue;
    }

    const mergedAvatars = [...(nextChar.avatars ?? []), ...addedFromDisk];
    if (mergedAvatars.length > 0) {
      nextChar.avatars = mergedAvatars;
    }
    if (diskChar.avatarFile) {
      nextChar.avatarFile = diskChar.avatarFile;
    }

    const minTurn =
      addedFromDisk.length > 0
        ? Math.min(...addedFromDisk.map((a) => a.turn ?? nextState.turn))
        : nextState.turn;

    if (nextState.snapshots) {
      for (const snap of Object.values(nextState.snapshots)) {
        if (snap.turn >= minTurn) {
          const snapChar = snap.characters.find((c) => c.id === nextChar.id);
          if (snapChar) {
            if (nextChar.avatarFile) snapChar.avatarFile = nextChar.avatarFile;
            if (nextChar.avatars && nextChar.avatars.length > 0) {
              snapChar.avatars = structuredClone(nextChar.avatars);
            }
          }
        }
      }
    }
  }

  if (!baseline) return;

  // ── Merge concurrent Live Journal Context edits ──
  if ((onDisk.scenarioId ?? null) !== (baseline.scenarioId ?? null)) {
    if (onDisk.scenarioId !== undefined) {
      nextState.scenarioId = onDisk.scenarioId;
    } else {
      delete nextState.scenarioId;
    }
  }

  if (onDisk.scenarioDescription !== baseline.scenarioDescription) {
    if (onDisk.scenarioDescription !== undefined) {
      nextState.scenarioDescription = onDisk.scenarioDescription;
    } else {
      delete nextState.scenarioDescription;
    }
  }

  if (
    JSON.stringify(onDisk.authorNote ?? null) !==
    JSON.stringify(baseline.authorNote ?? null)
  ) {
    if (onDisk.authorNote !== undefined) {
      nextState.authorNote = structuredClone(onDisk.authorNote);
    } else {
      delete nextState.authorNote;
    }
  }

  if ((onDisk.textProviderId ?? null) !== (baseline.textProviderId ?? null)) {
    if (onDisk.textProviderId !== undefined) {
      nextState.textProviderId = onDisk.textProviderId;
    } else {
      delete nextState.textProviderId;
    }
    delete nextState.tokenCalibration;
    delete nextState.tokenCalibrationKey;
  }

  if ((onDisk.presetId ?? null) !== (baseline.presetId ?? null)) {
    if (onDisk.presetId !== undefined) {
      nextState.presetId = onDisk.presetId;
    } else {
      delete nextState.presetId;
    }
  }

  if (
    JSON.stringify(onDisk.lorebookIds ?? []) !==
    JSON.stringify(baseline.lorebookIds ?? [])
  ) {
    nextState.lorebookIds = [...(onDisk.lorebookIds ?? [])];
    if (nextState.lorebookTimingStates) {
      const pruned = pruneLorebookTimingStates(
        nextState.lorebookTimingStates,
        nextState.lorebookIds,
      );
      if (Object.keys(pruned).length > 0) {
        nextState.lorebookTimingStates = pruned;
      } else {
        delete nextState.lorebookTimingStates;
      }
    }
  }

  // ── Merge concurrent Event Log additions, edits, deletions & backfilled embeddings ──
  const baselineEvents = new Map(
    getAllMemoryEvents(baseline).map((e) => [e.id, e]),
  );
  const diskEvents = new Map(getAllMemoryEvents(onDisk).map((e) => [e.id, e]));
  const nextIds = new Set(getAllMemoryEvents(nextState).map((e) => e.id));

  // 1) Concurrent deletions (present in baseline, gone on disk)
  const deletedIds = new Set<string>();
  for (const id of baselineEvents.keys()) {
    if (!diskEvents.has(id)) {
      deletedIds.add(id);
    }
  }
  if (deletedIds.size > 0) {
    nextState.memoryEvents = nextState.memoryEvents.filter(
      (e) => !deletedIds.has(e.id),
    );
    if (nextState.memoryLayers) {
      nextState.memoryLayers.compressed =
        nextState.memoryLayers.compressed.filter((e) => !deletedIds.has(e.id));
      nextState.memoryLayers.recent = nextState.memoryLayers.recent.filter(
        (e) => !deletedIds.has(e.id),
      );
    }
    for (const ch of nextState.chapters ?? []) {
      ch.memoryEventIds = ch.memoryEventIds.filter((id) => !deletedIds.has(id));
    }
  }

  // 2) Concurrent edits / pin toggles / backfilled embeddings on pre-existing events
  const editedEvents = new Map<string, (typeof onDisk.memoryEvents)[number]>();
  for (const [id, diskEv] of diskEvents) {
    const baseEv = baselineEvents.get(id);
    if (baseEv && !memoryEventsEqual(diskEv, baseEv)) {
      editedEvents.set(id, diskEv);
    }
  }
  if (editedEvents.size > 0) {
    const applyEdited = (layer: typeof nextState.memoryEvents | undefined) => {
      if (!layer) return;
      for (let i = 0; i < layer.length; i++) {
        const replacement = editedEvents.get(layer[i].id);
        if (replacement) {
          const baseEv = baselineEvents.get(layer[i].id);
          const cloned = structuredClone(replacement);
          if (
            layer[i].chapterId &&
            !baseEv?.chapterId &&
            !replacement.chapterId
          ) {
            cloned.chapterId = layer[i].chapterId;
          }
          layer[i] = cloned;
        }
      }
    };
    applyEdited(nextState.memoryEvents);
    applyEdited(nextState.memoryLayers?.compressed);
    applyEdited(nextState.memoryLayers?.recent);
  }

  // 3) Concurrent additions (present on disk, absent in baseline & nextState)
  for (const [id, diskEv] of diskEvents) {
    if (!baselineEvents.has(id) && !nextIds.has(id)) {
      nextState.memoryEvents.push(structuredClone(diskEv));
      if (diskEv.chapterId) {
        const ch = (nextState.chapters ?? []).find(
          (c) => c.id === diskEv.chapterId,
        );
        if (ch && !ch.memoryEventIds.includes(id)) {
          ch.memoryEventIds.push(id);
        }
      }
    }
  }

  // ── Merge concurrent non-conflicting metadata, gallery, draft & message image attachments ──
  if (onDisk.name !== baseline.name) {
    nextState.name = onDisk.name;
  }

  if (
    JSON.stringify(onDisk.cover ?? null) !==
    JSON.stringify(baseline.cover ?? null)
  ) {
    if (onDisk.cover !== undefined) {
      nextState.cover = structuredClone(onDisk.cover);
    } else {
      delete nextState.cover;
    }
  }

  if (
    JSON.stringify(onDisk.tags ?? []) !== JSON.stringify(baseline.tags ?? [])
  ) {
    if (onDisk.tags !== undefined) {
      nextState.tags = [...onDisk.tags];
    } else {
      delete nextState.tags;
    }
  }

  if (
    JSON.stringify(onDisk.galleryImages ?? []) !==
    JSON.stringify(baseline.galleryImages ?? [])
  ) {
    if (onDisk.galleryImages !== undefined) {
      nextState.galleryImages = structuredClone(onDisk.galleryImages);
    } else {
      delete nextState.galleryImages;
    }
  }

  if (
    onDisk.draft !== baseline.draft ||
    onDisk.draftUpdatedAt !== baseline.draftUpdatedAt
  ) {
    if (onDisk.draft !== undefined) {
      nextState.draft = onDisk.draft;
    } else {
      delete nextState.draft;
    }
    if (onDisk.draftUpdatedAt !== undefined) {
      nextState.draftUpdatedAt = onDisk.draftUpdatedAt;
    } else {
      delete nextState.draftUpdatedAt;
    }
  }

  const baseMsgMap = new Map(baseline.messages.map((m) => [m.id, m]));
  const diskMsgMap = new Map(onDisk.messages.map((m) => [m.id, m]));
  const swipedHeadId = nextState.headSwipeState?.messageId;
  for (const nextMsg of nextState.messages) {
    // Never graft concurrent edits/images from the previous take onto a newly
    // generated swipe candidate sharing the anchored head message slot.
    if (swipedHeadId && nextMsg.id === swipedHeadId) continue;
    const baseMsg = baseMsgMap.get(nextMsg.id);
    const diskMsg = diskMsgMap.get(nextMsg.id);
    if (!baseMsg || !diskMsg) continue;
    if (
      (diskMsg.content !== baseMsg.content ||
        diskMsg.editedAt !== baseMsg.editedAt) &&
      nextMsg.content === baseMsg.content &&
      nextMsg.editedAt === baseMsg.editedAt
    ) {
      nextMsg.content = diskMsg.content;
      if (diskMsg.editedAt !== undefined) {
        nextMsg.editedAt = diskMsg.editedAt;
      } else {
        delete nextMsg.editedAt;
      }
    }
    if (
      (diskMsg.images?.length || baseMsg.images?.length) &&
      JSON.stringify(diskMsg.images ?? []) !==
        JSON.stringify(baseMsg.images ?? [])
    ) {
      if (diskMsg.images && diskMsg.images.length > 0) {
        nextMsg.images = structuredClone(diskMsg.images);
      } else {
        delete nextMsg.images;
      }
    }
  }

  // Merge concurrent chapter summary edits (e.g., manual edits or re-summarization in flight).
  const baseChapterMap = new Map(
    (baseline.chapters ?? []).map((ch) => [ch.id, ch]),
  );
  const diskChapterMap = new Map(
    (onDisk.chapters ?? []).map((ch) => [ch.id, ch]),
  );
  for (const nextCh of nextState.chapters ?? []) {
    const baseCh = baseChapterMap.get(nextCh.id);
    const diskCh = diskChapterMap.get(nextCh.id);
    if (!baseCh || !diskCh) continue;
    if (diskCh.name !== baseCh.name && nextCh.name === baseCh.name) {
      nextCh.name = diskCh.name;
    }
    if (
      diskCh.shortDescription !== baseCh.shortDescription &&
      nextCh.shortDescription === baseCh.shortDescription
    ) {
      nextCh.shortDescription = diskCh.shortDescription;
    }
    if (
      diskCh.fullSummary !== baseCh.fullSummary &&
      nextCh.fullSummary === baseCh.fullSummary
    ) {
      nextCh.fullSummary = diskCh.fullSummary;
    }
    if (
      diskCh.updatedAt !== baseCh.updatedAt &&
      nextCh.updatedAt === baseCh.updatedAt
    ) {
      if (diskCh.updatedAt !== undefined) {
        nextCh.updatedAt = diskCh.updatedAt;
      } else {
        delete nextCh.updatedAt;
      }
    }
    if (
      diskCh.summaryDurationMs !== baseCh.summaryDurationMs &&
      nextCh.summaryDurationMs === baseCh.summaryDurationMs
    ) {
      if (diskCh.summaryDurationMs !== undefined) {
        nextCh.summaryDurationMs = diskCh.summaryDurationMs;
      } else {
        delete nextCh.summaryDurationMs;
      }
    }
  }

  // Merge concurrent Earlier Story meta-summary edits when nextState did not modify them.
  const baseMetasJson = JSON.stringify(baseline.storyMetaSummaries ?? []);
  const diskMetasJson = JSON.stringify(onDisk.storyMetaSummaries ?? []);
  if (diskMetasJson !== baseMetasJson) {
    const nextMetasJson = JSON.stringify(nextState.storyMetaSummaries ?? []);
    if (nextMetasJson === baseMetasJson) {
      nextState.storyMetaSummaries = structuredClone(
        onDisk.storyMetaSummaries ?? [],
      );
    } else {
      const baseMetaMap = new Map(
        (baseline.storyMetaSummaries ?? []).map((m) => [m.id, m]),
      );
      const diskMetaMap = new Map(
        (onDisk.storyMetaSummaries ?? []).map((m) => [m.id, m]),
      );
      for (const nextMeta of nextState.storyMetaSummaries ?? []) {
        const baseMeta = baseMetaMap.get(nextMeta.id);
        const diskMeta = diskMetaMap.get(nextMeta.id);
        if (!baseMeta || !diskMeta) continue;
        if (
          JSON.stringify(diskMeta) !== JSON.stringify(baseMeta) &&
          JSON.stringify(nextMeta) === JSON.stringify(baseMeta)
        ) {
          nextMeta.summary = diskMeta.summary;
          nextMeta.chapterIds = [...diskMeta.chapterIds];
          nextMeta.turnRange = { ...diskMeta.turnRange };
          nextMeta.updatedAt = diskMeta.updatedAt;
        }
      }
    }
  }
}

/**
 * Detects concurrent mid-story gameplay-state or chapter-archival edits
 * (`playerCharacter`, `inventory`, `itemCatalog`, `worldState`,
 * `activeCharacters`, `characterTemplates`, non-portrait fields of `characters`,
 * `chapters` list identity, `currentChapterStartedAtTurn`, or message archival
 * flags `chapterId`/`hidden`) that saved to disk while a turn was in flight.
 * Background portrait generation (`avatarFile`/`avatars`) is excluded because
 * `mergeConcurrentPlaythroughEdits` merges portrait changes safely.
 */
export function hasConcurrentGameplayStateConflict(
  onDisk: Playthrough,
  baseline: Playthrough,
): boolean {
  if (
    JSON.stringify(onDisk.playerCharacter) !==
      JSON.stringify(baseline.playerCharacter) ||
    JSON.stringify(onDisk.inventory) !== JSON.stringify(baseline.inventory) ||
    JSON.stringify(onDisk.itemCatalog ?? null) !==
      JSON.stringify(baseline.itemCatalog ?? null) ||
    JSON.stringify(onDisk.worldState) !==
      JSON.stringify(baseline.worldState) ||
    JSON.stringify(onDisk.activeCharacters ?? []) !==
      JSON.stringify(baseline.activeCharacters ?? []) ||
    JSON.stringify(onDisk.characterTemplates) !==
      JSON.stringify(baseline.characterTemplates) ||
    onDisk.currentChapterStartedAtTurn !== baseline.currentChapterStartedAtTurn
  ) {
    return true;
  }

  const diskChapters = onDisk.chapters ?? [];
  const baseChapters = baseline.chapters ?? [];
  if (diskChapters.length !== baseChapters.length) {
    return true;
  }
  for (let i = 0; i < diskChapters.length; i += 1) {
    if (diskChapters[i].id !== baseChapters[i].id) {
      return true;
    }
  }

  if (onDisk.messages.length !== baseline.messages.length) {
    return true;
  }
  for (let i = 0; i < onDisk.messages.length; i += 1) {
    const diskMsg = onDisk.messages[i];
    const baseMsg = baseline.messages[i];
    if (
      diskMsg.id !== baseMsg.id ||
      diskMsg.chapterId !== baseMsg.chapterId ||
      Boolean(diskMsg.hidden) !== Boolean(baseMsg.hidden)
    ) {
      return true;
    }
  }

  if (onDisk.characters.length !== baseline.characters.length) {
    return true;
  }

  // Detect concurrent head-turn swipe creation, switching, edits, image updates, or collapse.
  const diskSwipe = onDisk.headSwipeState;
  const baseSwipe = baseline.headSwipeState;
  if (Boolean(diskSwipe) !== Boolean(baseSwipe)) {
    return true;
  }
  if (diskSwipe && baseSwipe) {
    if (JSON.stringify(diskSwipe) !== JSON.stringify(baseSwipe)) {
      return true;
    }
  }

  for (let i = 0; i < onDisk.characters.length; i += 1) {
    const diskChar = onDisk.characters[i];
    const baseChar = baseline.characters[i];
    if (diskChar.id !== baseChar.id) return true;
    const {
      avatarFile: _da,
      avatars: _das,
      updatedAt: _du,
      ...diskRest
    } = diskChar;
    const {
      avatarFile: _ba,
      avatars: _bas,
      updatedAt: _bu,
      ...baseRest
    } = baseChar;
    if (JSON.stringify(diskRest) !== JSON.stringify(baseRest)) {
      return true;
    }
  }

  return false;
}

/**
 * Shared locked two-phase optimistic concurrency commit seam used by
 * `POST /api/turn`, `POST /api/turn/stream`, `retryAssistantTurn`, and both
 * commits inside `closeChapterAction`.
 */
export async function commitPlaythroughTwoPhase(
  dataDir: string,
  playthroughId: string,
  baseline: Playthrough,
  nextState: Playthrough,
  actionLabel: string,
): Promise<{ ok: true; state: Playthrough } | ActionFailure> {
  return mutatePlaythroughAsync(dataDir, playthroughId, (onDisk) => {
    if (!onDisk) {
      return {
        result: {
          ok: false as const,
          status: 404,
          error: "Playthrough not found",
        },
      };
    }
    if (
      onDisk.turn !== baseline.turn ||
      onDisk.messages.at(-1)?.id !== baseline.messages.at(-1)?.id
    ) {
      return {
        result: {
          ok: false as const,
          status: 409,
          error: `Playthrough timeline changed while ${actionLabel}; please retry`,
        },
      };
    }
    if (hasConcurrentGameplayStateConflict(onDisk, baseline)) {
      return {
        result: {
          ok: false as const,
          status: 409,
          error: `Playthrough state changed while ${actionLabel}; please retry`,
        },
      };
    }
    if (nextState.headSwipeState) {
      const headId = nextState.headSwipeState.messageId;
      const diskHead = onDisk.messages.find((m) => m.id === headId);
      const baseHead = baseline.messages.find((m) => m.id === headId);
      if (
        diskHead &&
        baseHead &&
        (diskHead.content !== baseHead.content ||
          diskHead.editedAt !== baseHead.editedAt ||
          JSON.stringify(diskHead.images ?? []) !==
            JSON.stringify(baseHead.images ?? []))
      ) {
        return {
          result: {
            ok: false as const,
            status: 409,
            error: `Playthrough state changed while ${actionLabel}; please retry`,
          },
        };
      }
      // Also reject concurrent character portrait writes during a head swipe:
      // portrait writes collapse `headSwipeState` on disk and cannot be safely
      // merged into a swipe baseline that predates the portrait.
      const baseCharById = new Map(baseline.characters.map((c) => [c.id, c]));
      for (const diskChar of onDisk.characters) {
        const baseChar = baseCharById.get(diskChar.id);
        if (!baseChar) continue;
        if (
          diskChar.avatarFile !== baseChar.avatarFile ||
          JSON.stringify(diskChar.avatars ?? []) !==
            JSON.stringify(baseChar.avatars ?? [])
        ) {
          return {
            result: {
              ok: false as const,
              status: 409,
              error: `Playthrough state changed while ${actionLabel}; please retry`,
            },
          };
        }
      }
    }
    mergeConcurrentPlaythroughEdits(onDisk, nextState, baseline);
    return {
      state: nextState,
      result: { ok: true as const, state: nextState },
    };
  });
}

/**
 * Runs one full turn against an in-memory playthrough: provider call,
 * state patch, message append, and pre-turn snapshot storage.
 * Does not persist — callers decide when to save.
 */
export async function executeTurn(
  playthrough: Playthrough,
  input: string,
  provider: TurnProvider,
  suggestedChoicesEnabled: boolean,
  contextWindow: number = 65536,
  options?: TurnOptions,
  promptConfig?: PromptConfig,
): Promise<TurnExecution> {
  const snapshot = takeTurnSnapshot(playthrough);
  const parsedInput = parseUserInput(input);

  // Pre-turn query embedding: ONLY runs when an explicit embeddings override is
  // configured. When null/absent (`Disabled — Keyword Only`), zero `/embeddings`
  // calls are issued and `assembleTurnPrompt` falls back to keyword scoring.
  let queryEmbedding: number[] = [];
  const embeddingProvider = options?.embeddingProvider ?? null;
  if (embeddingProvider && !options?.signal?.aborted) {
    const queryText = buildMemoryQueryText(
      parsedInput.raw,
      playthrough.messages.filter((m) => !m.hidden),
    );
    if (queryText) {
      try {
        const queryEmbeddings = await embeddingProvider.embedTexts(
          [queryText],
          options?.signal,
        );
        queryEmbedding = queryEmbeddings[0] ?? [];
      } catch (error) {
        console.error(
          `executeTurn: query embedding failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  const startTime = performance.now();
  const lookupLorebook = options?.getLorebook ?? getLorebook;
  const trimmedOocDirective = options?.oocDirective?.trim() || undefined;
  const {
    turn: assistantTurn,
    promptUsage,
    budgetMeta: providerBudgetMeta,
    calibrationKey: providerCalibrationKey,
    measuredUsage,
    model,
    rawInput,
    rawOutput,
    finishReason,
    warnings: providerWarnings,
    nextLorebookTimingStates: providerNextLorebookTimingStates,
  } = await (trimmedOocDirective
    ? provider.generateTurn(
        parsedInput,
        playthrough,
        suggestedChoicesEnabled,
        promptConfig ?? { modules: { turn: [] } },
        options?.signal,
        options?.globalRegexScripts,
        queryEmbedding,
        embeddingProvider?.model ?? null,
        options?.onStreamEvent,
        options?.getLorebook,
        trimmedOocDirective,
      )
    : options?.getLorebook
      ? provider.generateTurn(
          parsedInput,
          playthrough,
          suggestedChoicesEnabled,
          promptConfig ?? { modules: { turn: [] } },
          options?.signal,
          options?.globalRegexScripts,
          queryEmbedding,
          embeddingProvider?.model ?? null,
          options?.onStreamEvent,
          options.getLorebook,
        )
      : options?.onStreamEvent
        ? provider.generateTurn(
            parsedInput,
            playthrough,
            suggestedChoicesEnabled,
            promptConfig ?? { modules: { turn: [] } },
            options?.signal,
            options?.globalRegexScripts,
            queryEmbedding,
            embeddingProvider?.model ?? null,
            options.onStreamEvent,
          )
        : provider.generateTurn(
            parsedInput,
            playthrough,
            suggestedChoicesEnabled,
            promptConfig ?? { modules: { turn: [] } },
            options?.signal,
            options?.globalRegexScripts,
            queryEmbedding,
            embeddingProvider?.model ?? null,
          ));
  const durationMs = Math.round(performance.now() - startTime);

  if (options?.signal?.aborted) {
    throw new Error("Request aborted by the client");
  }

  if (
    options?.allowAdditionalCharacters === false &&
    assistantTurn.statePatch?.characterAddSimple
  ) {
    delete assistantTurn.statePatch.characterAddSimple;
  }

  const charProvider = options?.characterProvider ?? provider;
  if (assistantTurn.statePatch?.characterFleshOut) {
    const { characterId, content: presetContent } =
      assistantTurn.statePatch.characterFleshOut;
    const character = playthrough.characters.find(
      (c) =>
        c.id === characterId ||
        c.name.toLowerCase() === characterId.toLowerCase(),
    );
    if (character && !character.templateId) {
      try {
        let content = presetContent;
        if (!content) {
          const context = buildFleshOutStoryContext(
            playthrough,
            character,
            options?.contextWindow ?? contextWindow,
            options?.getLorebook || options?.getScenario
              ? {
                  ...(options.getLorebook
                    ? { getLorebook: options.getLorebook }
                    : {}),
                  ...(options.getScenario
                    ? { getScenario: options.getScenario }
                    : {}),
                }
              : undefined,
          );
          content = await charProvider.generateCharacterSheet(
            {
              name: character.name,
              description: character.description ?? "",
              storyRole: character.storyRole,
            },
            context,
            options?.signal,
            promptConfig?.characterFormat,
          );
          if (
            !content ||
            !content.trim() ||
            normalizedContentSectionNames(content).length === 0
          ) {
            throw new Error(
              "The AI provider returned an empty or invalid character sheet",
            );
          }
        }
        content = ensureAllSections(content, promptConfig?.characterFormat);
        const memorySummary = seedMemorySummary(character.name, content);
        assistantTurn.statePatch.characterFleshOut.characterId = character.id;
        assistantTurn.statePatch.characterFleshOut.content = content;
        assistantTurn.statePatch.characterFleshOut.memorySummary =
          memorySummary;
      } catch (error) {
        console.warn(`Failed to flesh out character ${character.name}`, error);
        delete assistantTurn.statePatch.characterFleshOut;
      }
    } else {
      delete assistantTurn.statePatch.characterFleshOut;
    }
  }

  const existingMemoryEventIds = new Set(
    playthrough.memoryEvents.map((e) => e.id),
  );
  const now = new Date().toISOString();

  const patchResult = assistantTurn.statePatch
    ? applyStatePatch(
        playthrough,
        assistantTurn.statePatch,
        promptConfig?.characterFormat,
        { timestamp: now },
      )
    : {
        state: structuredClone(playthrough),
        applied: [],
        rejected: [],
        warnings: [],
      };

  const next = patchResult.state;
  const assistantMessageId = `msg_${randomUUID()}`;

  next.turn += 1;
  const currentTurn = next.turn;
  // Sending any new turn (including Continue AI) commits the active head swipe.
  commitHeadSwipeState(next);

  if (assistantTurn.statePatch?.characterFleshOut?.characterId) {
    const fleshedChar = next.characters.find(
      (c) => c.id === assistantTurn.statePatch?.characterFleshOut?.characterId,
    );
    if (fleshedChar && fleshedChar.fleshedOutAtTurn !== undefined) {
      fleshedChar.fleshedOutAtTurn = currentTurn;
    }
  }

  // ── Isolate turn assignment and embeddings strictly to NEW memory events ──
  const newMemoryEvents = next.memoryEvents.filter(
    (e) => !existingMemoryEventIds.has(e.id),
  );
  for (const event of newMemoryEvents) {
    event.turn = currentTurn;
  }

  if (
    newMemoryEvents.length > 0 &&
    embeddingProvider &&
    !options?.signal?.aborted
  ) {
    try {
      const summaries = newMemoryEvents.map((e) => e.summary);
      const embeddings = await embeddingProvider.embedTexts(
        summaries,
        options?.signal,
      );
      for (let i = 0; i < newMemoryEvents.length; i++) {
        if (embeddings[i] && embeddings[i].length > 0) {
          newMemoryEvents[i].embedding = embeddings[i];
          newMemoryEvents[i].embeddingModel = embeddingProvider.model;
        }
      }
    } catch (error) {
      // Embedding failed — events stay unembedded, keyword fallback handles them
      console.error(
        `executeTurn: embedding computation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  // Guard against blank narratives from any provider path — an empty string
  // (or whitespace) must never become an invisible chat message.
  const narrative = assistantTurn.narrative.trim()
    ? assistantTurn.narrative
    : "The provider returned an empty response.";
  const combinedWarnings = [
    ...(providerWarnings ?? []),
    ...patchResult.warnings,
  ];
  // Single-pass prompt & lorebook timing fallback for providers that don't assemble
  // a prompt themselves (e.g. MockProvider / test stubs). Runs on the pre-push
  // `playthrough` so current `parsedInput` is scanned once with identical semantics;
  // whenever the fallback runs, both diagnostics and next timing states come from it.
  const needsFallbackAssembly =
    !promptUsage ||
    (providerNextLorebookTimingStates === undefined &&
      Boolean(playthrough.lorebookIds && playthrough.lorebookIds.length > 0));
  const fallbackAssembled = needsFallbackAssembly
    ? assembleTurnPrompt(
        parsedInput,
        playthrough,
        suggestedChoicesEnabled,
        queryEmbedding,
        {
          contextWindow,
          reserveOutputTokens: options?.reserveOutputTokens ?? 1200,
          calibration: resolveEffectiveCalibration(
            playthrough,
            options?.calibrationKey,
          ),
        },
        promptConfig ?? { modules: { turn: [] } },
        {
          getLorebook: lookupLorebook,
          ...(options?.getScenario ? { getScenario: options.getScenario } : {}),
          ...(options?.jsonMode !== undefined
            ? { jsonMode: options.jsonMode }
            : {}),
          globalRegexScripts: options?.globalRegexScripts,
          activeEmbeddingModel: embeddingProvider?.model ?? null,
          ...(trimmedOocDirective ? { oocDirective: trimmedOocDirective } : {}),
        },
      )
    : null;
  const resolvedBudgetMeta = providerBudgetMeta ?? fallbackAssembled?.budgetMeta;
  const resolvedPromptUsage = promptUsage
    ? fallbackAssembled
      ? {
          ...promptUsage,
          ...(fallbackAssembled.promptUsage.activatedLorebookEntries
            ? {
                activatedLorebookEntries:
                  fallbackAssembled.promptUsage.activatedLorebookEntries,
              }
            : {}),
        }
      : promptUsage
    : fallbackAssembled!.promptUsage;
  const resolvedNextTimingStates =
    providerNextLorebookTimingStates ??
    fallbackAssembled?.nextLorebookTimingStates;
  const activatedLorebookEntries = resolvedPromptUsage.activatedLorebookEntries;

  const hasPatchOrWarnings =
    Boolean(assistantTurn.statePatch) || combinedWarnings.length > 0;
  const assistantMessage = {
    id: assistantMessageId,
    role: "assistant" as const,
    content: narrative,
    createdAt: now,
    durationMs,
    turn: currentTurn,
    // What the patch actually did. Recorded whenever the model sent one, even when
    // nothing was refused — "a patch was sent and none of it was rejected" is the
    // fact a drift investigation needs. Patch feedback is never re-injected into the
    // prompt (stateless by design), so without this the only view of it is the
    // transient Debug panel.
    ...(hasPatchOrWarnings
      ? {
          patchInfo: {
            applied: patchResult.applied,
            rejected: patchResult.rejected,
            warnings: combinedWarnings,
          },
        }
      : {}),
    ...(activatedLorebookEntries && activatedLorebookEntries.length > 0
      ? { lorebookActivations: activatedLorebookEntries }
      : {}),
    ...(model ? { model } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(options?.chapterOpening ? { chapterOpening: true } : {}),
  };
  next.messages.push(
    {
      id: `msg_${randomUUID()}`,
      role: "user",
      content: input,
      createdAt: now,
      turn: currentTurn,
      ...(options?.hideUserMessage ? { hidden: true } : {}),
    },
    assistantMessage,
  );
  next.snapshots = {
    ...(next.snapshots ?? {}),
    [assistantMessageId]: snapshot,
  };
  next.updatedAt = now;

  // Commit exact single-pass lorebook timing states without re-scanning post-turn.
  let clearLorebookTimingStates = false;
  let nextTimingForCandidate:
    | Playthrough["lorebookTimingStates"]
    | undefined;
  if (resolvedNextTimingStates !== undefined) {
    if (Object.keys(resolvedNextTimingStates).length > 0) {
      next.lorebookTimingStates = resolvedNextTimingStates;
      nextTimingForCandidate = structuredClone(resolvedNextTimingStates);
    } else {
      delete next.lorebookTimingStates;
      clearLorebookTimingStates = true;
    }
  }

  // Memory retention: rotate live events into the compressed layer once the live
  // set grows past the threshold. Purely a memory-layer concern — messages are
  // never hidden to make room; the prompt budget (Phase 1) decides what is sent.
  const rotated = rotateMemoryEvents(next);
  Object.assign(next, {
    memoryEvents: rotated.memoryEvents,
    memoryLayers: rotated.memoryLayers,
    updatedAt: rotated.updatedAt,
  });

  // Build lightweight deterministic swipe bundle ONLY when requested by swipe generation (ADR-0002).
  let swipeCandidate: SwipeCandidate | undefined;
  if (options?.captureSwipeCandidate) {
    let resolvedStatePatch: StatePatch | undefined;
    if (patchResult.appliedPatch) {
      const { memoryEvents: _omittedDrafts, ...restPatch } =
        structuredClone(patchResult.appliedPatch);
      if (Object.keys(restPatch).length > 0) {
        resolvedStatePatch = restPatch;
      }
    }
    const deterministicIds =
      patchResult.createdWorldStateIds?.length ||
      patchResult.createdSimpleCharacterIds?.length
        ? {
            ...(patchResult.createdWorldStateIds?.length
              ? { worldStateIds: [...patchResult.createdWorldStateIds] }
              : {}),
            ...(patchResult.createdSimpleCharacterIds?.length
              ? {
                  simpleCharacterIds: [
                    ...patchResult.createdSimpleCharacterIds,
                  ],
                  ...(patchResult.createdSimpleCharacterTimestamps?.length
                    ? {
                        simpleCharacterTimestamps: [
                          ...patchResult.createdSimpleCharacterTimestamps,
                        ],
                      }
                    : {}),
                }
              : {}),
            updatedAt: now,
          }
        : { updatedAt: now };

    swipeCandidate = {
      message: structuredClone(assistantMessage),
      ...(assistantTurn.choices ? { choices: [...assistantTurn.choices] } : {}),
      ...(resolvedStatePatch ? { resolvedStatePatch } : {}),
      ...(resolvedStatePatch ? { deterministicIds } : {}),
      ...(newMemoryEvents.length > 0
        ? { newEventArtifacts: structuredClone(newMemoryEvents) }
        : {}),
      ...(nextTimingForCandidate
        ? { nextLorebookTimingStates: nextTimingForCandidate }
        : {}),
      ...(clearLorebookTimingStates ? { clearLorebookTimingStates: true } : {}),
      ...(promptConfig?.characterFormat
        ? { characterFormat: structuredClone(promptConfig.characterFormat) }
        : {}),
      turn: currentTurn,
      ...(hasPatchOrWarnings
        ? {
            metadata: {
              applied: [...patchResult.applied],
              rejected: [...patchResult.rejected],
              warnings: [...combinedWarnings],
            },
          }
        : {}),
    };
  }

  const tokenUsage = buildTokenUsage(
    resolvedPromptUsage,
    contextWindow,
    next,
    measuredUsage,
    resolvedBudgetMeta,
  );

  // Self-calibrate: remember this turn's measured/estimated ratio so the NEXT
  // turn's budget maths self-corrects. Only a real positive measurement on the
  // story-turn provider updates it — MockProvider turns and chapter-override
  // openings leave any existing ratio untouched.
  if (
    !options?.skipCalibrationUpdate &&
    measuredUsage &&
    measuredUsage.promptTokens > 0 &&
    promptUsage &&
    promptUsage.estimated > 0
  ) {
    next.tokenCalibration = clampCalibration(
      measuredUsage.promptTokens / promptUsage.estimated,
    );
    const effectiveCalibrationKey =
      providerCalibrationKey ?? options?.calibrationKey;
    if (effectiveCalibrationKey) {
      next.tokenCalibrationKey = effectiveCalibrationKey;
    } else {
      delete next.tokenCalibrationKey;
    }
  }

  return {
    state: next,
    narrative,
    choices: assistantTurn.choices,
    applied: patchResult.applied,
    rejected: patchResult.rejected,
    warnings: combinedWarnings,
    tokenUsage,
    durationMs,
    model,
    rawInput,
    rawOutput,
    finishReason,
    ...(swipeCandidate ? { swipeCandidate } : {}),
  };
}

export type ValidatedRetryTarget = {
  assistantIndex: number;
  originalAssistant: Playthrough["messages"][number];
  anchor: Playthrough["messages"][number];
  plan: NonNullable<ReturnType<typeof planDeletion>>;
  isHead: boolean;
};

/** Pre-flight retry validation shared by `retryAssistantTurn` and `POST /retry/stream`
 *  so HTTP 400/404 errors return as clean JSON before hijacking an SSE stream. */
export function validateRetryTarget(
  playthrough: Playthrough,
  assistantMessageId: string,
): { ok: true; target: ValidatedRetryTarget } | ActionFailure {
  const assistantIndex = playthrough.messages.findIndex(
    (message) => message.id === assistantMessageId,
  );
  if (assistantIndex === -1) {
    return { ok: false, status: 404, error: "Message not found" };
  }
  const originalAssistant = playthrough.messages[assistantIndex];
  if (originalAssistant.role !== "assistant") {
    return {
      ok: false,
      status: 400,
      error: "Only assistant responses can be retried",
    };
  }
  if (originalAssistant.chapterId) {
    return {
      ok: false,
      status: 400,
      error:
        "Archived chapter messages cannot be retried; revert to the chapter first",
    };
  }

  const anchorId = retryAnchorMessageId(playthrough, assistantMessageId);
  const anchor = anchorId
    ? playthrough.messages.find((message) => message.id === anchorId)
    : undefined;
  const plan = anchorId ? planDeletion(playthrough, anchorId) : null;
  if (!anchor || !plan) {
    return {
      ok: false,
      status: 400,
      error: "No user message exists before this response",
    };
  }

  return {
    ok: true,
    target: {
      assistantIndex,
      originalAssistant,
      anchor,
      plan,
      isHead: isHeadAssistantMessage(playthrough, assistantMessageId),
    },
  };
}

/**
 * Retries an assistant response:
 * - In `"replace"` mode (or on any non-head assistant message): deletes forward from the user
 *   message of that turn, rewinds to its pre-turn snapshot, clears `headSwipeState`, and re-runs.
 * - In `"swipe"` mode on the head assistant message: preserves the current take as Candidate 0
 *   (retroactively capturing its deterministic delta if `headSwipeState` wasn't initialized yet),
 *   runs the new take against the single pre-head snapshot, appends it as Candidate `N-1`,
 *   activates it, and commits atomically via two-phase locking.
 *
 * Nothing is written until the model answers; aborted/failed runs leave the record byte-identical.
 */
export async function retryAssistantTurn(
  dataDir: string,
  playthroughId: string,
  assistantMessageId: string,
  provider: TurnProvider,
  suggestedChoicesEnabled: boolean,
  contextWindow: number = 65536,
  signal?: AbortSignal,
  promptConfig?: PromptConfig,
  imagesDir: string = defaultImagesDir(dataDir),
  characterProvider?: TurnProvider,
  globalRegexScripts?: RegexScript[],
  embeddingProvider?: EmbeddingProvider | null,
  getLorebookLookup?: (id: string) => LorebookFile | null,
  options?: RetryAssistantTurnOptions,
): Promise<RetryOutcome> {
  const playthrough =
    options?.preloaded?.playthrough ??
    (await getPlaythroughRecordAsync(dataDir, playthroughId));
  if (!playthrough) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  let validatedTarget: ValidatedRetryTarget;
  if (options?.preloaded?.validated) {
    validatedTarget = options.preloaded.validated;
  } else {
    const validated = validateRetryTarget(playthrough, assistantMessageId);
    if (!validated.ok) return validated;
    validatedTarget = validated.target;
  }

  const { assistantIndex, originalAssistant, anchor, plan, isHead } =
    validatedTarget;
  const effectiveMode: RetryMode =
    options?.mode === "swipe" && isHead ? "swipe" : "replace";
  const userInput = anchor.content;

  // Preserve chapter-opening flags on retry: if the original assistant message
  // was a chapter opening, the regenerated one must be too; likewise the
  // synthetic user instruction stays hidden.
  const retryOptions: TurnOptions = {
    chapterOpening: originalAssistant.chapterOpening ?? false,
    hideUserMessage: anchor.hidden ?? false,
    characterProvider,
    globalRegexScripts,
    embeddingProvider,
    captureSwipeCandidate: effectiveMode === "swipe",
    ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
    ...(options?.getScenario ? { getScenario: options.getScenario } : {}),
    ...(options?.onStreamEvent ? { onStreamEvent: options.onStreamEvent } : {}),
    ...(options?.reserveOutputTokens !== undefined
      ? { reserveOutputTokens: options.reserveOutputTokens }
      : {}),
    ...(options?.jsonMode !== undefined ? { jsonMode: options.jsonMode } : {}),
    ...(options?.calibrationKey !== undefined
      ? { calibrationKey: options.calibrationKey }
      : {}),
  };

  // The SAME delete-and-rewind `truncateChat` and `revertAction` use, on an in-memory copy so
  // a failed or cancelled retry destroys nothing.
  const base = deleteFrom(playthrough, plan.truncationIndex);

  let result: TurnExecution;
  try {
    result = await executeTurn(
      base,
      userInput,
      provider,
      suggestedChoicesEnabled,
      contextWindow,
      { ...retryOptions, ...(signal ? { signal } : {}) },
      promptConfig,
    );
  } catch (error) {
    if (signal?.aborted) {
      return { ok: false, status: 499, error: "Request aborted by the client" };
    }
    throw error;
  }

  // Client cancelled — drop the regenerated turn without persisting it.
  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  let nextStateToCommit: Playthrough = result.state;
  if (effectiveMode === "swipe") {
    const headId = originalAssistant.id;
    const preHeadSnapshot = playthrough.snapshots?.[headId];
    const generatedAssistant =
      result.state.messages[result.state.messages.length - 1];
    const anchoredAssistant = {
      ...structuredClone(generatedAssistant),
      id: headId,
    };

    const existingCandidates =
      playthrough.headSwipeState?.messageId === headId
        ? structuredClone(playthrough.headSwipeState.candidates)
        : [
            captureRetroactiveSwipeCandidate(
              playthrough,
              preHeadSnapshot,
              originalAssistant,
            ),
          ];

    const generatedCandidate: SwipeCandidate = result.swipeCandidate
      ? {
          ...result.swipeCandidate,
          message: structuredClone(anchoredAssistant),
        }
      : {
          message: structuredClone(anchoredAssistant),
          ...(result.choices ? { choices: [...result.choices] } : {}),
          turn: result.state.turn,
        };

    const candidates = [...existingCandidates, generatedCandidate];
    const preservedSnapshots: Record<string, TurnSnapshot> = {
      ...(playthrough.snapshots ?? {}),
    };
    if (!preservedSnapshots[headId] && result.state.snapshots?.[generatedAssistant.id]) {
      preservedSnapshots[headId] = structuredClone(
        result.state.snapshots[generatedAssistant.id],
      );
    }

    // Preserve all messages prior to the head assistant (keeps user message ID & attached images!)
    // and anchor the head assistant slot to its stable `headId` with the single pre-head snapshot.
    nextStateToCommit = {
      ...result.state,
      messages: [
        ...structuredClone(playthrough.messages.slice(0, assistantIndex)),
        anchoredAssistant,
      ],
      snapshots: preservedSnapshots,
      headSwipeState: {
        messageId: headId,
        activeIndex: candidates.length - 1,
        candidates,
      },
    };
  }

  const commitOutcome = await commitPlaythroughTwoPhase(
    dataDir,
    playthroughId,
    playthrough,
    nextStateToCommit,
    "retrying",
  );
  if (!commitOutcome.ok) {
    return commitOutcome;
  }

  // Only sweep orphans on destructive replace; head swipes keep sibling candidates' images live.
  if (effectiveMode === "replace") {
    sweepAfterDeleteForward(dataDir, playthroughId, imagesDir);
  }
  return { ok: true, ...result, state: commitOutcome.state };
}

/**
 * Deterministically switches the active head-turn swipe candidate (`< 1 / N >`)
 * under the per-playthrough mutex without minting new IDs or calling any LLM/embedding API.
 */
export async function selectHeadSwipeAction(
  dataDir: string,
  playthroughId: string,
  messageId: string,
  index: number,
): Promise<SelectSwipeOutcome> {
  return mutatePlaythroughAsync(dataDir, playthroughId, (fresh) => {
    if (!fresh) {
      return {
        result: {
          ok: false as const,
          status: 404,
          error: "Playthrough not found",
        },
      };
    }
    const applied = applyHeadSwipe(fresh, messageId, index);
    if (!applied.ok) {
      return { result: applied };
    }
    return {
      state: applied.state,
      result: {
        ok: true as const,
        state: applied.state,
        choices: applied.choices,
      },
    };
  });
}

/**
 * Rewrites a chat bubble in place. Editing never changes world state and
 * never invalidates snapshots — snapshots hold no message content.
 * When editing the head assistant message with active swipes, updates ONLY
 * the active candidate in `headSwipeState` so sibling takes remain intact.
 */
export function editChatMessage(
  dataDir: string,
  playthroughId: string,
  messageId: string,
  content: string,
): EditOutcome {
  const playthrough = getPlaythroughRecord(dataDir, playthroughId);
  if (!playthrough) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const message = playthrough.messages.find(
    (candidate) => candidate.id === messageId,
  );
  if (!message) {
    return { ok: false, status: 404, error: "Message not found" };
  }

  message.content = content;
  message.editedAt = new Date().toISOString();
  syncHeadSwipeActiveMessage(playthrough, message);
  playthrough.updatedAt = message.editedAt;

  updatePlaythroughRecord(dataDir, playthrough);
  return { ok: true, state: playthrough };
}

/**
 * Inserts a manual `user` or `assistant` message directly into the current
 * chapter without invoking any LLM or mutating world state.
 *
 * Atomically collapses any active `headSwipeState` (sweeping orphaned
 * non-active swipe images), captures an embedding-free pre-insert
 * `TurnSnapshot` (ADR-0002) keyed by the new message ID, advances
 * `playthrough.turn` by 1, appends the message, and persists to disk.
 */
export function insertManualMessage(
  dataDir: string,
  playthroughId: string,
  role: "user" | "assistant",
  content: string,
  imagesDir: string = defaultImagesDir(dataDir),
): InsertManualMessageOutcome {
  const trimmed = content.trim();
  if (!trimmed) {
    return {
      ok: false,
      status: 400,
      error: "Message content cannot be empty",
    };
  }

  const playthrough = getPlaythroughRecord(dataDir, playthroughId);
  if (!playthrough) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const hadNonActiveSwipeImages = hasNonActiveSwipeImages(playthrough);
  commitHeadSwipeState(playthrough);

  const snapshot = takeTurnSnapshot(playthrough);
  const now = new Date().toISOString();
  const nextTurn = playthrough.turn + 1;
  const messageId = `msg_${randomUUID()}`;

  const message: ChatMessage = {
    id: messageId,
    role,
    content: trimmed,
    createdAt: now,
    turn: nextTurn,
  };

  playthrough.turn = nextTurn;
  playthrough.messages.push(message);
  playthrough.snapshots = {
    ...(playthrough.snapshots ?? {}),
    [messageId]: snapshot,
  };
  playthrough.updatedAt = now;

  updatePlaythroughRecord(dataDir, playthrough);

  if (hadNonActiveSwipeImages) {
    try {
      sweepOrphansInDataDir(dataDir, imagesDir);
    } catch {
      /* best-effort orphan sweep after committing head swipe */
    }
  }

  return { ok: true, state: playthrough, message };
}

/** The images store that belongs to `dataDir`. Production keeps the two as
 *  siblings (`data/playthroughs` ↔ `data/images`, the store's own `IMAGES_DIR`),
 *  so a caller handed a custom data dir sweeps its OWN store — which is what
 *  keeps a temp data dir in a test from sweeping the real `data/images` when a
 *  suite calls truncateChat directly. */
export function defaultImagesDir(dataDir: string): string {
  return join(dirname(dataDir), "images");
}

/**
 * The one delete-and-rewind rule both truncation and revert stand on.
 *
 * Deletes the given message and everything after it (inclusive), restoring the
 * world state to the snapshot of the first assistant message in the deleted
 * block — that snapshot is the pre-turn state right after the new last message.
 * When the deleted block holds no assistant message (nothing happened after the
 * new last message), the live state already reflects the truncation. Permanently
 * Permanently discards the deleted messages and their snapshots; no regeneration.
 * The caller owns persistence, and chapter bookkeeping happens outside this helper:
 * a revert restores a snapshot that legitimately still contains the chapter it is
 * un-closing, so the caller filters it out afterwards.
 */
function deleteFrom(playthrough: Playthrough, index: number): Playthrough {
  const deletedBlock = playthrough.messages.slice(index);
  const targetAssistant = deletedBlock.find(
    (message) => message.role === "assistant",
  );
  const snapshot = targetAssistant
    ? playthrough.snapshots?.[targetAssistant.id]
    : undefined;

  // Inclusive delete: keep messages[0..index-1]; drop the message and everything after.
  const next: Playthrough = {
    ...playthrough,
    messages: playthrough.messages.slice(0, index),
  };
  commitHeadSwipeState(next);
  restoreSnapshotState(next, snapshot);
  const keptTailTurn = next.messages[next.messages.length - 1]?.turn ?? 0;
  if (!targetAssistant || (snapshot && next.turn > keptTailTurn)) {
    next.turn = keptTailTurn;
  }

  // Permanently drop snapshots belonging to messages that no longer exist.
  const liveMessageIds = new Set(next.messages.map((message) => message.id));
  next.snapshots = Object.fromEntries(
    Object.entries(next.snapshots ?? {}).filter(([messageId]) =>
      liveMessageIds.has(messageId),
    ),
  );
  next.updatedAt = new Date().toISOString();
  return next;
}

/**
 * Deletes the given message and everything after it (inclusive). The live
 * chat's own "delete from here".
 */
export function truncateChat(
  dataDir: string,
  playthroughId: string,
  messageId: string,
  imagesDir: string = defaultImagesDir(dataDir),
): EditOutcome {
  const playthrough = getPlaythroughRecord(dataDir, playthroughId);
  if (!playthrough) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const plan = planDeletion(playthrough, messageId);
  if (!plan) {
    return { ok: false, status: 404, error: "Message not found" };
  }

  const next = deleteFrom(playthrough, plan.truncationIndex);
  reconcileChaptersAfterTruncation(next);
  updatePlaythroughRecord(dataDir, next);

  // Persist FIRST, then collect. The truncated messages took their image refs
  // with them, so any file they alone referenced is now unreferenced and goes;
  // a file a surviving message still references stays. Sweeping before the
  // write would delete files the on-disk record still points at. Best-effort:
  // a failed sweep must never fail the truncate that already happened.
  sweepAfterDeleteForward(dataDir, playthroughId, imagesDir);

  return { ok: true, state: next };
}

/**
 * Reverts to a chapter or to an archived response: the plan (`planRevert`) says
 * what goes, `deleteFrom` performs the delete-and-rewind, and this function
 * finishes the chapter bookkeeping the restore cannot do on its own.
 *
 * Nothing regenerates — no provider is involved, so the revert is instant and
 * cannot fail halfway through a model call. Re-rolling is the live chat's own
 * Retry, one click away on the message that is now live.
 */
export function revertAction(
  dataDir: string,
  playthroughId: string,
  anchor: RevertAnchor,
  imagesDir: string = defaultImagesDir(dataDir),
): EditOutcome {
  const playthrough = getPlaythroughRecord(dataDir, playthroughId);
  if (!playthrough) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const plan = planRevert(playthrough, anchor);
  if (!plan) {
    return {
      ok: false,
      status: 400,
      error:
        "That is not an archived chapter or response, so there is nothing to revert to",
    };
  }

  const next = deleteFrom(playthrough, plan.truncationIndex);

  // The turn counter must never end up BELOW a message that survived: reverting a response leaves
  // the player's own message of that turn in place (their input is theirs), and the restored state
  // predates it. The counter acknowledges the surviving message so the next turn cannot reuse its
  // number.
  next.turn = Math.max(next.turn, plan.keptTailTurn);

  // ── Chapter records, archived messages, meta-summaries & memory event tags ──
  // Runs AFTER the restore on purpose: a chapter-level revert restores the state as
  // the chapter ENDED, which still contains the chapter record this revert is
  // un-closing. `reconcileChaptersAfterTruncation` drops `plan.droppedChapterIds`,
  // un-archives surviving messages (keeping synthetic hidden messages untouched),
  // prunes/updates `storyMetaSummaries`, and untags all 3 memory layers in one pass.
  reconcileChaptersAfterTruncation(next, {
    dropChapterIds: plan.droppedChapterIds,
  });
  next.currentChapterStartedAtTurn = plan.currentChapterStartedAtTurn;

  // ── The approximate path: no snapshot, so the restore rewound nothing ──
  // State only changes on assistant turns, so a deleted block WITHOUT an assistant
  // message needs no rewinding at all (that case is exact, not approximate). When
  // there IS one and it has no snapshot, the history reverts and the world does
  // not — so the events the deleted turns recorded are pruned by turn instead.
  if (plan.approximate) {
    next.turn = plan.keptTailTurn;
    const survive = <T extends { turn: number }>(event: T) =>
      event.turn <= plan.keptTailTurn;
    next.memoryEvents = next.memoryEvents.filter(survive);
    if (next.memoryLayers) {
      next.memoryLayers = {
        recent: next.memoryLayers.recent.filter(survive),
        compressed: next.memoryLayers.compressed.filter(survive),
      };
    }
  }

  updatePlaythroughRecord(dataDir, next);

  // Same ordering rule as truncateChat: record first, images second.
  sweepAfterDeleteForward(dataDir, playthroughId, imagesDir);

  return { ok: true, state: next };
}

/** Persist has already happened for both callers — this is the best-effort half. */
function sweepAfterDeleteForward(
  dataDir: string,
  playthroughId: string,
  imagesDir: string,
): void {
  try {
    sweepOrphansInDataDir(dataDir, imagesDir);
  } catch (error) {
    console.warn(
      `[images] orphan sweep after deleting forward in playthrough ${playthroughId} failed:`,
      error,
    );
  }
}

export function buildOpeningPrompt(
  scenarioContext:
    | string
    | Pick<
        Playthrough,
        | "scenarioId"
        | "scenarioDescription"
        | "playerCharacter"
        | "characters"
        | "activeCharacters"
      >
    | undefined,
  seed: ScenarioSeed,
  allowAdditionalCharacters = true,
  scenariosDirOrLookup?: string | ((id: string) => ScenarioCard | null),
): string {
  const parts: string[] = [];
  const resolvedText =
    typeof scenarioContext === "string"
      ? scenarioContext.trim()
      : scenarioContext
        ? resolvePlaythroughScenarioText(scenarioContext, scenariosDirOrLookup)
        : "";
  if (resolvedText) parts.push(`World context: ${resolvedText}`);
  parts.push(
    "Introduce the scene to the player character. Establish the atmosphere and immediate surroundings. " +
      "Write in second person. Do not take actions on behalf of the player. " +
      (allowAdditionalCharacters === false
        ? "Do not invent or introduce any new characters beyond those already present in the scene. "
        : "") +
      "End by presenting the current moment as an invitation for the player to act.",
  );
  return parts.join("\n\n");
}
