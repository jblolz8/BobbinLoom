import { describe, expect, it, vi } from "vitest";
import type { SettingsProviderKind, SettingsTab } from "../../src/client/api";
import {
  createPreferencesStore,
  type PreferencesState,
  type PreferencesStoreDeps,
} from "../../src/client/stores/preferencesStore";
import {
  AppSettingsSchema,
  type ViewPreferences,
  ViewPreferencesSchema,
} from "../../src/schemas/settings";
import {
  resolveViewPreferences,
  VIEW_PREFERENCE_DEFAULTS,
} from "../../src/schemas/settingsDefaults";

const SETTINGS_TABS: readonly SettingsTab[] = [
  "provider",
  "prompts",
  "regex",
  "tags",
  "chat",
  "interface",
  "appearance",
  "storage",
];

const PROVIDER_KINDS: readonly SettingsProviderKind[] = [
  "text",
  "image",
  "overrides",
];

const LIBRARY_VIEW_MODES = ["portrait", "list", "grid"] as const;

const TRANSIENT_PREFERENCE_KEYS = [
  "lastSettingsTab",
  "lastSettingsProviderKind",
] as const;

type PreferencesDataSnapshot = Pick<
  PreferencesState,
  | "chat"
  | "viewPreferences"
  | "hydrated"
  | "tagTaxonomy"
  | "lastLibraryPatch"
  | "libraryPrefsRevision"
  | "lastStoragePatch"
  | "storagePrefsRevision"
  | "providersRevision"
  | "presetsRevision"
  | "lorebooksRevision"
  | "charactersRevision"
  | "themeRevision"
  | "settingsSavedRevision"
  | "lastSettingsTab"
  | "lastSettingsProviderKind"
> & {
  notificationCount: number;
  updateCallCount: number;
};

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolveFn: (value: T) => void = () => {
    throw new Error("Deferred promise executor did not run synchronously");
  };
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

function createMockDeps(viewPreferencesPromise?: Promise<ViewPreferences>) {
  const getViewPreferences = vi.fn(
    (): Promise<ViewPreferences> =>
      viewPreferencesPromise ?? Promise.resolve({}),
  );
  const updateViewPreferences = vi.fn(
    async (patch: ViewPreferences): Promise<ViewPreferences> => patch,
  );
  const getTagTaxonomy = vi.fn<PreferencesStoreDeps["getTagTaxonomy"]>(
    async () => ({
      tagTaxonomy: { customCategories: [], tagOverrides: {} },
    }),
  );
  const applyMessageFontSize = vi.fn<
    PreferencesStoreDeps["applyMessageFontSize"]
  >(() => {});

  const deps: PreferencesStoreDeps = {
    getViewPreferences,
    updateViewPreferences,
    getTagTaxonomy,
    applyMessageFontSize,
  };

  return {
    deps,
    getViewPreferences,
    updateViewPreferences,
    getTagTaxonomy,
    applyMessageFontSize,
  };
}

