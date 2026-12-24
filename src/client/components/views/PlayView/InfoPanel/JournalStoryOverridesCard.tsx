import { useEffect, useState } from "react";
import type { Playthrough } from "../../../../../schemas";
import { updatePlaythroughContext } from "../../../../api";
import type { DerivedStoryOverrideState } from "../../../../engine/storyOverrides";
import { useStoryOverridesData } from "../../../../hooks/useStoryOverridesData";
import {
  Badge,
  Button,
  Card,
  Icon,
  SimpleSelect,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";

export type JournalStoryOverridesCardProps = {
  playthrough: Playthrough;
  actionLoading?: boolean;
  onPlaythroughChange: (updated: Playthrough) => void;
  /** Shared derived override state from JournalTab; loaded locally only when omitted (e.g. standalone tests). */
  overrideState?: DerivedStoryOverrideState;
};

export function JournalStoryOverridesCard({
  playthrough,
  actionLoading,
  onPlaythroughChange,
  overrideState: sharedOverrideState,
}: JournalStoryOverridesCardProps) {
  const [savingOverrides, setSavingOverrides] = useState(false);
  const [overridesError, setOverridesError] = useState<string | null>(null);

  const fallback = useStoryOverridesData(
    playthrough,
    sharedOverrideState === undefined,
  );
  const resolvedState = sharedOverrideState ?? fallback.overrideState;

  useEffect(() => {
    setOverridesError(null);
  }, [playthrough.id]);

  const {
    pinnedTextProviderId,
    pinnedPresetId,
    isMissingTextProvider,
    isMissingPreset,
    hasDeletedPin,
    overridesLoadNotice,
    textProviderOptions,
    presetOptions,
  } = resolvedState;

  async function handleUpdateOverride(patch: {
    textProviderId?: string | null;
    presetId?: string | null;
  }) {
    setSavingOverrides(true);
    setOverridesError(null);
    try {
      const updated = await updatePlaythroughContext(playthrough.id, patch);
      onPlaythroughChange(updated);
    } catch (e) {
      setOverridesError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingOverrides(false);
    }
  }

  return (
    <Card
      as="section"
      variant="elevated"
      padding="sm"
      layout="column"
      fullWidth
    >
      <Stack
        direction="row"
        align="center"
        justify="between"
        gap="xs"
        fullWidth
      >
        <Stack direction="row" align="center" gap="xs">
          <Icon name="SlidersHorizontal" size={15} />
          <Text
            as="h3"
            variant="label"
            size="xs"
            weight="semibold"
            tone="secondary"
            uppercase
          >
            Story Model &amp; Preset
          </Text>
        </Stack>
        {pinnedTextProviderId || pinnedPresetId ? (
          <Badge variant={hasDeletedPin ? "warning" : "accent"} size="xs" pill>
            {hasDeletedPin ? "Deleted Pin" : "Pinned"}
          </Badge>
        ) : null}
      </Stack>

      {overridesError ? (
        <StatusMessage
          variant="banner"
          tone="err"
          onDismiss={() => setOverridesError(null)}
        >
          {overridesError}
        </StatusMessage>
      ) : overridesLoadNotice ? (
        <StatusMessage variant="banner" tone="warn">
          {overridesLoadNotice}
        </StatusMessage>
      ) : null}

      <Stack direction="column" align="stretch" gap="sm" fullWidth>
        <Stack direction="column" align="stretch" gap="2xs" fullWidth>
          <SimpleSelect
            size="sm"
            variant="filled"
            fullWidth
            label="Text Provider"
            aria-label="Story Text Provider"
            value={pinnedTextProviderId ?? ""}
            options={textProviderOptions}
            disabled={savingOverrides || actionLoading}
            onChange={(val) =>
              void handleUpdateOverride({
                textProviderId: val || null,
              })
            }
          />
          {isMissingTextProvider && (
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              wrap
              fullWidth
            >
              <Badge variant="warning" size="xs" leftIcon="AlertTriangle">
                Pinned provider deleted — using global
              </Badge>
              <Button
                variant="ghost"
                size="xs"
                aria-label="Reset text provider to global"
                disabled={savingOverrides || actionLoading}
                onClick={() =>
                  void handleUpdateOverride({ textProviderId: null })
                }
              >
                Reset to Global
              </Button>
            </Stack>
          )}
        </Stack>

        <Stack direction="column" align="stretch" gap="2xs" fullWidth>
          <SimpleSelect
            size="sm"
            variant="filled"
            fullWidth
            label="Prompt Preset"
            aria-label="Story Prompt Preset"
            value={pinnedPresetId ?? ""}
            options={presetOptions}
            disabled={savingOverrides || actionLoading}
            onChange={(val) =>
              void handleUpdateOverride({
                presetId: val || null,
              })
            }
          />
          {isMissingPreset && (
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              wrap
              fullWidth
            >
              <Badge variant="warning" size="xs" leftIcon="AlertTriangle">
                Pinned preset deleted — using global
              </Badge>
              <Button
                variant="ghost"
                size="xs"
                aria-label="Reset prompt preset to global"
                disabled={savingOverrides || actionLoading}
                onClick={() => void handleUpdateOverride({ presetId: null })}
              >
                Reset to Global
              </Button>
            </Stack>
          )}
        </Stack>
      </Stack>
    </Card>
  );
}
