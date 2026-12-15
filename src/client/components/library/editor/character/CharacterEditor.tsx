import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import type {
  CharacterFormat,
  CharacterTemplate,
  LorebookSummary,
} from "../../../../../schemas";
import {
  createCharacter,
  deleteCharacterProfileAvatar,
  downloadCharacterCcv2Export,
  getCharacterAvatarUrl,
  listLorebooks,
  onLorebooksUpdated,
  restoreOriginalCharacterAvatar,
  suggestCharacterTags,
  updateCharacter,
  uploadCharacterAvatar,
  type CharacterTemplateUpdate,
  type Preset,
} from "../../../../api";
import { useCharacterBrainstorm } from "../../../../hooks/useCharacterBrainstorm";
import { displayTitle } from "../../../../../engine/characterCards";
import { isFormatAligned } from "../../../../../engine/characterFormat";
import { CHARACTER_SHEET_EXAMPLE } from "../../../../../engine/characterSections";
import {
  sortTags,
  type TagTaxonomyConfig,
} from "../../../../../engine/tagTaxonomy";
import type { EditorStatus } from "../../../../engine/editorDrafts";
import {
  Accordion,
  Badge,
  Button,
  Card,
  FormGrid,
  Header,
  Icon,
  IconButton,
  Separator,
  SimpleSelect,
  Stack,
  Tabs,
  TagChip,
  TagInput,
  Text,
  TextArea,
  TextInput,
  Tooltip,
} from "../../../base";
import {
  CharacterPortraitDrawer,
  ConfirmModal,
  EditTagsModal,
  TwoPaneDiff,
  type EditTagsAiContextOption,
} from "../../../common";
import { BrainstormSettingsModal } from "./BrainstormSettingsModal";
import { CharacterBrainstormPanel } from "./CharacterBrainstormPanel";

export type CharacterForm = {
  name: string;
  title: string;
  creator: string;
  cardVersion: string;
  creatorNotes: string;
  tags: string[];
  content: string;
  personality: string;
  mesExample: string;
  firstMes: string;
  alternateGreetings: string[];
  linkedLorebookIds: string[];
};

export function blankCharacterForm(): CharacterForm {
  return {
    name: "",
    title: "",
    creator: "",
    cardVersion: "",
    creatorNotes: "",
    tags: [],
    content: "",
    personality: "",
    mesExample: "",
    firstMes: "",
    alternateGreetings: [],
    linkedLorebookIds: [],
  };
}

export function templateToCharacterForm(t: CharacterTemplate): CharacterForm {
  const distinctTitle =
    t.title && t.title.trim().toLowerCase() !== t.name.trim().toLowerCase()
      ? t.title.trim()
      : "";
  return {
    name: t.name,
    title: distinctTitle,
    creator: t.creator ?? "",
    cardVersion: t.cardVersion ?? "",
    creatorNotes: t.creatorNotes ?? "",
    tags: t.tags ?? [],
    content: t.content,
    personality: t.personality ?? "",
    mesExample: t.mesExample ?? "",
    firstMes: t.firstMes ?? "",
    alternateGreetings: [...(t.alternateGreetings ?? [])],
    linkedLorebookIds: [...(t.linkedLorebookIds ?? [])],
  };
}

function buildTemplateSyncSignature(t: CharacterTemplate | null): string {
  return t
    ? JSON.stringify([
        t.id,
        t.version,
        t.format ?? "",
        t.content,
        t.creator ?? "",
        t.cardVersion ?? "",
        t.updatedAt ?? "",
        t.personality ?? "",
        t.mesExample ?? "",
        t.firstMes ?? "",
        t.alternateGreetings ?? [],
        t.linkedLorebookIds ?? [],
      ])
    : "new";
}

export function characterFormToUpdate(
  form: CharacterForm,
): CharacterTemplateUpdate {
  const trimmedTitle = form.title.trim();
  const trimmedName = form.name.trim();
  return {
    name: form.name,
    title:
      trimmedTitle && trimmedTitle.toLowerCase() !== trimmedName.toLowerCase()
        ? trimmedTitle
        : "",
    creator: form.creator.trim(),
    cardVersion: form.cardVersion.trim(),
    creatorNotes: form.creatorNotes,
    tags: form.tags,
    content: form.content,
    personality: form.personality,
    mesExample: form.mesExample,
    firstMes: form.firstMes,
    alternateGreetings: form.alternateGreetings
      .map((g) => g.trim())
      .filter(Boolean),
    linkedLorebookIds: Array.from(
      new Set(form.linkedLorebookIds.map((id) => id.trim()).filter(Boolean)),
    ),
  };
}

