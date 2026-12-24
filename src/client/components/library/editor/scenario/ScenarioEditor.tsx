import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
} from "react";
import type {
  BrainstormFieldKey,
  BrainstormProposal,
} from "../../../../../engine/brainstorm";
import { sortPlaythroughTags } from "../../../../../engine/playthroughTagTaxonomy";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import type { LorebookSummary, ScenarioCard } from "../../../../../schemas";
import {
  brainstormScenario,
  createScenario,
  deleteScenarioBrainstormSession,
  exportScenario,
  getScenarioBrainstormSession,
  listLorebooks,
  onLorebooksUpdated,
  saveScenarioBrainstormDraft,
  saveScenarioBrainstormSession,
  updateScenario,
  type ProposedSectionChange,
  type ScenarioExportFormat,
} from "../../../../api";
import type { EditorStatus } from "../../../../engine/editorDrafts";
import {
  useCardBrainstorm,
  type CardBrainstormAdapter,
} from "../../../../hooks/useCharacterBrainstorm";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Stack,
  StatusMessage,
  Tabs,
  type TabItem,
} from "../../../base";
import { ConfirmModal } from "../../../common";
import { BrainstormSettingsModal } from "../character/BrainstormSettingsModal";
import { CharacterBrainstormPanel } from "../character/CharacterBrainstormPanel";
import type { OriginalDiffViewMode } from "../character/CharacterOriginalDiffTab";
import { ScenarioContentTab } from "./ScenarioContentTab";
import { ScenarioEditorHeader } from "./ScenarioEditorHeader";
import { ScenarioGreetingsTab } from "./ScenarioGreetingsTab";
import { ScenarioMetaArtTab } from "./ScenarioMetaArtTab";
import { ScenarioOriginalDiffTab } from "./ScenarioOriginalDiffTab";
import { ScenarioTagAiModal } from "./ScenarioTagAiModal";
import {
  blankScenarioForm,
  buildScenarioSyncSignature,
  estimateScenarioTokens,
  getScenarioDirtyFlags,
  hasScenarioOriginalCcv2,
  reconcileExternalScenarioForm,
  scenarioFormToUpdate,
  scenarioToForm,
  type ScenarioEditorTab,
  type ScenarioForm,
} from "./scenarioEditorForm";

export {
  blankScenarioForm,
  estimateScenarioTokens,
  hasScenarioOriginalCcv2,
  scenarioFormToUpdate,
  scenarioToForm,
  type ScenarioEditorTab,
  type ScenarioForm,
};

const WORKSPACE_BODY_STYLE = {
  "--sticky-aside-top": "calc(var(--editor-header-h, 58px) + 0.95rem)",
  "--sticky-aside-height":
    "max(240px, calc(100dvh - var(--editor-header-h, 58px) - 5.25rem))",
  "--sticky-aside-modal-height":
    "max(240px, calc(max(80dvh, min(90dvh, 680px)) - var(--editor-header-h, 58px) - 7.5rem))",
} as CSSProperties;

function TabDirtyDot({ tabId }: { tabId: string }) {
  return (
    <span
      data-testid={`scenario-tab-dirty-dot-${tabId}`}
      title="Unsaved changes on this tab"
      aria-label="Unsaved changes"
      className="inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-warning"
    />
  );
}

export type ScenarioEditorProps = {
  scenario: ScenarioCard | null;
  /** Explicitly distinguishes "New Scenario" from an editing card temporarily missing from `scenarios`. */
  isNew?: boolean;
  initialStatus?: string | null;
  allLibraryTags: string[];
  taxonomyConfig: TagTaxonomyConfig | null;
  onScenarioUpdated: (updated: ScenarioCard) => void;
  onRequestDelete: (id: string, name: string) => void;
  onSaved: (saved: ScenarioCard) => void | Promise<void>;
  onClose: () => void;
  unsavedGuardRef?: MutableRefObject<(() => boolean) | null>;
};

