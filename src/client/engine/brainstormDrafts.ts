/**
 * Pure Brainstorm composer draft persistence, resolution, deletion tombstones,
 * and serialized sync queue.
 *
 * Mirrors Playthroughs' hybrid localStorage + server `draft.json` sidecar design
 * (ADR-0002), kept strictly pure (zero React, zero `fs`, zero runtime `zod`) with
 * injectable storage so every branch is headlessly unit-testable.
 */

export type BrainstormEntityType = "character" | "scenario";

export type BrainstormDraftStorageLike = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export type LocalBrainstormDraft = {
  text: string;
  at: number;
};

export type ServerBrainstormDraft = {
  draft?: string;
  draftUpdatedAt?: string;
} | null | undefined;

export type ResolvedBrainstormDraft = {
  text: string;
  localWins: boolean;
};

export type BrainstormRestoredDraft = {
  token: number;
  text: string;
};

export type BrainstormServerDraftSnapshot = {
  entityId: string;
  loadToken: number;
  draft: string;
  draftUpdatedAt: string;
};

export type SaveBrainstormDraftOptions = {
  keepalive?: boolean;
  clientId?: string;
  clientSeq?: number;
};

export type SaveBrainstormDraftResult = {
  ok: boolean;
  draftUpdatedAt: string;
};

export type SaveBrainstormDraftFn = (
  id: string,
  content: string,
  options?: SaveBrainstormDraftOptions,
) => Promise<unknown>;

export type BrainstormDraftSyncQueue = {
  /** Schedule a serialized server PUT for `id` with `content`. Coalesces rapid calls while one PUT is in flight so a slow pre-send PUT can never overwrite a subsequent empty clear PUT. */
  enqueue: (id: string, content: string) => void;
  /** Immediately dispatch a `keepalive: true` PUT (for `beforeunload`). If a non-keepalive PUT for a different value is already in flight, retains a trailing serialized write for `content` so cancellation or keepalive abort still converges on disk; skips redundant writes when an identical write is already in flight with nothing newer queued. */
  flushKeepalive: (id: string, content: string) => void;
  /** Resolves once in-flight and queued writes settle (for a specific `id` or all entities). */
  whenIdle: (id?: string) => Promise<void>;
  /** True when `id` has an in-flight or queued draft write. */
  hasPending: (id: string) => boolean;
};

export type BrainstormDraftController = {
  entityType: BrainstormEntityType;
  editingId: string | null;
  serverDraft: BrainstormServerDraftSnapshot | null;
  syncQueue: BrainstormDraftSyncQueue;
  tryConsumeServerDraftToken: (loadToken: number) => boolean;
  tryConsumeRestoredDraftToken: (token: number) => boolean;
  /** In-memory fallback draft store for storage-failure resilience and mid-save panel unmount reconciliation. */
  getMemoryDraft: (id: string | null) => string | undefined;
  setMemoryDraft: (id: string | null, text: string) => void;
};

const BRAINSTORM_DRAFT_KEY_PREFIX = "bobbinloom_brainstorm_draft_";

export function brainstormDraftStorageKey(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
): string {
  const suffix = id && id.length > 0 ? id : "new";
  return `${BRAINSTORM_DRAFT_KEY_PREFIX}${entityType}_${suffix}`;
}

export function defaultBrainstormDraftStorage(): BrainstormDraftStorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readLocalBrainstormDraft(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
  storage: BrainstormDraftStorageLike | null = defaultBrainstormDraftStorage(),
): LocalBrainstormDraft | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(brainstormDraftStorageKey(entityType, id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { text?: unknown; at?: unknown };
    if (
      typeof parsed.text !== "string" ||
      !parsed.text ||
      typeof parsed.at !== "number" ||
      !Number.isFinite(parsed.at)
    ) {
      return null;
    }
    return { text: parsed.text, at: parsed.at };
  } catch {
    return null;
  }
}

