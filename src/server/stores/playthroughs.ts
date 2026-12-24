import { randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { mkdir, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  applyCardGreetingToPlaythrough,
  createBlankPlaythrough,
  createInitialPlaythrough,
  createPlaythroughFromSeed,
  ensureMessageTurns,
  reconcileChaptersAfterTruncation,
  remapPlaythroughIdentity,
  repairMemoryEventTurns,
  resolveTimelineLineage,
  restoreSnapshotState,
  stripSnapshotEmbeddings,
  type CardGreetingOption,
} from "../../engine/engine";
import {
  canonicalizePlaythroughTag,
  sortPlaythroughTags,
} from "../../engine/playthroughTagTaxonomy";
import { cleanTag } from "../../engine/tagTaxonomy";
import type {
  LoadFailure,
  Playthrough,
  PlaythroughBranchSummary,
  PlaythroughCoverView,
  PlaythroughListResponse,
  PlaythroughSummary,
  ScenarioSeed,
  TurnSnapshot,
} from "../../schemas";
import { PlaythroughSchema } from "../../schemas";
import { migratePlaythrough } from "../dataMigrations";
import {
  atomicWriteJson,
  atomicWriteJsonAsync,
  isBackupEntryName,
  isTempEntryName,
  quarantineFile,
  readJsonFile,
  readJsonFileAsync,
} from "../persistence";
import {
  withPlaythroughLock,
  withPlaythroughLocks,
} from "../playthroughLock";
import { resolveCast } from "./characters";
import { getPersona, loadDefaultPersona } from "./personas";
import { getScenario } from "./scenarios";
import {
  copyPlaythroughImages,
  ensureStoreDir,
  isSafePlaythroughId,
  legacyFlatPlaythroughPath,
  PLAYTHROUGH_DRAFT_FILENAME,
  playthroughDraftPath,
  playthroughFolderPath,
  playthroughPath,
  syncPlaythroughImagesFromLegacyDir,
} from "./shared";

export class CardGreetingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CardGreetingValidationError";
  }
}

export type PlaythroughCreateDirOptions = {
  personasDir?: string;
  charactersDir?: string;
  scenariosDir?: string;
};

export type PlaythroughCreateOptions = PlaythroughCreateDirOptions & {
  cardGreeting?: CardGreetingOption;
  scenarioId?: string | null;
  tags?: string[];
  textProviderId?: string | null;
  presetId?: string | null;
};

function applyCreationMetadataAndGreeting(
  playthrough: Playthrough,
  options?: PlaythroughCreateOptions,
): void {
  const scenarioId = options?.scenarioId?.trim();
  if (scenarioId) {
    playthrough.scenarioId = scenarioId;
  }
  if (options?.tags && options.tags.length > 0) {
    playthrough.tags = sortPlaythroughTags(options.tags);
  }
  if (options?.textProviderId) {
    playthrough.textProviderId = options.textProviderId;
  }
  if (options?.presetId) {
    playthrough.presetId = options.presetId;
  }
  if (options?.cardGreeting) {
    const scenarioCard =
      options.cardGreeting.source === "scenario"
        ? getScenario(options.cardGreeting.scenarioId, options.scenariosDir)
        : undefined;
    const applied = applyCardGreetingToPlaythrough(
      playthrough,
      options.cardGreeting,
      scenarioCard,
    );
    if (!applied.ok) {
      throw new CardGreetingValidationError(applied.error);
    }
  }
}