/** Side-by-side tag diff viewer for the "Both" tab with restore button, built on base primitives */
function TagDiffViewer({
  originalTags,
  currentTags,
  onRestore,
  taxonomyConfig,
}: {
  originalTags: string[];
  currentTags: string[];
  onRestore: () => void;
  taxonomyConfig?: TagTaxonomyConfig | null;
}) {
  const normOriginal = useMemo(
    () => originalTags.map((t) => t.toLowerCase()),
    [originalTags],
  );
  const normCurrent = useMemo(
    () => currentTags.map((t) => t.toLowerCase()),
    [currentTags],
  );

  const added = normCurrent.filter((t) => !normOriginal.includes(t));
  const removed = normOriginal.filter((t) => !normCurrent.includes(t));

  return (
    <Stack direction="column" gap="xs" fullWidth>
      <Stack
        direction="row"
        justify="between"
        align="center"
        gap="sm"
        fullWidth
      >
        <Text as="span" size="xs" weight="semibold" tone="secondary">
          Tags Comparison
        </Text>
        {originalTags.length > 0 ? (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon="RotateCcw"
            onClick={onRestore}
            title="Restore original CCv2 tags"
          >
            Restore Original Tags
          </Button>
        ) : null}
      </Stack>

      <FormGrid cols={2} gap="sm">
        <Card variant="panel" padding="sm">
          <Stack direction="column" gap="xs">
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              Original CCv2 Tags ({originalTags.length})
            </Text>
            <Stack direction="row" gap="2xs" wrap align="center">
              {originalTags.length === 0 ? (
                <Text as="span" size="xs" tone="muted" italic>
                  (no original tags)
                </Text>
              ) : (
                originalTags.map((tag) => {
                  const isRemoved = removed.includes(tag.toLowerCase());
                  return (
                    <span
                      key={tag}
                      style={
                        isRemoved
                          ? { opacity: 0.5, textDecoration: "line-through" }
                          : undefined
                      }
                    >
                      <TagChip tag={tag} userConfig={taxonomyConfig} size="sm" />
                    </span>
                  );
                })
              )}
            </Stack>
          </Stack>
        </Card>

        <Card variant="panel" padding="sm">
          <Stack direction="column" gap="xs">
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              BL Format Tags ({currentTags.length})
            </Text>
            <Stack direction="row" gap="2xs" wrap align="center">
              {currentTags.length === 0 ? (
                <Text as="span" size="xs" tone="muted" italic>
                  (none)
                </Text>
              ) : (
                currentTags.map((tag) => {
                  const isAdded = added.includes(tag.toLowerCase());
                  return (
                    <span
                      key={tag}
                      style={
                        isAdded
                          ? {
                              filter:
                                "drop-shadow(0 0 4px rgba(74, 222, 128, 0.35))",
                            }
                          : undefined
                      }
                    >
                      <TagChip tag={tag} userConfig={taxonomyConfig} size="sm" />
                    </span>
                  );
                })
              )}
            </Stack>
          </Stack>
        </Card>
      </FormGrid>
    </Stack>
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
  const [viewTab, setViewTab] = useState<"bl" | "original" | "both">("bl");
  const [discardConfirm, setDiscardConfirm] = useState<boolean>(false);
  const [availableLorebooks, setAvailableLorebooks] = useState<
    LorebookSummary[]
  >([]);
  const [ccv2Exporting, setCcv2Exporting] = useState<"png" | "json" | null>(
    null,
  );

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
        // Same character externally updated (e.g. reformat/convert): adopt new content/format
        // while preserving any unrelated dirty draft edits.
        const prevInit = initialFormRef.current;
        setForm((prev) => ({
          name: prev.name !== prevInit.name ? prev.name : next.name,
          title: prev.title !== prevInit.title ? prev.title : next.title,
          creator: prev.creator !== prevInit.creator ? prev.creator : next.creator,
          cardVersion:
            prev.cardVersion !== prevInit.cardVersion
              ? prev.cardVersion
              : next.cardVersion,
          creatorNotes:
            prev.creatorNotes !== prevInit.creatorNotes
              ? prev.creatorNotes
              : next.creatorNotes,
          content: next.content,
          tags:
            prev.tags.length !== prevInit.tags.length ||
            prev.tags.some((t, i) => t !== prevInit.tags[i])
              ? prev.tags
              : next.tags,
          personality:
            prev.personality !== prevInit.personality
              ? prev.personality
              : next.personality,
          mesExample:
            prev.mesExample !== prevInit.mesExample
              ? prev.mesExample
              : next.mesExample,
          firstMes:
            prev.firstMes !== prevInit.firstMes ? prev.firstMes : next.firstMes,
          alternateGreetings:
            prev.alternateGreetings.length !==
              prevInit.alternateGreetings.length ||
            prev.alternateGreetings.some(
              (g, i) => g !== prevInit.alternateGreetings[i],
            )
              ? prev.alternateGreetings
              : next.alternateGreetings,
          linkedLorebookIds:
            prev.linkedLorebookIds.length !==
              prevInit.linkedLorebookIds.length ||
            prev.linkedLorebookIds.some(
              (id, i) => id !== prevInit.linkedLorebookIds[i],
            )
              ? prev.linkedLorebookIds
              : next.linkedLorebookIds,
        }));
        setInitialForm(next);
        setViewTab("bl");
      } else {
        setForm(next);
        setInitialForm(next);
        setViewTab("bl");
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
      setViewTab("bl");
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
    includeOriginalCcv2,
    brainstormProviderId,
    brainstormAllowNewSections,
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
    handleApplySection,
    handleApplyBrainstormField,
    handleApplyAllProposed,
    handleClearBrainstormChat,
    handleOpenBrainstormSettings,
    handleCloseBrainstormSettings,
    handleToggleIncludeOriginalCard,
    handleToggleAllowNewSections,
    handleBrainstormProviderChange,
  } = useCharacterBrainstorm({
    editingId,
    template,
    form,
    setForm,
    targetFormat,
    taxonomyConfig,
  });

  const handleCloseBrainstormPanel = useCallback(() => {
    setAiBrainstormOpen(false);
  }, []);

  // ── Edit Tags Modal State ──
  const [editTagsModalOpen, setEditTagsModalOpen] = useState(false);

  const isFormDirty = useMemo(() => {
    if (form.name !== initialForm.name) return true;
    if (form.title !== initialForm.title) return true;
    if (form.creator !== initialForm.creator) return true;
    if (form.cardVersion !== initialForm.cardVersion) return true;
    if (form.creatorNotes !== initialForm.creatorNotes) return true;
    if (form.content !== initialForm.content) return true;
    if (form.personality !== initialForm.personality) return true;
    if (form.mesExample !== initialForm.mesExample) return true;
    if (form.firstMes !== initialForm.firstMes) return true;
    if (form.tags.length !== initialForm.tags.length) return true;
    for (let i = 0; i < form.tags.length; i++) {
      if (form.tags[i] !== initialForm.tags[i]) return true;
    }
    if (
      form.alternateGreetings.length !== initialForm.alternateGreetings.length
    ) {
      return true;
    }
    for (let i = 0; i < form.alternateGreetings.length; i++) {
      if (form.alternateGreetings[i] !== initialForm.alternateGreetings[i]) {
        return true;
      }
    }
    if (
      form.linkedLorebookIds.length !== initialForm.linkedLorebookIds.length
    ) {
      return true;
    }
    for (let i = 0; i < form.linkedLorebookIds.length; i++) {
      if (form.linkedLorebookIds[i] !== initialForm.linkedLorebookIds[i]) {
        return true;
      }
    }
    return false;
  }, [form, initialForm]);

  const hasUnsavedWork = isFormDirty || (!editingId && aiMessages.length > 0);

  const formatAligned = useMemo(
    () => isFormatAligned(form.content, targetFormat),
    [form.content, targetFormat],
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

  function handleCancelClick() {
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

  async function handleExportCcv2(format: "png" | "json") {
    const targetId = editingId ?? createdIdRef.current;
    if (!targetId) return;
    setCcv2Exporting(format);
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
      setCcv2Exporting(null);
    }
  }

  const interopFieldCount =
    (form.personality.trim() ? 1 : 0) +
    (form.mesExample.trim() ? 1 : 0) +
    (form.firstMes.trim() ? 1 : 0) +
    form.alternateGreetings.filter((g) => g.trim()).length +
    form.linkedLorebookIds.length;

  const unlinkableLorebooks = useMemo(
    () =>
      availableLorebooks.filter(
        (lb) => !form.linkedLorebookIds.includes(lb.id),
      ),
    [availableLorebooks, form.linkedLorebookIds],
  );

  const hasOriginalCcv2 = template?.cardRef?.kind === "png";
  const updatedAt = template?.avatarUpdatedAt;
  const isConverted =
    editingId !== null && Boolean(template?.ccv2Content) && !editingIsCcv2;
  const originalCreatorNotes =
    template?.ccv2CreatorNotes ?? template?.creatorNotes ?? "";
  const originalTags =
    template?.ccv2Tags ??
    (template?.format === "ccv2" ? (template.tags ?? []) : []) ??
    [];

  const aiTagsButton = !editingIsCcv2 ? (
    <Button
      type="button"
      variant="ai"
      size="xs"
      onClick={() => setEditTagsModalOpen(true)}
      leftIcon={<Icon name="Sparkles" size={13} />}
      title="Open Edit Tags & AI Tag Suggestions modal"
    >
      Edit Tags by AI
    </Button>
  ) : undefined;

  return (
    <Card variant="elevated" padding="lg" fullWidth>
      <Stack direction="column" align="stretch" gap="md" fullWidth>
        <Header
          variant="panel"
          leading={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              leftIcon="ArrowLeft"
              onClick={handleCancelClick}
              disabled={saving}
              title="Return to Character Library"
            >
              Back to List
            </Button>
          }
          title={
            editingId
              ? `Edit: ${form.title.trim() || form.name || "Untitled"}`
              : "New Character"
          }
          badge={
            status ? (
              <Badge
                variant={status.isError ? "danger" : "success"}
                size="xs"
                pill
                leftIcon={status.isError ? "AlertCircle" : "Check"}
              >
                {status.text}
              </Badge>
            ) : undefined
          }
          actions={
            <Stack direction="row" align="center" gap="sm" wrap>
              <Stack direction="row" align="center" gap="xs" wrap>
                {presetOptions.length > 0 ? (
                  <SimpleSelect<string>
                    size="sm"
                    value={targetFormatId ?? (presetOptions[0]?.id || "")}
                    onChange={onTargetFormatChange}
                    aria-label="Target Character Format"
                    options={presetOptions.map((p) => ({
                      value: p.id,
                      label: `Format: ${p.name}`,
                    }))}
                  />
                ) : null}

                {!editingIsCcv2 && editingId && !formatAligned ? (
                  <Button
                    type="button"
                    variant="ai"
                    size="sm"
                    onClick={() => onRequestReformat(form.content)}
                    disabled={convertLoading}
                    title="Restructure this sheet to match the selected format, with a preview before applying"
                    leftIcon={
                      <Icon
                        name="Sparkles"
                        size={14}
                        pulse={convertLoading}
                      />
                    }
                  >
                    {convertLoading
                      ? "Updating…"
                      : "Update into Newer Format with AI"}
                  </Button>
                ) : null}

                {editingIsCcv2 && template ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    leftIcon="Sparkles"
                    onClick={() => onRequestConvert(template)}
                    disabled={convertLoading}
                  >
                    {convertLoading ? "Converting…" : "Convert to BL Format"}
                  </Button>
                ) : null}
              </Stack>

              <Stack direction="row" align="center" gap="xs" wrap>
                {!editingIsCcv2 ? (
                  <Button
                    type="button"
                    variant="ai"
                    size="sm"
                    onClick={() => setAiBrainstormOpen((v) => !v)}
                    leftIcon={
                      <Icon
                        name="Sparkles"
                        size={14}
                        pulse={aiLoading}
                      />
                    }
                    title={
                      aiBrainstormOpen
                        ? "Hide AI Assistant"
                        : "Open AI Brainstorm Assistant"
                    }
                  >
                    <span>AI Assistant</span>
                    {aiMessages.length > 0 ? (
                      <Badge variant="neutral" size="xs" pill>
                        {aiMessages.length}
                      </Badge>
                    ) : null}
                  </Button>
                ) : null}

                {editingId ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      leftIcon="Download"
                      onClick={() => void handleExportCcv2("png")}
                      disabled={saving || ccv2Exporting !== null}
                      isLoading={ccv2Exporting === "png"}
                      title="Export as standard SillyTavern chara_card_v2 PNG"
                    >
                      Export CCv2 (.png)
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      leftIcon="FileJson"
                      onClick={() => void handleExportCcv2("json")}
                      disabled={saving || ccv2Exporting !== null}
                      isLoading={ccv2Exporting === "json"}
                      title="Export as standard SillyTavern chara_card_v2 JSON"
                    >
                      Export CCv2 (.json)
                    </Button>
                  </>
                ) : null}

                <Tooltip
                  content={
                    !isFormDirty ? "No changes to save" : "Save character card"
                  }
                >
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    leftIcon="Check"
                    onClick={() => void handleSave()}
                    disabled={saving || !form.name.trim() || !isFormDirty}
                    isLoading={saving}
                  >
                    Save
                  </Button>
                </Tooltip>
              </Stack>
            </Stack>
          }
        />

        <Separator />

        <Stack
          direction="row"
          align="start"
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
            <CharacterPortraitDrawer
              entityId={template?.id}
              entityName={form.name}
              entityLabel="character card"
              portraitUrl={
                template
                  ? getCharacterAvatarUrl(template.id, "portrait", updatedAt)
                  : null
              }
              profileUrl={
                template
                  ? getCharacterAvatarUrl(template.id, "profile", updatedAt)
                  : null
              }
              originalUrl={
                template && hasOriginalCcv2
                  ? getCharacterAvatarUrl(template.id, "original", updatedAt)
                  : null
              }
              hasOriginalCcv2={hasOriginalCcv2}
              hasCustomPortrait={Boolean(template?.customPortrait)}
              hasProfileImage={Boolean(template?.profileImage)}
              onUploadPortrait={async (dataBase64, fileName) => {
                if (!editingId) return;
                const res = await uploadCharacterAvatar(
                  editingId,
                  "portrait",
                  dataBase64,
                  fileName,
                );
                onTemplateUpdated(res.record);
              }}
              onUploadProfile={async (dataBase64, fileName) => {
                if (!editingId) return;
                const res = await uploadCharacterAvatar(
                  editingId,
                  "profile",
                  dataBase64,
                  fileName,
                );
                onTemplateUpdated(res.record);
              }}
              onRestoreOriginalPortrait={async () => {
                if (!editingId) return;
                const res = await restoreOriginalCharacterAvatar(editingId);
                onTemplateUpdated(res.record);
              }}
              onDeletePortrait={async () => {
                if (!editingId) return;
                const res = await restoreOriginalCharacterAvatar(editingId);
                onTemplateUpdated(res.record);
              }}
              onDeleteProfile={async () => {
                if (!editingId) return;
                const res = await deleteCharacterProfileAvatar(editingId);
                onTemplateUpdated(res.record);
              }}
              disabled={saving}
            />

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

            <FormGrid cols={2} gap="sm">
              <TextInput
                label="Creator / Author (Optional)"
                value={form.creator}
                placeholder="e.g. @author or Anonymous"
                helperText="Credit for the original card author or creator."
                onChange={(e) =>
                  setForm((f) => ({ ...f, creator: e.target.value }))
                }
              />
              <TextInput
                label="Card Version (Optional)"
                value={form.cardVersion}
                placeholder="e.g. 1.0"
                helperText="Displayed on the card badge in the library when set (hidden if blank)."
                onChange={(e) =>
                  setForm((f) => ({ ...f, cardVersion: e.target.value }))
                }
              />
            </FormGrid>

            {!isConverted ? (
              <Stack direction="column" align="stretch" gap="md" fullWidth>
                <TextArea
                  label={
                    <Stack direction="row" align="center" gap="xs">
                      <span>Creator&apos;s Notes</span>
                      {editingIsCcv2 ? (
                        <Badge variant="outline" size="xs" pill>
                          Read-only CCv2 sheet
                        </Badge>
                      ) : null}
                    </Stack>
                  }
                  rows={3}
                  autoGrow
                  value={form.creatorNotes}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      creatorNotes: e.target.value,
                    }))
                  }
                  placeholder="Optional notes from the creator (e.g. usage guidelines, character background, tags)..."
                  disabled={editingIsCcv2}
                />

                <TagInput
                  label="Tags"
                  headerAction={aiTagsButton}
                  value={form.tags}
                  onChange={(tags) => setForm((f) => ({ ...f, tags }))}
                  suggestions={allLibraryTags}
                  sortOnChange
                  chipSize="md"
                  disabled={editingIsCcv2}
                  userConfig={taxonomyConfig}
                  placeholder="Add tags (e.g. species:elf, rating:sfw)…"
                />

                <TextArea
                  label={
                    <Stack direction="row" align="center" gap="xs">
                      <span>Content (full character sheet)</span>
                      {editingIsCcv2 ? (
                        <Badge variant="outline" size="xs" pill>
                          Read-only CCv2 sheet
                        </Badge>
                      ) : null}
                    </Stack>
                  }
                  rows={16}
                  autoGrow
                  value={form.content}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      content: e.target.value,
                    }))
                  }
                  placeholder={CHARACTER_SHEET_EXAMPLE}
                  disabled={editingIsCcv2}
                />
              </Stack>
            ) : (
              <Stack direction="column" align="stretch" gap="md" fullWidth>
                <Tabs<"bl" | "original" | "both">
                  variant="underline"
                  activeTab={viewTab}
                  onChange={setViewTab}
                  tabs={[
                    { id: "bl", label: "BL Format" },
                    { id: "original", label: "Original" },
                    { id: "both", label: "Both" },
                  ]}
                />

                {viewTab === "bl" ? (
                  <Stack direction="column" align="stretch" gap="md" fullWidth>
                    <TextArea
                      label="Creator's Notes (BL format — editable)"
                      rows={3}
                      autoGrow
                      value={form.creatorNotes}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          creatorNotes: e.target.value,
                        }))
                      }
                      placeholder="Optional notes from the creator (e.g. usage guidelines, character background, tags)..."
                    />

                    <TagInput
                      label="Tags"
                      headerAction={aiTagsButton}
                      value={form.tags}
                      onChange={(tags) => setForm((f) => ({ ...f, tags }))}
                      suggestions={allLibraryTags}
                      sortOnChange
                      chipSize="md"
                      userConfig={taxonomyConfig}
                      placeholder="Add tags (e.g. species:elf, rating:sfw)…"
                    />

                    <TextArea
                      label="Content (BL format — editable)"
                      rows={16}
                      autoGrow
                      value={form.content}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          content: e.target.value,
                        }))
                      }
                    />
                  </Stack>
                ) : viewTab === "original" ? (
                  <Stack direction="column" align="stretch" gap="md" fullWidth>
                    <TextArea
                      label={
                        <Stack direction="row" align="center" gap="xs">
                          <span>Original Creator&apos;s Notes</span>
                          <Badge variant="outline" size="xs" pill>
                            Read-only
                          </Badge>
                        </Stack>
                      }
                      rows={3}
                      autoGrow
                      value={originalCreatorNotes}
                      readOnly
                      placeholder="(no original creator notes)"
                    />

                    <Stack direction="column" gap="xs" fullWidth>
                      <Stack
                        direction="row"
                        justify="between"
                        align="center"
                        gap="sm"
                        fullWidth
                      >
                        <Text
                          as="span"
                          size="xs"
                          weight="semibold"
                          tone="secondary"
                        >
                          Original CCv2 Tags
                        </Text>
                        {originalTags.length > 0 ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            leftIcon="RotateCcw"
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                tags: [...originalTags],
                              }))
                            }
                            title="Restore original CCv2 tags to current character sheet"
                          >
                            Restore Original Tags
                          </Button>
                        ) : null}
                      </Stack>
                      <Card variant="panel" padding="sm">
                        <Stack direction="row" gap="xs" wrap align="center">
                          {originalTags.length > 0 ? (
                            originalTags.map((tag) => (
                              <TagChip
                                key={tag}
                                tag={tag}
                                userConfig={taxonomyConfig}
                                size="sm"
                              />
                            ))
                          ) : (
                            <Text as="span" size="xs" tone="muted" italic>
                              (no original tags)
                            </Text>
                          )}
                        </Stack>
                      </Card>
                    </Stack>

                    <TextArea
                      label={
                        <Stack direction="row" align="center" gap="xs">
                          <span>Original CCv2 Content</span>
                          <Badge variant="outline" size="xs" pill>
                            Read-only
                          </Badge>
                        </Stack>
                      }
                      rows={16}
                      autoGrow
                      value={template?.ccv2Content ?? ""}
                      readOnly
                    />
                  </Stack>
                ) : (
                  <Stack direction="column" align="stretch" gap="md" fullWidth>
                    <Stack direction="column" gap="xs" fullWidth>
                      <Text
                        as="span"
                        size="xs"
                        weight="semibold"
                        tone="secondary"
                      >
                        Creator&apos;s Notes
                      </Text>
                      <TwoPaneDiff
                        leftLabel="Original Creator's Notes"
                        rightLabel="BL Format"
                        leftContent={originalCreatorNotes}
                        rightContent={form.creatorNotes}
                        size="sm"
                      />
                    </Stack>

                    <TagDiffViewer
                      originalTags={originalTags}
                      currentTags={form.tags}
                      onRestore={() =>
                        setForm((f) => ({
                          ...f,
                          tags: [...originalTags],
                        }))
                      }
                      taxonomyConfig={taxonomyConfig}
                    />

                    <Stack direction="column" gap="xs" fullWidth>
                      <Text
                        as="span"
                        size="xs"
                        weight="semibold"
                        tone="secondary"
                      >
                        Content
                      </Text>
                      <TwoPaneDiff
                        leftLabel="Original CCv2"
                        rightLabel="BL Format"
                        leftContent={template?.ccv2Content ?? ""}
                        rightContent={form.content}
                        size="md"
                      />
                    </Stack>
                  </Stack>
                )}
              </Stack>
            )}

            <Accordion
              variant="panel"
              icon="Layers"
              title="Card Interop & Greetings"
              description="Optional CCv2/CCv3 personality, dialogue examples, opening/alternate greetings, and linked lorebooks."
              badge={
                interopFieldCount > 0 ? (
                  <Badge variant="accent" size="xs" pill>
                    {interopFieldCount} configured
                  </Badge>
                ) : undefined
              }
            >
              <Stack direction="column" align="stretch" gap="md" fullWidth>
                <TextArea
                  label="Personality (CCv2)"
                  rows={3}
                  autoGrow
                  value={form.personality}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, personality: e.target.value }))
                  }
                  placeholder="Optional concise personality summary injected via Character Personality marker / {{personality}}..."
                  disabled={editingIsCcv2}
                />

                <TextArea
                  label="Dialogue Examples (mes_example)"
                  rows={4}
                  autoGrow
                  value={form.mesExample}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, mesExample: e.target.value }))
                  }
                  placeholder="<START>\n{{char}}: Example dialogue showing speech patterns..."
                  disabled={editingIsCcv2}
                />

                <TextArea
                  label="Opening Greeting (first_mes)"
                  rows={4}
                  autoGrow
                  value={form.firstMes}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, firstMes: e.target.value }))
                  }
                  placeholder="First opening message for Start from Card Greeting (supports {{char}} and {{user}})..."
                  disabled={editingIsCcv2}
                />

                <Stack direction="column" align="stretch" gap="xs" fullWidth>
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="sm"
                    fullWidth
                  >
                    <Text as="span" size="xs" weight="semibold" tone="secondary">
                      Alternate Greetings ({form.alternateGreetings.length})
                    </Text>
                    {!editingIsCcv2 ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        leftIcon="Plus"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            alternateGreetings: [...f.alternateGreetings, ""],
                          }))
                        }
                      >
                        Add Alternate Greeting
                      </Button>
                    ) : null}
                  </Stack>

                  {form.alternateGreetings.length === 0 ? (
                    <Text as="span" size="xs" tone="muted" italic>
                      No alternate greetings configured.
                    </Text>
                  ) : (
                    form.alternateGreetings.map((alt, idx) => (
                      <Stack
                        key={`alt-greeting-${idx}`}
                        direction="column"
                        align="stretch"
                        gap="2xs"
                        fullWidth
                      >
                        <Stack
                          direction="row"
                          align="center"
                          justify="between"
                          gap="xs"
                          fullWidth
                        >
                          <Text
                            as="span"
                            size="xs"
                            weight="medium"
                            tone="secondary"
                          >
                            Alternate Greeting {idx + 1}
                          </Text>
                          {!editingIsCcv2 ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              leftIcon="Trash2"
                              onClick={() =>
                                setForm((f) => ({
                                  ...f,
                                  alternateGreetings:
                                    f.alternateGreetings.filter(
                                      (_, i) => i !== idx,
                                    ),
                                }))
                              }
                            >
                              Remove
                            </Button>
                          ) : null}
                        </Stack>
                        <TextArea
                          aria-label={`Alternate Greeting ${idx + 1}`}
                          rows={3}
                          autoGrow
                          value={alt}
                          onChange={(e) =>
                            setForm((f) => {
                              const next = [...f.alternateGreetings];
                              next[idx] = e.target.value;
                              return { ...f, alternateGreetings: next };
                            })
                          }
                          placeholder={`Alternate opening scene #${idx + 1}...`}
                          disabled={editingIsCcv2}
                        />
                      </Stack>
                    ))
                  )}
                </Stack>

                <Stack direction="column" align="stretch" gap="xs" fullWidth>
                  <Text as="span" size="xs" weight="semibold" tone="secondary">
                    Linked Lorebooks ({form.linkedLorebookIds.length})
                  </Text>
                  {form.linkedLorebookIds.length > 0 ? (
                    <Stack direction="row" align="center" gap="xs" wrap>
                      {form.linkedLorebookIds.map((lbId) => {
                        const match = availableLorebooks.find(
                          (lb) => lb.id === lbId,
                        );
                        const label = match?.name ?? lbId;
                        return (
                          <Badge
                            key={lbId}
                            variant="accent"
                            size="sm"
                            pill
                            leftIcon="BookOpen"
                            rightIcon={
                              !editingIsCcv2 ? (
                                <IconButton
                                  icon="X"
                                  size="xs"
                                  variant="ghost"
                                  label={`Unlink ${label}`}
                                  onClick={() =>
                                    setForm((f) => ({
                                      ...f,
                                      linkedLorebookIds:
                                        f.linkedLorebookIds.filter(
                                          (id) => id !== lbId,
                                        ),
                                    }))
                                  }
                                />
                              ) : undefined
                            }
                          >
                            {label}
                          </Badge>
                        );
                      })}
                    </Stack>
                  ) : (
                    <Text as="span" size="xs" tone="muted" italic>
                      No lorebooks linked to this character.
                    </Text>
                  )}

                  {!editingIsCcv2 && unlinkableLorebooks.length > 0 ? (
                    <SimpleSelect
                      label="Link a Lorebook"
                      size="sm"
                      fullWidth
                      value=""
                      placeholder="Select a lorebook to link…"
                      options={unlinkableLorebooks.map((lb) => ({
                        value: lb.id,
                        label: `${lb.name} (${lb.entryCount} ${lb.entryCount === 1 ? "entry" : "entries"})`,
                      }))}
                      onChange={(lbId) => {
                        if (!lbId) return;
                        setForm((f) =>
                          f.linkedLorebookIds.includes(lbId)
                            ? f
                            : {
                                ...f,
                                linkedLorebookIds: [
                                  ...f.linkedLorebookIds,
                                  lbId,
                                ],
                              },
                        );
                      }}
                    />
                  ) : null}
                </Stack>
              </Stack>
            </Accordion>

            <Separator />

            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="sm"
              wrap
              fullWidth
            >
              {editingId ? (
                <Tooltip content="Delete this character card from the library">
                  <Button
                    type="button"
                    variant="danger"
                    leftIcon="Trash2"
                    onClick={() => {
                      const targetName = template
                        ? displayTitle(template)
                        : form.name;
                      onRequestDelete(editingId, targetName);
                    }}
                    disabled={saving}
                  >
                    Delete
                  </Button>
                </Tooltip>
              ) : (
                <span />
              )}

              <Stack direction="row" align="center" gap="sm">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleCancelClick}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Tooltip
                  content={
                    !isFormDirty ? "No changes to save" : "Save character card"
                  }
                >
                  <Button
                    type="button"
                    variant="primary"
                    leftIcon="Check"
                    onClick={() => void handleSave()}
                    disabled={saving || !form.name.trim() || !isFormDirty}
                    isLoading={saving}
                  >
                    Save
                  </Button>
                </Tooltip>
              </Stack>
            </Stack>
          </Stack>

          {aiBrainstormOpen ? (
            <Stack
              ref={brainstormPaneRef}
              direction="column"
              align="stretch"
              stickyAside
            >
              <CharacterBrainstormPanel
                characterName={form.name}
                hasOriginalCcv2={Boolean(template?.ccv2Content)}
                includeOriginalCcv2={includeOriginalCcv2}
                taxonomyConfig={taxonomyConfig}
                onOpenSettings={handleOpenBrainstormSettings}
                messages={aiMessages}
                onSendMessage={handleSendBrainstormMessage}
                onEditMessage={handleEditBrainstormMessage}
                onRevertAndRetry={handleRevertAndRetryBrainstorm}
                onRegenerate={handleRegenerateBrainstorm}
                onApplySection={handleApplySection}
                onApplyField={handleApplyBrainstormField}
                onApplyAll={handleApplyAllProposed}
                onClearChat={handleClearBrainstormChat}
                onClose={handleCloseBrainstormPanel}
                loading={aiLoading}
                loadingStartedAt={loadingStartedAt}
                restoredDraft={restoredDraft}
                error={aiError}
                onCancel={handleCancelBrainstorm}
              />
            </Stack>
          ) : null}
        </Stack>
      </Stack>

      {/* Edit Tags & AI Tag Suggestion Modal */}
      {editTagsModalOpen
        ? (() => {
            const hasOriginalSheetOrScenario = Boolean(
              (template?.ccv2Content?.trim() &&
                template.ccv2Content.trim() !== form.content.trim()) ||
                template?.scenario?.trim(),
            );
            const contextOptions: EditTagsAiContextOption[] = [
              {
                id: "content",
                icon: "FileText",
                title: "Character Sheet / Description",
                description:
                  "Personality, appearance, background, and traits from the character sheet.",
                defaultChecked: true,
              },
              {
                id: "creatorNotes",
                icon: "MessageSquare",
                title: "Creator's Notes / Comment",
                description:
                  "Author commentary, backstory notes, and usage context.",
                defaultChecked: Boolean(
                  form.creatorNotes.trim() || template?.ccv2CreatorNotes?.trim(),
                ),
              },
              ...(hasOriginalSheetOrScenario
                ? [
                    {
                      id: "originalCard",
                      icon: "BookOpen" as const,
                      title: "Original CCv2 Sheet & Scenario",
                      description:
                        "Include the raw imported CCv2 description and scenario text.",
                      defaultChecked: true,
                    },
                  ]
                : []),
              ...(originalTags.length > 0
                ? [
                    {
                      id: "originalTags",
                      icon: "Tag" as const,
                      title: "Original CCv2 Tags",
                      description:
                        "Include the card's original imported CCv2 tags on the Edit Tags with AI prompt.",
                      defaultChecked: true,
                    },
                  ]
                : []),
            ];

            return (
              <EditTagsModal
                entityName={
                  form.title.trim() || form.name.trim() || "New Character"
                }
                taxonomy="character"
                userConfig={taxonomyConfig}
                initialTags={form.tags}
                originalTags={
                  originalTags.length > 0 ? originalTags : undefined
                }
                restoreOriginalLabel="Restore CCv2 Tags"
                libraryTags={allLibraryTags}
                busy={false}
                error={null}
                contextOptions={contextOptions}
                onSuggestAiTags={async ({
                  providerId,
                  currentTags,
                  guidance,
                  selectedContext,
                  signal,
                }) => {
                  const contentParts: string[] = [];
                  if (selectedContext.content ?? true) {
                    if (form.content.trim()) {
                      contentParts.push(form.content.trim());
                    }
                  }
                  if (selectedContext.originalCard) {
                    if (
                      template?.ccv2Content?.trim() &&
                      template.ccv2Content.trim() !== form.content.trim()
                    ) {
                      contentParts.push(
                        `[Original CCv2 Description]\n${template.ccv2Content.trim()}`,
                      );
                    }
                    if (template?.scenario?.trim()) {
                      contentParts.push(
                        `[Scenario]\n${template.scenario.trim()}`,
                      );
                    }
                  }
                  const effectiveContent =
                    contentParts.length > 0
                      ? contentParts.join("\n\n")
                      : form.content;

                  const effectiveCreatorNotes = selectedContext.creatorNotes
                    ? [
                        form.creatorNotes.trim(),
                        template?.ccv2CreatorNotes?.trim() &&
                        template.ccv2CreatorNotes.trim() !==
                          form.creatorNotes.trim()
                          ? `[Original CCv2 Creator Notes]\n${template.ccv2CreatorNotes.trim()}`
                          : undefined,
                      ]
                        .filter(Boolean)
                        .join("\n\n") || undefined
                    : undefined;

                  const guidanceParts: string[] = [];
                  if (guidance?.trim()) {
                    guidanceParts.push(guidance.trim());
                  }
                  if (
                    selectedContext.originalTags &&
                    originalTags.length > 0
                  ) {
                    guidanceParts.push(
                      `Original imported CCv2 tags on this card: ${originalTags.join(", ")}. Evaluate which of these original tags (or standardized BobbinLoom equivalents) remain accurate and worth keeping.`,
                    );
                  }

                  const res = await suggestCharacterTags(
                    {
                      providerId,
                      name: form.title.trim() || form.name.trim() || "Character",
                      content: effectiveContent,
                      creatorNotes: effectiveCreatorNotes,
                      currentTags,
                      guidance:
                        guidanceParts.length > 0
                          ? guidanceParts.join("\n\n")
                          : undefined,
                      libraryTags: allLibraryTags,
                    },
                    { signal },
                  );
                  return res.tags;
                }}
                onSave={(nextTags) => {
                  setForm((f) => ({
                    ...f,
                    tags: sortTags(nextTags, taxonomyConfig),
                  }));
                  setEditTagsModalOpen(false);
                }}
                onClose={() => setEditTagsModalOpen(false)}
              />
            );
          })()
        : null}

      {/* Brainstorm Settings Modal */}
      {brainstormSettingsOpen ? (
        <BrainstormSettingsModal
          hasOriginalCcv2={Boolean(template?.ccv2Content)}
          includeOriginalCard={includeOriginalCcv2}
          allowNewSections={brainstormAllowNewSections}
          providerId={brainstormProviderId}
          errorMessage={brainstormSettingsError}
          onToggleIncludeOriginalCard={handleToggleIncludeOriginalCard}
          onToggleAllowNewSections={handleToggleAllowNewSections}
          onProviderChange={handleBrainstormProviderChange}
          onClose={handleCloseBrainstormSettings}
        />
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
    </Card>
  );
}
