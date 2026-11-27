import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson, quarantineFile, readJsonFile } from "./persistence";
import { AppSettingsSchema, ViewPreferencesSchema } from "../schemas";
import type {
  AppSettings,
  AvatarShape,
  ChapterOpeningMode,
  CoverAspect,
  CustomThemeColors,
  PromptConfig,
  RegexScript,
  TagTaxonomyConfig,
  ThemeMode,
  ViewPreferences,
} from "../schemas";

/**
 * Shipped product defaults — the single source of truth for a fresh install
 * (Bobbin Classic Dark theme, the Default preset, rounded avatars). This is
 * never written by the app; the committed data/settings.json is a matching
 * reference template only.
 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: 1,
  activePresetId: "default",
  avatarShape: "rounded",
  coverAspect: "landscape",
  workspaceWidthPercent: 80,
  themeMode: "dark",
  themePreset: "default-dark",
  customThemeColors: {},
  // Every close starts here; the player's last choice replaces it once they make one.
  chapterOpeningMode: "continuation",
  // Brainstorming starts without the CCv2 original in context; the reader opts in.
  brainstormIncludeOriginalCard: false,
  // …and a section the format does not list is a normal thing for a character to need.
  brainstormAllowNewSections: true,
  // A horizontal swipe moves between the panels; the tab bar is always there. The switch in
  // Settings → Interface & Appearance is how a reader who keeps catching it while scrolling turns it
  // off.
  paneSwipeEnabled: true,
};

/**
 * Runtime overrides file (gitignored). Holds only what the user has actually
 * changed; everything not present falls through to DEFAULT_APP_SETTINGS. This
 * separation keeps the shipped default (data/settings.json, committed) clean of
 * per-user runtime state.
 */
function userSettingsPath(dataDir: string): string {
  return join(dataDir, "user-settings.json");
}

/**
 * Load app settings: shipped defaults merged with the user's runtime overrides
 * from user-settings.json. Missing runtime file → defaults. An unparseable or
 * future-version runtime file is quarantined to `.bak` and defaults are used.
 */
export function loadAppSettings(dataDir: string): AppSettings {
  const path = userSettingsPath(dataDir);
  if (!existsSync(path)) return { ...DEFAULT_APP_SETTINGS };

  const result = readJsonFile(path);
  if (!result.ok) {
    const backup = quarantineFile(path, "settings unreadable");
    console.warn(
      `[settings] user-settings.json unreadable — quarantined to ${backup ?? "?"}; using defaults.`,
    );
    return { ...DEFAULT_APP_SETTINGS };
  }

  const parsed = AppSettingsSchema.safeParse(result.data);
  if (!parsed.success || parsed.data.schemaVersion > 1) {
    const backup = quarantineFile(path, "settings invalid");
    console.warn(
      `[settings] user-settings.json invalid — quarantined to ${backup ?? "?"}; using defaults.`,
    );
    return { ...DEFAULT_APP_SETTINGS };
  }
  const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...parsed.data };
  // Legacy migration: before the global prompt config, the chosen preset lived in
  // `defaultPresetId`. Zod strips that unknown key, so read it off the RAW object.
  // Adopting it once keeps a user whose preset was e.g. Default (NSFW) from
  // silently reverting to the vanilla Default on the first read after the change.
  const legacy = result.data as { defaultPresetId?: unknown };
  if (
    parsed.data.activePresetId === undefined &&
    typeof legacy.defaultPresetId === "string" &&
    legacy.defaultPresetId
  ) {
    merged.activePresetId = legacy.defaultPresetId;
  }
  return merged;
}

/**
 * Merge a PARTIAL preferences patch into what is stored, group by group and leaf by leaf.
 *
 * `saveAppSettings` merges at the top level only, so handing it a `viewPreferences` object would
 * replace the whole thing — and a PUT that carries one leaf would silently drop every other
 * preference the reader has. This is the one place that nesting is flattened, and it is explicit
 * rather than a generic deep-merge so the shape stays readable.
 *
 * A group the reader has never chosen stays ABSENT rather than becoming an empty object: absent is
 * what the one-shot adoption reads as "not migrated yet".
 */
export function saveViewPreferences(
  dataDir: string,
  patch: ViewPreferences,
): AppSettings {
  const current = loadAppSettings(dataDir);
  const stored = current.viewPreferences ?? {};

  // One level deep, keyed by the SCHEMA's own groups: this list used to be spelled out by hand, and a
  // group added to the schema was then silently dropped on the way to disk (the page-size group was).
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys(
    ViewPreferencesSchema.shape,
  ) as (keyof ViewPreferences)[]) {
    const patchValue = patch[key];
    const storedValue = stored[key];
    // A group the patch does not mention is carried forward untouched — a write for one group must never
    // be the reason another one disappears.
    const next =
      patchValue === undefined
        ? storedValue
        : storedValue === undefined
          ? patchValue
          : Object.assign({}, storedValue, patchValue);
    if (next !== undefined) merged[key] = next;
  }

  return saveAppSettings(dataDir, {
    viewPreferences: merged as ViewPreferences,
  });
}

export function saveAppSettings(
  dataDir: string,
  input: {
    activePresetId?: string;
    defaultPersonaId?: string;
    promptConfig?: PromptConfig;
    globalRegexScripts?: RegexScript[];
    tagTaxonomy?: TagTaxonomyConfig;
    avatarShape?: AvatarShape;
    coverAspect?: CoverAspect;
    workspaceWidthPercent?: number;
    themeMode?: ThemeMode;
    themePreset?: string;
    customThemeColors?: CustomThemeColors;
    chapterOpeningMode?: ChapterOpeningMode;
    brainstormIncludeOriginalCard?: boolean;
    brainstormTextProviderId?: string | null;
    brainstormAllowNewSections?: boolean;
    /** The play view's panel swipe. Display, not data — which is why it rides in the appearance
     *  settings beside the avatar shape, and why nothing reads it from a playthrough. */
    paneSwipeEnabled?: boolean;
    viewPreferences?: ViewPreferences;
  },
): AppSettings {
  mkdirSync(dataDir, { recursive: true });
  const current = loadAppSettings(dataDir);
  const next: AppSettings = {
    ...current,
    ...input,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(userSettingsPath(dataDir), next);
  return next;
}
