import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ImageApiStyle,
  ProviderKind,
  ViewPreferences,
} from "../../../schemas";
import {
  IMAGE_DIALECTS,
  isImageFeatureSupported,
  normalizeImageBaseUrl,
  resolveImageDialect,
} from "../../../schemas/imageDialects";
import {
  DEFAULT_PROVIDER_TEST_PROMPT,
  resolveTextProviderSource,
  TEXT_PROVIDER_SOURCES,
} from "../../../schemas/textProviderSources";
import {
  type ConnectionModelsResult,
  type ConnectionTestResponseResult,
  createProviderConnection,
  deleteProviderConnection,
  duplicateProviderConnection,
  fetchProviderModels,
  getProviderApiKey,
  type ProviderConnection,
  type ProviderConnectionPayload,
  type ProviderModelCapabilities,
  setActiveProviderConnection,
  setProviderTestPrompt,
  testProviderResponse,
  updateProviderConnection,
  updateViewPreferences,
} from "../../api";
import { useProviderRegistry } from "../../hooks/useProviderRegistry";
import { usePreferencesStore } from "../../stores/preferencesStore";
import {
  type ApiKeyIntent,
  apiKeyPayloadFromIntent,
  isConnectionDraftDirty,
} from "../../utils/connectionDraft";
import { Badge, Stack, StatusMessage, Text } from "../base";
import { ConfirmModal } from "../common";
import type { ApiKeyFieldProps } from "./providers/ApiKeyField";
import type { EditorStatusMessage } from "./providers/ConnectionEditorShell";
import { ImageConnectionEditor } from "./providers/ImageConnectionEditor";
import {
  ProviderConnectionList,
  type ProviderSortBy,
  type SortDirection,
} from "./providers/ProviderConnectionList";
import {
  AI_TASK_OVERRIDE_DESCRIPTORS,
  getTaskOverrideId,
} from "./providers/providerOverrideDescriptors";
import { TextConnectionEditor } from "./providers/TextConnectionEditor";

type EditorState =
  | { mode: "closed" }
  | { mode: "create" }
  | { mode: "edit"; connection: ProviderConnection };

const SORT_LEAVES: Record<
  ProviderKind,
  { by: "sortByText" | "sortByImage"; dir: "sortDirText" | "sortDirImage" }
> = {
  text: { by: "sortByText", dir: "sortDirText" },
  image: { by: "sortByImage", dir: "sortDirImage" },
};

function sortPreferencePatch(
  kind: ProviderKind,
  sortBy: ProviderSortBy,
  sortDir: SortDirection,
): NonNullable<ViewPreferences["providers"]> {
  const patch: NonNullable<ViewPreferences["providers"]> = {};
  patch[SORT_LEAVES[kind].by] = sortBy;
  patch[SORT_LEAVES[kind].dir] = sortDir;
  return patch;
}

const emptyForm = (kind: ProviderKind): ProviderConnectionPayload =>
  kind === "image"
    ? {
        kind: "image",
        label: "",
        baseUrl: "",
        model: "",
        apiStyle: "openai",
        safeMode: false,
        size: "auto",
        aspectRatio: "",
        promptProviderId: null,
        stylePreset: "",
        hideWatermark: false,
        variants: 1,
        regionsEnabled: true,
        regionDirection: "Horizontal",
        temperature: 0.8,
        maxTokens: 1200,
        contextWindow: 32768,
      }
    : {
        kind: "text",
        label: "",
        baseUrl: "",
        model: "",
        textSource: "openai_compatible",
        temperature: 0.8,
        maxTokens: 1200,
        contextWindow: 32768,
      };

const formFromConnection = (
  c: ProviderConnection,
): ProviderConnectionPayload =>
  c.kind === "image"
    ? {
        kind: "image",
        label: c.label,
        baseUrl: c.baseUrl,
        model: c.model,
        apiStyle: resolveImageDialect(c.apiStyle),
        safeMode: c.safeMode ?? false,
        size: c.size ?? "auto",
        aspectRatio: c.aspectRatio ?? "",
        promptProviderId: c.promptProviderId ?? null,
        stylePreset: c.stylePreset ?? "",
        hideWatermark: c.hideWatermark ?? false,
        variants: c.variants ?? 1,
        seed: c.seed,
        steps: c.steps,
        cfgScale: c.cfgScale,
        sampler: c.sampler,
        scheduler: c.scheduler,
        timeoutMs: c.timeoutMs,
        regionsEnabled: c.regionsEnabled,
        regionDirection: c.regionDirection,
        temperature: c.temperature,
        maxTokens: c.maxTokens,
        contextWindow: c.contextWindow,
      }
    : {
        kind: "text",
        label: c.label,
        baseUrl: c.baseUrl,
        model: c.model,
        textSource: resolveTextProviderSource(c.textSource, c.baseUrl),
        timeoutMs: c.timeoutMs,
        topP: c.topP,
        minP: c.minP,
        topA: c.topA,
        topK: c.topK,
        frequencyPenalty: c.frequencyPenalty,
        presencePenalty: c.presencePenalty,
        repetitionPenalty: c.repetitionPenalty,
        stop: c.stop,
        jsonMode: c.jsonMode,
        temperature: c.temperature,
        maxTokens: c.maxTokens,
        contextWindow: c.contextWindow,
      };

