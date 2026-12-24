import { useEffect, useMemo, useRef, useState } from "react";
import type {
  LorebookSummary,
  Playthrough,
  ScenarioCard,
} from "../../../../../schemas";
import {
  fetchScenarios,
  listLorebooks,
  updatePlaythroughContext,
} from "../../../../api";
import { usePreferencesStore } from "../../../../stores/preferencesStore";
import {
  Badge,
  Button,
  Card,
  CheckboxRow,
  Icon,
  SearchBar,
  Separator,
  SimpleSelect,
  Stack,
  StatusMessage,
  Text,
  TextArea,
} from "../../../base";

export type JournalStoryContextCardProps = {
  playthrough: Playthrough;
  /** Defers `listLorebooks()` and `fetchScenarios()` until the Journal tab is first opened (defaults true for standalone renders). */
  isPanelActive?: boolean;
  actionLoading?: boolean;
  onPlaythroughChange: (updated: Playthrough) => void;
  onStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
    scenarioId?: string,
  ) => void;
};

/**
 * Setup-tab live story context cards: Lorebooks attachment checklist and Setting & Scenario editor.
 * Story Model & Preset lives in `JournalStoryOverridesCard`.
 */
export function JournalStoryContextCard({
  playthrough,
  isPanelActive = true,
  actionLoading,
  onPlaythroughChange,
  onStartNewWithSameScenario,
}: JournalStoryContextCardProps) {
  const lorebooksRevision = usePreferencesStore((s) => s.lorebooksRevision);
  const scenariosRevision = usePreferencesStore((s) => s.scenariosRevision);
  const [lorebookSummaries, setLorebookSummaries] = useState<LorebookSummary[]>(
    [],
  );
  const [scenarios, setScenarios] = useState<ScenarioCard[]>([]);
  const [scenariosLoaded, setScenariosLoaded] = useState(false);
  const [scenariosLoadFailed, setScenariosLoadFailed] = useState(false);

  // Lorebooks inline checklist edit state
  const [editingLorebooks, setEditingLorebooks] = useState(false);
  const [lorebookDraftIds, setLorebookDraftIds] = useState<string[]>(
    playthrough.lorebookIds ?? [],
  );
  const [lorebookSearch, setLorebookSearch] = useState("");
  const [savingLorebooks, setSavingLorebooks] = useState(false);
  const [lorebookError, setLorebookError] = useState<string | null>(null);

  // Setting & Scenario inline edit state
  const [editingScenario, setEditingScenario] = useState(false);
  const [scenarioIdDraft, setScenarioIdDraft] = useState(
    playthrough.scenarioId?.trim() ?? "",
  );
  const [scenarioDraft, setScenarioDraft] = useState(
    playthrough.scenarioDescription ?? "",
  );
  const [savingScenario, setSavingScenario] = useState(false);
  const [savingScenarioLink, setSavingScenarioLink] = useState(false);
  const [scenarioError, setScenarioError] = useState<string | null>(null);

  useEffect(() => {
    if (!isPanelActive) return;
    let cancelled = false;
    listLorebooks()
      .then((list) => {
        if (!cancelled) setLorebookSummaries(list);
      })
      .catch(() => {
        /* Preserve loaded lorebook summaries on transient refresh failure. */
      });
    return () => {
      cancelled = true;
    };
  }, [isPanelActive, playthrough.id, lorebooksRevision]);

  useEffect(() => {
    if (!isPanelActive) return;
    let cancelled = false;
    setScenariosLoadFailed(false);
    fetchScenarios()
      .then((list) => {
        if (!cancelled) {
          setScenarios(list);
          setScenariosLoaded(true);
          setScenariosLoadFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setScenariosLoaded(false);
          setScenariosLoadFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isPanelActive, playthrough.id, scenariosRevision]);

  // Track active playthrough ID so in-flight context saves cannot clobber a switched playthrough.
  const activePlaythroughIdRef = useRef(playthrough.id);
  activePlaythroughIdRef.current = playthrough.id;

  // Reset inline edit states whenever switching playthroughs.
  useEffect(() => {
    setEditingLorebooks(false);
    setLorebookDraftIds(playthrough.lorebookIds ?? []);
    setLorebookSearch("");
    setSavingLorebooks(false);
    setLorebookError(null);
    setEditingScenario(false);
    setScenarioIdDraft(playthrough.scenarioId?.trim() ?? "");
    setScenarioDraft(playthrough.scenarioDescription ?? "");
    setSavingScenario(false);
    setSavingScenarioLink(false);
    setScenarioError(null);
  }, [playthrough.id]);

  // Keep scenarioIdDraft synced when playthrough.scenarioId changes externally while not editing.
  useEffect(() => {
    if (!editingScenario) {
      setScenarioIdDraft(playthrough.scenarioId?.trim() ?? "");
    }
  }, [editingScenario, playthrough.scenarioId]);

  const linkedScenarioId = playthrough.scenarioId?.trim() ?? "";
  const activeScenarioId = editingScenario ? scenarioIdDraft : linkedScenarioId;

  const matchedScenario = useMemo(
    () =>
      activeScenarioId
        ? (scenarios.find((s) => s.id === activeScenarioId) ?? null)
        : null,
    [scenarios, activeScenarioId],
  );

  const isMissingScenario = Boolean(
    activeScenarioId && scenariosLoaded && !matchedScenario,
  );

  const scenarioSelectOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: "None (Local Story Hook only)" },
      ...scenarios.map((s) => ({
        value: s.id,
        label: s.name,
      })),
    ];
    if (activeScenarioId && !scenarios.some((s) => s.id === activeScenarioId)) {
      options.push({
        value: activeScenarioId,
        label: `${activeScenarioId} (${scenariosLoaded ? "missing" : scenariosLoadFailed ? "unavailable" : "loading…"})`,
      });
    }
    return options;
  }, [scenarios, activeScenarioId, scenariosLoaded, scenariosLoadFailed]);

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

  function toggleLorebookDraft(id: string) {
    setLorebookDraftIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleSaveLorebooks() {
    const originId = playthrough.id;
    setSavingLorebooks(true);
    setLorebookError(null);
    try {
      const updated = await updatePlaythroughContext(originId, {
        lorebookIds: lorebookDraftIds,
      });
      if (activePlaythroughIdRef.current !== originId) return;
      onPlaythroughChange(updated);
      setEditingLorebooks(false);
    } catch (e) {
      if (activePlaythroughIdRef.current !== originId) return;
      setLorebookError(e instanceof Error ? e.message : String(e));
    } finally {
      if (activePlaythroughIdRef.current === originId) {
        setSavingLorebooks(false);
      }
    }
  }

  async function handleSelectScenarioCard(nextScenarioId: string) {
    if (editingScenario) {
      setScenarioIdDraft(nextScenarioId);
      return;
    }
    const originId = playthrough.id;
    setSavingScenarioLink(true);
    setScenarioError(null);
    try {
      const updated = await updatePlaythroughContext(originId, {
        scenarioId: nextScenarioId || null,
      });
      if (activePlaythroughIdRef.current !== originId) return;
      onPlaythroughChange(updated);
    } catch (e) {
      if (activePlaythroughIdRef.current !== originId) return;
      setScenarioError(e instanceof Error ? e.message : String(e));
    } finally {
      if (activePlaythroughIdRef.current === originId) {
        setSavingScenarioLink(false);
      }
    }
  }

  async function handleDetachMissingScenario() {
    setScenarioIdDraft("");
    if (editingScenario) {
      return;
    }
    await handleSelectScenarioCard("");
  }

  async function handleSaveScenario() {
    const originId = playthrough.id;
    setSavingScenario(true);
    setScenarioError(null);
    try {
      const updated = await updatePlaythroughContext(originId, {
        scenarioId: scenarioIdDraft || null,
        scenarioDescription: scenarioDraft,
      });
      if (activePlaythroughIdRef.current !== originId) return;
      onPlaythroughChange(updated);
      setEditingScenario(false);
    } catch (e) {
      if (activePlaythroughIdRef.current !== originId) return;
      setScenarioError(e instanceof Error ? e.message : String(e));
    } finally {
      if (activePlaythroughIdRef.current === originId) {
        setSavingScenario(false);
      }
    }
  }

  return (
    <Stack direction="column" align="stretch" gap="sm" fullWidth>
      {/* Lorebooks (Live mid-story attach/detach checklist) */}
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

      {/* Setting & Scenario (Always visible so scenarios can be attached, swapped, or edited mid-story) */}
      <Card
        as="article"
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
              disabled={actionLoading || savingScenarioLink}
              onClick={() => {
                setScenarioIdDraft(playthrough.scenarioId?.trim() ?? "");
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

        {/* Live-Linked Scenario Card Selector (attach / swap / detach mid-story) */}
        <Stack direction="column" align="stretch" gap="2xs" fullWidth>
          <SimpleSelect
            size="sm"
            variant="filled"
            fullWidth
            label="Scenario Card"
            aria-label="Scenario Card"
            value={activeScenarioId}
            options={scenarioSelectOptions}
            disabled={actionLoading || savingScenario || savingScenarioLink}
            onChange={(nextId) => void handleSelectScenarioCard(nextId)}
          />

          {isMissingScenario ? (
            <StatusMessage variant="banner" tone="warn">
              <Stack direction="column" align="stretch" gap="xs" fullWidth>
                <Text size="xs">
                  Linked scenario card &ldquo;{activeScenarioId}&rdquo; was not
                  found in the Scenario Library. Swap to another card above or
                  detach it.
                </Text>
                <Stack direction="row" align="center" justify="end">
                  <Button
                    variant="secondary"
                    size="xs"
                    aria-label="Detach missing scenario"
                    disabled={
                      actionLoading || savingScenario || savingScenarioLink
                    }
                    onClick={() => void handleDetachMissingScenario()}
                  >
                    Detach Scenario
                  </Button>
                </Stack>
              </Stack>
            </StatusMessage>
          ) : matchedScenario ? (
            <Stack direction="column" align="stretch" gap="2xs" fullWidth>
              {matchedScenario.summary?.trim() ? (
                <Text as="p" size="xs" tone="secondary" lineClamp={2}>
                  {matchedScenario.summary}
                </Text>
              ) : null}
              <Text as="p" size="xs" tone="muted">
                Live-linked — edits in the Scenario Library update this
                playthrough automatically.
              </Text>
            </Stack>
          ) : null}
        </Stack>

        <Separator spacing="none" />

        {/* Per-Playthrough Local Story Hook */}
        <Stack direction="column" align="stretch" gap="xs" fullWidth>
          <Text size="xs" weight="semibold" tone="secondary">
            Local Story Hook
          </Text>

          {editingScenario ? (
            <Stack direction="column" align="stretch" gap="xs" fullWidth>
              <TextArea
                size="sm"
                rows={4}
                value={scenarioDraft}
                onChange={(e) => setScenarioDraft(e.target.value)}
                placeholder="Describe the local premise, tone, or starting hook sent into the live prompt…"
                aria-label="Setting and Scenario"
              />
              <Stack direction="row" align="center" justify="end" gap="xs">
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={savingScenario}
                  onClick={() => {
                    setEditingScenario(false);
                    setScenarioIdDraft(playthrough.scenarioId?.trim() ?? "");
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
            <Text as="p" size="xs" tone="secondary" leading="relaxed" preWrap>
              {playthrough.scenarioDescription}
            </Text>
          ) : linkedScenarioId ? (
            <Text as="p" size="xs" tone="muted">
              No local story hook — using the linked Scenario Card alone.
            </Text>
          ) : (
            <StatusMessage variant="inline" tone="neutral" icon="Compass">
              No scenario set — link a Scenario Card above or add a Local Story
              Hook to anchor this story&apos;s setting in the live prompt
            </StatusMessage>
          )}

          {!editingScenario &&
          (playthrough.scenarioDescription || linkedScenarioId) ? (
            <Stack direction="row" align="center" justify="end" fullWidth>
              <Button
                variant="primary"
                size="sm"
                leftIcon="Copy"
                onClick={() =>
                  onStartNewWithSameScenario(
                    playthrough.scenarioDescription ?? "",
                    playthrough.personaId,
                    playthrough.initialCastIds,
                    playthrough.name,
                    playthrough.scenarioId,
                  )
                }
                title="Start a new game using this scenario, cast, and persona"
              >
                Start New with Same Scenario
              </Button>
            </Stack>
          ) : null}
        </Stack>
      </Card>
    </Stack>
  );
}
