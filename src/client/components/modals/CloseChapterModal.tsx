import { useEffect, useMemo, useRef, useState } from "react";
import {
  getChapterOpeningMode,
  listProviderConnections,
  setChapterOpeningMode,
  setChapterTextProvider,
  type CloseChapterBody,
  type ProviderConnection,
  type ProviderRegistry,
} from "../../api";
import {
  CHAPTER_OPENING_MODES,
  chapterOpeningModeInfo,
  chapterOpeningModeNeedsMessage,
  VERBATIM_CHAPTER_LIMIT,
} from "../../../engine/chapterLifecycle";
import {
  formatTokens,
  resolveChapterSummarizerPreflight,
} from "../../utils/meterTotals";
import { getTaskOverrideId } from "../settings/providers/providerOverrideDescriptors";
import type { ChapterOpeningMode } from "../../../schemas";
import {
  Button,
  Dialog,
  SimpleSelect,
  Stack,
  StatusMessage,
  TextArea,
} from "../base";

export type CloseChapterModalProps = {
  /** How many visible messages the running chapter holds — the operation's own gate already ran,
   *  this is for the copy. */
  visibleMessageCount: number;
  /** Total character length of visible messages in the running chapter for live pre-flight sizing. */
  visibleChars?: number;
  /** Playthrough's pinned story-turn provider ID (used to isolate story calibration per model). */
  playthroughTextProviderId?: string | null;
  /** Story-turn calibration multiplier (applied only when the selected summarizer matches story model). */
  storyCalibration?: number;
  isLoading: boolean;
  /** Why the last close attempt failed, shown in place. */
  errorMessage?: string | null;
  /** Shared registry loaded by JournalTab — when loaded, avoids a duplicate `/providers` fetch. */
  providerRegistry?: ProviderRegistry | null;
  /** True when parent has already resolved `providerRegistry`; when false/null, modal fetches fallback. */
  providersLoaded?: boolean;
  /** True when closing will fold the oldest uncompacted chapter into Earlier Story. */
  willCompact?: boolean;
  uncompactedChapterCount?: number;
  onConfirm: (body: CloseChapterBody) => void;
  onCancel: () => void;
};

/**
 * Closing a chapter, as a real dialog on the shared modal contract rather than the bespoke
 * surface the Journal used to carry inline (whose CSS lived in two stylesheets).
 *
 * It asks two things: an optional closing note, and **which text connection writes it** — the
 * summary and the chapter opening alike, because closing is one user action that happens to make
 * two model calls. The choice is remembered (the provider registry), so the next chapter offers
 * the same connection; an empty choice means "follow the active connection".
 */
