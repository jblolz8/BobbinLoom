import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  CharacterTemplate,
  LorebookSummary,
  ScenarioCard,
  ViewPreferences,
} from "../../../../schemas";
import type {
  CardGreetingOption,
  Persona,
  ResolvedSetupPreferences,
} from "../../../api";
import {
  SETUP_PREFERENCE_DEFAULTS,
  getViewPreferences,
  resolveSetupPreferences,
  updateViewPreferences,
} from "../../../api";
import { useTagTaxonomy } from "../../../hooks/useTagTaxonomy";
import {
  listProviderConnections,
  setCharacterTextProvider,
  setGenerationTextProvider,
  type ProviderConnection,
} from "../../../api/providers";
import { Badge, Button, Header, Modal, Stack, Tabs } from "../../base";
import { usePagination } from "../../../hooks/usePagination";
import type { ViewMode } from "../../library/CharacterLibrary";
import {
  filterLibraryEntries,
  groupByLineage,
  type CharacterSortOption,
  type SortDirection,
} from "../../../../engine/characterCards";
import {
  clampGreetingIndex,
  collectCharacterGreetings,
} from "../../../../engine/ccv2Interop";
import { PersonaStepPanel } from "./PersonaStepPanel";
import { ScenarioStepPanel } from "./ScenarioStepPanel";
import { CastStepPanel } from "./CastStepPanel";
import { SettingStepPanel } from "./SettingStepPanel";
import { GeneratingPlaythroughView } from "./GeneratingPlaythroughView";
import {
  defaultSetupForm,
  type SetupFormState,
} from "./setupFormDefaults";

export { defaultSetupForm, type SetupFormState };

export type SetupStepTab = "persona" | "scenario" | "cast" | "setting";

export type CreateNewPlaythroughViewProps = {
  open: boolean;
  onClose: () => void;
  personas: Persona[];
  selectedPersonaId: string;
  onSelectPersona: (id: string) => void;
  scenarioLibrary?: ScenarioCard[];
  selectedScenarioId?: string;
  onSelectScenario?: (id: string) => void;
  castLibrary: CharacterTemplate[];
  selectedCastIds: string[];
  onToggleCastId: (id: string) => void;
  setSelectedCastIds?: (ids: string[]) => void;
  lorebookLibrary: LorebookSummary[];
  selectedLorebookIds: string[];
  onToggleLorebookId: (id: string) => void;
  setSelectedLorebookIds?: (ids: string[]) => void;
  cardSettings: Array<{ title: string; scenario: string }>;
  setupForm: SetupFormState;
  onSetupFormChange: (updater: (f: SetupFormState) => SetupFormState) => void;
  generating: boolean;
  genError: string | null;
  genProgressPhase?: string | null;
  onGenerate: () => void;
  onCancelGenerate: () => void;
  onStartBlank: () => void;
  onStartFromCardGreeting?: (greeting: CardGreetingOption) => void;
  onBack: () => void;
  onOpenPersonaManager: () => void;
  onOpenScenarioManager?: () => void;
  onOpenLorebookManager: () => void;
  onOpenTagSettings?: () => void;
};

const EMPTY_SCENARIOS: ScenarioCard[] = [];

