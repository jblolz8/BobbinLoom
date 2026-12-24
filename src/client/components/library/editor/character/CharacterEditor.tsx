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
  CharacterFormat,
  CharacterTemplate,
  LorebookSummary,
} from "../../../../../schemas";
import {
  copyCharacterToScenario,
  createCharacter,
  downloadCharacterCcv2Export,
  downloadCharacterExport,
  listLorebooks,
  onLorebooksUpdated,
  updateCharacter,
  type CharacterBrainstormResult,
  type CharacterTemplateUpdate,
  type Preset,
  type ProposedSectionChange,
} from "../../../../api";
import { useCharacterBrainstorm } from "../../../../hooks/useCharacterBrainstorm";
import type { BrainstormFieldKey } from "../../../../../engine/brainstorm";
import { displayTitle } from "../../../../../engine/characterCards";
import { isFormatAligned } from "../../../../../engine/characterFormat";
import {
  sortTags,
  type TagTaxonomyConfig,
} from "../../../../../engine/tagTaxonomy";
import type { EditorStatus } from "../../../../engine/editorDrafts";
import {
  Badge,
  Button,
  Card,
  CharacterAvatar,
  Checkbox,
  FormGrid,
  Stack,
  StatusMessage,
  Tabs,
  TextInput,
  type TabItem,
} from "../../../base";
import { ConfirmModal } from "../../../common";
import { BrainstormSettingsModal } from "./BrainstormSettingsModal";
import { CharacterBrainstormPanel } from "./CharacterBrainstormPanel";
import {
  CharacterEditorHeader,
  type CharacterExportFormatKey,
} from "./CharacterEditorHeader";
import { CharacterInteropTab } from "./CharacterInteropTab";
import { CharacterMetaArtTab } from "./CharacterMetaArtTab";
import {
  CharacterOriginalDiffTab,
  type OriginalDiffViewMode,
} from "./CharacterOriginalDiffTab";
import { CharacterSheetTab } from "./CharacterSheetTab";
import { CharacterTagAiModal } from "./CharacterTagAiModal";
import {
  blankCharacterForm,
  buildTemplateSyncSignature,
  characterFormToUpdate,
  getCharacterDirtyFlags,
  reconcileExternalTemplateForm,
  templateToCharacterForm,
  type CharacterEditorTab,
  type CharacterForm,
} from "./characterEditorForm";

export {
  blankCharacterForm,
  characterFormToUpdate,
  templateToCharacterForm,
  type CharacterEditorTab,
  type CharacterForm,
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
      data-testid={`tab-dirty-dot-${tabId}`}
      title="Unsaved changes on this tab"
      aria-label="Unsaved changes"
      style={{
        width: 6,
        height: 6,
        borderRadius: "50%",
        background: "var(--status-warning, #f59e0b)",
        display: "inline-block",
        flexShrink: 0,
      }}
    />
  );
}

export type CharacterEditorProps = {
  /** Existing character template to edit, or `null` when creating a new character. */
  template: CharacterTemplate | null;
  /** Optional initial status banner message (e.g. after duplicating a card as a variant). */
  initialStatus?: string | null;
  allLibraryTags: string[];
  taxonomyConfig: TagTaxonomyConfig | null;
  presetOptions: Preset[];
  targetFormatId: string | null;
  onTargetFormatChange: (formatId: string) => void;
  targetFormat: CharacterFormat;
  convertLoading: boolean;
  onRequestConvert: (template: CharacterTemplate) => void;
  onRequestReformat: (currentContent: string) => void;
  onRequestDelete: (id: string, name: string) => void;
  onTemplateUpdated: (updated: CharacterTemplate) => void;
  onSaved: (savedId: string) => Promise<void>;
  onClose: () => void;
  /** Optional ref populated with a guard callback for parent dialog close actions; returns `true` when unsaved-work confirmation intercepted the close. */
  unsavedGuardRef?: MutableRefObject<(() => boolean) | null>;
};

