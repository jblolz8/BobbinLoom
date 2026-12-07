import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/client/api/client";
import {
  createProviderConnection,
  type ProviderConnection,
  type ProviderRegistry,
  resolveActiveImageConnection,
  setActiveProviderConnection,
  setEmbeddingTextProvider,
} from "../src/client/api/providers";
import {
  CHAT_PREFERENCE_DEFAULTS,
  updateTagTaxonomy,
  updateViewPreferences,
} from "../src/client/api/settings";
import {
  type AdoptionOutcome,
  resetAdoptionCache,
} from "../src/client/api/settingsAdoption";
import {
  type DraftStorageLike,
  draftStorageKey,
  extractRawError,
  isAbortError,
  readLocalDraft,
  resolveDraft,
  writeLocalDraft,
} from "../src/client/engine/playthroughSession";
import {
  type AppRoute,
  HOME_TABS,
  isHomeTab,
  parseRouteFromSearch,
  routesEqual,
  routeToUrl,
} from "../src/client/engine/urlSync";
import {
  createPreferencesStore,
  preferencesStore,
  resetPreferencesStore,
} from "../src/client/stores/preferencesStore";
import type {
  MessageFontSize,
  TagTaxonomyConfig,
  ViewPreferences,
} from "../src/schemas";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function makeConnection(
  overrides: Partial<ProviderConnection> &
    Pick<ProviderConnection, "id" | "kind">,
): ProviderConnection {
  return {
    label: overrides.id,
    baseUrl: "https://example.invalid/v1",
    model: "test-model",
    temperature: 0.7,
    maxTokens: 1024,
    contextWindow: 8192,
    hasApiKey: false,
    apiKeyMasked: null,
    ...overrides,
  };
}

function createMemoryDraftStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  const getItem = vi.fn((key: string) => map.get(key) ?? null);
  const setItem = vi.fn((key: string, value: string) => {
    map.set(key, value);
  });
  const removeItem = vi.fn((key: string) => {
    map.delete(key);
  });
  const storage: DraftStorageLike = { getItem, setItem, removeItem };
  return { storage, map, getItem, setItem, removeItem };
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

const OUTER_NON_WHITESPACE_CHARS = [
  "a",
  "Z",
  "0",
  "9",
  "pt",
  "é",
  "中",
  "🧵",
] as const;

const PLAYTHROUGH_ID_MIDDLE_CHARS = [
  "a",
  "B",
  "7",
  "-",
  "_",
  " ",
  "%",
  "&",
  "=",
  "#",
  "?",
  "é",
  "中",
  "🎲",
  "🧵",
] as const;

const ADVERSARIAL_QUERY_TOKENS = [
  "",
  "?",
  "??",
  "&",
  "=",
  "%E0%A4%A",
  "%ZZ",
  "%",
  "%00",
  "__proto__=1",
  "constructor=2",
  "toString=3",
  "play=__proto__",
  "tab=__proto__",
  "play=constructor",
  "play=pt_1",
  "play=pt_2",
  "play=%20%20",
  "play=%09%0A",
  "play=",
  "play=%F0%9F%A7%B5",
  "play=a%25b%26c%3Dd",
  "tab=docs",
  "tab=personas",
  "tab=%20docs%20",
  "tab=%20%20",
  "tab=evil",
  "tab=PLAYTHROUGHS",
  "foo=bar",
] as const;

function generateSeededPlaythroughId(rng: () => number): string {
  const first =
    OUTER_NON_WHITESPACE_CHARS[
      Math.floor(rng() * OUTER_NON_WHITESPACE_CHARS.length)
    ];
  const last =
    OUTER_NON_WHITESPACE_CHARS[
      Math.floor(rng() * OUTER_NON_WHITESPACE_CHARS.length)
    ];
  const middleLen = Math.floor(rng() * 16);
  let middle = "";
  for (let i = 0; i < middleLen; i++) {
    middle +=
      PLAYTHROUGH_ID_MIDDLE_CHARS[
        Math.floor(rng() * PLAYTHROUGH_ID_MIDDLE_CHARS.length)
      ];
  }
  return `${first}${middle}${last}`;
}

