import { afterEach, describe, expect, it, vi } from "vitest";
import {
  importCharacter,
  onCharactersUpdated,
} from "../src/client/api/characters";
import type { ImageGenerationProgress } from "../src/client/api/images";
import {
  createLorebook,
  deleteLorebook,
  onLorebooksUpdated,
} from "../src/client/api/lorebooks";
import type { TokenUsage, TurnResponse } from "../src/client/api/playthroughs";
import type {
  ProviderConnection,
  ProviderRegistry,
} from "../src/client/api/providers";
import {
  CHAT_PREFERENCE_DEFAULTS,
  type ResolvedChatPreferences,
} from "../src/client/api/settings";
import type { DraftStorageLike } from "../src/client/engine/playthroughSession";
import { didPromptContextChange } from "../src/client/stores/playthroughLifecycleActions";
import {
  createPlaythroughStore,
  playthroughStore,
  resetPlaythroughStore,
} from "../src/client/stores/playthroughStore";
import type {
  PlaythroughStoreData,
  PlaythroughStoreDeps,
  PlaythroughStoreState,
} from "../src/client/stores/playthroughTypes";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../src/client/stores/preferencesStore";
import { createInitialPlaythrough } from "../src/engine/playthroughFactory";
import type {
  ChatMessage,
  MemoryEvent,
  MessageImage,
  Playthrough,
} from "../src/schemas";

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

