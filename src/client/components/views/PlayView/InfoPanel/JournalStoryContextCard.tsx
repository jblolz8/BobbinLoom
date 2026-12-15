import { useEffect, useMemo, useState } from "react";
import type {
  LorebookSummary,
  Playthrough,
  PromptEntryRole,
} from "../../../../../schemas";
import {
  getPromptConfig,
  listLorebooks,
  listPresets,
  listProviderConnections,
  updatePlaythroughContext,
  type PresetSummary,
  type ProviderRegistry,
} from "../../../../api";
import { usePreferencesStore } from "../../../../stores/preferencesStore";
import {
  Badge,
  Button,
  Card,
  CheckboxRow,
  Icon,
  SearchBar,
  SimpleSelect,
  Stack,
  StatusMessage,
  SwitchRow,
  Text,
  TextArea,
  TextInput,
  type SimpleSelectOption,
} from "../../../base";

const AUTHOR_NOTE_ROLE_OPTIONS: SimpleSelectOption[] = [
  { value: "system", label: "System" },
  { value: "user", label: "User" },
  { value: "assistant", label: "Assistant" },
];

export type JournalStoryContextCardProps = {
  playthrough: Playthrough;
  actionLoading?: boolean;
  onPlaythroughChange: (updated: Playthrough) => void;
  onStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
  ) => void;
  /** Optional shared registry from JournalTab; when omitted (standalone renders),
   *  this card fetches `listProviderConnections()` itself. */
  providerRegistry?: ProviderRegistry | null;
  providersLoaded?: boolean;
  providersLoadFailed?: boolean;
};