async function runSoak(seed: number): Promise<PreferencesDataSnapshot> {
  const nextFloat = createPrng(seed);
  const deferred = createDeferred<ViewPreferences>();
  const { deps, updateViewPreferences } = createMockDeps(deferred.promise);
  const store = createPreferencesStore(deps);

  let notificationCount = 0;
  const unsubscribe = store.subscribe(() => {
    notificationCount += 1;
  });

  const hydratePromise = store.getState().hydratePreferences();

  for (let step = 0; step < 500; step += 1) {
    if (step === 250) {
      const tabBeforeHydrate = store.getState().lastSettingsTab;
      const kindBeforeHydrate = store.getState().lastSettingsProviderKind;

      deferred.resolve({
        chat: { showDebug: true, choicesEnabled: false },
        nav: { showPlayNavTabs: false },
      });
      await hydratePromise;

      const afterHydrate = store.getState();
      expect(afterHydrate.hydrated).toBe(true);
      expect(afterHydrate.lastSettingsTab).toBe(tabBeforeHydrate);
      expect(afterHydrate.lastSettingsProviderKind).toBe(kindBeforeHydrate);
    }

    const op = Math.floor(nextFloat() * 5);

    switch (op) {
      case 0: {
        const beforeCount = notificationCount;
        const prevTab = store.getState().lastSettingsTab;
        const nextTab =
          nextFloat() < 0.25
            ? prevTab
            : SETTINGS_TABS[Math.floor(nextFloat() * SETTINGS_TABS.length)];
        store.getState().setLastSettingsTab(nextTab);
        const delta = notificationCount - beforeCount;
        expect(delta).toBe(nextTab === prevTab ? 0 : 1);
        expect(store.getState().lastSettingsTab).toBe(nextTab);
        break;
      }
      case 1: {
        const beforeCount = notificationCount;
        const prevKind = store.getState().lastSettingsProviderKind;
        const nextKind =
          nextFloat() < 0.25
            ? prevKind
            : PROVIDER_KINDS[Math.floor(nextFloat() * PROVIDER_KINDS.length)];
        store.getState().setLastSettingsProviderKind(nextKind);
        const delta = notificationCount - beforeCount;
        expect(delta).toBe(nextKind === prevKind ? 0 : 1);
        expect(store.getState().lastSettingsProviderKind).toBe(nextKind);
        break;
      }
      case 2: {
        const chatKey = nextFloat() < 0.5 ? "showDebug" : "choicesEnabled";
        const chatValue = nextFloat() < 0.5;
        store.getState().setChatPreference(chatKey, chatValue);
        break;
      }
      case 3: {
        const tabBefore = store.getState().lastSettingsTab;
        const kindBefore = store.getState().lastSettingsProviderKind;
        const showPlayNavTabs = nextFloat() < 0.5;
        const viewMode =
          LIBRARY_VIEW_MODES[
            Math.floor(nextFloat() * LIBRARY_VIEW_MODES.length)
          ];
        store.getState().applyViewPreferencesPatch({
          nav: { showPlayNavTabs },
          library: { viewMode },
        });
        expect(store.getState().lastSettingsTab).toBe(tabBefore);
        expect(store.getState().lastSettingsProviderKind).toBe(kindBefore);
        break;
      }
      default: {
        store.getState().bumpSettingsSavedRevision();
        break;
      }
    }
  }

  unsubscribe();
  await Promise.resolve();

  expect(updateViewPreferences.mock.calls.length).toBeGreaterThan(0);
  for (const [payload] of updateViewPreferences.mock.calls) {
    const serializedPayload = JSON.stringify(payload);
    for (const key of TRANSIENT_PREFERENCE_KEYS) {
      expect(serializedPayload).not.toContain(key);
    }
  }

  const finalState = store.getState();
  const serializedViewPreferences = JSON.stringify(finalState.viewPreferences);
  for (const key of TRANSIENT_PREFERENCE_KEYS) {
    expect(key in finalState.viewPreferences).toBe(false);
    expect(serializedViewPreferences).not.toContain(key);
  }

  return {
    chat: finalState.chat,
    viewPreferences: finalState.viewPreferences,
    hydrated: finalState.hydrated,
    tagTaxonomy: finalState.tagTaxonomy,
    lastLibraryPatch: finalState.lastLibraryPatch,
    libraryPrefsRevision: finalState.libraryPrefsRevision,
    lastStoragePatch: finalState.lastStoragePatch,
    storagePrefsRevision: finalState.storagePrefsRevision,
    providersRevision: finalState.providersRevision,
    presetsRevision: finalState.presetsRevision,
    lorebooksRevision: finalState.lorebooksRevision,
    charactersRevision: finalState.charactersRevision,
    themeRevision: finalState.themeRevision,
    settingsSavedRevision: finalState.settingsSavedRevision,
    lastSettingsTab: finalState.lastSettingsTab,
    lastSettingsProviderKind: finalState.lastSettingsProviderKind,
    notificationCount,
    updateCallCount: updateViewPreferences.mock.calls.length,
  };
}

