import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  canonicalizePlaythroughTag,
  sortPlaythroughTags,
} from "../../../engine/playthroughTagTaxonomy";
import { filterScenarios } from "../../../engine/scenarioCards";
import type { ScenarioCard } from "../../../schemas";
import {
  deleteScenario,
  duplicateScenario,
  exportScenario,
  fetchScenarios,
  importScenario,
  updateScenario,
  type ScenarioExportFormat,
} from "../../api";
import { usePagination } from "../../hooks/usePagination";
import { markBrainstormDraftDeleted } from "../../engine/brainstormDrafts";
import { useTagTaxonomy } from "../../hooks/useTagTaxonomy";
import { usePreferencesStore } from "../../stores/preferencesStore";
import {
  ActionsMenu,
  Badge,
  Button,
  Card,
  CoverArt,
  FormGrid,
  Header,
  Modal,
  Pagination,
  SearchBar,
  Separator,
  SortSelect,
  Stack,
  StatusMessage,
  Tabs,
  TagChip,
  TagRow,
  TagSidebar,
  Text,
  Tooltip,
  type ActionsMenuItem,
} from "../base";
import { ConfirmModal } from "../common";
import {
  estimateScenarioTokens,
  ScenarioEditor,
  ScenarioTagAiModal,
} from "./editor/scenario";

export type ScenarioLibraryProps = {
  variant?: "page" | "dialog";
  /** Controls visibility when `variant === "dialog"`. Defaults to `true`. */
  open?: boolean;
  onClose?: () => void;
  initialEditingId?: string;
  onOpenTagSettings?: () => void;
};

type ScenarioViewMode = "grid" | "list";
type ScenarioSortBy = "updatedAt" | "createdAt" | "name";
type ScenarioSortDir = "asc" | "desc";

