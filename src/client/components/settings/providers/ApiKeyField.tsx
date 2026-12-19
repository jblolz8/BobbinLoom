import type { ApiKeyIntent } from "../../../utils/connectionDraft";
import { Button, Icon, Stack, StatusMessage, TextInput } from "../../base";

/**
 * API-key input wired to strict key-intent sentinels (`"unchanged" | "clear" | { replace }`).
 *
 * Opening Edit never hydrates plaintext keys from the server. Clicking **Show**
 * fetches the stored key on demand into ephemeral `revealedKey` state; clicking
 * **Hide**, saving, or leaving clears that plaintext immediately.
 */
export type ApiKeyFieldProps = {
  keyIntent: ApiKeyIntent;
  hasStoredKey: boolean;
  apiKeyMasked?: string | null;
  /** Ephemeral plaintext fetched ONLY when the user clicks Show on an unchanged stored key. */
  revealedKey: string | null;
  showKey: boolean;
  /** True only while an on-demand Show fetch is in flight (never suppresses dirty state). */
  revealingKey: boolean;
  onChange: (nextValue: string) => void;
  onToggleShowKey: () => void;
  onClearKey: () => void;
  onUndoClear: () => void;
};

export function ApiKeyField({
  keyIntent,
  hasStoredKey,
  apiKeyMasked,
  revealedKey,
  showKey,
  revealingKey,
  onChange,
  onToggleShowKey,
  onClearKey,
  onUndoClear,
}: ApiKeyFieldProps) {
  const isCleared = keyIntent === "clear";
  const isReplacing = typeof keyIntent === "object";
  const isStoredActive = hasStoredKey && keyIntent === "unchanged";

  const displayValue = isReplacing
    ? keyIntent.replace
    : showKey && revealedKey !== null
      ? revealedKey
      : "";

  const placeholder = isCleared
    ? "Cleared on Save"
    : isStoredActive
      ? apiKeyMasked
        ? `${apiKeyMasked} — enter new key to replace`
        : "Stored in vault — enter new key to replace"
      : "Enter API key";

  const canReveal = isReplacing
    ? keyIntent.replace.length > 0
    : isStoredActive;

  return (
    <Stack direction="column" align="stretch" gap="2xs">
      <TextInput
        label="API Key"
        tooltip="Your provider API key. Stored encrypted in your local vault; leave blank for local servers that do not require authentication."
        size="sm"
        type={showKey ? "text" : "password"}
        value={displayValue}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        leftIcon={<Icon name="KeyRound" size={13} />}
        rightElement={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onToggleShowKey}
            disabled={revealingKey || (!showKey && !canReveal)}
            isLoading={revealingKey}
            leftIcon={showKey ? "EyeOff" : "Eye"}
            aria-label={showKey ? "Hide" : "Show"}
          >
            {showKey ? "Hide" : "Show"}
          </Button>
        }
      />
      {isCleared ? (
        <Stack direction="row" align="center" justify="between" gap="xs">
          <StatusMessage variant="inline" tone="warn" icon="AlertTriangle">
            Key marked for removal on Save
          </StatusMessage>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onUndoClear}
            leftIcon="RotateCcw"
          >
            Undo
          </Button>
        </Stack>
      ) : isStoredActive ? (
        <Stack direction="row" align="center" justify="between" gap="xs">
          <StatusMessage variant="inline" tone="neutral" icon="LockKeyhole">
            Stored in encrypted vault
          </StatusMessage>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClearKey}
            leftIcon="Trash2"
          >
            Clear stored key
          </Button>
        </Stack>
      ) : isReplacing && hasStoredKey ? (
        <Stack direction="row" align="center" justify="between" gap="xs">
          <StatusMessage variant="inline" tone="neutral" icon="KeyRound">
            Replacing stored key on Save
          </StatusMessage>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onUndoClear}
            leftIcon="RotateCcw"
          >
            Keep stored
          </Button>
        </Stack>
      ) : null}
    </Stack>
  );
}