function generateSeededAdversarialSearch(rng: () => number): string {
  const prefixRoll = rng();
  const prefix = prefixRoll < 0.45 ? "?" : prefixRoll < 0.85 ? "" : "??";
  const tokenCount = 1 + Math.floor(rng() * 4);
  const parts: string[] = [];
  for (let i = 0; i < tokenCount; i++) {
    parts.push(
      ADVERSARIAL_QUERY_TOKENS[
        Math.floor(rng() * ADVERSARIAL_QUERY_TOKENS.length)
      ],
    );
  }
  return `${prefix}${parts.join("&")}`;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetAdoptionCache();
  resetPreferencesStore();
});

describe("phase6c preferencesStore, playthroughSession drafts/errors, and urlSync", () => {
  it("preferencesStore_HydrationDedupeTouchedKeysTaxonomyFenceAndSelectiveRevisions", async () => {
    const adoptLocalPreferences = vi.fn<() => Promise<AdoptionOutcome>>();
    const updateViewPreferencesMock = vi
      .fn<(patch: ViewPreferences) => Promise<ViewPreferences>>()
      .mockResolvedValue({});
    const getTagTaxonomy =
      vi.fn<() => Promise<{ tagTaxonomy: TagTaxonomyConfig }>>();
    const applyMessageFontSize = vi.fn<(size: MessageFontSize) => void>();

    const store = createPreferencesStore({
      adoptLocalPreferences,
      updateViewPreferences: updateViewPreferencesMock,
      getTagTaxonomy,
      applyMessageFontSize,
    });

    // Failed adoptLocalPreferences keeps hydrated=false and permits retry
    adoptLocalPreferences.mockRejectedValueOnce(new Error("offline"));
    await store.getState().hydratePreferences();
    expect(store.getState().hydrated).toBe(false);
    expect(adoptLocalPreferences).toHaveBeenCalledTimes(1);

    // Concurrent retry dedupes and preserves mid-flight touched chat keys
    const hydrateDeferred = createDeferred<AdoptionOutcome>();
    adoptLocalPreferences.mockReturnValueOnce(hydrateDeferred.promise);
    const h1 = store.getState().hydratePreferences();
    const h2 = store.getState().hydratePreferences();
    expect(h1).toBe(h2);
    expect(adoptLocalPreferences).toHaveBeenCalledTimes(2);

    store.getState().setChatPreference("choicesEnabled", false);
    store.getState().setChatPreference("messageFontSize", "lg");
    expect(applyMessageFontSize).toHaveBeenCalledWith("lg");

    hydrateDeferred.resolve({
      preferences: {
        chat: {
          choicesEnabled: true,
          showDebug: false,
          messageFontSize: "sm",
        },
      },
      changed: false,
    });
    await h1;

    expect(store.getState().hydrated).toBe(true);
    expect(store.getState().chat.choicesEnabled).toBe(false);
    expect(store.getState().chat.messageFontSize).toBe("lg");
    expect(store.getState().chat.showDebug).toBe(false);
    expect(applyMessageFontSize).not.toHaveBeenCalledWith("sm");
    expect(applyMessageFontSize).toHaveBeenCalledTimes(1);

    // Failed ensureTagTaxonomyLoaded returns null, concurrent retry dedupes, setTagTaxonomy fences stale response
    getTagTaxonomy.mockRejectedValueOnce(new Error("taxonomy unavailable"));
    expect(await store.getState().ensureTagTaxonomyLoaded()).toBeNull();
    expect(store.getState().tagTaxonomy).toBeNull();

    const taxDeferred = createDeferred<{ tagTaxonomy: TagTaxonomyConfig }>();
    getTagTaxonomy.mockReturnValueOnce(taxDeferred.promise);
    const t1 = store.getState().ensureTagTaxonomyLoaded();
    const t2 = store.getState().ensureTagTaxonomyLoaded();
    expect(t1).toBe(t2);
    expect(getTagTaxonomy).toHaveBeenCalledTimes(2);

    const newer: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "newer",
          label: "Newer",
          prefixes: ["new:"],
          color: "#22aa44",
        },
      ],
      tagOverrides: { alpha: "newer" },
    };
    const stale: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "stale",
          label: "Stale",
          prefixes: ["old:"],
          color: "#aa2244",
        },
      ],
      tagOverrides: { alpha: "stale" },
    };

    store.getState().setTagTaxonomy(newer);
    taxDeferred.resolve({ tagTaxonomy: stale });
    const taxResolved = await t1;

    expect(taxResolved).toEqual(newer);
    expect(store.getState().tagTaxonomy).toEqual(newer);

    // applyViewPreferencesPatch shallow-merges library patches & bumps revisions selectively
    expect(store.getState().libraryPrefsRevision).toBe(0);
    expect(store.getState().storagePrefsRevision).toBe(0);

    store.getState().applyViewPreferencesPatch({
      library: { playthroughShowFullTitle: true },
    });
    expect(store.getState().libraryPrefsRevision).toBe(1);
    expect(store.getState().storagePrefsRevision).toBe(0);
    expect(store.getState().lastLibraryPatch).toEqual({
      playthroughShowFullTitle: true,
    });

    store.getState().applyViewPreferencesPatch({
      library: { playthroughShowAllTags: false },
    });
    expect(store.getState().libraryPrefsRevision).toBe(2);
    expect(store.getState().storagePrefsRevision).toBe(0);
    expect(store.getState().lastLibraryPatch).toEqual({
      playthroughShowFullTitle: true,
      playthroughShowAllTags: false,
    });

    store
      .getState()
      .applyViewPreferencesPatch({ storage: { exportFormat: "png" } });
    expect(store.getState().storagePrefsRevision).toBe(1);
    expect(store.getState().libraryPrefsRevision).toBe(2);
    expect(store.getState().lastStoragePatch).toEqual({
      exportFormat: "png",
    });

    store.getState().applyViewPreferencesPatch({ chat: { showDebug: false } });
    store.getState().applyViewPreferencesPatch({});
    expect(store.getState().libraryPrefsRevision).toBe(2);
    expect(store.getState().storagePrefsRevision).toBe(1);

    // resetForTests clears touchedChatKeys, hydrated, tagTaxonomy, and revisions
    store.getState().bumpProvidersRevision();
    store.getState().bumpThemeRevision();
    store.getState().bumpSettingsSavedRevision();
    store.getState().resetForTests();

    expect(store.getState().hydrated).toBe(false);
    expect(store.getState().tagTaxonomy).toBeNull();
    expect(store.getState().lastLibraryPatch).toBeNull();
    expect(store.getState().libraryPrefsRevision).toBe(0);
    expect(store.getState().lastStoragePatch).toBeNull();
    expect(store.getState().storagePrefsRevision).toBe(0);
    expect(store.getState().providersRevision).toBe(0);
    expect(store.getState().themeRevision).toBe(0);
    expect(store.getState().settingsSavedRevision).toBe(0);
    expect(store.getState().chat).toEqual(CHAT_PREFERENCE_DEFAULTS);

    applyMessageFontSize.mockClear();
    adoptLocalPreferences.mockResolvedValueOnce({
      preferences: {
        chat: {
          choicesEnabled: true,
          showDebug: false,
          messageFontSize: "sm",
        },
      },
      changed: false,
    });
    await store.getState().hydratePreferences();

    expect(store.getState().hydrated).toBe(true);
    expect(store.getState().chat.choicesEnabled).toBe(true);
    expect(store.getState().chat.showDebug).toBe(false);
    expect(store.getState().chat.messageFontSize).toBe("sm");
    expect(applyMessageFontSize).toHaveBeenCalledWith("sm");
  });

  it("BUG-074: preferencesStore_MidFlightResetForTests_FencesStaleTaxonomyAndHydrate", async () => {
    const taxDeferred = createDeferred<{ tagTaxonomy: TagTaxonomyConfig }>();
    const hydrateDeferred = createDeferred<AdoptionOutcome>();

    const store = createPreferencesStore({
      getTagTaxonomy: vi.fn(() => taxDeferred.promise),
      adoptLocalPreferences: vi.fn(() => hydrateDeferred.promise),
      updateViewPreferences: vi.fn(async () => ({})),
      applyMessageFontSize: vi.fn(),
    });

    const pendingTaxonomy = store.getState().ensureTagTaxonomyLoaded();
    const pendingHydrate = store.getState().hydratePreferences();

    // Reset while both pre-reset async reads are still in flight
    store.getState().resetForTests();

    taxDeferred.resolve({
      tagTaxonomy: {
        customCategories: [
          {
            id: "stale",
            label: "Stale",
            prefixes: ["stale:"],
            color: "#112233",
          },
        ],
        tagOverrides: { staleTag: "stale" },
      },
    });
    hydrateDeferred.resolve({
      preferences: { chat: { showDebug: false } },
      changed: false,
    });

    await Promise.allSettled([pendingTaxonomy, pendingHydrate]);
    await flushMicrotasks();

    expect(store.getState().tagTaxonomy).toBeNull();
    expect(store.getState().hydrated).toBe(false);
    expect(store.getState().chat.showDebug).toBe(
      CHAT_PREFERENCE_DEFAULTS.showDebug,
    );
  });

  it("preferencesStore_SingletonApiObserverBridgeAndResolveActiveImageConnection", async () => {
    resetPreferencesStore();

    const text1 = makeConnection({ id: "text-1", kind: "text" });
    const img1 = makeConnection({ id: "img-1", kind: "image" });
    const img2 = makeConnection({ id: "img-2", kind: "image" });
    const sampleRegistry: ProviderRegistry = {
      activeTextProviderId: "text-1",
      activeImageProviderId: "img-1",
      connections: [text1, img1, img2],
      warnings: [],
    };
    const deferredViewPrefsResponse = createDeferred<Response>();
    const serverTaxonomy: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "world",
          label: "World",
          prefixes: ["w:"],
          color: "#336699",
        },
      ],
      tagOverrides: { lore: "world", extra: "world" },
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;

        if (url === "/api/settings/providers") {
          return new Response(JSON.stringify(text1), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (
          url.endsWith("/active") ||
          url === "/api/settings/providers/embedding-provider"
        ) {
          return new Response(JSON.stringify(sampleRegistry), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "/api/settings/preferences") {
          return deferredViewPrefsResponse.promise;
        }
        if (url === "/api/settings/tag-taxonomy") {
          return new Response(JSON.stringify({ tagTaxonomy: serverTaxonomy }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });

    try {
      expect(preferencesStore.getState().providersRevision).toBe(0);

      await createProviderConnection({
        kind: "text",
        label: "Text 1",
        baseUrl: "https://example.invalid/v1",
        model: "test-model",
      });
      expect(preferencesStore.getState().providersRevision).toBe(1);

      await setActiveProviderConnection("text-1");
      expect(preferencesStore.getState().providersRevision).toBe(2);

      await setEmbeddingTextProvider("text-1");
      expect(preferencesStore.getState().providersRevision).toBe(3);

      // updateViewPreferences notifies singleton store synchronously before fetch settles
      const viewUpdatePromise = updateViewPreferences({
        library: { playthroughShowFullTitle: true },
      });
      expect(preferencesStore.getState().libraryPrefsRevision).toBe(1);
      expect(preferencesStore.getState().lastLibraryPatch).toEqual({
        playthroughShowFullTitle: true,
      });

      deferredViewPrefsResponse.resolve(
        new Response(
          JSON.stringify({
            preferences: { library: { playthroughShowFullTitle: true } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await viewUpdatePromise;

      const requestedTaxonomy: TagTaxonomyConfig = {
        customCategories: [],
        tagOverrides: { lore: "world" },
      };
      await updateTagTaxonomy(requestedTaxonomy);
      expect(preferencesStore.getState().tagTaxonomy).toEqual(serverTaxonomy);

      // resolveActiveImageConnection strict kind === "image" isolation
      expect(resolveActiveImageConnection(sampleRegistry, "img-2")).toEqual(
        img2,
      );
      expect(resolveActiveImageConnection(sampleRegistry, "text-1")).toEqual(
        img1,
      );

      const textActiveImageRegistry: ProviderRegistry = {
        ...sampleRegistry,
        activeImageProviderId: "text-1",
      };
      expect(resolveActiveImageConnection(textActiveImageRegistry)).toEqual(
        img1,
      );

      const textOnlyRegistry: ProviderRegistry = {
        activeTextProviderId: "text-1",
        activeImageProviderId: "text-1",
        connections: [text1],
        warnings: [],
      };
      expect(resolveActiveImageConnection(textOnlyRegistry)).toBeNull();
      expect(
        resolveActiveImageConnection(textOnlyRegistry, "text-1"),
      ).toBeNull();
    } finally {
      fetchSpy.mockRestore();
      resetPreferencesStore();
    }
  });

  it("playthroughSession_DraftStorageAndErrorHelpers_ValidBoundaries", () => {
    // readLocalDraft boundaries
    expect(readLocalDraft("pt_null", null)).toBeNull();

    const throwingReadStorage: DraftStorageLike = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {},
      removeItem: () => {},
    };
    expect(readLocalDraft("pt_err", throwingReadStorage)).toBeNull();

    for (const badRaw of [
      "{not-json",
      "null",
      "[]",
      '{"text":123,"at":1}',
      '{"text":"ok","at":"1"}',
    ]) {
      const mem = createMemoryDraftStorage({
        [draftStorageKey("pt_bad")]: badRaw,
      });
      expect(readLocalDraft("pt_bad", mem.storage)).toBeNull();
    }

    // writeLocalDraft boundaries
    const mem = createMemoryDraftStorage();
    const fixedNow = 1_700_000_000_000;
    writeLocalDraft("pt_1", "unsent draft", mem.storage, fixedNow);
    expect(mem.setItem).toHaveBeenCalledTimes(1);
    expect(mem.setItem).toHaveBeenCalledWith(
      draftStorageKey("pt_1"),
      JSON.stringify({ text: "unsent draft", at: fixedNow }),
    );
    expect(readLocalDraft("pt_1", mem.storage)).toEqual({
      text: "unsent draft",
      at: fixedNow,
    });

    writeLocalDraft("pt_1", "", mem.storage, fixedNow);
    expect(mem.removeItem).toHaveBeenCalledTimes(1);
    expect(mem.removeItem).toHaveBeenCalledWith(draftStorageKey("pt_1"));
    expect(readLocalDraft("pt_1", mem.storage)).toBeNull();

    const throwingWriteStorage: DraftStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {
        throw new Error("quota exceeded");
      },
    };
    expect(() =>
      writeLocalDraft("pt_throw", "abc", throwingWriteStorage, fixedNow),
    ).not.toThrow();
    expect(() =>
      writeLocalDraft("pt_throw", "", throwingWriteStorage, fixedNow),
    ).not.toThrow();

    // resolveDraft boundaries
    expect(resolveDraft(null, mem.storage)).toEqual({
      text: "",
      localWins: false,
    });

    const serverIso = "2026-01-01T00:00:00.000Z";
    const serverAt = Date.parse(serverIso);

    const tieStorage = createMemoryDraftStorage();
    writeLocalDraft("pt_tie", "local tie", tieStorage.storage, serverAt);
    expect(
      resolveDraft(
        { id: "pt_tie", draft: "server tie", draftUpdatedAt: serverIso },
        tieStorage.storage,
      ),
    ).toEqual({ text: "server tie", localWins: false });

    const newerStorage = createMemoryDraftStorage();
    writeLocalDraft(
      "pt_newer",
      "local newer",
      newerStorage.storage,
      serverAt + 1,
    );
    expect(
      resolveDraft(
        { id: "pt_newer", draft: "server older", draftUpdatedAt: serverIso },
        newerStorage.storage,
      ),
    ).toEqual({ text: "local newer", localWins: true });

    const emptyNewerStorage = createMemoryDraftStorage({
      [draftStorageKey("pt_empty")]: JSON.stringify({
        text: "",
        at: serverAt + 1,
      }),
    });
    expect(
      resolveDraft(
        { id: "pt_empty", draft: "server older", draftUpdatedAt: serverIso },
        emptyNewerStorage.storage,
      ),
    ).toEqual({ text: "", localWins: true });

    // extractRawError boundaries
    expect(
      extractRawError(new ApiError("msg", 500, '{"error":"raw details"}')),
    ).toBe('{"error":"raw details"}');
    expect(extractRawError(new ApiError("fallback msg", 500, ""))).toBe(
      "fallback msg",
    );
    expect(extractRawError(new Error("plain error"))).toBe("plain error");
    expect(extractRawError("oops")).toBe("oops");
    expect(extractRawError(42)).toBe("42");
    expect(extractRawError(null)).toBe("null");
    expect(extractRawError(undefined)).toBe("undefined");

    // isAbortError boundaries
    expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
    expect(
      isAbortError(Object.assign(new Error("aborted"), { name: "AbortError" })),
    ).toBe(true);
    expect(isAbortError(new Error("other"))).toBe(false);
    expect(isAbortError({ name: "AbortError" })).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError("AbortError")).toBe(false);
  });

  it("BUG-070: playthroughSession_ReadLocalDraft_RejectsNonFiniteInfinityTimestamp", () => {
    const { storage } = createMemoryDraftStorage({
      [draftStorageKey("pt_inf")]: '{"text":"poison","at":1e309}',
    });

    expect(readLocalDraft("pt_inf", storage)).toBeNull();
    expect(
      resolveDraft(
        {
          id: "pt_inf",
          draft: "server ok",
          draftUpdatedAt: "2026-01-01T00:00:00.000Z",
        },
        storage,
      ),
    ).toEqual({ text: "server ok", localWins: false });
  });

  it("BUG-071: playthroughSession_ResolveDraft_CorruptServerTimestampFallsBackToLocal", () => {
    const { storage } = createMemoryDraftStorage({
      [draftStorageKey("pt_nan")]: JSON.stringify({
        text: "local wins",
        at: 1_700_000_000_000,
      }),
    });

    expect(
      resolveDraft(
        {
          id: "pt_nan",
          draft: "server stale",
          draftUpdatedAt: "not-a-date",
        },
        storage,
      ),
    ).toEqual({ text: "local wins", localWins: true });
  });

  it("urlSync_SeededFuzzRoundTripAndAdversarialQueryIdempotence_IsDeterministic", () => {
    // 500 seeded playthroughId round-trips
    const idRng = mulberry32(20260603);
    for (let i = 0; i < 500; i++) {
      const playthroughId = generateSeededPlaythroughId(idRng);
      const route: AppRoute = { view: "play", playthroughId };
      const url = routeToUrl(route);
      expect(url.startsWith("/")).toBe(true);
      const parsed = parseRouteFromSearch(url.slice(1));
      expect(routesEqual(parsed, route)).toBe(true);
    }

    // All HOME_TABS round-trip
    for (const tab of HOME_TABS) {
      const route: AppRoute = { view: "home", tab };
      const url = routeToUrl(route);
      if (tab === "playthroughs") {
        expect(url).toBe("/");
      } else {
        expect(url).toBe(`/?tab=${tab}`);
      }
      const parsed = parseRouteFromSearch(url.slice(1));
      expect(routesEqual(parsed, route)).toBe(true);
    }

    // 1,000 seeded adversarial search strings — deterministic & idempotent
    const runAdversarialPass = (seed: number) => {
      const rng = mulberry32(seed);
      const trace: Array<{ first: AppRoute; url: string; second: AppRoute }> =
        [];

      const pinnedAdversarialInputs = [
        "?%E0%A4%A",
        "?play=%E0%A4%A",
        "?__proto__=1&constructor=2",
        "?play=__proto__&tab=constructor",
        "?play=first&play=second&tab=docs&tab=personas",
        "?play=%20%20&tab=evil",
      ];

      for (let i = 0; i < 1000; i++) {
        const search =
          i < pinnedAdversarialInputs.length
            ? pinnedAdversarialInputs[i]
            : generateSeededAdversarialSearch(rng);

        const first = parseRouteFromSearch(search);
        if (first.view === "home") {
          expect(isHomeTab(first.tab)).toBe(true);
        } else {
          expect(typeof first.playthroughId).toBe("string");
          expect(first.playthroughId.length).toBeGreaterThan(0);
          expect(first.playthroughId).toBe(first.playthroughId.trim());
        }

        const url = routeToUrl(first);
        expect(url.startsWith("/")).toBe(true);
        const second = parseRouteFromSearch(url.slice(1));
        expect(routesEqual(first, second)).toBe(true);

        trace.push({ first, url, second });
      }
      return trace;
    };

    const run1 = runAdversarialPass(42);
    const run2 = runAdversarialPass(42);
    expect(run1).toEqual(run2);
  });
});