export type ProviderConnectionsPanelProps = {
  kind: ProviderKind;
  active?: boolean;
  onDirtyChange?: (kind: ProviderKind, dirty: boolean) => void;
  /** Optional jump request (e.g. from ProviderOverridesPanel "Edit" button). */
  requestedEditConnection?: { id: string; nonce: number } | null;
};

export function ProviderConnectionsPanel({
  kind,
  active = true,
  onDirtyChange,
  requestedEditConnection = null,
}: ProviderConnectionsPanelProps) {
  const {
    registry,
    error: registryError,
    setRegistry,
    refresh,
  } = useProviderRegistry(active);

  const providerPrefs = usePreferencesStore((s) => s.viewPreferences.providers);
  const hydrated = usePreferencesStore((s) => s.hydrated);
  const hydratePreferences = usePreferencesStore((s) => s.hydratePreferences);
  const applyViewPreferencesPatch = usePreferencesStore(
    (s) => s.applyViewPreferencesPatch,
  );

  useEffect(() => {
    if (!hydrated) void hydratePreferences();
  }, [hydrated, hydratePreferences]);

  const sortBy: ProviderSortBy = providerPrefs[SORT_LEAVES[kind].by];
  const sortDir: SortDirection = providerPrefs[SORT_LEAVES[kind].dir];

  const [editor, setEditor] = useState<EditorState>({ mode: "closed" });
  const [form, setForm] = useState<ProviderConnectionPayload>(() =>
    emptyForm(kind),
  );
  const [baseline, setBaseline] = useState<ProviderConnectionPayload>(() =>
    emptyForm(kind),
  );
  const [keyIntent, setKeyIntent] = useState<ApiKeyIntent>("unchanged");
  const [showKey, setShowKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [revealingKey, setRevealingKey] = useState(false);
  const revealSeqRef = useRef(0);
  const modelsSeqRef = useRef(0);
  const activeProbeRef = useRef<"idle" | "models" | "connection">("idle");
  const testResponseSeqRef = useRef(0);
  const handledEditNonceRef = useRef<number | null>(null);

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [pendingEditTarget, setPendingEditTarget] =
    useState<ProviderConnection | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProviderConnection | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [activeProbe, setActiveProbe] = useState<
    "idle" | "models" | "connection"
  >("idle");
  const fetchingModels = activeProbe === "models";
  const testingConnection = activeProbe === "connection";
  const [testingResponse, setTestingResponse] = useState(false);
  const [testPrompt, setTestPrompt] = useState<string>(
    DEFAULT_PROVIDER_TEST_PROMPT,
  );
  const [testResponseResult, setTestResponseResult] =
    useState<ConnectionTestResponseResult | null>(null);
  const [status, setStatus] = useState<EditorStatusMessage>(null);
  const [connectionTestStatus, setConnectionTestStatus] =
    useState<EditorStatusMessage>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelSpecs, setModelSpecs] = useState<ProviderModelCapabilities>({});
  const [dialectOptions, setDialectOptions] = useState<
    ConnectionModelsResult["dialectOptions"]
  >({});
  const [modelsStatus, setModelsStatus] = useState<EditorStatusMessage>(null);

  // Keep global test prompt synced with shared registry snapshot
  useEffect(() => {
    if (!registry) return;
    setTestPrompt(
      registry.testPrompt?.trim()
        ? registry.testPrompt
        : DEFAULT_PROVIDER_TEST_PROMPT,
    );
  }, [registry?.testPrompt]);

  useEffect(() => {
    if (registryError) {
      setStatus({ kind: "err", text: registryError });
    }
  }, [registryError]);

  const connections = useMemo(
    () => (registry?.connections ?? []).filter((c) => c.kind === kind),
    [registry, kind],
  );

  const textConnections = useMemo(
    () => (registry?.connections ?? []).filter((c) => c.kind === "text"),
    [registry],
  );

  const activeId =
    (kind === "text"
      ? registry?.activeTextProviderId
      : registry?.activeImageProviderId) ?? "";

  function writeProviderPreference(
    nextBy: ProviderSortBy,
    nextDir: SortDirection,
  ) {
    const patch = sortPreferencePatch(kind, nextBy, nextDir);
    applyViewPreferencesPatch({ providers: patch });
    void updateViewPreferences({ providers: patch }).catch(() => {
      /* Optimistic state remains; next read reconciles. */
    });
  }

  function handleSortByChange(newSortBy: ProviderSortBy) {
    const nextDir: SortDirection = newSortBy === "label" ? "asc" : "desc";
    writeProviderPreference(newSortBy, nextDir);
  }

  function handleToggleSortDir() {
    const nextDir: SortDirection = sortDir === "asc" ? "desc" : "asc";
    writeProviderPreference(sortBy, nextDir);
  }

  const sortedConnections = useMemo(() => {
    const list = [...connections];
    return list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === "label") {
        cmp = a.label.localeCompare(b.label, undefined, {
          sensitivity: "base",
          numeric: true,
        });
      } else if (sortBy === "lastActiveAt") {
        const isAActive = a.id === activeId;
        const isBActive = b.id === activeId;
        const timeA = a.lastActiveAt
          ? new Date(a.lastActiveAt).getTime()
          : isAActive
            ? 1
            : 0;
        const timeB = b.lastActiveAt
          ? new Date(b.lastActiveAt).getTime()
          : isBActive
            ? 1
            : 0;
        cmp = timeA - timeB;
        if (cmp === 0) {
          cmp = a.label.localeCompare(b.label, undefined, {
            sensitivity: "base",
            numeric: true,
          });
        }
      } else if (sortBy === "updatedAt") {
        const timeA = a.updatedAt
          ? new Date(a.updatedAt).getTime()
          : a.createdAt
            ? new Date(a.createdAt).getTime()
            : 0;
        const timeB = b.updatedAt
          ? new Date(b.updatedAt).getTime()
          : b.createdAt
            ? new Date(b.createdAt).getTime()
            : 0;
        cmp = timeA - timeB;
        if (cmp === 0) {
          cmp = a.label.localeCompare(b.label, undefined, {
            sensitivity: "base",
            numeric: true,
          });
        }
      } else if (sortBy === "createdAt") {
        const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        cmp = timeA - timeB;
        if (cmp === 0) {
          cmp = a.label.localeCompare(b.label, undefined, {
            sensitivity: "base",
            numeric: true,
          });
        }
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [connections, activeId, sortBy, sortDir]);

  function resetTransientEditorState() {
    revealSeqRef.current += 1;
    modelsSeqRef.current += 1;
    activeProbeRef.current = "idle";
    testResponseSeqRef.current += 1;
    setKeyIntent("unchanged");
    setShowKey(false);
    setRevealedKey(null);
    setRevealingKey(false);
    setModels([]);
    setModelSpecs({});
    setDialectOptions({});
    setModelsStatus(null);
    setActiveProbe("idle");
    setStatus(null);
    setConnectionTestStatus(null);
    setTestResponseResult(null);
    setTestingResponse(false);
  }

  function openCreate() {
    const fresh = emptyForm(kind);
    setForm(fresh);
    setBaseline(fresh);
    resetTransientEditorState();
    setEditor({ mode: "create" });
  }

  function openEdit(c: ProviderConnection) {
    const seeded = formFromConnection(c);
    setForm(seeded);
    setBaseline(seeded);
    resetTransientEditorState();
    setEditor({ mode: "edit", connection: c });
    // Strictly NEVER fetch plaintext API key on openEdit — server handles stored keys!
    void runModelsProbe({ id: c.id }, "models");
  }

  const editing = editor.mode === "edit" ? editor.connection : null;
  const hasStoredKey = editor.mode === "edit" && editor.connection.hasApiKey;
  const dirty =
    editor.mode !== "closed" &&
    isConnectionDraftDirty(form, baseline, keyIntent, hasStoredKey);

  // Handle jump-to-edit requests (e.g. from ProviderOverridesPanel "Edit" button)
  useEffect(() => {
    if (!requestedEditConnection || !registry) return;
    if (handledEditNonceRef.current === requestedEditConnection.nonce) return;
    const target = registry.connections.find(
      (c) => c.id === requestedEditConnection.id && c.kind === kind,
    );
    if (!target) return;
    handledEditNonceRef.current = requestedEditConnection.nonce;
    if (editor.mode === "edit" && editor.connection.id === target.id) return;
    if (dirty) {
      setPendingEditTarget(target);
      setConfirmDiscard(true);
      return;
    }
    openEdit(target);
  }, [requestedEditConnection, registry, kind]);

  function closeEditor() {
    revealSeqRef.current += 1;
    modelsSeqRef.current += 1;
    activeProbeRef.current = "idle";
    testResponseSeqRef.current += 1;
    setShowKey(false);
    setRevealedKey(null);
    setRevealingKey(false);
    setActiveProbe("idle");
    setTestingResponse(false);
    setEditor({ mode: "closed" });
  }

  function requestCloseEditor() {
    if (dirty) {
      setPendingEditTarget(null);
      setConfirmDiscard(true);
    } else {
      closeEditor();
    }
  }

  /** Build probe target using key-intent sentinels:
   *  - When editing a saved connection whose normalized baseUrl, dialect, and
   *    key intent are unchanged, send `{ id }` so the server reuses the stored
   *    secret without the client ever holding plaintext.
   *  - Whenever the baseUrl host changed, dialect changed, or keyIntent is
   *    `"clear"` / `{ replace }`, omit `id` so the edited draft target is
   *    probed directly and a stored secret is never sent to a different host. */
  function probeTarget(): {
    id?: string;
    baseUrl?: string;
    apiKey?: string | null;
    apiStyle?: ImageApiStyle;
  } {
    const apiStyle =
      kind === "image" ? resolveImageDialect(form.apiStyle) : undefined;
    const baseUrl = form.baseUrl.trim() || undefined;
    const apiKey = apiKeyPayloadFromIntent(keyIntent);
    if (editor.mode === "edit") {
      const savedStyle =
        kind === "image"
          ? resolveImageDialect(editor.connection.apiStyle)
          : undefined;
      const sameHost =
        normalizeImageBaseUrl(form.baseUrl, apiStyle) ===
        normalizeImageBaseUrl(editor.connection.baseUrl, savedStyle);
      const sameStyle = apiStyle === savedStyle;
      if (sameHost && sameStyle && keyIntent === "unchanged") {
        return { id: editor.connection.id, apiStyle };
      }
      return {
        baseUrl,
        apiKey,
        apiStyle,
      };
    }
    return {
      baseUrl,
      apiKey,
      apiStyle,
    };
  }

  function applyModelsResult(
    r: ConnectionModelsResult,
    options: { updateConnectionTestStatus?: boolean } = {},
  ) {
    setModels(r.models);
    setModelSpecs(r.modelSpecs ?? {});
    setDialectOptions(r.dialectOptions ?? {});
    const draftStyle =
      kind === "image" ? resolveImageDialect(form.apiStyle) : "openai";
    const imageHint =
      kind === "image"
        ? draftStyle === "a1111"
          ? " Check that the WebUI is running with --api, and that the URL is its root (http://host:port, no /v1)."
          : " Image endpoints often do not list models — type the model id instead."
        : "";
    setModelsStatus(
      r.ok
        ? {
            kind: "ok",
            text: r.models.length
              ? `${r.models.length} model${r.models.length === 1 ? "" : "s"} loaded.`
              : `Connected, but the server returned no models.${imageHint}`,
          }
        : {
            kind: "err",
            text: r.message
              ? `Failed (${r.status ?? ""}): ${r.message}${imageHint}`
              : `Failed to load models.${imageHint}`,
          },
    );
    if (options.updateConnectionTestStatus) {
      setConnectionTestStatus(
        r.ok
          ? {
              kind: "ok",
              text: `Connected (${r.latencyMs ?? "?"}ms)${
                r.models.length
                  ? ` — ${r.models.length} model${r.models.length === 1 ? "" : "s"} loaded.`
                  : "."
              }`,
            }
          : {
              kind: "err",
              text: r.message
                ? `Failed (${r.status ?? ""}): ${r.message}`
                : "Connection failed.",
            },
      );
    }
  }

  /** Unified single-probe runner for both Fetch models and Test connection.
   *  `connection` supersedes any in-flight `models` probe so `fetchingModels`
   *  never wedges while both controls share one active-probe state machine. */
  async function runModelsProbe(
    target: {
      id?: string;
      baseUrl?: string;
      apiKey?: string | null;
      apiStyle?: ImageApiStyle;
    },
    probeKind: "models" | "connection",
  ) {
    if (probeKind === "models" && activeProbeRef.current !== "idle") return;
    if (probeKind === "connection" && !target.id && !target.baseUrl?.trim()) {
      setConnectionTestStatus({ kind: "err", text: "Enter a Base URL first." });
      return;
    }
    const seq = ++modelsSeqRef.current;
    activeProbeRef.current = probeKind;
    setActiveProbe(probeKind);
    if (probeKind === "connection") {
      setStatus(null);
      setConnectionTestStatus({ kind: "ok", text: "Testing connection…" });
    } else {
      setModelsStatus(null);
    }
    try {
      const r: ConnectionModelsResult = await fetchProviderModels(
        kind === "image" ? { ...target, type: "image" } : target,
      );
      if (modelsSeqRef.current !== seq) return;
      applyModelsResult(r, {
        updateConnectionTestStatus: probeKind === "connection",
      });
    } catch (err) {
      if (modelsSeqRef.current !== seq) return;
      const text = err instanceof Error ? err.message : String(err);
      if (probeKind === "connection") {
        setConnectionTestStatus({ kind: "err", text });
      } else {
        setModels([]);
        setModelSpecs({});
        setDialectOptions({});
        setModelsStatus({ kind: "err", text });
      }
    } finally {
      if (modelsSeqRef.current === seq) {
        activeProbeRef.current = "idle";
        setActiveProbe("idle");
      }
    }
  }

  function testCurrent(e: React.MouseEvent) {
    e.preventDefault();
    void runModelsProbe(probeTarget(), "connection");
  }

  function toPayload(
    current: ProviderConnectionPayload,
  ): ProviderConnectionPayload {
    const apiKey = apiKeyPayloadFromIntent(keyIntent);
    if (current.kind !== "image") {
      return {
        ...current,
        apiKey,
      };
    }
    const emptyClear = editor.mode === "edit" ? null : undefined;
    return {
      ...current,
      apiKey,
      aspectRatio: current.aspectRatio?.trim()
        ? current.aspectRatio.trim()
        : emptyClear,
      stylePreset: current.stylePreset?.trim()
        ? current.stylePreset.trim()
        : emptyClear,
      sampler: current.sampler?.trim() ? current.sampler.trim() : emptyClear,
      scheduler: current.scheduler?.trim()
        ? current.scheduler.trim()
        : emptyClear,
      steps: current.steps ?? emptyClear,
      cfgScale: current.cfgScale ?? emptyClear,
    };
  }

  function rebaseSavedConnection(saved: ProviderConnection) {
    const clean = formFromConnection(saved);
    revealSeqRef.current += 1;
    setForm(clean);
    setBaseline(clean);
    setKeyIntent("unchanged");
    setShowKey(false);
    setRevealedKey(null);
    setRevealingKey(false);
    setEditor({ mode: "edit", connection: saved });
  }

  async function persistConnection(activateAfter: boolean) {
    setBusy(true);
    setStatus(null);
    const payload = toPayload(form);
    try {
      if (editor.mode === "edit") {
        const targetId = editor.connection.id;
        const saved = activateAfter
          ? await updateProviderConnection(targetId, payload, { notify: false })
          : await updateProviderConnection(targetId, payload);
        // Rebase immediately once step 1 commits so a step-2 failure never leaves
        // a dirty draft or un-cleared revealed API key behind.
        rebaseSavedConnection(saved);
        try {
          let updatedRegistry;
          if (activateAfter) {
            updatedRegistry = await setActiveProviderConnection(targetId);
            setRegistry(updatedRegistry);
            setStatus({ kind: "ok", text: "Saved and activated." });
          } else {
            updatedRegistry = await refresh();
            setStatus({ kind: "ok", text: "Saved." });
          }
          const fresh = updatedRegistry.connections.find(
            (c) => c.id === targetId,
          );
          if (fresh) {
            rebaseSavedConnection(fresh);
          }
        } catch (err) {
          if (activateAfter) {
            void refresh().catch(() => {});
          }
          const msg = err instanceof Error ? err.message : String(err);
          setStatus({
            kind: "err",
            text: activateAfter
              ? `Saved, but activation failed: ${msg}`
              : msg,
          });
        }
      } else {
        const shouldActivate = activateAfter && connections.length > 0;
        const created = shouldActivate
          ? await createProviderConnection(payload, { notify: false })
          : await createProviderConnection(payload);
        // Transition out of "create" immediately once POST commits so a step-2
        // failure never traps the user in a 409 Conflict retry loop.
        rebaseSavedConnection(created);
        try {
          if (shouldActivate) {
            const updatedRegistry = await setActiveProviderConnection(
              created.id,
            );
            setRegistry(updatedRegistry);
          } else {
            await refresh();
          }
          setStatus({
            kind: "ok",
            text: activateAfter
              ? "Provider created and activated."
              : "Provider created.",
          });
          closeEditor();
        } catch (err) {
          if (shouldActivate) {
            void refresh().catch(() => {});
          }
          const msg = err instanceof Error ? err.message : String(err);
          setStatus({
            kind: "err",
            text: shouldActivate
              ? `Created, but activation failed: ${msg}`
              : msg,
          });
        }
      }
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void persistConnection(false);
  }

  async function handleActivateInEditor() {
    if (editor.mode !== "edit") return;
    setBusy(true);
    setStatus(null);
    try {
      const targetId = editor.connection.id;
      const r = await setActiveProviderConnection(targetId);
      setRegistry(r);
      const fresh = r.connections.find((c) => c.id === targetId);
      if (fresh) {
        setEditor({ mode: "edit", connection: fresh });
      }
      setStatus({ kind: "ok", text: "Activated." });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }

  async function saveGlobalTestPrompt(promptToSave: string) {
    const cleaned = promptToSave.trim();
    const persisted =
      !cleaned || cleaned === DEFAULT_PROVIDER_TEST_PROMPT ? null : cleaned;
    try {
      const r = await setProviderTestPrompt(persisted);
      setRegistry(r);
    } catch {
      /* Non-blocking background persistence */
    }
  }

  async function testResponseCurrent(e: React.MouseEvent) {
    e.preventDefault();
    if (kind !== "text") return;
    setStatus(null);

    const apiKeyToSend = apiKeyPayloadFromIntent(keyIntent);
    const seq = ++testResponseSeqRef.current;

    setTestingResponse(true);
    try {
      const r = await testProviderResponse({
        id: editor.mode === "edit" ? editor.connection.id : undefined,
        baseUrl: form.baseUrl.trim() || undefined,
        apiKey: apiKeyToSend,
        model: form.model.trim(),
        textSource: form.textSource,
        prompt: testPrompt.trim() || DEFAULT_PROVIDER_TEST_PROMPT,
        temperature: form.temperature,
        maxTokens: form.maxTokens,
        timeoutMs: form.timeoutMs,
        topP: form.topP,
        minP: form.minP,
        topA: form.topA,
        topK: form.topK,
        frequencyPenalty: form.frequencyPenalty,
        presencePenalty: form.presencePenalty,
        repetitionPenalty: form.repetitionPenalty,
      });
      if (testResponseSeqRef.current !== seq) return;
      setTestResponseResult(r);
    } catch (err) {
      if (testResponseSeqRef.current !== seq) return;
      const message = err instanceof Error ? err.message : String(err);
      setTestResponseResult({ ok: false, message });
    } finally {
      if (testResponseSeqRef.current === seq) {
        setTestingResponse(false);
      }
    }
  }

  async function activate(id: string) {
    setStatus(null);
    try {
      const r = await setActiveProviderConnection(id);
      setRegistry(r);
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function duplicate(id: string) {
    setStatus(null);
    try {
      const created = await duplicateProviderConnection(id);
      const r = await refresh();
      const fresh = r.connections.find((x) => x.id === created.id);
      setStatus({ kind: "ok", text: `Duplicated as "${created.label}".` });
      if (fresh) openEdit(fresh);
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function performRemove(c: ProviderConnection) {
    setStatus(null);
    try {
      const r = await deleteProviderConnection(c.id);
      setRegistry(r);
      if (editor.mode === "edit" && editor.connection.id === c.id) {
        closeEditor();
      }
      setStatus({ kind: "ok", text: `Deleted "${c.label}".` });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function handleApiKeyChange(nextValue: string) {
    revealSeqRef.current += 1;
    setRevealedKey(null);
    setRevealingKey(false);
    if (nextValue === "") {
      setKeyIntent("unchanged");
      setShowKey(false);
    } else {
      setKeyIntent({ replace: nextValue });
    }
  }

  function handleClearKey() {
    revealSeqRef.current += 1;
    setKeyIntent("clear");
    setShowKey(false);
    setRevealedKey(null);
    setRevealingKey(false);
  }

  function handleUndoClear() {
    revealSeqRef.current += 1;
    setKeyIntent("unchanged");
    setShowKey(false);
    setRevealedKey(null);
    setRevealingKey(false);
  }

  function handleToggleShowKey() {
    if (showKey) {
      revealSeqRef.current += 1;
      setShowKey(false);
      setRevealedKey(null);
      setRevealingKey(false);
      return;
    }
    if (typeof keyIntent === "object") {
      setShowKey(true);
      return;
    }
    if (editor.mode === "edit" && editor.connection.hasApiKey && keyIntent === "unchanged") {
      const seq = ++revealSeqRef.current;
      const targetId = editor.connection.id;
      setRevealingKey(true);
      void getProviderApiKey(targetId)
        .then(({ apiKey }) => {
          if (revealSeqRef.current !== seq) return;
          setRevealedKey(apiKey);
          setShowKey(true);
        })
        .catch((err) => {
          if (revealSeqRef.current !== seq) return;
          setStatus({
            kind: "err",
            text: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          if (revealSeqRef.current === seq) {
            setRevealingKey(false);
          }
        });
    }
  }

  const apiKeyProps: ApiKeyFieldProps = {
    keyIntent,
    hasStoredKey,
    apiKeyMasked: editing?.apiKeyMasked ?? null,
    revealedKey,
    showKey,
    revealingKey,
    onChange: handleApiKeyChange,
    onToggleShowKey: handleToggleShowKey,
    onClearKey: handleClearKey,
    onUndoClear: handleUndoClear,
  };

  useEffect(() => {
    onDirtyChange?.(kind, dirty);
  }, [dirty, kind, onDirtyChange]);

  useEffect(() => {
    if (editor.mode === "closed") onDirtyChange?.(kind, false);
  }, [editor.mode, kind, onDirtyChange]);

  function renderHeaderTags(c: ProviderConnection) {
    if (kind === "text") {
      const sourceId = resolveTextProviderSource(c.textSource, c.baseUrl);
      const sourceSpec = TEXT_PROVIDER_SOURCES[sourceId];
      return (
        <Badge
          variant="info"
          size="xs"
          leftIcon="MessageSquare"
          title={sourceSpec.description}
        >
          {sourceSpec.label}
        </Badge>
      );
    }
    const dialect = IMAGE_DIALECTS[resolveImageDialect(c.apiStyle)];
    return (
      <Badge
        variant="info"
        size="xs"
        leftIcon="Palette"
        title={dialect.badgeTitle}
      >
        {dialect.shortLabel}
      </Badge>
    );
  }

  function renderDetailTags(c: ProviderConnection) {
    if (kind === "text") {
      const hasCustomTimeout =
        typeof c.timeoutMs === "number" && c.timeoutMs > 0;
      if (!hasCustomTimeout) return null;
      return (
        <Badge
          variant="neutral"
          size="xs"
          leftIcon="Timer"
          title="Custom per-request timeout for this connection"
        >
          {Math.round(c.timeoutMs! / 1000)}s timeout
        </Badge>
      );
    }
    const style = resolveImageDialect(c.apiStyle);
    if (!isImageFeatureSupported(style, "safeMode")) return null;
    return (
      <Badge
        variant={c.safeMode ? "warning" : "outline"}
        size="xs"
        leftIcon={c.safeMode ? "ShieldAlert" : "ShieldOff"}
        title={
          c.safeMode
            ? "Safe mode on — the provider blurs adult content"
            : "Safe mode off — adult content is not blurred"
        }
      >
        {c.safeMode ? "Safe mode on" : "Safe mode off"}
      </Badge>
    );
  }

  function getOverrideInfo(c: ProviderConnection) {
    if (c.kind === "text") {
      const assignedTasks = AI_TASK_OVERRIDE_DESCRIPTORS.filter(
        (desc) => getTaskOverrideId(registry, desc.key) === c.id,
      );
      const isEmbedding = registry?.embeddingTextProviderId === c.id;
      const promptWriterImages = (registry?.connections ?? []).filter(
        (img) => img.kind === "image" && img.promptProviderId === c.id,
      );
      const hasAny =
        assignedTasks.length > 0 ||
        isEmbedding ||
        promptWriterImages.length > 0;
      if (!hasAny) return { hasAny: false, node: null };
      return {
        hasAny: true,
        node: (
          <>
            {assignedTasks.map((desc) => (
              <Badge
                key={desc.key}
                variant="accent"
                size="xs"
                leftIcon={desc.icon}
                title={desc.badgeTitle}
              >
                {desc.badgeLabel}
              </Badge>
            ))}
            {isEmbedding && (
              <Badge
                variant="accent"
                size="xs"
                leftIcon="Database"
                title="Dedicated provider for Memory Embeddings (/embeddings)"
              >
                Memory Embeddings
              </Badge>
            )}
            {promptWriterImages.map((img) => (
              <Badge
                key={img.id}
                variant="accent"
                size="xs"
                leftIcon="Wand2"
                title={`Writes scene image prompts for "${img.label}"`}
              >
                Image Prompt Writer: {img.label}
              </Badge>
            ))}
          </>
        ),
      };
    }

    if (!c.promptProviderId) return { hasAny: false, node: null };
    const writer = textConnections.find((t) => t.id === c.promptProviderId);
    if (!writer) {
      return {
        hasAny: true,
        node: (
          <Badge
            variant="warning"
            size="xs"
            leftIcon="AlertTriangle"
            title={`Prompt writer "${c.promptProviderId}" no longer exists — the active text provider writes the prompt instead`}
          >
            prompt writer missing — using active
          </Badge>
        ),
      };
    }
    return {
      hasAny: true,
      node: (
        <Badge
          variant="accent"
          size="xs"
          leftIcon="Wand2"
          title={`Scene image prompts are written by "${writer.label}"`}
        >
          Image Prompt Writer: {writer.label}
        </Badge>
      ),
    };
  }

  function renderOverrideTags(c: ProviderConnection) {
    return getOverrideInfo(c).node;
  }

  const editable = editor.mode !== "closed";
  const editingIsActive =
    editor.mode === "edit" && editor.connection.id === activeId;
  const editingOverrides = editing
    ? getOverrideInfo(editing)
    : { hasAny: false, node: null };
  const isFirstOfKind = connections.length === 0;

  const emptyLabel =
    kind === "image"
      ? "No image providers yet. Add one to generate images for an assistant message."
      : "No connections yet. Add one to start generating.";

  return (
    <Stack direction="column" align="stretch" gap="sm">
      {!editable && status && (
        <StatusMessage
          variant="banner"
          tone={status.kind}
          onDismiss={() => setStatus(null)}
        >
          {status.text}
        </StatusMessage>
      )}
      {registry && registry.warnings.length > 0 && (
        <StatusMessage variant="banner" tone="warn">
          <Stack direction="column" align="stretch" gap="2xs">
            {registry.warnings.map((w, i) => (
              <Text key={i} as="p" size="sm" tone="inherit">
                {w}
              </Text>
            ))}
          </Stack>
        </StatusMessage>
      )}

      {!editable && (
        <ProviderConnectionList
          connections={sortedConnections}
          activeId={activeId}
          sortBy={sortBy}
          sortDir={sortDir}
          onSortByChange={handleSortByChange}
          onToggleSortDir={handleToggleSortDir}
          onActivate={(id) => void activate(id)}
          onEdit={openEdit}
          onDuplicate={(id) => void duplicate(id)}
          onRemove={(c) => setPendingDelete(c)}
          onAdd={openCreate}
          emptyLabel={emptyLabel}
          renderHeaderTags={renderHeaderTags}
          renderDetailTags={renderDetailTags}
          renderOverrideTags={renderOverrideTags}
        />
      )}

      {editable &&
        (kind === "image" ? (
          <ImageConnectionEditor
            key={editing?.id ?? "create"}
            mode={editor.mode === "create" ? "create" : "edit"}
            editing={editing}
            isActive={editingIsActive}
            isFirstOfKind={isFirstOfKind}
            overrideBadges={editingOverrides.node}
            hasOverrides={editingOverrides.hasAny}
            form={form}
            setForm={setForm}
            keyIntent={keyIntent}
            apiKey={apiKeyProps}
            models={models}
            modelSpecs={modelSpecs}
            dialectOptions={dialectOptions}
            modelsStatus={modelsStatus}
            fetchingModels={fetchingModels}
            onFetchModels={() => void runModelsProbe(probeTarget(), "models")}
            connectionTestStatus={connectionTestStatus}
            onDismissConnectionTestStatus={() => setConnectionTestStatus(null)}
            footerStatus={status}
            onDismissFooterStatus={() => setStatus(null)}
            testingConnection={testingConnection}
            busy={busy}
            dirty={dirty}
            onSubmit={handleSubmit}
            onSaveAndActivate={() => void persistConnection(true)}
            onActivate={() => void handleActivateInEditor()}
            onTest={(e) => testCurrent(e)}
            onCancel={requestCloseEditor}
            onDelete={() => {
              if (editor.mode === "edit") setPendingDelete(editor.connection);
            }}
            textConnections={textConnections}
          />
        ) : (
          <TextConnectionEditor
            key={editing?.id ?? "create"}
            mode={editor.mode === "create" ? "create" : "edit"}
            editing={editing}
            isActive={editingIsActive}
            isFirstOfKind={isFirstOfKind}
            overrideBadges={editingOverrides.node}
            hasOverrides={editingOverrides.hasAny}
            form={form}
            setForm={setForm}
            apiKey={apiKeyProps}
            models={models}
            modelSpecs={modelSpecs}
            modelsStatus={modelsStatus}
            fetchingModels={fetchingModels}
            onFetchModels={() => void runModelsProbe(probeTarget(), "models")}
            connectionTestStatus={connectionTestStatus}
            onDismissConnectionTestStatus={() => setConnectionTestStatus(null)}
            footerStatus={status}
            onDismissFooterStatus={() => setStatus(null)}
            testingConnection={testingConnection}
            testingResponse={testingResponse}
            testPrompt={testPrompt}
            onTestPromptChange={setTestPrompt}
            onSaveTestPrompt={(p) => void saveGlobalTestPrompt(p)}
            testResponseResult={testResponseResult}
            busy={busy}
            dirty={dirty}
            onSubmit={handleSubmit}
            onSaveAndActivate={() => void persistConnection(true)}
            onActivate={() => void handleActivateInEditor()}
            onTest={(e) => testCurrent(e)}
            onTestResponse={(e) => void testResponseCurrent(e)}
            onCancel={requestCloseEditor}
            onDelete={() => {
              if (editor.mode === "edit") setPendingDelete(editor.connection);
            }}
          />
        ))}

      {confirmDiscard && (
        <ConfirmModal
          title="Discard unsaved changes?"
          message="Your edits to this provider connection have not been saved."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onConfirm={() => {
            const nextTarget = pendingEditTarget;
            setConfirmDiscard(false);
            setPendingEditTarget(null);
            if (nextTarget) {
              openEdit(nextTarget);
            } else {
              closeEditor();
            }
          }}
          onCancel={() => {
            setConfirmDiscard(false);
            setPendingEditTarget(null);
          }}
        />
      )}

      {pendingDelete && (
        <ConfirmModal
          title="Delete connection?"
          message={`"${pendingDelete.label}" will be removed. This cannot be undone.`}
          confirmLabel="Delete"
          cancelLabel="Cancel"
          danger
          onConfirm={() => {
            const target = pendingDelete;
            setPendingDelete(null);
            void performRemove(target);
          }}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </Stack>
  );
}
