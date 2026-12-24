/**
 * A card's brainstorm session and isolated composer draft, on disk beside its record.
 *
 * `data/{characters,scenarios}/<slug>/brainstorm/session.json` and
 * `data/{characters,scenarios}/<slug>/brainstorm/draft.json` — inside the card's own folder,
 * so folder renames carry them and deleting the card quarantines them under `.bak` in the same move.
 * A SUBFOLDER, not a sibling file: `listCharacterTemplates` and `listScenarios` scan `*.json`
 * directly inside a card's folder and quarantine anything that fails schema validation.
 *
 * Keeping `draft.json` separate from `session.json` (ADR-0002 pattern) guarantees hot typing
 * keystrokes never parse or rewrite `session.json` and remain independent of session clears/errors.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteJson } from "./persistence";
import { createKeyedMutex, playthroughLockKey } from "./playthroughLock";
import { CHARACTERS_DIR } from "./store";
import { findFolderContainingId } from "./stores/shared";
import {
  BRAINSTORM_STORAGE_VERSION,
  parseBrainstormDraft,
  parseBrainstormSession,
  type BrainstormDraft,
  type BrainstormSession,
  type BrainstormSessionResponse,
} from "../engine/brainstorm";

export type BrainstormDraftWriteOptions = {
  clientId?: string;
  clientSeq?: number;
};

/** The session file inside an entity's folder (see the note above on why it is a subfolder). */
export function brainstormSessionPath(folder: string): string {
  return join(folder, "brainstorm", "session.json");
}

/** The isolated composer draft sidecar beside `session.json`. */
export function brainstormDraftPath(folder: string): string {
  return join(folder, "brainstorm", "draft.json");
}

function readSessionAtFile(file: string): BrainstormSession | null {
  if (!existsSync(file)) return null;
  try {
    return parseBrainstormSession(
      JSON.parse(readFileSync(file, "utf8")) as unknown,
    );
  } catch {
    // An unreadable session is not a reason to lose the record, or the editor around it.
    return null;
  }
}

export function readBrainstormSession(
  id: string,
  dir: string = CHARACTERS_DIR,
): BrainstormSession | null {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return null;
  return readSessionAtFile(brainstormSessionPath(folder));
}

/**
 * Single-pass reader for `GET /api/{characters,scenarios}/:id/brainstorm`:
 * resolves the entity folder once and transparently merges `brainstorm/draft.json`
 * onto `brainstorm/session.json` (returning `{ messages: [], draft, draftUpdatedAt }`
 * when only `draft.json` exists, or `null` when neither exists).
 */
export function readBrainstormSessionWithDraft(
  id: string,
  dir: string = CHARACTERS_DIR,
): BrainstormSessionResponse | null {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return null;
  const session = readSessionAtFile(brainstormSessionPath(folder));
  const draft = readDraftAtFile(brainstormDraftPath(folder));
  if (!session && !draft) return null;
  if (!session) {
    return {
      v: BRAINSTORM_STORAGE_VERSION,
      updatedAt: draft!.draftUpdatedAt,
      messages: [],
      draft: draft!.draft,
      draftUpdatedAt: draft!.draftUpdatedAt,
    };
  }
  if (!draft) return session;
  return {
    ...session,
    draft: draft.draft,
    draftUpdatedAt: draft.draftUpdatedAt,
  };
}

/** Writes the session, or returns null when no record holds that id (a 404 for the caller rather than a
 *  file for a record that does not exist). */
export function writeBrainstormSession(
  id: string,
  session: BrainstormSession,
  dir: string = CHARACTERS_DIR,
): BrainstormSession | null {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return null;
  const file = brainstormSessionPath(folder);
  mkdirSync(dirname(file), { recursive: true });
  atomicWriteJson(file, session);
  return session;
}

