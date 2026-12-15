import {
  addMemoryEvent,
  applyMemoryEmbeddings,
  commitHeadSwipeState,
  deleteMemoryEvent,
  findMemoryEventById,
  getAllMemoryEvents,
  updateMemoryEvent,
  type CreateMemoryEventInput,
  type MemoryEmbeddingUpdate,
  type UpdateMemoryEventPatch,
} from "../engine/engine";
import type { MemoryEvent, Playthrough } from "../schemas";
import type { EmbeddingProvider } from "./provider";
import {
  getPlaythroughRecord,
  mutatePlaythroughAsync,
  updatePlaythroughRecord,
} from "./store";

type ActionFailure = {
  ok: false;
  status: number;
  error: string;
};

export type MemoryEventMutationResult =
  | { ok: true; state: Playthrough; event: MemoryEvent }
  | ActionFailure;

export type MemoryEventDeleteResult =
  | { ok: true; state: Playthrough }
  | ActionFailure;

export type MemoryEventBackfillResult =
  | {
      ok: true;
      state: Playthrough;
      embeddedCount: number;
      skippedCount: number;
      failedCount: number;
      error?: string;
    }
  | ActionFailure;

const BACKFILL_CHUNK_SIZE = 50;

function isValidEmbeddingVector(vector: unknown): vector is number[] {
  return (
    Array.isArray(vector) &&
    vector.length > 0 &&
    vector.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

export async function createMemoryEventAction(
  dataDir: string,
  playthroughId: string,
  input: CreateMemoryEventInput,
  embeddingProvider?: EmbeddingProvider | null,
  signal?: AbortSignal,
): Promise<MemoryEventMutationResult> {
  const summary = input.summary.trim();
  if (!summary) {
    return {
      ok: false,
      status: 400,
      error: "Memory event summary cannot be empty",
    };
  }

  let initial: Playthrough | null = null;
  let didAwaitEmbedding = false;
  let embedding: number[] | undefined;
  let embeddingModel: string | undefined;

  if (embeddingProvider && !signal?.aborted) {
    // Only pre-read when an async embedding call is about to run, so disabled
    // Keyword Only mode reads and parses the playthrough file exactly once.
    initial = getPlaythroughRecord(dataDir, playthroughId);
    if (!initial) {
      return { ok: false, status: 404, error: "Playthrough not found" };
    }
    didAwaitEmbedding = true;
    try {
      const vectors = await embeddingProvider.embedTexts([summary], signal);
      if (isValidEmbeddingVector(vectors[0])) {
        embedding = vectors[0];
        embeddingModel = embeddingProvider.model;
      }
    } catch (error) {
      console.error(
        `createMemoryEventAction: embedding failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  return mutatePlaythroughAsync(dataDir, playthroughId, (target) => {
    if (!target) {
      return {
        result: {
          ok: false as const,
          status: 404,
          error: "Playthrough not found",
        },
      };
    }
    const { playthrough: next, event } = addMemoryEvent(target, {
      ...input,
      summary,
      ...(embedding ? { embedding, embeddingModel } : {}),
    });
    commitHeadSwipeState(next);
    return { state: next, result: { ok: true as const, state: next, event } };
  });
}

export async function updateMemoryEventAction(
  dataDir: string,
  playthroughId: string,
  eventId: string,
  patch: UpdateMemoryEventPatch,
  embeddingProvider?: EmbeddingProvider | null,
  signal?: AbortSignal,
): Promise<MemoryEventMutationResult> {
  if (patch.summary !== undefined && !patch.summary.trim()) {
    return {
      ok: false,
      status: 400,
      error: "Memory event summary cannot be empty",
    };
  }

  const initial = getPlaythroughRecord(dataDir, playthroughId);
  if (!initial) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const existing = findMemoryEventById(initial, eventId);
  if (!existing) {
    return { ok: false, status: 404, error: "Memory event not found" };
  }

  const trimmedSummary =
    patch.summary !== undefined ? patch.summary.trim() : existing.summary;
  const summaryChanged = trimmedSummary !== existing.summary;

  let nextPatch: UpdateMemoryEventPatch = {
    ...patch,
    ...(patch.summary !== undefined ? { summary: trimmedSummary } : {}),
  };

  let didAwaitEmbedding = false;
  if (summaryChanged && embeddingProvider && !signal?.aborted) {
    didAwaitEmbedding = true;
    try {
      const vectors = await embeddingProvider.embedTexts(
        [trimmedSummary],
        signal,
      );
      if (isValidEmbeddingVector(vectors[0])) {
        nextPatch = {
          ...nextPatch,
          embedding: vectors[0],
          embeddingModel: embeddingProvider.model,
        };
      }
    } catch (error) {
      console.error(
        `updateMemoryEventAction: re-embedding failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  return mutatePlaythroughAsync(dataDir, playthroughId, (target) => {
    if (!target) {
      return {
        result: {
          ok: false as const,
          status: 404,
          error: "Playthrough not found",
        },
      };
    }
    const result = updateMemoryEvent(target, eventId, nextPatch);
    if (!result) {
      return {
        result: {
          ok: false as const,
          status: 404,
          error: "Memory event not found",
        },
      };
    }
    commitHeadSwipeState(result.playthrough);
    return {
      state: result.playthrough,
      result: {
        ok: true as const,
        state: result.playthrough,
        event: result.event,
      },
    };
  });
}

export function deleteMemoryEventAction(
  dataDir: string,
  playthroughId: string,
  eventId: string,
): MemoryEventDeleteResult {
  const loaded = getPlaythroughRecord(dataDir, playthroughId);
  if (!loaded) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const { playthrough: next, deleted } = deleteMemoryEvent(loaded, eventId);
  if (!deleted) {
    return { ok: false, status: 404, error: "Memory event not found" };
  }

  commitHeadSwipeState(next);
  updatePlaythroughRecord(dataDir, next);
  return { ok: true, state: next };
}

export async function backfillMemoryEventsAction(
  dataDir: string,
  playthroughId: string,
  embeddingProvider: EmbeddingProvider | null,
  options?: {
    force?: boolean;
    signal?: AbortSignal;
  },
): Promise<MemoryEventBackfillResult> {
  if (!embeddingProvider) {
    return {
      ok: false,
      status: 400,
      error:
        "Embeddings are disabled (Keyword Only). Select an Embeddings provider in Settings -> Providers first.",
    };
  }

  const loaded = getPlaythroughRecord(dataDir, playthroughId);
  if (!loaded) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }

  const allEvents = getAllMemoryEvents(loaded);
  const activeModel = embeddingProvider.model;
  const targets = allEvents.filter((event) => {
    if (options?.force) return true;
    if (!event.embedding || event.embedding.length === 0) return true;
    return event.embeddingModel !== activeModel;
  });

  let skippedCount = allEvents.length - targets.length;
  if (targets.length === 0) {
    return {
      ok: true,
      state: loaded,
      embeddedCount: 0,
      skippedCount,
      failedCount: 0,
    };
  }

  const updates = new Map<string, MemoryEmbeddingUpdate>();
  let failedCount = 0;
  let lastError: string | null = null;

  for (let i = 0; i < targets.length; i += BACKFILL_CHUNK_SIZE) {
    if (options?.signal?.aborted) {
      return { ok: false, status: 499, error: "Request aborted by the client" };
    }
    const chunk = targets.slice(i, i + BACKFILL_CHUNK_SIZE);
    try {
      const vectors = await embeddingProvider.embedTexts(
        chunk.map((e) => e.summary),
        options?.signal,
      );
      for (let j = 0; j < chunk.length; j++) {
        const vector = vectors[j];
        if (isValidEmbeddingVector(vector)) {
          updates.set(chunk[j].id, {
            embedding: vector,
            embeddingModel: activeModel,
            expectedSummary: chunk[j].summary,
          });
        } else {
          failedCount += 1;
          lastError ??= "Embeddings endpoint returned an invalid or empty vector";
        }
      }
    } catch (error) {
      if (options?.signal?.aborted) {
        return {
          ok: false,
          status: 499,
          error: "Request aborted by the client",
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      lastError = message;
      console.error(`backfillMemoryEventsAction: chunk embed failed: ${message}`);
      failedCount += chunk.length;
    }
  }

  if (options?.signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  // If every single target failed with a transport/model error, surface a clear
  // 502 error instead of silently reporting HTTP 200 with failedCount.
  if (updates.size === 0 && failedCount > 0 && lastError) {
    return {
      ok: false,
      status: 502,
      error: `Embedding request failed: ${lastError}`,
    };
  }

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
    const appliedIds = new Set<string>();
    const next = applyMemoryEmbeddings(fresh, updates, appliedIds);
    const staleSkipped = updates.size - appliedIds.size;
    const totalSkipped = skippedCount + staleSkipped;

    return {
      ...(appliedIds.size > 0 ? { state: next } : {}),
      result: {
        ok: true as const,
        state: next,
        embeddedCount: appliedIds.size,
        skippedCount: totalSkipped,
        failedCount,
        ...(failedCount > 0 && lastError ? { error: lastError } : {}),
      },
    };
  });
}
