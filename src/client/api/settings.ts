import type {
  AutoScrollBehavior,
  AvatarShape,
  ChapterOpeningMode,
  CharacterContextScope,
  CoverAspect,
  CustomThemeColors,
  ExportFormat,
  MessageFontSize,
  TagTaxonomyConfig,
  ThemeMode,
  ViewPreferences,
} from "../../schemas";
import {
  COVER_ASPECT_VALUES,
  avatarBadgeRadius,
  clampWorkspaceWidthPercent,
  counterpartPresetId,
  effectiveThemeMode,
  themeTokens,
} from "../../engine/theme";
import { request } from "./client";

export type {
  ThemeMode,
  CustomThemeColors,
  ChapterOpeningMode,
  ExportFormat,
  MessageFontSize,
};

/**
 * The reader's display preferences as stored — only what was chosen.
 *
 * Unlike the appearance GET, this does NOT fill defaults: an absent leaf is the signal the one-shot
 * adoption reads to tell "never migrated" from "chosen equal to the default". `resolveViewPreferences`
 * is the one place the UI turns this into concrete values.
 */
export function getViewPreferences(): Promise<ViewPreferences> {
  return request<{ preferences: ViewPreferences }>(
    "/api/settings/preferences",
  ).then((result) => result.preferences ?? {});
}

const viewPreferencesListeners = new Set<(patch: ViewPreferences) => void>();
const tagTaxonomyListeners = new Set<(config: TagTaxonomyConfig) => void>();
const themeAppliedListeners = new Set<() => void>();

/** Subscribe to client-side `updateViewPreferences` patches without window events. */
export function onViewPreferencesUpdated(
  listener: (patch: ViewPreferences) => void,
): () => void {
  viewPreferencesListeners.add(listener);
  return () => {
    viewPreferencesListeners.delete(listener);
  };
}

/** Subscribe to saved tag taxonomy updates without window events. */
export function onTagTaxonomyUpdated(
  listener: (config: TagTaxonomyConfig) => void,
): () => void {
  tagTaxonomyListeners.add(listener);
  return () => {
    tagTaxonomyListeners.delete(listener);
  };
}

/** Subscribe to live `applyTheme` updates (including OS color-scheme changes). */
export function onThemeApplied(listener: () => void): () => void {
  themeAppliedListeners.add(listener);
  return () => {
    themeAppliedListeners.delete(listener);
  };
}

/** Merge a partial preferences patch server-side. Callers set their own state optimistically first,
 *  the way the appearance panel does. */
export function updateViewPreferences(
  patch: ViewPreferences,
): Promise<ViewPreferences> {
  for (const listener of viewPreferencesListeners) {
    listener(patch);
  }
  return request<{ preferences: ViewPreferences }>(
    "/api/settings/preferences",
    {
      method: "PUT",
      body: JSON.stringify(patch),
    },
  ).then((result) => result.preferences ?? {});
}

/** What a reader who has never chosen anything gets for the chat toggles. These are the values the
 *  hook's old `loadChatSettings` fell back to, moved here so a default lives in ONE place rather than
 *  a `?? true` per call site. */
export const CHAT_PREFERENCE_DEFAULTS = {
  choicesEnabled: true,
  showDebug: true,
  showContextUsage: true,
  showGenerationTime: true,
  showMessageTimestamps: true,
  showModelName: true,
  showMessageNumbers: true,
  imagePromptPreview: true,
  /** Costs a text call plus a render per turn, and a local render runs for minutes: OFF. */
  autoImageAfterTurn: false,
  /** Skips the confirmation when re-sending an image's request body: OFF. */
  alwaysDiscardOldImage: false,
  /** Behavior when receiving a new AI message turn: start of message (default), bottom, or none. */
  autoScrollBehavior: "start" as AutoScrollBehavior,
  /** Font size preset for chat messages, inline edit mode, and the prompt composer. */
  messageFontSize: "standard" as MessageFontSize,
} as const;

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

/** The chat toggles with defaults filled. An absent leaf means "never chosen", so defaults are applied
 *  HERE and nowhere else — and a stored value must beat a default, which is why the spread
 *  order is the whole point of this function. */
export function resolveChatPreferences(
  stored: ViewPreferences | undefined,
): ResolvedChatPreferences {
  return { ...CHAT_PREFERENCE_DEFAULTS, ...(stored?.chat ?? {}) };
}