export function ScenarioEditor({
  scenario,
  isNew = scenario === null,
  initialStatus = null,
  allLibraryTags,
  taxonomyConfig,
  onScenarioUpdated,
  onRequestDelete,
  onSaved,
  onClose,
  unsavedGuardRef,
}: ScenarioEditorProps) {
  const editingId = scenario?.id ?? null;
  const hasOriginalCcv2 = hasScenarioOriginalCcv2(scenario);

  const [form, setForm] = useState<ScenarioForm>(() =>
    scenario ? scenarioToForm(scenario) : blankScenarioForm(),
  );
  const [initialForm, setInitialForm] = useState<ScenarioForm>(() =>
    scenario ? scenarioToForm(scenario) : blankScenarioForm(),
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<EditorStatus | null>(() =>
    initialStatus ? { text: initialStatus, isError: false } : null,
  );
  const [activeTab, setActiveTab] = useState<ScenarioEditorTab>("content");
  const [diffViewMode, setDiffViewMode] =
    useState<OriginalDiffViewMode>("diff");
  const [aiTabNotice, setAiTabNotice] = useState<{
    text: string;
    targetTab: ScenarioEditorTab;
  } | null>(null);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const [neverAskReset, setNeverAskReset] = useState(false);
  const [availableLorebooks, setAvailableLorebooks] = useState<
    LorebookSummary[]
  >([]);
  const [lorebooksLoaded, setLorebooksLoaded] = useState(false);
  const [exporting, setExporting] = useState<ScenarioExportFormat | null>(null);
  const [editTagsModalOpen, setEditTagsModalOpen] = useState(false);

  const activeTabRef = useRef<ScenarioEditorTab>(activeTab);
  activeTabRef.current = activeTab;

  useEffect(() => {
    if (!hasOriginalCcv2 && activeTab === "diff") {
      setActiveTab("content");
    }
  }, [hasOriginalCcv2, activeTab]);

  useEffect(() => {
    if (aiTabNotice && activeTab === aiTabNotice.targetTab) {
      setAiTabNotice(null);
    }
  }, [activeTab, aiTabNotice]);

  useEffect(() => {
    let cancelled = false;
    const fetchLorebooks = () => {
      void listLorebooks()
        .then((lbs) => {
          if (!cancelled) {
            setAvailableLorebooks(lbs);
            setLorebooksLoaded(true);
          }
        })
        .catch(() => {
          if (!cancelled) setLorebooksLoaded(false);
        });
    };
    fetchLorebooks();
    const unsubscribe = onLorebooksUpdated(fetchLorebooks);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const createdIdRef = useRef<string | null>(null);
  const lastSyncedSignatureRef = useRef<string>(
    buildScenarioSyncSignature(scenario),
  );
  const lastSyncedIdRef = useRef<string>(scenario?.id ?? "new");
  const initialFormRef = useRef<ScenarioForm>(initialForm);
  initialFormRef.current = initialForm;

  useEffect(() => {
    // If an existing card temporarily disappears from `scenarios` (e.g. list refresh race),
    // never silently wipe unsaved edits/tabs/status to a blank New Scenario form.
    if (!scenario && !isNew) return;

    const nextSig = buildScenarioSyncSignature(scenario);
    if (lastSyncedSignatureRef.current === nextSig) return;
    const prevId = lastSyncedIdRef.current;
    lastSyncedSignatureRef.current = nextSig;
    lastSyncedIdRef.current = scenario?.id ?? "new";

    if (scenario) {
      const next = scenarioToForm(scenario);
      if (prevId === scenario.id) {
        const prevInit = initialFormRef.current;
        setForm((prev) => reconcileExternalScenarioForm(prev, prevInit, next));
        setInitialForm(next);
      } else {
        setForm(next);
        setInitialForm(next);
        setActiveTab("content");
        setDiffViewMode("diff");
        setAiTabNotice(null);
        createdIdRef.current = null;
        if (prevId !== "new") {
          setStatus(
            initialStatus ? { text: initialStatus, isError: false } : null,
          );
        }
      }
    } else {
      const blank = blankScenarioForm();
      setForm(blank);
      setInitialForm(blank);
      setActiveTab("content");
      setDiffViewMode("diff");
      setAiTabNotice(null);
      createdIdRef.current = null;
      setStatus(null);
    }
  }, [scenario, isNew, initialStatus]);

  // ── AI Brainstorming State & Parameterized Hook ──
  const [aiBrainstormOpen, setAiBrainstormOpen] = useState(false);
  const formPaneRef = useRef<HTMLElement | null>(null);
  const brainstormPaneRef = useRef<HTMLElement | null>(null);
  const prevAiBrainstormOpenRef = useRef(aiBrainstormOpen);

  useEffect(() => {
    const wasOpen = prevAiBrainstormOpenRef.current;
    prevAiBrainstormOpenRef.current = aiBrainstormOpen;
    if (!wasOpen && aiBrainstormOpen && typeof window !== "undefined") {
      requestAnimationFrame(() => {
        const paneEl = brainstormPaneRef.current;
        const formEl = formPaneRef.current;
        if (!paneEl || !formEl) return;
        const isStacked =
          paneEl.getBoundingClientRect().top >
          formEl.getBoundingClientRect().top + 40;
        if (isStacked) {
          paneEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    }
  }, [aiBrainstormOpen]);

  const scenarioRef = useRef<ScenarioCard | null>(scenario);
  scenarioRef.current = scenario;

  const brainstormAdapter = useMemo<CardBrainstormAdapter<ScenarioForm>>(
    () => ({
      sendTurn: ({
        form: currentForm,
        chatHistory,
        userMessage,
        includeOriginalCard,
        signal,
      }) => {
        const currentScenario = scenarioRef.current;
        return brainstormScenario(
          {
            scenario: {
              name: currentForm.name,
              ...(currentForm.summary.trim()
                ? { summary: currentForm.summary.trim() }
                : {}),
              content: currentForm.content,
              creatorNotes: currentForm.creatorNotes,
              tags: currentForm.tags,
              ...(currentForm.firstMes.trim()
                ? { firstMes: currentForm.firstMes }
                : {}),
              ...(currentForm.alternateGreetings.length > 0
                ? { alternateGreetings: currentForm.alternateGreetings }
                : {}),
              ...(includeOriginalCard && currentScenario
                ? {
                    ...(currentScenario.ccv2Content
                      ? { ccv2Content: currentScenario.ccv2Content }
                      : {}),
                    ...(currentScenario.ccv2Scenario
                      ? { ccv2Scenario: currentScenario.ccv2Scenario }
                      : {}),
                    ...(currentScenario.ccv2Personality
                      ? { ccv2Personality: currentScenario.ccv2Personality }
                      : {}),
                    ...(currentScenario.ccv2MesExample
                      ? { ccv2MesExample: currentScenario.ccv2MesExample }
                      : {}),
                    ...(currentScenario.ccv2CreatorNotes
                      ? { ccv2CreatorNotes: currentScenario.ccv2CreatorNotes }
                      : {}),
                    ...(currentScenario.ccv2Tags?.length
                      ? { ccv2Tags: currentScenario.ccv2Tags }
                      : {}),
                  }
                : {}),
            },
            chatHistory,
            userMessage,
            includeOriginalCard,
            // Scenario Brainstorm hides the Character-specific "Allow sections outside
            // the current structure" toggle (`showAllowNewSections={false}`), so always
            // allow `[Section]` proposals rather than inheriting Character settings.
            allowNewSections: true,
          },
          { signal },
        );
      },
      loadSession: getScenarioBrainstormSession,
      saveSession: saveScenarioBrainstormSession,
      clearSession: deleteScenarioBrainstormSession,
      saveDraft: saveScenarioBrainstormDraft,
    }),
    [],
  );

  const sortScenarioTags = useCallback(
    (tags: string[]) => sortPlaythroughTags(tags, taxonomyConfig),
    [taxonomyConfig],
  );

  const {
    aiMessages,
    aiLoading,
    loadingStartedAt,
    aiError,
    restoredDraft,
    draftController,
    discardUnsavedDraft,
    includeOriginalCcv2,
    brainstormProviderId,
    brainstormAllowNewSections,
    brainstormConfirmReset,
    resetConfirmOpen,
    brainstormSettingsOpen,
    brainstormSettingsError,
    revertRetryTarget,
    setRevertRetryTarget,
    commitSession,
    handleCancelBrainstorm,
    handleSendBrainstormMessage,
    handleEditBrainstormMessage,
    handleRevertAndRetryBrainstorm,
    handleRegenerateBrainstorm,
    performRevertRetry,
    handleApplySection: applyBrainstormSectionRaw,
    handleApplyBrainstormField: applyBrainstormFieldRaw,
    handleApplyAllProposed: applyAllProposedRaw,
    handleRequestClearBrainstormChat,
    handleConfirmClearBrainstormChat,
    handleCancelClearBrainstormChat,
    handleOpenBrainstormSettings,
    handleCloseBrainstormSettings,
    handleToggleIncludeOriginalCard,
    handleToggleAllowNewSections,
    handleToggleBrainstormConfirmReset,
    handleBrainstormProviderChange,
  } = useCardBrainstorm({
    editingId,
    entityType: "scenario",
    form,
    setForm,
    adapter: brainstormAdapter,
    sortTags: sortScenarioTags,
  });

  useEffect(() => {
    if (resetConfirmOpen) {
      setNeverAskReset(false);
    }
  }, [resetConfirmOpen]);

  const handleApplySectionWithNotice = useCallback(
    (section: ProposedSectionChange, messageId: string) => {
      applyBrainstormSectionRaw(section, messageId);
      if (activeTabRef.current !== "content") {
        setAiTabNotice({
          text: `Updated [${section.header}] on Content`,
          targetTab: "content",
        });
      }
    },
    [applyBrainstormSectionRaw],
  );

  const handleApplyFieldWithNotice = useCallback(
    (
      field: BrainstormFieldKey,
      proposed: BrainstormProposal,
      messageId: string,
    ) => {
      applyBrainstormFieldRaw(field, proposed, messageId);
      if (field === "firstMes" || field === "alternateGreetings") {
        if (activeTabRef.current !== "greetings") {
          setAiTabNotice({
            text:
              field === "firstMes"
                ? "Updated Opening Greeting on Greetings & Lorebooks"
                : "Updated Alternate Greetings on Greetings & Lorebooks",
            targetTab: "greetings",
          });
        }
      } else if (activeTabRef.current !== "content") {
        setAiTabNotice({
          text: "Updated Scenario Content fields from AI proposal",
          targetTab: "content",
        });
      }
    },
    [applyBrainstormFieldRaw],
  );

  const handleApplyAllWithNotice = useCallback(
    (proposed: BrainstormProposal | undefined, messageId: string) => {
      applyAllProposedRaw(proposed, messageId);
      if (!proposed) return;
      const touchedGreetings =
        proposed.firstMes !== undefined ||
        Array.isArray(proposed.alternateGreetings);
      const touchedContent = Boolean(
        proposed.fullContent ||
          (proposed.sections && proposed.sections.length > 0) ||
          proposed.name ||
          proposed.summary !== undefined ||
          proposed.creatorNotes !== undefined ||
          Array.isArray(proposed.tags),
      );
      if (touchedContent && activeTabRef.current !== "content") {
        setAiTabNotice({
          text: "Updated Scenario fields from AI proposal",
          targetTab: "content",
        });
      } else if (touchedGreetings && activeTabRef.current !== "greetings") {
        setAiTabNotice({
          text: "Updated Greetings from AI proposal",
          targetTab: "greetings",
        });
      }
    },
    [applyAllProposedRaw],
  );

  const handleCloseBrainstormPanel = useCallback(() => {
    setAiBrainstormOpen(false);
  }, []);

  const { contentDirty, greetingsDirty, metaDirty, isFormDirty } = useMemo(
    () => getScenarioDirtyFlags(form, initialForm),
    [form, initialForm],
  );
  const hasUnsavedWork = isFormDirty || (!editingId && aiMessages.length > 0);
  const shouldWarnBeforeUnload = hasUnsavedWork || aiLoading;

  useEffect(() => {
    if (!shouldWarnBeforeUnload) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [shouldWarnBeforeUnload]);
  const estimatedTokens = useMemo(
    () => estimateScenarioTokens(form.content),
    [form.content],
  );

  useEffect(() => {
    if (!unsavedGuardRef) return;
    unsavedGuardRef.current = () => {
      if (hasUnsavedWork) {
        setDiscardConfirm(true);
        return true;
      }
      setEditTagsModalOpen(false);
      handleCancelBrainstorm();
      return false;
    };
    return () => {
      unsavedGuardRef.current = null;
    };
  }, [unsavedGuardRef, hasUnsavedWork, handleCancelBrainstorm]);

  function handleBackClick() {
    if (hasUnsavedWork) {
      setDiscardConfirm(true);
    } else {
      setEditTagsModalOpen(false);
      handleCancelBrainstorm();
      onClose();
    }
  }

  async function handleSave() {
    if (!form.name.trim()) return;
    setSaving(true);
    setStatus(null);
    try {
      const canonicalTags = sortPlaythroughTags(form.tags, taxonomyConfig);
      const update = scenarioFormToUpdate({ ...form, tags: canonicalTags });
      const effectiveLabel = update.name || form.name.trim();
      const effectiveTargetId = editingId ?? createdIdRef.current;
      let savedRecord: ScenarioCard;
      if (effectiveTargetId) {
        savedRecord = await updateScenario(effectiveTargetId, update);
        await commitSession(savedRecord.id);
        setStatus({
          text: `"${effectiveLabel}" saved successfully.`,
          isError: false,
        });
      } else {
        savedRecord = await createScenario({
          ...update,
          name: form.name.trim(),
        });
        createdIdRef.current = savedRecord.id;
        await commitSession(savedRecord.id);
        setStatus({
          text: `"${effectiveLabel}" created and saved successfully.`,
          isError: false,
        });
      }
      const nextForm: ScenarioForm = {
        ...form,
        name: form.name.trim(),
        summary: update.summary ?? "",
        creator: update.creator ?? "",
        cardVersion: update.cardVersion ?? "",
        alternateGreetings: update.alternateGreetings ?? [],
        linkedLorebookIds: update.linkedLorebookIds ?? [],
        tags: canonicalTags,
      };
      setForm(nextForm);
      setInitialForm(nextForm);
      await onSaved(savedRecord);
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : String(e),
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleExport(format: ScenarioExportFormat) {
    const targetId = editingId ?? createdIdRef.current;
    if (!targetId) return;
    setExporting(format);
    setStatus(null);
    try {
      const label = form.name.trim() || scenario?.name || "scenario";
      await exportScenario(targetId, label, {
        format,
        includeLorebooks: true,
      });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : String(e),
        isError: true,
      });
    } finally {
      setExporting(null);
    }
  }

  const greetingsAndLoreCount =
    (form.firstMes.trim() ? 1 : 0) +
    form.alternateGreetings.filter((g) => g.trim()).length +
    form.linkedLorebookIds.length;

  const editorTabs = useMemo<TabItem<ScenarioEditorTab>[]>(() => {
    const greetingsBadges =
      greetingsAndLoreCount > 0 || greetingsDirty ? (
        <Stack inline direction="row" align="center" gap="2xs">
          {greetingsAndLoreCount > 0 ? (
            <Badge variant="accent" size="xs" pill>
              {greetingsAndLoreCount}
            </Badge>
          ) : null}
          {greetingsDirty ? <TabDirtyDot tabId="greetings" /> : null}
        </Stack>
      ) : undefined;

    const items: TabItem<ScenarioEditorTab>[] = [
      {
        id: "content",
        label: "Content",
        icon: "FileText",
        badge: contentDirty ? <TabDirtyDot tabId="content" /> : undefined,
      },
      {
        id: "greetings",
        label: "Greetings & Lorebooks",
        icon: "Layers",
        badge: greetingsBadges,
      },
      {
        id: "meta",
        label: "Meta & Art",
        icon: "Image",
        badge: metaDirty ? <TabDirtyDot tabId="meta" /> : undefined,
      },
    ];

    if (hasOriginalCcv2) {
      items.push({
        id: "diff",
        label: "Original Diff",
        icon: "GitCompare",
      });
    }

    return items;
  }, [
    contentDirty,
    greetingsAndLoreCount,
    greetingsDirty,
    hasOriginalCcv2,
    metaDirty,
  ]);

  const editorHeaderRef = useRef<HTMLElement | null>(null);
  const workspaceBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!aiBrainstormOpen) return;
    const headerEl = editorHeaderRef.current;
    const bodyEl = workspaceBodyRef.current;
    if (!headerEl || !bodyEl) return;

    let lastWritten: number | null = null;
    const measure = (observedHeight?: number) => {
      const raw =
        observedHeight !== undefined &&
        Number.isFinite(observedHeight) &&
        observedHeight > 0
          ? observedHeight
          : headerEl.offsetHeight;
      if (!Number.isFinite(raw) || raw <= 0) return;
      const next = Math.ceil(raw);
      if (next !== lastWritten) {
        lastWritten = next;
        bodyEl.style.setProperty("--editor-header-h", `${next}px`);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const borderBox = entry?.borderBoxSize?.[0];
      const height =
        borderBox?.blockSize ??
        (headerEl.offsetHeight > 0
          ? headerEl.offsetHeight
          : entry?.contentRect?.height);
      measure(height);
    });
    observer.observe(headerEl);
    return () => observer.disconnect();
  }, [aiBrainstormOpen]);

  const shouldStackBrainstorm =
    aiBrainstormOpen && activeTab === "diff" && diffViewMode === "diff";
  const displayName = form.name.trim();
  const originalTags = scenario?.ccv2Tags ?? [];

  return (
    <>
      <Card variant="elevated" padding="none" fullWidth>
        <ScenarioEditorHeader
          ref={editorHeaderRef}
          editingId={editingId}
          displayName={displayName}
          estimatedTokens={estimatedTokens}
          isDirty={isFormDirty}
          canSave={Boolean(form.name.trim())}
          saving={saving}
          status={status}
          exporting={exporting}
          aiBrainstormOpen={aiBrainstormOpen}
          aiLoading={aiLoading}
          aiMessageCount={aiMessages.length}
          onBack={handleBackClick}
          onToggleAiBrainstorm={() => setAiBrainstormOpen((v) => !v)}
          onExport={(fmt) => void handleExport(fmt)}
          onSave={() => void handleSave()}
        />

        <Card.Body
          ref={workspaceBodyRef}
          padding="lg"
          style={WORKSPACE_BODY_STYLE}
        >
          <Stack
            data-testid="scenario-editor-workspace"
            data-stacked-layout={shouldStackBrainstorm ? "true" : "false"}
            direction={shouldStackBrainstorm ? "column" : "row"}
            align={shouldStackBrainstorm ? "stretch" : "start"}
            gap="lg"
            fullWidth
            stackBelow="md"
          >
            <Stack
              ref={formPaneRef}
              direction="column"
              align="stretch"
              gap="md"
              flex1
            >
              <Tabs<ScenarioEditorTab>
                variant="underline"
                ariaLabel="Scenario editor sections"
                activeTab={activeTab}
                onChange={setActiveTab}
                tabs={editorTabs}
              />

              {aiTabNotice ? (
                <StatusMessage
                  variant="banner"
                  tone="ok"
                  icon="Sparkles"
                  onDismiss={() => setAiTabNotice(null)}
                >
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="sm"
                    wrap
                  >
                    <span>{aiTabNotice.text}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setActiveTab(aiTabNotice.targetTab)}
                    >
                      View Tab
                    </Button>
                  </Stack>
                </StatusMessage>
              ) : null}

              {activeTab === "content" ? (
                <ScenarioContentTab
                  form={form}
                  setForm={setForm}
                  allLibraryTags={allLibraryTags}
                  taxonomyConfig={taxonomyConfig}
                  onOpenEditTagsModal={() => setEditTagsModalOpen(true)}
                />
              ) : activeTab === "greetings" ? (
                <ScenarioGreetingsTab
                  form={form}
                  setForm={setForm}
                  availableLorebooks={availableLorebooks}
                  lorebooksLoaded={lorebooksLoaded}
                />
              ) : activeTab === "meta" ? (
                <ScenarioMetaArtTab
                  editingId={editingId}
                  scenario={scenario}
                  form={form}
                  setForm={setForm}
                  saving={saving}
                  onScenarioUpdated={onScenarioUpdated}
                  onRequestDelete={onRequestDelete}
                />
              ) : hasOriginalCcv2 && scenario ? (
                <ScenarioOriginalDiffTab
                  scenario={scenario}
                  viewMode={diffViewMode}
                  onViewModeChange={setDiffViewMode}
                  currentContent={form.content}
                  currentCreatorNotes={form.creatorNotes}
                  currentTags={form.tags}
                  onRestoreOriginalTags={() =>
                    setForm((f) => ({
                      ...f,
                      tags: sortPlaythroughTags(originalTags, taxonomyConfig),
                    }))
                  }
                  taxonomyConfig={taxonomyConfig}
                />
              ) : null}
            </Stack>

            {aiBrainstormOpen ? (
              <Stack
                ref={brainstormPaneRef}
                direction="column"
                align="stretch"
                stickyAside={!shouldStackBrainstorm}
                fullWidth={shouldStackBrainstorm}
                style={
                  shouldStackBrainstorm
                    ? {
                        height: "min(560px, 65dvh)",
                        maxHeight: "min(560px, 65dvh)",
                        scrollMarginTop: "var(--sticky-aside-top)",
                      }
                    : {
                        scrollMarginTop: "var(--sticky-aside-top)",
                      }
                }
              >
                <CharacterBrainstormPanel
                  characterName={form.name}
                  entityType="scenario"
                  editingId={editingId}
                  entityLabel="Scenario"
                  taxonomy="playthrough"
                  hasOriginalCcv2={hasOriginalCcv2}
                  includeOriginalCcv2={includeOriginalCcv2}
                  taxonomyConfig={taxonomyConfig}
                  onOpenSettings={handleOpenBrainstormSettings}
                  messages={aiMessages}
                  onSendMessage={handleSendBrainstormMessage}
                  onEditMessage={handleEditBrainstormMessage}
                  onRevertAndRetry={handleRevertAndRetryBrainstorm}
                  onRegenerate={handleRegenerateBrainstorm}
                  onApplySection={handleApplySectionWithNotice}
                  onApplyField={handleApplyFieldWithNotice}
                  onApplyAll={handleApplyAllWithNotice}
                  onClearChat={handleRequestClearBrainstormChat}
                  onClose={handleCloseBrainstormPanel}
                  loading={aiLoading}
                  loadingStartedAt={loadingStartedAt}
                  restoredDraft={restoredDraft}
                  draftController={draftController}
                  error={aiError}
                  onCancel={handleCancelBrainstorm}
                />
              </Stack>
            ) : null}
          </Stack>
        </Card.Body>
      </Card>

      {editTagsModalOpen ? (
        <ScenarioTagAiModal
          entityName={form.name.trim() || "New Scenario"}
          summary={form.summary}
          content={form.content}
          creatorNotes={form.creatorNotes}
          tags={form.tags}
          originalTags={originalTags}
          allLibraryTags={allLibraryTags}
          taxonomyConfig={taxonomyConfig}
          onSaveTags={(nextTags) => {
            setForm((f) => ({ ...f, tags: nextTags }));
            setEditTagsModalOpen(false);
          }}
          onClose={() => setEditTagsModalOpen(false)}
        />
      ) : null}

      {brainstormSettingsOpen ? (
        <BrainstormSettingsModal
          hasOriginalCcv2={hasOriginalCcv2}
          includeOriginalCard={includeOriginalCcv2}
          allowNewSections={brainstormAllowNewSections}
          showAllowNewSections={false}
          entityLabel="scenario"
          confirmReset={brainstormConfirmReset}
          providerId={brainstormProviderId}
          errorMessage={brainstormSettingsError}
          onToggleIncludeOriginalCard={handleToggleIncludeOriginalCard}
          onToggleAllowNewSections={handleToggleAllowNewSections}
          onToggleConfirmReset={handleToggleBrainstormConfirmReset}
          onProviderChange={handleBrainstormProviderChange}
          onClose={handleCloseBrainstormSettings}
        />
      ) : null}

      {resetConfirmOpen ? (
        <ConfirmModal
          title="Delete Brainstorm Session?"
          confirmLabel="Delete Session"
          cancelLabel="Cancel"
          danger
          message={
            editingId ? (
              <span>
                This will <strong>permanently delete</strong> the saved
                brainstorming session for{" "}
                <strong>&quot;{displayName || "this scenario"}&quot;</strong>.
                Your scenario card edits will remain untouched.
              </span>
            ) : (
              <span>
                This will <strong>permanently clear</strong> the unsaved
                brainstorming thread for this new scenario. Your scenario card
                edits will remain untouched.
              </span>
            )
          }
          onConfirm={() => {
            const skipFuture = neverAskReset;
            setNeverAskReset(false);
            handleConfirmClearBrainstormChat(skipFuture);
          }}
          onCancel={() => {
            setNeverAskReset(false);
            handleCancelClearBrainstormChat();
          }}
        >
          <Checkbox
            id="scenario-brainstorm-reset-never-ask"
            label="Never ask again"
            checked={neverAskReset}
            onChange={(e) => setNeverAskReset(e.target.checked)}
          />
        </ConfirmModal>
      ) : null}

      {revertRetryTarget ? (
        <ConfirmModal
          title="Revert & Retry"
          message={`Go back to the question this answered and ask it again? The ${revertRetryTarget.drops} message${revertRetryTarget.drops === 1 ? "" : "s"} after it will be dropped.`}
          confirmLabel="Revert & Retry"
          onConfirm={() => {
            const target = revertRetryTarget;
            setRevertRetryTarget(null);
            if (target) performRevertRetry(target.id);
          }}
          onCancel={() => setRevertRetryTarget(null)}
        />
      ) : null}

      {discardConfirm ? (
        <ConfirmModal
          title="Discard unsaved changes?"
          confirmLabel="Discard Changes"
          cancelLabel="Keep Editing"
          danger
          onConfirm={() => {
            setDiscardConfirm(false);
            setEditTagsModalOpen(false);
            handleCancelBrainstorm();
            discardUnsavedDraft();
            onClose();
          }}
          onCancel={() => setDiscardConfirm(false)}
          message={
            !editingId && aiMessages.length > 0 ? (
              <span>
                <strong>&quot;{form.name || "New Scenario"}&quot;</strong> has
                not been saved yet, so its AI brainstorming session (
                {aiMessages.length} message
                {aiMessages.length === 1 ? "" : "s"}) cannot be kept
                {isFormDirty ? ", and your edits to the card go with it" : ""}.
              </span>
            ) : (
              <span>
                You have unsaved changes to{" "}
                <strong>&quot;{form.name || "New Scenario"}&quot;</strong>
                {aiMessages.length > 0
                  ? `, and an AI brainstorming session (${aiMessages.length} message${aiMessages.length === 1 ? "" : "s"}) which is kept`
                  : ""}
                . Your unsaved edits will be discarded.
              </span>
            )
          }
        />
      ) : null}
    </>
  );
}