export function CloseChapterModal({
  visibleMessageCount,
  visibleChars,
  playthroughTextProviderId,
  storyCalibration = 1,
  isLoading,
  errorMessage,
  providerRegistry,
  providersLoaded,
  willCompact = false,
  uncompactedChapterCount,
  onConfirm,
  onCancel,
}: CloseChapterModalProps) {
  const [localRegistry, setLocalRegistry] = useState<ProviderRegistry | null>(
    () => providerRegistry ?? null,
  );
  const [providerId, setProviderId] = useState(() =>
    getTaskOverrideId(providerRegistry, "chapter"),
  );
  const userPickedProviderRef = useRef(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [mode, setMode] = useState<ChapterOpeningMode>("continuation");
  const [modeError, setModeError] = useState<string | null>(null);
  const [openingMessage, setOpeningMessage] = useState("");
  // The shell moves focus itself; for a destructive write the safe answer holds it.
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  const effectiveRegistry = providerRegistry ?? localRegistry;
  const connections = useMemo<ProviderConnection[]>(
    () =>
      effectiveRegistry
        ? effectiveRegistry.connections.filter((c) => c.kind === "text")
        : [],
    [effectiveRegistry],
  );
  const activeTextProviderId = effectiveRegistry?.activeTextProviderId ?? "";

  useEffect(() => {
    if (!providerRegistry) return;
    setLocalRegistry(providerRegistry);
    if (!userPickedProviderRef.current) {
      setProviderId(getTaskOverrideId(providerRegistry, "chapter"));
    }
  }, [providerRegistry]);

  const needsRegistryFetch = !providerRegistry && !providersLoaded;
  useEffect(() => {
    let cancelled = false;
    // The remembered mode, like the remembered connection below: one read on open, one write on
    // change, and a failure to read falls back to the mode that changes nothing.
    getChapterOpeningMode()
      .then((preference) => {
        if (!cancelled) setMode(preference.chapterOpeningMode);
      })
      .catch(() => {
        /* Fall back to `continuation` — the mode that behaves as it did before modes existed. */
      });
    if (needsRegistryFetch) {
      listProviderConnections()
        .then((registry) => {
          if (cancelled) return;
          setLocalRegistry(registry);
          if (!userPickedProviderRef.current) {
            setProviderId(getTaskOverrideId(registry, "chapter"));
          }
        })
        .catch(() => {
          /* No registry to read is not a failure: the select simply offers the active connection. */
        });
    }
    return () => {
      cancelled = true;
    };
  }, [needsRegistryFetch]);

  const summarizerPreflight = useMemo(
    () =>
      visibleChars !== undefined
        ? resolveChapterSummarizerPreflight({
            registry: effectiveRegistry,
            selectedProviderId: providerId,
            playthroughTextProviderId,
            visibleChars,
            storyCalibration,
          })
        : null,
    [
      effectiveRegistry,
      providerId,
      playthroughTextProviderId,
      visibleChars,
      storyCalibration,
    ],
  );

  const hasPinnedStoryConn = Boolean(
    playthroughTextProviderId?.trim() &&
      connections.some((c) => c.id === playthroughTextProviderId.trim()),
  );
  const defaultConnectionLabel = hasPinnedStoryConn
    ? "Story / Active connection"
    : "Active connection";

  const options = useMemo(() => {
    const rows = connections.map((connection) => ({
      value: connection.id,
      label: `${connection.label}${connection.model ? ` — ${connection.model}` : ""}${
        connection.id === activeTextProviderId ? " (active)" : ""
      }`,
    }));
    // A stored choice whose connection is gone stays selectable so it can be re-pointed, and the
    // request still runs — resolution falls back to the pinned story / active connection at use time.
    if (
      providerId &&
      !connections.some((connection) => connection.id === providerId)
    ) {
      rows.push({ value: providerId, label: `${providerId} (not found)` });
    }
    return [{ value: "", label: defaultConnectionLabel }, ...rows];
  }, [connections, activeTextProviderId, providerId, defaultConnectionLabel]);

  function handleModeChange(next: ChapterOpeningMode) {
    setMode(next);
    setModeError(null);
    setChapterOpeningMode(next).catch((error: unknown) => {
      setModeError(
        error instanceof Error ? error.message : "Could not remember that mode",
      );
    });
  }

  function handleProviderChange(id: string) {
    userPickedProviderRef.current = true;
    setProviderId(id);
    setProviderError(null);
    // Persisted as soon as it is chosen, like the New Playthrough field: the preference must
    // survive a cancelled dialog, and no preference write is coupled to the close itself.
    setChapterTextProvider(id === "" ? null : id).catch((error: unknown) => {
      setProviderError(
        error instanceof Error
          ? error.message
          : "Could not save that connection",
      );
    });
  }

  // Escape, the backdrop, the focus and the dialog semantics all come from the shell now.
  return (
    <Dialog
      title="Close Chapter"
      maxWidth={520}
      onClose={onCancel}
      isBusy={isLoading}
      initialFocusRef={cancelRef}
      headerAction={
        <Button
          type="button"
          variant="secondary"
          size="xs"
          leftIcon="X"
          onClick={onCancel}
          aria-label="Close"
        >
          Close
        </Button>
      }
      description={
        <>
          {visibleMessageCount} message{visibleMessageCount === 1 ? "" : "s"} in
          the running chapter become an archived chapter: the model writes a
          name, a one-line description and a full summary, then opens the next
          chapter. The transcript and the memories stay.
        </>
      }
      footer={
        <>
          <Button
            variant="primary"
            size="md"
            leftIcon="BookmarkCheck"
            disabled={
              isLoading ||
              (chapterOpeningModeNeedsMessage(mode) && !openingMessage.trim())
            }
            isLoading={isLoading}
            onClick={() =>
              onConfirm({
                openingMode: mode,
                ...(openingMessage.trim()
                  ? { openingMessage: openingMessage.trim() }
                  : {}),
                ...(providerId ? { providerId } : {}),
              })
            }
          >
            {isLoading ? "Closing & Summarizing…" : "Confirm & Close"}
          </Button>
          <Button
            ref={cancelRef}
            variant="secondary"
            size="md"
            onClick={onCancel}
          >
            {isLoading ? "Cancel Closing" : "Cancel"}
          </Button>
        </>
      }
    >
      <Stack direction="column" gap="md">
        <SimpleSelect
          id="close-chapter-provider"
          label="Text Provider"
          helperText="Writes the summary and the chapter opening. Remembered for the next chapter."
          error={providerError ?? undefined}
          size="sm"
          variant="filled"
          fullWidth
          value={providerId}
          onChange={handleProviderChange}
          options={options}
          placeholder={defaultConnectionLabel}
          aria-label="Text provider"
        />

        <SimpleSelect<ChapterOpeningMode>
          id="close-chapter-mode"
          label="How the next chapter opens"
          helperText={chapterOpeningModeInfo(mode).blurb}
          error={modeError ?? undefined}
          size="sm"
          variant="filled"
          fullWidth
          value={mode}
          onChange={handleModeChange}
          options={CHAPTER_OPENING_MODES.map((entry) => ({
            value: entry.id,
            label: entry.label,
          }))}
          aria-label="How the next chapter opens"
        />

        {/* The player's own message for the new chapter. It is a normal user message there — the
            chapter's first — so it stays editable and re-readable like any other. */}
        <TextArea
          id="close-chapter-message"
          label={`Opening message${chapterOpeningModeNeedsMessage(mode) ? "" : " (optional)"}`}
          helperText={
            chapterOpeningModeNeedsMessage(mode)
              ? "This mode follows your message exactly, so it needs one."
              : "The new chapter starts with it, and a Retry on the opening keeps it."
          }
          value={openingMessage}
          onChange={(event) => setOpeningMessage(event.target.value)}
          placeholder="Becomes the first message of the new chapter — a transition, a time skip, a first line. Leave it empty to let the connection open the scene alone."
          rows={3}
        />

        {willCompact ? (
          <StatusMessage variant="banner" tone="neutral" icon="Layers">
            <strong>Earlier Story compaction:</strong> You already have{" "}
            {uncompactedChapterCount ?? VERBATIM_CHAPTER_LIMIT} verbatim
            chapters — closing this Chapter will also fold the oldest chapter
            into <em>Earlier Story</em>.
          </StatusMessage>
        ) : null}

        {summarizerPreflight ? (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-border-subtle bg-surface-base text-xs text-secondary">
            <span>Transcript sent to summarizer</span>
            <span
              className={
                summarizerPreflight.tight
                  ? "font-mono tabular-nums text-warning font-medium"
                  : "font-mono tabular-nums text-primary"
              }
            >
              ~{formatTokens(summarizerPreflight.transcriptTokens)} /{" "}
              {formatTokens(summarizerPreflight.ceiling)} tok
            </span>
          </div>
        ) : null}

        {errorMessage ? (
          <StatusMessage variant="banner" tone="err">
            {errorMessage}
          </StatusMessage>
        ) : null}
      </Stack>
    </Dialog>
  );
}
