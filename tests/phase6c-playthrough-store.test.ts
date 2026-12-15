import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/client/api/client";
import type {
  GenerateMessageImageOptions,
  GenerateMessageImageResult,
  ImageGenerationProgress,
  ImagePromptPreview,
} from "../src/client/api/images";
import type {
  SendTurnOptions,
  TokenUsage,
  TurnResponse,
} from "../src/client/api/playthroughs";
import type {
  ProviderConnection,
  ProviderRegistry,
} from "../src/client/api/providers";
import {
  CHAT_PREFERENCE_DEFAULTS,
  type ResolvedChatPreferences,
} from "../src/client/api/settings";
import {
  type DraftStorageLike,
  draftStorageKey,
  writeLocalDraft,
} from "../src/client/engine/playthroughSession";
import { createPlaythroughStore } from "../src/client/stores/playthroughStore";
import type {
  PlaythroughStoreData,
  PlaythroughStoreDeps,
  PlaythroughStoreState,
} from "../src/client/stores/playthroughTypes";
import type { ChatMessage, MessageImage, Playthrough } from "../src/schemas";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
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

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMemoryDraftStorage(): DraftStorageLike & {
  snapshot: () => Record<string, string>;
} {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    snapshot: () => {
      const out: Record<string, string> = {};
      for (const [key, val] of [...map.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        out[key] = val;
      }
      return out;
    },
  };
}

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  overrides?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeImage(
  file: string,
  overrides?: Partial<MessageImage>,
): MessageImage {
  return {
    file,
    prompt: "lantern-lit courtyard",
    providerId: "img_openai",
    model: "gpt-image-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTokenUsage(estimated: number): TokenUsage {
  return {
    estimated,
    contextWindow: 32000,
    breakdown: {
      modules: 100,
      outputFormat: 50,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 50,
      chatHistory: Math.max(0, estimated - 200),
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 0,
    },
  };
}

function makePlaythrough(
  id: string,
  overrides?: Partial<Playthrough>,
): Playthrough {
  return {
    schemaVersion: 2,
    id,
    name: `Story ${id}`,
    branchId: `br_${id}`,
    turn: 1,
    worldState: [],
    playerCharacter: {
      name: "Hero",
      description: "Traveler",
      bodyType: "average",
      appearance: "weathered cloak",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    memoryEvents: [],
    messages: [
      makeMessage(`${id}_m_u1`, "user", `${id} hello`),
      makeMessage(`${id}_m_a1`, "assistant", `${id} opening reply`),
    ],
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeImageConnection(
  id: string,
  apiStyle: "openai" | "a1111",
): ProviderConnection {
  return {
    id,
    label: apiStyle === "a1111" ? "Local Forge" : "Cloud Image",
    baseUrl: "http://127.0.0.1:7860",
    model: apiStyle === "a1111" ? "sdxl-base" : "gpt-image-1",
    temperature: 0.7,
    maxTokens: 1024,
    contextWindow: 4096,
    kind: "image",
    apiStyle,
    hasApiKey: true,
    apiKeyMasked: "sk-***",
  };
}

function makeRegistry(
  connections: ProviderConnection[],
  activeImageProviderId: string,
): ProviderRegistry {
  return {
    activeTextProviderId: "txt_default",
    activeImageProviderId,
    connections,
    warnings: [],
  };
}

function makeStubDeps(options?: {
  chatPrefs?: Partial<ResolvedChatPreferences>;
  draftDebounceMs?: number;
  imageProgressPollMs?: number;
  now?: () => number;
  connections?: ProviderConnection[];
  activeImageProviderId?: string;
}) {
  const storage = createMemoryDraftStorage();
  const chatPrefs: ResolvedChatPreferences = {
    ...CHAT_PREFERENCE_DEFAULTS,
    ...options?.chatPrefs,
  };
  const connections = options?.connections ?? [
    makeImageConnection("img_openai", "openai"),
  ];
  const activeImageProviderId =
    options?.activeImageProviderId ?? connections[0]?.id ?? "";

  const getPlaythrough = vi.fn<PlaythroughStoreDeps["getPlaythrough"]>(
    async (id) => makePlaythrough(id),
  );
  const sendTurn = vi.fn<PlaythroughStoreDeps["sendTurn"]>(
    async (playthroughId, input) => ({
      narrative: `Reply to ${input}`,
      choices: ["Continue"],
      state: makePlaythrough(playthroughId, { turn: 2 }),
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(300),
      rawInput: `${playthroughId}:raw_in`,
      rawOutput: `${playthroughId}:raw_out`,
    }),
  );
  const retryTurn = vi.fn<PlaythroughStoreDeps["retryTurn"]>(
    async (playthroughId) => ({
      narrative: "Retried",
      choices: [],
      state: makePlaythrough(playthroughId, { turn: 2 }),
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(310),
    }),
  );
  const editMessage = vi.fn<PlaythroughStoreDeps["editMessage"]>(async (id) =>
    makePlaythrough(id),
  );
  const truncatePlaythrough = vi.fn<
    PlaythroughStoreDeps["truncatePlaythrough"]
  >(async (id) => makePlaythrough(id));
  const revertToAnchor = vi.fn<PlaythroughStoreDeps["revertToAnchor"]>(
    async (id) => makePlaythrough(id),
  );
  const branchPlaythrough = vi.fn<PlaythroughStoreDeps["branchPlaythrough"]>(
    async (id) => makePlaythrough(`${id}_branch`),
  );
  const resummarizeChapter = vi.fn<PlaythroughStoreDeps["resummarizeChapter"]>(
    async (id) => makePlaythrough(id),
  );
  const worldStateAction = vi.fn<PlaythroughStoreDeps["worldStateAction"]>(
    async (id) => makePlaythrough(id),
  );
  const getContextUsage = vi.fn<PlaythroughStoreDeps["getContextUsage"]>(
    async () => makeTokenUsage(250),
  );
  const saveDraft = vi.fn<PlaythroughStoreDeps["saveDraft"]>(async () => ({
    ok: true,
    draftUpdatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const previewImagePrompt = vi.fn<PlaythroughStoreDeps["previewImagePrompt"]>(
    async () => ({
      prompt: "preview positive",
      negativePrompt: "preview negative",
    }),
  );
  const generateMessageImage = vi.fn<
    PlaythroughStoreDeps["generateMessageImage"]
  >(async (playthroughId, _messageId, opts) => ({
    playthrough: makePlaythrough(playthroughId),
    image: makeImage(`${playthroughId}_generated.png`),
    promptUsed: opts?.promptOverride ?? "used prompt",
    negativeUsed: opts?.negativeOverride ?? "used neg",
  }));
  const deleteMessageImage = vi.fn<PlaythroughStoreDeps["deleteMessageImage"]>(
    async (playthroughId) => ({
      playthrough: makePlaythrough(playthroughId),
    }),
  );
  const saveMessageImageRequest = vi.fn<
    PlaythroughStoreDeps["saveMessageImageRequest"]
  >(async (playthroughId) => ({
    playthrough: makePlaythrough(playthroughId),
  }));
  const fetchImageProgress = vi.fn<PlaythroughStoreDeps["fetchImageProgress"]>(
    async () => ({ active: false }),
  );
  const listProviderConnections = vi.fn<
    PlaythroughStoreDeps["listProviderConnections"]
  >(async () => makeRegistry(connections, activeImageProviderId));
  const setAlwaysDiscardOldImage = vi.fn<(val: boolean) => void>();

  const deps: PlaythroughStoreDeps = {
    getPlaythrough,
    sendTurn,
    retryTurn,
    editMessage,
    truncatePlaythrough,
    revertToAnchor,
    branchPlaythrough,
    resummarizeChapter,
    worldStateAction,
    getContextUsage,
    saveDraft,
    previewImagePrompt,
    generateMessageImage,
    deleteMessageImage,
    saveMessageImageRequest,
    fetchImageProgress,
    listProviderConnections,
    getChatPreferences: () => chatPrefs,
    setAlwaysDiscardOldImage,
    getDraftStorage: () => storage,
    draftDebounceMs: options?.draftDebounceMs ?? 0,
    imageProgressPollMs: options?.imageProgressPollMs ?? 700,
    now: options?.now ?? (() => 1_000_000),
  };

  return {
    deps,
    storage,
    chatPrefs,
    spies: {
      getPlaythrough,
      sendTurn,
      retryTurn,
      branchPlaythrough,
      getContextUsage,
      saveDraft,
      previewImagePrompt,
      generateMessageImage,
      deleteMessageImage,
      saveMessageImageRequest,
      fetchImageProgress,
      listProviderConnections,
      setAlwaysDiscardOldImage,
    },
  };
}

function snapshotStoreData(state: PlaythroughStoreState): PlaythroughStoreData {
  return {
    playthrough: state.playthrough,
    loadingPlaythrough: state.loadingPlaythrough,
    input: state.input,
    oocDirective: state.oocDirective,
    impersonating: state.impersonating,
    choices: state.choices,
    loading: state.loading,
    streamingTurn: state.streamingTurn,
    error: state.error,
    lastPatchInfo: state.lastPatchInfo,
    sendingMessage: state.sendingMessage,
    cancelledNotice: state.cancelledNotice,
    failedNotice: state.failedNotice,
    tokenUsage: state.tokenUsage,
    rawInput: state.rawInput,
    rawOutput: state.rawOutput,
    editingMessageId: state.editingMessageId,
    editDraft: state.editDraft,
    retryTarget: state.retryTarget,
    retryingTarget: state.retryingTarget,
    truncateTarget: state.truncateTarget,
    revertTarget: state.revertTarget,
    branchTarget: state.branchTarget,
    actionLoading: state.actionLoading,
    resummarizingChapterId: state.resummarizingChapterId,
    viewingChapterId: state.viewingChapterId,
    imageGeneratingId: state.imageGeneratingId,
    imagePromptStartedAt: state.imagePromptStartedAt,
    imageGeneratingStartedAt: state.imageGeneratingStartedAt,
    imagePreviewMessageId: state.imagePreviewMessageId,
    imageDeletingId: state.imageDeletingId,
    imagePromptRequest: state.imagePromptRequest,
    imagePromptError: state.imagePromptError,
    imageProgress: state.imageProgress,
    deleteImageTarget: state.deleteImageTarget,
    retryImageTarget: state.retryImageTarget,
    imageRequestEditor: state.imageRequestEditor,
    imageSaving: state.imageSaving,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("phase6c playthrough store", () => {
  it("handleSend_NormalAndContinueTurnContracts_RestoresInputAndHealsStaleDraft", async () => {
    let fakeNow = 2_000_000;
    const { deps, storage, spies } = makeStubDeps({
      draftDebounceMs: 0,
      now: () => fakeNow,
    });
    const store = createPlaythroughStore(deps);

    const pt1 = makePlaythrough("pt_1");
    const pt2 = makePlaythrough("pt_2");
    const pt3 = makePlaythrough("pt_3");

    store.getState().resetTurnState(pt1);
    await flushMicrotasks();

    // 1. Normal send success
    store.getState().setInput("Open the iron gate");
    expect(storage.getItem(draftStorageKey("pt_1"))).toContain(
      "Open the iron gate",
    );
    expect(spies.saveDraft).toHaveBeenCalledWith("pt_1", "Open the iron gate");

    const updatedPt1 = makePlaythrough("pt_1", {
      turn: 2,
      messages: [
        ...pt1.messages,
        makeMessage("pt_1_m_u2", "user", "Open the iron gate"),
        makeMessage("pt_1_m_a2", "assistant", "The iron gate groans open."),
      ],
    });
    spies.sendTurn.mockResolvedValueOnce({
      narrative: "The iron gate groans open.",
      choices: ["Step inside", "Inspect lock"],
      state: updatedPt1,
      applied: ["worldStateAdd:gate_open"],
      rejected: ["invalid_patch"],
      warnings: ["soft warning"],
      tokenUsage: makeTokenUsage(777),
      rawInput: "PROMPT_IN",
      rawOutput: "PROMPT_OUT",
    });

    spies.saveDraft.mockClear();
    await store.getState().handleSend();
    await flushMicrotasks();

    expect(store.getState().playthrough).toEqual(updatedPt1);
    expect(store.getState().choices).toEqual(["Step inside", "Inspect lock"]);
    expect(store.getState().lastPatchInfo).toEqual({
      applied: ["worldStateAdd:gate_open"],
      rejected: ["invalid_patch"],
      warnings: ["soft warning"],
    });
    expect(store.getState().tokenUsage?.estimated).toBe(777);
    expect(store.getState().rawInput).toBe("PROMPT_IN");
    expect(store.getState().rawOutput).toBe("PROMPT_OUT");
    expect(spies.saveDraft).toHaveBeenCalledWith("pt_1", "");
    expect(storage.getItem(draftStorageKey("pt_1"))).toBeNull();

    // 2. Normal send failure restores input & captures rawError from ApiError
    store.getState().setInput("Try risky jump");
    spies.sendTurn.mockRejectedValueOnce(
      new ApiError("Server 500", 500, '{"error":"boom"}'),
    );
    await store.getState().handleSend();

    expect(store.getState().input).toBe("Try risky jump");
    expect(store.getState().loading).toBe(false);
    expect(store.getState().sendingMessage).toBeNull();
    expect(store.getState().failedNotice?.rawError).toBe('{"error":"boom"}');
    expect(store.getState().failedNotice?.message).toBe(
      "Generation failed — your message was restored to the input box.",
    );

    // 3. Continue turn (empty input on assistant message)
    store.getState().setInput("");
    const continueDeferred = createDeferred<TurnResponse>();
    spies.sendTurn.mockImplementationOnce(() => continueDeferred.promise);

    const continuePromise = store.getState().handleSend();
    expect(store.getState().loading).toBe(true);
    expect(store.getState().sendingMessage).toBeNull();
    expect(spies.sendTurn).toHaveBeenLastCalledWith(
      "pt_1",
      expect.any(String),
      true,
      expect.any(AbortSignal),
      expect.objectContaining({
        hideUserMessage: true,
        onStreamEvent: expect.any(Function),
      }),
    );

    continueDeferred.reject(new Error("Upstream dropped"));
    await continuePromise;

    expect(store.getState().input).toBe("");
    expect(store.getState().loading).toBe(false);
    expect(store.getState().failedNotice?.message).toBe(
      "Continue failed — nothing was sent.",
    );

    // 4. setPlaythrough guards
    store.getState().setPlaythrough(null);
    expect(store.getState().playthrough?.id).toBe("pt_1");

    store.getState().setPlaythrough({
      ...updatedPt1,
      id: "pt_other",
      name: "Wrong Story",
    });
    expect(store.getState().playthrough?.id).toBe("pt_1");
    expect(store.getState().playthrough?.name).toBe("Story pt_1");

    store
      .getState()
      .setPlaythrough((prev) =>
        prev ? { ...prev, id: "pt_other", name: "Wrong Updater" } : null,
      );
    expect(store.getState().playthrough?.id).toBe("pt_1");

    store.getState().setPlaythrough({
      ...updatedPt1,
      name: "Same ID Value",
    });
    expect(store.getState().playthrough?.name).toBe("Same ID Value");

    store
      .getState()
      .setPlaythrough((prev) =>
        prev ? { ...prev, name: "Same ID Updater" } : null,
      );
    expect(store.getState().playthrough?.name).toBe("Same ID Updater");

    // 5a. resetTurnState flushes sendingMessage (not empty input) when switching mid-send
    store.getState().setInput("mid-send preserved draft");
    const midSendDeferred = createDeferred<TurnResponse>();
    spies.sendTurn.mockImplementationOnce(() => midSendDeferred.promise);

    const midSendPromise = store.getState().handleSend();
    expect(store.getState().input).toBe("");
    expect(store.getState().sendingMessage).toBe("mid-send preserved draft");
    expect(store.getState().loading).toBe(true);

    spies.saveDraft.mockClear();
    store.getState().resetTurnState(pt2);
    await flushMicrotasks();

    expect(spies.saveDraft).toHaveBeenCalledWith(
      "pt_1",
      "mid-send preserved draft",
    );
    expect(storage.getItem(draftStorageKey("pt_1"))).toContain(
      "mid-send preserved draft",
    );
    expect(store.getState().playthrough?.id).toBe("pt_2");
    expect(store.getState().loading).toBe(false);

    midSendDeferred.reject(new DOMException("aborted", "AbortError"));
    await midSendPromise;

    // 5b. resetTurnState skips flush when skipDraftFlush: true
    store.getState().setInput("do not flush");
    spies.saveDraft.mockClear();
    storage.removeItem(draftStorageKey("pt_2"));

    store.getState().resetTurnState(pt3, [], { skipDraftFlush: true });
    await flushMicrotasks();

    expect(spies.saveDraft).not.toHaveBeenCalledWith("pt_2", expect.anything());
    expect(storage.getItem(draftStorageKey("pt_2"))).toBeNull();

    // 5c. resetTurnState heals stale server draft when local draft timestamp > draftUpdatedAt
    fakeNow = 5_000_000;
    writeLocalDraft("pt_heal", "newer local draft", storage, fakeNow);
    const ptHeal = makePlaythrough("pt_heal", {
      draft: "stale server draft",
      draftUpdatedAt: new Date(1_000_000).toISOString(),
    });
    spies.saveDraft.mockClear();

    store.getState().resetTurnState(ptHeal);
    await flushMicrotasks();

    expect(store.getState().input).toBe("newer local draft");
    expect(spies.saveDraft).toHaveBeenCalledWith(
      "pt_heal",
      "newer local draft",
    );

    // 5d. initialTokenUsage suppresses stale pending getContextUsage and does not trigger a fresh one
    const staleUsageDef = createDeferred<TokenUsage>();
    spies.getContextUsage.mockImplementationOnce(() => staleUsageDef.promise);
    store.getState().refreshContextUsage("pt_heal");

    spies.getContextUsage.mockClear();
    const initialTokenUsage = makeTokenUsage(444);
    store.getState().resetTurnState(ptHeal, [], { initialTokenUsage });

    expect(spies.getContextUsage).not.toHaveBeenCalled();
    expect(store.getState().tokenUsage?.estimated).toBe(444);

    staleUsageDef.resolve(makeTokenUsage(9999));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(444);

    // Also verify cross-ID switch with initialTokenUsage suppresses pending usage & avoids new fetch
    const crossStaleDef = createDeferred<TokenUsage>();
    spies.getContextUsage.mockImplementationOnce(() => crossStaleDef.promise);
    store.getState().refreshContextUsage("pt_heal");

    spies.getContextUsage.mockClear();
    store
      .getState()
      .resetTurnState(pt2, [], { initialTokenUsage: makeTokenUsage(555) });

    expect(spies.getContextUsage).not.toHaveBeenCalled();
    expect(store.getState().tokenUsage?.estimated).toBe(555);

    crossStaleDef.resolve(makeTokenUsage(8888));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(555);
  });

  it("loadPlaythrough_OutOfOrderAndABAInFlightReentry_PreservesDraftAndEpochFences", async () => {
    const fakeNow = 3_000_000;
    const { deps, storage, spies } = makeStubDeps({
      chatPrefs: { imagePromptPreview: false },
      draftDebounceMs: 0,
      now: () => fakeNow,
    });
    const store = createPlaythroughStore(deps);

    const ptA = makePlaythrough("A");
    const ptB = makePlaythrough("B");
    const msgA = ptA.messages[1];

    spies.getPlaythrough.mockResolvedValueOnce(ptA);
    await store.getState().loadPlaythrough("A");
    await flushMicrotasks();
    store.getState().setInput("draft A");
    expect(store.getState().playthrough?.id).toBe("A");
    expect(store.getState().input).toBe("draft A");

    // Out-of-order loads: B then C; reject C -> error set, A & "draft A" stay active; resolve stale B -> ignored
    const defB = createDeferred<Playthrough>();
    const defC = createDeferred<Playthrough>();
    spies.getPlaythrough.mockImplementation((id: string) => {
      if (id === "B") return defB.promise;
      if (id === "C") return defC.promise;
      return Promise.resolve(makePlaythrough(id));
    });

    const loadBPromise = store.getState().loadPlaythrough("B");
    const loadCPromise = store.getState().loadPlaythrough("C");

    defC.reject(new Error("C failed to load"));
    const resC = await loadCPromise;
    expect(resC).toBeNull();
    expect(store.getState().error).toBe("C failed to load");
    expect(store.getState().loadingPlaythrough).toBe(false);
    expect(store.getState().playthrough?.id).toBe("A");
    expect(store.getState().input).toBe("draft A");

    defB.resolve(ptB);
    const resB = await loadBPromise;
    expect(resB).toBeNull();
    expect(store.getState().playthrough?.id).toBe("A");
    expect(store.getState().input).toBe("draft A");
    expect(store.getState().loadingPlaythrough).toBe(false);

    // A -> B -> A re-entry with in-flight turn & image generation
    store.getState().setInput("hello A1");

    const sendA1Def = createDeferred<TurnResponse>();
    const sendA2Def = createDeferred<TurnResponse>();
    let turnSignalA1: AbortSignal | undefined;
    let turnSignalA2: AbortSignal | undefined;
    let sendCallCount = 0;

    spies.sendTurn.mockImplementation(
      (
        _id: string,
        _input: string,
        _choicesEnabled: boolean,
        signal?: AbortSignal,
        _options?: SendTurnOptions,
      ) => {
        sendCallCount += 1;
        if (sendCallCount === 1) {
          turnSignalA1 = signal;
          return sendA1Def.promise;
        }
        turnSignalA2 = signal;
        return sendA2Def.promise;
      },
    );

    const imgA1Def = createDeferred<GenerateMessageImageResult>();
    const imgA2Def = createDeferred<GenerateMessageImageResult>();
    let imgSignalA1: AbortSignal | undefined;
    let imgSignalA2: AbortSignal | undefined;
    let imgCallCount = 0;

    spies.generateMessageImage.mockImplementation(
      (_id: string, _messageId: string, opts?: GenerateMessageImageOptions) => {
        imgCallCount += 1;
        if (imgCallCount === 1) {
          imgSignalA1 = opts?.signal;
          return imgA1Def.promise;
        }
        imgSignalA2 = opts?.signal;
        return imgA2Def.promise;
      },
    );

    const pSendA1 = store.getState().handleSend();
    const pImgA1 = store.getState().handleGenerateImage(msgA);
    await flushMicrotasks();

    expect(turnSignalA1).toBeDefined();
    expect(imgSignalA1).toBeDefined();
    expect(turnSignalA1?.aborted).toBe(false);
    expect(imgSignalA1?.aborted).toBe(false);
    expect(store.getState().loading).toBe(true);
    expect(store.getState().imageGeneratingId).toBe(msgA.id);

    spies.saveDraft.mockClear();
    store.getState().resetTurnState(ptB);
    await flushMicrotasks();

    expect(turnSignalA1?.aborted).toBe(true);
    expect(imgSignalA1?.aborted).toBe(true);
    expect(spies.saveDraft).toHaveBeenCalledWith("A", "hello A1");
    expect(storage.getItem(draftStorageKey("A"))).toContain("hello A1");

    // Re-enter A2
    store.getState().resetTurnState(makePlaythrough("A"));
    await flushMicrotasks();
    expect(store.getState().input).toBe("hello A1");

    const pSendA2 = store.getState().handleSend();
    const pImgA2 = store.getState().handleGenerateImage(msgA);
    await flushMicrotasks();

    expect(turnSignalA2).toBeDefined();
    expect(imgSignalA2).toBeDefined();
    expect(turnSignalA2?.aborted).toBe(false);
    expect(imgSignalA2?.aborted).toBe(false);
    expect(store.getState().loading).toBe(true);
    expect(store.getState().imageGeneratingId).toBe(msgA.id);

    // Settle stale A1 deferreds with AbortError
    sendA1Def.reject(new DOMException("aborted", "AbortError"));
    imgA1Def.reject(new DOMException("aborted", "AbortError"));
    await pSendA1;
    await pImgA1;
    await flushMicrotasks();

    expect(store.getState().loading).toBe(true);
    expect(store.getState().imageGeneratingId).toBe(msgA.id);
    expect(store.getState().cancelledNotice).toBeNull();
    expect(turnSignalA2?.aborted).toBe(false);
    expect(imgSignalA2?.aborted).toBe(false);

    // A2's cancel handlers still abort A2's signals
    store.getState().handleCancel();
    store.getState().handleCancelImage();
    expect(turnSignalA2?.aborted).toBe(true);
    expect(imgSignalA2?.aborted).toBe(true);

    sendA2Def.reject(new DOMException("aborted", "AbortError"));
    imgA2Def.reject(new DOMException("aborted", "AbortError"));
    await pSendA2;
    await pImgA2;
  });

  it("startRetry_AbortReconciliationAndSwitchMidReconcile_ReconcilesOrFencesCleanly", async () => {
    const { deps, spies } = makeStubDeps();
    const store = createPlaythroughStore(deps);

    const msgOld = makeMessage("A_msg_old", "assistant", "Original response");
    const ptA = makePlaythrough("A", {
      messages: [makeMessage("A_m_u1", "user", "Hi"), msgOld],
    });
    store.getState().resetTurnState(ptA);
    await flushMicrotasks();

    // 1. Target message ID replaced on server -> adopt server playthrough & set notice
    store.getState().setRetryTarget(msgOld);
    const retryDef1 = createDeferred<TurnResponse>();
    let retrySig1: AbortSignal | undefined;
    spies.retryTurn.mockImplementationOnce((_id, _msgId, _choices, signal) => {
      retrySig1 = signal;
      return retryDef1.promise;
    });

    const ptReplaced = makePlaythrough("A", {
      messages: [
        makeMessage("A_m_u1", "user", "Hi"),
        makeMessage("A_msg_new", "assistant", "Server finished retry"),
      ],
    });
    spies.getPlaythrough.mockResolvedValueOnce(ptReplaced);

    const retryPromise1 = store.getState().startRetry();
    store.getState().handleCancel();
    expect(retrySig1?.aborted).toBe(true);

    retryDef1.reject(new DOMException("aborted", "AbortError"));
    await retryPromise1;

    expect(
      store.getState().playthrough?.messages.some((m) => m.id === "A_msg_new"),
    ).toBe(true);
    expect(
      store.getState().playthrough?.messages.some((m) => m.id === "A_msg_old"),
    ).toBe(false);
    expect(store.getState().cancelledNotice).toContain(
      "already has the new response",
    );
    expect(store.getState().loading).toBe(false);
    expect(store.getState().retryingTarget).toBeNull();

    // 2. Target message ID still present on server -> keep story & set exact notice
    const msgStillPresent = store.getState().playthrough!.messages[1];
    store.getState().setRetryTarget(msgStillPresent);
    const retryDef2 = createDeferred<TurnResponse>();
    spies.retryTurn.mockImplementationOnce(() => retryDef2.promise);
    spies.getPlaythrough.mockResolvedValueOnce(ptReplaced);

    const retryPromise2 = store.getState().startRetry();
    store.getState().handleCancel();
    retryDef2.reject(new DOMException("aborted", "AbortError"));
    await retryPromise2;

    expect(
      store.getState().playthrough?.messages.some((m) => m.id === "A_msg_new"),
    ).toBe(true);
    expect(store.getState().cancelledNotice).toBe(
      "Retry cancelled — nothing was deleted.",
    );
    expect(store.getState().loading).toBe(false);
    expect(store.getState().retryingTarget).toBeNull();

    // 3. Switch A -> B -> A while reconciliation getPlaythrough(A) is pending
    store.getState().setRetryTarget(msgStillPresent);
    const retryDef3 = createDeferred<TurnResponse>();
    const reconcileDef = createDeferred<Playthrough>();
    spies.retryTurn.mockImplementationOnce(() => retryDef3.promise);
    spies.getPlaythrough.mockImplementationOnce(() => reconcileDef.promise);

    const retryPromise3 = store.getState().startRetry();
    store.getState().handleCancel();
    retryDef3.reject(new DOMException("aborted", "AbortError"));
    await flushMicrotasks();

    expect(spies.getPlaythrough).toHaveBeenLastCalledWith("A");

    // Switch A -> B -> A2 while reconcileDef is pending
    store.getState().resetTurnState(makePlaythrough("B"));
    const ptA2 = makePlaythrough("A", {
      name: "Story A2 Active",
      messages: [
        makeMessage("A_m_u1", "user", "Hi"),
        makeMessage("A_msg_a2", "assistant", "Fresh A2 state"),
      ],
    });
    store.getState().resetTurnState(ptA2);
    store.getState().setCancelledNotice("A2 preserved notice");

    reconcileDef.resolve(
      makePlaythrough("A", {
        name: "Stale Reconciled A1",
        messages: [
          makeMessage("A_m_u1", "user", "Hi"),
          makeMessage("A_msg_stale", "assistant", "Should not clobber"),
        ],
      }),
    );
    await retryPromise3;
    await flushMicrotasks();

    expect(store.getState().playthrough?.name).toBe("Story A2 Active");
    expect(
      store.getState().playthrough?.messages.some((m) => m.id === "A_msg_a2"),
    ).toBe(true);
    expect(store.getState().cancelledNotice).toBe("A2 preserved notice");
  });

  it("imageActions_PreviewProvenanceAutoImageAndSlotFinallyGuards", async () => {
    // Part A: Preview provenance, error preservation, and retry confirmation
    const { deps, spies } = makeStubDeps({
      chatPrefs: { imagePromptPreview: true },
    });
    const store = createPlaythroughStore(deps);

    const ptA = makePlaythrough("A");
    const msgA = ptA.messages[1];
    store.getState().resetTurnState(ptA);
    await flushMicrotasks();

    const previewPayload: ImagePromptPreview = {
      prompt: "composed scene prompt",
      negativePrompt: "composed negative",
      promptDurationMs: 412,
      writerPrompt: "writer raw positive",
      writerNegative: "writer raw negative",
      promptRequest: '{"model":"gpt-4o"}',
      promptResponse: '{"choices":[{"message":"ok"}]}',
      context: { historyMessages: 4, instructionMode: "pov" },
      warnings: ["style clamped"],
    };
    spies.previewImagePrompt.mockResolvedValueOnce(previewPayload);

    await store.getState().handleGenerateImage(msgA);

    expect(store.getState().imagePromptRequest).toEqual({
      message: msgA,
      prompt: "composed scene prompt",
      negativePrompt: "composed negative",
      promptDurationMs: 412,
      writerPrompt: "writer raw positive",
      writerNegative: "writer raw negative",
      promptRequest: '{"model":"gpt-4o"}',
      promptResponse: '{"choices":[{"message":"ok"}]}',
      context: { historyMessages: 4, instructionMode: "pov" },
      warnings: ["style clamped"],
      apiStyle: "openai",
    });
    expect(spies.generateMessageImage).not.toHaveBeenCalled();

    // Confirm fails while modal is open -> sets imagePromptError (NOT failedNotice) and preserves imagePromptRequest
    spies.generateMessageImage.mockRejectedValueOnce(new Error("Render OOM"));
    await store.getState().handleGenerateImage(msgA, {
      promptOverride: "edited",
      negativeOverride: "neg",
    });

    expect(spies.generateMessageImage).toHaveBeenCalledWith(
      "A",
      msgA.id,
      expect.objectContaining({
        promptOverride: "edited",
        negativeOverride: "neg",
        promptDurationMs: 412,
        writerPrompt: "writer raw positive",
        writerNegative: "writer raw negative",
        promptRequest: '{"model":"gpt-4o"}',
        promptResponse: '{"choices":[{"message":"ok"}]}',
      }),
    );
    expect(store.getState().imagePromptError).toBe("Render OOM");
    expect(store.getState().failedNotice).toBeNull();
    expect(store.getState().imagePromptRequest).not.toBeNull();
    expect(store.getState().imageGeneratingId).toBeNull();

    // Retrying confirmation succeeds and clears both
    const ptWithImage = makePlaythrough("A", {
      name: "Story A Rendered",
      messages: [
        ptA.messages[0],
        makeMessage(msgA.id, "assistant", msgA.content, {
          images: [makeImage("rendered.png")],
        }),
      ],
    });
    spies.generateMessageImage.mockResolvedValueOnce({
      playthrough: ptWithImage,
      image: makeImage("rendered.png"),
      promptUsed: "edited",
      negativeUsed: "neg",
    });

    await store.getState().handleGenerateImage(msgA, {
      promptOverride: "edited",
      negativeOverride: "neg",
    });

    expect(store.getState().playthrough).toEqual(ptWithImage);
    expect(store.getState().imagePromptRequest).toBeNull();
    expect(store.getState().imagePromptError).toBeNull();
    expect(store.getState().imageGeneratingId).toBeNull();

    // Part B: maybeAutoGenerateImage gating
    const autoEnv = makeStubDeps({
      chatPrefs: { autoImageAfterTurn: true, imagePromptPreview: false },
    });
    const autoStore = createPlaythroughStore(autoEnv.deps);
    autoStore.getState().resetTurnState(ptA);
    await flushMicrotasks();
    // Session epoch after first resetTurnState is 1
    await autoStore.getState().maybeAutoGenerateImage(
      makeMessage("m_opening", "assistant", "Chapter opening", {
        chapterOpening: true,
      }),
      "A",
      1,
    );
    await autoStore.getState().maybeAutoGenerateImage(
      makeMessage("m_has_img", "assistant", "Already illustrated", {
        images: [makeImage("existing.png")],
      }),
      "A",
      1,
    );
    await autoStore
      .getState()
      .maybeAutoGenerateImage(
        makeMessage("m_stale_epoch", "assistant", "Stale"),
        "A",
        0,
      );
    expect(autoEnv.spies.generateMessageImage).not.toHaveBeenCalled();

    const validAutoMsg = makeMessage("m_valid", "assistant", "Fresh scene");
    await autoStore.getState().maybeAutoGenerateImage(validAutoMsg, "A", 1);
    expect(autoEnv.spies.generateMessageImage).toHaveBeenCalledTimes(1);
    expect(autoEnv.spies.generateMessageImage).toHaveBeenCalledWith(
      "A",
      "m_valid",
      expect.any(Object),
    );

    // Part C: confirmDeleteImage, saveImageRequestBody, resendEditedImageRequest finally guards across A -> B -> A
    const slotEnv = makeStubDeps();
    const slotStore = createPlaythroughStore(slotEnv.deps);
    const img1 = makeImage("f1.png", { request: '{"prompt":"p1"}' });
    const img2 = makeImage("f2.png", { request: '{"prompt":"p2"}' });
    const msgA1 = makeMessage("A_m1", "assistant", "Scene 1", {
      images: [img1],
    });
    const msgA2 = makeMessage("A_m2", "assistant", "Scene 2", {
      images: [img2],
    });
    const ptA1 = makePlaythrough("A", { messages: [msgA1] });
    const ptB = makePlaythrough("B");
    const ptA2 = makePlaythrough("A", { messages: [msgA2] });

    // C1: confirmDeleteImage fence
    slotStore.getState().resetTurnState(ptA1);
    await flushMicrotasks();
    slotStore.getState().requestDeleteImage(msgA1, "f1.png");
    const delDef1 = createDeferred<{ playthrough: Playthrough }>();
    const delDef2 = createDeferred<{ playthrough: Playthrough }>();
    slotEnv.spies.deleteMessageImage
      .mockImplementationOnce(() => delDef1.promise)
      .mockImplementationOnce(() => delDef2.promise);

    const pDel1 = slotStore.getState().confirmDeleteImage();
    expect(slotStore.getState().imageDeletingId).toBe("A_m1");

    slotStore.getState().resetTurnState(ptB);
    slotStore.getState().resetTurnState(ptA2);
    await flushMicrotasks();

    slotStore.getState().requestDeleteImage(msgA2, "f2.png");
    const pDel2 = slotStore.getState().confirmDeleteImage();
    expect(slotStore.getState().imageDeletingId).toBe("A_m2");

    delDef1.resolve({ playthrough: ptA1 });
    await pDel1;
    await flushMicrotasks();
    expect(slotStore.getState().imageDeletingId).toBe("A_m2");

    delDef2.resolve({
      playthrough: makePlaythrough("A", {
        messages: [makeMessage("A_m2", "assistant", "Scene 2", { images: [] })],
      }),
    });
    await pDel2;
    expect(slotStore.getState().imageDeletingId).toBeNull();

    // C2: saveImageRequestBody fence
    slotStore.getState().resetTurnState(ptA1);
    await flushMicrotasks();
    await slotStore.getState().openImageRequestEditor(msgA1, "f1.png");

    const saveDef1 = createDeferred<{ playthrough: Playthrough }>();
    const saveDef2 = createDeferred<{ playthrough: Playthrough }>();
    slotEnv.spies.saveMessageImageRequest
      .mockImplementationOnce(() => saveDef1.promise)
      .mockImplementationOnce(() => saveDef2.promise);

    const pSave1 = slotStore
      .getState()
      .saveImageRequestBody('{"prompt":"save1"}');
    expect(slotStore.getState().imageSaving).toBe(true);

    slotStore.getState().resetTurnState(ptB);
    slotStore.getState().resetTurnState(ptA2);
    await flushMicrotasks();

    await slotStore.getState().openImageRequestEditor(msgA2, "f2.png");
    const pSave2 = slotStore
      .getState()
      .saveImageRequestBody('{"prompt":"save2"}');
    expect(slotStore.getState().imageSaving).toBe(true);

    saveDef1.resolve({ playthrough: ptA1 });
    await pSave1;
    await flushMicrotasks();
    expect(slotStore.getState().imageSaving).toBe(true);
    expect(slotStore.getState().imageRequestEditor?.file).toBe("f2.png");

    saveDef2.resolve({ playthrough: ptA2 });
    await pSave2;
    expect(slotStore.getState().imageSaving).toBe(false);
    expect(slotStore.getState().imageRequestEditor).toBeNull();

    // C3: resendEditedImageRequest fence
    slotStore.getState().resetTurnState(ptA1);
    await flushMicrotasks();
    await slotStore.getState().openImageRequestEditor(msgA1, "f1.png");

    const resendSaveDef1 = createDeferred<{ playthrough: Playthrough }>();
    const resendSaveDef2 = createDeferred<{ playthrough: Playthrough }>();
    slotEnv.spies.saveMessageImageRequest
      .mockImplementationOnce(() => resendSaveDef1.promise)
      .mockImplementationOnce(() => resendSaveDef2.promise);

    const pResend1 = slotStore
      .getState()
      .resendEditedImageRequest('{"prompt":"resend1"}');
    expect(slotStore.getState().imageSaving).toBe(true);

    slotStore.getState().resetTurnState(ptB);
    slotStore.getState().resetTurnState(ptA2);
    await flushMicrotasks();

    await slotStore.getState().openImageRequestEditor(msgA2, "f2.png");
    const pResend2 = slotStore
      .getState()
      .resendEditedImageRequest('{"prompt":"resend2"}');
    expect(slotStore.getState().imageSaving).toBe(true);

    resendSaveDef1.resolve({ playthrough: ptA1 });
    await pResend1;
    await flushMicrotasks();
    expect(slotStore.getState().imageSaving).toBe(true);

    resendSaveDef2.resolve({ playthrough: ptA2 });
    await pResend2;
    await flushMicrotasks();
    expect(slotStore.getState().imageSaving).toBe(false);

    // Part D: resendEditedImageRequest with alwaysDiscardOldImage: true clears imageSaving BEFORE runImageRetry
    const resendEnv = makeStubDeps({
      chatPrefs: { alwaysDiscardOldImage: true },
    });
    const resendStore = createPlaythroughStore(resendEnv.deps);
    resendStore.getState().resetTurnState(ptA1);
    await flushMicrotasks();

    await resendStore.getState().openImageRequestEditor(msgA1, "f1.png");
    resendEnv.spies.generateMessageImage.mockClear();

    const saveErr = await resendStore
      .getState()
      .resendEditedImageRequest('{"prompt":"edited resend"}');
    await flushMicrotasks();

    expect(saveErr).toBeNull();
    expect(resendStore.getState().imageSaving).toBe(false);
    expect(resendEnv.spies.generateMessageImage).toHaveBeenCalledTimes(1);
    expect(resendEnv.spies.generateMessageImage).toHaveBeenCalledWith(
      "A",
      "A_m1",
      expect.objectContaining({
        rawRequest: '{"prompt":"edited resend"}',
        replaceFile: "f1.png",
      }),
    );
  });

  it("playthroughStore_SeededInterleavedTurnRetryImageSwitchSoak_IsDeterministicAndLeakFree", async () => {
    type PendingEntry = {
      id: number;
      kind: string;
      playthroughId: string;
      isAborted: () => boolean;
      settle: (mode: "resolve" | "reject" | "abort") => void;
    };

    const runSoak = async (seed: number) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_700_000_000_000);
      try {
        const rng = createRng(seed);
        const ids = ["pt_0", "pt_1", "pt_2", "pt_3"] as const;
        const idIndex = (id: string): number =>
          ids.indexOf(id as (typeof ids)[number]);
        const eventLog: string[] = [];
        const pending: PendingEntry[] = [];
        let seq = 0;
        let deferredCounter = 0;
        let activeImageStyle: "openai" | "a1111" = "openai";

        const buildSoakPlaythrough = (id: string, turn = 1): Playthrough => {
          const tag = `${id}:turn:${turn}`;
          return makePlaythrough(id, {
            turn,
            messages: [
              makeMessage(`${id}_m_${++seq}`, "user", `u:${tag}`),
              makeMessage(`${id}_m_${++seq}`, "assistant", `a:${tag}`, {
                images: [makeImage(`${id}_img_${++seq}.png`)],
                patchInfo: {
                  applied: [`${id}:patch`],
                  rejected: [],
                  warnings: [],
                },
              }),
            ],
          });
        };

        const enqueueDeferred = <T>(
          kind: string,
          playthroughId: string,
          signal: AbortSignal | undefined,
          buildValue: () => T,
        ): Promise<T> => {
          const def = createDeferred<T>();
          const id = ++deferredCounter;
          pending.push({
            id,
            kind,
            playthroughId,
            isAborted: () => Boolean(signal?.aborted),
            settle: (mode) => {
              eventLog.push(`settle:${id}:${kind}:${playthroughId}:${mode}`);
              if (mode === "abort") {
                def.reject(new DOMException("aborted", "AbortError"));
              } else if (mode === "reject") {
                def.reject(new Error(`${kind} failed`));
              } else {
                def.resolve(buildValue());
              }
            },
          });
          eventLog.push(`spawn:${id}:${kind}:${playthroughId}`);
          return def.promise;
        };

        const openAiConn = makeImageConnection("img_openai", "openai");
        const a1111Conn = makeImageConnection("img_a1111", "a1111");

        const { deps, storage } = makeStubDeps({
          chatPrefs: { imagePromptPreview: false, autoImageAfterTurn: false },
          draftDebounceMs: 300,
          imageProgressPollMs: 700,
          now: () => Date.now(),
        });

        const soakDeps: PlaythroughStoreDeps = {
          ...deps,
          getPlaythrough: (id) =>
            enqueueDeferred("getPlaythrough", id, undefined, () =>
              buildSoakPlaythrough(id),
            ),
          getContextUsage: (id) => {
            const idx = idIndex(id);
            const est = (idx + 1) * 10000 + (++seq % 500);
            return enqueueDeferred("getContextUsage", id, undefined, () =>
              makeTokenUsage(est),
            );
          },
          sendTurn: (id, input, _choicesEnabled, signal) => {
            const idx = idIndex(id);
            const est = (idx + 1) * 10000 + (++seq % 500);
            const nextState = buildSoakPlaythrough(id, 2);
            return enqueueDeferred("sendTurn", id, signal, () => ({
              narrative: `reply:${id}:${input}`,
              choices: [`choice:${id}`],
              state: nextState,
              applied: [`${id}:applied`],
              rejected: [],
              warnings: [],
              tokenUsage: makeTokenUsage(est),
              rawInput: `${id}:in`,
              rawOutput: `${id}:out`,
            }));
          },
          retryTurn: (id, _msgId, _choicesEnabled, signal) => {
            const idx = idIndex(id);
            const est = (idx + 1) * 10000 + (++seq % 500);
            const nextState = buildSoakPlaythrough(id, 3);
            return enqueueDeferred("retryTurn", id, signal, () => ({
              narrative: `retry:${id}`,
              choices: [`retryChoice:${id}`],
              state: nextState,
              applied: [`${id}:retryApplied`],
              rejected: [],
              warnings: [],
              tokenUsage: makeTokenUsage(est),
              rawInput: `${id}:retry_in`,
              rawOutput: `${id}:retry_out`,
            }));
          },
          listProviderConnections: () => {
            const style = activeImageStyle;
            const activeId = style === "a1111" ? a1111Conn.id : openAiConn.id;
            return enqueueDeferred(
              "listProviderConnections",
              "global",
              undefined,
              () => makeRegistry([openAiConn, a1111Conn], activeId),
            );
          },
          previewImagePrompt: (id, _msgId, _pid, signal) =>
            enqueueDeferred("previewImagePrompt", id, signal, () => ({
              prompt: `${id}:prompt`,
              negativePrompt: `${id}:neg`,
            })),
          generateMessageImage: (id, messageId, opts) =>
            enqueueDeferred("generateMessageImage", id, opts?.signal, () => ({
              playthrough: makePlaythrough(id, {
                messages: [
                  makeMessage(`${id}_m_${++seq}`, "user", `u:${id}`),
                  makeMessage(messageId, "assistant", `a:${id}`, {
                    images: [makeImage(`${id}_img_${++seq}.png`)],
                  }),
                ],
              }),
              image: makeImage(`${id}_img_${++seq}.png`),
              promptUsed: `${id}:used`,
              negativeUsed: `${id}:neg`,
            })),
          fetchImageProgress: (connectionId, signal) =>
            enqueueDeferred("fetchImageProgress", connectionId, signal, () => ({
              active: true,
              progress: 0.5,
              step: 10,
              steps: 20,
            })),
          deleteMessageImage: (id, messageId) =>
            enqueueDeferred("deleteMessageImage", id, undefined, () => ({
              playthrough: makePlaythrough(id, {
                messages: [
                  makeMessage(`${id}_m_${++seq}`, "user", `u:${id}`),
                  makeMessage(messageId, "assistant", `a:${id}`, {
                    images: [],
                  }),
                ],
              }),
            })),
          branchPlaythrough: (id) => {
            const nextId = ids[(idIndex(id) + 1) % ids.length];
            return enqueueDeferred("branchPlaythrough", id, undefined, () =>
              buildSoakPlaythrough(nextId, 1),
            );
          },
          saveDraft: (id) =>
            enqueueDeferred("saveDraft", id, undefined, () => ({
              ok: true,
              draftUpdatedAt: new Date(Date.now()).toISOString(),
            })),
        };

        const store = createPlaythroughStore(soakDeps);

        const assertNoCrossIdClobber = () => {
          const s = store.getState();
          const pt = s.playthrough;
          if (!pt) {
            expect(s.loading).toBe(false);
            expect(s.imageGeneratingId).toBeNull();
            expect(s.imageDeletingId).toBeNull();
            expect(s.actionLoading).toBe(false);
            expect(s.tokenUsage).toBeNull();
            return;
          }

          const idx = idIndex(pt.id);
          expect(idx).toBeGreaterThanOrEqual(0);
          expect(pt.name).toBe(`Story ${pt.id}`);
          for (const message of pt.messages) {
            expect(message.id.startsWith(`${pt.id}_`)).toBe(true);
            for (const image of message.images ?? []) {
              expect(image.file.startsWith(`${pt.id}_`)).toBe(true);
            }
          }
          if (s.tokenUsage !== null) {
            expect(Math.floor(s.tokenUsage.estimated / 10000)).toBe(idx + 1);
          }
          if (s.rawInput !== null) {
            expect(s.rawInput.startsWith(`${pt.id}:`)).toBe(true);
          }
          if (s.rawOutput !== null) {
            expect(s.rawOutput.startsWith(`${pt.id}:`)).toBe(true);
          }
          if (s.retryingTarget !== null) {
            expect(s.retryingTarget.messageId.startsWith(`${pt.id}_`)).toBe(
              true,
            );
          }
          if (s.imageGeneratingId !== null) {
            expect(s.imageGeneratingId.startsWith(`${pt.id}_`)).toBe(true);
          }
          if (s.imageDeletingId !== null) {
            expect(s.imageDeletingId.startsWith(`${pt.id}_`)).toBe(true);
          }
          if (s.deleteImageTarget !== null) {
            expect(s.deleteImageTarget.messageId.startsWith(`${pt.id}_`)).toBe(
              true,
            );
          }
          if (s.retryTarget !== null) {
            expect(s.retryTarget.id.startsWith(`${pt.id}_`)).toBe(true);
          }
          if (s.branchTarget !== null) {
            expect(s.branchTarget.id.startsWith(`${pt.id}_`)).toBe(true);
          }
          if (s.lastPatchInfo.applied.length > 0) {
            expect(
              s.lastPatchInfo.applied.every((item) =>
                item.startsWith(`${pt.id}:`),
              ),
            ).toBe(true);
          }
        };

        for (let step = 0; step < 150; step += 1) {
          const targetId = ids[Math.floor(rng() * ids.length)];
          const op = step === 0 ? 0 : Math.floor(rng() * 10);
          const current = store.getState();

          if (op === 0) {
            const skipDraftFlush = rng() < 0.25;
            eventLog.push(`step:${step}:load:${targetId}:${skipDraftFlush}`);
            void store.getState().loadPlaythrough(targetId, { skipDraftFlush });
          } else if (op === 1) {
            const nextInput = rng() < 0.2 ? "" : `draft_${step}`;
            eventLog.push(`step:${step}:setInput:${nextInput}`);
            store.getState().setInput(nextInput);
          } else if (op === 2) {
            eventLog.push(`step:${step}:handleSend`);
            void store.getState().handleSend();
          } else if (op === 3) {
            eventLog.push(`step:${step}:cancel`);
            store.getState().handleCancel();
            store.getState().handleCancelImage();
          } else if (op === 4) {
            const assistantMsg = current.playthrough?.messages.find(
              (m) => m.role === "assistant",
            );
            if (assistantMsg) {
              eventLog.push(`step:${step}:startRetry:${assistantMsg.id}`);
              store.getState().setRetryTarget(assistantMsg);
              void store.getState().startRetry();
            } else {
              eventLog.push(`step:${step}:startRetry:skip`);
            }
          } else if (op === 5) {
            const assistantMsg = current.playthrough?.messages.find(
              (m) => m.role === "assistant",
            );
            if (assistantMsg) {
              activeImageStyle = rng() < 0.5 ? "openai" : "a1111";
              eventLog.push(
                `step:${step}:genImage:${activeImageStyle}:${assistantMsg.id}`,
              );
              void store.getState().handleGenerateImage(assistantMsg);
            } else {
              eventLog.push(`step:${step}:genImage:skip`);
            }
          } else if (op === 6) {
            const imgMsg = current.playthrough?.messages.find(
              (m) => (m.images?.length ?? 0) > 0,
            );
            const firstImg = imgMsg?.images?.[0];
            if (imgMsg && firstImg) {
              eventLog.push(
                `step:${step}:deleteImage:${imgMsg.id}:${firstImg.file}`,
              );
              store.getState().requestDeleteImage(imgMsg, firstImg.file);
              void store.getState().confirmDeleteImage();
            } else {
              eventLog.push(`step:${step}:deleteImage:skip`);
            }
          } else if (op === 7) {
            const branchMsg = current.playthrough?.messages[0];
            if (branchMsg) {
              eventLog.push(`step:${step}:branch:${branchMsg.id}`);
              store.getState().setBranchTarget(branchMsg);
              void store.getState().confirmBranch(`branch_${step}`);
            } else {
              eventLog.push(`step:${step}:branch:skip`);
            }
          } else if (op === 8) {
            const ms = [150, 300, 700][Math.floor(rng() * 3)];
            eventLog.push(`step:${step}:timer:${ms}`);
            vi.advanceTimersByTime(ms);
          } else {
            if (pending.length > 0) {
              const pickIdx = Math.floor(rng() * pending.length);
              const [picked] = pending.splice(pickIdx, 1);
              const mode: "resolve" | "reject" | "abort" = picked.isAborted()
                ? "abort"
                : rng() < 0.15
                  ? "reject"
                  : "resolve";
              picked.settle(mode);
            } else {
              eventLog.push(`step:${step}:settle:empty`);
            }
          }

          await flushMicrotasks(4);
          assertNoCrossIdClobber();
        }

        // Drain all remaining deferreds cleanly
        let drainGuard = 0;
        while (pending.length > 0 && drainGuard < 500) {
          drainGuard += 1;
          const batch = pending.splice(0, pending.length).reverse();
          for (const item of batch) {
            item.settle(item.isAborted() ? "abort" : "resolve");
          }
          await flushMicrotasks(6);
          assertNoCrossIdClobber();
        }
        expect(pending.length).toBe(0);

        const finalSnapshot = snapshotStoreData(store.getState());
        const draftSnapshot = storage.snapshot();

        store.getState().resetForTests();
        await flushMicrotasks(4);
        expect(vi.getTimerCount()).toBe(0);

        return { finalSnapshot, draftSnapshot, eventLog };
      } finally {
        vi.useRealTimers();
      }
    };

    const run1 = await runSoak(0x1337beef);
    const run2 = await runSoak(0x1337beef);

    expect(run1.eventLog.length).toBeGreaterThan(150);
    expect(run1.finalSnapshot).toEqual(run2.finalSnapshot);
    expect(run1.draftSnapshot).toEqual(run2.draftSnapshot);
    expect(run1.eventLog).toEqual(run2.eventLog);
  });

  it("BUG-073: playthroughStore_MidFlightResetForTests_PreventsTimerLeaksAndPostResetClobber", async () => {
    vi.useFakeTimers();
    try {
      // Sub-case A1: Direct fresh-store loadPlaythrough collision across resetForTests()
      const envA1 = makeStubDeps();
      const storeA1 = createPlaythroughStore(envA1.deps);

      const staleDefA1 = createDeferred<Playthrough>();
      const freshDefA1 = createDeferred<Playthrough>();
      envA1.spies.getPlaythrough.mockImplementation((id: string) => {
        if (id === "pt_stale") return staleDefA1.promise;
        if (id === "pt_fresh") return freshDefA1.promise;
        return Promise.resolve(makePlaythrough(id));
      });

      const pStaleA1 = storeA1.getState().loadPlaythrough("pt_stale");
      storeA1.getState().resetForTests();
      const pFreshA1 = storeA1.getState().loadPlaythrough("pt_fresh");

      staleDefA1.resolve(makePlaythrough("pt_stale"));
      await pStaleA1;
      await flushMicrotasks();
      expect(storeA1.getState().playthrough?.id).not.toBe("pt_stale");

      freshDefA1.resolve(makePlaythrough("pt_fresh"));
      await pFreshA1;
      expect(storeA1.getState().playthrough?.id).toBe("pt_fresh");
      storeA1.getState().resetForTests();
      expect(vi.getTimerCount()).toBe(0);

      // Sub-case A2: Mid-flight debounce timer, abort signals, A1111 poll timer, and loadPlaythrough collision
      const a1111Conn = makeImageConnection("img_a1111", "a1111");
      const envA2 = makeStubDeps({
        chatPrefs: { imagePromptPreview: false },
        connections: [a1111Conn],
        activeImageProviderId: a1111Conn.id,
        draftDebounceMs: 300,
        imageProgressPollMs: 700,
      });
      const storeA2 = createPlaythroughStore(envA2.deps);

      const ptBase = makePlaythrough("pt_base");
      storeA2.getState().resetTurnState(ptBase);
      await flushMicrotasks();

      // Verify setInput debounce timer is cleared by resetForTests()
      storeA2.getState().setInput("pending debounce draft");
      expect(vi.getTimerCount()).toBe(1);
      storeA2.getState().resetForTests();
      expect(vi.getTimerCount()).toBe(0);

      // Re-seed active playthrough and spin up in-flight send, A1111 image+poll timer, and stale loadPlaythrough
      storeA2.getState().resetTurnState(ptBase);
      await flushMicrotasks();
      storeA2.getState().setInput("send payload");

      const sendDef = createDeferred<TurnResponse>();
      let capturedTurnSignal: AbortSignal | undefined;
      envA2.spies.sendTurn.mockImplementationOnce(
        (_id, _input, _choices, signal) => {
          capturedTurnSignal = signal;
          return sendDef.promise;
        },
      );

      const imgDef = createDeferred<GenerateMessageImageResult>();
      let capturedImgSignal: AbortSignal | undefined;
      envA2.spies.generateMessageImage.mockImplementationOnce(
        (_id, _msgId, opts) => {
          capturedImgSignal = opts?.signal;
          return imgDef.promise;
        },
      );
      envA2.spies.fetchImageProgress.mockResolvedValue({
        active: true,
        progress: 0.3,
        step: 6,
        steps: 20,
      } satisfies ImageGenerationProgress);

      const staleLoadDef = createDeferred<Playthrough>();
      const freshLoadDef = createDeferred<Playthrough>();
      envA2.spies.getPlaythrough.mockImplementation((id: string) => {
        if (id === "pt_stale") return staleLoadDef.promise;
        if (id === "pt_fresh") return freshLoadDef.promise;
        return Promise.resolve(makePlaythrough(id));
      });

      const pSend = storeA2.getState().handleSend();
      const pImg = storeA2.getState().handleGenerateImage(ptBase.messages[1]);
      await flushMicrotasks();

      expect(capturedTurnSignal).toBeDefined();
      expect(capturedImgSignal).toBeDefined();
      expect(capturedTurnSignal?.aborted).toBe(false);
      expect(capturedImgSignal?.aborted).toBe(false);
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);

      const pStaleLoad = storeA2.getState().loadPlaythrough("pt_stale");

      storeA2.getState().resetForTests();
      expect(capturedTurnSignal?.aborted).toBe(true);
      expect(capturedImgSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);

      const pFreshLoad = storeA2.getState().loadPlaythrough("pt_fresh");

      staleLoadDef.resolve(makePlaythrough("pt_stale"));
      await pStaleLoad;
      await flushMicrotasks();
      expect(storeA2.getState().playthrough?.id).not.toBe("pt_stale");

      freshLoadDef.resolve(makePlaythrough("pt_fresh"));
      await pFreshLoad;
      expect(storeA2.getState().playthrough?.id).toBe("pt_fresh");

      sendDef.reject(new DOMException("aborted", "AbortError"));
      imgDef.reject(new DOMException("aborted", "AbortError"));
      await pSend;
      await pImg;
      storeA2.getState().resetForTests();
      expect(vi.getTimerCount()).toBe(0);

      // Sub-case B: refreshContextUsage collision across resetForTests()
      // B1: loadPlaythrough("pt_a") triggers initial getContextUsage (seq = 1)
      const envB1 = makeStubDeps();
      const storeB1 = createPlaythroughStore(envB1.deps);
      const ptA = makePlaythrough("pt_a");
      envB1.spies.getPlaythrough.mockResolvedValue(ptA);

      const staleUsage1 = createDeferred<TokenUsage>();
      const freshUsage1 = createDeferred<TokenUsage>();
      envB1.spies.getContextUsage
        .mockImplementationOnce(() => staleUsage1.promise)
        .mockImplementationOnce(() => freshUsage1.promise);

      await storeB1.getState().loadPlaythrough("pt_a");
      storeB1.getState().resetForTests();
      await storeB1.getState().loadPlaythrough("pt_a");

      staleUsage1.resolve(makeTokenUsage(999999));
      await flushMicrotasks();
      expect(storeB1.getState().tokenUsage?.estimated).not.toBe(999999);

      freshUsage1.resolve(makeTokenUsage(420));
      await flushMicrotasks();
      expect(storeB1.getState().tokenUsage?.estimated).toBe(420);

      // B2: explicit refreshContextUsage("pt_a") (seq = 2) collision across resetForTests()
      const envB2 = makeStubDeps();
      const storeB2 = createPlaythroughStore(envB2.deps);
      envB2.spies.getPlaythrough.mockResolvedValue(ptA);

      const initUsagePre = createDeferred<TokenUsage>();
      const staleUsage2 = createDeferred<TokenUsage>();
      const initUsagePost = createDeferred<TokenUsage>();
      const freshUsage2 = createDeferred<TokenUsage>();
      envB2.spies.getContextUsage
        .mockImplementationOnce(() => initUsagePre.promise)
        .mockImplementationOnce(() => staleUsage2.promise)
        .mockImplementationOnce(() => initUsagePost.promise)
        .mockImplementationOnce(() => freshUsage2.promise);

      await storeB2.getState().loadPlaythrough("pt_a");
      initUsagePre.resolve(makeTokenUsage(100));
      await flushMicrotasks();

      storeB2.getState().refreshContextUsage("pt_a");
      storeB2.getState().resetForTests();

      await storeB2.getState().loadPlaythrough("pt_a");
      initUsagePost.resolve(makeTokenUsage(200));
      await flushMicrotasks();
      storeB2.getState().refreshContextUsage("pt_a");

      staleUsage2.resolve(makeTokenUsage(999999));
      await flushMicrotasks();
      expect(storeB2.getState().tokenUsage?.estimated).not.toBe(999999);

      freshUsage2.resolve(makeTokenUsage(420));
      await flushMicrotasks();
      expect(storeB2.getState().tokenUsage?.estimated).toBe(420);

      storeB2.getState().resetForTests();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
