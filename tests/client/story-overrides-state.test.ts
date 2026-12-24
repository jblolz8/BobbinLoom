import { describe, expect, it } from "vitest";
import type { PresetSummary, ProviderRegistry } from "../../src/client/api";
import { deriveStoryOverrideState } from "../../src/client/engine/storyOverrides";

const BASE_REGISTRY: ProviderRegistry = {
  activeTextProviderId: "conn_global",
  activeImageProviderId: "conn_img",
  warnings: [],
  connections: [
    {
      id: "conn_global",
      kind: "text",
      label: "Global GPT",
      baseUrl: "http://127.0.0.1:8000/v1",
      model: "gpt-global",
      temperature: 0.7,
      maxTokens: 1200,
      contextWindow: 32768,
      hasApiKey: false,
      apiKeyMasked: null,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
    {
      id: "conn_img",
      kind: "image",
      label: "SDXL Local",
      baseUrl: "http://127.0.0.1:7860",
      model: "sdxl",
      temperature: 0.7,
      maxTokens: 1024,
      contextWindow: 4096,
      hasApiKey: false,
      apiKeyMasked: null,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
  ],
};

const BASE_PRESETS: PresetSummary[] = [
  { id: "default", name: "Default", readonly: true, moduleCount: 3 },
  { id: "preset_noir", name: "Noir Story", readonly: false, moduleCount: 4 },
];

describe("deriveStoryOverrideState", () => {
  it("treats whitespace-only textProviderId and presetId as unpinned (never deleted)", () => {
    const res = deriveStoryOverrideState({
      playthrough: { textProviderId: "   ", presetId: "\t\n" },
      providerRegistry: BASE_REGISTRY,
      providersLoaded: true,
      providersLoadFailed: false,
      presets: BASE_PRESETS,
      activeGlobalPresetId: "default",
      presetsLoaded: true,
      presetsLoadFailed: false,
    });

    expect(res.pinnedTextProviderId).toBeNull();
    expect(res.pinnedPresetId).toBeNull();
    expect(res.isMissingTextProvider).toBe(false);
    expect(res.isMissingPreset).toBe(false);
    expect(res.hasDeletedPin).toBe(false);
    expect(res.overridesLoadNotice).toBeNull();
    expect(res.textProviderOptions.map((o) => o.value)).toEqual([
      "",
      "conn_global",
    ]);
  });

  it("flags image-kind connection ID pinned as textProviderId as missing/deleted", () => {
    const res = deriveStoryOverrideState({
      playthrough: { textProviderId: "conn_img", presetId: "preset_noir" },
      providerRegistry: BASE_REGISTRY,
      providersLoaded: true,
      providersLoadFailed: false,
      presets: BASE_PRESETS,
      activeGlobalPresetId: "default",
      presetsLoaded: true,
      presetsLoadFailed: false,
    });

    expect(res.isMissingTextProvider).toBe(true);
    expect(res.isMissingPreset).toBe(false);
    expect(res.hasDeletedPin).toBe(true);
    expect(
      res.textProviderOptions.find((o) => o.value === "conn_img"),
    ).toEqual({
      value: "conn_img",
      label: "Deleted provider (using global)",
      disabled: true,
    });
  });

  it("suppresses hasDeletedPin on transient load failures and emits exact overridesLoadNotice", () => {
    const bothFailed = deriveStoryOverrideState({
      playthrough: { textProviderId: "conn_x", presetId: "preset_x" },
      providerRegistry: null,
      providersLoaded: false,
      providersLoadFailed: true,
      presets: [],
      activeGlobalPresetId: "default",
      presetsLoaded: false,
      presetsLoadFailed: true,
    });
    expect(bothFailed.hasDeletedPin).toBe(false);
    expect(bothFailed.overridesLoadNotice).toBe(
      "Could not load saved providers or presets — pin status could not be verified.",
    );

    const providersOnly = deriveStoryOverrideState({
      playthrough: { textProviderId: "conn_x", presetId: null },
      providerRegistry: null,
      providersLoaded: false,
      providersLoadFailed: true,
      presets: BASE_PRESETS,
      activeGlobalPresetId: "default",
      presetsLoaded: true,
      presetsLoadFailed: false,
    });
    expect(providersOnly.hasDeletedPin).toBe(false);
    expect(providersOnly.overridesLoadNotice).toBe(
      "Could not load saved text providers — provider pin status could not be verified.",
    );

    const presetsOnly = deriveStoryOverrideState({
      playthrough: { textProviderId: null, presetId: "preset_x" },
      providerRegistry: BASE_REGISTRY,
      providersLoaded: true,
      providersLoadFailed: false,
      presets: [],
      activeGlobalPresetId: "default",
      presetsLoaded: false,
      presetsLoadFailed: true,
    });
    expect(presetsOnly.hasDeletedPin).toBe(false);
    expect(presetsOnly.overridesLoadNotice).toBe(
      "Could not load saved prompt presets — preset pin status could not be verified.",
    );
  });
});
