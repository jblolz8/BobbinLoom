import { describe, expect, it } from "vitest";
import {
  LIBRARY_PREFERENCE_DEFAULTS,
  resolveLibraryPreferences,
} from "../src/client/api/settings";

describe("resolveLibraryPreferences", () => {
  it("fills every leaf from the defaults when the server has nothing", () => {
    expect(resolveLibraryPreferences(undefined)).toEqual(
      LIBRARY_PREFERENCE_DEFAULTS,
    );
    expect(resolveLibraryPreferences({})).toEqual(LIBRARY_PREFERENCE_DEFAULTS);
  });

  it("lets a stored leaf win — including one whose value equals a default", () => {
    const prefs = resolveLibraryPreferences({
      library: { viewMode: "list", playthroughSortDir: "asc" },
    });
    expect(prefs.viewMode).toBe("list");
    expect(prefs.playthroughSortDir).toBe("asc");
    expect(prefs.sidebarViewMode).toBe(
      LIBRARY_PREFERENCE_DEFAULTS.sidebarViewMode,
    );
  });

  it("is not disturbed by another group", () => {
    const prefs = resolveLibraryPreferences({
      chat: { showDebug: false },
      library: { sortBy: "updatedAt" },
    });
    expect(prefs.sortBy).toBe("updatedAt");
    expect(prefs.viewMode).toBe(LIBRARY_PREFERENCE_DEFAULTS.viewMode);
  });

  it("hands out the default empty collapsed list", () => {
    expect(resolveLibraryPreferences(undefined).collapsedCategories).toEqual(
      [],
    );
  });

  it("defaults character card display options (compact title/comments, full tags) and respects stored overrides", () => {
    const defaults = resolveLibraryPreferences(undefined);
    expect(defaults.characterShowFullTitle).toBe(false);
    expect(defaults.characterShowFullComments).toBe(false);
    expect(defaults.characterShowAllTags).toBe(true);

    const overridden = resolveLibraryPreferences({
      library: {
        characterShowFullTitle: true,
        characterShowFullComments: true,
        characterShowAllTags: false,
      },
    });
    expect(overridden.characterShowFullTitle).toBe(true);
    expect(overridden.characterShowFullComments).toBe(true);
    expect(overridden.characterShowAllTags).toBe(false);
  });

  it("defaults persona library layout/sort preferences and respects stored overrides", () => {
    const defaults = resolveLibraryPreferences(undefined);
    expect(defaults.personaViewMode).toBe("list");
    expect(defaults.personaSortBy).toBe("default");
    expect(defaults.personaSortDir).toBe("asc");

    const overridden = resolveLibraryPreferences({
      library: {
        personaViewMode: "portrait",
        personaSortBy: "name",
        personaSortDir: "desc",
      },
    });
    expect(overridden.personaViewMode).toBe("portrait");
    expect(overridden.personaSortBy).toBe("name");
    expect(overridden.personaSortDir).toBe("desc");
  });
});
