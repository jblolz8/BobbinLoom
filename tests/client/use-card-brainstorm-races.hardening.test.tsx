import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Dispatch, SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRAINSTORM_MESSAGE_LIMIT,
  BRAINSTORM_STORAGE_VERSION,
  type BrainstormChatMessage,
  type BrainstormSession,
} from "../../src/engine/brainstorm";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import {
  useCardBrainstorm,
  useCharacterBrainstorm,
  type CardBrainstormAdapter,
  type CardBrainstormTurnRequest,
  type CardBrainstormTurnResponse,
} from "../../src/client/hooks/useCharacterBrainstorm";

type TestForm = {
  name: string;
  content: string;
  creatorNotes: string;
  tags: string[];
  summary: string;
  firstMes: string;
  alternateGreetings: string[];
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

type CapturedTurn = {
  request: CardBrainstormTurnRequest<TestForm>;
  deferred: Deferred<CardBrainstormTurnResponse>;
};

const DEFAULT_BRAINSTORM_SETTINGS = {
  includeOriginalCard: false,
  textProviderId: null,
  allowNewSections: true,
  confirmReset: true,
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeForm(overrides: Partial<TestForm> = {}): TestForm {
  return {
    name: "Test Card",
    content: "[Species]: Human\n[Gender]: Female",
    creatorNotes: "Initial notes",
    tags: ["alpha"],
    summary: "Initial summary",
    firstMes: "Hello there.",
    alternateGreetings: ["Greetings."],
    ...overrides,
  };
}

function makeMessage(
  id: string,
  role: "user" | "assistant",
  content: string,
): BrainstormChatMessage {
  return { id, role, content };
}

function makeSession(messages: BrainstormChatMessage[]): BrainstormSession {
  return {
    v: BRAINSTORM_STORAGE_VERSION,
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function extractRequestPath(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.pathname;
  return new URL(input.url, "http://localhost").pathname;
}

/** Deterministic Mulberry32 PRNG for reproducible shuffle order. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fisherYatesShuffle<T>(items: readonly T[], seed: number): T[] {
  const rng = createSeededRng(seed);
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function createMockAdapter(
  overrides: Partial<CardBrainstormAdapter<TestForm>> = {},
) {
  const sendTurn = vi.fn<
    (
      req: CardBrainstormTurnRequest<TestForm>,
    ) => Promise<CardBrainstormTurnResponse>
  >(overrides.sendTurn ?? (async () => ({ reply: "Default reply" })));
  const loadSession = vi.fn<(id: string) => Promise<BrainstormSession | null>>(
    overrides.loadSession ?? (async () => null),
  );
  const saveSession = vi.fn<
    (id: string, messages: unknown[]) => Promise<BrainstormSession>
  >(
    overrides.saveSession ??
      (async (_id, messages) =>
        makeSession(messages as BrainstormChatMessage[])),
  );
  const clearSession = vi.fn<(id: string) => Promise<{ ok: boolean }>>(
    overrides.clearSession ?? (async () => ({ ok: true })),
  );

  const adapter: CardBrainstormAdapter<TestForm> = {
    sendTurn,
    loadSession,
    saveSession,
    clearSession,
    ...(overrides.legacyStorageKey
      ? { legacyStorageKey: overrides.legacyStorageKey }
      : {}),
  };

  return { adapter, sendTurn, loadSession, saveSession, clearSession };
}

function makeAlternatingMessages(count: number): BrainstormChatMessage[] {
  const messages: BrainstormChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const role: "user" | "assistant" = i % 2 === 0 ? "user" : "assistant";
    messages.push(makeMessage(`limit_${i}`, role, `History message ${i}`));
  }
  return messages;
}

function assertNoCrossEntityPersistence(
  calls: Array<[id: string, messages: unknown[]]>,
  entityIds: readonly string[],
) {
  for (const [savedId, savedMessages] of calls) {
    const list = Array.isArray(savedMessages) ? savedMessages : [];
    for (const entry of list) {
      if (typeof entry !== "object" || entry === null) continue;
      const msg = entry as { id?: unknown; content?: unknown };
      const msgId = typeof msg.id === "string" ? msg.id : "";
      const msgContent = typeof msg.content === "string" ? msg.content : "";

      for (const otherId of entityIds) {
        if (otherId === savedId) continue;
        expect(msgId).not.toBe(`${otherId}_u1`);
        expect(msgId).not.toBe(`${otherId}_a1`);
        expect(msgContent).not.toContain(`(${otherId})`);
      }
      if (savedId !== "scen_0") {
        expect(msgContent).not.toBe("Draft on scen_0");
        expect(msgContent).not.toBe("Stale reply 0");
      }
      if (savedId !== "scen_5") {
        expect(msgContent).not.toBe("Draft on scen_5");
      }
    }
  }
}

describe("useCardBrainstorm & useCharacterBrainstorm race hardening", () => {
  beforeEach(() => {
    const defaultFetch = vi.fn<typeof fetch>(async (input, init) => {
      const path = extractRequestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();

      if (path === "/api/settings/brainstorm" && method === "GET") {
        return jsonResponse(DEFAULT_BRAINSTORM_SETTINGS);
      }
      if (path === "/api/settings/brainstorm" && method === "PUT") {
        const patch =
          typeof init?.body === "string" ? JSON.parse(init.body) : {};
        return jsonResponse({ ...DEFAULT_BRAINSTORM_SETTINGS, ...patch });
      }
      return jsonResponse({ error: `Unexpected fetch: ${method} ${path}` }, 404);
    });
    vi.stubGlobal("fetch", defaultFetch);
  });

  afterEach(() => {
    // Unmount before restoring fetch so unmount cleanups stay isolated.
    cleanup();
    vi.unstubAllGlobals();
  });

  it("BUG-209: useCardBrainstorm_NonNullEntitySwitchDuringInFlightTurn_AbortsAndNeverCrossContaminatesSession", async () => {
    // Arrange
    const aU1 = makeMessage("a_u1", "user", "Prompt A");
    const aA1 = makeMessage("a_a1", "assistant", "Reply A");
    const bU1 = makeMessage("b_u1", "user", "Prompt B");
    const bA1 = makeMessage("b_a1", "assistant", "Reply B");

    const loadADeferred = createDeferred<BrainstormSession | null>();
    const loadBDeferred = createDeferred<BrainstormSession | null>();
    const turnADeferred = createDeferred<CardBrainstormTurnResponse>();
    let capturedSignalA: AbortSignal | undefined;

    const { adapter, saveSession } = createMockAdapter({
      loadSession: async (id) => {
        if (id === "scen_a") return loadADeferred.promise;
        if (id === "scen_b") return loadBDeferred.promise;
        return null;
      },
      sendTurn: async (req) => {
        capturedSignalA = req.signal;
        return turnADeferred.promise;
      },
    });

    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

    const { result, rerender } = renderHook(
      ({ editingId }: { editingId: string | null }) =>
        useCardBrainstorm({ editingId, form, setForm, adapter }),
      { initialProps: { editingId: "scen_a" as string | null } },
    );

    await act(async () => {
      loadADeferred.resolve(makeSession([aU1, aA1]));
    });
    await waitFor(() => {
      expect(result.current.aiMessages).toEqual([aU1, aA1]);
    });

    // Act
    let turnAPromise!: Promise<void>;
    act(() => {
      turnAPromise = result.current.handleSendBrainstormMessage(
        "Question for A",
      );
    });
    expect(capturedSignalA).toBeDefined();
    expect(capturedSignalA?.aborted).toBe(false);
    expect(result.current.aiLoading).toBe(true);

    rerender({ editingId: "scen_b" });
    const abortedOnSwitch = capturedSignalA?.aborted;
    const loadingOnSwitch = result.current.aiLoading;

    await act(async () => {
      loadBDeferred.resolve(makeSession([bU1, bA1]));
    });
    await waitFor(() => {
      expect(result.current.aiMessages).toEqual([bU1, bA1]);
    });

    await act(async () => {
      turnADeferred.resolve({ reply: "Answer for A" });
      await turnAPromise;
    });

    // Assert
    expect(abortedOnSwitch).toBe(true);
    expect(loadingOnSwitch).toBe(false);
    expect(result.current.aiMessages).toEqual([bU1, bA1]);

    const contaminatedSaves = saveSession.mock.calls.filter(
      ([id, messages]) => {
        if (id !== "scen_b") return false;
        const serialized = JSON.stringify(messages);
        return (
          serialized.includes("Question for A") ||
          serialized.includes("Answer for A")
        );
      },
    );
    expect(contaminatedSaves).toEqual([]);
  });

  it("BUG-209: useCardBrainstorm_ClearChatDuringInFlightTurn_AbortsAndNeverResurrectsSession", async () => {
    // Arrange
    const bU1 = makeMessage("b_u1", "user", "Existing B question");
    const bA1 = makeMessage("b_a1", "assistant", "Existing B answer");
    const turnBDeferred = createDeferred<CardBrainstormTurnResponse>();
    let capturedSignalB: AbortSignal | undefined;
    const callOrder: string[] = [];

    const { adapter, clearSession } = createMockAdapter({
      loadSession: async (id) =>
        id === "scen_b" ? makeSession([bU1, bA1]) : null,
      sendTurn: async (req) => {
        capturedSignalB = req.signal;
        return turnBDeferred.promise;
      },
      saveSession: async (_id, messages) => {
        callOrder.push("saveSession");
        return makeSession(messages as BrainstormChatMessage[]);
      },
      clearSession: async () => {
        callOrder.push("clearSession");
        return { ok: true };
      },
    });

    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

    const { result } = renderHook(() =>
      useCardBrainstorm({ editingId: "scen_b", form, setForm, adapter }),
    );

    await waitFor(() => {
      expect(result.current.aiMessages).toEqual([bU1, bA1]);
    });

    // Act
    let turnBPromise!: Promise<void>;
    act(() => {
      turnBPromise = result.current.handleSendBrainstormMessage("Before reset");
    });
    expect(capturedSignalB).toBeDefined();
    expect(capturedSignalB?.aborted).toBe(false);

    act(() => {
      result.current.handleRequestClearBrainstormChat();
    });
    expect(result.current.resetConfirmOpen).toBe(true);

    act(() => {
      result.current.handleConfirmClearBrainstormChat(false);
    });
    const abortedAfterClear = capturedSignalB?.aborted;

    await act(async () => {
      turnBDeferred.resolve({ reply: "Ghost reply after reset" });
      await turnBPromise;
    });

    // Assert
    expect(abortedAfterClear).toBe(true);
    expect(clearSession).toHaveBeenCalledWith("scen_b");
    expect(result.current.aiMessages).toEqual([]);
    expect(result.current.aiLoading).toBe(false);
    expect(result.current.aiError).toBeNull();

    const clearIndex = callOrder.indexOf("clearSession");
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(callOrder.slice(clearIndex + 1)).not.toContain("saveSession");
  });

  it.each(["resolve", "reject-error"] as const)(
    "BUG-209: useCardBrainstorm_SwitchToNullDuringInFlightTurn_FencesLateNonAbortRejectionAndResolve (%s)",
    async (lateOutcome) => {
      // Arrange
      const turnDeferred = createDeferred<CardBrainstormTurnResponse>();
      let capturedSignal: AbortSignal | undefined;

      const { adapter, saveSession } = createMockAdapter({
        sendTurn: async (req) => {
          capturedSignal = req.signal;
          return turnDeferred.promise;
        },
      });

      const form = makeForm();
      const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

      const { result, rerender } = renderHook(
        ({ editingId }: { editingId: string | null }) =>
          useCardBrainstorm({ editingId, form, setForm, adapter }),
        { initialProps: { editingId: "scen_12" as string | null } },
      );

      // Act
      let turnPromise!: Promise<void>;
      act(() => {
        turnPromise = result.current.handleSendBrainstormMessage(
          "In-flight before null",
        );
      });
      expect(capturedSignal).toBeDefined();

      rerender({ editingId: null });
      const abortedOnSwitch = capturedSignal?.aborted;

      await act(async () => {
        if (lateOutcome === "resolve") {
          turnDeferred.resolve({ reply: "Late reply" });
        } else {
          turnDeferred.reject(new Error("Late 500"));
        }
        await turnPromise;
      });

      // Assert
      expect(abortedOnSwitch).toBe(true);
      expect(result.current.aiMessages).toEqual([]);
      expect(result.current.aiLoading).toBe(false);
      expect(result.current.aiError).toBeNull();
      expect(result.current.restoredDraft).toBeNull();
      expect(saveSession).not.toHaveBeenCalled();
    },
  );

  it("BUG-209: useCardBrainstorm_Rapid12EntityShuffle_IsolatesSessionsWithoutCrossEntityLeak", async () => {
    // Arrange (Part A: 12 rapid switches with seeded shuffled load resolutions)
    const entityIds = Array.from({ length: 13 }, (_, i) => `scen_${i}`);
    const loadDeferreds = new Map<string, Deferred<BrainstormSession | null>>();
    const sessionsById = new Map<string, BrainstormChatMessage[]>();
    const requestedLoadIds: string[] = [];
    const capturedTurns: CapturedTurn[] = [];

    for (const id of entityIds) {
      loadDeferreds.set(id, createDeferred<BrainstormSession | null>());
      sessionsById.set(id, [
        makeMessage(`${id}_u1`, "user", `User (${id})`),
        makeMessage(`${id}_a1`, "assistant", `Assistant (${id})`),
      ]);
    }

    const { adapter, saveSession } = createMockAdapter({
      loadSession: async (id) => {
        requestedLoadIds.push(id);
        return loadDeferreds.get(id)?.promise ?? null;
      },
      sendTurn: async (req) => {
        const deferred = createDeferred<CardBrainstormTurnResponse>();
        capturedTurns.push({ request: req, deferred });
        return deferred.promise;
      },
    });

    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

    const { result, rerender, unmount } = renderHook(
      ({ editingId }: { editingId: string | null }) =>
        useCardBrainstorm({ editingId, form, setForm, adapter }),
      { initialProps: { editingId: "scen_0" as string | null } },
    );

    // Act (Part A)
    let d0Promise!: Promise<void>;
    act(() => {
      d0Promise = result.current.handleSendBrainstormMessage("Draft on scen_0");
    });

    for (let i = 1; i <= 5; i += 1) {
      rerender({ editingId: `scen_${i}` });
    }

    let d5Promise!: Promise<void>;
    act(() => {
      d5Promise = result.current.handleSendBrainstormMessage("Draft on scen_5");
    });

    for (let i = 6; i <= 12; i += 1) {
      rerender({ editingId: `scen_${i}` });
    }

    expect(requestedLoadIds).toHaveLength(13);
    expect(capturedTurns).toHaveLength(2);
    const d0 = capturedTurns[0]!;
    const d5 = capturedTurns[1]!;

    const d0AbortedAfterSwitch = d0.request.signal.aborted;
    const d5AbortedAfterSwitch = d5.request.signal.aborted;

    const shuffledIds = fisherYatesShuffle(entityIds, 1337);
    await act(async () => {
      for (const id of shuffledIds) {
        loadDeferreds.get(id)!.resolve(makeSession(sessionsById.get(id)!));
        await Promise.resolve();
      }
    });

    await act(async () => {
      d0.deferred.resolve({ reply: "Stale reply 0" });
      d5.deferred.reject(new Error("Stale network"));
      await Promise.all([d0Promise, d5Promise]);
    });

    // Assert (Part A)
    expect(d0AbortedAfterSwitch).toBe(true);
    expect(d5AbortedAfterSwitch).toBe(true);
    expect(result.current.aiMessages).toEqual(sessionsById.get("scen_12"));
    expect(result.current.aiError).toBeNull();
    expect(result.current.aiLoading).toBe(false);
    assertNoCrossEntityPersistence(saveSession.mock.calls, entityIds);

    unmount();
  });

  it("useCardBrainstorm_MessageLimit60Burst_EnforcesMaxLengthAndUserFirst", async () => {
    // Arrange: BRAINSTORM_MESSAGE_LIMIT = 60 boundary across 3 turns
    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();
    const preloaded59 = makeAlternatingMessages(BRAINSTORM_MESSAGE_LIMIT - 1);
    let replySeq = 0;
    const limitAdapter = createMockAdapter({
      loadSession: async (id) =>
        id === "scen_limit" ? makeSession(preloaded59) : null,
      sendTurn: async () => {
        replySeq += 1;
        return { reply: `Limit reply ${replySeq}` };
      },
    });

    const limitHook = renderHook(() =>
      useCardBrainstorm({
        editingId: "scen_limit",
        form,
        setForm,
        adapter: limitAdapter.adapter,
      }),
    );

    await waitFor(() => {
      expect(limitHook.result.current.aiMessages).toHaveLength(
        BRAINSTORM_MESSAGE_LIMIT - 1,
      );
    });
    expect(limitHook.result.current.aiMessages[0]?.role).toBe("user");

    // Act & Assert (Part B: 59 -> 60 -> 61 -> 62+)
    for (let turn = 1; turn <= 3; turn += 1) {
      await act(async () => {
        await limitHook.result.current.handleSendBrainstormMessage(
          `Limit user ${turn}`,
        );
      });
      expect(limitHook.result.current.aiMessages.length).toBeLessThanOrEqual(
        BRAINSTORM_MESSAGE_LIMIT,
      );
      expect(limitHook.result.current.aiMessages[0]?.role).toBe("user");
      expect(limitHook.result.current.aiMessages.at(-1)?.content).toBe(
        `Limit reply ${turn}`,
      );
    }
  });

  it("useCharacterBrainstorm_GlobalAllowNewSectionsFalse_StillForwardsFalseForCharacterCards", async () => {
    // Arrange
    const capturedTurnBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const path = extractRequestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();

      if (path === "/api/settings/brainstorm" && method === "GET") {
        return jsonResponse({
          includeOriginalCard: false,
          textProviderId: null,
          allowNewSections: false,
          confirmReset: true,
        });
      }
      if (path === "/api/characters/char_1/brainstorm" && method === "GET") {
        return jsonResponse(null);
      }
      if (path === "/api/characters/char_1/brainstorm" && method === "PUT") {
        const parsed =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as { messages?: BrainstormChatMessage[] })
            : {};
        return jsonResponse(makeSession(parsed.messages ?? []));
      }
      if (path === "/api/characters/char_1/brainstorm" && method === "DELETE") {
        return jsonResponse({ ok: true });
      }
      if (path === "/api/characters/brainstorm" && method === "POST") {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        capturedTurnBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
        return jsonResponse({ reply: "Character brainstorm reply" });
      }
      return jsonResponse({ error: `Unexpected fetch: ${method} ${path}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

    const { result } = renderHook(() =>
      useCharacterBrainstorm({
        editingId: "char_1",
        template: null,
        form,
        setForm,
        targetFormat: DEFAULT_CHARACTER_FORMAT,
        taxonomyConfig: null,
      }),
    );

    await waitFor(() => {
      expect(result.current.brainstormAllowNewSections).toBe(false);
    });

    // Act
    await act(async () => {
      await result.current.handleSendBrainstormMessage("Refine personality");
    });

    // Assert
    expect(capturedTurnBodies).toHaveLength(1);
    expect(capturedTurnBodies[0]?.allowNewSections).toBe(false);
    expect(result.current.aiError).toBeNull();
  });

  it("useCardBrainstorm_LoadSessionFailure_BlocksPersistMidSessionAndCommitSessionUntilReset", async () => {
    // Arrange
    const { adapter, saveSession, clearSession } = createMockAdapter({
      loadSession: async () => {
        throw new Error("Disk temporarily locked");
      },
      sendTurn: async () => ({ reply: "In-memory reply while disk locked" }),
    });

    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

    const { result } = renderHook(() =>
      useCardBrainstorm({ editingId: "scen_locked", form, setForm, adapter }),
    );

    await waitFor(() => {
      expect(result.current.aiError).toMatch(/Disk temporarily locked/i);
    });

    // Act: send a turn and commitSession while load failure guard is active
    await act(async () => {
      await result.current.handleSendBrainstormMessage("Test message");
    });
    await act(async () => {
      await result.current.commitSession("scen_locked");
    });

    // Assert: saveSession was never called, protecting unreadable history on disk
    expect(result.current.aiMessages).toHaveLength(2);
    expect(saveSession).not.toHaveBeenCalled();

    // Act: explicit user Clear/Reset clears the guard and re-enables saving
    act(() => {
      result.current.handleConfirmClearBrainstormChat(false);
    });
    expect(clearSession).toHaveBeenCalledWith("scen_locked");

    await act(async () => {
      await result.current.handleSendBrainstormMessage("Fresh start");
    });
    expect(saveSession).toHaveBeenCalledTimes(1);
    expect(saveSession).toHaveBeenCalledWith(
      "scen_locked",
      expect.arrayContaining([
        expect.objectContaining({ role: "user", content: "Fresh start" }),
      ]),
    );
  });

  it("useCardBrainstorm_CancelTurnThenLateResolve_RollsBackRestoresDraftAndNeverPersists", async () => {
    // Arrange: sendTurn intentionally ignores AbortSignal and resolves later
    const existingU = makeMessage("u_1", "user", "Prior question");
    const existingA = makeMessage("a_1", "assistant", "Prior answer");
    const turnDeferred = createDeferred<CardBrainstormTurnResponse>();

    const { adapter, saveSession } = createMockAdapter({
      loadSession: async () => makeSession([existingU, existingA]),
      sendTurn: async () => turnDeferred.promise,
    });

    const form = makeForm();
    const setForm: Dispatch<SetStateAction<TestForm>> = vi.fn();

    const { result } = renderHook(() =>
      useCardBrainstorm({ editingId: "scen_cancel", form, setForm, adapter }),
    );

    await waitFor(() => {
      expect(result.current.aiMessages).toEqual([existingU, existingA]);
    });

    // Act: start turn, cancel before it resolves, then resolve late
    let turnPromise!: Promise<void>;
    act(() => {
      turnPromise = result.current.handleSendBrainstormMessage(
        "Cancelled draft prompt",
      );
    });
    expect(result.current.aiLoading).toBe(true);
    expect(result.current.aiMessages).toHaveLength(3);

    act(() => {
      result.current.handleCancelBrainstorm();
    });
    expect(result.current.aiLoading).toBe(false);

    await act(async () => {
      turnDeferred.resolve({ reply: "Late ghost reply after cancel" });
      await turnPromise;
    });

    // Assert: rolled back to prior messages, draft restored, zero persistence
    expect(result.current.aiMessages).toEqual([existingU, existingA]);
    expect(result.current.restoredDraft?.text).toBe("Cancelled draft prompt");
    expect(result.current.aiError).toBeNull();
    expect(saveSession).not.toHaveBeenCalled();
  });
});