describe("preferencesStore transient Settings modal tab memory & ADR-0003 isolation", () => {
  it("ADR-0003 schema & defaults isolation: lastSettingsTab and lastSettingsProviderKind never exist in persistent schemas or resolved view preferences", () => {
    const viewShapeKeys = Object.keys(ViewPreferencesSchema.shape);
    const appShapeKeys = Object.keys(AppSettingsSchema.shape);
    const defaultViewKeys = Object.keys(VIEW_PREFERENCE_DEFAULTS);
    const resolvedViewKeys = Object.keys(resolveViewPreferences());

    const parsedViewPrefs = ViewPreferencesSchema.parse({});
    const parsedAppSettings = AppSettingsSchema.parse({});
    const strippedViewPrefs = ViewPreferencesSchema.parse({
      lastSettingsTab: "appearance",
      lastSettingsProviderKind: "image",
    });
    const strippedAppSettings = AppSettingsSchema.parse({
      lastSettingsTab: "appearance",
      lastSettingsProviderKind: "image",
    });

    for (const key of TRANSIENT_PREFERENCE_KEYS) {
      expect(viewShapeKeys).not.toContain(key);
      expect(appShapeKeys).not.toContain(key);
      expect(defaultViewKeys).not.toContain(key);
      expect(resolvedViewKeys).not.toContain(key);

      expect(Object.keys(parsedViewPrefs)).not.toContain(key);
      expect(Object.keys(parsedAppSettings)).not.toContain(key);
      expect(key in parsedViewPrefs).toBe(false);
      expect(key in parsedAppSettings).toBe(false);

      expect(Object.keys(strippedViewPrefs)).not.toContain(key);
      expect(Object.keys(strippedAppSettings)).not.toContain(key);
      expect(key in strippedViewPrefs).toBe(false);
      expect(key in strippedAppSettings).toBe(false);
    }
  });

  it("setLastSettingsTab and setLastSettingsProviderKind bail out with zero subscriber notifications on identical writes and restore defaults on resetForTests", () => {
    const { deps, updateViewPreferences } = createMockDeps();
    const store = createPreferencesStore(deps);

    expect(store.getState().lastSettingsTab).toBe("provider");
    expect(store.getState().lastSettingsProviderKind).toBe("text");

    const listener = vi.fn<() => void>(() => {});
    const unsubscribe = store.subscribe(listener);

    store.getState().setLastSettingsTab("provider");
    expect(listener).toHaveBeenCalledTimes(0);

    store.getState().setLastSettingsTab("appearance");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getState().lastSettingsTab).toBe("appearance");

    store.getState().setLastSettingsTab("appearance");
    expect(listener).toHaveBeenCalledTimes(1);

    store.getState().setLastSettingsProviderKind("image");
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getState().lastSettingsProviderKind).toBe("image");

    store.getState().setLastSettingsProviderKind("image");
    expect(listener).toHaveBeenCalledTimes(2);

    expect(updateViewPreferences).toHaveBeenCalledTimes(0);

    unsubscribe();
    store.getState().resetForTests();

    expect(store.getState().lastSettingsTab).toBe("provider");
    expect(store.getState().lastSettingsProviderKind).toBe("text");
  });

  it("500-step seeded determinism micro-soak across transient tab memory, mid-run hydratePreferences, and applyViewPreferencesPatch preserves ADR-0003 isolation", async () => {
    const runA = await runSoak(1337);
    const runB = await runSoak(1337);

    expect(runA).toEqual(runB);
    expect(runA.hydrated).toBe(true);
    expect(runA.updateCallCount).toBeGreaterThan(0);
    expect(runA.settingsSavedRevision).toBeGreaterThan(0);
  });
});
