import type { Playthrough } from "../../schemas";
import type { PresetSummary, ProviderRegistry } from "../api";

/** Plain React-free option shape structurally assignable to `SimpleSelectOption`. */
export type StoryOverrideOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};

export type DeriveStoryOverrideStateInput = {
  playthrough: Pick<Playthrough, "textProviderId" | "presetId">;
  providerRegistry: ProviderRegistry | null;
  providersLoaded: boolean;
  providersLoadFailed: boolean;
  presets: PresetSummary[];
  activeGlobalPresetId: string;
  presetsLoaded: boolean;
  presetsLoadFailed: boolean;
};

export type DerivedStoryOverrideState = {
  pinnedTextProviderId: string | null;
  pinnedPresetId: string | null;
  isMissingTextProvider: boolean;
  isMissingPreset: boolean;
  hasDeletedPin: boolean;
  overridesLoadNotice: string | null;
  textProviderOptions: StoryOverrideOption[];
  presetOptions: StoryOverrideOption[];
};

/**
 * Pure derivation of per-playthrough Story Model & Preset override UI state.
 * Shared by `JournalTab` (for the Setup tab amber warning dot) and
 * `JournalStoryOverridesCard` so whitespace pins, image-kind IDs pinned as
 * text providers, and transient load failures follow one single contract.
 */
export function deriveStoryOverrideState({
  playthrough,
  providerRegistry,
  providersLoaded,
  providersLoadFailed,
  presets,
  activeGlobalPresetId,
  presetsLoaded,
  presetsLoadFailed,
}: DeriveStoryOverrideStateInput): DerivedStoryOverrideState {
  const textConnections = (providerRegistry?.connections ?? []).filter(
    (c) => c.kind === "text",
  );

  const activeGlobalTextConnection = providerRegistry
    ? (textConnections.find(
        (c) => c.id === providerRegistry.activeTextProviderId,
      ) ??
      textConnections[0] ??
      null)
    : null;

  const pinnedTextProviderId = playthrough.textProviderId?.trim() || null;
  const isMissingTextProvider =
    providersLoaded &&
    Boolean(pinnedTextProviderId) &&
    !textConnections.some((c) => c.id === pinnedTextProviderId);

  const activeProviderLabel = activeGlobalTextConnection?.label ?? "None";
  const textProviderOptions: StoryOverrideOption[] = [
    {
      value: "",
      label: `Follow Global (${activeProviderLabel})`,
      description: activeGlobalTextConnection?.model,
    },
    ...textConnections.map((conn) => ({
      value: conn.id,
      label: conn.label,
      description: conn.model,
    })),
  ];
  if (isMissingTextProvider && pinnedTextProviderId) {
    textProviderOptions.push({
      value: pinnedTextProviderId,
      label: "Deleted provider (using global)",
      disabled: true,
    });
  }

  const activeGlobalPresetName =
    presets.find((p) => p.id === activeGlobalPresetId)?.name ?? "Default";

  const pinnedPresetId = playthrough.presetId?.trim() || null;
  const isMissingPreset =
    presetsLoaded &&
    Boolean(pinnedPresetId) &&
    !presets.some((p) => p.id === pinnedPresetId);

  const presetOptions: StoryOverrideOption[] = [
    {
      value: "",
      label: `Follow Global (Working Config — ${activeGlobalPresetName})`,
    },
    ...presets.map((preset) => ({
      value: preset.id,
      label: preset.name,
    })),
  ];
  if (isMissingPreset && pinnedPresetId) {
    presetOptions.push({
      value: pinnedPresetId,
      label: "Deleted preset (using global)",
      disabled: true,
    });
  }

  const overridesLoadNotice =
    providersLoadFailed && presetsLoadFailed
      ? "Could not load saved providers or presets — pin status could not be verified."
      : providersLoadFailed
        ? "Could not load saved text providers — provider pin status could not be verified."
        : presetsLoadFailed
          ? "Could not load saved prompt presets — preset pin status could not be verified."
          : null;

  return {
    pinnedTextProviderId,
    pinnedPresetId,
    isMissingTextProvider,
    isMissingPreset,
    hasDeletedPin: isMissingTextProvider || isMissingPreset,
    overridesLoadNotice,
    textProviderOptions,
    presetOptions,
  };
}