/** True when a file was removed, false when there was nothing to remove. Leaves `draft.json` untouched. */
export function deleteBrainstormSession(
  id: string,
  dir: string = CHARACTERS_DIR,
): boolean {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return false;
  const file = brainstormSessionPath(folder);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

function readDraftAtFile(file: string): BrainstormDraft | null {
  if (!existsSync(file)) return null;
  try {
    return parseBrainstormDraft(
      JSON.parse(readFileSync(file, "utf8")) as unknown,
    );
  } catch {
    return null;
  }
}

const MAX_VALID_DATE_MS = 8_640_000_000_000_000;

function nextMonotonicDraftTimestamp(file: string): string {
  const existing = readDraftAtFile(file);
  const existingMs = existing ? Date.parse(existing.draftUpdatedAt) : Number.NaN;
  const nowMs = Date.now();
  const nextMs =
    Number.isFinite(existingMs) && existingMs < MAX_VALID_DATE_MS
      ? Math.max(nowMs, existingMs + 1)
      : nowMs;
  return new Date(nextMs).toISOString();
}

export function readBrainstormDraft(
  id: string,
  dir: string = CHARACTERS_DIR,
): BrainstormDraft | null {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return null;
  return readDraftAtFile(brainstormDraftPath(folder));
}

const MAX_TRACKED_CLIENT_SEQS = 4096;
const lastAcceptedClientSeq = new Map<string, number>();

function recordClientSeq(key: string, seq: number): void {
  if (lastAcceptedClientSeq.has(key)) {
    lastAcceptedClientSeq.delete(key);
  } else if (lastAcceptedClientSeq.size >= MAX_TRACKED_CLIENT_SEQS) {
    const oldest = lastAcceptedClientSeq.keys().next().value;
    if (oldest !== undefined) lastAcceptedClientSeq.delete(oldest);
  }
  lastAcceptedClientSeq.set(key, seq);
}

/**
 * Executes folder lookup -> optional same-tab sequence gate -> monotonic timestamp -> atomic write
 * synchronously within a single event-loop turn so synchronous card rename (`renameSync`) and
 * deletion (`.bak` quarantine) can never interleave mid-write and recreate a stale slug directory.
 */
function writeBrainstormDraftSyncInternal(
  id: string,
  content: string,
  dir: string,
  options?: BrainstormDraftWriteOptions,
): BrainstormDraft | null {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return null;
  const file = brainstormDraftPath(folder);

  const clientId = options?.clientId;
  const clientSeq = options?.clientSeq;
  const hasSeq =
    typeof clientId === "string" &&
    clientId.length > 0 &&
    typeof clientSeq === "number" &&
    Number.isInteger(clientSeq) &&
    clientSeq > 0;
  const seqKey = hasSeq ? `${playthroughLockKey(dir, id)}::${clientId}` : null;

  if (seqKey !== null && clientSeq !== undefined) {
    const lastSeq = lastAcceptedClientSeq.get(seqKey) ?? 0;
    if (clientSeq <= lastSeq) {
      return (
        readDraftAtFile(file) ?? {
          draft: "",
          draftUpdatedAt: new Date().toISOString(),
        }
      );
    }
  }

  const record: BrainstormDraft = {
    draft: content,
    draftUpdatedAt: nextMonotonicDraftTimestamp(file),
  };
  atomicWriteJson(file, record);
  if (seqKey !== null && clientSeq !== undefined) {
    recordClientSeq(seqKey, clientSeq);
  }
  return record;
}

/**
 * Synchronously writes `{ draft: content, draftUpdatedAt }` atomically to
 * `brainstorm/draft.json` without touching `session.json`.
 * Empty `content` (`""`) is persisted (not unlinked) so multi-device clients
 * holding an older local copy resolve the empty server draft as newer and clear.
 */
export function writeBrainstormDraft(
  id: string,
  content: string,
  dir: string = CHARACTERS_DIR,
  options?: BrainstormDraftWriteOptions,
): BrainstormDraft | null {
  return writeBrainstormDraftSyncInternal(id, content, dir, options);
}

const brainstormDraftMutex = createKeyedMutex();

/**
 * Per-entity serialized writer for `brainstorm/draft.json` using the shared
 * `createKeyedMutex`. Runs lookup + atomic write in one synchronous turn inside
 * `withLock` so card renames/deletes cannot interleave, and rejects stale
 * out-of-order `(clientId, clientSeq)` arrivals from the same tab cleanly.
 */
export function writeBrainstormDraftAsync(
  id: string,
  content: string,
  dir: string = CHARACTERS_DIR,
  options?: BrainstormDraftWriteOptions,
): Promise<BrainstormDraft | null> {
  return brainstormDraftMutex.withLock(playthroughLockKey(dir, id), () =>
    writeBrainstormDraftSyncInternal(id, content, dir, options),
  );
}
