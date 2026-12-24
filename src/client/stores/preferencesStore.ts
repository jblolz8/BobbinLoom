import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { TagTaxonomyConfig, ViewPreferences } from "../../schemas";
import { onCharactersUpdated } from "../api/characters";
import { onLorebooksUpdated } from "../api/lorebooks";
import { onProvidersUpdated } from "../api/providers";
import { onScenariosUpdated } from "../api/scenarios";
import {
  applyMessageFontSize,
  CHAT_PREFERENCE_DEFAULTS,
  getTagTaxonomy,
  getViewPreferences,
  onPresetsUpdated,
  onTagTaxonomyUpdated,
  onThemeApplied,
  onViewPreferencesUpdated,
  type ResolvedChatPreferences,
  type ResolvedViewPreferences,
  resolveChatPreferences,
  resolveViewPreferences,
  type SettingsProviderKind,
  type SettingsTab,
  updateViewPreferences,
} from "../api/settings";

export type ChatPreferenceKey = keyof ResolvedChatPreferences;

export interface PreferencesStoreDeps {
  getViewPreferences: typeof getViewPreferences;
  updateViewPreferences: typeof updateViewPreferences;
  getTagTaxonomy: typeof getTagTaxonomy;
  applyMessageFontSize: typeof applyMessageFontSize;
}

const DEFAULT_DEPS: PreferencesStoreDeps = {
  getViewPreferences,
  updateViewPreferences,
  getTagTaxonomy,
  applyMessageFontSize,
};

export interface PreferencesState {
  chat: ResolvedChatPreferences;
  viewPreferences: ResolvedViewPreferences;
  hydrated: boolean;
  tagTaxonomy: TagTaxonomyConfig | null;
  lastLibraryPatch: NonNullable<ViewPreferences["library"]> | null;
  libraryPrefsRevision: number;
  lastStoragePatch: NonNullable<ViewPreferences["storage"]> | null;
  storagePrefsRevision: number;
  providersRevision: number;
  presetsRevision: number;
  lorebooksRevision: number;
  charactersRevision: number;
  scenariosRevision: number;
  themeRevision: number;
  settingsSavedRevision: number;
  /** Transient in-memory Settings modal tab memory for the current session (ADR-0003: never written to disk). */
  lastSettingsTab: SettingsTab;
  lastSettingsProviderKind: SettingsProviderKind;
  hydratePreferences: () => Promise<void>;
  setChatPreference: <K extends ChatPreferenceKey>(
    key: K,
    value: ResolvedChatPreferences[K],
  ) => void;
  ensureTagTaxonomyLoaded: () => Promise<TagTaxonomyConfig | null>;
  setTagTaxonomy: (config: TagTaxonomyConfig) => void;
  setLastSettingsTab: (tab: SettingsTab) => void;
  setLastSettingsProviderKind: (kind: SettingsProviderKind) => void;
  applyViewPreferencesPatch: (patch: ViewPreferences) => void;
  bumpProvidersRevision: () => void;
  bumpPresetsRevision: () => void;
  bumpLorebooksRevision: () => void;
  bumpCharactersRevision: () => void;
  bumpScenariosRevision: () => void;
  bumpThemeRevision: () => void;
  bumpSettingsSavedRevision: () => void;
  resetForTests: () => void;
}

