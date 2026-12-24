import { useEffect, useMemo, useState } from "react";
import type { Playthrough } from "../../schemas";
import {
  getPromptConfig,
  listPresets,
  type PresetSummary,
  type ProviderRegistry,
} from "../api";
import {
  deriveStoryOverrideState,
  type DerivedStoryOverrideState,
} from "../engine/storyOverrides";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useProviderRegistry } from "./useProviderRegistry";

export type StoryOverridesData = {
  providerRegistry: ProviderRegistry | null;
  providersLoaded: boolean;
  overrideState: DerivedStoryOverrideState;
};

/**
 * Shared provider registry + prompt preset loader and derived Story Model & Preset
 * override state. Reuses `useProviderRegistry` so Journal consumers never duplicate
 * `listProviderConnections()` requests and skips all fetching when `enabled` is false.
 */
export function useStoryOverridesData(
  playthrough: Pick<Playthrough, "textProviderId" | "presetId">,
  enabled = true,
): StoryOverridesData {
  const presetsRevision = usePreferencesStore((s) => s.presetsRevision);
  const { registry: rawRegistry, error: providerError } =
    useProviderRegistry(enabled);

  const providersLoadFailed = Boolean(providerError);
  const providersLoaded = Boolean(rawRegistry) && !providerError;
  const providerRegistry = providerError ? null : rawRegistry;

  const [presets, setPresets] = useState<PresetSummary[]>([]);
  const [activeGlobalPresetId, setActiveGlobalPresetId] =
    useState<string>("default");
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [presetsLoadFailed, setPresetsLoadFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.all([
      listPresets().catch(() => null),
      getPromptConfig().catch(() => null),
    ]).then(([presetList, promptCfg]) => {
      if (!active) return;
      if (presetList !== null) {
        setPresets(presetList);
        setPresetsLoaded(true);
        setPresetsLoadFailed(false);
      } else {
        setPresetsLoaded(false);
        setPresetsLoadFailed(true);
      }
      if (promptCfg?.activePresetId) {
        setActiveGlobalPresetId(promptCfg.activePresetId);
      }
    });
    return () => {
      active = false;
    };
  }, [enabled, presetsRevision]);

  const { textProviderId, presetId } = playthrough;
  const overrideState = useMemo(
    () =>
      deriveStoryOverrideState({
        playthrough: { textProviderId, presetId },
        providerRegistry,
        providersLoaded,
        providersLoadFailed,
        presets,
        activeGlobalPresetId,
        presetsLoaded,
        presetsLoadFailed,
      }),
    [
      textProviderId,
      presetId,
      providerRegistry,
      providersLoaded,
      providersLoadFailed,
      presets,
      activeGlobalPresetId,
      presetsLoaded,
      presetsLoadFailed,
    ],
  );

  return {
    providerRegistry,
    providersLoaded,
    overrideState,
  };
}
