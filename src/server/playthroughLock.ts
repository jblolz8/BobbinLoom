import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";

export type KeyedMutex = {
  withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T>;
  withLocks<T>(keys: Iterable<string>, fn: () => Promise<T> | T): Promise<T>;
  activeCount(): number;
};

/**
 * In-process keyed async mutex built on a promise-chain queue.
 *
 * - Tasks sharing a key execute strictly FIFO; distinct keys run concurrently.
 * - `withLocks` deduplicates and sorts keys lexicographically before acquiring
 *   sequentially, preventing AB/BA deadlocks on multi-record mutations
 *   (e.g., timeline branch family re-parenting during delete).
 * - Uses `AsyncLocalStorage` per mutex instance to fail loudly on re-entrant
 *   acquisition of an already-held key rather than silently deadlocking.
 * - Map entries are cleaned up in `finally` only when the releasing task is
 *   still the queue tail, preventing unbounded Map growth and race-free drain.
 */
export function createKeyedMutex(): KeyedMutex {
  const queues = new Map<string, Promise<void>>();
  const heldStorage = new AsyncLocalStorage<Set<string>>();

  async function withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const held = heldStorage.getStore();
    if (held?.has(key)) {
      throw new Error(
        `Re-entrant lock acquisition detected for key "${key}" — use unlocked internal helpers inside a locked section.`,
      );
    }

    const prev = queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const tail = prev.catch(() => {}).then(() => gate);
    queues.set(key, tail);

    await prev.catch(() => {});
    const nextHeld = new Set(held);
    nextHeld.add(key);
    try {
      return await heldStorage.run(nextHeld, fn);
    } finally {
      release();
      if (queues.get(key) === tail) {
        queues.delete(key);
      }
    }
  }

  async function withLocks<T>(
    keys: Iterable<string>,
    fn: () => Promise<T> | T,
  ): Promise<T> {
    const sorted = Array.from(new Set(keys)).sort();
    const acquire = (idx: number): Promise<T> => {
      if (idx >= sorted.length) {
        return Promise.resolve().then(fn);
      }
      return withLock(sorted[idx], () => acquire(idx + 1));
    };
    return acquire(0);
  }

  return {
    withLock,
    withLocks,
    activeCount: () => queues.size,
  };
}

const playthroughMutex = createKeyedMutex();

export function playthroughLockKey(dir: string, id: string): string {
  return `${resolve(dir)}::${id}`;
}

export function withPlaythroughLock<T>(
  dir: string,
  id: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  return playthroughMutex.withLock(playthroughLockKey(dir, id), fn);
}

export function withPlaythroughLocks<T>(
  dir: string,
  ids: Iterable<string>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const keys = Array.from(ids, (id) => playthroughLockKey(dir, id));
  return playthroughMutex.withLocks(keys, fn);
}

export function activeLockCount(): number {
  return playthroughMutex.activeCount();
}