/** What a reader who has never chosen anything gets for the two browsing lists. The old initializers
 *  had these literals scattered across both components; they live here now so a default exists once. */
export const LIBRARY_PREFERENCE_DEFAULTS = {
  /** The character library. */
  viewMode: "portrait",
  sortBy: "name",
  sortDir: "asc",
  sidebarViewMode: "grouped",
  collapsedCategories: [] as string[],
  search: "",
  /** The home shelf. Its own view mode, sort and direction — a different list, same group. */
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
  characterConvertProviderId: "",
  /** The persona library. */
  personaViewMode: "list",
  personaSortBy: "default",
  personaSortDir: "asc",
} satisfies ResolvedLibraryPreferences;

export type ResolvedLibraryPreferences = {
  viewMode: "portrait" | "list" | "grid";
  sortBy: "name" | "createdAt" | "updatedAt";
  sortDir: "asc" | "desc";
  sidebarViewMode: "grouped" | "flat";
  collapsedCategories: string[];
  search: string;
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
  characterConvertProviderId: string;
  personaViewMode: "portrait" | "list" | "grid";
  personaSortBy: "default" | "name";
  personaSortDir: "asc" | "desc";
};

/** The library group, defaults filled. Absent means "never chosen", so the defaults are applied HERE
 *  and nowhere else — a stored value always wins, including one that matches a default. */
export function resolveLibraryPreferences(
  stored: ViewPreferences | undefined,
): ResolvedLibraryPreferences {
  return { ...LIBRARY_PREFERENCE_DEFAULTS, ...(stored?.library ?? {}) };
}

/** Which list a pager is, keyed as `viewPreferences.pageSizes` keys it. Page size has no resolver here
 *  — unlike the other groups there is no meaningful "default" to fill, because a list that has never
 *  been sized keeps the pager's own `DEFAULT_PAGE_SIZE`. */
export type PageSizeSurface =
  | "library"
  | "lorebook"
  | "persona"
  | "setupCast"
  | "setupLorebook"
  | "home";

/** The shape every resolver below shares: defaults first, so a stored value always wins — including one
 *  that happens to equal a default. `undefined` for a leaf means "never chosen", which is why the
 *  server's answer never fills defaults of its own. */
function resolveGroup<T extends object>(
  defaults: T,
  stored: Partial<T> | undefined,
): T {
  return { ...defaults, ...(stored ?? {}) };
}

export const SETUP_PREFERENCE_DEFAULTS: ResolvedSetupPreferences = {
  castSearch: "",
  castSortBy: "name",
  castSortDir: "asc",
  castViewMode: "portrait",
  showTagFilters: false,
  showLorebooks: false,
};

export type ResolvedSetupPreferences = {
  castSearch: string;
  castSortBy: "name" | "createdAt" | "updatedAt";
  castSortDir: "asc" | "desc";
  castViewMode: "portrait" | "list" | "grid";
  showTagFilters: boolean;
  showLorebooks: boolean;
};

export function resolveSetupPreferences(
  stored?: ViewPreferences,
): ResolvedSetupPreferences {
  return resolveGroup(SETUP_PREFERENCE_DEFAULTS, stored?.setup);
}

export const CAST_PREFERENCE_DEFAULTS: ResolvedCastPreferences = {
  viewMode: "portrait",
  contextScope: "chapter",
  recentCount: 8,
  reviewFleshOut: false,
  autoPortraitOnFleshOut: false,
};

export type ResolvedCastPreferences = {
  viewMode: "portrait" | "compact";
  contextScope: CharacterContextScope;
  recentCount: number;
  reviewFleshOut: boolean;
  autoPortraitOnFleshOut: boolean;
};

export function resolveCastPreferences(
  stored?: ViewPreferences,
): ResolvedCastPreferences {
  return resolveGroup(CAST_PREFERENCE_DEFAULTS, stored?.cast);
}

export const PROVIDER_PREFERENCE_DEFAULTS: ResolvedProviderPreferences = {
  sortByText: "lastActiveAt",
  sortDirText: "desc",
  sortByImage: "lastActiveAt",
  sortDirImage: "desc",
};

export type ResolvedProviderPreferences = {
  sortByText: "lastActiveAt" | "label" | "updatedAt" | "createdAt";
  sortDirText: "asc" | "desc";
  sortByImage: "lastActiveAt" | "label" | "updatedAt" | "createdAt";
  sortDirImage: "asc" | "desc";
};