function mulberry32(seed: number): () => number {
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

function makeMemoryEvent(
  id: string,
  playthroughId: string,
  branchId: string,
  summary: string,
  overrides?: Partial<MemoryEvent>,
): MemoryEvent {
  return {
    id,
    playthroughId,
    branchId,
    turn: 1,
    type: "event",
    summary,
    importance: 2,
    tags: ["scene"],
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
    memoryLayers: { recent: [], compressed: [] },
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
}) {
  const storage = createMemoryDraftStorage();
  const chatPrefs: ResolvedChatPreferences = {
    ...CHAT_PREFERENCE_DEFAULTS,
    ...options?.chatPrefs,
  };
  const connections = [makeImageConnection("img_openai", "openai")];
  const activeImageProviderId = connections[0].id;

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
    async () => ({ active: false }) satisfies ImageGenerationProgress,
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
    spies: {
      getPlaythrough,
      sendTurn,
      retryTurn,
      worldStateAction,
      getContextUsage,
      saveDraft,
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
  resetPlaythroughStore();
  resetPreferencesStore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("phase8b store context diff, external action lock, and revision bridge", () => {
  it("didPromptContextChange_AndSetPlaythroughStructuralDiff_IgnoresHeavyNonPromptFieldsAndDetectsAll15Keys", async () => {
    // Arrange
    const ptA = makePlaythrough("pt_A");
    const ptB = makePlaythrough("pt_B");
    expect(didPromptContextChange(null, ptA)).toBe(false);
    expect(didPromptContextChange(ptA, ptB)).toBe(false);

    const baseEmbedding = Array.from(
      { length: 1536 },
      (_, idx) => Math.sin(idx * 0.05) * 0.5,
    );
    const factoryPt = createInitialPlaythrough("Heavy Scale Story");

    const heavyMemoryEvents: MemoryEvent[] = Array.from(
      { length: 300 },
      (_, idx) =>
        makeMemoryEvent(
          `me_${idx}`,
          factoryPt.id,
          factoryPt.branchId,
          `Memory event ${idx}`,
          {
            turn: idx + 1,
            embedding: baseEmbedding.map((v, k) => v + ((idx + k) % 7) * 0.0001),
            embeddingModel: "text-embedding-3-small",
          },
        ),
    );
    const heavyRecentLayers: MemoryEvent[] = Array.from(
      { length: 100 },
      (_, idx) =>
        makeMemoryEvent(
          `ml_${idx}`,
          factoryPt.id,
          factoryPt.branchId,
          `Recent layer ${idx}`,
          {
            turn: idx + 1,
            embedding: baseEmbedding.map(
              (v, k) => v - ((idx + k) % 5) * 0.0002,
            ),
            embeddingModel: "text-embedding-3-small",
          },
        ),
    );
    const heavyMessages: ChatMessage[] = Array.from({ length: 150 }, (_, idx) =>
      makeMessage(
        `msg_${idx}`,
        idx % 2 === 0 ? "user" : "assistant",
        `Message content ${idx}`,
        {
          turn: Math.floor(idx / 2) + 1,
          images: [makeImage(`img_${idx}.png`)],
        },
      ),
    );

    const heavyPt: Playthrough = {
      ...factoryPt,
      scenarioDescription: undefined,
      authorNote: undefined,
      itemCatalog: undefined,
      memoryEvents: heavyMemoryEvents,
      memoryLayers: {
        recent: heavyRecentLayers,
        compressed: [],
      },
      messages: heavyMessages,
    };

    const { deps, spies } = makeStubDeps();
    const store = createPlaythroughStore(deps);
    store.getState().resetTurnState(heavyPt);
    await flushMicrotasks();
    expect(spies.getContextUsage).toHaveBeenCalledTimes(1);

    // Act 1: 400 non-prompt / ignored updates must trigger 0 extra getContextUsage calls
    let cur = heavyPt;
    for (let step = 0; step < 400; step += 1) {
      let next: Playthrough;
      switch (step % 9) {
        case 0:
          next = {
            ...cur,
            cover: {
              file: `cover_${step}.png`,
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          };
          break;
        case 1:
          next = { ...cur, tags: ["mystery", `tag_${step}`] };
          break;
        case 2:
          next = {
            ...cur,
            galleryImages: [
              {
                file: `gallery_${step}.png`,
                label: `Ref ${step}`,
                createdAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          };
          break;
        case 3:
          next = { ...cur, name: `Heavy Story rev ${step}` };
          break;
        case 4:
          next = { ...cur, draft: `draft text ${step}` };
          break;
        case 5:
          next = { ...cur, tokenCalibration: 1 + (step % 20) * 0.01 };
          break;
        case 6: {
          const idx = step % cur.memoryEvents.length;
          const ev = cur.memoryEvents[idx];
          const perturbed = ev.embedding!.slice();
          perturbed[0] += 0.25;
          perturbed[1535] -= 0.125;
          const nextEvents = cur.memoryEvents.slice();
          nextEvents[idx] = {
            ...ev,
            embedding: perturbed,
            embeddingModel:
              step % 2 === 0 ? "text-embedding-3-large" : "nomic-embed-text",
          };
          next = { ...cur, memoryEvents: nextEvents };
          break;
        }
        case 7: {
          const recent = cur.memoryLayers!.recent;
          const idx = step % recent.length;
          const ev = recent[idx];
          const perturbed = ev.embedding!.slice();
          perturbed[10] += 0.5;
          const nextRecent = recent.slice();
          nextRecent[idx] = {
            ...ev,
            embedding: perturbed,
            embeddingModel: step % 2 === 0 ? "embed-v2" : "embed-v1",
          };
          next = {
            ...cur,
            memoryLayers: {
              recent: nextRecent,
              compressed: cur.memoryLayers!.compressed,
            },
          };
          break;
        }
        default: {
          const idx = step % cur.messages.length;
          const msg = cur.messages[idx];
          const nextMessages = cur.messages.slice();
          nextMessages[idx] = {
            ...msg,
            images: [makeImage(`replaced_${step}.png`)],
          };
          next = { ...cur, messages: nextMessages };
          break;
        }
      }
      cur = next;
      store.getState().setPlaythrough(next);
    }

    expect(spies.getContextUsage).toHaveBeenCalledTimes(1);
    expect(store.getState().playthrough?.name).toBe("Heavy Story rev 399");

    // Act 2: Mutate each of the 15 PROMPT_CONTEXT_KEYS one by one (+1 call each)
    const promptMutations: Array<{
      key: string;
      buildNext: (prev: Playthrough) => Playthrough;
    }> = [
      {
        key: "scenarioDescription",
        buildNext: (prev) => ({
          ...prev,
          scenarioDescription: "Misty docks at midnight",
        }),
      },
      {
        key: "authorNote",
        buildNext: (prev) => ({
          ...prev,
          authorNote: { content: "Raise the stakes", depth: 2, enabled: true },
        }),
      },
      {
        key: "lorebookIds",
        buildNext: (prev) => ({
          ...prev,
          lorebookIds: [...prev.lorebookIds, "lb_harbor"],
        }),
      },
      {
        key: "activeCharacters",
        buildNext: (prev) => ({
          ...prev,
          activeCharacters: [...prev.activeCharacters, "inst_extra"],
        }),
      },
      {
        key: "worldState",
        buildNext: (prev) => ({
          ...prev,
          worldState: [
            ...prev.worldState,
            { id: "ws_1", name: "Storm", description: "Rain lashes the pier." },
          ],
        }),
      },
      {
        key: "inventory",
        buildNext: (prev) => ({
          ...prev,
          inventory: [
            ...prev.inventory,
            { itemId: "item_compass", quantity: 1 },
          ],
        }),
      },
      {
        key: "itemCatalog",
        buildNext: (prev) => ({
          ...prev,
          itemCatalog: [],
        }),
      },
      {
        key: "playerCharacter",
        buildNext: (prev) => ({
          ...prev,
          playerCharacter: {
            ...prev.playerCharacter,
            appearance: "soaked storm coat",
          },
        }),
      },
      {
        key: "storyMetaSummaries",
        buildNext: (prev) => ({
          ...prev,
          storyMetaSummaries: [
            ...prev.storyMetaSummaries,
            {
              id: "mch_1",
              chapterIds: ["ch_1"],
              turnRange: { start: 1, end: 5 },
              summary: "Arrival at the harbor.",
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      },
      {
        key: "chapters",
        buildNext: (prev) => ({
          ...prev,
          chapters: [
            ...prev.chapters,
            {
              id: "ch_1",
              name: "Chapter 1",
              shortDescription: "The Pier",
              fullSummary: "You met the ferryman.",
              turnRange: { start: 1, end: 5 },
              messageIds: ["msg_0"],
              memoryEventIds: ["me_0"],
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      },
      {
        key: "characters",
        buildNext: (prev) => ({
          ...prev,
          characters: [
            ...prev.characters,
            {
              id: "inst_extra",
              playthroughId: prev.id,
              branchId: prev.branchId,
              name: "Kael",
              storyRole: "Ferryman",
              mood: "guarded",
              towardPlayer: "wary",
              memorySummary: "Waiting by the dock.",
              conditions: [],
              flags: [],
              clothing: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      },
      {
        key: "characterTemplates",
        buildNext: (prev) => ({
          ...prev,
          characterTemplates: [
            ...prev.characterTemplates,
            {
              id: "tmpl_extra",
              name: "Kael",
              version: 1,
              content: "Taciturn ferryman.",
              summary: "Ferryman",
              startingClothing: [],
            },
          ],
        }),
      },
      {
        key: "memoryLayers",
        buildNext: (prev) => ({
          ...prev,
          memoryLayers: {
            recent: [
              ...prev.memoryLayers!.recent,
              makeMemoryEvent(
                "ml_added",
                prev.id,
                prev.branchId,
                "Fresh recent layer recall",
              ),
            ],
            compressed: prev.memoryLayers!.compressed,
          },
        }),
      },
      {
        key: "memoryEvents",
        buildNext: (prev) => ({
          ...prev,
          memoryEvents: [
            ...prev.memoryEvents,
            makeMemoryEvent(
              "me_added",
              prev.id,
              prev.branchId,
              "Fresh memory event",
            ),
          ],
        }),
      },
      {
        key: "messages",
        buildNext: (prev) => ({
          ...prev,
          messages: [
            ...prev.messages,
            makeMessage("msg_added", "assistant", "A lantern flickers twice."),
          ],
        }),
      },
    ];

    expect(promptMutations).toHaveLength(15);
    let expectedCalls = 1;
    for (const mutation of promptMutations) {
      cur = mutation.buildNext(cur);
      store.getState().setPlaythrough(cur);
      expectedCalls += 1;
      expect({
        key: mutation.key,
        calls: spies.getContextUsage.mock.calls.length,
      }).toEqual({
        key: mutation.key,
        calls: expectedCalls,
      });
    }

    expect(spies.getContextUsage).toHaveBeenCalledTimes(16);

    // Act 3: skipContextRefresh: true suppresses getContextUsage even on prompt mutation
    const skippedInventoryNext: Playthrough = {
      ...cur,
      inventory: [...cur.inventory, { itemId: "item_skipped", quantity: 2 }],
    };
    store
      .getState()
      .setPlaythrough(skippedInventoryNext, { skipContextRefresh: true });
    await flushMicrotasks();

    expect(spies.getContextUsage).toHaveBeenCalledTimes(16);
    expect(store.getState().playthrough?.inventory).toEqual(
      skippedInventoryNext.inventory,
    );
  });

  it("BUG-103: isStructurallyEqual is strictly symmetric for undefined vs null object properties in didPromptContextChange", () => {
    // Arrange
    const ptWithUndefined = makePlaythrough("pt_sym", {
      messages: [
        makeMessage("m_1", "assistant", "The bell rings.", {
          finishReason: undefined,
        }),
      ],
    });
    const ptWithNull = makePlaythrough("pt_sym", {
      messages: [
        makeMessage("m_1", "assistant", "The bell rings.", {
          finishReason: null,
        }),
      ],
    });

    // Act
    const forward = didPromptContextChange(ptWithUndefined, ptWithNull);
    const reverse = didPromptContextChange(ptWithNull, ptWithUndefined);

    // Assert: structural equality must be a symmetric relation
    expect(forward).toBe(reverse);
  });

  it("setTokenUsage_ContextUsageSeqFencingAndHandleWorldStateAction_GatesRefreshProperly", async () => {
    // Arrange
    const usageDeferreds: Array<Deferred<TokenUsage>> = [];
    const { deps, spies } = makeStubDeps();
    spies.getContextUsage.mockImplementation(() => {
      const def = createDeferred<TokenUsage>();
      usageDeferreds.push(def);
      return def.promise;
    });

    const store = createPlaythroughStore(deps);
    const pt1 = makePlaythrough("pt_fence");
    const staleUsage = makeTokenUsage(9999);
    const authoritativeUsage = makeTokenUsage(412);
    const seq3Usage = makeTokenUsage(580);

    // Act 1: resetTurnState leaves initial getContextUsage pending
    store.getState().resetTurnState(pt1);
    expect(usageDeferreds).toHaveLength(1);

    // Update inventory with skipContextRefresh, then stamp authoritative tokenUsage
    const updatedInventory: Playthrough = {
      ...pt1,
      inventory: [{ itemId: "item_key", quantity: 1 }],
    };
    store
      .getState()
      .setPlaythrough(updatedInventory, { skipContextRefresh: true });
    store.getState().setTokenUsage(authoritativeUsage);
    expect(usageDeferreds).toHaveLength(1);
    expect(store.getState().tokenUsage).toEqual(authoritativeUsage);

    // Resolve older poll -> must be discarded as stale
    usageDeferreds[0].resolve(staleUsage);
    await flushMicrotasks();
    expect(store.getState().tokenUsage).toEqual(authoritativeUsage);

    // Update playerCharacter (without skipContextRefresh) -> starts new poll and adopts it
    const updatedPlayer: Playthrough = {
      ...updatedInventory,
      playerCharacter: {
        ...updatedInventory.playerCharacter,
        appearance: "scarred cloak",
      },
    };
    store.getState().setPlaythrough(updatedPlayer);
    expect(usageDeferreds).toHaveLength(2);
    usageDeferreds[1].resolve(seq3Usage);
    await flushMicrotasks();
    expect(store.getState().tokenUsage).toEqual(seq3Usage);

    // Act 2: handleWorldStateAction rejection -> error string, sets error, releases actionLoading, 0 usage polls
    const usageCountBeforeReject = usageDeferreds.length;
    spies.worldStateAction.mockRejectedValueOnce(
      new Error("World state rejected"),
    );

    const rejectResult = await store
      .getState()
      .handleWorldStateAction("ws_1", "add", "Storm", "Dark clouds gather");
    await flushMicrotasks();

    expect(rejectResult).toBe("World state rejected");
    expect(store.getState().error).toBe("World state rejected");
    expect(store.getState().actionLoading).toBe(false);
    expect(usageDeferreds).toHaveLength(usageCountBeforeReject);

    // Act 3: handleWorldStateAction success -> updates playthrough, returns null, releases actionLoading, +1 usage poll
    const ptAfterWorldState: Playthrough = {
      ...updatedPlayer,
      worldState: [
        { id: "ws_1", name: "Storm", description: "Dark clouds gather" },
      ],
    };
    spies.worldStateAction.mockResolvedValueOnce(ptAfterWorldState);

    const successResult = await store
      .getState()
      .handleWorldStateAction("ws_1", "add", "Storm", "Dark clouds gather");

    expect(successResult).toBeNull();
    expect(store.getState().error).toBeNull();
    expect(store.getState().playthrough).toEqual(ptAfterWorldState);
    expect(store.getState().actionLoading).toBe(false);
    expect(usageDeferreds).toHaveLength(usageCountBeforeReject + 1);

    const afterWsUsage = makeTokenUsage(725);
    usageDeferreds[usageDeferreds.length - 1].resolve(afterWsUsage);
    await flushMicrotasks();
    expect(store.getState().tokenUsage).toEqual(afterWsUsage);
  });

  it("runExternalAction_OverlapRejectionAndCrossEpochFence_LocksHandleSendUntilActiveEpochSettles", async () => {
    // Arrange
    const { deps, spies } = makeStubDeps();
    const store = createPlaythroughStore(deps);
    const pt1 = makePlaythrough("pt_lock_1");
    const pt2 = makePlaythrough("pt_lock_2");

    store.getState().resetTurnState(pt1);
    await flushMicrotasks();

    // Part A: Overlapping external actions + rejection cleanup
    const ext1Def = createDeferred<string>();
    const ext2Def = createDeferred<string>();

    const pExt1 = store.getState().runExternalAction(() => ext1Def.promise);
    const pExt2 = store.getState().runExternalAction(() => ext2Def.promise);
    expect(store.getState().actionLoading).toBe(true);

    store.getState().setInput("Look around");
    await store.getState().handleSend();
    expect(spies.sendTurn).toHaveBeenCalledTimes(0);
    expect(store.getState().input).toBe("Look around");

    // Resolve first external action -> second still holds lock
    ext1Def.resolve("done1");
    await expect(pExt1).resolves.toBe("done1");
    expect(store.getState().actionLoading).toBe(true);

    await store.getState().handleSend();
    expect(spies.sendTurn).toHaveBeenCalledTimes(0);
    expect(store.getState().input).toBe("Look around");

    // Reject second external action -> lock must release
    ext2Def.reject(new Error("ext2 boom"));
    await expect(pExt2).rejects.toThrow("ext2 boom");
    expect(store.getState().actionLoading).toBe(false);

    await store.getState().handleSend();
    expect(spies.sendTurn).toHaveBeenCalledTimes(1);

    // Part B: Cross-epoch fence (settling pt1 task must not unlock pt2 task)
    const extOldDef = createDeferred<void>();
    const pExtOld = store.getState().runExternalAction(() => extOldDef.promise);
    expect(store.getState().actionLoading).toBe(true);

    store.getState().resetTurnState(pt2);
    await flushMicrotasks();
    expect(store.getState().actionLoading).toBe(false);

    const extNewDef = createDeferred<void>();
    const pExtNew = store.getState().runExternalAction(() => extNewDef.promise);
    expect(store.getState().actionLoading).toBe(true);

    extOldDef.resolve();
    await pExtOld;
    await flushMicrotasks();
    expect(store.getState().actionLoading).toBe(true);

    extNewDef.resolve();
    await pExtNew;
    await flushMicrotasks();
    expect(store.getState().actionLoading).toBe(false);
  });

  it("runExternalAction_Seeded200StepInterleavedSoak_IsDeterministicAndLeakFree", async () => {
    type PendingExternal = {
      id: number;
      epoch: number;
      settle: (shouldReject: boolean) => void;
    };
    type PendingUsage = {
      id: number;
      playthroughId: string;
      resolve: (usage: TokenUsage) => void;
    };
    type PendingSend = {
      id: number;
      playthroughId: string;
      isAborted: () => boolean;
      settle: (mode: "resolve" | "reject" | "abort") => void;
    };

    const runSoak = async (seed: number) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_700_000_000_000);
      try {
        const rng = mulberry32(seed);
        const ptA = makePlaythrough("ptA");
        const ptB = makePlaythrough("ptB");
        const trace: string[] = [];

        const pendingExternals: PendingExternal[] = [];
        const pendingUsages: PendingUsage[] = [];
        const pendingSends: PendingSend[] = [];
        const activeEpochTaskIds = new Set<number>();

        let currentEpoch = 0;
        let nextId = 0;
        let sendTurnCalledWhileActionLoading = false;
        let sendTurnCount = 0;

        const { deps, storage } = makeStubDeps({
          chatPrefs: { imagePromptPreview: false, autoImageAfterTurn: false },
          draftDebounceMs: 0,
          now: () => Date.now(),
        });

        let store!: ReturnType<typeof createPlaythroughStore>;

        const soakDeps: PlaythroughStoreDeps = {
          ...deps,
          getContextUsage: (playthroughId) => {
            const def = createDeferred<TokenUsage>();
            const id = ++nextId;
            pendingUsages.push({
              id,
              playthroughId,
              resolve: (usage) => def.resolve(usage),
            });
            trace.push(`spawn:usage:${id}:${playthroughId}`);
            return def.promise;
          },
          sendTurn: (playthroughId, input, _choicesEnabled, signal) => {
            sendTurnCount += 1;
            if (store.getState().actionLoading) {
              sendTurnCalledWhileActionLoading = true;
            }
            const def = createDeferred<TurnResponse>();
            const id = ++nextId;
            const turnNum = 2 + (id % 10);
            pendingSends.push({
              id,
              playthroughId,
              isAborted: () => Boolean(signal?.aborted),
              settle: (mode) => {
                trace.push(`settle:send:${id}:${playthroughId}:${mode}`);
                if (mode === "abort") {
                  def.reject(new DOMException("aborted", "AbortError"));
                } else if (mode === "reject") {
                  def.reject(new Error(`send ${id} failed`));
                } else {
                  def.resolve({
                    narrative: `reply:${id}:${input}`,
                    choices: [],
                    state: makePlaythrough(playthroughId, { turn: turnNum }),
                    applied: [],
                    rejected: [],
                    warnings: [],
                    tokenUsage: makeTokenUsage(300 + (id % 200)),
                    rawInput: `${playthroughId}:in:${id}`,
                    rawOutput: `${playthroughId}:out:${id}`,
                  });
                }
              },
            });
            trace.push(`spawn:send:${id}:${playthroughId}`);
            return def.promise;
          },
        };

        store = createPlaythroughStore(soakDeps);

        const switchEpoch = (target: Playthrough) => {
          currentEpoch += 1;
          activeEpochTaskIds.clear();
          store.getState().resetTurnState(target);
          trace.push(`switch:${target.id}:epoch:${currentEpoch}`);
        };

        switchEpoch(ptA);
        await flushMicrotasks(2);

        for (let step = 0; step < 200; step += 1) {
          const opRoll = rng();

          if (opRoll < 0.28) {
            // Overlapping runExternalAction wave (depths 1..5)
            const depth = 1 + Math.floor(rng() * 5);
            trace.push(`step:${step}:wave:${depth}`);
            for (let d = 0; d < depth; d += 1) {
              const def = createDeferred<string>();
              const id = ++nextId;
              const epochAtStart = currentEpoch;
              activeEpochTaskIds.add(id);
              pendingExternals.push({
                id,
                epoch: epochAtStart,
                settle: (shouldReject) => {
                  trace.push(
                    `settle:ext:${id}:e${epochAtStart}:${shouldReject ? "reject" : "resolve"}`,
                  );
                  if (shouldReject) {
                    def.reject(new Error(`ext_${id}_err`));
                  } else {
                    def.resolve(`ext_${id}_ok`);
                  }
                },
              });
              void store
                .getState()
                .runExternalAction(() => def.promise)
                .then(
                  (val) => {
                    trace.push(`done:ext:${id}:${val}`);
                  },
                  (err) => {
                    trace.push(
                      `catch:ext:${id}:${err instanceof Error ? err.message : String(err)}`,
                    );
                  },
                );
            }
            expect(store.getState().actionLoading).toBe(true);
          } else if (opRoll < 0.54) {
            // Settle 1 or 2 pending external actions (mixing active & stale epochs, resolve & reject)
            const count =
              pendingExternals.length > 0 ? 1 + Math.floor(rng() * 2) : 0;
            for (let k = 0; k < count && pendingExternals.length > 0; k += 1) {
              const pickIdx = Math.floor(rng() * pendingExternals.length);
              const [picked] = pendingExternals.splice(pickIdx, 1);
              if (picked.epoch === currentEpoch) {
                activeEpochTaskIds.delete(picked.id);
              }
              picked.settle(rng() < 0.4);
            }
            await flushMicrotasks(4);
            expect(store.getState().actionLoading).toBe(
              activeEpochTaskIds.size > 0,
            );
          } else if (opRoll < 0.74) {
            // handleSend() probes (especially while actionLoading === true)
            if (!store.getState().input) {
              store.getState().setInput(`move_${step}`);
            }
            const locked = store.getState().actionLoading;
            const prevInput = store.getState().input;
            const prevSendCount = sendTurnCount;
            trace.push(`step:${step}:sendProbe:locked=${locked}`);
            void store.getState().handleSend();
            if (locked) {
              expect(sendTurnCount).toBe(prevSendCount);
              expect(store.getState().input).toBe(prevInput);
            }
          } else if (opRoll < 0.90) {
            // Out-of-order getContextUsage vs setTokenUsage
            const subRoll = rng();
            const curPt = store.getState().playthrough;
            if (subRoll < 0.35 && curPt) {
              trace.push(`step:${step}:ctxMutate`);
              store.getState().setPlaythrough({
                ...curPt,
                scenarioDescription: `scene_v_${step}`,
              });
            } else if (subRoll < 0.7) {
              const val = 1000 + step;
              trace.push(`step:${step}:setTokenUsage:${val}`);
              store.getState().setTokenUsage(makeTokenUsage(val));
            } else if (pendingUsages.length > 0) {
              const pickIdx = Math.floor(rng() * pendingUsages.length);
              const [picked] = pendingUsages.splice(pickIdx, 1);
              const val = 2000 + step;
              trace.push(
                `step:${step}:resolveUsage:${picked.id}:${picked.playthroughId}:${val}`,
              );
              picked.resolve(makeTokenUsage(val));
            } else {
              trace.push(`step:${step}:usage:noop`);
            }
          } else {
            // Settle pending send or switch epoch between ptA and ptB
            if (pendingSends.length > 0 && rng() < 0.5) {
              const pickIdx = Math.floor(rng() * pendingSends.length);
              const [picked] = pendingSends.splice(pickIdx, 1);
              const mode = picked.isAborted()
                ? "abort"
                : rng() < 0.25
                  ? "reject"
                  : "resolve";
              picked.settle(mode);
            } else {
              const target =
                store.getState().playthrough?.id === "ptA" ? ptB : ptA;
              switchEpoch(target);
              expect(store.getState().actionLoading).toBe(false);
            }
          }

          vi.advanceTimersByTime(10);
          await flushMicrotasks(4);
          expect(store.getState().actionLoading).toBe(
            activeEpochTaskIds.size > 0,
          );
          trace.push(
            `end:${step}:pt=${store.getState().playthrough?.id}:act=${store.getState().actionLoading}:tok=${store.getState().tokenUsage?.estimated ?? "null"}`,
          );
        }

        // First settle all stale-epoch external tasks: active-epoch state stays intact
        for (let i = pendingExternals.length - 1; i >= 0; i -= 1) {
          if (pendingExternals[i].epoch !== currentEpoch) {
            const [stale] = pendingExternals.splice(i, 1);
            stale.settle(stale.id % 2 === 0);
          }
        }
        await flushMicrotasks(4);
        expect(store.getState().actionLoading).toBe(
          activeEpochTaskIds.size > 0,
        );

        // Settle all remaining active-epoch external tasks
        while (pendingExternals.length > 0) {
          const item = pendingExternals.shift()!;
          activeEpochTaskIds.delete(item.id);
          item.settle(item.id % 3 === 0);
        }
        await flushMicrotasks(6);
        expect(activeEpochTaskIds.size).toBe(0);
        expect(store.getState().actionLoading).toBe(false);

        // Drain pending usages and sends
        while (pendingUsages.length > 0) {
          const u = pendingUsages.shift()!;
          u.resolve(makeTokenUsage(4000 + u.id));
        }
        while (pendingSends.length > 0) {
          const s = pendingSends.shift()!;
          s.settle(s.isAborted() ? "abort" : "resolve");
        }
        await flushMicrotasks(6);

        expect(sendTurnCalledWhileActionLoading).toBe(false);
        expect(store.getState().actionLoading).toBe(false);

        const finalState = snapshotStoreData(store.getState());
        const storageSnapshot = storage.snapshot();

        store.getState().resetForTests();
        await flushMicrotasks(4);
        expect(vi.getTimerCount()).toBe(0);

        return { finalState, storageSnapshot, trace };
      } finally {
        vi.useRealTimers();
      }
    };

    // Act
    const pass1 = await runSoak(0x8b57e11a);
    const pass2 = await runSoak(0x8b57e11a);

    // Assert
    expect(pass1.trace.length).toBeGreaterThan(200);
    expect(pass1.trace).toEqual(pass2.trace);
    expect(pass1.finalState).toEqual(pass2.finalState);
    expect(pass1.storageSnapshot).toEqual(pass2.storageSnapshot);
  });

  it("preferencesStore_ApiObserverBridge_IsolatesThrowingListenersAndTracksRevisions", async () => {
    // Arrange
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/lorebooks") {
        return new Response(
          JSON.stringify({
            id: "lb_1",
            name: "World",
            scanDepth: 2,
            caseSensitive: false,
            matchWholeWords: false,
            entries: {},
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("/api/lorebooks/")) {
        return new Response("", { status: 200 });
      }
      if (url === "/api/characters/import") {
        return new Response(
          JSON.stringify({
            record: {
              id: "char_1",
              name: "Hero",
              version: 1,
              content: "Character sheet",
              summary: "",
              startingClothing: [],
            },
            created: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const loreSpy = vi.fn();
    const charSpy = vi.fn();

    const unsubLoreThrow = onLorebooksUpdated(() => {
      throw new Error("lore listener error");
    });
    const unsubLoreSpy = onLorebooksUpdated(loreSpy);
    const unsubCharThrow = onCharactersUpdated(() => {
      throw new Error("character listener error");
    });
    const unsubCharSpy = onCharactersUpdated(charSpy);

    try {
      expect(preferencesStore.getState().lorebooksRevision).toBe(0);
      expect(preferencesStore.getState().charactersRevision).toBe(0);
      expect(preferencesStore.getState().providersRevision).toBe(0);

      // Act 1: Trigger lorebook & character mutations
      await createLorebook("World");
      await deleteLorebook("lb_1");
      await importCharacter("hero.json", "e30=");

      // Assert 1: Revisions updated, providers untouched, throwing listeners isolated
      expect(preferencesStore.getState().lorebooksRevision).toBe(2);
      expect(preferencesStore.getState().charactersRevision).toBe(1);
      expect(preferencesStore.getState().providersRevision).toBe(0);
      expect(loreSpy).toHaveBeenCalledTimes(2);
      expect(charSpy).toHaveBeenCalledTimes(1);

      // Act 2: Unsubscribe custom listeners and mutate again
      unsubLoreThrow();
      unsubLoreSpy();
      unsubCharThrow();
      unsubCharSpy();

      await createLorebook("World 2");
      await importCharacter("ally.json", "e30=");

      // Assert 2: Unsubscribed custom listeners stay at prior counts, singleton still advances
      expect(loreSpy).toHaveBeenCalledTimes(2);
      expect(charSpy).toHaveBeenCalledTimes(1);
      expect(preferencesStore.getState().lorebooksRevision).toBe(3);
      expect(preferencesStore.getState().charactersRevision).toBe(2);
      expect(preferencesStore.getState().providersRevision).toBe(0);
    } finally {
      unsubLoreThrow();
      unsubLoreSpy();
      unsubCharThrow();
      unsubCharSpy();
    }
  });

  it("preferencesStore_ChoicesEnabledBridge_FetchesContextUsageOnlyWhenPlaythroughActive", async () => {
    // Arrange
    const contextUsageUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/context-usage")) {
        contextUsageUrls.push(url);
        return new Response(JSON.stringify(makeTokenUsage(640)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/settings/preferences") {
        return new Response(JSON.stringify({ preferences: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(playthroughStore.getState().playthrough).toBeNull();
    expect(preferencesStore.getState().chat.choicesEnabled).toBe(true);

    // Act 1: Flip choicesEnabled while no playthrough is loaded -> 0 /context-usage calls
    preferencesStore.getState().setChatPreference("choicesEnabled", false);
    await flushMicrotasks();

    expect(preferencesStore.getState().chat.choicesEnabled).toBe(false);
    expect(contextUsageUrls).toHaveLength(0);

    // Act 2: Load a playthrough with initialTokenUsage, then flip choicesEnabled to true
    const pt = createInitialPlaythrough("Choices Bridge Story");
    playthroughStore
      .getState()
      .resetTurnState(pt, [], { initialTokenUsage: makeTokenUsage(500) });
    expect(playthroughStore.getState().tokenUsage?.estimated).toBe(500);
    expect(contextUsageUrls).toHaveLength(0);

    preferencesStore.getState().setChatPreference("choicesEnabled", true);
    await flushMicrotasks();

    // Assert: /api/playthroughs/${pt.id}/context-usage fetched with choices=true
    expect(contextUsageUrls).toEqual([
      `/api/playthroughs/${pt.id}/context-usage?choices=true`,
    ]);
    expect(playthroughStore.getState().tokenUsage?.estimated).toBe(640);
  });
});

describe("phase8b streaming turn revision fencing and stale poll races", () => {
  type PromptRevisionsSnapshot = {
    choicesEnabled: boolean;
    providersRevision: number;
    presetsRevision: number;
    settingsSavedRevision: number;
    lorebooksRevision: number;
  };

  function didRevisionsDiffer(
    before: PromptRevisionsSnapshot,
    after: PromptRevisionsSnapshot,
  ): boolean {
    return (
      before.choicesEnabled !== after.choicesEnabled ||
      before.providersRevision !== after.providersRevision ||
      before.presetsRevision !== after.presetsRevision ||
      before.settingsSavedRevision !== after.settingsSavedRevision ||
      before.lorebooksRevision !== after.lorebooksRevision
    );
  }

  function makeTurnResponse(
    state: Playthrough,
    narrative: string,
    tokenUsage: TokenUsage,
  ): TurnResponse {
    return {
      narrative,
      choices: [],
      state,
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage,
    };
  }

  function createRevisionControlledStore(initialRevisions: PromptRevisionsSnapshot) {
    const revisions: PromptRevisionsSnapshot = { ...initialRevisions };
    const { deps, spies } = makeStubDeps({
      chatPrefs: { imagePromptPreview: false, autoImageAfterTurn: false },
      draftDebounceMs: 0,
    });

    const sendDeferreds: Array<{
      def: Deferred<TurnResponse>;
      choicesEnabled: boolean;
      signal?: AbortSignal;
    }> = [];
    const retryDeferreds: Array<{
      def: Deferred<TurnResponse>;
      messageId: string;
      choicesEnabled: boolean;
      signal?: AbortSignal;
      mode?: Parameters<NonNullable<PlaythroughStoreDeps["retryTurnStream"]>>[5];
    }> = [];
    const usageDeferreds: Array<{
      def: Deferred<TokenUsage>;
      playthroughId: string;
      choicesEnabled?: boolean;
    }> = [];

    spies.sendTurn.mockImplementation(
      (_playthroughId, _input, choicesEnabled, signal) => {
        const def = createDeferred<TurnResponse>();
        sendDeferreds.push({ def, choicesEnabled, signal });
        return def.promise;
      },
    );

    const retryTurnStream = vi.fn<
      NonNullable<PlaythroughStoreDeps["retryTurnStream"]>
    >((_playthroughId, messageId, choicesEnabled, _onStreamEvent, signal, mode) => {
      const def = createDeferred<TurnResponse>();
      retryDeferreds.push({ def, messageId, choicesEnabled, signal, mode });
      return def.promise;
    });

    spies.getContextUsage.mockImplementation((playthroughId, choicesEnabled) => {
      const def = createDeferred<TokenUsage>();
      usageDeferreds.push({ def, playthroughId, choicesEnabled });
      return def.promise;
    });

    const store = createPlaythroughStore({
      ...deps,
      retryTurnStream,
      getChatPreferences: () => ({
        ...CHAT_PREFERENCE_DEFAULTS,
        imagePromptPreview: false,
        autoImageAfterTurn: false,
        choicesEnabled: revisions.choicesEnabled,
      }),
      getPromptConfigRevisions: () => ({ ...revisions }),
    });

    return {
      store,
      revisions,
      sendDeferreds,
      retryDeferreds,
      usageDeferreds,
    };
  }

  it("playthroughStore_StreamingSendAndRetry_FencesMidFlightRevisionsAndDropsStalePreCommitPolls", async () => {
    // Arrange
    const { store, revisions, sendDeferreds, retryDeferreds, usageDeferreds } =
      createRevisionControlledStore({
        choicesEnabled: true,
        providersRevision: 0,
        presetsRevision: 0,
        settingsSavedRevision: 0,
        lorebooksRevision: 0,
      });
    const pt = makePlaythrough("pt_rev_fence");

    // Step 1: resetTurnState with initialTokenUsage skips /context-usage poll
    store
      .getState()
      .resetTurnState(pt, [], { initialTokenUsage: makeTokenUsage(100) });
    expect(usageDeferreds).toHaveLength(0);
    expect(store.getState().tokenUsage?.estimated).toBe(100);

    // Step 2: handleSend + mid-flight providersRevision bump + stale pre-commit poll
    store.getState().setInput("Step into the courtyard");
    const sendPromise1 = store.getState().handleSend();
    expect(sendDeferreds).toHaveLength(1);
    expect(sendDeferreds[0].choicesEnabled).toBe(true);

    revisions.providersRevision = 1;
    store.getState().refreshContextUsage(pt.id);
    expect(usageDeferreds).toHaveLength(1);
    const pollA = usageDeferreds[0];

    const ptAfterSend1: Playthrough = {
      ...pt,
      turn: pt.turn + 1,
      messages: [
        ...pt.messages,
        makeMessage("pt_rev_u2", "user", "Step into the courtyard", { turn: 2 }),
        makeMessage("pt_rev_a2", "assistant", "Lanterns sway in the mist.", {
          turn: 2,
        }),
      ],
    };
    sendDeferreds[0].def.resolve(
      makeTurnResponse(ptAfterSend1, "Lanterns sway in the mist.", makeTokenUsage(500)),
    );
    await sendPromise1;
    await flushMicrotasks();

    expect(store.getState().tokenUsage?.estimated).toBe(500);
    expect(usageDeferreds).toHaveLength(2);
    const pollB = usageDeferreds[1];

    // Late pollA must be dropped by contextUsageSeq; pollB must win
    pollA.def.resolve(makeTokenUsage(450));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(500);

    pollB.def.resolve(makeTokenUsage(620));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(620);

    // Step 3: handleGenerateNextSwipe + mid-flight choicesEnabled & lorebooksRevision change
    const headAssistantMsg =
      store.getState().playthrough!.messages[
        store.getState().playthrough!.messages.length - 1
      ];
    const swipePromise = store.getState().handleGenerateNextSwipe(headAssistantMsg);
    expect(retryDeferreds).toHaveLength(1);
    expect(retryDeferreds[0].mode).toBe("swipe");
    expect(retryDeferreds[0].choicesEnabled).toBe(true);

    revisions.choicesEnabled = false;
    revisions.lorebooksRevision = 1;
    store.getState().refreshContextUsage(pt.id);
    expect(usageDeferreds).toHaveLength(3);
    const pollC = usageDeferreds[2];

    const ptAfterSwipe: Playthrough = {
      ...ptAfterSend1,
      messages: [
        ...ptAfterSend1.messages.slice(0, -1),
        makeMessage("pt_rev_a2", "assistant", "A bell tolls beyond the wall.", {
          turn: 2,
        }),
      ],
    };
    retryDeferreds[0].def.resolve(
      makeTurnResponse(
        ptAfterSwipe,
        "A bell tolls beyond the wall.",
        makeTokenUsage(580),
      ),
    );
    await swipePromise;
    await flushMicrotasks();

    expect(store.getState().tokenUsage?.estimated).toBe(580);
    expect(usageDeferreds).toHaveLength(4);
    const pollD = usageDeferreds[3];
    expect(pollD.choicesEnabled).toBe(false);

    // Late pollC must be dropped; pollD must win
    pollC.def.resolve(makeTokenUsage(490));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(580);

    pollD.def.resolve(makeTokenUsage(710));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(710);

    // Step 4a: startRetry (replace mode) with NO revision change but concurrent presetId change
    const headBeforeReplace =
      store.getState().playthrough!.messages[
        store.getState().playthrough!.messages.length - 1
      ];
    store.getState().setRetryTarget(headBeforeReplace);
    const replacePromise = store.getState().startRetry();
    expect(retryDeferreds).toHaveLength(2);
    expect(retryDeferreds[1].mode).toBe("replace");
    expect(retryDeferreds[1].choicesEnabled).toBe(false);

    const ptAfterReplace: Playthrough = {
      ...ptAfterSwipe,
      presetId: "preset_alt",
      messages: [
        ...ptAfterSwipe.messages.slice(0, -1),
        makeMessage("pt_rev_a2_r", "assistant", "Fog coils over the flagstones.", {
          turn: 2,
        }),
      ],
    };
    retryDeferreds[1].def.resolve(
      makeTurnResponse(
        ptAfterReplace,
        "Fog coils over the flagstones.",
        makeTokenUsage(600),
      ),
    );
    await replacePromise;
    await flushMicrotasks();

    expect(store.getState().tokenUsage?.estimated).toBe(600);
    expect(usageDeferreds).toHaveLength(5);
    usageDeferreds[4].def.resolve(makeTokenUsage(615));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(615);

    // Step 4b: Unchanged handleSend (no revision diff, no journal diff) triggers 0 polls
    const curBeforeNoop = store.getState().playthrough!;
    store.getState().setInput("Listen closely");
    const sendPromiseNoop = store.getState().handleSend();
    expect(sendDeferreds).toHaveLength(2);

    const ptAfterNoop: Playthrough = {
      ...curBeforeNoop,
      turn: curBeforeNoop.turn + 1,
      messages: [
        ...curBeforeNoop.messages,
        makeMessage("pt_rev_u3", "user", "Listen closely", { turn: 3 }),
        makeMessage("pt_rev_a3", "assistant", "Only wind answers.", { turn: 3 }),
      ],
    };
    sendDeferreds[1].def.resolve(
      makeTurnResponse(ptAfterNoop, "Only wind answers.", makeTokenUsage(640)),
    );
    await sendPromiseNoop;
    await flushMicrotasks();

    expect(usageDeferreds).toHaveLength(5);
    expect(store.getState().tokenUsage?.estimated).toBe(640);

    // Step 4c: choicesEnabled bounce (false -> true -> false) triggers 0 polls
    expect(revisions.choicesEnabled).toBe(false);
    const curBeforeBounce = store.getState().playthrough!;
    store.getState().setInput("Check the gate");
    const sendPromiseBounce = store.getState().handleSend();
    expect(sendDeferreds).toHaveLength(3);

    revisions.choicesEnabled = true;
    revisions.choicesEnabled = false;

    const ptAfterBounce: Playthrough = {
      ...curBeforeBounce,
      turn: curBeforeBounce.turn + 1,
      messages: [
        ...curBeforeBounce.messages,
        makeMessage("pt_rev_u4", "user", "Check the gate", { turn: 4 }),
        makeMessage("pt_rev_a4", "assistant", "The iron latch holds fast.", {
          turn: 4,
        }),
      ],
    };
    sendDeferreds[2].def.resolve(
      makeTurnResponse(
        ptAfterBounce,
        "The iron latch holds fast.",
        makeTokenUsage(660),
      ),
    );
    await sendPromiseBounce;
    await flushMicrotasks();

    expect(usageDeferreds).toHaveLength(5);
    expect(store.getState().tokenUsage?.estimated).toBe(660);

    // Step 4d: Aborted handleSend does not wedge contextUsageSeq
    store.getState().setInput("Force the latch");
    const abortSendPromise = store.getState().handleSend();
    expect(sendDeferreds).toHaveLength(4);
    store.getState().handleCancel();
    expect(sendDeferreds[3].signal?.aborted).toBe(true);
    sendDeferreds[3].def.reject(new DOMException("Aborted", "AbortError"));
    await abortSendPromise;
    await flushMicrotasks();

    expect(store.getState().loading).toBe(false);
    expect(store.getState().cancelledNotice).toBeTruthy();
    expect(usageDeferreds).toHaveLength(5);
    expect(store.getState().tokenUsage?.estimated).toBe(660);

    store.getState().refreshContextUsage(pt.id);
    expect(usageDeferreds).toHaveLength(6);
    usageDeferreds[5].def.resolve(makeTokenUsage(777));
    await flushMicrotasks();
    expect(store.getState().tokenUsage?.estimated).toBe(777);
  });

  it("playthroughStore_20TurnSeededRevisionStormAndReversedPolls_RemainsDeterministic", async () => {
    const runStorm = async (seed: number) => {
      const rng = mulberry32(seed);
      const { store, revisions, sendDeferreds, retryDeferreds, usageDeferreds } =
        createRevisionControlledStore({
          choicesEnabled: true,
          providersRevision: 0,
          presetsRevision: 0,
          settingsSavedRevision: 0,
          lorebooksRevision: 0,
        });

      const pt = makePlaythrough("pt_storm");
      let expectedFinalTokenUsage = makeTokenUsage(250);
      store
        .getState()
        .resetTurnState(pt, [], { initialTokenUsage: expectedFinalTokenUsage });
      expect(usageDeferreds).toHaveLength(0);

      const pollPayloads: TokenUsage[] = [];
      const queuePollPayload = (index: number) => {
        const payload = makeTokenUsage(5000 + index * 11);
        pollPayloads.push(payload);
        return payload;
      };

      const mutatedFields = new Set<keyof PromptRevisionsSnapshot>();
      let manualPollCount = 0;
      let expectedPostCommitPolls = 0;
      let actualPostCommitPolls = 0;
      let noChangeTurns = 0;
      let bounceTurns = 0;

      for (let turn = 0; turn < 20; turn += 1) {
        // Occasionally fire a pre-turn poll left unresolved across multiple turns
        if (turn === 0 || rng() < 0.45) {
          store.getState().refreshContextUsage(pt.id);
          manualPollCount += 1;
          expectedFinalTokenUsage = queuePollPayload(pollPayloads.length);
        }

        const startRev: PromptRevisionsSnapshot = { ...revisions };
        const curPt = store.getState().playthrough!;
        const isSend = turn % 2 === 0;
        let turnPromise: Promise<void>;

        if (isSend) {
          store.getState().setInput(`storm_action_${turn}`);
          turnPromise = store.getState().handleSend();
        } else {
          const headMsg = curPt.messages[curPt.messages.length - 1];
          turnPromise = store.getState().handleGenerateNextSwipe(headMsg);
        }

        // First 8 turns guarantee coverage of all 5 revision fields, no-change, bounce, and multi-field
        const kind = turn < 8 ? turn : Math.floor(rng() * 8);
        switch (kind) {
          case 0:
            revisions.choicesEnabled = !revisions.choicesEnabled;
            mutatedFields.add("choicesEnabled");
            break;
          case 1:
            revisions.providersRevision += 1;
            mutatedFields.add("providersRevision");
            break;
          case 2:
            revisions.presetsRevision += 1;
            mutatedFields.add("presetsRevision");
            break;
          case 3:
            revisions.settingsSavedRevision += 1;
            mutatedFields.add("settingsSavedRevision");
            break;
          case 4:
            revisions.lorebooksRevision += 1;
            mutatedFields.add("lorebooksRevision");
            break;
          case 5:
            noChangeTurns += 1;
            break;
          case 6:
            revisions.choicesEnabled = !revisions.choicesEnabled;
            revisions.choicesEnabled = !revisions.choicesEnabled;
            revisions.providersRevision += 1;
            revisions.providersRevision -= 1;
            bounceTurns += 1;
            break;
          default:
            revisions.choicesEnabled = !revisions.choicesEnabled;
            revisions.lorebooksRevision += 1;
            revisions.providersRevision += 1;
            mutatedFields.add("choicesEnabled");
            mutatedFields.add("lorebooksRevision");
            mutatedFields.add("providersRevision");
            break;
        }

        // Occasionally leave a mid-flight poll pending across turns
        if (rng() < 0.4) {
          store.getState().refreshContextUsage(pt.id);
          manualPollCount += 1;
          expectedFinalTokenUsage = queuePollPayload(pollPayloads.length);
        }

        const revChanged = didRevisionsDiffer(startRev, revisions);
        const turnUsage = makeTokenUsage(1000 + turn * 17);
        const usageCountBeforeCommit = usageDeferreds.length;

        const nextState: Playthrough = isSend
          ? {
              ...curPt,
              turn: curPt.turn + 1,
              messages: [
                ...curPt.messages,
                makeMessage(`storm_u_${turn}`, "user", `storm_action_${turn}`, {
                  turn: curPt.turn + 1,
                }),
                makeMessage(
                  `storm_a_${turn}`,
                  "assistant",
                  `storm_reply_${turn}`,
                  { turn: curPt.turn + 1 },
                ),
              ],
            }
          : {
              ...curPt,
              messages: [
                ...curPt.messages.slice(0, -1),
                makeMessage(
                  curPt.messages[curPt.messages.length - 1].id,
                  "assistant",
                  `${curPt.messages[curPt.messages.length - 1].content} [swipe_${turn}]`,
                  { turn: curPt.messages[curPt.messages.length - 1].turn },
                ),
              ],
            };

        if (isSend) {
          sendDeferreds[sendDeferreds.length - 1].def.resolve(
            makeTurnResponse(nextState, `storm_reply_${turn}`, turnUsage),
          );
        } else {
          retryDeferreds[retryDeferreds.length - 1].def.resolve(
            makeTurnResponse(nextState, `storm_swipe_${turn}`, turnUsage),
          );
        }

        await turnPromise;
        await flushMicrotasks();

        // Commit bumps contextUsageSeq, invalidating every earlier pending poll
        expectedFinalTokenUsage = turnUsage;

        const spawnedAfterCommit = usageDeferreds.length - usageCountBeforeCommit;
        expect(spawnedAfterCommit).toBe(revChanged ? 1 : 0);
        if (revChanged) {
          expectedPostCommitPolls += 1;
          actualPostCommitPolls += spawnedAfterCommit;
          expectedFinalTokenUsage = queuePollPayload(pollPayloads.length);
        }
      }

      expect(pollPayloads).toHaveLength(usageDeferreds.length);
      expect(actualPostCommitPolls).toBe(expectedPostCommitPolls);
      expect(usageDeferreds.length - manualPollCount).toBe(
        expectedPostCommitPolls,
      );

      // Resolve all accumulated /context-usage polls strictly newest-seq first, oldest-seq last
      for (let i = usageDeferreds.length - 1; i >= 0; i -= 1) {
        usageDeferreds[i].def.resolve(pollPayloads[i]);
        await flushMicrotasks(2);
      }
      await flushMicrotasks();

      return {
        tokenUsage: store.getState().tokenUsage,
        expectedFinalTokenUsage,
        contextUsageChoicesArgs: usageDeferreds.map((entry) => entry.choicesEnabled),
        messages: store.getState().playthrough!.messages,
        mutatedFields,
        noChangeTurns,
        bounceTurns,
        manualPollCount,
        expectedPostCommitPolls,
        actualPostCommitPolls,
      };
    };

    // Act
    const run1 = await runStorm(0x2026cafe);
    const run2 = await runStorm(0x2026cafe);

    // Assert: coverage, exact post-commit poll count, latest-seq winner, determinism
    expect(run1.mutatedFields.size).toBe(5);
    expect(run1.noChangeTurns).toBeGreaterThanOrEqual(1);
    expect(run1.bounceTurns).toBeGreaterThanOrEqual(1);
    expect(run1.manualPollCount).toBeGreaterThanOrEqual(1);
    expect(run1.actualPostCommitPolls).toBe(run1.expectedPostCommitPolls);
    expect(run1.tokenUsage).toEqual(run1.expectedFinalTokenUsage);
    expect(JSON.stringify(run2.tokenUsage)).toBe(JSON.stringify(run1.tokenUsage));
    expect(JSON.stringify(run2.contextUsageChoicesArgs)).toBe(
      JSON.stringify(run1.contextUsageChoicesArgs),
    );
    expect(JSON.stringify(run2.messages)).toBe(JSON.stringify(run1.messages));
  });
});
