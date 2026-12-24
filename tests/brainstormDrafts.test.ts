import { describe, expect, it, vi } from "vitest";
import {
  brainstormDraftStorageKey,
  clearLocalBrainstormDraft,
  createBrainstormDraftSyncQueue,
  promoteNewBrainstormDraft,
  readLocalBrainstormDraft,
  resolveBrainstormDraft,
  writeLocalBrainstormDraft,
  type BrainstormDraftStorageLike,
  type ServerBrainstormDraft,
} from "../src/client/engine/brainstormDrafts";

function createMemoryStorage(
  initial: Record<string, string> = {},
): BrainstormDraftStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

function createThrowingStorage(): BrainstormDraftStorageLike {
  return {
    getItem: () => {
      throw new Error("SecurityError: storage unavailable");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {
      throw new Error("SecurityError: storage unavailable");
    },
  };
}

type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("brainstormDrafts pure keying, storage & resolution", () => {
  it("formats localStorage keys consistently for character, scenario, and new unsaved cards", () => {
    expect(brainstormDraftStorageKey("character", "char_123")).toBe(
      "bobbinloom_brainstorm_draft_character_char_123",
    );
    expect(brainstormDraftStorageKey("scenario", "scen_456")).toBe(
      "bobbinloom_brainstorm_draft_scenario_scen_456",
    );
    expect(brainstormDraftStorageKey("character", null)).toBe(
      "bobbinloom_brainstorm_draft_character_new",
    );
    expect(brainstormDraftStorageKey("scenario", null)).toBe(
      "bobbinloom_brainstorm_draft_scenario_new",
    );
    expect(brainstormDraftStorageKey("character", "")).toBe(
      "bobbinloom_brainstorm_draft_character_new",
    );
  });

  it("writes, reads, and removes local drafts cleanly, and removes key when text is empty", () => {
    const storage = createMemoryStorage();

    writeLocalBrainstormDraft("character", "char_1", "Give her a pet owl", storage, 1700000000000);
    expect(readLocalBrainstormDraft("character", "char_1", storage)).toEqual({
      text: "Give her a pet owl",
      at: 1700000000000,
    });

    // Empty string removes the key instead of storing empty noise.
    writeLocalBrainstormDraft("character", "char_1", "", storage, 1700000001000);
    expect(readLocalBrainstormDraft("character", "char_1", storage)).toBeNull();
    expect(storage.store.has("bobbinloom_brainstorm_draft_character_char_1")).toBe(false);

    // Explicit clear removes key.
    writeLocalBrainstormDraft("scenario", "scen_1", "Stormy harbor", storage, 1700000002000);
    clearLocalBrainstormDraft("scenario", "scen_1", storage);
    expect(readLocalBrainstormDraft("scenario", "scen_1", storage)).toBeNull();
  });

  it("handles corrupt JSON, invalid fields, null storage, and throwing storage safely without throwing", () => {
    const corrupt = createMemoryStorage({
      bobbinloom_brainstorm_draft_character_c1: "{not valid json",
      bobbinloom_brainstorm_draft_character_c2: JSON.stringify({ text: 123, at: 1 }),
      bobbinloom_brainstorm_draft_character_c3: JSON.stringify({ text: "ok", at: Number.NaN }),
      bobbinloom_brainstorm_draft_character_c4: JSON.stringify({ text: "ok", at: "123" }),
    });

    expect(readLocalBrainstormDraft("character", "c1", corrupt)).toBeNull();
    expect(readLocalBrainstormDraft("character", "c2", corrupt)).toBeNull();
    expect(readLocalBrainstormDraft("character", "c3", corrupt)).toBeNull();
    expect(readLocalBrainstormDraft("character", "c4", corrupt)).toBeNull();
    expect(readLocalBrainstormDraft("character", "c1", null)).toBeNull();

    const throwing = createThrowingStorage();
    expect(readLocalBrainstormDraft("character", "c1", throwing)).toBeNull();
    expect(() =>
      writeLocalBrainstormDraft("character", "c1", "hello", throwing, 1000),
    ).not.toThrow();
    expect(() =>
      clearLocalBrainstormDraft("character", "c1", throwing),
    ).not.toThrow();
  });

  it("promotes :new draft to :<savedId> and deletes :new cleanly", () => {
    const storage = createMemoryStorage();
    writeLocalBrainstormDraft("character", null, "Brand new hero idea %s 100%", storage, 1000);

    const promoted = promoteNewBrainstormDraft("character", "char_saved", storage, 2000);
    expect(promoted).toBe("Brand new hero idea %s 100%");
    expect(readLocalBrainstormDraft("character", null, storage)).toBeNull();
    expect(readLocalBrainstormDraft("character", "char_saved", storage)).toEqual({
      text: "Brand new hero idea %s 100%",
      at: 2000,
    });

    // Promoting when no :new draft exists returns null and leaves existing saved draft untouched.
    expect(promoteNewBrainstormDraft("character", "char_saved", storage, 3000)).toBeNull();
    expect(readLocalBrainstormDraft("character", "char_saved", storage)).toEqual({
      text: "Brand new hero idea %s 100%",
      at: 2000,
    });
  });

  it("resolves newest-timestamp-wins between local and server copies, including multi-device empty server clear", () => {
    const storage = createMemoryStorage();
    const tOlder = Date.parse("2026-12-25T10:00:00.000Z");
    const tNewer = Date.parse("2026-12-25T10:05:00.000Z");

    // 1. Local newer than server -> local wins
    writeLocalBrainstormDraft("character", "char_1", "Local fresh edit", storage, tNewer);
    expect(
      resolveBrainstormDraft(
        "character",
        "char_1",
        { draft: "Older server text", draftUpdatedAt: new Date(tOlder).toISOString() },
        storage,
      ),
    ).toEqual({ text: "Local fresh edit", localWins: true });

    // 2. Server newer than local -> server wins
    writeLocalBrainstormDraft("character", "char_1", "Stale local edit", storage, tOlder);
    expect(
      resolveBrainstormDraft(
        "character",
        "char_1",
        { draft: "Fresher server edit", draftUpdatedAt: new Date(tNewer).toISOString() },
        storage,
      ),
    ).toEqual({ text: "Fresher server edit", localWins: false });

    // 3. Multi-device clear: another device sent message and persisted empty draft with newer timestamp -> server wins with ""
    writeLocalBrainstormDraft("scenario", "scen_1", "Stale draft from laptop", storage, tOlder);
    expect(
      resolveBrainstormDraft(
        "scenario",
        "scen_1",
        { draft: "", draftUpdatedAt: new Date(tNewer).toISOString() },
        storage,
      ),
    ).toEqual({ text: "", localWins: false });

    // 4. Tie timestamp -> server wins (no redundant upload)
    writeLocalBrainstormDraft("character", "char_2", "Same", storage, tNewer);
    expect(
      resolveBrainstormDraft(
        "character",
        "char_2",
        { draft: "Same", draftUpdatedAt: new Date(tNewer).toISOString() },
        storage,
      ),
    ).toEqual({ text: "Same", localWins: false });

    // 5. No local draft -> adopts server text (or "" when server is null)
    expect(
      resolveBrainstormDraft(
        "character",
        "char_no_local",
        { draft: "From server", draftUpdatedAt: new Date(tNewer).toISOString() },
        storage,
      ),
    ).toEqual({ text: "From server", localWins: false });
    expect(
      resolveBrainstormDraft("character", "char_no_local", null, storage),
    ).toEqual({ text: "", localWins: false });
  });

  type BoundaryRow = {
    label: string;
    id: string;
    local: { text: string; at: number };
    serverDraft: ServerBrainstormDraft;
    expectedLocal: { text: string; at: number } | null;
    expectedResolved: { text: string; localWins: boolean };
  };

  const passingBoundaryRows: BoundaryRow[] = [
    {
      label: "valid local at=1000 beats unparseable server draftUpdatedAt",
      id: "c_invalid_server_date",
      local: { text: "valid local", at: 1000 },
      serverDraft: { draft: "server text", draftUpdatedAt: "not-a-date" },
      expectedLocal: { text: "valid local", at: 1000 },
      expectedResolved: { text: "valid local", localWins: true },
    },
    {
      label: "local +1ms beats explicit epoch ISO server draft",
      id: "c_local_plus_1ms",
      local: { text: "local +1ms", at: 1 },
      serverDraft: { draft: "epoch server", draftUpdatedAt: "1970-01-01T00:00:00.000Z" },
      expectedLocal: { text: "local +1ms", at: 1 },
      expectedResolved: { text: "local +1ms", localWins: true },
    },
    {
      label: "stale local loses to server empty clear 1ms newer",
      id: "c_server_1ms_newer",
      local: { text: "stale local", at: 1700000000000 },
      serverDraft: { draft: "", draftUpdatedAt: new Date(1700000000001).toISOString() },
      expectedLocal: { text: "stale local", at: 1700000000000 },
      expectedResolved: { text: "", localWins: false },
    },
  ];

  const bug216BoundaryRows: BoundaryRow[] = [
    {
      label: "epoch at=0 with null server draft preserves local draft",
      id: "c_epoch_null",
      local: { text: "epoch draft", at: 0 },
      serverDraft: null,
      expectedLocal: { text: "epoch draft", at: 0 },
      expectedResolved: { text: "epoch draft", localWins: true },
    },
    {
      label: "epoch at=0 with empty 404 server draft shape preserves local draft",
      id: "c_epoch_404",
      local: { text: "epoch draft", at: 0 },
      serverDraft: { draft: "", draftUpdatedAt: "" },
      expectedLocal: { text: "epoch draft", at: 0 },
      expectedResolved: { text: "epoch draft", localWins: true },
    },
    {
      label: "pre-epoch negative at=-1 with null server draft preserves local draft",
      id: "c_neg_null",
      local: { text: "pre-epoch skew", at: -1 },
      serverDraft: null,
      expectedLocal: { text: "pre-epoch skew", at: -1 },
      expectedResolved: { text: "pre-epoch skew", localWins: true },
    },
    {
      label: "corrupt empty local JSON with far-future timestamp is ignored and defers to server",
      id: "c_empty",
      local: { text: "", at: 9999999999999 },
      serverDraft: { draft: "From device B", draftUpdatedAt: "2026-12-25T10:00:00.000Z" },
      expectedLocal: null,
      expectedResolved: { text: "From device B", localWins: false },
    },
  ];

  it.each(passingBoundaryRows)(
    "resolveBrainstormDraft_EpochZeroNegativeAndCorruptBoundaries_PreservesValidDraft ($label)",
    ({ id, local, serverDraft, expectedLocal, expectedResolved }) => {
      // Arrange
      const storage = createMemoryStorage();
      storage.setItem(brainstormDraftStorageKey("character", id), JSON.stringify(local));

      // Act
      const readBack = readLocalBrainstormDraft("character", id, storage);
      const resolved = resolveBrainstormDraft("character", id, serverDraft, storage);

      // Assert
      expect(readBack).toEqual(expectedLocal);
      expect(resolved).toEqual(expectedResolved);
    },
  );

  it.each(bug216BoundaryRows)(
    "BUG-216: resolveBrainstormDraft_EpochZeroNegativeAndCorruptBoundaries_PreservesValidDraft ($label)",
    ({ id, local, serverDraft, expectedLocal, expectedResolved }) => {
      // Arrange
      const storage = createMemoryStorage();
      storage.setItem(brainstormDraftStorageKey("character", id), JSON.stringify(local));

      // Act
      const readBack = readLocalBrainstormDraft("character", id, storage);
      const resolved = resolveBrainstormDraft("character", id, serverDraft, storage);

      // Assert
      expect(readBack).toEqual(expectedLocal);
      expect(resolved).toEqual(expectedResolved);
    },
  );
});

describe("createBrainstormDraftSyncQueue per-entity serialization", () => {
  it("serializes writes per entity so a slow pre-send PUT never overlaps or overwrites a subsequent empty clear PUT", async () => {
    const started: Array<{ id: string; content: string; keepalive?: boolean }> = [];
    const resolvers: Array<() => void> = [];

    const saveDraft = vi.fn(
      (id: string, content: string, options?: { keepalive?: boolean }) => {
        started.push({ id, content, keepalive: options?.keepalive });
        return new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
      },
    );

    const queue = createBrainstormDraftSyncQueue(saveDraft);

    // 1. Slow pre-send debounced PUT starts immediately.
    queue.enqueue("char_1", "half-typed");
    expect(started).toEqual([{ id: "char_1", content: "half-typed", keepalive: undefined }]);

    // 2. While in flight, user types more and hits Enter (clearing draft to "").
    queue.enqueue("char_1", "full message");
    queue.enqueue("char_1", "");

    // Must NOT have dispatched a second overlapping PUT yet!
    expect(started).toHaveLength(1);
    expect(queue.hasPending("char_1")).toBe(true);

    // 3. Another entity (char_2) is NOT blocked by char_1's slow PUT.
    queue.enqueue("char_2", "other card draft");
    expect(started).toEqual([
      { id: "char_1", content: "half-typed", keepalive: undefined },
      { id: "char_2", content: "other card draft", keepalive: undefined },
    ]);

    // 4. Slow pre-send PUT finishes -> queue coalesces directly to the final "" clear PUT!
    resolvers[0]!();
    await Promise.resolve();
    await Promise.resolve();

    expect(started).toEqual([
      { id: "char_1", content: "half-typed", keepalive: undefined },
      { id: "char_2", content: "other card draft", keepalive: undefined },
      { id: "char_1", content: "", keepalive: undefined },
    ]);

    // Resolve remaining in-flight PUTs
    resolvers[1]!();
    resolvers[2]!();
    await queue.whenIdle();
    expect(queue.hasPending("char_1")).toBe(false);
    expect(queue.hasPending("char_2")).toBe(false);
  });

  it("continues draining queued clear PUT even if the preceding in-flight PUT rejects", async () => {
    const calls: string[] = [];
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: () => void;

    const saveDraft = vi.fn((_id: string, content: string) => {
      calls.push(content);
      if (calls.length === 1) {
        return new Promise<void>((_res, rej) => {
          rejectFirst = rej;
        });
      }
      return new Promise<void>((res) => {
        resolveSecond = res;
      });
    });

    const queue = createBrainstormDraftSyncQueue(saveDraft);
    queue.enqueue("char_1", "stale draft");
    queue.enqueue("char_1", "");

    rejectFirst(new Error("transient network error"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(calls).toEqual(["stale draft", ""]);
    resolveSecond();
    await queue.whenIdle();
  });

  it("dispatches immediate keepalive PUT on flushKeepalive", async () => {
    const saveDraft = vi.fn(async () => ({ ok: true }));
    const queue = createBrainstormDraftSyncQueue(saveDraft);

    queue.flushKeepalive("scen_9", "unsaved on unload");
    expect(saveDraft).toHaveBeenCalledWith("scen_9", "unsaved on unload", {
      keepalive: true,
    });
  });

  it.each<"reject" | "resolve">(["reject", "resolve"])(
    "BUG-213: BrainstormDraftSyncQueue_FlushKeepaliveDuringInFlightAndQueuedClear_PreservesTrailingClearAfterSlowPut (keepalive %s)",
    async (keepaliveOutcome) => {
      // Arrange
      const started: Array<{ id: string; content: string; keepalive?: boolean }> = [];
      const startedAfterD1: boolean[] = [];
      const deferreds: Array<Deferred<void>> = [];
      let d1Resolved = false;

      const saveDraft = vi.fn(
        (id: string, content: string, options?: { keepalive?: boolean }) => {
          started.push({ id, content, keepalive: options?.keepalive });
          startedAfterD1.push(d1Resolved);
          const deferred = createDeferred<void>();
          deferreds.push(deferred);
          // Resolve any trailing PUT beyond d1/d2 immediately so whenIdle() terminates cleanly.
          if (deferreds.length > 2) {
            deferred.resolve();
          }
          return deferred.promise;
        },
      );

      const queue = createBrainstormDraftSyncQueue(saveDraft);

      // Act & Assert — Step 1: slow non-keepalive PUT #1 (d1) starts in flight.
      queue.enqueue("char_1", "half-typed prompt");
      expect(started).toEqual([
        { id: "char_1", content: "half-typed prompt", keepalive: undefined },
      ]);

      // Step 2: intermediate draft and clear queued while d1 is still in flight.
      queue.enqueue("char_1", "intermediate v2");
      queue.enqueue("char_1", "");
      expect(started).toHaveLength(1);
      expect(queue.hasPending("char_1")).toBe(true);

      // Step 3: beforeunload flushKeepalive fires while d1 is still in flight.
      queue.flushKeepalive("char_1", "");
      expect(started).toHaveLength(2);
      expect(started[1]).toEqual({ id: "char_1", content: "", keepalive: true });

      // Step 4: settle d2 first, flush microtasks, then resolve slow d1 and await idle.
      if (keepaliveOutcome === "reject") {
        deferreds[1]!.reject(new Error("aborted"));
      } else {
        deferreds[1]!.resolve();
      }
      await flushMicrotasks();

      d1Resolved = true;
      deferreds[0]!.resolve();
      await queue.whenIdle("char_1");

      // Final contract assertions
      expect(started.some((s) => s.content === "intermediate v2")).toBe(false);
      expect(started.length).toBeGreaterThanOrEqual(3);
      expect(started.at(-1)?.content).toBe("");
      expect(started.at(-1)?.keepalive).toBeFalsy();
      expect(startedAfterD1.at(-1)).toBe(true);
      expect(queue.hasPending("char_1")).toBe(false);
    },
  );

  it("brainstormDraftSyncQueue_Seeded500OpMultiEntityBurst_IsDeterministicCoalescedAndSingleFlight", async () => {
    // Arrange
    const entityIds = [
      ...Array.from({ length: 8 }, (_, i) => `char_${i}`),
      ...Array.from({ length: 8 }, (_, i) => `scen_${i}`),
    ];

    type DispatchEntry = {
      id: string;
      content: string;
      outcome: "sync_throw" | "async_reject" | "resolve";
    };

    type OpenDeferred = {
      id: string;
      deferred: Deferred<void>;
      willReject: boolean;
    };

    async function runSeededBurst(seed: number) {
      const rng = mulberry32(seed);
      const inFlightPerEntity = new Map<string, number>();
      const maxInFlightPerEntity = new Map<string, number>();
      const lastEnqueuedContent = new Map<string, string>();
      const lastDispatchedContent = new Map<string, string>();
      const transcript: DispatchEntry[] = [];
      const openDeferreds: OpenDeferred[] = [];

      for (const id of entityIds) {
        inFlightPerEntity.set(id, 0);
        maxInFlightPerEntity.set(id, 0);
      }

      const decrementInFlight = (id: string): void => {
        inFlightPerEntity.set(id, (inFlightPerEntity.get(id) ?? 0) - 1);
      };

      const saveDraft = (id: string, content: string): Promise<void> => {
        const nextInFlight = (inFlightPerEntity.get(id) ?? 0) + 1;
        inFlightPerEntity.set(id, nextInFlight);
        const prevMax = maxInFlightPerEntity.get(id) ?? 0;
        if (nextInFlight > prevMax) {
          maxInFlightPerEntity.set(id, nextInFlight);
        }
        lastDispatchedContent.set(id, content);

        const roll = rng();
        if (roll < 0.05) {
          transcript.push({ id, content, outcome: "sync_throw" });
          decrementInFlight(id);
          throw new Error(`sync throw ${id}`);
        }

        const willReject = roll < 0.25;
        transcript.push({
          id,
          content,
          outcome: willReject ? "async_reject" : "resolve",
        });
        const deferred = createDeferred<void>();
        openDeferreds.push({ id, deferred, willReject });
        return deferred.promise;
      };

      const queue = createBrainstormDraftSyncQueue(saveDraft);

      for (let op = 0; op < 500; op++) {
        const id = entityIds[Math.floor(rng() * entityIds.length)]!;
        const kind = rng();
        const content =
          kind < 0.25
            ? ""
            : kind < 0.5
              ? `🦊 日本語 ${op}`
              : `draft_${op}_${id}`;
        lastEnqueuedContent.set(id, content);
        queue.enqueue(id, content);

        while (openDeferreds.length >= 8) {
          const pick = Math.floor(rng() * openDeferreds.length);
          const [entry] = openDeferreds.splice(pick, 1);
          decrementInFlight(entry!.id);
          if (entry!.willReject) {
            entry!.deferred.reject(new Error(`async reject ${entry!.id}`));
          } else {
            entry!.deferred.resolve();
          }
          await flushMicrotasks(2);
        }
      }

      // Drain remaining deferreds and any follow-up microtasks from sync throws.
      while (true) {
        await flushMicrotasks(4);
        if (openDeferreds.length === 0) {
          if (!entityIds.some((id) => queue.hasPending(id))) break;
          continue;
        }
        const pick = Math.floor(rng() * openDeferreds.length);
        const [entry] = openDeferreds.splice(pick, 1);
        decrementInFlight(entry!.id);
        if (entry!.willReject) {
          entry!.deferred.reject(new Error(`async reject ${entry!.id}`));
        } else {
          entry!.deferred.resolve();
        }
      }

      await queue.whenIdle();

      const hasPendingById = new Map<string, boolean>();
      for (const id of entityIds) {
        hasPendingById.set(id, queue.hasPending(id));
      }

      return {
        transcript,
        maxInFlightPerEntity,
        lastEnqueuedContent,
        lastDispatchedContent,
        hasPendingById,
      };
    }

    // Act
    const run1 = await runSeededBurst(1337);
    const run2 = await runSeededBurst(1337);

    // Assert
    for (const run of [run1, run2]) {
      expect(run.transcript.length).toBeGreaterThan(0);
      expect(run.transcript.length).toBeLessThan(500);

      for (const id of entityIds) {
        expect(run.maxInFlightPerEntity.get(id)).toBeLessThanOrEqual(1);
        expect(run.hasPendingById.get(id)).toBe(false);
      }

      for (const [id, expectedContent] of run.lastEnqueuedContent) {
        expect(run.lastDispatchedContent.get(id)).toBe(expectedContent);
      }
    }

    expect(run1.transcript).toEqual(run2.transcript);
  });

  it("attaches monotonic clientSeq per entity when clientId is configured and skips redundant flushKeepalive when identical write is already in flight", async () => {
    const dispatches: Array<{
      id: string;
      content: string;
      keepalive?: boolean;
      clientId?: string;
      clientSeq?: number;
    }> = [];
    const deferreds: Array<Deferred<void>> = [];

    const saveDraft = vi.fn(
      (
        id: string,
        content: string,
        options?: { keepalive?: boolean; clientId?: string; clientSeq?: number },
      ) => {
        dispatches.push({
          id,
          content,
          keepalive: options?.keepalive,
          clientId: options?.clientId,
          clientSeq: options?.clientSeq,
        });
        const d = createDeferred<void>();
        deferreds.push(d);
        return d.promise;
      },
    );

    const queue = createBrainstormDraftSyncQueue(saveDraft, {
      clientId: "tab-alpha",
    });

    // 1. In-flight PUT("same") gets clientSeq=1
    queue.enqueue("char_seq", "same");
    expect(dispatches).toEqual([
      {
        id: "char_seq",
        content: "same",
        keepalive: undefined,
        clientId: "tab-alpha",
        clientSeq: 1,
      },
    ]);

    // 2. flushKeepalive with identical in-flight content and nothing newer queued -> no-op (zero duplicate PUT)
    queue.flushKeepalive("char_seq", "same");
    expect(dispatches).toHaveLength(1);

    // 3. Enter clears to "" while PUT("same") is still in flight, then beforeunload fires flushKeepalive("")
    queue.enqueue("char_seq", "");
    queue.flushKeepalive("char_seq", "");
    expect(dispatches).toHaveLength(2);
    expect(dispatches[1]).toEqual({
      id: "char_seq",
      content: "",
      keepalive: true,
      clientId: "tab-alpha",
      clientSeq: 2,
    });

    // 4. Resolve keepalive + slow d1 -> trailing non-keepalive "" gets clientSeq=3
    deferreds[1]!.resolve();
    deferreds[0]!.resolve();
    await flushMicrotasks();
    expect(dispatches).toHaveLength(3);
    expect(dispatches[2]).toEqual({
      id: "char_seq",
      content: "",
      keepalive: undefined,
      clientId: "tab-alpha",
      clientSeq: 3,
    });

    deferreds[2]!.resolve();
    await queue.whenIdle("char_seq");
  });
});