export function resolveProviderPreferences(
  stored?: ViewPreferences,
): ResolvedProviderPreferences {
  return resolveGroup(PROVIDER_PREFERENCE_DEFAULTS, stored?.providers);
}

export const NAV_PREFERENCE_DEFAULTS: ResolvedNavPreferences = {
  showPlayNavTabs: true,
};

export type ResolvedNavPreferences = { showPlayNavTabs: boolean };

export function resolveNavPreferences(
  stored?: ViewPreferences,
): ResolvedNavPreferences {
  return resolveGroup(NAV_PREFERENCE_DEFAULTS, stored?.nav);
}

export const STORAGE_PREFERENCE_DEFAULTS: ResolvedStoragePreferences = {
  exportFormat: "webp",
  alwaysAskExportFormat: true,
};

export type ResolvedStoragePreferences = {
  exportFormat: ExportFormat;
  alwaysAskExportFormat: boolean;
};

export function resolveStoragePreferences(
  stored?: ViewPreferences,
): ResolvedStoragePreferences {
  return resolveGroup(STORAGE_PREFERENCE_DEFAULTS, stored?.storage);
}

export type StorageCategoryStat = {
  bytes: number;
  count: number;
};

export type StorageBackupItem = {
  name: string;
  category:
    | "playthroughs"
    | "characters"
    | "personas"
    | "lorebooks"
    | "settings"
    | "images";
  kind: "file" | "folder";
  bytes: number;
};

export type StoragePlaythroughItem = {
  id: string;
  name: string;
  turn: number;
  isTimelineBranch: boolean;
  jsonBytes: number;
  imageBytes: number;
  imageCount: number;
  totalBytes: number;
  updatedAt: string;
};

export type StorageCharacterItem = {
  id: string;
  name: string;
  slug: string;
  versionCount: number;
  hasCcv2Card: boolean;
  format: "bl" | "ccv2";
  jsonBytes: number;
  imageBytes: number;
  totalBytes: number;
  updatedAt?: string;
};

export type StorageBreakdown = {
  totalBytes: number;
  categories: {
    playthroughsJson: StorageCategoryStat;
    playthroughsImages: StorageCategoryStat;
    characters: StorageCategoryStat;
    personas: StorageCategoryStat;
    lorebooks: StorageCategoryStat;
    settingsAndPresets: StorageCategoryStat;
    orphanImages: StorageCategoryStat;
    backups: StorageCategoryStat & { items: StorageBackupItem[] };
  };
  largestPlaythroughs: StoragePlaythroughItem[];
  largestCharacters: StorageCharacterItem[];
};

export function getStorageBreakdown(): Promise<StorageBreakdown> {
  return request<StorageBreakdown>("/api/settings/storage");
}

export function sweepOrphanImages(): Promise<{
  removed: number;
  freedBytes: number;
}> {
  return request<{ removed: number; freedBytes: number }>(
    "/api/settings/images/sweep",
    { method: "POST" },
  );
}