export function createBlankPlaythroughRecord(
  dir: string,
  name: string,
  personaId?: string,
  castIds: string[] = [],
  lorebookIds?: string[],
  scenarioDescription?: string,
  options?: PlaythroughCreateOptions,
): Playthrough {
  const persona = personaId
    ? (getPersona(personaId, options?.personasDir) ??
      loadDefaultPersona(options?.personasDir))
    : loadDefaultPersona(options?.personasDir);
  const cast = resolveCast(castIds, options?.charactersDir) ?? [];
  const playthrough = createBlankPlaythrough(name, persona, cast);
  if (lorebookIds) playthrough.lorebookIds = lorebookIds;
  if (scenarioDescription)
    playthrough.scenarioDescription = scenarioDescription;
  if (personaId) playthrough.personaId = personaId;
  if (castIds.length > 0) playthrough.initialCastIds = castIds;
  applyCreationMetadataAndGreeting(playthrough, options);
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

export function createPlaythroughRecord(
  dir: string,
  name: string,
  personaId?: string,
  castIds?: string[],
  lorebookIds?: string[],
  scenarioDescription?: string,
  options?: PlaythroughCreateOptions,
): Playthrough {
  const persona = personaId
    ? (getPersona(personaId, options?.personasDir) ??
      loadDefaultPersona(options?.personasDir))
    : loadDefaultPersona(options?.personasDir);
  const cast = resolveCast(castIds, options?.charactersDir);
  const playthrough = createInitialPlaythrough(name, persona, cast);
  if (lorebookIds) playthrough.lorebookIds = lorebookIds;
  if (scenarioDescription)
    playthrough.scenarioDescription = scenarioDescription;
  if (personaId) playthrough.personaId = personaId;
  if (castIds && castIds.length > 0) playthrough.initialCastIds = castIds;
  applyCreationMetadataAndGreeting(playthrough, options);
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/**
 * Builds a playthrough in memory from an AI-generated scenario seed.
 * Deliberately does NOT persist — the /api/playthroughs/generate route runs
 * the opening turn first and only writes the record once that succeeds, so a
 * failed opening turn can never leave an orphaned seed-only playthrough on disk.
 */
export function createPlaythroughFromSeedRecord(
  dir: string,
  name: string,
  seed: ScenarioSeed,
  personaId?: string,
  castIds?: string[],
  lorebookIds?: string[],
  scenarioDescription?: string,
  includeOpening = true,
  allowAdditionalCharacters = true,
  dirs?: PlaythroughCreateDirOptions & {
    scenarioId?: string | null;
    tags?: string[];
    textProviderId?: string | null;
    presetId?: string | null;
  },
): Playthrough {
  const persona = personaId
    ? (getPersona(personaId, dirs?.personasDir) ??
      loadDefaultPersona(dirs?.personasDir))
    : loadDefaultPersona(dirs?.personasDir);
  const playthrough = createPlaythroughFromSeed(
    name,
    seed,
    persona,
    resolveCast(castIds, dirs?.charactersDir),
    includeOpening,
    allowAdditionalCharacters,
  );
  if (lorebookIds) playthrough.lorebookIds = lorebookIds;
  if (scenarioDescription)
    playthrough.scenarioDescription = scenarioDescription;
  if (personaId) playthrough.personaId = personaId;
  if (castIds && castIds.length > 0) playthrough.initialCastIds = castIds;
  const scenarioId = dirs?.scenarioId?.trim();
  if (scenarioId) playthrough.scenarioId = scenarioId;
  if (dirs?.tags && dirs.tags.length > 0) {
    playthrough.tags = sortPlaythroughTags(dirs.tags);
  }
  if (dirs?.textProviderId) playthrough.textProviderId = dirs.textProviderId;
  if (dirs?.presetId) playthrough.presetId = dirs.presetId;
  return playthrough;
}

type PlaythroughDraftSidecar = {
  draft: string;
  draftUpdatedAt: string;
};

function parseDraftSidecar(raw: unknown): PlaythroughDraftSidecar | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as { draft?: unknown; draftUpdatedAt?: unknown };
  if (typeof obj.draft !== "string") return null;
  const draftUpdatedAt =
    typeof obj.draftUpdatedAt === "string" ? obj.draftUpdatedAt : "";
  return { draft: obj.draft, draftUpdatedAt };
}

function readDraftSidecar(
  dir: string,
  id: string,
): PlaythroughDraftSidecar | null {
  const r = readJsonFile(playthroughDraftPath(dir, id));
  return r.ok ? parseDraftSidecar(r.data) : null;
}

async function readDraftSidecarAsync(
  dir: string,
  id: string,
): Promise<PlaythroughDraftSidecar | null> {
  const r = await readJsonFileAsync(playthroughDraftPath(dir, id));
  return r.ok ? parseDraftSidecar(r.data) : null;
}

function isSameDraftSidecar(
  existing: PlaythroughDraftSidecar | null,
  draft: string,
  draftUpdatedAt: string | undefined,
): boolean {
  if (!existing) return false;
  return (
    existing.draft === draft &&
    draftUpdatedAt !== undefined &&
    existing.draftUpdatedAt === draftUpdatedAt
  );
}

function shouldReplaceSidecar(
  existing: PlaythroughDraftSidecar | null,
  incomingUpdatedAt: string | undefined,
): boolean {
  if (!existing) return true;
  if (!existing.draftUpdatedAt) return true;
  if (!incomingUpdatedAt) return false;
  const existingMs = Date.parse(existing.draftUpdatedAt);
  const incomingMs = Date.parse(incomingUpdatedAt);
  if (Number.isNaN(existingMs)) return true;
  if (Number.isNaN(incomingMs)) return false;
  return incomingMs >= existingMs;
}

function mergeDraftSidecarIntoPlaythrough(
  data: Playthrough,
  sidecar: PlaythroughDraftSidecar | null,
): void {
  if (!sidecar) return;
  if (
    data.draft === undefined ||
    shouldReplaceSidecar(
      {
        draft: data.draft,
        draftUpdatedAt: data.draftUpdatedAt ?? "",
      },
      sidecar.draftUpdatedAt,
    )
  ) {
    data.draft = sidecar.draft;
    if (sidecar.draftUpdatedAt) {
      data.draftUpdatedAt = sidecar.draftUpdatedAt;
    } else {
      delete data.draftUpdatedAt;
    }
  }
}

function omitInlineDraft(playthrough: Playthrough): Playthrough {
  if (
    playthrough.draft === undefined &&
    playthrough.draftUpdatedAt === undefined
  ) {
    return playthrough;
  }
  const copy: Playthrough = { ...playthrough };
  delete copy.draft;
  delete copy.draftUpdatedAt;
  return copy;
}

function validatePlaythroughForWrite(playthrough: Playthrough): void {
  const parsed = PlaythroughSchema.safeParse(playthrough);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(
      `refusing to persist invalid playthrough ${playthrough.id}: ${issues}`,
    );
  }
}

function persistPlaythroughFilesSync(
  dir: string,
  playthrough: Playthrough,
): void {
  const folder = playthroughFolderPath(dir, playthrough.id);
  ensureStoreDir(folder);
  // Write `<id>.json` without inline draft fields (ADR-0002).
  atomicWriteJson(
    playthroughPath(dir, playthrough.id),
    omitInlineDraft(playthrough),
  );
  if (
    playthrough.draft !== undefined ||
    playthrough.draftUpdatedAt !== undefined
  ) {
    const existing = readDraftSidecar(dir, playthrough.id);
    const nextDraft = playthrough.draft ?? "";
    if (
      !isSameDraftSidecar(existing, nextDraft, playthrough.draftUpdatedAt) &&
      shouldReplaceSidecar(existing, playthrough.draftUpdatedAt)
    ) {
      atomicWriteJson(playthroughDraftPath(dir, playthrough.id), {
        draft: nextDraft,
        draftUpdatedAt:
          playthrough.draftUpdatedAt ?? new Date().toISOString(),
      });
    }
  }
}

function writePlaythroughUnlocked(dir: string, playthrough: Playthrough): void {
  validatePlaythroughForWrite(playthrough);
  persistPlaythroughFilesSync(dir, playthrough);
  const legacyPath = legacyFlatPlaythroughPath(dir, playthrough.id);
  if (existsSync(legacyPath)) {
    try {
      unlinkSync(legacyPath);
    } catch {
      /* ignore */
    }
  }
  syncPlaythroughImagesFromLegacyDir(dir, playthrough);
  invalidatePlaythroughCache();
}

async function writePlaythroughUnlockedAsync(
  dir: string,
  playthrough: Playthrough,
): Promise<void> {
  validatePlaythroughForWrite(playthrough);
  const folder = playthroughFolderPath(dir, playthrough.id);
  await mkdir(folder, { recursive: true });
  await atomicWriteJsonAsync(
    playthroughPath(dir, playthrough.id),
    omitInlineDraft(playthrough),
  );
  if (
    playthrough.draft !== undefined ||
    playthrough.draftUpdatedAt !== undefined
  ) {
    const existing = await readDraftSidecarAsync(dir, playthrough.id);
    const nextDraft = playthrough.draft ?? "";
    if (
      !isSameDraftSidecar(existing, nextDraft, playthrough.draftUpdatedAt) &&
      shouldReplaceSidecar(existing, playthrough.draftUpdatedAt)
    ) {
      await atomicWriteJsonAsync(playthroughDraftPath(dir, playthrough.id), {
        draft: nextDraft,
        draftUpdatedAt:
          playthrough.draftUpdatedAt ?? new Date().toISOString(),
      });
    }
  }
  const legacyPath = legacyFlatPlaythroughPath(dir, playthrough.id);
  if (existsSync(legacyPath)) {
    try {
      await unlink(legacyPath);
    } catch {
      /* ignore */
    }
  }
  syncPlaythroughImagesFromLegacyDir(dir, playthrough);
  invalidatePlaythroughCache();
}

/**
 * Isolated hot-path draft writer (`data/playthroughs/<id>/draft.json`).
 * Acquires the per-playthrough mutex, checks `<id>.json` existence without
 * parsing or Zod-validating the playthrough or invalidating the shelf cache,
 * and atomically persists `{ draft, draftUpdatedAt }` (ADR-0002).
 */