function formatShortDate(iso?: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

function scenarioHasCover(card: ScenarioCard): boolean {
  return Boolean(card.customPortrait || card.avatarUpdatedAt);
}

function upsertScenario(
  prev: ScenarioCard[],
  saved: ScenarioCard,
): ScenarioCard[] {
  const exists = prev.some((s) => s.id === saved.id);
  return exists
    ? prev.map((s) => (s.id === saved.id ? saved : s))
    : [saved, ...prev];
}

export function ScenarioLibrary(props: ScenarioLibraryProps) {
  const { variant = "page", open = true } = props;
  if (variant === "dialog" && !open) return null;
  return <ScenarioLibraryInner {...props} />;
}

function ScenarioLibraryInner({
  variant = "page",
  onClose,
  initialEditingId,
  onOpenTagSettings,
}: ScenarioLibraryProps) {
  const resolvedVariant: "page" | "dialog" = variant;
  const [scenarios, setScenarios] = useState<ScenarioCard[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const editorUnsavedGuardRef = useRef<(() => boolean) | null>(null);
  const [editorInitialStatus, setEditorInitialStatus] = useState<string | null>(
    null,
  );

  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<ScenarioViewMode>("grid");
  const [sortBy, setSortByState] = useState<ScenarioSortBy>("updatedAt");
  const [sortDir, setSortDir] = useState<ScenarioSortDir>("desc");
  const [sidebarViewMode, setSidebarViewMode] = useState<"grouped" | "flat">(
    "grouped",
  );
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(
    () => new Set(),
  );

  const [importing, setImporting] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [deleteSuccess, setDeleteSuccess] = useState<{
    recordName: string;
  } | null>(null);
  const [importSuccess, setImportSuccess] = useState<{
    record: ScenarioCard;
    importedLorebook?: { id: string; name: string; entryCount: number };
  } | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const [tagsTargetId, setTagsTargetId] = useState<string | null>(null);
  const [tagsSaving, setTagsSaving] = useState(false);
  const [tagsError, setTagsError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const consumedInitialEditingIdRef = useRef<string | null>(null);
  const taxonomyConfig = useTagTaxonomy();
  const scenariosRevision = usePreferencesStore((s) => s.scenariosRevision);

  const tagsTarget = useMemo(
    () =>
      tagsTargetId
        ? (scenarios.find((s) => s.id === tagsTargetId) ?? null)
        : null,
    [tagsTargetId, scenarios],
  );

  const openEdit = useCallback(
    (card: ScenarioCard, initialMsg: string | null = null) => {
      setEditingId(card.id);
      setEditorSessionKey((k) => k + 1);
      setEditorOpen(true);
      setEditorInitialStatus(initialMsg);
    },
    [],
  );

  useEffect(() => {
    if (scenariosRevision < 0) return;
    let cancelled = false;
    void fetchScenarios()
      .then((list) => {
        if (!cancelled) {
          setScenarios(list);
          setLibraryError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setLibraryError(
            e instanceof Error
              ? `Failed to refresh scenarios: ${e.message}`
              : "Failed to refresh scenarios.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scenariosRevision]);

  useEffect(() => {
    if (!initialEditingId) {
      consumedInitialEditingIdRef.current = null;
      return;
    }
    if (
      initialEditingId === consumedInitialEditingIdRef.current ||
      scenarios.length === 0 ||
      editorOpen
    ) {
      return;
    }
    const match = scenarios.find((s) => s.id === initialEditingId);
    if (match) {
      consumedInitialEditingIdRef.current = initialEditingId;
      openEdit(match);
    }
  }, [initialEditingId, scenarios, editorOpen, openEdit]);

  function setSortBy(option: ScenarioSortBy) {
    const nextDir: ScenarioSortDir =
      option === "createdAt" || option === "updatedAt" ? "desc" : "asc";
    setSortByState(option);
    setSortDir(nextDir);
  }

  function toggleSortDirection() {
    setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
  }

  function openCreate() {
    setEditingId(null);
    setEditorSessionKey((k) => k + 1);
    setEditorOpen(true);
    setEditorInitialStatus(null);
  }

  function closeEditor() {
    setEditorOpen(false);
    setEditingId(null);
    setEditorSessionKey((k) => k + 1);
    setEditorInitialStatus(null);
  }

  function handleDialogClose() {
    if (editorOpen && editorUnsavedGuardRef.current?.()) {
      return;
    }
    onClose?.();
  }

  async function handleDuplicate(card: ScenarioCard) {
    setLibraryError(null);
    setDeleteSuccess(null);
    setImportSuccess(null);
    try {
      const duplicated = await duplicateScenario(card.id);
      setScenarios((prev) => upsertScenario(prev, duplicated));
      openEdit(duplicated, `Duplicated "${card.name}" as "${duplicated.name}".`);
    } catch (e) {
      setLibraryError(e instanceof Error ? e.message : String(e));
    }
  }

  function requestDelete(id: string, name: string) {
    setDeleteTarget({ id, name });
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const { id, name } = deleteTarget;
    setDeleteTarget(null);
    setLibraryError(null);
    setImportSuccess(null);
    try {
      await deleteScenario(id);
      markBrainstormDraftDeleted("scenario", id);
      if (editingId === id) {
        closeEditor();
      }
      setScenarios((prev) => prev.filter((s) => s.id !== id));
      setDeleteSuccess({ recordName: name });
    } catch (e) {
      setLibraryError(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleImportFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setLibraryError(null);
    setDeleteSuccess(null);
    setImportSuccess(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () =>
          reject(reader.error ?? new Error("Could not read file."));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      const result = await importScenario(file.name, base64);
      setScenarios((prev) => upsertScenario(prev, result.record));
      setImportSuccess({
        record: result.record,
        ...(result.importedLorebook
          ? { importedLorebook: result.importedLorebook }
          : {}),
      });
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  async function handleQuickExport(
    card: ScenarioCard,
    format: ScenarioExportFormat,
  ) {
    setLibraryError(null);
    try {
      await exportScenario(card.id, card.name, {
        format,
        includeLorebooks: true,
      });
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : String(err));
    }
  }

  async function submitScenarioTags(nextTags: string[]) {
    if (!tagsTarget) return;
    setTagsSaving(true);
    setTagsError(null);
    try {
      const normalized = sortPlaythroughTags(nextTags, taxonomyConfig);
      const updated = await updateScenario(tagsTarget.id, { tags: normalized });
      setScenarios((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s)),
      );
      setTagsTargetId(null);
    } catch (e) {
      setTagsError(e instanceof Error ? e.message : String(e));
    } finally {
      setTagsSaving(false);
    }
  }

  // ── Booru Tags & Filtering ──
  const allTagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const card of scenarios) {
      for (const rawTag of card.tags ?? []) {
        const norm = canonicalizePlaythroughTag(rawTag);
        if (norm) {
          map.set(norm, (map.get(norm) ?? 0) + 1);
        }
      }
    }
    return [...map.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [scenarios]);

  const activeFilterTags = useMemo(() => {
    return search
      .split(/\s+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.startsWith("tag:") && t.length > 4)
      .map((t) => t.slice(4));
  }, [search]);

  function toggleTag(tag: string) {
    const normTag = canonicalizePlaythroughTag(tag) || tag.trim().toLowerCase();
    const tagToken = `tag:${normTag}`;
    const tokens = search.split(/\s+/).filter(Boolean);
    const existingIdx = tokens.findIndex((t) => {
      const low = t.toLowerCase();
      return (
        low === tagToken ||
        low === `tag:${tag.trim().toLowerCase().replace(/\s+/g, "_")}`
      );
    });
    const next =
      existingIdx >= 0
        ? tokens.filter((_, i) => i !== existingIdx)
        : [...tokens, tagToken];
    setSearch(next.join(" "));
  }

  function removeFilterTag(tag: string) {
    const tokens = search.split(/\s+/).filter(Boolean);
    const lowTarget = `tag:${tag.toLowerCase()}`;
    setSearch(tokens.filter((t) => t.toLowerCase() !== lowTarget).join(" "));
  }

  function toggleCategoryCollapse(categoryId: string) {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  }

  const filteredAndSorted = useMemo(() => {
    const filtered = filterScenarios(scenarios, search);
    const dir = sortDir === "asc" ? 1 : -1;
    return filtered.sort((a, b) => {
      if (sortBy === "createdAt") {
        return (a.createdAt || "").localeCompare(b.createdAt || "") * dir;
      }
      if (sortBy === "updatedAt") {
        return (a.updatedAt || "").localeCompare(b.updatedAt || "") * dir;
      }
      return a.name.localeCompare(b.name) * dir;
    });
  }, [scenarios, search, sortBy, sortDir]);

  const pager = usePagination({
    items: filteredAndSorted,
    persistAs: "library",
    resetDeps: [search, sortBy, sortDir],
  });
  const paginatedScenarios = pager.pageItems;

  const paginationElement = (
    <Pagination
      page={pager.page}
      pageSize={pager.pageSize}
      total={pager.totalItems}
      onPageChange={pager.setPage}
      onPageSizeChange={pager.setPageSize}
      onCommitCustomPageSize={pager.commitCustomPageSize}
      itemLabel="scenarios"
    />
  );

  function buildScenarioMenuItems(
    card: ScenarioCard,
  ): Array<ActionsMenuItem | null> {
    return [
      {
        label: "Edit",
        icon: "Pencil",
        onClick: () => openEdit(card),
      },
      {
        label: "Edit Tags",
        icon: "Tag",
        onClick: () => {
          setTagsError(null);
          setTagsTargetId(card.id);
        },
      },
      {
        label: "Duplicate",
        icon: "Copy",
        onClick: () => void handleDuplicate(card),
      },
      {
        label: "Export (.webp)",
        icon: "Download",
        onClick: () => void handleQuickExport(card, "webp"),
      },
      {
        label: "Export (.json)",
        icon: "FileJson",
        onClick: () => void handleQuickExport(card, "json"),
      },
      {
        label: "Export CCv2 (.png)",
        icon: "Image",
        onClick: () => void handleQuickExport(card, "ccv2-png"),
      },
      {
        label: "Delete",
        icon: "Trash2",
        danger: true,
        onClick: () => requestDelete(card.id, card.name),
      },
    ];
  }

  function renderScenarioMetaBadges(card: ScenarioCard) {
    const tokens = estimateScenarioTokens(card.content);
    const greetingCount =
      (card.firstMes?.trim() ? 1 : 0) + (card.alternateGreetings?.length ?? 0);
    const lorebookCount = card.linkedLorebookIds?.length ?? 0;

    return (
      <>
        <Badge variant="neutral" size="xs">
          ~{tokens.toLocaleString()} tok
        </Badge>
        {greetingCount > 0 ? (
          <Badge variant="outline" size="xs" leftIcon="MessageSquare">
            {greetingCount} {greetingCount === 1 ? "greeting" : "greetings"}
          </Badge>
        ) : null}
        {lorebookCount > 0 ? (
          <Badge variant="info" size="xs" leftIcon="BookMarked">
            {lorebookCount} {lorebookCount === 1 ? "lorebook" : "lorebooks"}
          </Badge>
        ) : null}
        {card.cardVersion?.trim() ? (
          <Badge variant="neutral" size="xs">
            {card.cardVersion.trim()}
          </Badge>
        ) : null}
      </>
    );
  }

  function renderScenarioDate(card: ScenarioCard) {
    const isCreated = sortBy === "createdAt";
    const rawIso = isCreated ? card.createdAt : card.updatedAt || card.createdAt;
    const shortDate = formatShortDate(rawIso);
    if (!rawIso || !shortDate) return null;
    const fullTimestamp = `${isCreated ? "Created" : "Updated"}: ${new Date(rawIso).toLocaleString()}`;
    return (
      <Card.Interactive>
        <Tooltip content={fullTimestamp}>
          <Text as="span" size="xs" tone="muted" truncate>
            {shortDate}
          </Text>
        </Tooltip>
      </Card.Interactive>
    );
  }

  const contentBody = (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {importing ? (
        <StatusMessage variant="banner" tone="neutral" icon="Upload" loading>
          Importing scenario card…
        </StatusMessage>
      ) : null}

      {importSuccess ? (
        <StatusMessage
          variant="banner"
          tone="ok"
          icon="CheckCircle2"
          onDismiss={() => setImportSuccess(null)}
        >
          <Stack direction="row" align="center" gap="sm" wrap>
            <span>
              Successfully imported{" "}
              <strong>&quot;{importSuccess.record.name}&quot;</strong> into the
              Scenario Library!
              {importSuccess.importedLorebook ? (
                <>
                  {" "}
                  Auto-imported linked lorebook{" "}
                  <strong>
                    &quot;{importSuccess.importedLorebook.name}&quot;
                  </strong>{" "}
                  ({importSuccess.importedLorebook.entryCount}{" "}
                  {importSuccess.importedLorebook.entryCount === 1
                    ? "entry"
                    : "entries"}
                  ).
                </>
              ) : null}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              rightIcon="ArrowRight"
              onClick={() => {
                openEdit(importSuccess.record);
                setImportSuccess(null);
              }}
            >
              Open in Editor
            </Button>
          </Stack>
        </StatusMessage>
      ) : null}

      {deleteSuccess ? (
        <StatusMessage
          variant="banner"
          tone="neutral"
          icon="Trash2"
          onDismiss={() => setDeleteSuccess(null)}
        >
          Scenario card <strong>&quot;{deleteSuccess.recordName}&quot;</strong>{" "}
          was deleted from the library.
        </StatusMessage>
      ) : null}

      {libraryError ? (
        <StatusMessage
          variant="banner"
          tone="err"
          icon="AlertTriangle"
          autoCollapseDetail
          onDismiss={() => setLibraryError(null)}
        >
          {libraryError}
        </StatusMessage>
      ) : null}

      {editorOpen ? (
        <ScenarioEditor
          key={editorSessionKey}
          scenario={
            editingId
              ? (scenarios.find((s) => s.id === editingId) ?? null)
              : null
          }
          isNew={editingId === null}
          initialStatus={editorInitialStatus}
          allLibraryTags={allTagCounts.map((t) => t.tag)}
          taxonomyConfig={taxonomyConfig}
          onScenarioUpdated={(updated) => {
            setScenarios((prev) => upsertScenario(prev, updated));
          }}
          onRequestDelete={(id, name) => requestDelete(id, name)}
          onSaved={(saved) => {
            setEditingId(saved.id);
            setScenarios((prev) => upsertScenario(prev, saved));
          }}
          onClose={closeEditor}
          unsavedGuardRef={editorUnsavedGuardRef}
        />
      ) : (
        <Stack direction="row" align="start" gap="lg" fullWidth stackBelow="md">
          <TagSidebar
            taxonomy="playthrough"
            userConfig={taxonomyConfig}
            tagCounts={allTagCounts}
            activeTags={activeFilterTags}
            onToggleTag={toggleTag}
            onClearTags={search.trim() ? () => setSearch("") : undefined}
            mode={sidebarViewMode}
            onModeChange={setSidebarViewMode}
            collapsedCategories={collapsedCategories}
            onToggleCategory={toggleCategoryCollapse}
            onOpenSettings={onOpenTagSettings}
          />

          <Stack direction="column" align="stretch" gap="sm" flex1 fullWidth>
            <Card variant="elevated" padding="xs" fullWidth>
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="xs"
                wrap
                fullWidth
              >
                <SearchBar
                  value={search}
                  onChange={setSearch}
                  onClear={() => setSearch("")}
                  placeholder="Search scenarios by name, summary, tag:…, creator:…"
                  size="sm"
                  flex1
                  aria-label="Search scenarios"
                />

                <SortSelect<ScenarioSortBy>
                  value={sortBy}
                  onChange={setSortBy}
                  direction={sortDir}
                  onToggleDirection={toggleSortDirection}
                  options={[
                    { value: "updatedAt", label: "Updated Date" },
                    { value: "createdAt", label: "Created Date" },
                    { value: "name", label: "Name" },
                  ]}
                  size="sm"
                  groupAriaLabel="Sort scenario library"
                  aria-label="Sort scenarios by"
                />

                <Tabs<ScenarioViewMode>
                  variant="segmented"
                  size="sm"
                  activeTab={viewMode}
                  onChange={setViewMode}
                  ariaLabel="Scenario view mode"
                  tabs={[
                    { id: "grid", label: "Grid", icon: "LayoutGrid" },
                    { id: "list", label: "List", icon: "List" },
                  ]}
                />
              </Stack>
            </Card>

            {activeFilterTags.length > 0 ? (
              <Card variant="panel" padding="xs" fullWidth>
                <Stack direction="row" align="center" gap="xs" wrap>
                  <Text variant="overline" size="2xs" tone="muted">
                    Active filters:
                  </Text>
                  {activeFilterTags.map((tag) => (
                    <TagChip
                      key={tag}
                      tag={tag}
                      taxonomy="playthrough"
                      userConfig={taxonomyConfig}
                      active
                      size="sm"
                      onRemove={() => removeFilterTag(tag)}
                    />
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setSearch("")}
                  >
                    Clear all
                  </Button>
                </Stack>
              </Card>
            ) : null}

            {filteredAndSorted.length === 0 ? (
              <Card variant="panel" padding="lg">
                <Stack direction="column" align="center" gap="sm">
                  <Text size="md" weight="semibold">
                    {scenarios.length === 0
                      ? "No scenarios yet"
                      : "No scenarios match your search"}
                  </Text>
                  <Text size="sm" tone="secondary" align="center">
                    {scenarios.length === 0
                      ? "Create a reusable worldbuilding Scenario Card or import a CCv2 / BobbinLoom card to get started."
                      : "Try adjusting your search query or clearing active tag filters."}
                  </Text>
                  {search ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setSearch("")}
                    >
                      Reset filters
                    </Button>
                  ) : null}
                </Stack>
              </Card>
            ) : (
              <Stack direction="column" align="stretch" gap="sm" fullWidth>
                {pager.totalPages > 1 ? paginationElement : null}

                {viewMode === "grid" ? (
                  <FormGrid cols="portrait" gap="md">
                    {paginatedScenarios.map((card) => {
                      const sortedTags = sortPlaythroughTags(
                        card.tags ?? [],
                        taxonomyConfig,
                      );
                      const cover = scenarioHasCover(card)
                        ? {
                            source: "scenario" as const,
                            scenario: {
                              id: card.id,
                              name: card.name,
                              avatarUpdatedAt: card.avatarUpdatedAt,
                            },
                          }
                        : null;

                      return (
                        <Card
                          key={card.id}
                          as="article"
                          variant="panel"
                          padding="none"
                          layout="column"
                          hoverable
                        >
                          <Card.Cover position="top">
                            <CoverArt cover={cover} size="card" />
                          </Card.Cover>

                          <Card.Body padding="sm" gap="xs">
                            <Stack
                              direction="row"
                              align="start"
                              justify="between"
                              gap="xs"
                              fullWidth
                            >
                              <Card.TitleButton
                                title={card.name}
                                onClick={() => openEdit(card)}
                              >
                                <Text
                                  as="span"
                                  size="md"
                                  weight="semibold"
                                  lineClamp={2}
                                >
                                  {card.name}
                                </Text>
                              </Card.TitleButton>
                              <Card.Interactive>
                                <ActionsMenu
                                  label={`Actions for ${card.name}`}
                                  items={buildScenarioMenuItems(card)}
                                />
                              </Card.Interactive>
                            </Stack>

                            <Stack
                              direction="row"
                              align="center"
                              justify="between"
                              gap="2xs"
                              wrap
                              fullWidth
                            >
                              <Stack
                                direction="row"
                                align="center"
                                gap="2xs"
                                wrap
                              >
                                {renderScenarioMetaBadges(card)}
                              </Stack>
                              {renderScenarioDate(card)}
                            </Stack>

                            {card.creator?.trim() ? (
                              <Text as="span" size="xs" tone="muted" italic>
                                by {card.creator.trim()}
                              </Text>
                            ) : null}

                            {card.summary?.trim() ? (
                              <Text
                                as="p"
                                size="xs"
                                tone="secondary"
                                lineClamp={3}
                              >
                                {card.summary.trim()}
                              </Text>
                            ) : null}

                            <Separator spacing="none" />
                            <TagRow
                              taxonomy="playthrough"
                              userConfig={taxonomyConfig}
                              tags={sortedTags}
                              activeTags={activeFilterTags}
                              maxRows={3}
                              onToggleTag={toggleTag}
                              onEditTags={() => {
                                setTagsError(null);
                                setTagsTargetId(card.id);
                              }}
                            />
                          </Card.Body>
                        </Card>
                      );
                    })}
                  </FormGrid>
                ) : (
                  <Stack direction="column" align="stretch" gap="sm" fullWidth>
                    {paginatedScenarios.map((card) => {
                      const sortedTags = sortPlaythroughTags(
                        card.tags ?? [],
                        taxonomyConfig,
                      );
                      const cover = scenarioHasCover(card)
                        ? {
                            source: "scenario" as const,
                            scenario: {
                              id: card.id,
                              name: card.name,
                              avatarUpdatedAt: card.avatarUpdatedAt,
                            },
                          }
                        : null;

                      return (
                        <Card
                          key={card.id}
                          as="article"
                          variant="panel"
                          padding="sm"
                          layout="row"
                          hoverable
                        >
                          <div className="w-[88px] shrink-0 overflow-hidden rounded-control">
                            <CoverArt cover={cover} size="thumb" />
                          </div>
                          <Stack
                            direction="column"
                            align="stretch"
                            gap="xs"
                            flex1
                            fullWidth
                          >
                            <Stack
                              direction="row"
                              align="start"
                              justify="between"
                              gap="sm"
                              fullWidth
                            >
                              <Card.TitleButton
                                title={card.name}
                                onClick={() => openEdit(card)}
                              >
                                <Text
                                  as="span"
                                  size="md"
                                  weight="semibold"
                                  lineClamp={2}
                                >
                                  {card.name}
                                </Text>
                              </Card.TitleButton>

                              <Card.Interactive>
                                <Stack inline gap="xs" hideBelow="md">
                                  <Button
                                    variant="secondary"
                                    size="xs"
                                    leftIcon="Tag"
                                    onClick={() => {
                                      setTagsError(null);
                                      setTagsTargetId(card.id);
                                    }}
                                  >
                                    Edit Tags
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="xs"
                                    leftIcon="Copy"
                                    onClick={() => void handleDuplicate(card)}
                                  >
                                    Duplicate
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="xs"
                                    leftIcon="Pencil"
                                    onClick={() => openEdit(card)}
                                  >
                                    Edit
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="xs"
                                    leftIcon="Trash2"
                                    onClick={() =>
                                      requestDelete(card.id, card.name)
                                    }
                                  >
                                    Delete
                                  </Button>
                                </Stack>
                                <Stack inline showBelow="md">
                                  <ActionsMenu
                                    label={`Actions for ${card.name}`}
                                    items={buildScenarioMenuItems(card)}
                                  />
                                </Stack>
                              </Card.Interactive>
                            </Stack>

                            <Stack
                              direction="row"
                              align="center"
                              justify="between"
                              gap="xs"
                              wrap
                              fullWidth
                            >
                              <Stack
                                direction="row"
                                align="center"
                                gap="xs"
                                wrap
                              >
                                {renderScenarioMetaBadges(card)}
                                {card.creator?.trim() ? (
                                  <Text as="span" size="xs" tone="muted" italic>
                                    by {card.creator.trim()}
                                  </Text>
                                ) : null}
                              </Stack>
                              {renderScenarioDate(card)}
                            </Stack>

                            {card.summary?.trim() ? (
                              <Text
                                as="p"
                                size="xs"
                                tone="secondary"
                                lineClamp={2}
                              >
                                {card.summary.trim()}
                              </Text>
                            ) : null}

                            <Separator spacing="none" />
                            <TagRow
                              taxonomy="playthrough"
                              userConfig={taxonomyConfig}
                              tags={sortedTags}
                              activeTags={activeFilterTags}
                              maxRows={3}
                              onToggleTag={toggleTag}
                              onEditTags={() => {
                                setTagsError(null);
                                setTagsTargetId(card.id);
                              }}
                            />
                          </Stack>
                        </Card>
                      );
                    })}
                  </Stack>
                )}

                {paginationElement}
              </Stack>
            )}
          </Stack>
        </Stack>
      )}

      {tagsTarget ? (
        <ScenarioTagAiModal
          key={tagsTarget.id}
          entityName={tagsTarget.name}
          summary={tagsTarget.summary ?? ""}
          content={tagsTarget.content ?? ""}
          creatorNotes={tagsTarget.creatorNotes ?? ""}
          tags={tagsTarget.tags ?? []}
          originalTags={tagsTarget.ccv2Tags ?? []}
          allLibraryTags={allTagCounts.map((t) => t.tag)}
          taxonomyConfig={taxonomyConfig}
          busy={tagsSaving}
          error={tagsError}
          onSaveTags={(nextTags) => {
            void submitScenarioTags(nextTags);
          }}
          onClose={() => {
            if (!tagsSaving) {
              setTagsTargetId(null);
              setTagsError(null);
            }
          }}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmModal
          title="Delete Scenario?"
          message={
            <>
              Are you sure you want to permanently delete{" "}
              <strong>&ldquo;{deleteTarget.name}&rdquo;</strong> from the
              Scenario Library? Linked playthroughs will degrade gracefully, and
              this action cannot be undone.
            </>
          }
          confirmLabel="Delete"
          danger
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        accept=".webp,.png,.json,image/webp,image/png,application/json"
        hidden
        onChange={handleImportFile}
      />
    </Stack>
  );

  if (resolvedVariant === "dialog") {
    return (
      <Modal
        open
        onClose={handleDialogClose}
        size="wide"
        fullScreenMobile
        ariaLabel="Scenario Library"
      >
        <Header
          variant="section"
          icon="Compass"
          title="Scenario Library"
          subtitle="Reusable worldbuilding, premises, and rules cards for playthroughs."
          actions={
            <Stack direction="row" align="center" gap="sm">
              {!editorOpen ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon="Upload"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={importing}
                    isLoading={importing}
                  >
                    {importing ? "Importing…" : "Import Card"}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon="Plus"
                    onClick={openCreate}
                    disabled={importing}
                  >
                    New Scenario
                  </Button>
                </>
              ) : null}
              {onClose ? (
                <Button variant="secondary" size="sm" onClick={handleDialogClose}>
                  Close
                </Button>
              ) : null}
            </Stack>
          }
        />
        <Modal.Body>
          <Modal.Content>{contentBody}</Modal.Content>
        </Modal.Body>
      </Modal>
    );
  }

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <Header
        variant="page"
        title="Scenario Library"
        subtitle="Reusable worldbuilding, premises, and rules cards for playthroughs."
        actions={
          !editorOpen ? (
            <Stack direction="row" align="center" gap="sm">
              <Button
                variant="secondary"
                size="md"
                leftIcon="Upload"
                onClick={() => fileInputRef.current?.click()}
                disabled={importing}
                isLoading={importing}
              >
                {importing ? "Importing…" : "Import Card"}
              </Button>
              <Button
                variant="primary"
                size="md"
                leftIcon="Plus"
                onClick={openCreate}
                disabled={importing}
              >
                New Scenario
              </Button>
            </Stack>
          ) : undefined
        }
      />
      {contentBody}
    </Stack>
  );
}
