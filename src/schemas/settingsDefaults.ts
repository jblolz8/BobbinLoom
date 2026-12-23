import type { ExportFormat } from "./common";
import type {
  AppSettings,
  AutoScrollBehavior,
  AvatarShape,
  ChapterOpeningMode,
  CharacterContextScope,
  CoverAspect,
  CustomThemeColors,
  MessageFontSize,
  TagTaxonomyConfig,
  ThemeMode,
  ViewPreferences,
} from "./settings";

/**
 * Layer-0, zero-Zod settings defaults and pure resolvers shared by server
 * (`appSettingsStore.ts`, `routes/settings.ts`, `themeFirstPaint.ts`) and
 * browser (`client/api/settings.ts`, `client/stores/preferencesStore.ts`).
 *
 * Deliberately imports ONLY TypeScript types from `./settings` so Vite never
 * pulls runtime `zod` into the browser bundle (ADR-0003).
 */

export const AI_TASK_KEYS = [
  "generation",
  "chapter",
  "character",
  "tag",
  "brainstorm",
  "characterConvert",
] as const;
export type AiTaskKey = (typeof AI_TASK_KEYS)[number];

export type TaskProviderOverrides = Partial<Record<AiTaskKey, string | null>>;

export type ResolvedChatPreferences = {
  choicesEnabled: boolean;
  showDebug: boolean;
  showContextUsage: boolean;
  showGenerationTime: boolean;
  showMessageTimestamps: boolean;
  showModelName: boolean;
  showMessageNumbers: boolean;
  imagePromptPreview: boolean;
  autoImageAfterTurn: boolean;
  alwaysDiscardOldImage: boolean;
  autoScrollBehavior: AutoScrollBehavior;
  messageFontSize: MessageFontSize;
};

export const CHAT_PREFERENCE_DEFAULTS: ResolvedChatPreferences = {
  choicesEnabled: true,
  showDebug: true,
  showContextUsage: true,
  showGenerationTime: true,
  showMessageTimestamps: true,
  showModelName: true,
  showMessageNumbers: true,
  imagePromptPreview: true,
  autoImageAfterTurn: false,
  alwaysDiscardOldImage: false,
  autoScrollBehavior: "start",
  messageFontSize: "standard",
};

export type ResolvedLibraryPreferences = {
  viewMode: "portrait" | "list" | "grid";
  sortBy: "name" | "createdAt" | "updatedAt";
  sortDir: "asc" | "desc";
  sidebarViewMode: "grouped" | "flat";
  collapsedCategories: string[];
  playthroughViewMode: "grid" | "list";
  playthroughSortBy: "updatedAt" | "name" | "turn";
  playthroughSortDir: "asc" | "desc";
  playthroughLineageFilter: "parents" | "grouped" | "children";
  playthroughCompactLandscape: boolean;
  playthroughShowFullTitle: boolean;
  playthroughShowAllTags: boolean;
  characterShowFullTitle: boolean;
  characterShowFullComments: boolean;
  characterShowAllTags: boolean;
  characterConvertImmediately: boolean;
  personaViewMode: "portrait" | "list" | "grid";
  personaSortBy: "default" | "name";
  personaSortDir: "asc" | "desc";
};

export const LIBRARY_PREFERENCE_DEFAULTS: ResolvedLibraryPreferences = {
  viewMode: "portrait",
  sortBy: "name",
  sortDir: "asc",
  sidebarViewMode: "grouped",
  collapsedCategories: [],
  playthroughViewMode: "grid",
  playthroughSortBy: "updatedAt",
  playthroughSortDir: "desc",
  playthroughLineageFilter: "parents",
  playthroughCompactLandscape: false,
  playthroughShowFullTitle: false,
  playthroughShowAllTags: false,
  characterShowFullTitle: false,
  characterShowFullComments: false,
  characterShowAllTags: true,
  characterConvertImmediately: false,
  personaViewMode: "list",
  personaSortBy: "default",
  personaSortDir: "asc",
};

export type ResolvedSetupPreferences = {
  castSortBy: "name" | "createdAt" | "updatedAt";
  castSortDir: "asc" | "desc";
  castViewMode: "portrait" | "list" | "grid";
  showTagFilters: boolean;
  showLorebooks: boolean;
};

export const SETUP_PREFERENCE_DEFAULTS: ResolvedSetupPreferences = {
  castSortBy: "name",
  castSortDir: "asc",
  castViewMode: "portrait",
  showTagFilters: false,
  showLorebooks: false,
};