export function CharacterEditor({
  template,
  initialStatus = null,
  allLibraryTags,
  taxonomyConfig,
  presetOptions,
  targetFormatId,
  onTargetFormatChange,
  targetFormat,
  convertLoading,
  onRequestConvert,
  onRequestReformat,
  onRequestDelete,
  onTemplateUpdated,
  onSaved,
  onClose,
  unsavedGuardRef,
}: CharacterEditorProps) {
  const editingId = template?.id ?? null;
  const editingIsCcv2 = template?.format === "ccv2";
  const isConverted =
    editingId !== null && Boolean(template?.ccv2Content) && !editingIsCcv2;

  const [form, setForm] = useState<CharacterForm>(() =>
    template ? templateToCharacterForm(template) : blankCharacterForm(),
  );
  const [initialForm, setInitialForm] = useState<CharacterForm>(() =>
    template ? templateToCharacterForm(template) : blankCharacterForm(),
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<EditorStatus | null>(() =>
    initialStatus ? { text: initialStatus, isError: false } : null,
  );
  const [activeTab, setActiveTab] = useState<CharacterEditorTab>("sheet");
  const [diffViewMode, setDiffViewMode] =
    useState<OriginalDiffViewMode>("diff");
  const [aiTabNotice, setAiTabNotice] = useState<string | null>(null);
  const [discardConfirm, setDiscardConfirm] = useState<boolean>(false);
  const [neverAskReset, setNeverAskReset] = useState<boolean>(false);
  const [availableLorebooks, setAvailableLorebooks] = useState<
    LorebookSummary[]
  >([]);
  const [exporting, setExporting] = useState<CharacterExportFormatKey | null>(
    null,
  );
  const [copyingToScenarios, setCopyingToScenarios] = useState(false);

  const activeTabRef = useRef<CharacterEditorTab>(activeTab);
  activeTabRef.current = activeTab;

  useEffect(() => {
    if (!isConverted && activeTab === "diff") {
      setActiveTab("sheet");
    }
  }, [isConverted, activeTab]);

  useEffect(() => {
    if (activeTab === "sheet" && aiTabNotice) {
      setAiTabNotice(null);
    }
  }, [activeTab, aiTabNotice]);

  useEffect(() => {
    let cancelled = false;
    const fetchLorebooks = () => {
      void listLorebooks()
        .then((lbs) => {
          if (!cancelled) setAvailableLorebooks(lbs);
        })
        .catch(() => {
          /* ignore transient lorebook list errors */
        });
    };
    fetchLorebooks();
    const unsubscribe = onLorebooksUpdated(fetchLorebooks);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  /** Captures a newly created ID before `commitSession`/`onSaved` finishes so a
   *  retry after a secondary error updates the existing card instead of minting
   *  a duplicate stub (`BUG-062`). */
  const createdIdRef = useRef<string | null>(null);

  // Sync form when an external conversion or reformat updates the same character template.
  // Preserves any unrelated dirty draft fields (`form[k] !== initialForm[k]`) when updating content.
  const lastSyncedSignatureRef = useRef<string>(
    buildTemplateSyncSignature(template),
  );
  const lastSyncedIdRef = useRef<string>(template?.id ?? "new");
  const initialFormRef = useRef<CharacterForm>(initialForm);
  initialFormRef.current = initialForm;

  useEffect(() => {
    const nextSig = buildTemplateSyncSignature(template);
    if (lastSyncedSignatureRef.current === nextSig) return;
    const prevId = lastSyncedIdRef.current;
    lastSyncedSignatureRef.current = nextSig;
    lastSyncedIdRef.current = template?.id ?? "new";

    if (template) {
      const next = templateToCharacterForm(template);
      if (prevId === template.id) {
        const prevInit = initialFormRef.current;
        setForm((prev) => reconcileExternalTemplateForm(prev, prevInit, next));
        setInitialForm(next);
      } else {
        setForm(next);
        setInitialForm(next);
        setActiveTab("sheet");
        setDiffViewMode("diff");
        setAiTabNotice(null);
        createdIdRef.current = null;
        // Preserve the post-create confirmation banner when transitioning
        // directly from `"new"` -> `savedId` (`BUG-062`).
        if (prevId !== "new") {
          setStatus(
            initialStatus ? { text: initialStatus, isError: false } : null,
          );
        }
      }
    } else {
      const blank = blankCharacterForm();
      setForm(blank);
      setInitialForm(blank);
      setActiveTab("sheet");
      setDiffViewMode("diff");
      setAiTabNotice(null);
      createdIdRef.current = null;
      setStatus(null);
    }
  }, [template, initialStatus]);

  // ── AI Brainstorming State & Lifecycle ──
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
        // Detect actual stacked flex layout directly (works identically in page & modal containers).
        const isStacked =
          paneEl.getBoundingClientRect().top >
          formEl.getBoundingClientRect().top + 40;
        if (isStacked) {
          paneEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    }
  }, [aiBrainstormOpen]);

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
  } = useCharacterBrainstorm({
    editingId,
    template,
    form,
    setForm,
    targetFormat,
    taxonomyConfig,
  });

  // Always start the "Never ask again" checkbox unchecked whenever the Reset modal opens.
  useEffect(() => {
    if (resetConfirmOpen) {
      setNeverAskReset(false);
    }
  }, [resetConfirmOpen]);

  const handleApplySectionWithNotice = useCallback(
    (section: ProposedSectionChange, messageId: string) => {
      applyBrainstormSectionRaw(section, messageId);
      if (activeTabRef.current !== "sheet") {
        setAiTabNotice(`Updated [${section.header}] on Sheet`);
      }
    },
    [applyBrainstormSectionRaw],
  );

  const handleApplyFieldWithNotice = useCallback(
    (
      field: BrainstormFieldKey,
      proposed: NonNullable<CharacterBrainstormResult["proposedChanges"]>,
      messageId: string,
    ) => {
      applyBrainstormFieldRaw(field, proposed, messageId);
      if (activeTabRef.current !== "sheet") {
        if (field === "creatorNotes") {
          setAiTabNotice("Updated Creator's Notes on Sheet");
        } else if (field === "tags") {
          setAiTabNotice("Updated Tags on Sheet");
        } else if (field === "fullContent") {
          setAiTabNotice("Updated Content on Sheet");
        }
      }
    },
    [applyBrainstormFieldRaw],
  );

  const handleApplyAllWithNotice = useCallback(
    (
      proposed: CharacterBrainstormResult["proposedChanges"],
      messageId: string,
    ) => {
      applyAllProposedRaw(proposed, messageId);
      if (
        proposed &&
        activeTabRef.current !== "sheet" &&
        (proposed.fullContent ||
          (proposed.sections && proposed.sections.length > 0) ||
          proposed.creatorNotes !== undefined ||
          Array.isArray(proposed.tags))
      ) {
        setAiTabNotice("Updated Sheet fields from AI proposal");
      }
    },
    [applyAllProposedRaw],
  );

  const handleCloseBrainstormPanel = useCallback(() => {
    setAiBrainstormOpen(false);
  }, []);

  // ── Edit Tags Modal State ──
  const [editTagsModalOpen, setEditTagsModalOpen] = useState(false);

  // ── Per-Tab & Global Dirty Tracking ──
  const { sheetDirty, interopDirty, metaDirty, isFormDirty } = useMemo(
    () => getCharacterDirtyFlags(form, initialForm),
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

  const formatAligned = useMemo(
    () =>
      !editingId || editingIsCcv2
        ? true
        : isFormatAligned(form.content, targetFormat),
    [editingId, editingIsCcv2, form.content, targetFormat],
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
      const canonicalTags = sortTags(form.tags, taxonomyConfig);
      const update = characterFormToUpdate({ ...form, tags: canonicalTags });
      const effectiveLabel = update.title || form.name.trim();
      const effectiveTargetId = editingId ?? createdIdRef.current;
      let savedId: string;
      if (effectiveTargetId) {
        await updateCharacter(
          effectiveTargetId,
          editingIsCcv2
            ? {
                name: update.name,
                title: update.title,
                creator: update.creator,
                cardVersion: update.cardVersion,
              }
            : update,
        );
        savedId = effectiveTargetId;
        await commitSession(savedId);
        setStatus({
          text: `"${effectiveLabel}" saved successfully.`,
          isError: false,
        });
      } else {
        const created = await createCharacter(form.name.trim(), {
          title: update.title,
          creator: update.creator,
          cardVersion: update.cardVersion,
          content: form.content,
          creatorNotes: form.creatorNotes,
          personality: update.personality,
          mesExample: update.mesExample,
          firstMes: update.firstMes,
          alternateGreetings: update.alternateGreetings,
          linkedLorebookIds: update.linkedLorebookIds,
          tags: canonicalTags,
        });
        createdIdRef.current = created.id;
        savedId = created.id;
        // Await brainstorm session commit BEFORE onSaved updates editingId, avoiding GET/PUT wipe race.
        await commitSession(created.id);
        setStatus({
          text: `"${effectiveLabel}" created and saved successfully.`,
          isError: false,
        });
      }
      const nextForm = {
        ...form,
        title: update.title ?? "",
        creator: update.creator ?? "",
        cardVersion: update.cardVersion ?? "",
        alternateGreetings: update.alternateGreetings ?? [],
        linkedLorebookIds: update.linkedLorebookIds ?? [],
        tags: canonicalTags,
      };
      await onSaved(savedId);
      setForm(nextForm);
      setInitialForm(nextForm);
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : String(e),
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyToScenarios() {
    const targetId = editingId ?? createdIdRef.current;
    if (!targetId || copyingToScenarios) return;
    setCopyingToScenarios(true);
    setStatus(null);
    try {
      const res = await copyCharacterToScenario(targetId);
      setStatus({
        text: `Copied "${res.record.name}" to Scenarios.`,
        isError: false,
      });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : String(e),
        isError: true,
      });
    } finally {
      setCopyingToScenarios(false);
    }
  }

  async function handleExportNative(format: "webp" | "png" | "json") {
    const targetId = editingId ?? createdIdRef.current;
    if (!targetId) return;
    setExporting(format);
    setStatus(null);
    try {
      const label =
        form.title.trim() ||
        form.name.trim() ||
        (template ? displayTitle(template) : "character");
      await downloadCharacterExport(targetId, label, { format });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : String(e),
        isError: true,
      });
    } finally {
      setExporting(null);
    }
  }

  async function handleExportCcv2(format: "png" | "json") {
    const targetId = editingId ?? createdIdRef.current;
    if (!targetId) return;
    setExporting(format === "png" ? "ccv2-png" : "ccv2-json");
    setStatus(null);
    try {
      const label =
        form.title.trim() ||
        form.name.trim() ||
        (template ? displayTitle(template) : "character");
      await downloadCharacterCcv2Export(targetId, label, {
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

  const interopFieldCount =
    (form.personality.trim() ? 1 : 0) +
    (form.mesExample.trim() ? 1 : 0) +
    (form.firstMes.trim() ? 1 : 0) +
    form.alternateGreetings.filter((g) => g.trim()).length +
    form.linkedLorebookIds.length;

  const originalCreatorNotes =
    template?.ccv2CreatorNotes ?? template?.creatorNotes ?? "";
  const originalTags =
    template?.ccv2Tags ??
    (template?.format === "ccv2" ? (template.tags ?? []) : []) ??
    [];

  const editorTabs = useMemo<TabItem<CharacterEditorTab>[]>(() => {
    const interopBadges =
      interopFieldCount > 0 || editingIsCcv2 || interopDirty ? (
        <Stack inline direction="row" align="center" gap="2xs">
          {interopFieldCount > 0 ? (
            <Badge variant="accent" size="xs" pill>
              {interopFieldCount}
            </Badge>
          ) : null}
          {editingIsCcv2 ? (
            <Badge variant="outline" size="xs" pill>
              Read-only
            </Badge>
          ) : null}
          {interopDirty ? <TabDirtyDot tabId="interop" /> : null}
        </Stack>
      ) : undefined;

    const items: TabItem<CharacterEditorTab>[] = [
      {
        id: "sheet",
        label: "Sheet",
        icon: "FileText",
        badge: sheetDirty ? <TabDirtyDot tabId="sheet" /> : undefined,
      },
      {
        id: "interop",
        label: "Greetings & Interop",
        icon: "Layers",
        badge: interopBadges,
      },
      {
        id: "meta",
        label: "Meta & Art",
        icon: "Image",
        badge: metaDirty ? <TabDirtyDot tabId="meta" /> : undefined,
      },
    ];

    if (isConverted) {
      items.push({
        id: "diff",
        label: "Original Diff",
        icon: "GitCompare",
      });
    }

    return items;
  }, [
    editingIsCcv2,
    interopDirty,
    interopFieldCount,
    isConverted,
    metaDirty,
    sheetDirty,
  ]);

  // Track sticky header height directly into `--editor-header-h` on the Card.Body DOM node
  // while AI Brainstorm is open (zero React re-renders; keeps both side-by-side sticky offsets
  // and stacked `scrollMarginTop` clearance accurate when the header wraps).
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

  // Stack form & brainstorm panes vertically when Side-by-side Diff is open alongside AI Brainstorm
  // so 3 prose columns never get crushed horizontally.
  const shouldStackBrainstorm =
    aiBrainstormOpen && activeTab === "diff" && diffViewMode === "diff";

  const displayName = form.title.trim() || form.name.trim();

  return (
    <>
      <Card variant="elevated" padding="none" fullWidth>
        <CharacterEditorHeader
          ref={editorHeaderRef}
          editingId={editingId}
          editingIsCcv2={editingIsCcv2}
          template={template}
          displayName={displayName}
          isDirty={isFormDirty}
          canSave={Boolean(form.name.trim())}
          saving={saving}
          status={status}
          convertLoading={convertLoading}
          exporting={exporting}
          copyingToScenarios={copyingToScenarios}
          aiBrainstormOpen={aiBrainstormOpen}
          aiLoading={aiLoading}
          aiMessageCount={aiMessages.length}
          onBack={handleBackClick}
          onToggleAiBrainstorm={() => setAiBrainstormOpen((v) => !v)}
          onRequestConvert={onRequestConvert}
          onCopyToScenarios={() => void handleCopyToScenarios()}
          onExportNative={(fmt) => void handleExportNative(fmt)}
          onExportCcv2={(fmt) => void handleExportCcv2(fmt)}
          onSave={() => void handleSave()}
        />

        <Card.Body
          ref={workspaceBodyRef}
          padding="lg"
          style={WORKSPACE_BODY_STYLE}
        >
          <Stack
            data-testid="character-editor-workspace"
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
            {/* Pinned Identity Strip */}
            <Stack
              direction="row"
              align="start"
              gap="sm"
              fullWidth
              stackBelow="sm"
            >
              <div style={{ paddingTop: "1.35rem", flexShrink: 0 }}>
                <CharacterAvatar
                  template={template ?? undefined}
                  variant="custom"
                  size={44}
                  alt={form.name || "Character"}
                />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <FormGrid cols={2} gap="sm">
                  <TextInput
                    label="Character Name (In-Story / AI)"
                    value={form.name}
                    placeholder="e.g. Miku"
                    helperText="The name used inside stories and seen by the AI."
                    onChange={(e) =>
                      setForm((f) => ({ ...f, name: e.target.value }))
                    }
                  />
                  <TextInput
                    label="Card Title / Variant (Optional)"
                    value={form.title}
                    placeholder={
                      form.name.trim()
                        ? `e.g. ${form.name.trim()} — Anthro Fox`
                        : "e.g. Miku — Anthro Fox"
                    }
                    helperText="Displayed in the library only (hidden from the AI). Defaults to Character Name if blank."
                    onChange={(e) =>
                      setForm((f) => ({ ...f, title: e.target.value }))
                    }
                    rightElement={
                      !form.title.trim() && form.name.trim() ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          aria-label="Copy Name"
                          onClick={() =>
                            setForm((f) => ({ ...f, title: f.name.trim() }))
                          }
                          title="Copy current Character Name into Card Title so you can shorten the in-story Character Name"
                        >
                          Copy Name
                        </Button>
                      ) : undefined
                    }
                  />
                </FormGrid>
              </div>
            </Stack>

            {/* Single Peer Tabs Bar */}
            <Tabs<CharacterEditorTab>
              variant="underline"
              ariaLabel="Character editor sections"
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
                  <span>{aiTabNotice}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setActiveTab("sheet")}
                  >
                    View Sheet
                  </Button>
                </Stack>
              </StatusMessage>
            ) : null}

            {activeTab === "sheet" ? (
              <CharacterSheetTab
                editingId={editingId}
                editingIsCcv2={editingIsCcv2}
                form={form}
                setForm={setForm}
                allLibraryTags={allLibraryTags}
                taxonomyConfig={taxonomyConfig}
                presetOptions={presetOptions}
                targetFormatId={targetFormatId}
                onTargetFormatChange={onTargetFormatChange}
                targetFormat={targetFormat}
                formatAligned={formatAligned}
                convertLoading={convertLoading}
                onRequestReformat={onRequestReformat}
                onOpenEditTagsModal={() => setEditTagsModalOpen(true)}
              />
            ) : activeTab === "interop" ? (
              <CharacterInteropTab
                editingIsCcv2={editingIsCcv2}
                form={form}
                setForm={setForm}
                availableLorebooks={availableLorebooks}
              />
            ) : activeTab === "meta" ? (
              <CharacterMetaArtTab
                editingId={editingId}
                template={template}
                form={form}
                setForm={setForm}
                saving={saving}
                onTemplateUpdated={onTemplateUpdated}
                onRequestDelete={onRequestDelete}
              />
            ) : isConverted ? (
              <CharacterOriginalDiffTab
                viewMode={diffViewMode}
                onViewModeChange={setDiffViewMode}
                originalCreatorNotes={originalCreatorNotes}
                currentCreatorNotes={form.creatorNotes}
                originalTags={originalTags}
                currentTags={form.tags}
                originalContent={template?.ccv2Content ?? ""}
                currentContent={form.content}
                onRestoreOriginalTags={() =>
                  setForm((f) => ({
                    ...f,
                    tags: [...originalTags],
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
                entityType="character"
                editingId={editingId}
                hasOriginalCcv2={Boolean(template?.ccv2Content)}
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

      {/* Edit Tags & AI Tag Suggestion Modal */}
      {editTagsModalOpen ? (
        <CharacterTagAiModal
          entityName={form.title.trim() || form.name.trim() || "New Character"}
          content={form.content}
          creatorNotes={form.creatorNotes}
          tags={form.tags}
          ccv2Content={template?.ccv2Content}
          ccv2CreatorNotes={template?.ccv2CreatorNotes}
          scenario={template?.scenario}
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

      {/* Brainstorm Settings Modal */}
      {brainstormSettingsOpen ? (
        <BrainstormSettingsModal
          hasOriginalCcv2={Boolean(template?.ccv2Content)}
          includeOriginalCard={includeOriginalCcv2}
          allowNewSections={brainstormAllowNewSections}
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

      {/* Brainstorm Reset Confirmation Modal */}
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
                <strong>&quot;{displayName || "this character"}&quot;</strong>.
                Your character sheet edits will remain untouched.
              </span>
            ) : (
              <span>
                This will <strong>permanently clear</strong> the unsaved
                brainstorming thread for this new character. Your character
                sheet edits will remain untouched.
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
            id="brainstorm-reset-never-ask"
            label="Never ask again"
            checked={neverAskReset}
            onChange={(e) => setNeverAskReset(e.target.checked)}
          />
        </ConfirmModal>
      ) : null}

      {/* Revert & Retry Confirmation Modal */}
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

      {/* Discard Unsaved Changes Confirmation Modal */}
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
                <strong>&quot;{form.name || "New Character"}&quot;</strong> has
                not been saved yet, so its AI brainstorming session (
                {aiMessages.length} message
                {aiMessages.length === 1 ? "" : "s"}) cannot be kept
                {isFormDirty ? ", and your edits to the sheet go with it" : ""}.
              </span>
            ) : (
              <span>
                You have unsaved changes to{" "}
                <strong>&quot;{form.name || "New Character"}&quot;</strong>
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