export function CreateNewPlaythroughView(props: CreateNewPlaythroughViewProps) {
  const {
    open,
    onClose,
    personas,
    selectedPersonaId,
    onSelectPersona,
    scenarioLibrary = EMPTY_SCENARIOS,
    selectedScenarioId = "",
    onSelectScenario,
    castLibrary,
    selectedCastIds,
    onToggleCastId,
    setSelectedCastIds,
    lorebookLibrary,
    selectedLorebookIds,
    onToggleLorebookId,
    setSelectedLorebookIds,
    cardSettings,
    setupForm,
    onSetupFormChange,
    generating,
    genError,
    genProgressPhase,
    onGenerate,
    onCancelGenerate,
    onStartBlank,
    onStartFromCardGreeting,
    onOpenPersonaManager,
    onOpenScenarioManager,
    onOpenLorebookManager,
    onOpenTagSettings,
  } = props;

  const titleId = useId();

  // Which text connection new playthroughs are generated with. The registry holds both the
  // connection list and the remembered choice, so the modal reads it on open: a fresh session
  // must open on the saved choice rather than on the default slot.
  const [textConnections, setTextConnections] = useState<ProviderConnection[]>(
    [],
  );
  const [activeTextProviderId, setActiveTextProviderId] = useState("");
  const [characterProviderId, setCharacterProviderId] = useState("");
  const [providerChoiceError, setProviderChoiceError] = useState<string | null>(
    null,
  );
  // Held in a ref so the registry read depends on `open` ALONE: the parent passes a fresh
  // callback every render, and re-running the effect would refetch on every keystroke.
  const onSetupFormChangeRef = useRef(onSetupFormChange);
  onSetupFormChangeRef.current = onSetupFormChange;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listProviderConnections()
      .then((registry) => {
        if (cancelled) return;
        setTextConnections(
          registry.connections.filter((c) => c.kind === "text"),
        );
        setActiveTextProviderId(registry.activeTextProviderId);
        setCharacterProviderId(registry.characterTextProviderId ?? "");
        const stored = registry.generationTextProviderId ?? "";
        if (stored)
          onSetupFormChangeRef.current((f) =>
            f.providerId === "" ? { ...f, providerId: stored } : f,
          );
      })
      .catch(() => {
        /* the list degrades to the default slot; generation still falls back server-side */
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const textProviderOptions = useMemo(() => {
    const options = [
      { value: "", label: "Current active text provider" },
      ...textConnections.map((c) => ({
        value: c.id,
        label: `${c.label}${c.model ? ` — ${c.model}` : ""}${c.id === activeTextProviderId ? " (active)" : ""}`,
      })),
    ];
    if (
      setupForm.providerId &&
      !textConnections.some((c) => c.id === setupForm.providerId)
    ) {
      options.push({
        value: setupForm.providerId,
        label: `${setupForm.providerId} (not found)`,
      });
    }
    return options;
  }, [textConnections, activeTextProviderId, setupForm.providerId]);

  const textProviderLabel = useMemo(() => {
    if (!setupForm.providerId) return "Active connection";
    return (
      textConnections.find((c) => c.id === setupForm.providerId)?.label ??
      `${setupForm.providerId} (not found)`
    );
  }, [setupForm.providerId, textConnections]);

  const characterProviderOptions = useMemo(() => {
    const options = [
      { value: "", label: "Current active text provider" },
      ...textConnections.map((c) => ({
        value: c.id,
        label: `${c.label}${c.model ? ` - ${c.model}` : ""}${c.id === activeTextProviderId ? " (active)" : ""}`,
      })),
    ];
    if (
      characterProviderId &&
      !textConnections.some((c) => c.id === characterProviderId)
    ) {
      options.push({
        value: characterProviderId,
        label: `${characterProviderId} (not found)`,
      });
    }
    return options;
  }, [textConnections, activeTextProviderId, characterProviderId]);

  const handleCharacterProviderChange = (id: string) => {
    setCharacterProviderId(id);
    setProviderChoiceError(null);
    setCharacterTextProvider(id === "" ? null : id).catch(() =>
      setProviderChoiceError(
        "Could not remember that choice - it will still be used for this generation.",
      ),
    );
  };

  const handleProviderChange = (id: string) => {
    onSetupFormChange((f) => ({ ...f, providerId: id }));
    setProviderChoiceError(null);
    setGenerationTextProvider(id === "" ? null : id).catch(() =>
      setProviderChoiceError(
        "Could not remember that choice — it will still be used for this generation.",
      ),
    );
  };

  const [activeTab, setActiveTab] = useState<SetupStepTab>("persona");
  const [castSearch, setCastSearch] = useState("");
  const [sortBy, setSortByState] = useState<CharacterSortOption>(
    SETUP_PREFERENCE_DEFAULTS.castSortBy,
  );
  const [sortDirection, setSortDirectionState] = useState<SortDirection>(
    SETUP_PREFERENCE_DEFAULTS.castSortDir,
  );
  const [sidebarViewMode, setSidebarViewMode] = useState<"grouped" | "flat">(
    "grouped",
  );
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(
    new Set(),
  );

  const setupTouchedRef = useRef(false);

  const writeSetupPreference = (patch: ViewPreferences["setup"]) => {
    setupTouchedRef.current = true;
    void updateViewPreferences({ setup: patch }).catch(() => {
      /* The next read reconciles; a failed write must not break the control. */
    });
  };

  const setSortBy = (option: CharacterSortOption) => {
    const nextDir: SortDirection =
      option === "createdAt" || option === "updatedAt" ? "desc" : "asc";
    setSortByState(option);
    setSortDirectionState(nextDir);
    writeSetupPreference({ castSortBy: option, castSortDir: nextDir });
  };

  const toggleSortDirection = () => {
    const nextDir: SortDirection = sortDirection === "asc" ? "desc" : "asc";
    setSortDirectionState(nextDir);
    writeSetupPreference({ castSortDir: nextDir });
  };

  const taxonomyConfig = useTagTaxonomy(open);

  const [viewMode, setViewModeState] = useState<ViewMode>(
    SETUP_PREFERENCE_DEFAULTS.castViewMode,
  );

  const setViewMode = (mode: ViewMode) => {
    setViewModeState(mode);
    writeSetupPreference({ castViewMode: mode });
  };

  const [showLorebooks, setShowLorebooksState] = useState<boolean>(
    SETUP_PREFERENCE_DEFAULTS.showLorebooks,
  );

  const setShowLorebooks = (nextOpen: boolean) => {
    setShowLorebooksState(nextOpen);
    writeSetupPreference({ showLorebooks: nextOpen });
  };

  const applySetupPreferences = (prefs: ResolvedSetupPreferences) => {
    setSortByState(prefs.castSortBy);
    setSortDirectionState(prefs.castSortDir);
    setViewModeState(prefs.castViewMode);
    setShowLorebooksState(prefs.showLorebooks);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const preferences = await getViewPreferences();
      if (cancelled || setupTouchedRef.current) return;
      applySetupPreferences(resolveSetupPreferences(preferences));
    })().catch(() => {
      /* A failed read leaves the defaults; the next load tries again. */
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const returningFromSubModalRef = useRef(false);

  useEffect(() => {
    if (open) {
      if (returningFromSubModalRef.current) {
        returningFromSubModalRef.current = false;
      } else {
        setActiveTab("persona");
      }
    }
  }, [open]);

  const allTagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of castLibrary) {
      for (const tag of t.tags ?? []) {
        const norm = tag.trim().toLowerCase();
        if (norm) {
          map.set(norm, (map.get(norm) ?? 0) + 1);
        }
      }
    }
    return [...map.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [castLibrary]);

  const activeFilterTags = useMemo(() => {
    return castSearch
      .split(/\s+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.startsWith("tag:") && t.length > 4)
      .map((t) => t.slice(4));
  }, [castSearch]);

  function toggleTag(tag: string) {
    const normTag = tag.trim().toLowerCase().replace(/\s+/g, "_");
    const tagToken = `tag:${normTag}`;
    const tokens = castSearch.split(/\s+/).filter(Boolean);
    const existingIdx = tokens.findIndex((t) => {
      const low = t.toLowerCase();
      return low === tagToken || low === `tag:${tag.toLowerCase()}`;
    });
    let next: string[];
    if (existingIdx >= 0) {
      next = tokens.filter((_, i) => i !== existingIdx);
    } else {
      next = [...tokens, tagToken];
    }
    setCastSearch(next.join(" "));
  }

  function removeFilterTag(tag: string) {
    const normTag = tag.trim().toLowerCase().replace(/\s+/g, "_");
    const tagToken = `tag:${normTag}`;
    const tokens = castSearch.split(/\s+/).filter(Boolean);
    const next = tokens.filter((t) => {
      const low = t.toLowerCase();
      return low !== tagToken && low !== `tag:${tag.toLowerCase()}`;
    });
    setCastSearch(next.join(" "));
  }

  function toggleCategoryCollapse(categoryId: string) {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  }

  const filteredCast = useMemo(() => {
    return filterLibraryEntries(castLibrary, castSearch);
  }, [castLibrary, castSearch]);

  const castGroups = useMemo(() => {
    return groupByLineage(filteredCast, sortBy, sortDirection);
  }, [filteredCast, sortBy, sortDirection]);

  const castPager = usePagination({
    items: castGroups,
    persistAs: "setupCast",
    resetDeps: [open, castSearch, sortBy, sortDirection],
  });

  const selectedPersona = useMemo(() => {
    return personas.find((p) => p.id === selectedPersonaId);
  }, [personas, selectedPersonaId]);

  const selectedScenario = useMemo(() => {
    return scenarioLibrary.find((s) => s.id === selectedScenarioId) ?? null;
  }, [scenarioLibrary, selectedScenarioId]);

  const selectedCastTemplates = useMemo(() => {
    return castLibrary.filter((t) => selectedCastIds.includes(t.id));
  }, [castLibrary, selectedCastIds]);

  // Auto-select linked lorebooks when cast member(s) with `linkedLorebookIds` are selected.
  // Track processed `(castId, lorebookId)` pairs so newly arriving lorebooks still auto-select
  // after a warm cache while manually unchecking a previously seen lorebook is always respected.
  const autoLinkedCastPairsRef = useRef<Set<string>>(new Set());
  const selectedLorebookIdsRef = useRef(selectedLorebookIds);
  selectedLorebookIdsRef.current = selectedLorebookIds;
  const setSelectedLorebookIdsRef = useRef(setSelectedLorebookIds);
  setSelectedLorebookIdsRef.current = setSelectedLorebookIds;
  const onToggleLorebookIdRef = useRef(onToggleLorebookId);
  onToggleLorebookIdRef.current = onToggleLorebookId;
  const selectedCastTemplatesRef = useRef(selectedCastTemplates);
  selectedCastTemplatesRef.current = selectedCastTemplates;
  const setupFormRef = useRef(setupForm);
  setupFormRef.current = setupForm;

  useEffect(() => {
    if (!open) {
      autoLinkedCastPairsRef.current.clear();
      return;
    }
    const currentCastSet = new Set(selectedCastIds);
    for (const pairKey of autoLinkedCastPairsRef.current) {
      const sepIdx = pairKey.indexOf(":");
      const castId = sepIdx === -1 ? pairKey : pairKey.slice(0, sepIdx);
      if (!currentCastSet.has(castId)) {
        autoLinkedCastPairsRef.current.delete(pairKey);
      }
    }
    if (lorebookLibrary.length === 0) return;

    const existingLorebookIds = new Set(lorebookLibrary.map((lb) => lb.id));
    const currentSelectedLbs = selectedLorebookIdsRef.current;
    const toAdd: string[] = [];

    for (const castId of selectedCastIds) {
      const tpl = castLibrary.find((t) => t.id === castId);
      if (!tpl) continue;
      for (const lbId of tpl.linkedLorebookIds ?? []) {
        if (!existingLorebookIds.has(lbId)) continue;
        const pairKey = `${castId}:${lbId}`;
        if (autoLinkedCastPairsRef.current.has(pairKey)) continue;
        autoLinkedCastPairsRef.current.add(pairKey);
        if (!currentSelectedLbs.includes(lbId) && !toAdd.includes(lbId)) {
          toAdd.push(lbId);
        }
      }
    }

    if (toAdd.length > 0) {
      const next = [...currentSelectedLbs, ...toAdd];
      selectedLorebookIdsRef.current = next;
      if (setSelectedLorebookIdsRef.current) {
        setSelectedLorebookIdsRef.current(next);
      } else {
        for (const id of toAdd) {
          onToggleLorebookIdRef.current(id);
        }
      }
    }
  }, [open, selectedCastIds, castLibrary, lorebookLibrary]);

  // Auto-select linked lorebooks when a Scenario Card is selected, and swap/clean
  // auto-contributed lorebooks when switching or clearing the Scenario without
  // removing Cast-linked or manually-added lorebooks.
  const autoScenarioLorebooksRef = useRef<{
    scenarioId: string;
    addedIds: string[];
    seenLinkIds: Set<string>;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      autoScenarioLorebooksRef.current = null;
      return;
    }
    if (selectedScenarioId && !selectedScenario) {
      return;
    }
    if (
      (selectedScenario?.linkedLorebookIds?.length ?? 0) > 0 &&
      lorebookLibrary.length === 0
    ) {
      return;
    }

    const existingLorebookIds = new Set(lorebookLibrary.map((lb) => lb.id));
    const currentSelectedLbs = selectedLorebookIdsRef.current;
    const nextScenarioLinked = (selectedScenario?.linkedLorebookIds ?? []).filter(
      (id) => existingLorebookIds.has(id),
    );

    // Same scenario already processed: still pick up any newly arrived linked lorebooks
    // that were not in the warm cache on render #1, without re-adding manually unchecked ones.
    if (autoScenarioLorebooksRef.current?.scenarioId === selectedScenarioId) {
      const seen = autoScenarioLorebooksRef.current.seenLinkIds;
      const newlyAvailable = nextScenarioLinked.filter((id) => !seen.has(id));
      if (newlyAvailable.length === 0) return;

      const toAdd: string[] = [];
      for (const id of newlyAvailable) {
        seen.add(id);
        if (!currentSelectedLbs.includes(id) && !toAdd.includes(id)) {
          toAdd.push(id);
          autoScenarioLorebooksRef.current.addedIds.push(id);
        }
      }
      if (toAdd.length > 0) {
        const nextList = [...currentSelectedLbs, ...toAdd];
        selectedLorebookIdsRef.current = nextList;
        if (setSelectedLorebookIdsRef.current) {
          setSelectedLorebookIdsRef.current(nextList);
        } else {
          for (const id of toAdd) {
            onToggleLorebookIdRef.current(id);
          }
        }
      }
      return;
    }

    const prevAdded = autoScenarioLorebooksRef.current?.addedIds ?? [];
    const castLinkedSet = new Set<string>();
    for (const tpl of selectedCastTemplatesRef.current) {
      for (const lbId of tpl.linkedLorebookIds ?? []) {
        castLinkedSet.add(lbId);
      }
    }

    const toRemoveSet = new Set(
      prevAdded.filter((id) => !castLinkedSet.has(id)),
    );
    const remaining = currentSelectedLbs.filter((id) => !toRemoveSet.has(id));
    const toAdd = nextScenarioLinked.filter((id) => !remaining.includes(id));

    autoScenarioLorebooksRef.current = {
      scenarioId: selectedScenarioId,
      addedIds: [...toAdd],
      seenLinkIds: new Set(nextScenarioLinked),
    };

    const nextList = [...remaining, ...toAdd];
    const changed =
      nextList.length !== currentSelectedLbs.length ||
      nextList.some((id, idx) => id !== currentSelectedLbs[idx]);
    if (changed) {
      selectedLorebookIdsRef.current = nextList;
      if (setSelectedLorebookIdsRef.current) {
        setSelectedLorebookIdsRef.current(nextList);
      } else {
        for (const id of currentSelectedLbs) {
          if (!nextList.includes(id)) onToggleLorebookIdRef.current(id);
        }
        for (const id of nextList) {
          if (!currentSelectedLbs.includes(id))
            onToggleLorebookIdRef.current(id);
        }
      }
    }
  }, [open, selectedScenarioId, selectedScenario, lorebookLibrary]);

  // Pre-seed playthrough tags and suggest Title from the selected Scenario Card
  // without clobbering user-typed titles or manual tags.
  const autoScenarioMetaRef = useRef<{
    scenarioId: string;
    addedTags: string[];
    suggestedTitle: string | null;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      autoScenarioMetaRef.current = null;
      return;
    }
    if (selectedScenarioId && !selectedScenario) {
      return;
    }
    if (autoScenarioMetaRef.current?.scenarioId === selectedScenarioId) {
      return;
    }

    const currentForm = setupFormRef.current;
    const prevMeta = autoScenarioMetaRef.current;
    const prevAddedTags = new Set(prevMeta?.addedTags ?? []);
    const prevSuggestedTitle = prevMeta?.suggestedTitle ?? null;

    const currentTags = currentForm.tags ?? [];
    const remainingTags = currentTags.filter((t) => !prevAddedTags.has(t));
    const nextScenarioTags = Array.from(
      new Set(
        (selectedScenario?.tags ?? [])
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    const newlyAddedTags = nextScenarioTags.filter(
      (t) => !remainingTags.includes(t),
    );
    const shouldUpdateTitle =
      currentForm.name.trim() === "" ||
      (prevSuggestedTitle !== null && currentForm.name === prevSuggestedTitle);
    const nextSuggestedTitle = shouldUpdateTitle
      ? (selectedScenario?.name ?? null)
      : null;

    autoScenarioMetaRef.current = {
      scenarioId: selectedScenarioId,
      addedTags: newlyAddedTags,
      suggestedTitle: nextSuggestedTitle,
    };

    const nextTags = [...remainingTags, ...newlyAddedTags];
    const tagsChanged =
      nextTags.length !== currentTags.length ||
      nextTags.some((t, idx) => t !== currentTags[idx]);
    const nextName = shouldUpdateTitle
      ? (selectedScenario?.name ?? "")
      : currentForm.name;
    const nameChanged = nextName !== currentForm.name;

    if (tagsChanged || nameChanged) {
      onSetupFormChangeRef.current((f) => {
        const fTags = f.tags ?? [];
        const fRemaining = fTags.filter((t) => !prevAddedTags.has(t));
        const fAdded = nextScenarioTags.filter(
          (t) => !fRemaining.includes(t),
        );
        const fShouldUpdateTitle =
          f.name.trim() === "" ||
          (prevSuggestedTitle !== null && f.name === prevSuggestedTitle);
        return {
          ...f,
          ...(fShouldUpdateTitle ? { name: selectedScenario?.name ?? "" } : {}),
          tags: [...fRemaining, ...fAdded],
        };
      });
    }
  }, [open, selectedScenarioId, selectedScenario]);

  const scenarioGreetingOption = useMemo(() => {
    if (!selectedScenario) return null;
    const greetings = collectCharacterGreetings(selectedScenario);
    return greetings.length > 0
      ? { scenario: selectedScenario, greetings }
      : null;
  }, [selectedScenario]);

  const greetingCastOptions = useMemo(() => {
    return selectedCastTemplates
      .map((template) => ({
        template,
        greetings: collectCharacterGreetings(template),
      }))
      .filter((item) => item.greetings.length > 0);
  }, [selectedCastTemplates]);

  const unifiedGreetingSources = useMemo(() => {
    const list: Array<
      | {
          kind: "scenario";
          key: string;
          scenario: ScenarioCard;
          greetings: string[];
        }
      | {
          kind: "character";
          key: string;
          template: CharacterTemplate;
          greetings: string[];
        }
    > = [];
    if (scenarioGreetingOption) {
      list.push({
        kind: "scenario",
        key: `scenario:${scenarioGreetingOption.scenario.id}`,
        scenario: scenarioGreetingOption.scenario,
        greetings: scenarioGreetingOption.greetings,
      });
    }
    for (const opt of greetingCastOptions) {
      list.push({
        kind: "character",
        key: `character:${opt.template.id}`,
        template: opt.template,
        greetings: opt.greetings,
      });
    }
    return list;
  }, [scenarioGreetingOption, greetingCastOptions]);

  const [selectedGreetingSourceKey, setSelectedGreetingSourceKey] =
    useState("");
  const [selectedGreetingIndex, setSelectedGreetingIndex] = useState(0);
  const selectedGreetingSourceKeyRef = useRef(selectedGreetingSourceKey);
  selectedGreetingSourceKeyRef.current = selectedGreetingSourceKey;

  const effectiveGreetingSource = useMemo(() => {
    if (unifiedGreetingSources.length === 0) return null;
    return (
      unifiedGreetingSources.find(
        (src) => src.key === selectedGreetingSourceKey,
      ) ?? unifiedGreetingSources[0]
    );
  }, [unifiedGreetingSources, selectedGreetingSourceKey]);

  const effectiveGreetingSourceKey = effectiveGreetingSource?.key ?? "";
  const effectiveGreetingCount = effectiveGreetingSource?.greetings.length ?? 0;

  // When the selected Scenario changes, default to the new Scenario's first greeting
  // if it has greetings; otherwise reset any stale Scenario greeting key/index.
  // Also reset index whenever the effective greeting source changes (e.g. the same
  // Scenario ID loses or regains greetings in-place) and clamp if greetings shrink.
  const prevScenarioIdForGreetingRef = useRef(selectedScenarioId);
  const prevEffectiveGreetingSourceKeyRef = useRef(effectiveGreetingSourceKey);
  useEffect(() => {
    const prevEffectiveKey = prevEffectiveGreetingSourceKeyRef.current;
    const scenarioChanged =
      prevScenarioIdForGreetingRef.current !== selectedScenarioId;
    const sourceKeyChanged = prevEffectiveKey !== effectiveGreetingSourceKey;

    prevScenarioIdForGreetingRef.current = selectedScenarioId;
    prevEffectiveGreetingSourceKeyRef.current = effectiveGreetingSourceKey;

    if (scenarioChanged) {
      if (scenarioGreetingOption) {
        setSelectedGreetingSourceKey(
          `scenario:${scenarioGreetingOption.scenario.id}`,
        );
        setSelectedGreetingIndex(0);
      } else if (
        !selectedGreetingSourceKeyRef.current ||
        selectedGreetingSourceKeyRef.current.startsWith("scenario:")
      ) {
        setSelectedGreetingSourceKey("");
        setSelectedGreetingIndex(0);
      }
      return;
    }

    if (sourceKeyChanged) {
      const involvesScenario =
        prevEffectiveKey.startsWith("scenario:") ||
        effectiveGreetingSourceKey.startsWith("scenario:") ||
        selectedGreetingSourceKeyRef.current.startsWith("scenario:");
      if (
        selectedGreetingSourceKeyRef.current &&
        !unifiedGreetingSources.some(
          (src) => src.key === selectedGreetingSourceKeyRef.current,
        )
      ) {
        setSelectedGreetingSourceKey("");
      }
      if (involvesScenario) {
        setSelectedGreetingIndex(0);
        return;
      }
    }

    if (effectiveGreetingCount > 0) {
      setSelectedGreetingIndex((prev) =>
        clampGreetingIndex(prev, effectiveGreetingCount),
      );
    }
  }, [
    selectedScenarioId,
    scenarioGreetingOption,
    effectiveGreetingSourceKey,
    effectiveGreetingCount,
    unifiedGreetingSources,
  ]);

  const effectiveGreetingIndex = effectiveGreetingSource
    ? clampGreetingIndex(
        selectedGreetingIndex,
        effectiveGreetingSource.greetings.length,
      )
    : 0;

  const selectedCastCount = selectedCastIds.length;
  const selectedLorebookCount = selectedLorebookIds.length;

  function handleSelectAllFilteredCast() {
    const selectable = filteredCast
      .filter((t) => t.format !== "ccv2")
      .map((t) => t.id);
    if (setSelectedCastIds) {
      const next = Array.from(new Set([...selectedCastIds, ...selectable]));
      setSelectedCastIds(next);
    } else {
      selectable.forEach((id) => {
        if (!selectedCastIds.includes(id)) onToggleCastId(id);
      });
    }
  }

  function handleClearCast() {
    if (setSelectedCastIds) {
      setSelectedCastIds([]);
    } else {
      selectedCastIds.forEach((id) => onToggleCastId(id));
    }
  }

  if (!open) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissDisabled={generating}
      size="wide"
      fullScreenMobile
      ariaLabelledBy={titleId}
    >
      <Header
        variant="modal"
        title="Create New Playthrough"
        titleId={titleId}
        bordered
        actions={
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            leftIcon="X"
            tooltip="Close"
            tooltipSide="bottom"
            onClick={onClose}
            disabled={generating}
            aria-label="Close setup"
          />
        }
      />

      {generating ? (
        <Modal.Body>
          <Modal.Content>
            <GeneratingPlaythroughView
              openingMode={setupForm.openingMode}
              genProgressPhase={genProgressPhase}
              personaName={selectedPersona?.name || "None"}
              scenarioName={selectedScenario?.name ?? null}
              selectedCastCount={selectedCastCount}
              selectedLorebookCount={selectedLorebookCount}
              textProviderLabel={textProviderLabel}
              onCancelGenerate={onCancelGenerate}
            />
          </Modal.Content>
        </Modal.Body>
      ) : (
        <>
          <Tabs<SetupStepTab>
            variant="segmented"
            size="sm"
            fullWidth
            activeTab={activeTab}
            onChange={setActiveTab}
            ariaLabel="Setup Steps"
            tabs={[
              {
                id: "persona",
                icon: "User",
                label: "1. Persona",
                badge: selectedPersona ? (
                  <Stack inline hideBelow="sm">
                    <Badge
                      variant="accent"
                      size="xs"
                      pill
                      truncate
                      maxWidth={110}
                    >
                      {selectedPersona.name}
                    </Badge>
                  </Stack>
                ) : undefined,
              },
              {
                id: "scenario",
                icon: "Compass",
                label: "2. Scenario",
                badge: selectedScenario ? (
                  <Stack inline hideBelow="sm">
                    <Badge
                      variant="accent"
                      size="xs"
                      pill
                      truncate
                      maxWidth={110}
                    >
                      {selectedScenario.name}
                    </Badge>
                  </Stack>
                ) : undefined,
              },
              {
                id: "cast",
                icon: "Users",
                label: "3. Cast",
                badge: (
                  <Badge
                    variant={selectedCastCount > 0 ? "accent" : "neutral"}
                    size="xs"
                    pill
                  >
                    {selectedCastCount}
                  </Badge>
                ),
              },
              {
                id: "setting",
                icon: "BookOpen",
                label: "4. Setting",
                badge:
                  selectedLorebookCount > 0 ? (
                    <Badge variant="accent" size="xs" pill>
                      {selectedLorebookCount}
                    </Badge>
                  ) : undefined,
              },
            ]}
          />

          <Modal.Body>
            <Modal.Content className="is-modal">
              <Tabs.Panel active={activeTab === "persona"}>
                {activeTab === "persona" ? (
                  <PersonaStepPanel
                    personas={personas}
                    selectedPersonaId={selectedPersonaId}
                    onSelectPersona={onSelectPersona}
                    onOpenPersonaManager={
                      onOpenPersonaManager
                        ? () => {
                            returningFromSubModalRef.current = true;
                            onOpenPersonaManager();
                          }
                        : undefined
                    }
                  />
                ) : null}
              </Tabs.Panel>

              <Tabs.Panel active={activeTab === "scenario"}>
                {activeTab === "scenario" ? (
                  <ScenarioStepPanel
                    scenarios={scenarioLibrary}
                    selectedScenarioId={selectedScenarioId}
                    onSelectScenario={(id) => onSelectScenario?.(id)}
                    taxonomyConfig={taxonomyConfig}
                    onOpenScenarioManager={
                      onOpenScenarioManager
                        ? () => {
                            returningFromSubModalRef.current = true;
                            onOpenScenarioManager();
                          }
                        : undefined
                    }
                  />
                ) : null}
              </Tabs.Panel>

              <Tabs.Panel active={activeTab === "cast"}>
                {activeTab === "cast" ? (
                  <CastStepPanel
                    castLibraryCount={castLibrary.length}
                    filteredCastCount={filteredCast.length}
                    paginatedCastGroups={castPager.pageItems}
                    selectedCastIds={selectedCastIds}
                    selectedCastTemplates={selectedCastTemplates}
                    onToggleCastId={onToggleCastId}
                    onSelectAllFilteredCast={handleSelectAllFilteredCast}
                    onClearCast={handleClearCast}
                    castSearch={castSearch}
                    onChangeCastSearch={setCastSearch}
                    sortBy={sortBy}
                    onChangeSortBy={setSortBy}
                    sortDirection={sortDirection}
                    onToggleSortDirection={toggleSortDirection}
                    viewMode={viewMode}
                    onChangeViewMode={setViewMode}
                    taxonomyConfig={taxonomyConfig}
                    allTagCounts={allTagCounts}
                    activeFilterTags={activeFilterTags}
                    onToggleTag={toggleTag}
                    onRemoveFilterTag={removeFilterTag}
                    sidebarViewMode={sidebarViewMode}
                    onChangeSidebarViewMode={setSidebarViewMode}
                    collapsedCategories={collapsedCategories}
                    onToggleCategoryCollapse={toggleCategoryCollapse}
                    page={castPager.page}
                    pageSize={castPager.pageSize}
                    totalItems={castPager.totalItems}
                    totalPages={castPager.totalPages}
                    onPageChange={castPager.setPage}
                    onPageSizeChange={castPager.setPageSize}
                    onCommitCustomPageSize={castPager.commitCustomPageSize}
                    onOpenTagSettings={
                      onOpenTagSettings
                        ? () => {
                            returningFromSubModalRef.current = true;
                            onOpenTagSettings();
                          }
                        : undefined
                    }
                  />
                ) : null}
              </Tabs.Panel>

              <Tabs.Panel active={activeTab === "setting"}>
                {activeTab === "setting" ? (
                  <SettingStepPanel
                    lorebookLibrary={lorebookLibrary}
                    selectedLorebookIds={selectedLorebookIds}
                    onToggleLorebookId={onToggleLorebookId}
                    onOpenLorebookManager={
                      onOpenLorebookManager
                        ? () => {
                            returningFromSubModalRef.current = true;
                            onOpenLorebookManager();
                          }
                        : undefined
                    }
                    showLorebooks={showLorebooks}
                    onChangeShowLorebooks={setShowLorebooks}
                    selectedScenario={selectedScenario}
                    onChangeScenarioStep={() => setActiveTab("scenario")}
                    taxonomyConfig={taxonomyConfig}
                    cardSettings={cardSettings}
                    setupForm={setupForm}
                    onSetupFormChange={onSetupFormChange}
                    textProviderOptions={textProviderOptions}
                    onProviderChange={handleProviderChange}
                    characterProviderId={characterProviderId}
                    characterProviderOptions={characterProviderOptions}
                    onCharacterProviderChange={handleCharacterProviderChange}
                    providerChoiceError={providerChoiceError}
                    genError={genError}
                    onGenerate={onGenerate}
                    onStartBlank={onStartBlank}
                    scenarioGreetingOption={scenarioGreetingOption}
                    greetingCastOptions={greetingCastOptions}
                    selectedGreetingSourceKey={
                      effectiveGreetingSource?.key ?? ""
                    }
                    onSelectGreetingSourceKey={(key) => {
                      setSelectedGreetingSourceKey(key);
                      setSelectedGreetingIndex(0);
                    }}
                    selectedGreetingIndex={effectiveGreetingIndex}
                    onSelectGreetingIndex={setSelectedGreetingIndex}
                    selectedPersonaName={selectedPersona?.name ?? "User"}
                  />
                ) : null}
              </Tabs.Panel>
            </Modal.Content>
          </Modal.Body>

          <Modal.Footer>
            {activeTab === "persona" ? (
              <Stack
                direction="row"
                align="center"
                justify="end"
                gap="sm"
                fullWidth
              >
                <Button
                  variant="primary"
                  size="sm"
                  rightIcon="ArrowRight"
                  onClick={() => setActiveTab("scenario")}
                >
                  Next: Choose Scenario
                </Button>
              </Stack>
            ) : null}

            {activeTab === "scenario" ? (
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="sm"
                wrap
                fullWidth
              >
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon="ArrowLeft"
                  onClick={() => setActiveTab("persona")}
                >
                  Back: Persona
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  rightIcon="ArrowRight"
                  onClick={() => setActiveTab("cast")}
                >
                  Next: Choose Cast
                </Button>
              </Stack>
            ) : null}

            {activeTab === "cast" ? (
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="sm"
                wrap
                fullWidth
              >
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon="ArrowLeft"
                  onClick={() => setActiveTab("scenario")}
                >
                  Back: Scenario
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  rightIcon="ArrowRight"
                  onClick={() => setActiveTab("setting")}
                >
                  Next: Setting
                </Button>
              </Stack>
            ) : null}

            {activeTab === "setting" ? (
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="sm"
                wrap
                fullWidth
              >
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon="ArrowLeft"
                  onClick={() => setActiveTab("cast")}
                >
                  Back: Cast
                </Button>

                <Stack direction="row" align="center" gap="sm" wrap>
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon="FilePlus"
                    onClick={onStartBlank}
                    disabled={generating}
                    title="Start immediately with selected cast without generating scenario text"
                  >
                    Start Blank
                  </Button>
                  {effectiveGreetingSource && onStartFromCardGreeting ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon="MessageSquare"
                      onClick={() => {
                        if (effectiveGreetingSource.kind === "scenario") {
                          onStartFromCardGreeting({
                            source: "scenario",
                            scenarioId: effectiveGreetingSource.scenario.id,
                            greetingIndex: effectiveGreetingIndex,
                          });
                        } else {
                          onStartFromCardGreeting({
                            source: "character",
                            characterTemplateId:
                              effectiveGreetingSource.template.id,
                            greetingIndex: effectiveGreetingIndex,
                          });
                        }
                      }}
                      disabled={generating}
                      title="Start immediately with the selected card greeting (skips AI opening generation)"
                    >
                      Start from Card Greeting
                    </Button>
                  ) : null}
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon="Wand2"
                    onClick={onGenerate}
                    isLoading={generating}
                  >
                    Generate Scenario
                  </Button>
                </Stack>
              </Stack>
            ) : null}
          </Modal.Footer>
        </>
      )}
    </Modal>
  );
}