export function JournalStoryContextCard({
  playthrough,
  actionLoading,
  onPlaythroughChange,
  onStartNewWithSameScenario,
  providerRegistry: sharedProviderRegistry,
  providersLoaded: sharedProvidersLoaded,
  providersLoadFailed: sharedProvidersLoadFailed,
}: JournalStoryContextCardProps) {
  const lorebooksRevision = usePreferencesStore((s) => s.lorebooksRevision);
  const providersRevision = usePreferencesStore((s) => s.providersRevision);
  const presetsRevision = usePreferencesStore((s) => s.presetsRevision);
  const [lorebookSummaries, setLorebookSummaries] = useState<LorebookSummary[]>(
    [],
  );

  // Story Model & Preset override state
  const [localProviderRegistry, setLocalProviderRegistry] =
    useState<ProviderRegistry | null>(null);
  const [localProvidersLoaded, setLocalProvidersLoaded] = useState(false);
  const [localProvidersLoadFailed, setLocalProvidersLoadFailed] =
    useState(false);
  const [presets, setPresets] = useState<PresetSummary[]>([]);
  const [activeGlobalPresetId, setActiveGlobalPresetId] =
    useState<string>("default");
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [presetsLoadFailed, setPresetsLoadFailed] = useState(false);
  const [savingOverrides, setSavingOverrides] = useState(false);
  const [overridesError, setOverridesError] = useState<string | null>(null);

  const providerRegistry =
    sharedProviderRegistry !== undefined
      ? sharedProviderRegistry
      : localProviderRegistry;
  const providersLoaded =
    sharedProviderRegistry !== undefined
      ? Boolean(sharedProvidersLoaded)
      : localProvidersLoaded;
  const providersLoadFailed =
    sharedProviderRegistry !== undefined
      ? Boolean(sharedProvidersLoadFailed)
      : localProvidersLoadFailed;

  // Setting & Scenario inline edit state
  const [editingScenario, setEditingScenario] = useState(false);
  const [scenarioDraft, setScenarioDraft] = useState(
    playthrough.scenarioDescription ?? "",
  );
  const [savingScenario, setSavingScenario] = useState(false);
  const [scenarioError, setScenarioError] = useState<string | null>(null);

  // Lorebooks inline checklist edit state
  const [editingLorebooks, setEditingLorebooks] = useState(false);
  const [lorebookDraftIds, setLorebookDraftIds] = useState<string[]>(
    playthrough.lorebookIds ?? [],
  );
  const [lorebookSearch, setLorebookSearch] = useState("");
  const [savingLorebooks, setSavingLorebooks] = useState(false);
  const [lorebookError, setLorebookError] = useState<string | null>(null);

  // Author's Note inline editor state
  const [editingAuthorNote, setEditingAuthorNote] = useState(false);
  const [noteEnabled, setNoteEnabled] = useState(
    playthrough.authorNote?.enabled ?? false,
  );
  const [noteContent, setNoteContent] = useState(
    playthrough.authorNote?.content ?? "",
  );
  const [noteDepth, setNoteDepth] = useState(
    String(playthrough.authorNote?.depth ?? 4),
  );
  const [noteRole, setNoteRole] = useState<PromptEntryRole>(
    playthrough.authorNote?.role ?? "system",
  );
  const [savingAuthorNote, setSavingAuthorNote] = useState(false);
  const [authorNoteError, setAuthorNoteError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listLorebooks()
      .then((list) => {
        if (!cancelled) setLorebookSummaries(list);
      })
      .catch(() => {
        if (!cancelled) setLorebookSummaries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [playthrough.id, lorebooksRevision]);

  useEffect(() => {
    if (sharedProviderRegistry !== undefined) return;
    let cancelled = false;
    listProviderConnections()
      .then((reg) => {
        if (!cancelled) {
          setLocalProviderRegistry(reg);
          setLocalProvidersLoaded(true);
          setLocalProvidersLoadFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLocalProviderRegistry(null);
          setLocalProvidersLoaded(false);
          setLocalProvidersLoadFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [playthrough.id, providersRevision, sharedProviderRegistry]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      listPresets().catch(() => null),
      getPromptConfig().catch(() => null),
    ]).then(([presetList, promptCfg]) => {
      if (cancelled) return;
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
      cancelled = true;
    };
  }, [playthrough.id, presetsRevision]);

  // Surface a non-destructive notice if loading providers/presets fails transiently
  // (never mark pins as deleted when the list itself could not be fetched).
  const overridesLoadNotice =
    providersLoadFailed && presetsLoadFailed
      ? "Could not load saved providers or presets — pin status could not be verified."
      : providersLoadFailed
        ? "Could not load saved text providers — provider pin status could not be verified."
        : presetsLoadFailed
          ? "Could not load saved prompt presets — preset pin status could not be verified."
          : null;

  // Reset inline edit states whenever switching playthroughs.
  useEffect(() => {
    setEditingScenario(false);
    setScenarioDraft(playthrough.scenarioDescription ?? "");
    setScenarioError(null);
    setEditingLorebooks(false);
    setLorebookDraftIds(playthrough.lorebookIds ?? []);
    setLorebookSearch("");
    setLorebookError(null);
    setEditingAuthorNote(false);
    setNoteEnabled(playthrough.authorNote?.enabled ?? false);
    setNoteContent(playthrough.authorNote?.content ?? "");
    setNoteDepth(String(playthrough.authorNote?.depth ?? 4));
    setNoteRole(playthrough.authorNote?.role ?? "system");
    setAuthorNoteError(null);
    setOverridesError(null);
  }, [playthrough.id]);

  const textConnections = useMemo(
    () =>
      (providerRegistry?.connections ?? []).filter((c) => c.kind === "text"),
    [providerRegistry],
  );

  const activeGlobalTextConnection = useMemo(() => {
    if (!providerRegistry) return null;
    return (
      textConnections.find(
        (c) => c.id === providerRegistry.activeTextProviderId,
      ) ??
      textConnections[0] ??
      null
    );
  }, [providerRegistry, textConnections]);

  const pinnedTextProviderId = playthrough.textProviderId?.trim() || null;
  const isMissingTextProvider =
    providersLoaded &&
    Boolean(pinnedTextProviderId) &&
    !textConnections.some((c) => c.id === pinnedTextProviderId);

  const textProviderOptions = useMemo<SimpleSelectOption[]>(() => {
    const activeLabel = activeGlobalTextConnection?.label ?? "None";
    const opts: SimpleSelectOption[] = [
      {
        value: "",
        label: `Follow Global (${activeLabel})`,
        description: activeGlobalTextConnection?.model,
      },
      ...textConnections.map((conn) => ({
        value: conn.id,
        label: conn.label,
        description: conn.model,
      })),
    ];
    if (isMissingTextProvider && pinnedTextProviderId) {
      opts.push({
        value: pinnedTextProviderId,
        label: "Deleted provider (using global)",
        disabled: true,
      });
    }
    return opts;
  }, [
    activeGlobalTextConnection,
    textConnections,
    isMissingTextProvider,
    pinnedTextProviderId,
  ]);

  const activeGlobalPresetName = useMemo(() => {
    const match = presets.find((p) => p.id === activeGlobalPresetId);
    return match?.name ?? "Default";
  }, [presets, activeGlobalPresetId]);

  const pinnedPresetId = playthrough.presetId?.trim() || null;
  const isMissingPreset =
    presetsLoaded &&
    Boolean(pinnedPresetId) &&
    !presets.some((p) => p.id === pinnedPresetId);

  const presetOptions = useMemo<SimpleSelectOption[]>(() => {
    const opts: SimpleSelectOption[] = [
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
      opts.push({
        value: pinnedPresetId,
        label: "Deleted preset (using global)",
        disabled: true,
      });
    }
    return opts;
  }, [activeGlobalPresetName, presets, isMissingPreset, pinnedPresetId]);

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

  const attachedLorebooks = useMemo(
    () =>
      lorebookSummaries.filter((lb) =>
        playthrough.lorebookIds?.includes(lb.id),
      ),
    [lorebookSummaries, playthrough.lorebookIds],
  );

  const filteredLorebooks = useMemo(() => {
    const q = lorebookSearch.trim().toLowerCase();
    if (!q) return lorebookSummaries;
    return lorebookSummaries.filter((lb) => lb.name.toLowerCase().includes(q));
  }, [lorebookSummaries, lorebookSearch]);

  async function handleSaveScenario() {
    setSavingScenario(true);
    setScenarioError(null);
    try {
      const updated = await updatePlaythroughContext(playthrough.id, {
        scenarioDescription: scenarioDraft,
      });
      onPlaythroughChange(updated);
      setEditingScenario(false);
    } catch (e) {
      setScenarioError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingScenario(false);
    }
  }

  function toggleLorebookDraft(id: string) {
    setLorebookDraftIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleSaveLorebooks() {
    setSavingLorebooks(true);
    setLorebookError(null);
    try {
      const updated = await updatePlaythroughContext(playthrough.id, {
        lorebookIds: lorebookDraftIds,
      });
      onPlaythroughChange(updated);
      setEditingLorebooks(false);
    } catch (e) {
      setLorebookError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingLorebooks(false);
    }
  }

  async function handleToggleAuthorNoteQuick(nextEnabled: boolean) {
    if (!playthrough.authorNote?.content.trim()) {
      setNoteEnabled(nextEnabled);
      setEditingAuthorNote(true);
      return;
    }
    setSavingAuthorNote(true);
    setAuthorNoteError(null);
    try {
      const updated = await updatePlaythroughContext(playthrough.id, {
        authorNote: {
          content: playthrough.authorNote.content,
          depth: playthrough.authorNote.depth,
          enabled: nextEnabled,
          ...(playthrough.authorNote.role
            ? { role: playthrough.authorNote.role }
            : {}),
        },
      });
      onPlaythroughChange(updated);
      setNoteEnabled(nextEnabled);
    } catch (e) {
      setAuthorNoteError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingAuthorNote(false);
    }
  }

  async function handleSaveAuthorNote() {
    const parsedDepth = Number(noteDepth.trim());
    if (
      noteDepth.trim() === "" ||
      !Number.isFinite(parsedDepth) ||
      !Number.isInteger(parsedDepth) ||
      parsedDepth < 0
    ) {
      setAuthorNoteError("Depth must be a non-negative whole number (e.g. 4).");
      return;
    }

    setSavingAuthorNote(true);
    setAuthorNoteError(null);
    try {
      const trimmedContent = noteContent.trim();
      const updated = await updatePlaythroughContext(playthrough.id, {
        authorNote: trimmedContent
          ? {
              content: noteContent,
              depth: parsedDepth,
              enabled: noteEnabled,
              role: noteRole,
            }
          : null,
      });
      onPlaythroughChange(updated);
      setEditingAuthorNote(false);
    } catch (e) {
      setAuthorNoteError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingAuthorNote(false);
    }
  }

  const authorNoteActive = Boolean(
    playthrough.authorNote?.enabled && playthrough.authorNote.content.trim(),
  );

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {/* Setting & Scenario (Always visible so scenarios can be added or edited mid-story) */}
      <Card
        as="article"
        variant="elevated"
        padding="md"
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
            <Icon name="Compass" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Setting &amp; Scenario
            </Text>
          </Stack>
          {!editingScenario && (
            <Button
              variant="ghost"
              size="xs"
              leftIcon="Pencil"
              disabled={actionLoading}
              onClick={() => {
                setScenarioDraft(playthrough.scenarioDescription ?? "");
                setScenarioError(null);
                setEditingScenario(true);
              }}
            >
              {playthrough.scenarioDescription ? "Edit" : "Add"}
            </Button>
          )}
        </Stack>

        {scenarioError && (
          <StatusMessage
            variant="banner"
            tone="err"
            onDismiss={() => setScenarioError(null)}
          >
            {scenarioError}
          </StatusMessage>
        )}

        {editingScenario ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            <TextArea
              size="sm"
              rows={4}
              value={scenarioDraft}
              onChange={(e) => setScenarioDraft(e.target.value)}
              placeholder="Describe the world premise, tone, or current situation sent into the live prompt…"
              aria-label="Setting and Scenario"
            />
            <Stack direction="row" align="center" justify="end" gap="xs">
              <Button
                variant="ghost"
                size="xs"
                disabled={savingScenario}
                onClick={() => {
                  setEditingScenario(false);
                  setScenarioError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="xs"
                leftIcon="Check"
                disabled={savingScenario}
                onClick={() => void handleSaveScenario()}
              >
                {savingScenario ? "Saving…" : "Save Scenario"}
              </Button>
            </Stack>
          </Stack>
        ) : playthrough.scenarioDescription ? (
          <>
            <Text as="p" size="xs" tone="secondary" leading="relaxed" preWrap>
              {playthrough.scenarioDescription}
            </Text>
            <Stack direction="row" align="center" justify="end" fullWidth>
              <Button
                variant="primary"
                size="sm"
                leftIcon="Copy"
                onClick={() =>
                  onStartNewWithSameScenario(
                    playthrough.scenarioDescription!,
                    playthrough.personaId,
                    playthrough.initialCastIds,
                    playthrough.name,
                  )
                }
                title="Start a new game using this scenario, cast, and persona"
              >
                Start New with Same Scenario
              </Button>
            </Stack>
          </>
        ) : (
          <StatusMessage variant="inline" tone="neutral" icon="Compass">
            No scenario set — add one to anchor this story&apos;s setting in the
            live prompt
          </StatusMessage>
        )}
      </Card>

      {/* Story Model & Preset (Per-playthrough text provider & prompt preset overrides) */}
      <Card
        as="section"
        variant="elevated"
        padding="md"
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
            <Badge
              variant={
                isMissingTextProvider || isMissingPreset ? "warning" : "accent"
              }
              size="xs"
              pill
            >
              {isMissingTextProvider || isMissingPreset
                ? "Deleted Pin"
                : "Pinned"}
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

      {/* Author's Note (Per-playthrough depth-injected steering note) */}
      <Card
        as="section"
        variant="elevated"
        padding="md"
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
            <Icon name="FileText" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Author&apos;s Note
            </Text>
          </Stack>
          <Stack direction="row" align="center" gap="xs">
            {authorNoteActive ? (
              <Badge variant="accent" size="xs" pill>
                @Depth {playthrough.authorNote!.depth} ·{" "}
                {playthrough.authorNote!.role ?? "system"}
              </Badge>
            ) : playthrough.authorNote?.content.trim() ? (
              <Badge variant="outline" size="xs" pill>
                Paused
              </Badge>
            ) : null}
            {!editingAuthorNote && (
              <Button
                variant="ghost"
                size="xs"
                leftIcon="Pencil"
                disabled={actionLoading}
                onClick={() => {
                  setNoteEnabled(playthrough.authorNote?.enabled ?? true);
                  setNoteContent(playthrough.authorNote?.content ?? "");
                  setNoteDepth(String(playthrough.authorNote?.depth ?? 4));
                  setNoteRole(playthrough.authorNote?.role ?? "system");
                  setAuthorNoteError(null);
                  setEditingAuthorNote(true);
                }}
              >
                {playthrough.authorNote?.content.trim() ? "Edit" : "Add"}
              </Button>
            )}
          </Stack>
        </Stack>

        {authorNoteError && (
          <StatusMessage
            variant="banner"
            tone="err"
            onDismiss={() => setAuthorNoteError(null)}
          >
            {authorNoteError}
          </StatusMessage>
        )}

        {editingAuthorNote ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            <SwitchRow
              icon="Sparkles"
              title="Inject Author's Note into turns"
              description="Spliced into recent chat history at the configured depth. Supports {{user}}, {{char}}, and {{scenario}} macros."
              checked={noteEnabled}
              disabled={savingAuthorNote}
              onChange={(e) => setNoteEnabled(e.target.checked)}
            />
            <Stack direction="row" align="end" gap="xs" fullWidth>
              <Stack flex1>
                <TextInput
                  size="sm"
                  type="number"
                  min={0}
                  step={1}
                  label="Depth (messages from end)"
                  value={noteDepth}
                  onChange={(e) => setNoteDepth(e.target.value)}
                  disabled={savingAuthorNote}
                />
              </Stack>
              <Stack flex1>
                <SimpleSelect
                  size="sm"
                  variant="filled"
                  fullWidth
                  label="Message Role"
                  value={noteRole}
                  options={AUTHOR_NOTE_ROLE_OPTIONS}
                  onChange={(val) => setNoteRole(val as PromptEntryRole)}
                  disabled={savingAuthorNote}
                  aria-label="Author's Note Role"
                />
              </Stack>
            </Stack>
            <TextArea
              size="sm"
              rows={3}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="e.g. [Style: tense noir mystery; keep dialogue terse and atmospheric.]"
              aria-label="Author's Note Content"
              disabled={savingAuthorNote}
            />
            <Stack direction="row" align="center" justify="end" gap="xs">
              <Button
                variant="ghost"
                size="xs"
                disabled={savingAuthorNote}
                onClick={() => {
                  setEditingAuthorNote(false);
                  setAuthorNoteError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="xs"
                leftIcon="Check"
                disabled={savingAuthorNote}
                onClick={() => void handleSaveAuthorNote()}
              >
                {savingAuthorNote ? "Saving…" : "Save Note"}
              </Button>
            </Stack>
          </Stack>
        ) : playthrough.authorNote?.content.trim() ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            <SwitchRow
              icon="Sparkles"
              title="Active on turns"
              checked={playthrough.authorNote.enabled}
              disabled={savingAuthorNote || actionLoading}
              onChange={(e) =>
                void handleToggleAuthorNoteQuick(e.target.checked)
              }
            />
            <Text as="p" size="xs" tone="secondary" leading="relaxed" preWrap>
              {playthrough.authorNote.content}
            </Text>
          </Stack>
        ) : (
          <StatusMessage variant="inline" tone="neutral" icon="FileText">
            No Author&apos;s Note set — add optional tone or pacing guidance for
            this playthrough
          </StatusMessage>
        )}
      </Card>

      {/* Lorebooks (Live mid-story attach/detach checklist) */}
      <Card
        as="section"
        variant="elevated"
        padding="md"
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
            <Icon name="BookMarked" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Lorebooks
            </Text>
          </Stack>
          <Stack direction="row" align="center" gap="xs">
            {attachedLorebooks.length > 0 ? (
              <Badge variant="neutral" size="xs" pill>
                {attachedLorebooks.length} attached
              </Badge>
            ) : null}
            {!editingLorebooks && (
              <Button
                variant="ghost"
                size="xs"
                leftIcon="Pencil"
                disabled={actionLoading}
                onClick={() => {
                  setLorebookDraftIds(playthrough.lorebookIds ?? []);
                  setLorebookSearch("");
                  setLorebookError(null);
                  setEditingLorebooks(true);
                }}
              >
                Manage
              </Button>
            )}
          </Stack>
        </Stack>

        {lorebookError && (
          <StatusMessage
            variant="banner"
            tone="err"
            onDismiss={() => setLorebookError(null)}
          >
            {lorebookError}
          </StatusMessage>
        )}

        {editingLorebooks ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            {lorebookSummaries.length > 6 && (
              <SearchBar
                value={lorebookSearch}
                onChange={setLorebookSearch}
                placeholder="Filter lorebooks…"
                size="sm"
              />
            )}
            <Stack direction="column" align="stretch" gap="2xs" fullWidth>
              {lorebookSummaries.length === 0 ? (
                <StatusMessage variant="inline" tone="neutral" icon="BookOpen">
                  No lorebooks in your library yet — create or import one from
                  the top Lorebooks menu.
                </StatusMessage>
              ) : filteredLorebooks.length === 0 ? (
                <StatusMessage variant="inline" tone="neutral" icon="Search">
                  No lorebooks match &ldquo;{lorebookSearch}&rdquo;
                </StatusMessage>
              ) : (
                filteredLorebooks.map((lb) => (
                  <CheckboxRow
                    key={lb.id}
                    icon="BookOpen"
                    title={lb.name}
                    description={`${lb.entryCount} ${lb.entryCount === 1 ? "entry" : "entries"} · scan depth ${lb.scanDepth}`}
                    checked={lorebookDraftIds.includes(lb.id)}
                    disabled={savingLorebooks}
                    onChange={() => toggleLorebookDraft(lb.id)}
                  />
                ))
              )}
            </Stack>
            <Stack direction="row" align="center" justify="end" gap="xs">
              <Button
                variant="ghost"
                size="xs"
                disabled={savingLorebooks}
                onClick={() => {
                  setEditingLorebooks(false);
                  setLorebookError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="xs"
                leftIcon="Check"
                disabled={savingLorebooks}
                onClick={() => void handleSaveLorebooks()}
              >
                {savingLorebooks ? "Saving…" : "Save Lorebooks"}
              </Button>
            </Stack>
          </Stack>
        ) : attachedLorebooks.length === 0 ? (
          <StatusMessage variant="inline" tone="neutral" icon="BookX">
            No lorebooks attached to this playthrough
          </StatusMessage>
        ) : (
          <Stack direction="row" align="center" gap="xs" wrap fullWidth>
            {attachedLorebooks.map((lb) => (
              <Badge
                key={lb.id}
                variant="outline"
                size="sm"
                leftIcon="BookOpen"
                title={`${lb.entryCount} active lore entries`}
              >
                <Text as="span" size="xs" weight="medium">
                  {lb.name}
                </Text>
                <Text as="span" size="xs" tone="muted">
                  ({lb.entryCount} entries)
                </Text>
              </Badge>
            ))}
          </Stack>
        )}
      </Card>
    </Stack>
  );
}