export function cleanupStorageBackups(): Promise<{
  removed: number;
  freedBytes: number;
}> {
  return request<{ removed: number; freedBytes: number }>(
    "/api/settings/storage/cleanup-backups",
    { method: "POST" },
  );
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export const UI_PREFERENCE_DEFAULTS: ResolvedUiPreferences = {
  settingsTab: "provider",
  settingsProviderKind: "text",
};

export type SettingsTab = NonNullable<
  NonNullable<ViewPreferences["ui"]>["settingsTab"]
>;

export type ResolvedUiPreferences = {
  settingsTab: SettingsTab;
  settingsProviderKind: NonNullable<
    NonNullable<ViewPreferences["ui"]>["settingsProviderKind"]
  >;
};

export function resolveUiPreferences(
  stored?: ViewPreferences,
): ResolvedUiPreferences {
  return resolveGroup(UI_PREFERENCE_DEFAULTS, stored?.ui);
}

export interface AppearanceSettings {
  avatarShape: AvatarShape;
  /** The shape of every cover frame on the playthrough shelf. */
  coverAspect: CoverAspect;
  /** Horizontal width percentage (50–100%) for Home workspace pages. */
  workspaceWidthPercent: number;
  themeMode: ThemeMode;
  themePreset: string;
  customThemeColors: CustomThemeColors;
  /** Whether Display-Only HTML automatically adapts dark-first inline colors and `#000` shadows in Light mode. */
  adaptDisplayHtmlLightMode: boolean;
  /** Whether a horizontal swipe moves between the play view's panels on the single-panel layout.
   *  The play view reads it; there is no `apply…`/cache helper here on purpose — a cache exists to
   *  avoid a wrong PAINT before the server answers, and arming a gesture has no such flicker. */
  paneSwipeEnabled: boolean;
}

export function getTagTaxonomy(): Promise<{ tagTaxonomy: TagTaxonomyConfig }> {
  return request<{ tagTaxonomy: TagTaxonomyConfig }>(
    "/api/settings/tag-taxonomy",
  );
}

export async function updateTagTaxonomy(
  config: TagTaxonomyConfig,
): Promise<{ tagTaxonomy: TagTaxonomyConfig }> {
  const res = await request<{ tagTaxonomy: TagTaxonomyConfig }>(
    "/api/settings/tag-taxonomy",
    {
      method: "PUT",
      body: JSON.stringify(config),
    },
  );
  for (const listener of tagTaxonomyListeners) {
    listener(res.tagTaxonomy);
  }
  return res;
}

/** The brainstorm assistant's preferences: the original-card context, and its chosen connection. */
export type BrainstormSettings = {
  includeOriginalCard: boolean;
  textProviderId: string | null;
  /** Whether the assistant may propose a section the format does not list. */
  allowNewSections: boolean;
};

export function getBrainstormSettings(): Promise<BrainstormSettings> {
  return request<BrainstormSettings>("/api/settings/brainstorm");
}

export function setBrainstormSettings(
  patch: Partial<BrainstormSettings>,
): Promise<BrainstormSettings> {
  return request<BrainstormSettings>("/api/settings/brainstorm", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

/** The remembered chapter-opening mode. */
export function getChapterOpeningMode(): Promise<{
  chapterOpeningMode: ChapterOpeningMode;
}> {
  return request<{ chapterOpeningMode: ChapterOpeningMode }>(
    "/api/settings/chapter-opening-mode",
  );
}

export function setChapterOpeningMode(
  mode: ChapterOpeningMode,
): Promise<{ chapterOpeningMode: ChapterOpeningMode }> {
  return request<{ chapterOpeningMode: ChapterOpeningMode }>(
    "/api/settings/chapter-opening-mode",
    {
      method: "PUT",
      body: JSON.stringify({ openingMode: mode }),
    },
  );
}

export function getAppearanceSettings(): Promise<AppearanceSettings> {
  return request<AppearanceSettings>("/api/settings/appearance");
}

export function updateAppearanceSettings(
  payload: Partial<AppearanceSettings>,
): Promise<AppearanceSettings> {
  return request<AppearanceSettings>("/api/settings/appearance", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

/** Applies avatar shape CSS variable and attribute globally */
export function applyAvatarShapeTheme(shape: AvatarShape) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-avatar-shape", shape);
  document.documentElement.style.setProperty(
    "--avatar-badge-radius",
    avatarBadgeRadius(shape),
  );
}

/** The avatar shape the page is CURRENTLY wearing, read off the root. The server paints it into the first
 *  frame and `applyAvatarShapeTheme` keeps it there, so this is the live value rather than a cached guess —
 *  which is what a surface with no access to the settings themselves (the crop modal) needs. */
export function currentAvatarShape(): AvatarShape {
  if (typeof document === "undefined") return "rounded";
  const attribute = document.documentElement.getAttribute("data-avatar-shape");
  return attribute === "square" || attribute === "circle"
    ? attribute
    : "rounded";
}

/** The frame shape each setting means, in CSS `aspect-ratio` terms. */

/**
 * Applies the cover frame shape globally: a `data-cover-aspect` attribute on the root (the same
 * shape `applyAvatarShapeTheme` uses, and what a probe can read back), the value itself as
 * `--cover-art-aspect` for the stylesheet, and a localStorage cache so a reload paints the right
 * shape before the server answers.
 *
 * One global look, deliberately: the shape belongs to the display, not to an individual cover, so
 * no per-playthrough field carries it.
 */
export function applyCoverAspect(aspect: CoverAspect) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-cover-aspect", aspect);
  document.documentElement.style.setProperty(
    "--cover-art-aspect",
    COVER_ASPECT_VALUES[aspect],
  );
}

/**
 * Applies whether Landscape cover cards in Grid view shrink to the same column width constraint
 * as Portrait and Square (`data-landscape-card-width="compact"`), or keep Portrait's cover height
 * by expanding their column width (default).
 */
export function applyLandscapeCardWidth(compact: boolean) {
  if (typeof document === "undefined") return;
  if (compact) {
    document.documentElement.setAttribute(
      "data-landscape-card-width",
      "compact",
    );
  } else {
    document.documentElement.removeAttribute("data-landscape-card-width");
  }
}

/** Applies the workspace page width percentage (50–100%) globally on the root element. */
export function applyWorkspaceWidth(percent: number) {
  if (typeof document === "undefined") return;
  const clamped = clampWorkspaceWidthPercent(percent);
  document.documentElement.style.setProperty(
    "--workspace-max-width",
    `${clamped}%`,
  );
}

/** CSS `font-size` values for each chat message font size preset. */
export const MESSAGE_FONT_SIZE_VALUES: Record<MessageFontSize, string> = {
  sm: "0.78rem",
  standard: "0.82rem",
  md: "0.88rem",
  lg: "0.92rem",
  xl: "1rem",
};

/** Applies the chat message font size CSS variable and attribute globally on the root element. */
export function applyMessageFontSize(size: MessageFontSize) {
  if (typeof document === "undefined") return;
  const resolved: MessageFontSize =
    size in MESSAGE_FONT_SIZE_VALUES ? size : "standard";
  document.documentElement.setAttribute("data-message-font-size", resolved);
  document.documentElement.style.setProperty(
    "--chat-message-font-size",
    MESSAGE_FONT_SIZE_VALUES[resolved],
  );
}

/** Applies CSS variables, data-theme attribute, and custom colors globally. The tokens come from the
 *  shared compiler (`src/engine/theme.ts`), which the server also uses to paint the first frame — the two
 *  must agree leaf for leaf, or a reload would visibly correct itself. */
type AppliedThemeSettings = {
  themeMode?: ThemeMode;
  themePreset?: string;
  customThemeColors?: CustomThemeColors;
  adaptDisplayHtmlLightMode?: boolean;
};

let lastAppliedThemeSettings: AppliedThemeSettings | null = null;
let systemSchemeMediaQuery: MediaQueryList | null = null;
let systemSchemeListener: (() => void) | null = null;

function syncSystemSchemeListener(mode: ThemeMode) {
  if (typeof window === "undefined" || !window.matchMedia) return;
  if (mode === "system") {
    if (!systemSchemeListener) {
      systemSchemeMediaQuery = window.matchMedia(
        "(prefers-color-scheme: light)",
      );
      systemSchemeListener = () => {
        if (lastAppliedThemeSettings?.themeMode === "system") {
          applyTheme(lastAppliedThemeSettings);
        }
      };
      systemSchemeMediaQuery.addEventListener?.(
        "change",
        systemSchemeListener,
      );
    }
  } else if (systemSchemeMediaQuery && systemSchemeListener) {
    systemSchemeMediaQuery.removeEventListener?.(
      "change",
      systemSchemeListener,
    );
    systemSchemeMediaQuery = null;
    systemSchemeListener = null;
  }
}

export function applyTheme(settings: AppliedThemeSettings) {
  if (typeof document === "undefined") return;
  lastAppliedThemeSettings = { ...settings };
  const root = document.documentElement;

  // `system` follows the reader's OS, which only this side can ask about.
  const mode = settings.themeMode ?? "dark";
  syncSystemSchemeListener(mode);
  const prefersLight =
    typeof window !== "undefined" && !!window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: light)").matches
      : false;
  const effectiveMode = effectiveThemeMode(mode, prefersLight);
  root.setAttribute("data-theme", effectiveMode);
  if (typeof settings.adaptDisplayHtmlLightMode === "boolean") {
    root.setAttribute(
      "data-adapt-display-light",
      settings.adaptDisplayHtmlLightMode ? "true" : "false",
    );
  }

  // Clear any previously set inline custom property so we start clean — except the two that belong to their
  // own appliers (the avatar shape's badge radius and the cover frame's aspect), which would otherwise be
  // wiped by the very next line after they set them.
  const style = root.style;
  const propsToRemove: string[] = [];
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    if (
      prop.startsWith("--") &&
      prop !== "--avatar-badge-radius" &&
      prop !== "--cover-art-aspect" &&
      prop !== "--workspace-max-width" &&
      prop !== "--chat-message-font-size"
    ) {
      propsToRemove.push(prop);
    }
  }
  for (const p of propsToRemove) {
    style.removeProperty(p);
  }

  const resolvedPreset =
    mode === "system" && settings.themePreset
      ? counterpartPresetId(settings.themePreset, effectiveMode)
      : settings.themePreset;
  const tokens = themeTokens(
    { ...settings, themePreset: resolvedPreset },
    effectiveMode,
  );
  for (const [key, value] of Object.entries(tokens)) {
    root.style.setProperty(key, value);
  }

  const activeAccent =
    tokens["--accent-base"] ||
    (effectiveMode === "light" ? "#2563eb" : "#2b4b7b");
  // Once live inline tokens are on `document.documentElement.style`, retire `#theme-first-paint`
  // (preserving the shape tokens on `root.style` if they were not already inline) so switching back
  // to a minimal preset like `default-dark` or `default-light` never falls through to stale first-paint rules.
  const firstPaintStyle = document.getElementById("theme-first-paint");
  if (firstPaintStyle) {
    if (!style.getPropertyValue("--avatar-badge-radius")) {
      style.setProperty(
        "--avatar-badge-radius",
        avatarBadgeRadius(currentAvatarShape()),
      );
    }
    const coverAttr = root.getAttribute("data-cover-aspect");
    if (
      !style.getPropertyValue("--cover-art-aspect") &&
      (coverAttr === "portrait" ||
        coverAttr === "square" ||
        coverAttr === "landscape")
    ) {
      style.setProperty("--cover-art-aspect", COVER_ASPECT_VALUES[coverAttr]);
    }
    firstPaintStyle.remove();
  }

  updateFavicon(activeAccent, effectiveMode === "light");
  for (const listener of themeAppliedListeners) {
    listener();
  }
}

/** Generates dynamic thread spool SVG data URI for browser tab favicon */
export function generateThreadFaviconDataUri(
  accentColor: string,
  isLightMode: boolean = false,
): string {
  const spoolColor = isLightMode ? "%23475569" : "%2394a3b8";
  const holeColor = "%230f172a";
  const encodedAccent = encodeURIComponent(accentColor);

  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='M5 3.5C5 2.67 5.67 2 6.5 2H17.5C18.33 2 19 2.67 19 3.5C19 4.33 18.33 5 17.5 5H6.5C5.67 5 5 4.33 5 3.5Z' fill='${spoolColor}'/><ellipse cx='12' cy='3.5' rx='2' ry='0.75' fill='${holeColor}'/><rect x='8.5' y='5' width='7' height='14' fill='${spoolColor}' opacity='0.4'/><rect x='6' y='5' width='12' height='14' rx='1.5' fill='${encodedAccent}'/><path d='M6 7.5H18 M6 10.5H18 M6 13.5H18 M6 16.5H18' stroke='%23ffffff' stroke-width='0.75' stroke-opacity='0.3' stroke-linecap='round'/><path d='M6 8.5H18 M6 11.5H18 M6 14.5H18 M6 17.5H18' stroke='%23000000' stroke-width='0.75' stroke-opacity='0.25' stroke-linecap='round'/><path d='M5 19.5C5 18.67 5.67 18 6.5 18H17.5C18.33 18 19 18.67 19 19.5C19 20.33 18.33 21 17.5 21H6.5C5.67 21 5 20.33 5 19.5Z' fill='${spoolColor}'/><path d='M17.5 17.5C19.8 18.2 21.2 19.8 20.2 22C19.6 23.2 17.8 22.8 17.2 21.8' stroke='${encodedAccent}' stroke-width='1.5' stroke-linecap='round' fill='none'/></svg>`;

  return `data:image/svg+xml,${svg}`;
}

/** Updates the document favicon link tag dynamically */
export function updateFavicon(
  accentColor: string,
  isLightMode: boolean = false,
): void {
  if (typeof document === "undefined") return;
  try {
    let link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.type = "image/svg+xml";
    link.href = generateThreadFaviconDataUri(accentColor, isLightMode);
  } catch {
    /* silent */
  }
}
