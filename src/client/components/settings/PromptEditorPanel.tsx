import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../../../engine/imageDefaults";
import {
  buildExportablePromptPreset,
  cloneCharacterFormat,
  formatEqual,
  imageEqual,
  modulesEqual,
  normalizePresetForEditor,
  normalizePromptConfigForEditor,
  promptConfigDiffers,
  regexScriptsEqual,
  resolveDropIndexByPointerY,
  resolveImageSettings,
  type PromptEntryFilter,
} from "../../../engine/promptEditorState";
import { downloadJson } from "../../utils/download";
import {
  isEngineMarker,
  isNonDeletableMarker,
} from "../../../engine/promptTimeline";
import type {
  CharacterFormat,
  CharacterFormatSection,
  ImageGenerationSettings,
  PromptConfig,
  TextJsonMode,
} from "../../../schemas";
import {
  Badge,
  Button,
  Card,
  DragGhost,
  SimpleSelect,
  Stack,
  Tabs,
  Text,
  TextInput,
  TooltipIcon,
} from "../base";
import { ConfirmModal } from "../common";
import {
  createPreset,
  deletePreset,
  getPreset,
  getPromptConfig,
  importPromptPreset,
  listPresets,
  listProviderConnections,
  patchPromptConfig,
  setActivePreset as requestActivePreset,
  updatePreset,
  type Preset,
  type PresetModule,
  type PresetSummary,
} from "../../api";
import { CharacterFormatTab } from "./promptEditor/CharacterFormatTab";
import { ImageSettingsTab } from "./promptEditor/ImageSettingsTab";
import {
  TurnTimelineTab,
  type EditModuleFormState,
} from "./promptEditor/TurnTimelineTab";

export { modulesEqual, formatEqual, imageEqual, promptConfigDiffers };

export type PromptPanelHandle = {
  flushPendingSave: () => Promise<void>;
  hasOpenSubDraft: () => boolean;
};

export type PromptEditorPanelProps = {
  active?: boolean;
  panelRef?: React.Ref<PromptPanelHandle>;
};

const PERSIST_DEBOUNCE_MS = 400;

function reindex(sections: CharacterFormatSection[]): CharacterFormatSection[] {
  return sections.map((s, i) => ({ ...s, order: i + 1 }));
}

function getScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    if (
      /(auto|scroll|overlay)/.test(style.overflowY) &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function newModuleId(): string {
  return `mod_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

type EditorTab = "turn" | "sheet" | "image";

const CONTEXT_TABS: Array<{ value: EditorTab; label: string }> = [
  { value: "turn", label: "Turn" },
  { value: "sheet", label: "Character Sheet" },
  { value: "image", label: "Image Generation" },
];

type PendingDialog =
  | { kind: "newPresetName"; value: string }
  | { kind: "renamePreset"; value: string }
  | { kind: "deletePreset" }
  | { kind: "deleteModule"; moduleId: string; name: string }
  | { kind: "deleteSection"; index: number; name: string }
  | { kind: "confirmLoad"; presetId: string };

type DragState = {
  list: "turn" | "sheet";
  fromIndex: number;
};

export function PromptEditorPanel({
  active = true,
  panelRef,
}: PromptEditorPanelProps = {}) {
  const [presets, setPresets] = useState<PresetSummary[]>([]);
  const [activePresetId, setActivePresetId] = useState<string>("default");
  const [activePreset, setActivePreset] = useState<Preset | null>(null);
  const [config, setConfig] = useState<PromptConfig>({ modules: { turn: [] } });
  const [saving, setSaving] = useState(false);
  const [editingModule, setEditingModule] = useState<PresetModule | null>(null);
  const [editModuleForm, setEditModuleForm] = useState<EditModuleFormState>({
    name: "",
    description: "",
    content: "",
    role: "system",
    injectionPosition: 0,
    injectionDepth: 4,
    injectionOrder: 100,
  });
  const [activeContextTab, setActiveContextTab] = useState<EditorTab>("turn");
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [dialog, setDialog] = useState<PendingDialog | null>(null);
  const [entryFilter, setEntryFilter] = useState<PromptEntryFilter>({
    query: "",
    enabledOnly: false,
    role: "all",
    position: "all",
  });
  const [activeTextJsonMode, setActiveTextJsonMode] =
    useState<TextJsonMode>("auto");
  const importFileRef = useRef<HTMLInputElement>(null);

  const [dragState, setDragState] = useState<DragState | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    x: number;
    y: number;
    name: string;
  } | null>(null);
  const moduleRowRefs = useRef<(HTMLElement | null)[]>([]);
  const sectionRowRefs = useRef<(HTMLElement | null)[]>([]);
  const overIndexRef = useRef<number | null>(null);

  const configRef = useRef<PromptConfig>(config);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Accumulates ONLY modified fields between debounce ticks so cross-tab edits
   *  (e.g., Preset Regex Scripts in `RegexScriptsPanel`) are never overwritten. */
  const pendingPatchRef = useRef<Partial<PromptConfig> | null>(null);
  const inFlightPatchRef = useRef<Promise<void>>(Promise.resolve());
  const opSeqRef = useRef(0);

  function cancelPendingPersist() {
    if (persistTimer.current) {
      clearTimeout(persistTimer.current);
      persistTimer.current = null;
    }
    pendingPatchRef.current = null;
  }

  function sendPatchNow(patch: Partial<PromptConfig>): Promise<void> {
    const task = patchPromptConfig(patch)
      .then(() => {})
      .catch((e) => {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      });
    inFlightPatchRef.current = inFlightPatchRef.current
      .catch(() => {})
      .then(() => task);
    return task;
  }

  function flushPendingPersist(): Promise<void> {
    if (persistTimer.current) {
      clearTimeout(persistTimer.current);
      persistTimer.current = null;
    }
    const patch = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (patch) {
      return sendPatchNow(patch);
    }
    return inFlightPatchRef.current;
  }

  useImperativeHandle(
    panelRef,
    () => ({
      flushPendingSave: flushPendingPersist,
      hasOpenSubDraft: () => Boolean(editingModule),
    }),
    [editingModule],
  );

  function reportStatus(text: string | null, isError = false) {
    setStatus(text);
    setStatusError(isError);
  }

  useEffect(() => {
    if (!status || statusError) return;
    const timer = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(timer);
  }, [status, statusError]);

  // Flush when leaving the Prompts tab, and reload Working Prompt Config + active
  // Text Provider `jsonMode` whenever returning to the tab so cross-tab edits
  // (Preset Regex Scripts in Settings -> Regex, JSON Mode in Providers -> Text)
  // are immediately synchronized without stale overwrites.
  useEffect(() => {
    if (!active) {
      void flushPendingPersist();
      return;
    }
    let cancelled = false;
    const seq = ++opSeqRef.current;
    void (async () => {
      try {
        await inFlightPatchRef.current;
        const [summaries, state, reg] = await Promise.all([
          listPresets(),
          getPromptConfig(),
          listProviderConnections().catch(() => null),
        ]);
        if (cancelled || seq !== opSeqRef.current) return;
        const full = await getPreset(state.activePresetId).catch(() => null);
        if (cancelled || seq !== opSeqRef.current) return;

        const normalizedConfig = normalizePromptConfigForEditor(
          state.promptConfig,
        );
        const normalizedPreset = full ? normalizePresetForEditor(full) : null;

        setPresets(summaries);
        setActivePresetId(state.activePresetId);
        setConfig(normalizedConfig);
        configRef.current = normalizedConfig;
        setActivePreset(normalizedPreset);

        if (reg) {
          const conn = reg.connections.find(
            (c) => c.id === reg.activeTextProviderId,
          );
          setActiveTextJsonMode(conn?.jsonMode ?? "auto");
        }
      } catch (e) {
        if (!cancelled && seq === opSeqRef.current) {
          reportStatus(e instanceof Error ? e.message : String(e), true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active]);

  useEffect(
    () => () => {
      void flushPendingPersist();
    },
    [],
  );

  function persist(patch: Partial<PromptConfig>) {
    const next: PromptConfig = { ...configRef.current, ...patch };
    configRef.current = next;
    setConfig(next);
    pendingPatchRef.current = {
      ...(pendingPatchRef.current ?? {}),
      ...patch,
    };
    if (persistTimer.current) {
      clearTimeout(persistTimer.current);
    }
    persistTimer.current = setTimeout(() => {
      persistTimer.current = null;
      const toSend = pendingPatchRef.current;
      pendingPatchRef.current = null;
      if (toSend) {
        void sendPatchNow(toSend);
      }
    }, PERSIST_DEBOUNCE_MS);
  }

  // Memoized dirty flags and baseline lookups — avoids redundant JSON.stringify
  // and structuredClone work on filter keystrokes and 60-120Hz drag frames.
  const turnDirty = useMemo(
    () =>
      activePreset
        ? !modulesEqual(config.modules, activePreset.modules) ||
          Boolean(config.squashSystemMessages ?? true) !==
            Boolean(activePreset.squashSystemMessages ?? true) ||
          (config.assistantPrefill ?? "") !==
            (activePreset.assistantPrefill ?? "")
        : false,
    [
      activePreset,
      config.modules,
      config.squashSystemMessages,
      config.assistantPrefill,
    ],
  );
  const sheetDirty = useMemo(
    () =>
      activePreset
        ? !formatEqual(config.characterFormat, activePreset.characterFormat)
        : false,
    [activePreset, config.characterFormat],
  );
  const imageDirty = useMemo(
    () =>
      activePreset
        ? !imageEqual(config.imageGeneration, activePreset.imageGeneration)
        : false,
    [activePreset, config.imageGeneration],
  );
  const regexDirty = useMemo(
    () =>
      activePreset
        ? !regexScriptsEqual(config.regexScripts, activePreset.regexScripts)
        : false,
    [activePreset, config.regexScripts],
  );
  const dirty = turnDirty || sheetDirty || imageDirty || regexDirty;

  const activePresetReadonly = activePreset?.readonly ?? false;
  const activePresetName =
    activePreset?.name ??
    presets.find((p) => p.id === activePresetId)?.name ??
    activePresetId;

  const format = useMemo(
    () => config.characterFormat ?? cloneCharacterFormat(undefined),
    [config.characterFormat],
  );
  const image = config.imageGeneration ?? DEFAULT_IMAGE_GENERATION_SETTINGS;

  const presetModulesById = useMemo(
    () =>
      new Map<string, PresetModule>(
        (activePreset?.modules.turn ?? []).map((m) => [m.id, m]),
      ),
    [activePreset],
  );
  const baselineFormat = useMemo(
    () =>
      activePreset ? cloneCharacterFormat(activePreset.characterFormat) : null,
    [activePreset],
  );
  const baselineSectionsByName = useMemo(
    () =>
      new Map<string, CharacterFormatSection>(
        (baselineFormat?.sections ?? []).map((s) => [s.name, s]),
      ),
    [baselineFormat],
  );
  const baseImage = useMemo(
    () =>
      activePreset ? resolveImageSettings(activePreset.imageGeneration) : null,
    [activePreset],
  );
  const sortedModules = useMemo(
    () => [...config.modules.turn].sort((a, b) => a.order - b.order),
    [config.modules.turn],
  );

  async function applyActivePreset(presetId: string) {
    cancelPendingPersist();
    const seq = ++opSeqRef.current;
    setSaving(true);
    reportStatus(null);
    try {
      const [state, full] = await Promise.all([
        requestActivePreset(presetId),
        getPreset(presetId).catch(() => null),
      ]);
      if (seq !== opSeqRef.current) return;
      const resolvedPreset =
        full && full.id === state.activePresetId
          ? full
          : await getPreset(state.activePresetId).catch(() => null);
      if (seq !== opSeqRef.current) return;

      const normalizedConfig = normalizePromptConfigForEditor(
        state.promptConfig,
      );
      const normalizedPreset = resolvedPreset
        ? normalizePresetForEditor(resolvedPreset)
        : null;

      setActivePresetId(state.activePresetId);
      setConfig(normalizedConfig);
      configRef.current = normalizedConfig;
      setActivePreset(normalizedPreset);
      const name =
        normalizedPreset?.name ??
        presets.find((p) => p.id === state.activePresetId)?.name ??
        state.activePresetId;
      reportStatus(`Loaded "${name}".`);
    } catch (e) {
      if (seq === opSeqRef.current) {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      }
    } finally {
      if (seq === opSeqRef.current) {
        setSaving(false);
      }
    }
  }

  function switchPreset(presetId: string) {
    if (saving || presetId === activePresetId) return;
    if (dirty) {
      setDialog({ kind: "confirmLoad", presetId });
      return;
    }
    void applyActivePreset(presetId);
  }

  function reloadPreset() {
    if (saving) return;
    if (!dirty) {
      void applyActivePreset(activePresetId);
      return;
    }
    setDialog({ kind: "confirmLoad", presetId: activePresetId });
  }

  async function savePreset() {
    if (activePresetReadonly || saving || !dirty) return;
    await flushPendingPersist();
    const seq = ++opSeqRef.current;
    const snapshot = configRef.current;
    setSaving(true);
    reportStatus(null);
    try {
      const updated = await updatePreset(activePresetId, {
        modules: snapshot.modules,
        characterFormat: snapshot.characterFormat,
        imageGeneration: snapshot.imageGeneration,
        squashSystemMessages: snapshot.squashSystemMessages,
        assistantPrefill: snapshot.assistantPrefill,
        regexScripts: snapshot.regexScripts,
      });
      if (seq !== opSeqRef.current) return;
      setActivePreset(normalizePresetForEditor(updated));
      reportStatus(`"${updated.name}" saved.`);
    } catch (e) {
      if (seq === opSeqRef.current) {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      }
    } finally {
      if (seq === opSeqRef.current) {
        setSaving(false);
      }
    }
  }

  function savePresetAs() {
    setDialog({ kind: "newPresetName", value: `${activePresetName} (copy)` });
  }

  async function createPresetFromName(name: string) {
    if (!name || saving) return;
    await flushPendingPersist();
    const seq = ++opSeqRef.current;
    const snapshot = configRef.current;
    setSaving(true);
    reportStatus(null);
    try {
      const created = await createPreset(name);
      const updated = await updatePreset(created.id, {
        modules: snapshot.modules,
        characterFormat: snapshot.characterFormat,
        imageGeneration: snapshot.imageGeneration,
        squashSystemMessages: snapshot.squashSystemMessages,
        assistantPrefill: snapshot.assistantPrefill,
        regexScripts: snapshot.regexScripts,
      });
      const [state, nextSummaries] = await Promise.all([
        requestActivePreset(updated.id),
        listPresets(),
      ]);
      if (seq !== opSeqRef.current) return;
      const normalizedConfig = normalizePromptConfigForEditor(
        state.promptConfig,
      );
      setPresets(nextSummaries);
      setActivePresetId(state.activePresetId);
      setConfig(normalizedConfig);
      configRef.current = normalizedConfig;
      setActivePreset(normalizePresetForEditor(updated));
      reportStatus(`Saved as "${updated.name}".`);
    } catch (e) {
      if (seq === opSeqRef.current) {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      }
    } finally {
      if (seq === opSeqRef.current) {
        setSaving(false);
        setDialog(null);
      }
    }
  }

  async function handleImportStPreset(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || saving) return;
    cancelPendingPersist();
    const seq = ++opSeqRef.current;
    setSaving(true);
    reportStatus(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const { preset, report } = await importPromptPreset(file.name, parsed);
      const [state, nextSummaries] = await Promise.all([
        requestActivePreset(preset.id),
        listPresets(),
      ]);
      if (seq !== opSeqRef.current) return;
      const normalizedConfig = normalizePromptConfigForEditor(
        state.promptConfig,
      );
      setPresets(nextSummaries);
      setActivePresetId(state.activePresetId);
      setConfig(normalizedConfig);
      configRef.current = normalizedConfig;
      setActivePreset(normalizePresetForEditor(preset));
      const regexNote =
        report.importedRegexScripts > 0
          ? `, ${report.importedRegexScripts} regex scripts`
          : "";
      reportStatus(
        `Imported "${preset.name}" (${report.enabledEntries}/${report.importedEntries} entries${regexNote}).`,
      );
    } catch (err) {
      if (seq === opSeqRef.current) {
        reportStatus(err instanceof Error ? err.message : String(err), true);
      }
    } finally {
      if (seq === opSeqRef.current) {
        setSaving(false);
      }
    }
  }

  function handleExportPreset() {
    if (!configRef.current || saving) return;
    const { filename, preset } = buildExportablePromptPreset(
      activePreset,
      configRef.current,
    );
    downloadJson(filename, preset);
    reportStatus(
      dirty
        ? `Exported "${preset.name}" with current Working Prompt Config edits (${filename}).`
        : `Exported "${preset.name}" (${filename}).`,
    );
  }

  function renamePreset() {
    if (activePresetReadonly || saving) return;
    setDialog({ kind: "renamePreset", value: activePresetName });
  }

  async function renamePresetTo(name: string) {
    if (!name || name === activePresetName || saving) return;
    const seq = ++opSeqRef.current;
    setSaving(true);
    reportStatus(null);
    try {
      const updated = await updatePreset(activePresetId, { name });
      const nextSummaries = await listPresets();
      if (seq !== opSeqRef.current) return;
      setActivePreset(normalizePresetForEditor(updated));
      setPresets(nextSummaries);
      reportStatus(`Renamed to "${updated.name}".`);
    } catch (e) {
      if (seq === opSeqRef.current) {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      }
    } finally {
      if (seq === opSeqRef.current) {
        setSaving(false);
        setDialog(null);
      }
    }
  }

  function removePreset() {
    if (activePresetReadonly || saving) return;
    setDialog({ kind: "deletePreset" });
  }

  async function deleteActivePreset() {
    cancelPendingPersist();
    const seq = ++opSeqRef.current;
    setSaving(true);
    reportStatus(null);
    try {
      await deletePreset(activePresetId);
      const [state, full, nextSummaries] = await Promise.all([
        requestActivePreset("default"),
        getPreset("default").catch(() => null),
        listPresets(),
      ]);
      if (seq !== opSeqRef.current) return;
      const resolvedPreset =
        full && full.id === state.activePresetId
          ? full
          : await getPreset(state.activePresetId).catch(() => null);
      if (seq !== opSeqRef.current) return;
      const normalizedConfig = normalizePromptConfigForEditor(
        state.promptConfig,
      );
      setPresets(nextSummaries);
      setActivePresetId(state.activePresetId);
      setConfig(normalizedConfig);
      configRef.current = normalizedConfig;
      setActivePreset(
        resolvedPreset ? normalizePresetForEditor(resolvedPreset) : null,
      );
      reportStatus("Preset deleted. Loaded Default.");
    } catch (e) {
      if (seq === opSeqRef.current) {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      }
    } finally {
      if (seq === opSeqRef.current) {
        setSaving(false);
        setDialog(null);
      }
    }
  }

  // ── Turn modules ──

  function persistModules(turn: PresetModule[]) {
    persist({ modules: { turn } });
  }

  function toggleModule(moduleId: string) {
    persistModules(
      configRef.current.modules.turn.map((m) =>
        m.id === moduleId ? { ...m, enabled: !m.enabled } : m,
      ),
    );
  }

  function openEditModule(mod: PresetModule) {
    setEditingModule(mod);
    setEditModuleForm({
      name: mod.name,
      description: mod.description,
      content: mod.content,
      role: mod.role ?? "system",
      injectionPosition: mod.injectionPosition === 1 ? 1 : 0,
      injectionDepth: mod.injectionDepth ?? 4,
      injectionOrder: mod.injectionOrder ?? 100,
    });
  }

  function saveEditModule() {
    if (!editingModule) return;
    const isMarker = isEngineMarker(editingModule);
    const depth = Math.max(
      0,
      Math.floor(Number(editModuleForm.injectionDepth) || 0),
    );
    const order = Math.floor(Number(editModuleForm.injectionOrder) || 0);
    persistModules(
      configRef.current.modules.turn.map((m) =>
        m.id === editingModule.id
          ? {
              ...m,
              name: editModuleForm.name,
              description: editModuleForm.description,
              content: isMarker ? m.content : editModuleForm.content,
              role: isMarker ? m.role : editModuleForm.role,
              injectionPosition: isMarker ? 0 : editModuleForm.injectionPosition,
              injectionDepth:
                !isMarker && editModuleForm.injectionPosition === 1
                  ? depth
                  : undefined,
              injectionOrder:
                !isMarker && editModuleForm.injectionPosition === 1
                  ? order
                  : undefined,
            }
          : m,
      ),
    );
    setEditingModule(null);
  }

  function deleteModule(moduleId: string, name: string) {
    if (isNonDeletableMarker(moduleId)) return;
    setDialog({ kind: "deleteModule", moduleId, name });
  }

  function applyModuleDelete(moduleId: string) {
    if (isNonDeletableMarker(moduleId)) {
      setDialog(null);
      return;
    }
    persistModules(
      configRef.current.modules.turn.filter((m) => m.id !== moduleId),
    );
    setDialog(null);
  }

  function addNewModule() {
    const newMod: PresetModule = {
      id: newModuleId(),
      name: "New Module",
      description: "",
      content: "",
      order: configRef.current.modules.turn.length + 1,
      enabled: true,
      role: "system",
      injectionPosition: 0,
    };
    persistModules([...configRef.current.modules.turn, newMod]);
    setEditingModule(newMod);
    setEditModuleForm({
      name: newMod.name,
      description: "",
      content: "",
      role: "system",
      injectionPosition: 0,
      injectionDepth: 4,
      injectionOrder: 100,
    });
  }

  // ── Character format (sections) editor ──

  function persistFormat(next: CharacterFormat) {
    persist({ characterFormat: next });
  }

  function updateFormatSection(
    index: number,
    patch: Partial<CharacterFormatSection>,
  ) {
    const sections = format.sections.map((s, i) =>
      i === index ? { ...s, ...patch } : s,
    );
    persistFormat({ ...format, sections });
  }

  function addFormatSection() {
    persistFormat({
      ...format,
      sections: reindex([
        ...format.sections,
        {
          name: "New Section",
          order: format.sections.length + 1,
          instruction: "",
          examples: [],
          exampleBody: "",
          inline: false,
        },
      ]),
    });
  }

  function removeFormatSection(index: number) {
    setDialog({
      kind: "deleteSection",
      index,
      name: format.sections[index]?.name ?? "",
    });
  }

  function applySectionDelete(index: number) {
    persistFormat({
      ...format,
      sections: reindex(format.sections.filter((_, i) => i !== index)),
    });
    setDialog(null);
  }

  // ── Image generation ──

  function updateImage(patch: Partial<ImageGenerationSettings>) {
    persist({ imageGeneration: { ...image, ...patch } });
  }

  // ── Unified Pointer Drag-and-Drop ──

  const setModuleRowRef = (index: number) => (el: HTMLElement | null) => {
    moduleRowRefs.current[index] = el;
  };

  const setSectionRowRef = (index: number) => (el: HTMLElement | null) => {
    sectionRowRefs.current[index] = el;
  };

  function handleModuleGripPointerDown(
    e: React.PointerEvent,
    index: number,
    name: string,
  ) {
    e.preventDefault();
    setDragState({ list: "turn", fromIndex: index });
    overIndexRef.current = null;
    setOverIndex(null);
    setDragGhost({ x: e.clientX, y: e.clientY, name });
  }

  function handleSectionGripPointerDown(e: React.PointerEvent, index: number) {
    e.preventDefault();
    setDragState({ list: "sheet", fromIndex: index });
    overIndexRef.current = null;
    setOverIndex(null);
    setDragGhost({
      x: e.clientX,
      y: e.clientY,
      name: format.sections[index]?.name ?? "",
    });
  }

  function handleReorderModules(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex) return;
    const sorted = [...configRef.current.modules.turn].sort(
      (a, b) => a.order - b.order,
    );
    const [moved] = sorted.splice(fromIndex, 1);
    if (!moved) return;
    sorted.splice(toIndex, 0, moved);
    persistModules(sorted.map((m, i) => ({ ...m, order: i + 1 })));
  }

  function handleReorderSections(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex) return;
    const sections = [...format.sections];
    const [moved] = sections.splice(fromIndex, 1);
    if (!moved) return;
    sections.splice(toIndex, 0, moved);
    persistFormat({ ...format, sections: reindex(sections) });
  }

  useEffect(() => {
    if (!dragState) return;
    const { list, fromIndex } = dragState;
    const refs = list === "turn" ? moduleRowRefs : sectionRowRefs;

    function onMove(e: PointerEvent) {
      setDragGhost((g) => (g ? { ...g, x: e.clientX, y: e.clientY } : g));
      const container = getScrollParent(refs.current[fromIndex] ?? null);
      if (container) {
        const rect = container.getBoundingClientRect();
        const edge = 80;
        if (e.clientY < rect.top + edge) {
          container.scrollTop -= (rect.top + edge - e.clientY) * 0.5;
        } else if (e.clientY > rect.bottom - edge) {
          container.scrollTop += (e.clientY - (rect.bottom - edge)) * 0.5;
        }
      }
      const idx = resolveDropIndexByPointerY(
        e.clientY,
        refs.current.map((el) => (el ? el.getBoundingClientRect() : null)),
      );
      if (idx != null) {
        overIndexRef.current = idx;
        setOverIndex(idx);
      }
    }

    function endDrag() {
      const target = overIndexRef.current;
      if (target != null && target !== fromIndex) {
        if (list === "turn") handleReorderModules(fromIndex, target);
        else handleReorderSections(fromIndex, target);
      }
      setDragState(null);
      overIndexRef.current = null;
      setOverIndex(null);
      setDragGhost(null);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragState]);

  function renderDialog() {
    if (!dialog) return null;
    if (dialog.kind === "deletePreset") {
      return (
        <ConfirmModal
          title={`Delete preset "${activePresetName}"?`}
          message="This cannot be undone. The global prompt configuration keeps working; it just loses this preset as its backing name."
          confirmLabel="Delete"
          danger
          isLoading={saving}
          onConfirm={() => {
            void deleteActivePreset();
          }}
          onCancel={() => setDialog(null)}
        />
      );
    }
    if (dialog.kind === "confirmLoad") {
      const targetId = dialog.presetId;
      const targetName =
        presets.find((p) => p.id === targetId)?.name ?? targetId;
      const isReload = targetId === activePresetId;
      return (
        <ConfirmModal
          title={
            isReload
              ? "Reload the saved configuration?"
              : `Load "${targetName}"?`
          }
          message="Are you sure to load the saved preset configuration? Your temporary changes will be discarded."
          confirmLabel={isReload ? "Reload" : "Load"}
          danger
          isLoading={saving}
          onConfirm={() => {
            setDialog(null);
            void applyActivePreset(targetId);
          }}
          onCancel={() => setDialog(null)}
        />
      );
    }
    if (dialog.kind === "deleteModule") {
      return (
        <ConfirmModal
          title={`Delete module "${dialog.name}"?`}
          message="It is removed from the configuration immediately."
          confirmLabel="Delete"
          danger
          onConfirm={() => applyModuleDelete(dialog.moduleId)}
          onCancel={() => setDialog(null)}
        />
      );
    }
    if (dialog.kind === "deleteSection") {
      return (
        <ConfirmModal
          title={`Remove section "${dialog.name}" from the format?`}
          message="Existing sheets are untouched: the format decides what generated sheets must contain."
          confirmLabel="Remove"
          danger
          onConfirm={() => applySectionDelete(dialog.index)}
          onCancel={() => setDialog(null)}
        />
      );
    }
    const isNew = dialog.kind === "newPresetName";
    return (
      <ConfirmModal
        title={isNew ? "Save as new preset" : "Rename preset"}
        message={
          isNew
            ? "Saves the current configuration under its own name."
            : undefined
        }
        confirmLabel={isNew ? "Create" : "Rename"}
        confirmDisabled={
          !dialog.value.trim() ||
          (!isNew && dialog.value.trim() === activePresetName)
        }
        isLoading={saving}
        onConfirm={() => {
          void (isNew
            ? createPresetFromName(dialog.value.trim())
            : renamePresetTo(dialog.value.trim()));
        }}
        onCancel={() => setDialog(null)}
      >
        <TextInput
          label="Name"
          value={dialog.value}
          onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
          autoFocus
        />
      </ConfirmModal>
    );
  }

  return (
    <>
      <Stack as="section" direction="column" align="stretch" gap="sm">
        <Stack direction="column" align="stretch" gap="xs" sticky>
          <Card variant="panel" padding="xs" dirty={dirty}>
            <Stack direction="column" align="stretch" gap="xs">
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="xs"
                wrap
              >
                <Stack direction="row" align="center" gap="xs" wrap>
                  <Stack direction="row" align="center" gap="2xs">
                    <Text
                      as="span"
                      variant="label"
                      size="xs"
                      weight="semibold"
                      tone="secondary"
                    >
                      Working Prompt Config
                    </Text>
                    <TooltipIcon
                      content={
                        activePresetReadonly
                          ? 'One global prompt configuration for every playthrough — edits apply immediately, even unsaved. This preset is read-only; use "Save as New…" to keep your changes under an editable copy.'
                          : 'One global prompt configuration for every playthrough — edits apply immediately, even unsaved. Save or "Save as New…" keeps them under a name; Load/Reload discards temporary changes.'
                      }
                    />
                  </Stack>

                  {status && (
                    <Badge
                      variant={statusError ? "danger" : "success"}
                      size="xs"
                      leftIcon={statusError ? "AlertCircle" : "Check"}
                      onClick={() => reportStatus(null)}
                      title="Click to dismiss"
                    >
                      {status}
                    </Badge>
                  )}
                </Stack>

                {(activePresetReadonly || dirty) && (
                  <Stack direction="row" align="center" gap="2xs">
                    {activePresetReadonly && (
                      <Badge variant="warning" size="xs" leftIcon="Lock">
                        Read-only
                      </Badge>
                    )}
                    {dirty && (
                      <Badge variant="warning" size="xs">
                        Unsaved edits
                      </Badge>
                    )}
                  </Stack>
                )}
              </Stack>

              <SimpleSelect
                value={activePresetId}
                onChange={(id) => switchPreset(id)}
                options={presets.map((p) => ({
                  value: p.id,
                  label: p.readonly ? `${p.name} (read-only)` : p.name,
                }))}
                disabled={saving}
                size="sm"
                variant="filled"
                fullWidth
                aria-label="Prompt preset"
              />

              <Stack direction="row" align="center" gap="2xs" wrap>
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(e) => void handleImportStPreset(e)}
                />
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="RotateCcw"
                  onClick={reloadPreset}
                  disabled={saving}
                  title="Discard unsaved changes and reload the saved preset"
                >
                  Load/Reload
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  leftIcon="Save"
                  onClick={() => void savePreset()}
                  disabled={activePresetReadonly || !dirty || saving}
                >
                  Save
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="Copy"
                  onClick={savePresetAs}
                  disabled={saving}
                >
                  Save as New…
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="Upload"
                  onClick={() => importFileRef.current?.click()}
                  disabled={saving}
                  title="Import a BobbinLoom Prompt Preset or SillyTavern Chat Completion JSON file"
                >
                  Import Preset
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="Download"
                  onClick={handleExportPreset}
                  disabled={saving}
                  title={
                    dirty
                      ? "Export the current Working Prompt Config (including unsaved edits) as a Prompt Preset JSON file"
                      : "Export this Prompt Preset as a JSON file"
                  }
                >
                  Export
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="Pencil"
                  onClick={renamePreset}
                  disabled={activePresetReadonly || saving}
                >
                  Rename
                </Button>
                <Button
                  size="xs"
                  variant="danger"
                  leftIcon="Trash2"
                  onClick={removePreset}
                  disabled={activePresetReadonly || saving}
                >
                  Delete
                </Button>
              </Stack>
            </Stack>
          </Card>

          <Tabs
            tabs={CONTEXT_TABS.map((tab) => ({
              id: tab.value,
              label: tab.label,
              badge:
                tab.value === "sheet"
                  ? sheetDirty
                    ? `${format.sections.length} •`
                    : format.sections.length
                  : tab.value === "turn"
                    ? turnDirty
                      ? `${config.modules.turn.length} •`
                      : config.modules.turn.length
                    : imageDirty
                      ? "Modified"
                      : undefined,
            }))}
            activeTab={activeContextTab}
            onChange={setActiveContextTab}
            variant="underline"
            size="sm"
            ariaLabel="Prompt configuration sections"
          />
        </Stack>

        {activeContextTab === "sheet" ? (
          <CharacterFormatTab
            activePresetId={activePresetId}
            hasBaseline={!!activePreset}
            format={format}
            baselineFormat={baselineFormat}
            baselineSectionsByName={baselineSectionsByName}
            draggingFromIndex={
              dragState?.list === "sheet" ? dragState.fromIndex : null
            }
            overIndex={dragState?.list === "sheet" ? overIndex : null}
            setSectionRowRef={setSectionRowRef}
            onGripPointerDown={handleSectionGripPointerDown}
            onChangeSection={updateFormatSection}
            onRemoveSection={removeFormatSection}
            onAddSection={addFormatSection}
          />
        ) : activeContextTab === "image" ? (
          <ImageSettingsTab
            image={image}
            baseImage={baseImage}
            onUpdateImage={updateImage}
          />
        ) : (
          <TurnTimelineTab
            config={config}
            activePreset={activePreset}
            sortedModules={sortedModules}
            presetModulesById={presetModulesById}
            entryFilter={entryFilter}
            setEntryFilter={setEntryFilter}
            activeTextJsonMode={activeTextJsonMode}
            draggingFromIndex={
              dragState?.list === "turn" ? dragState.fromIndex : null
            }
            overIndex={dragState?.list === "turn" ? overIndex : null}
            setModuleRowRef={setModuleRowRef}
            onGripPointerDown={handleModuleGripPointerDown}
            onToggleModule={toggleModule}
            onOpenEditModule={openEditModule}
            onDeleteModule={deleteModule}
            onAddNewModule={addNewModule}
            onPersistPatch={persist}
            editingModule={editingModule}
            editModuleForm={editModuleForm}
            setEditModuleForm={setEditModuleForm}
            onCloseEditModule={() => setEditingModule(null)}
            onSaveEditModule={saveEditModule}
          />
        )}

        {dragGhost ? (
          <DragGhost x={dragGhost.x} y={dragGhost.y} name={dragGhost.name} />
        ) : null}
      </Stack>

      {dialog ? renderDialog() : null}
    </>
  );
}

export { PromptEditorPanel as PresetEditor };
