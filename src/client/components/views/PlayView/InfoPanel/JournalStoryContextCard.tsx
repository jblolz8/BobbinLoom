import { useEffect, useMemo, useState } from "react";
import type { LorebookSummary, Playthrough } from "../../../../../schemas";
import { listLorebooks, updatePlaythroughContext } from "../../../../api";
import { usePreferencesStore } from "../../../../stores/preferencesStore";
import {
  Badge,
  Button,
  Card,
  CheckboxRow,
  Icon,
  SearchBar,
  Stack,
  StatusMessage,
  Text,
  TextArea,
} from "../../../base";

export type JournalStoryContextCardProps = {
  playthrough: Playthrough;
  /** Defers `listLorebooks()` until the Journal tab is first opened (defaults true for standalone renders). */
  isPanelActive?: boolean;
  actionLoading?: boolean;
  onPlaythroughChange: (updated: Playthrough) => void;
  onStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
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
  const [lorebookSummaries, setLorebookSummaries] = useState<LorebookSummary[]>(
    [],
  );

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
  const [scenarioDraft, setScenarioDraft] = useState(
    playthrough.scenarioDescription ?? "",
  );
  const [savingScenario, setSavingScenario] = useState(false);
  const [scenarioError, setScenarioError] = useState<string | null>(null);

  useEffect(() => {
    if (!isPanelActive) return;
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
  }, [isPanelActive, playthrough.id, lorebooksRevision]);

  // Reset inline edit states whenever switching playthroughs.
  useEffect(() => {
    setEditingLorebooks(false);
    setLorebookDraftIds(playthrough.lorebookIds ?? []);
    setLorebookSearch("");
    setLorebookError(null);
    setEditingScenario(false);
    setScenarioDraft(playthrough.scenarioDescription ?? "");
    setScenarioError(null);
  }, [playthrough.id]);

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

      {/* Setting & Scenario (Always visible so scenarios can be added or edited mid-story) */}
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
    </Stack>
  );
}
