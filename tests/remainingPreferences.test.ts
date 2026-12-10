import { describe, expect, it } from "vitest";
import {
  CAST_PREFERENCE_DEFAULTS,
  NAV_PREFERENCE_DEFAULTS,
  PROVIDER_PREFERENCE_DEFAULTS,
  SETUP_PREFERENCE_DEFAULTS,
  resolveCastPreferences,
  resolveNavPreferences,
  resolveProviderPreferences,
  resolveSetupPreferences,
} from "../src/client/api/settings";

describe("the remaining groups' resolvers", () => {
  it("fill every leaf from the defaults when the server has nothing", () => {
    expect(resolveSetupPreferences(undefined)).toEqual(
      SETUP_PREFERENCE_DEFAULTS,
    );
    expect(resolveCastPreferences({})).toEqual(CAST_PREFERENCE_DEFAULTS);
    expect(resolveProviderPreferences(undefined)).toEqual(
      PROVIDER_PREFERENCE_DEFAULTS,
    );
    expect(resolveNavPreferences(undefined)).toEqual(NAV_PREFERENCE_DEFAULTS);
  });

  it("let a stored leaf win, including one that differs from its default", () => {
    expect(
      resolveSetupPreferences({
        setup: { castViewMode: "grid", showTagFilters: true },
      }),
    ).toEqual({
      ...SETUP_PREFERENCE_DEFAULTS,
      castViewMode: "grid",
      showTagFilters: true,
    });
    expect(
      resolveCastPreferences({ cast: { viewMode: "compact" } }).viewMode,
    ).toBe("compact");
    expect(
      resolveProviderPreferences({ providers: { sortByImage: "label" } })
        .sortByImage,
    ).toBe("label");
    expect(
      resolveNavPreferences({ nav: { showPlayNavTabs: false } })
        .showPlayNavTabs,
    ).toBe(false);
  });

  it("keep a group's own leaves out of another group's answer", () => {
    const stored = {
      setup: { showTagFilters: true },
      cast: { viewMode: "compact" as const },
    };
    expect(resolveCastPreferences(stored)).toEqual({
      ...CAST_PREFERENCE_DEFAULTS,
      viewMode: "compact",
    });
    expect(resolveNavPreferences(stored).showPlayNavTabs).toBe(true);
  });
});