export function createPreferencesStore(
  overrides?: Partial<PreferencesStoreDeps>,
): StoreApi<PreferencesState> {
  const deps: PreferencesStoreDeps = { ...DEFAULT_DEPS, ...overrides };
  const touchedChatKeys = new Set<ChatPreferenceKey>();
  let hydratePromise: Promise<void> | null = null;
  let hydrateVersion = 0;
  let taxonomyPromise: Promise<TagTaxonomyConfig | null> | null = null;
  let taxonomyVersion = 0;

  return createStore<PreferencesState>((set, get) => ({
    chat: { ...CHAT_PREFERENCE_DEFAULTS },
    viewPreferences: resolveViewPreferences(),
    hydrated: false,
    tagTaxonomy: null,
    lastLibraryPatch: null,
    libraryPrefsRevision: 0,
    lastStoragePatch: null,
    storagePrefsRevision: 0,
    providersRevision: 0,
    presetsRevision: 0,
    lorebooksRevision: 0,
    charactersRevision: 0,
    scenariosRevision: 0,
    themeRevision: 0,
    settingsSavedRevision: 0,
    lastSettingsTab: "provider",
    lastSettingsProviderKind: "text",

    hydratePreferences() {
      if (get().hydrated) return Promise.resolve();
      if (hydratePromise) return hydratePromise;
      const versionAtStart = hydrateVersion;
      hydratePromise = deps
        .getViewPreferences()
        .then((preferences) => {
          if (hydrateVersion !== versionAtStart) return;
          const resolvedView = resolveViewPreferences(preferences);
          const resolved = resolveChatPreferences(preferences);
          set((prev) => {
            const merged: ResolvedChatPreferences = { ...resolved };
            for (const key of touchedChatKeys) {
              (merged as Record<string, unknown>)[key] = prev.chat[key];
            }
            if (!touchedChatKeys.has("messageFontSize")) {
              deps.applyMessageFontSize(merged.messageFontSize);
            }
            return {
              chat: merged,
              viewPreferences: { ...resolvedView, chat: merged },
              hydrated: true,
            };
          });
        })
        .catch(() => {
          /* defaults remain active if server preferences read fails */
        })
        .finally(() => {
          if (hydrateVersion === versionAtStart) {
            hydratePromise = null;
          }
        });
      return hydratePromise;
    },

    setChatPreference(key, value) {
      touchedChatKeys.add(key);
      set((prev) => {
        const nextChat = { ...prev.chat, [key]: value };
        return {
          chat: nextChat,
          viewPreferences: { ...prev.viewPreferences, chat: nextChat },
        };
      });
      if (key === "messageFontSize") {
        deps.applyMessageFontSize(value as ResolvedChatPreferences["messageFontSize"]);
      }
      void deps
        .updateViewPreferences({ chat: { [key]: value } })
        .catch(() => {
          /* optimistic state remains; next read reconciles */
        });
    },

    ensureTagTaxonomyLoaded() {
      const existing = get().tagTaxonomy;
      if (existing) return Promise.resolve(existing);
      if (taxonomyPromise) return taxonomyPromise;
      const versionAtStart = taxonomyVersion;
      taxonomyPromise = deps
        .getTagTaxonomy()
        .then((res) => {
          if (taxonomyVersion !== versionAtStart) {
            return get().tagTaxonomy;
          }
          set({ tagTaxonomy: res.tagTaxonomy });
          return res.tagTaxonomy;
        })
        .catch(() => null)
        .finally(() => {
          if (taxonomyVersion === versionAtStart) {
            taxonomyPromise = null;
          }
        });
      return taxonomyPromise;
    },

    setTagTaxonomy(config) {
      taxonomyVersion += 1;
      set({ tagTaxonomy: config });
    },

    setLastSettingsTab(tab) {
      set((prev) =>
        prev.lastSettingsTab === tab ? prev : { lastSettingsTab: tab },
      );
    },

    setLastSettingsProviderKind(kind) {
      set((prev) =>
        prev.lastSettingsProviderKind === kind
          ? prev
          : { lastSettingsProviderKind: kind },
      );
    },

    applyViewPreferencesPatch(patch) {
      if (patch.chat) {
        for (const key of Object.keys(patch.chat) as ChatPreferenceKey[]) {
          if (patch.chat[key] !== undefined) {
            touchedChatKeys.add(key);
          }
        }
        if (patch.chat.messageFontSize !== undefined) {
          deps.applyMessageFontSize(patch.chat.messageFontSize);
        }
      }
      set((prev) => {
        const nextView = resolveViewPreferences({
          ...prev.viewPreferences,
          ...(patch.chat
            ? { chat: { ...prev.viewPreferences.chat, ...patch.chat } }
            : {}),
          ...(patch.library
            ? { library: { ...prev.viewPreferences.library, ...patch.library } }
            : {}),
          ...(patch.pageSizes
            ? {
                pageSizes: {
                  ...prev.viewPreferences.pageSizes,
                  ...patch.pageSizes,
                },
              }
            : {}),
          ...(patch.setup
            ? { setup: { ...prev.viewPreferences.setup, ...patch.setup } }
            : {}),
          ...(patch.cast
            ? { cast: { ...prev.viewPreferences.cast, ...patch.cast } }
            : {}),
          ...(patch.providers
            ? {
                providers: {
                  ...prev.viewPreferences.providers,
                  ...patch.providers,
                },
              }
            : {}),
          ...(patch.nav
            ? { nav: { ...prev.viewPreferences.nav, ...patch.nav } }
            : {}),
          ...(patch.storage
            ? { storage: { ...prev.viewPreferences.storage, ...patch.storage } }
            : {}),
          ...(patch.staleNoteDismissals
            ? {
                staleNoteDismissals: {
                  ...prev.viewPreferences.staleNoteDismissals,
                  ...patch.staleNoteDismissals,
                },
              }
            : {}),
        });
        return {
          ...(patch.chat ? { chat: nextView.chat } : {}),
          viewPreferences: nextView,
          lastLibraryPatch: patch.library
            ? { ...(prev.lastLibraryPatch ?? {}), ...patch.library }
            : prev.lastLibraryPatch,
          libraryPrefsRevision: patch.library
            ? prev.libraryPrefsRevision + 1
            : prev.libraryPrefsRevision,
          lastStoragePatch: patch.storage
            ? { ...(prev.lastStoragePatch ?? {}), ...patch.storage }
            : prev.lastStoragePatch,
          storagePrefsRevision: patch.storage
            ? prev.storagePrefsRevision + 1
            : prev.storagePrefsRevision,
        };
      });
    },

    bumpProvidersRevision() {
      set((prev) => ({ providersRevision: prev.providersRevision + 1 }));
    },

    bumpPresetsRevision() {
      set((prev) => ({ presetsRevision: prev.presetsRevision + 1 }));
    },

    bumpLorebooksRevision() {
      set((prev) => ({ lorebooksRevision: prev.lorebooksRevision + 1 }));
    },

    bumpCharactersRevision() {
      set((prev) => ({ charactersRevision: prev.charactersRevision + 1 }));
    },

    bumpScenariosRevision() {
      set((prev) => ({ scenariosRevision: prev.scenariosRevision + 1 }));
    },

    bumpThemeRevision() {
      set((prev) => ({ themeRevision: prev.themeRevision + 1 }));
    },

    bumpSettingsSavedRevision() {
      set((prev) => ({
        settingsSavedRevision: prev.settingsSavedRevision + 1,
      }));
    },

    resetForTests() {
      touchedChatKeys.clear();
      hydratePromise = null;
      hydrateVersion += 1;
      taxonomyPromise = null;
      taxonomyVersion += 1;
      set({
        chat: { ...CHAT_PREFERENCE_DEFAULTS },
        viewPreferences: resolveViewPreferences(),
        hydrated: false,
        tagTaxonomy: null,
        lastLibraryPatch: null,
        libraryPrefsRevision: 0,
        lastStoragePatch: null,
        storagePrefsRevision: 0,
        providersRevision: 0,
        presetsRevision: 0,
        lorebooksRevision: 0,
        charactersRevision: 0,
        scenariosRevision: 0,
        themeRevision: 0,
        settingsSavedRevision: 0,
        lastSettingsTab: "provider",
        lastSettingsProviderKind: "text",
      });
    },
  }));
}

export const preferencesStore = createPreferencesStore();

// Bridge pure API-layer observers into the singleton store (unidirectional: stores -> api).
onViewPreferencesUpdated((patch) => {
  preferencesStore.getState().applyViewPreferencesPatch(patch);
});
onTagTaxonomyUpdated((config) => {
  preferencesStore.getState().setTagTaxonomy(config);
});
onThemeApplied(() => {
  preferencesStore.getState().bumpThemeRevision();
});
onProvidersUpdated(() => {
  preferencesStore.getState().bumpProvidersRevision();
});
onPresetsUpdated(() => {
  preferencesStore.getState().bumpPresetsRevision();
});
onLorebooksUpdated(() => {
  preferencesStore.getState().bumpLorebooksRevision();
});
onCharactersUpdated(() => {
  preferencesStore.getState().bumpCharactersRevision();
});
onScenariosUpdated(() => {
  preferencesStore.getState().bumpScenariosRevision();
});

export function usePreferencesStore<T>(
  selector: (state: PreferencesState) => T,
): T {
  return useStore(preferencesStore, selector);
}

export function resetPreferencesStore(): void {
  preferencesStore.getState().resetForTests();
}