export type ResolvedCastPreferences = {
  viewMode: "portrait" | "compact";
  contextScope: CharacterContextScope;
  recentCount: number;
  reviewFleshOut: boolean;
  autoPortraitOnFleshOut: boolean;
};

export const CAST_PREFERENCE_DEFAULTS: ResolvedCastPreferences = {
  viewMode: "portrait",
  contextScope: "chapter",
  recentCount: 8,
  reviewFleshOut: false,
  autoPortraitOnFleshOut: false,
};

export type ResolvedProviderPreferences = {
  sortByText: "lastActiveAt" | "label" | "updatedAt" | "createdAt";
  sortDirText: "asc" | "desc";
  sortByImage: "lastActiveAt" | "label" | "updatedAt" | "createdAt";
  sortDirImage: "asc" | "desc";
};

export const PROVIDER_PREFERENCE_DEFAULTS: ResolvedProviderPreferences = {
  sortByText: "lastActiveAt",
  sortDirText: "desc",
  sortByImage: "lastActiveAt",
  sortDirImage: "desc",
};

export type ResolvedNavPreferences = {
  showPlayNavTabs: boolean;
};

export const NAV_PREFERENCE_DEFAULTS: ResolvedNavPreferences = {
  showPlayNavTabs: true,
};

export type ResolvedStoragePreferences = {
  exportFormat: ExportFormat;
  alwaysAskExportFormat: boolean;
};

export const STORAGE_PREFERENCE_DEFAULTS: ResolvedStoragePreferences = {
  exportFormat: "webp",
  alwaysAskExportFormat: true,
};

export type ResolvedViewPreferences = {
  chat: ResolvedChatPreferences;
  library: ResolvedLibraryPreferences;
  pageSizes: NonNullable<ViewPreferences["pageSizes"]>;
  setup: ResolvedSetupPreferences;
  cast: ResolvedCastPreferences;
  providers: ResolvedProviderPreferences;
  nav: ResolvedNavPreferences;
  storage: ResolvedStoragePreferences;
  staleNoteDismissals: Record<string, string>;
};

export const VIEW_PREFERENCE_DEFAULTS: ResolvedViewPreferences = {
  chat: CHAT_PREFERENCE_DEFAULTS,
  library: LIBRARY_PREFERENCE_DEFAULTS,
  pageSizes: {},
  setup: SETUP_PREFERENCE_DEFAULTS,
  cast: CAST_PREFERENCE_DEFAULTS,
  providers: PROVIDER_PREFERENCE_DEFAULTS,
  nav: NAV_PREFERENCE_DEFAULTS,
  storage: STORAGE_PREFERENCE_DEFAULTS,
  staleNoteDismissals: {},
};

export type ResolvedAppSettings = {
  schemaVersion: number;
  activePresetId: string;
  defaultPersonaId?: string;
  avatarShape: AvatarShape;
  coverAspect: CoverAspect;
  workspaceWidthPercent: number;
  themeMode: ThemeMode;
  themePreset: string;
  customThemeColors: CustomThemeColors;
  adaptDisplayHtmlLightMode: boolean;
  chapterOpeningMode: ChapterOpeningMode;
  brainstormIncludeOriginalCard: boolean;
  brainstormAllowNewSections: boolean;
  brainstormConfirmReset: boolean;
  paneSwipeEnabled: boolean;
  tagTaxonomy: TagTaxonomyConfig;
  viewPreferences: ResolvedViewPreferences;
  updatedAt?: string;
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: 1,
  activePresetId: "default",
  avatarShape: "rounded",
  coverAspect: "landscape",
  workspaceWidthPercent: 80,
  themeMode: "dark",
  themePreset: "default-dark",
  customThemeColors: {},
  adaptDisplayHtmlLightMode: true,
  chapterOpeningMode: "continuation",
  brainstormIncludeOriginalCard: false,
  brainstormAllowNewSections: true,
  brainstormConfirmReset: true,
  paneSwipeEnabled: true,
};

export const APP_SETTINGS_DEFAULTS = DEFAULT_APP_SETTINGS;

function resolveGroup<T extends object>(
  defaults: T,
  stored: Partial<T> | undefined,
): T {
  return { ...defaults, ...(stored ?? {}) };
}

export function resolveChatPreferences(
  stored: ViewPreferences | undefined,
): ResolvedChatPreferences {
  return resolveGroup(CHAT_PREFERENCE_DEFAULTS, stored?.chat);
}

export function resolveLibraryPreferences(
  stored: ViewPreferences | undefined,
): ResolvedLibraryPreferences {
  const merged = resolveGroup(LIBRARY_PREFERENCE_DEFAULTS, stored?.library);
  return {
    ...merged,
    collapsedCategories: [...merged.collapsedCategories],
  };
}