export async function writePlaythroughDraftAsync(
  dir: string,
  id: string,
  content: string,
): Promise<string | null> {
  if (!isSafePlaythroughId(dir, id)) return null;
  return withPlaythroughLock(dir, id, async () => {
    const folderFilePath = playthroughPath(dir, id);
    const legacyPath = legacyFlatPlaythroughPath(dir, id);
    if (!existsSync(folderFilePath) && !existsSync(legacyPath)) {
      return null;
    }
    const folder = playthroughFolderPath(dir, id);
    await mkdir(folder, { recursive: true });
    const draftUpdatedAt = new Date().toISOString();
    await atomicWriteJsonAsync(playthroughDraftPath(dir, id), {
      draft: content,
      draftUpdatedAt,
    });
    return draftUpdatedAt;
  });
}

async function readPlaythroughUnlockedAsync(
  dir: string,
  id: string,
  persistRepairs: boolean,
): Promise<{ data: Playthrough; needsPersist: boolean; isLegacyFlat: boolean } | null> {
  if (!isSafePlaythroughId(dir, id)) return null;
  const folderFilePath = playthroughPath(dir, id);
  const legacyPath = legacyFlatPlaythroughPath(dir, id);
  const path = existsSync(folderFilePath)
    ? folderFilePath
    : existsSync(legacyPath)
      ? legacyPath
      : folderFilePath;
  const isLegacyFlat = path === legacyPath;

  const result = await readJsonFileAsync(path);
  if (!result.ok) {
    if (result.reason !== "missing") {
      const backupPath = quarantineFile(path, result.reason);
      console.error(
        `[store] playthrough ${id} unreadable (${result.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
    }
    return null;
  }
  const migrated = migratePlaythrough(result.data);
  if (!migrated.ok) {
    const backupPath = quarantineFile(path, migrated.reason);
    console.error(
      `[store] playthrough ${id} failed validation (${migrated.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
    );
    return null;
  }
  const data = migrated.data;
  const repaired = repairMemoryEventTurns(data);
  const strippedSnaps = stripSnapshotEmbeddings(data);
  const sidecar = await readDraftSidecarAsync(dir, id);
  mergeDraftSidecarIntoPlaythrough(data, sidecar);
  const needsPersist = repaired || strippedSnaps || isLegacyFlat;
  if (needsPersist && persistRepairs) {
    await writePlaythroughUnlockedAsync(dir, data);
  } else if (!needsPersist) {
    syncPlaythroughImagesFromLegacyDir(dir, data);
  }
  return { data, needsPersist, isLegacyFlat };
}

export function getPlaythroughRecord(
  dir: string,
  id: string,
): Playthrough | null {
  if (!isSafePlaythroughId(dir, id)) return null;
  const folderFilePath = playthroughPath(dir, id);
  const legacyPath = legacyFlatPlaythroughPath(dir, id);
  const path = existsSync(folderFilePath)
    ? folderFilePath
    : existsSync(legacyPath)
      ? legacyPath
      : folderFilePath;
  const isLegacyFlat = path === legacyPath;

  const result = readJsonFile(path);
  if (!result.ok) {
    if (result.reason !== "missing") {
      // Unparseable JSON → quarantine + report (tier-2 contract; route 404s)
      const backupPath = quarantineFile(path, result.reason);
      console.error(
        `[store] playthrough ${id} unreadable (${result.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
    }
    return null;
  }
  const migrated = migratePlaythrough(result.data);
  if (!migrated.ok) {
    const backupPath = quarantineFile(path, migrated.reason);
    console.error(
      `[store] playthrough ${id} failed validation (${migrated.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
    );
    return null;
  }
  const data = migrated.data;
  const repaired = repairMemoryEventTurns(data);
  const strippedSnaps = stripSnapshotEmbeddings(data);
  const sidecar = readDraftSidecar(dir, id);
  mergeDraftSidecarIntoPlaythrough(data, sidecar);
  if (repaired || strippedSnaps || isLegacyFlat) {
    updatePlaythroughRecord(dir, data);
    if (isLegacyFlat && existsSync(legacyPath)) {
      try {
        unlinkSync(legacyPath);
      } catch {
        /* ignore */
      }
    }
  } else {
    syncPlaythroughImagesFromLegacyDir(dir, data);
  }
  return data;
}

export function updatePlaythroughRecord(
  dir: string,
  playthrough: Playthrough,
): void {
  writePlaythroughUnlocked(dir, playthrough);
}

/** Async hot-path read using `node:fs/promises`. Only acquires the per-playthrough
 *  mutex if a one-time migration/turn-repair write is needed, returning the fresh
 *  post-lock record (or null if deleted before the lock was acquired). */
export async function getPlaythroughRecordAsync(
  dir: string,
  id: string,
): Promise<Playthrough | null> {
  if (!isSafePlaythroughId(dir, id)) return null;
  const loaded = await readPlaythroughUnlockedAsync(dir, id, false);
  if (!loaded) return null;
  if (loaded.needsPersist) {
    return withPlaythroughLock(dir, id, async () => {
      const fresh = await readPlaythroughUnlockedAsync(dir, id, true);
      return fresh?.data ?? null;
    });
  }
  return loaded.data;
}

/** Locked async write for hot Fastify routes and async action commits. */
export async function updatePlaythroughRecordAsync(
  dir: string,
  playthrough: Playthrough,
): Promise<void> {
  await withPlaythroughLock(dir, playthrough.id, async () => {
    await writePlaythroughUnlockedAsync(dir, playthrough);
  });
}

export type MutatePlaythroughResult<T> = {
  state?: Playthrough;
  result: T;
};

/**
 * Single locked read → mutate → validate → async-atomic-write commit seam.
 * Acquires the per-playthrough mutex once and uses unlocked internal I/O
 * so callers can never self-deadlock on re-entrant reads/writes.
 */
export async function mutatePlaythroughAsync<
  R extends MutatePlaythroughResult<unknown>,
>(
  dir: string,
  id: string,
  mutator: (current: Playthrough | null) => Promise<R> | R,
): Promise<R["result"]> {
  if (!isSafePlaythroughId(dir, id)) {
    const outcome = await mutator(null);
    return outcome.result;
  }
  return withPlaythroughLock(dir, id, async () => {
    const loaded = await readPlaythroughUnlockedAsync(dir, id, false);
    const current = loaded?.data ?? null;
    const outcome = await mutator(current);
    if (outcome.state) {
      await writePlaythroughUnlockedAsync(dir, outcome.state);
    }
    return outcome.result;
  });
}

function removeSinglePlaythroughFiles(dir: string, id: string): boolean {
  if (!isSafePlaythroughId(dir, id)) return false;
  const folder = playthroughFolderPath(dir, id);
  const filePath = playthroughPath(dir, id);
  const legacyPath = legacyFlatPlaythroughPath(dir, id);
  const hasFolderRecord = existsSync(filePath) || existsSync(folder);
  const hasLegacyRecord = existsSync(legacyPath);
  if (!hasFolderRecord && !hasLegacyRecord) return false;
  if (hasFolderRecord) {
    rmSync(folder, { recursive: true, force: true });
  }
  if (hasLegacyRecord) {
    try {
      unlinkSync(legacyPath);
    } catch {
      /* ignore */
    }
  }
  return true;
}

type PlaythroughDeletionPlan = {
  familyMembers: Playthrough[];
  idsToRemove: string[];
  recordsToUpdate: Playthrough[];
};

function findFamilyMembers(
  target: Playthrough,
  all: Playthrough[],
): Playthrough[] {
  const rootId = target.rootPlaythroughId ?? target.id;
  return all.filter(
    (p) =>
      p.id !== target.id &&
      ((p.rootPlaythroughId ?? p.id) === rootId ||
        (Boolean(target.branchId) && p.parentBranchId === target.branchId)),
  );
}

/** Shared pure deletion/re-parenting planner used by both sync `deletePlaythroughRecord`
 *  and async `deletePlaythroughRecordAsync` so timeline family transitions never diverge. */
function planPlaythroughDeletion(
  target: Playthrough,
  all: Playthrough[],
  options?: { deleteBranches?: boolean },
): PlaythroughDeletionPlan {
  const familyMembers = findFamilyMembers(target, all);
  if (options?.deleteBranches && familyMembers.length > 0) {
    return {
      familyMembers,
      idsToRemove: [...familyMembers.map((m) => m.id), target.id],
      recordsToUpdate: [],
    };
  }

  const recordsToUpdate: Playthrough[] = [];
  if (familyMembers.length > 0) {
    const isRoot =
      !target.rootPlaythroughId || target.rootPlaythroughId === target.id;
    if (isRoot) {
      // Promote the earliest child branch to become the new Root Playthrough
      const sortedChildren = [...familyMembers].sort((a, b) => {
        const aTurn = a.createdFromTurn ?? 0;
        const bTurn = b.createdFromTurn ?? 0;
        if (aTurn !== bTurn) return aTurn - bTurn;
        return a.createdAt.localeCompare(b.createdAt);
      });
      const newRoot = sortedChildren[0];
      newRoot.isTimelineBranch = false;
      delete newRoot.rootPlaythroughId;
      delete newRoot.parentBranchId;
      delete newRoot.createdFromTurn;
      recordsToUpdate.push(newRoot);

      for (const other of sortedChildren.slice(1)) {
        other.rootPlaythroughId = newRoot.id;
        if (!other.parentBranchId || other.parentBranchId === target.branchId) {
          other.parentBranchId = newRoot.branchId;
        }
        recordsToUpdate.push(other);
      }
    } else {
      // Re-parent direct children of an intermediate branch to its own parent
      for (const member of familyMembers) {
        if (member.parentBranchId === target.branchId) {
          member.parentBranchId = target.parentBranchId;
          recordsToUpdate.push(member);
        }
      }
    }
  }

  return {
    familyMembers,
    idsToRemove: [target.id],
    recordsToUpdate,
  };
}

export function deletePlaythroughRecord(
  dir: string,
  id: string,
  options?: { deleteBranches?: boolean },
): boolean {
  if (!isSafePlaythroughId(dir, id)) return false;
  invalidatePlaythroughCache();
  const target = getPlaythroughRecord(dir, id);
  if (!target) {
    return removeSinglePlaythroughFiles(dir, id);
  }

  const { playthroughs: all } = readAllPlaythroughRecords(dir);
  const plan = planPlaythroughDeletion(target, all, options);
  for (const record of plan.recordsToUpdate) {
    updatePlaythroughRecord(dir, record);
  }
  let deleted = false;
  for (const removeId of plan.idsToRemove) {
    const removed = removeSinglePlaythroughFiles(dir, removeId);
    if (removeId === id) deleted = removed;
  }
  invalidatePlaythroughCache();
  return deleted;
}

async function removeSinglePlaythroughFilesAsync(
  dir: string,
  id: string,
): Promise<boolean> {
  if (!isSafePlaythroughId(dir, id)) return false;
  const folder = playthroughFolderPath(dir, id);
  const filePath = playthroughPath(dir, id);
  const legacyPath = legacyFlatPlaythroughPath(dir, id);
  const hasFolderRecord = existsSync(filePath) || existsSync(folder);
  const hasLegacyRecord = existsSync(legacyPath);
  if (!hasFolderRecord && !hasLegacyRecord) return false;
  if (hasFolderRecord) {
    await rm(folder, { recursive: true, force: true });
  }
  if (hasLegacyRecord) {
    try {
      await unlink(legacyPath);
    } catch {
      /* ignore */
    }
  }
  return true;
}

const MAX_DELETE_LOCK_RETRIES = 5;

/** Locked multi-ID async delete handling branch family deletion or root re-parenting
 *  with lexicographically sorted locks (AB/BA deadlock-free) and a fixpoint retry
 *  loop if a concurrent branch appears between discovery and lock acquisition. */
export async function deletePlaythroughRecordAsync(
  dir: string,
  id: string,
  options?: { deleteBranches?: boolean },
): Promise<boolean> {
  if (!isSafePlaythroughId(dir, id)) return false;
  const lockIds = new Set<string>([id]);
  const preTarget = await readPlaythroughUnlockedAsync(dir, id, false);
  if (preTarget) {
    const { playthroughs: preAll } = readAllPlaythroughRecords(dir);
    for (const member of findFamilyMembers(preTarget.data, preAll)) {
      lockIds.add(member.id);
    }
  }

  for (let attempt = 0; attempt < MAX_DELETE_LOCK_RETRIES; attempt += 1) {
    const outcome = await withPlaythroughLocks(dir, lockIds, async () => {
      const loaded = await readPlaythroughUnlockedAsync(dir, id, false);
      if (!loaded) {
        const removed = await removeSinglePlaythroughFilesAsync(dir, id);
        invalidatePlaythroughCache();
        return { done: true as const, deleted: removed };
      }

      const target = loaded.data;
      invalidatePlaythroughCache();
      const { playthroughs: all } = readAllPlaythroughRecords(dir);
      const familyMembers = findFamilyMembers(target, all);
      const missingIds = familyMembers
        .map((m) => m.id)
        .filter((memberId) => !lockIds.has(memberId));
      if (missingIds.length > 0 && attempt < MAX_DELETE_LOCK_RETRIES - 1) {
        return { done: false as const, missingIds };
      }

      const plan = planPlaythroughDeletion(target, all, options);
      for (const record of plan.recordsToUpdate) {
        await writePlaythroughUnlockedAsync(dir, record);
      }
      let deleted = false;
      for (const removeId of plan.idsToRemove) {
        const removed = await removeSinglePlaythroughFilesAsync(dir, removeId);
        if (removeId === id) deleted = removed;
      }
      invalidatePlaythroughCache();
      return { done: true as const, deleted };
    });

    if (outcome.done) {
      return outcome.deleted;
    }
    for (const missingId of outcome.missingIds) {
      lockIds.add(missingId);
    }
  }

  return false;
}

export function renamePlaythroughRecord(
  dir: string,
  id: string,
  name: string,
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  playthrough.name = name;
  playthrough.updatedAt = new Date().toISOString();
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/** Set or clear a playthrough's manual cover. `null` clears it, which hands the card back
 *  to the automatic chain (latest image → present cast → placeholder).
 *
 *  Deliberately does NOT touch `updatedAt`, unlike `renamePlaythroughRecord`: art is not
 *  story activity, and the library is sorted by `updatedAt` desc — bumping it would
 *  reorder the shelf and claim the story moved when nothing happened.
 *
 *  The `file` is not validated here; the route checks it against the image store before
 *  calling, because that check needs the image store this module is on the far side of. */
export function setPlaythroughCoverRecord(
  dir: string,
  id: string,
  cover: { file: string } | null,
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  if (cover === null) {
    delete playthrough.cover;
  } else {
    playthrough.cover = {
      file: cover.file,
      updatedAt: new Date().toISOString(),
    };
  }
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/** Update a playthrough's tags without bumping `updatedAt` (tag organization is metadata,
 *  not story activity, so editing tags does not reorder the shelf). */
export function setPlaythroughTagsRecord(
  dir: string,
  id: string,
  tags: string[],
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  playthrough.tags = sortPlaythroughTags(tags);
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/**
 * Deep-clone an existing playthrough into a new file with a fresh id.
 * Everything is copied — messages, snapshots, chapters, world state — so the
 * duplicate is an exact checkpoint the player can branch from. The name gets
 * a " (copy)" suffix to make it distinguishable in the save/load list.
 */
export function duplicatePlaythroughRecord(
  dir: string,
  id: string,
): Playthrough | null {
  const original = getPlaythroughRecord(dir, id);
  if (!original) return null;

  const now = new Date().toISOString();
  const clone = remapPlaythroughIdentity(original, {
    newId: `play_${randomUUID()}`,
    newBranchId: `branch_${randomUUID()}`,
    newName: `${original.name} (copy)`,
    timestamp: now,
    preserveLineage: false,
  });

  updatePlaythroughRecord(dir, clone);
  copyPlaythroughImages(dir, original.id, clone);
  return clone;
}

/**
 * Creates a new playthrough branch originating from a specific message in the chat log.
 * - Truncates messages and memory events to the target message.
 * - Restores the world state (characters, inventory, flags, quests, etc.)
 *   from the pre-turn snapshot right after the target message.
 * - Generates a new playthrough id and branchId, links parentBranchId and createdFromTurn.
 * - Leaves the original playthrough completely untouched.
 */
export function branchPlaythroughRecord(
  dir: string,
  id: string,
  messageId: string,
  branchName?: string,
): Playthrough | null {
  const original = getPlaythroughRecord(dir, id);
  if (!original) return null;

  ensureMessageTurns(original.messages);

  const messageIndex = original.messages.findIndex((m) => m.id === messageId);
  if (messageIndex === -1) return null;

  const targetMessage = original.messages[messageIndex];
  const now = new Date().toISOString();
  const newPlaythroughId = `play_${randomUUID()}`;
  const newBranchId = `branch_${randomUUID()}`;

  // Deep-clone and remap playthroughId/branchId across top-level records AND
  // every historical TurnSnapshot so later retries/truncates/reverts never
  // stamp parent ownership IDs back onto live branch state.
  const clone = remapPlaythroughIdentity(original, {
    newId: newPlaythroughId,
    newBranchId,
    timestamp: now,
    preserveLineage: true,
    rootPlaythroughId: original.rootPlaythroughId ?? original.id,
  });

  // Keep messages up to and including targetMessage
  const keptMessages = clone.messages.slice(0, messageIndex + 1);
  const droppedMessages = clone.messages.slice(messageIndex + 1);

  // If there are dropped messages, the snapshot of the first assistant message
  // in the dropped block holds the pre-turn world state right after the kept block.
  const nextAssistant = droppedMessages.find((m) => m.role === "assistant");
  let snapshotToRestore = nextAssistant
    ? clone.snapshots?.[nextAssistant.id]
    : undefined;

  // Fallback: if an assistant turn was dropped but its exact checkpoint is
  // missing (dropped by an earlier truncate/retry, or a legacy record), walk
  // back through every snapshot to the nearest one whose captured turn is at or
  // before the branch point. When no assistant turn was dropped (e.g., empty
  // dropped block or only a trailing un-replied user message), live state
  // already matches the branch point and must NOT be rewound.
  if (
    nextAssistant &&
    !snapshotToRestore &&
    typeof targetMessage.turn === "number"
  ) {
    let bestTurn = -1;
    for (const snap of Object.values(clone.snapshots ?? {})) {
      if (snap.turn <= targetMessage.turn && snap.turn > bestTurn) {
        bestTurn = snap.turn;
        snapshotToRestore = snap;
      }
    }
  }

  if (snapshotToRestore) {
    restoreSnapshotState(clone, snapshotToRestore);
    if (
      typeof targetMessage.turn === "number" &&
      clone.turn > targetMessage.turn
    ) {
      clone.turn = targetMessage.turn;
    }
  } else if (!nextAssistant && typeof targetMessage.turn === "number") {
    // No assistant turn was dropped — the live world state already matches the
    // branch point; only the turn counter needs to reflect it.
    clone.turn = targetMessage.turn;
  }
  // (else: dropped messages but no snapshot at or before the branch point —
  // the historical state cannot be reconstructed, so the branch keeps its latest
  // consistent world value rather than lying about the turn counter. This is a
  // genuine data gap (e.g. a brand-new/truncated record with no checkpoints),
  // not a silent corruption.)

  clone.parentBranchId = original.branchId;
  clone.isTimelineBranch = true;
  clone.createdFromTurn = targetMessage.turn ?? clone.turn;
  clone.name =
    branchName?.trim() || `${original.name} (Branch T${clone.createdFromTurn})`;
  clone.messages = keptMessages;

  // Reconcile archived chapters & messages after truncation (BUG-017):
  // un-archives surviving messages whose chapter was dropped or owns the branch point
  // so a branch from an archived chapter resumes live instead of opening blank.
  reconcileChaptersAfterTruncation(clone, { unarchiveTrailingChapter: true });

  // Drop snapshots belonging to messages that no longer exist in this branch
  const liveMessageIds = new Set(clone.messages.map((m) => m.id));
  clone.snapshots = Object.fromEntries(
    Object.entries(clone.snapshots ?? {}).filter(([msgId]) =>
      liveMessageIds.has(msgId),
    ),
  );

  delete clone.draft;
  delete clone.draftUpdatedAt;
  delete clone.headSwipeState;

  updatePlaythroughRecord(dir, clone);
  copyPlaythroughImages(dir, original.id, clone);
  return clone;
}

export function listPlaythroughTimelines(
  dir: string,
  id: string,
): Playthrough[] {
  const all = listPlaythroughRecords(dir, {
    includeTimelineBranches: true,
  }).playthroughs;
  const lineage = resolveTimelineLineage(all);
  const root = lineage.rootByPlaythroughId.get(id);
  if (!root) return [];
  return lineage.familyByRootId.get(root.id) ?? [];
}

/** Full-document read result. Server-internal by design: it has no schema in `schemas/index.ts`
 *  because it never crosses the wire — the list route ships `listPlaythroughSummaries`. */
export type PlaythroughRecordList = {
  playthroughs: Playthrough[];
  failures: LoadFailure[];
};


let playthroughRecordsCache: PlaythroughRecordList | null = null;
let playthroughRecordsCacheDir: string | null = null;
let playthroughCacheGeneration = 0;

export function invalidatePlaythroughCache(): void {
  playthroughCacheGeneration += 1;
  playthroughRecordsCache = null;
  playthroughRecordsCacheDir = null;
}

export function getPlaythroughCacheGeneration(): number {
  return playthroughCacheGeneration;
}

/** Reads EVERY playthrough file, migrating each one, sorted newest-first.
 *
 *  Every reader below goes through here, so the per-file try/catch, the quarantine of an
 *  unreadable file and the best-effort failure naming exist once: one corrupt file must NOT brick
 *  the whole list. Synchronous by design (all callers are route handlers); it costs ~50 ms for
 *  eight real documents, which is why the LIST route ships a projection rather than whole
 *  documents — parses stay, bytes on the wire do not. */
function readAllPlaythroughRecords(dir: string): PlaythroughRecordList {
  const normDir = resolve(dir);
  const startGen = playthroughCacheGeneration;
  if (playthroughRecordsCache && playthroughRecordsCacheDir === normDir) {
    return playthroughRecordsCache;
  }
  ensureStoreDir(dir);
  const playthroughs: Playthrough[] = [];
  const failures: LoadFailure[] = [];
  const loadedIds = new Set<string>();

  function loadAndQuarantineOnFailure(
    id: string,
    path: string,
    migrateFlatFile: boolean,
  ) {
    try {
      const result = readJsonFile(path);
      if (!result.ok) throw new Error(result.reason);
      const migrated = migratePlaythrough(result.data);
      if (!migrated.ok) throw new Error(migrated.reason);
      const data = migrated.data;
      if (migrateFlatFile) {
        repairMemoryEventTurns(data);
        stripSnapshotEmbeddings(data);
        persistPlaythroughFilesSync(dir, data);
        try {
          unlinkSync(path);
        } catch {
          /* ignore */
        }
      }
      syncPlaythroughImagesFromLegacyDir(dir, data);
      playthroughs.push(data);
      loadedIds.add(data.id);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      // Best-effort name from the raw file BEFORE quarantine
      let name = id;
      try {
        const raw = JSON.parse(readFileSync(path, "utf8")) as {
          name?: unknown;
        };
        if (raw && typeof raw.name === "string") name = raw.name;
      } catch {
        // unparseable — name stays as the filename
      }
      const backupPath = quarantineFile(path, reason);
      failures.push({ id, name, reason, backupPath: backupPath ?? undefined });
      console.error(
        `[store] playthrough ${id} failed to load (${reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
    }
  }

  const entries = readdirSync(dir, { withFileTypes: true });

  // 1) Legacy flat `<id>.json` files directly in `dir` — migrate valid playthroughs into
  //    `<dir>/<id>/<id>.json`, and quarantine invalid/corrupt flat files in place.
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.replace(/\.json$/, "");
    const path = join(dir, entry.name);
    loadAndQuarantineOnFailure(id, path, true);
  }

  // 2) Folder-per-playthrough `<dir>/<id>/<id>.json`.
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      isBackupEntryName(entry.name) ||
      isTempEntryName(entry.name)
    )
      continue;
    const id = entry.name;
    if (loadedIds.has(id)) continue;
    const folderDir = join(dir, id);
    const primaryFile = join(folderDir, `${id}.json`);
    if (existsSync(primaryFile)) {
      loadAndQuarantineOnFailure(id, primaryFile, false);
      continue;
    }
    let jsonFiles: string[] = [];
    try {
      jsonFiles = readdirSync(folderDir).filter(
        (f) => f.endsWith(".json") && f !== PLAYTHROUGH_DRAFT_FILENAME,
      );
    } catch {
      continue;
    }
    for (const file of jsonFiles) {
      const fileId = file.replace(/\.json$/, "");
      if (loadedIds.has(fileId)) continue;
      loadAndQuarantineOnFailure(fileId, join(folderDir, file), false);
    }
  }

  // 3) In production (`data/playthroughs`), once all playthroughs have migrated their
  //    referenced images into `data/playthroughs/<id>/images/`, clean up legacy `data/images`.
  const prodPlaythroughsDir = join(process.cwd(), "data", "playthroughs");
  if (dir === prodPlaythroughsDir) {
    const legacyImagesDir = join(process.cwd(), "data", "images");
    try {
      if (
        existsSync(legacyImagesDir) &&
        statSync(legacyImagesDir).isDirectory()
      ) {
        for (const imgFile of readdirSync(legacyImagesDir)) {
          if (/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(imgFile)) {
            try {
              unlinkSync(join(legacyImagesDir, imgFile));
            } catch {
              /* ignore */
            }
          }
        }
        if (readdirSync(legacyImagesDir).length === 0) {
          rmdirSync(legacyImagesDir);
        }
      }
    } catch {
      /* ignore best-effort cleanup */
    }
  }

  playthroughs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const list: PlaythroughRecordList = { playthroughs, failures };
  if (startGen === playthroughCacheGeneration) {
    const remainingFailures = failures.filter((f) => !f.backupPath);
    playthroughRecordsCache =
      remainingFailures.length === failures.length
        ? list
        : { playthroughs, failures: remainingFailures };
    playthroughRecordsCacheDir = normDir;
  }
  return list;
}

function filterBranches(
  playthroughs: Playthrough[],
  includeTimelineBranches: boolean,
): Playthrough[] {
  return includeTimelineBranches
    ? playthroughs
    : playthroughs.filter((p) => !p.isTimelineBranch);
}

export type PlaythroughSummaryOptions = {
  /** Resolves a card's cover art from the whole document (which this projection has in
   *  hand anyway — `readAllPlaythroughRecords` parsed it), or null for the placeholder.
   *
   *  INJECTED rather than imported: the real resolver needs the image store for its
   *  file-existence check, and `imageStore` already imports this module for the sweep —
   *  a direct import here would close that cycle. The route supplies it. Absent = every
   *  card reports no cover. */
  resolveCover?: (p: Playthrough) => PlaythroughCoverView | null;
};

/** One card's worth of a playthrough — the unit the playthrough library renders.
 *
 *  The catalogs, messages, snapshots and cast sheets stay on the server: they are ~90% of a
 *  document's bytes and no card reads them. Kept as an explicit projection rather than a
 *  `Partial<Playthrough>` so adding a field to the card without adding it here fails to compile. */
export function toPlaythroughSummary(
  p: Playthrough,
  options: PlaythroughSummaryOptions = {},
): PlaythroughSummary {
  const visible = p.messages.filter((m) => !m.hidden);
  const visibleFiles = new Set<string>();
  for (const m of visible) {
    for (const img of m.images ?? []) {
      if (img?.file) visibleFiles.add(img.file);
    }
  }
  const extraGalleryCount = (p.galleryImages ?? []).filter(
    (g) => g?.file && !visibleFiles.has(g.file),
  ).length;
  const imageCount =
    visible.reduce((sum, m) => sum + (m.images?.length ?? 0), 0) +
    extraGalleryCount;
  return {
    id: p.id,
    name: p.name,
    turn: p.turn,
    castCount: p.characters.length,
    chapterCount: (p.chapters?.length ?? 0) + 1,
    imageCount,
    visibleMessageCount: visible.length,
    lastMessagePreview: visible.slice(-1)[0]?.content.slice(0, 120) ?? "",
    isTimelineBranch: p.isTimelineBranch === true,
    cover: options.resolveCover?.(p) ?? null,
    tags: sortPlaythroughTags(p.tags ?? []),
    updatedAt: p.updatedAt,
  };
}

/**The playthrough LIST: one projection per playthrough, newest first. This is what the list route
 *  serves, and `total` is authoritative so the client's pager never has to infer it. */
export type PlaythroughListOptions = {
  includeTimelineBranches?: boolean;
  lineageFilter?: "parents" | "grouped" | "children";
  page?: number;
  pageSize?: number | "all";
  search?: string;
  tags?: string[];
  sortBy?: "updatedAt" | "name" | "turn";
  sortDir?: "asc" | "desc";
};

export function listPlaythroughSummaries(
  dir: string,
  options?: PlaythroughListOptions & PlaythroughSummaryOptions,
): PlaythroughListResponse {
  const { playthroughs, failures } = readAllPlaythroughRecords(dir);

  const {
    familyByRootId,
    rootByPlaythroughId,
    parentByPlaythroughId,
  } = resolveTimelineLineage(playthroughs);

  const branchSummariesByRootId = new Map<string, PlaythroughBranchSummary[]>();
  for (const [rootId, members] of familyByRootId.entries()) {
    if (members.length > 1) {
      branchSummariesByRootId.set(
        rootId,
        members.map((m) => ({
          id: m.id,
          name: m.name,
          turn: m.turn,
          ...(m.branchId ? { branchId: m.branchId } : {}),
          ...(m.parentBranchId ? { parentBranchId: m.parentBranchId } : {}),
          ...(m.rootPlaythroughId
            ? { rootPlaythroughId: m.rootPlaythroughId }
            : rootId !== m.id
              ? { rootPlaythroughId: rootId }
              : {}),
          ...(m.createdFromTurn !== undefined
            ? { createdFromTurn: m.createdFromTurn }
            : {}),
          isRoot: m.id === rootId,
          updatedAt: m.updatedAt,
        })),
      );
    }
  }

  function isChildPlaythrough(p: Playthrough): boolean {
    const root = rootByPlaythroughId.get(p.id);
    if (root && root.id !== p.id) return true;
    return false;
  }

  function buildEnrichedSummary(p: Playthrough): PlaythroughSummary {
    const base = toPlaythroughSummary(p, options);
    const root = rootByPlaythroughId.get(p.id) ?? p;
    const parent = parentByPlaythroughId.get(p.id);
    const familyBranches = branchSummariesByRootId.get(root.id);
    const isChild = root.id !== p.id;

    if (!familyBranches && !isChild) {
      return base;
    }

    return {
      ...base,
      ...(familyBranches
        ? {
            timelineCount: familyBranches.length,
            branches: familyBranches,
          }
        : {}),
      ...(isChild
        ? {
            rootPlaythroughId: root.id,
            rootName: root.name,
            ...(parent ? { parentName: parent.name } : {}),
            ...(p.parentBranchId ? { parentBranchId: p.parentBranchId } : {}),
            ...(p.createdFromTurn !== undefined
              ? { createdFromTurn: p.createdFromTurn }
              : {}),
          }
        : {}),
    };
  }

  const lineageFilter = options?.lineageFilter;
  let eligibleRecords: Playthrough[];
  if (lineageFilter === "children") {
    eligibleRecords = playthroughs.filter((p) => isChildPlaythrough(p));
  } else if (lineageFilter === "parents" || lineageFilter === "grouped") {
    eligibleRecords = playthroughs.filter((p) => !isChildPlaythrough(p));
  } else if (options?.includeTimelineBranches === true) {
    eligibleRecords = playthroughs;
  } else {
    eligibleRecords = playthroughs.filter(
      (p) => !p.isTimelineBranch && !isChildPlaythrough(p),
    );
  }

  // Filter, sort, and paginate on lightweight metadata BEFORE running
  // `toPlaythroughSummary` / `resolveCover` (which hits disk for cover probes).
  type CandidateEntry = {
    record: Playthrough;
    tags: string[];
    children: Array<{ record: Playthrough; tags: string[] }>;
    branches?: PlaythroughBranchSummary[];
  };

  let candidates: CandidateEntry[] = eligibleRecords.map((p) => {
    const root = rootByPlaythroughId.get(p.id) ?? p;
    const branches = branchSummariesByRootId.get(root.id);
    const children =
      lineageFilter === "grouped"
        ? (familyByRootId.get(p.id) ?? [])
            .filter((m) => m.id !== p.id)
            .map((c) => ({ record: c, tags: sortPlaythroughTags(c.tags ?? []) }))
        : [];
    return {
      record: p,
      tags: sortPlaythroughTags(p.tags ?? []),
      children,
      ...(branches ? { branches } : {}),
    };
  });

  // Compute global tag counts across all eligible summaries before filtering/slicing
  const tagMap = new Map<string, number>();
  for (const entry of candidates) {
    for (const raw of entry.tags) {
      const norm = cleanTag(raw);
      if (norm) {
        tagMap.set(norm, (tagMap.get(norm) ?? 0) + 1);
      }
    }
  }
  const tagCounts = [...tagMap.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  if (options?.tags && options.tags.length > 0) {
    const requiredTags = options.tags
      .map((t) => canonicalizePlaythroughTag(t))
      .filter(Boolean);
    if (requiredTags.length > 0) {
      const matchesTags = (tags: string[]) => {
        const pTags = new Set(tags.map((t) => canonicalizePlaythroughTag(t)));
        return requiredTags.every((req) => pTags.has(req));
      };
      candidates = candidates.filter(
        (entry) =>
          matchesTags(entry.tags) ||
          entry.children.some((c) => matchesTags(c.tags)),
      );
    }
  }

  if (options?.search) {
    const needle = options.search.trim().toLowerCase();
    if (needle) {
      const normNeedle = cleanTag(needle);
      const matchesNeedle = (name: string, tags: string[]) =>
        name.toLowerCase().includes(needle) ||
        tags.some(
          (t) =>
            t.toLowerCase().includes(needle) ||
            Boolean(normNeedle && cleanTag(t).includes(normNeedle)),
        );
      candidates = candidates.filter(
        (entry) =>
          matchesNeedle(entry.record.name, entry.tags) ||
          entry.children.some((c) => matchesNeedle(c.record.name, c.tags)) ||
          (entry.branches?.some((b) => b.name.toLowerCase().includes(needle)) ??
            false),
      );
    }
  }

  const sortBy = options?.sortBy ?? "updatedAt";
  const sortDir = options?.sortDir ?? (sortBy === "name" ? "asc" : "desc");
  const dirMultiplier = sortDir === "asc" ? 1 : -1;

  // For parent/grouped views, a playthrough family's effective updatedAt is the most recent
  // updatedAt across the parent and all of its timeline branches so updating any child branch
  // bumps the parent family to the top.
  const effectiveUpdatedAt = (entry: CandidateEntry): string => {
    if (
      lineageFilter === "children" ||
      !entry.branches ||
      entry.branches.length === 0
    ) {
      return entry.record.updatedAt;
    }
    let latest = entry.record.updatedAt;
    for (const b of entry.branches) {
      if (b.updatedAt > latest) latest = b.updatedAt;
    }
    return latest;
  };

  candidates.sort((a, b) => {
    if (sortBy === "name")
      return a.record.name.localeCompare(b.record.name) * dirMultiplier;
    if (sortBy === "turn")
      return (a.record.turn - b.record.turn) * dirMultiplier;
    return (
      effectiveUpdatedAt(a).localeCompare(effectiveUpdatedAt(b)) *
      dirMultiplier
    );
  });

  const total = candidates.length;

  if (
    options?.page !== undefined &&
    options?.pageSize !== undefined &&
    options.pageSize !== "all"
  ) {
    const page = Number.isFinite(options.page)
      ? Math.max(1, Math.floor(options.page))
      : 1;
    const pageSize = Number.isFinite(options.pageSize)
      ? Math.max(1, Math.floor(options.pageSize))
      : 1;
    const start = (page - 1) * pageSize;
    candidates = candidates.slice(start, start + pageSize);
  }

  const summaries = candidates.map((entry) => {
    const summary = buildEnrichedSummary(entry.record);
    if (entry.children.length > 0) {
      const childSummaries = entry.children.map((c) =>
        buildEnrichedSummary(c.record),
      );
      if (childSummaries.length > 1) {
        childSummaries.sort((a, b) => {
          if (sortBy === "name")
            return a.name.localeCompare(b.name) * dirMultiplier;
          if (sortBy === "turn") return (a.turn - b.turn) * dirMultiplier;
          return a.updatedAt.localeCompare(b.updatedAt) * dirMultiplier;
        });
      }
      summary.childSummaries = childSummaries;
    }
    return summary;
  });

  return { playthroughs: summaries, failures, total, tagCounts };
}

/**
 * Strictly read-only tag collector across playthrough JSON files in `dir`.
 * Never creates directories, migrates legacy flat files, quarantines corrupt JSON,
 * syncs images, or probes cover art. Uses the warm record cache when available.
 */
export function listPlaythroughTags(dir: string): string[] {
  const normDir = resolve(dir);
  const tagSet = new Set<string>();
  const collectTags = (rawTags: unknown) => {
    if (!Array.isArray(rawTags)) return;
    for (const raw of rawTags) {
      if (typeof raw !== "string") continue;
      const norm = canonicalizePlaythroughTag(raw);
      if (norm) tagSet.add(norm);
    }
  };

  if (playthroughRecordsCache && playthroughRecordsCacheDir === normDir) {
    for (const p of playthroughRecordsCache.playthroughs) {
      collectTags(p.tags);
    }
    return Array.from(tagSet);
  }

  if (!existsSync(dir)) return [];

  let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const readFileTags = (filePath: string) => {
    const res = readJsonFile(filePath);
    if (res.ok && res.data && typeof res.data === "object") {
      collectTags((res.data as { tags?: unknown }).tags);
    }
  };

  for (const entry of entries) {
    if (isBackupEntryName(entry.name) || isTempEntryName(entry.name)) continue;
    if (entry.isFile() && entry.name.endsWith(".json")) {
      readFileTags(join(dir, entry.name));
      continue;
    }
    if (!entry.isDirectory()) continue;
    const folderDir = join(dir, entry.name);
    const primaryFile = join(folderDir, `${entry.name}.json`);
    if (existsSync(primaryFile)) {
      readFileTags(primaryFile);
      continue;
    }
    try {
      const files = readdirSync(folderDir).filter(
        (f) =>
          f.endsWith(".json") &&
          f !== PLAYTHROUGH_DRAFT_FILENAME &&
          !isBackupEntryName(f) &&
          !isTempEntryName(f),
      );
      for (const file of files) {
        readFileTags(join(folderDir, file));
      }
    } catch {
      /* ignore unreadable subfolder */
    }
  }

  return Array.from(tagSet);
}

/** FULL documents — for readers that genuinely walk the state: the image-orphan sweep (which needs
 *  every message's image references) and the timeline listing. A route handler that only renders
 *  cards must use `listPlaythroughSummaries` instead. */
export function listPlaythroughRecords(
  dir: string,
  options?: { includeTimelineBranches?: boolean },
): PlaythroughRecordList {
  const { playthroughs, failures } = readAllPlaythroughRecords(dir);
  return {
    playthroughs: filterBranches(
      playthroughs,
      options?.includeTimelineBranches === true,
    ),
    failures,
  };
}