export function writeLocalBrainstormDraft(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
  text: string,
  storage: BrainstormDraftStorageLike | null = defaultBrainstormDraftStorage(),
  now: number = Date.now(),
): void {
  if (!storage) return;
  const key = brainstormDraftStorageKey(entityType, id);
  try {
    if (text) {
      storage.setItem(key, JSON.stringify({ text, at: now }));
    } else {
      storage.removeItem(key);
    }
  } catch {
    /* ignore storage quota / private-mode failures */
  }
}

export function clearLocalBrainstormDraft(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
  storage: BrainstormDraftStorageLike | null = defaultBrainstormDraftStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(brainstormDraftStorageKey(entityType, id));
  } catch {
    /* ignore storage errors */
  }
}

// ── Deletion Tombstones ──
// Prevents unmounting an open editor right after deleting that card from firing
// a guaranteed 404 `PUT .../brainstorm/draft` flush.
const deletedBrainstormDraftKeys = new Set<string>();

export function markBrainstormDraftDeleted(
  entityType: BrainstormEntityType,
  id: string,
  storage: BrainstormDraftStorageLike | null = defaultBrainstormDraftStorage(),
): void {
  if (!id) return;
  deletedBrainstormDraftKeys.add(brainstormDraftStorageKey(entityType, id));
  clearLocalBrainstormDraft(entityType, id, storage);
}

export function isBrainstormDraftDeleted(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
): boolean {
  if (!id) return false;
  return deletedBrainstormDraftKeys.has(brainstormDraftStorageKey(entityType, id));
}

export function clearBrainstormDraftDeleted(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
): void {
  if (!id) return;
  deletedBrainstormDraftKeys.delete(brainstormDraftStorageKey(entityType, id));
}

/**
 * Migrate a brand-new card's `:new` draft to `:<savedId>` and remove `:new`.
 * Returns the migrated text when a non-empty `:new` draft existed, or `null` otherwise.
 */
export function promoteNewBrainstormDraft(
  entityType: BrainstormEntityType,
  savedId: string,
  storage: BrainstormDraftStorageLike | null = defaultBrainstormDraftStorage(),
  now: number = Date.now(),
): string | null {
  const pending = readLocalBrainstormDraft(entityType, null, storage);
  clearLocalBrainstormDraft(entityType, null, storage);
  if (!pending || !pending.text) {
    return null;
  }
  writeLocalBrainstormDraft(entityType, savedId, pending.text, storage, now);
  return pending.text;
}

/**
 * Newest-timestamp-wins resolution between localStorage and server `draft.json`.
 * When another device sends a message and writes `{ draft: "", draftUpdatedAt: newer }`,
 * server wins with `text: ""` so the caller clears its stale local copy.
 * When the server has no valid timestamp (e.g. 404 / empty), any valid local draft wins.
 */
export function resolveBrainstormDraft(
  entityType: BrainstormEntityType,
  id: string | null | undefined,
  serverDraft: ServerBrainstormDraft,
  storage: BrainstormDraftStorageLike | null = defaultBrainstormDraftStorage(),
): ResolvedBrainstormDraft {
  const local = readLocalBrainstormDraft(entityType, id, storage);
  const serverText =
    typeof serverDraft?.draft === "string" ? serverDraft.draft : "";
  const parsedServerAt = serverDraft?.draftUpdatedAt
    ? Date.parse(serverDraft.draftUpdatedAt)
    : Number.NaN;
  const hasValidServerTimestamp = Number.isFinite(parsedServerAt);

  if (local) {
    if (!hasValidServerTimestamp) {
      return { text: local.text, localWins: true };
    }
    return local.at > parsedServerAt
      ? { text: local.text, localWins: true }
      : { text: serverText, localWins: false };
  }
  return { text: serverText, localWins: false };
}

type EntitySyncSlot = {
  inFlight: Promise<void> | null;
  inFlightContent: string | null;
  hasQueued: boolean;
  queuedContent: string;
};

export type CreateBrainstormDraftSyncQueueOptions = {
  /** Optional tab-scoped client identifier; when provided, every dispatched PUT carries a strictly monotonic per-entity `clientSeq` so out-of-order arrivals (e.g. keepalive vs slow PUT) cannot resurrect stale drafts on disk. */
  clientId?: string;
};