export function resolveSetupPreferences(
  stored?: ViewPreferences,
): ResolvedSetupPreferences {
  return resolveGroup(SETUP_PREFERENCE_DEFAULTS, stored?.setup);
}

export function resolveCastPreferences(
  stored?: ViewPreferences,
): ResolvedCastPreferences {
  return resolveGroup(CAST_PREFERENCE_DEFAULTS, stored?.cast);
}

export function resolveProviderPreferences(
  stored?: ViewPreferences,
): ResolvedProviderPreferences {
  return resolveGroup(PROVIDER_PREFERENCE_DEFAULTS, stored?.providers);
}

export function resolveNavPreferences(
  stored?: ViewPreferences,
): ResolvedNavPreferences {
  return resolveGroup(NAV_PREFERENCE_DEFAULTS, stored?.nav);
}

export function resolveStoragePreferences(
  stored?: ViewPreferences,
): ResolvedStoragePreferences {
  return resolveGroup(STORAGE_PREFERENCE_DEFAULTS, stored?.storage);
}

export function resolveViewPreferences(
  stored?: ViewPreferences,
): ResolvedViewPreferences {
  return {
    chat: resolveChatPreferences(stored),
    library: resolveLibraryPreferences(stored),
    pageSizes: { ...(stored?.pageSizes ?? {}) },
    setup: resolveSetupPreferences(stored),
    cast: resolveCastPreferences(stored),
    providers: resolveProviderPreferences(stored),
    nav: resolveNavPreferences(stored),
    storage: resolveStoragePreferences(stored),
    staleNoteDismissals: { ...(stored?.staleNoteDismissals ?? {}) },
  };
}

export function resolveAppSettings(
  stored?: Partial<AppSettings>,
): ResolvedAppSettings {
  return {
    schemaVersion: stored?.schemaVersion ?? DEFAULT_APP_SETTINGS.schemaVersion,
    activePresetId:
      stored?.activePresetId ?? DEFAULT_APP_SETTINGS.activePresetId ?? "default",
    ...(stored?.defaultPersonaId !== undefined
      ? { defaultPersonaId: stored.defaultPersonaId }
      : {}),
    avatarShape:
      stored?.avatarShape ?? DEFAULT_APP_SETTINGS.avatarShape ?? "rounded",
    coverAspect:
      stored?.coverAspect ?? DEFAULT_APP_SETTINGS.coverAspect ?? "landscape",
    workspaceWidthPercent:
      stored?.workspaceWidthPercent ??
      DEFAULT_APP_SETTINGS.workspaceWidthPercent ??
      80,
    themeMode: stored?.themeMode ?? DEFAULT_APP_SETTINGS.themeMode ?? "dark",
    themePreset:
      stored?.themePreset ??
      DEFAULT_APP_SETTINGS.themePreset ??
      "default-dark",
    customThemeColors: {
      ...(DEFAULT_APP_SETTINGS.customThemeColors ?? {}),
      ...(stored?.customThemeColors ?? {}),
    },
    adaptDisplayHtmlLightMode:
      stored?.adaptDisplayHtmlLightMode ??
      DEFAULT_APP_SETTINGS.adaptDisplayHtmlLightMode ??
      true,
    chapterOpeningMode:
      stored?.chapterOpeningMode ??
      DEFAULT_APP_SETTINGS.chapterOpeningMode ??
      "continuation",
    brainstormIncludeOriginalCard:
      stored?.brainstormIncludeOriginalCard ??
      DEFAULT_APP_SETTINGS.brainstormIncludeOriginalCard ??
      false,
    brainstormAllowNewSections:
      stored?.brainstormAllowNewSections ??
      DEFAULT_APP_SETTINGS.brainstormAllowNewSections ??
      true,
    brainstormConfirmReset:
      stored?.brainstormConfirmReset ??
      DEFAULT_APP_SETTINGS.brainstormConfirmReset ??
      true,
    paneSwipeEnabled:
      stored?.paneSwipeEnabled ?? DEFAULT_APP_SETTINGS.paneSwipeEnabled ?? true,
    tagTaxonomy: {
      customCategories: [...(stored?.tagTaxonomy?.customCategories ?? [])],
      tagOverrides: { ...(stored?.tagTaxonomy?.tagOverrides ?? {}) },
    },
    viewPreferences: resolveViewPreferences(stored?.viewPreferences),
    ...(stored?.updatedAt !== undefined ? { updatedAt: stored.updatedAt } : {}),
  };
}
