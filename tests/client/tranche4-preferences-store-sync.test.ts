import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { patchAppSettings } from "../../src/client/api/settings";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import type { TagTaxonomyConfig } from "../../src/schemas";
import { resolveAppSettings } from "../../src/schemas/settingsDefaults";

type FetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("preferencesStore synchronization with settings API", () => {
  beforeEach(() => {
    resetPreferencesStore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPreferencesStore();
  });

  it("patchAppSettings synchronously notifies viewPreferencesListeners before HTTP resolves, then notifies tagTaxonomyListeners with server response, and merges sequential group patches", async () => {
    // Arrange
    const serverTaxonomy: TagTaxonomyConfig = {
      customCategories: [
        {
          id: "world",
          label: "World",
          prefixes: ["world:"],
          color: "#38bdf8",
        },
      ],
      tagOverrides: { lore: "world", canon: "world" },
    };

    const firstServerResponse = resolveAppSettings({
      themeMode: "light",
      tagTaxonomy: serverTaxonomy,
      viewPreferences: { library: { viewMode: "list" } },
    });
    const secondServerResponse = resolveAppSettings({
      themeMode: "light",
      tagTaxonomy: serverTaxonomy,
      viewPreferences: {
        library: { viewMode: "list" },
        storage: { exportFormat: "png" },
      },
    });

    const firstPatchDeferred = createDeferred<Response>();
    const fetchMock = vi
      .fn<FetchFn>()
      .mockImplementationOnce(() => firstPatchDeferred.promise)
      .mockImplementationOnce(async () => jsonResponse(secondServerResponse));
    vi.stubGlobal("fetch", fetchMock);

    // Act: issue first PATCH and inspect synchronous store updates before HTTP resolves
    const pendingPatch = patchAppSettings({
      themeMode: "light",
      viewPreferences: { library: { viewMode: "list" } },
      tagTaxonomy: {
        customCategories: [],
        tagOverrides: { lore: "world" },
      },
    });

    // Assert: viewPreferences updated synchronously while tagTaxonomy awaits server response
    const preResolveState = preferencesStore.getState();
    expect(preResolveState.viewPreferences.library.viewMode).toBe("list");
    expect(preResolveState.libraryPrefsRevision).toBe(1);
    expect(preResolveState.lastLibraryPatch).toEqual({ viewMode: "list" });
    expect(preResolveState.tagTaxonomy).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({ method: "PATCH" }),
    );

    // Act: resolve first PATCH
    firstPatchDeferred.resolve(jsonResponse(firstServerResponse));
    await pendingPatch;

    // Assert: tagTaxonomy reflects authoritative server response
    expect(preferencesStore.getState().tagTaxonomy).toEqual(serverTaxonomy);

    // Act: patch a sibling viewPreferences group sequentially
    await patchAppSettings({
      viewPreferences: { storage: { exportFormat: "png" } },
    });

    // Assert: sibling library group and revision are preserved alongside storage update
    const finalState = preferencesStore.getState();
    expect(finalState.storagePrefsRevision).toBe(1);
    expect(finalState.libraryPrefsRevision).toBe(1);
    expect(finalState.viewPreferences.storage.exportFormat).toBe("png");
    expect(finalState.viewPreferences.library.viewMode).toBe("list");
  });

  it("resetPreferencesStore fences in-flight hydratePreferences responses so stale GET /api/settings/preferences never pollutes reset state", async () => {
    // Arrange
    const hydrateDeferred = createDeferred<Response>();
    const fetchMock = vi
      .fn<FetchFn>()
      .mockImplementationOnce(() => hydrateDeferred.promise);
    vi.stubGlobal("fetch", fetchMock);

    // Act: start hydration, reset store while request is pending, then settle stale response
    const hydratePromise = preferencesStore.getState().hydratePreferences();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/preferences",
      expect.any(Object),
    );

    resetPreferencesStore();

    hydrateDeferred.resolve(
      jsonResponse({
        preferences: {
          chat: { showDebug: false },
          library: { viewMode: "grid" },
        },
      }),
    );
    await hydratePromise;

    // Assert: stale hydration payload was discarded and defaults remain intact
    const state = preferencesStore.getState();
    expect(state.hydrated).toBe(false);
    expect(state.chat.showDebug).toBe(true);
    expect(state.viewPreferences.library.viewMode).toBe("portrait");
    expect(state.libraryPrefsRevision).toBe(0);
  });

  it("BUG-107: applyViewPreferencesPatch keeps top-level preferencesStore.chat synced with viewPreferences.chat", async () => {
    // Arrange
    const chatPatch = {
      showDebug: false,
      choicesEnabled: false,
      messageFontSize: "lg" as const,
    };
    const serverResponse = resolveAppSettings({
      viewPreferences: { chat: chatPatch },
    });

    const fetchMock = vi
      .fn<FetchFn>()
      .mockImplementationOnce(async () => jsonResponse(serverResponse));
    vi.stubGlobal("fetch", fetchMock);

    // Act
    await patchAppSettings({
      viewPreferences: { chat: chatPatch },
    });

    // Assert: state.chat stays synchronized with state.viewPreferences.chat
    const state = preferencesStore.getState();
    expect(state.viewPreferences.chat).toMatchObject(chatPatch);
    expect(state.chat).toMatchObject(chatPatch);
  });
});