/**
 * Per-entity single-flight coalescing draft sync queue.
 * Guarantees at most one non-keepalive `PUT .../brainstorm/draft` is in flight per entity ID,
 * so a slow pre-send draft PUT can NEVER race or overwrite a later empty clear PUT on disk.
 */
export function createBrainstormDraftSyncQueue(
  saveDraft: SaveBrainstormDraftFn,
  queueOptions?: CreateBrainstormDraftSyncQueueOptions,
): BrainstormDraftSyncQueue {
  const slots = new Map<string, EntitySyncSlot>();
  const seqById = new Map<string, number>();
  const clientId = queueOptions?.clientId;

  function nextSeq(id: string): number {
    const next = (seqById.get(id) ?? 0) + 1;
    seqById.set(id, next);
    return next;
  }

  function buildOptions(
    id: string,
    keepalive?: boolean,
  ): SaveBrainstormDraftOptions | undefined {
    if (!clientId && !keepalive) return undefined;
    return {
      ...(keepalive ? { keepalive: true } : {}),
      ...(clientId ? { clientId, clientSeq: nextSeq(id) } : {}),
    };
  }

  function getSlot(id: string): EntitySyncSlot {
    let slot = slots.get(id);
    if (!slot) {
      slot = {
        inFlight: null,
        inFlightContent: null,
        hasQueued: false,
        queuedContent: "",
      };
      slots.set(id, slot);
    }
    return slot;
  }

  function invokeSave(
    id: string,
    content: string,
    options?: SaveBrainstormDraftOptions,
  ): Promise<unknown> {
    try {
      return Promise.resolve(saveDraft(id, content, options));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function pump(id: string, slot: EntitySyncSlot): void {
    if (slot.inFlight || !slot.hasQueued) return;
    const content = slot.queuedContent;
    slot.hasQueued = false;
    slot.inFlightContent = content;

    const onSettled = () => {
      if (slot.inFlight === run) {
        slot.inFlight = null;
        slot.inFlightContent = null;
      }
      if (slot.hasQueued) {
        pump(id, slot);
      } else if (!slot.inFlight) {
        slots.delete(id);
      }
    };

    const run = invokeSave(id, content, buildOptions(id, false)).then(
      onSettled,
      onSettled,
    );
    slot.inFlight = run;
  }

  return {
    enqueue(id: string, content: string): void {
      if (!id) return;
      const slot = getSlot(id);
      slot.hasQueued = true;
      slot.queuedContent = content;
      pump(id, slot);
    },

    flushKeepalive(id: string, content: string): void {
      if (!id) return;
      const slot = slots.get(id);
      if (slot) {
        if (slot.inFlight) {
          // If the exact same content is already in flight with nothing newer queued,
          // avoid firing a redundant duplicate PUT or scheduling a 3rd trailing write.
          if (!slot.hasQueued && slot.inFlightContent === content) {
            return;
          }
          slot.hasQueued = true;
          slot.queuedContent = content;
        } else {
          slot.hasQueued = false;
        }
      }
      void invokeSave(id, content, buildOptions(id, true)).catch(() => {});
    },

    async whenIdle(id?: string): Promise<void> {
      if (id !== undefined) {
        while (true) {
          const slot = slots.get(id);
          if (!slot || (!slot.inFlight && !slot.hasQueued)) return;
          if (slot.inFlight) {
            await slot.inFlight;
          } else {
            pump(id, slot);
          }
        }
      }
      while (slots.size > 0) {
        const pending: Promise<void>[] = [];
        for (const [key, slot] of slots) {
          if (slot.inFlight) {
            pending.push(slot.inFlight);
          } else if (slot.hasQueued) {
            pump(key, slot);
            if (slot.inFlight) pending.push(slot.inFlight);
          }
        }
        if (pending.length === 0) return;
        await Promise.all(pending);
      }
    },

    hasPending(id: string): boolean {
      const slot = slots.get(id);
      return Boolean(slot && (slot.inFlight || slot.hasQueued));
    },
  };
}
