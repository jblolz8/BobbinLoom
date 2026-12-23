import type {
  AppSettings,
  AvatarShape,
  ChapterOpeningMode,
  CoverAspect,
  CustomThemeColors,
  ExportFormat,
  MessageFontSize,
  TagTaxonomyConfig,
  ThemeMode,
  ViewPreferences,
} from "../../schemas";
import {
  APP_SETTINGS_DEFAULTS,
  CAST_PREFERENCE_DEFAULTS,
  CHAT_PREFERENCE_DEFAULTS,
  DEFAULT_APP_SETTINGS,
  LIBRARY_PREFERENCE_DEFAULTS,
  NAV_PREFERENCE_DEFAULTS,
  PROVIDER_PREFERENCE_DEFAULTS,
  SETUP_PREFERENCE_DEFAULTS,
  STORAGE_PREFERENCE_DEFAULTS,
  VIEW_PREFERENCE_DEFAULTS,
  resolveAppSettings,
  resolveCastPreferences,
  resolveChatPreferences,
  resolveLibraryPreferences,
  resolveNavPreferences,
  resolveProviderPreferences,
  resolveSetupPreferences,
  resolveStoragePreferences,
  resolveViewPreferences,
  type ResolvedAppSettings,
  type ResolvedCastPreferences,
  type ResolvedChatPreferences,
  type ResolvedLibraryPreferences,
  type ResolvedNavPreferences,
  type ResolvedProviderPreferences,
  type ResolvedSetupPreferences,
  type ResolvedStoragePreferences,
  type ResolvedViewPreferences,
} from "../../schemas/settingsDefaults";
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
  ResolvedAppSettings,
  ResolvedCastPreferences,
  ResolvedChatPreferences,
  ResolvedLibraryPreferences,
  ResolvedNavPreferences,
  ResolvedProviderPreferences,
  ResolvedSetupPreferences,
  ResolvedStoragePreferences,
  ResolvedViewPreferences,
};

export {
  APP_SETTINGS_DEFAULTS,
  CAST_PREFERENCE_DEFAULTS,
  CHAT_PREFERENCE_DEFAULTS,
  DEFAULT_APP_SETTINGS,
  LIBRARY_PREFERENCE_DEFAULTS,
  NAV_PREFERENCE_DEFAULTS,
  PROVIDER_PREFERENCE_DEFAULTS,
  SETUP_PREFERENCE_DEFAULTS,
  STORAGE_PREFERENCE_DEFAULTS,
  VIEW_PREFERENCE_DEFAULTS,
  resolveAppSettings,
  resolveCastPreferences,
  resolveChatPreferences,
  resolveLibraryPreferences,
  resolveNavPreferences,
  resolveProviderPreferences,
  resolveSetupPreferences,
  resolveStoragePreferences,
  resolveViewPreferences,
};

/** Unified resolved settings read (ADR-0003). */
export function getAppSettings(): Promise<ResolvedAppSettings> {
  return request<ResolvedAppSettings>("/api/settings");
}

/** Unified partial settings patch (ADR-0003). */
export async function patchAppSettings(
  patch: Partial<
    Pick<
      AppSettings,
      | "avatarShape"
      | "coverAspect"
      | "workspaceWidthPercent"
      | "themeMode"
      | "themePreset"
      | "customThemeColors"
      | "adaptDisplayHtmlLightMode"
      | "paneSwipeEnabled"
      | "chapterOpeningMode"
      | "brainstormIncludeOriginalCard"
      | "brainstormAllowNewSections"
      | "brainstormConfirmReset"
      | "tagTaxonomy"
      | "viewPreferences"
    >
  >,
): Promise<ResolvedAppSettings> {
  if (patch.viewPreferences) {
    for (const listener of viewPreferencesListeners) {
      listener(patch.viewPreferences);
    }
  }
  const res = await request<ResolvedAppSettings>("/api/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  if (patch.tagTaxonomy !== undefined) {
    for (const listener of tagTaxonomyListeners) {
      listener(res.tagTaxonomy);
    }
  }
  return res;
}

/** Resolved server-owned display preferences (defaults filled server-side; ADR-0003). */
export function getViewPreferences(): Promise<ViewPreferences> {
  return request<{ preferences: ViewPreferences }>(
    "/api/settings/preferences",
  ).then((result) => result.preferences ?? {});
}

const viewPreferencesListeners = new Set<(patch: ViewPreferences) => void>();
const tagTaxonomyListeners = new Set<(config: TagTaxonomyConfig) => void>();
const themeAppliedListeners = new Set<() => void>();
const presetsUpdatedListeners = new Set<() => void>();

/** Subscribe to prompt preset & working-config mutations without window events. */
export function onPresetsUpdated(listener: () => void): () => void {
  presetsUpdatedListeners.add(listener);
  return () => {
    presetsUpdatedListeners.delete(listener);
  };
}

/** Notify subscribers that saved prompt presets or active working config changed. */
export function notifyPresetsUpdated(): void {
  for (const listener of presetsUpdatedListeners) {
    try {
      listener();
    } catch {
      /* isolate observer errors from API callers */
    }
  }
}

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

/** Which list a pager is, keyed as `viewPreferences.pageSizes` keys it. */
export type PageSizeSurface =
  | "library"
  | "lorebook"
  | "persona"
  | "setupCast"
  | "setupLorebook"
  | "home";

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

/** Ephemeral Settings dialog tab IDs (kept in React state, not persisted to disk; ADR-0003). */
export type SettingsTab =
  | "provider"
  | "prompts"
  | "regex"
  | "tags"
  | "chat"
  | "interface"
  | "appearance"
  | "storage";

export type SettingsProviderKind = "text" | "image" | "overrides";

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

/** The brainstorm assistant's preferences: original-card context, section policy, reset confirmation, and chosen connection. */
export type BrainstormSettings = {
  includeOriginalCard: boolean;
  textProviderId: string | null;
  /** Whether the assistant may propose a section the format does not list. */
  allowNewSections: boolean;
  /** Whether clicking Reset prompts for confirmation before permanently clearing the session. */
  confirmReset: boolean;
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
