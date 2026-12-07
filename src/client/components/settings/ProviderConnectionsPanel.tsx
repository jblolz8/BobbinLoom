import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Stack, StatusMessage, Text } from "../base";
import type {
  ConnectionModelsResult,
  ConnectionTestResponseResult,
  ConnectionTestResult,
  ProviderConnection,
  ProviderConnectionPayload,
  ProviderModelCapabilities,
  ProviderRegistry,
} from "../../api";
import {
  createProviderConnection,
  deleteProviderConnection,
  duplicateProviderConnection,
  fetchProviderModels,
  getProviderApiKey,
  listProviderConnections,
  setActiveProviderConnection,
  setProviderTestPrompt,
  testProviderConnection,
  testProviderResponse,
  updateProviderConnection,
} from "../../api";
import {
  PROVIDER_PREFERENCE_DEFAULTS,
  adoptLocalPreferences,
  resolveProviderPreferences,
  updateViewPreferences,
} from "../../api";
import type {
  ImageApiStyle,
  ProviderKind,
  ViewPreferences,
} from "../../../schemas";
import {
  DEFAULT_PROVIDER_TEST_PROMPT,
  TEXT_PROVIDER_SOURCES,
  resolveTextProviderSource,
} from "../../../schemas/textProviderSources";
import { ApiKeyField, type ApiKeyFieldProps } from "./providers/ApiKeyField";
import { ImageConnectionEditor } from "./providers/ImageConnectionEditor";
import {
  ProviderConnectionList,
  type ProviderSortBy,
  type SortDirection,
} from "./providers/ProviderConnectionList";
import { TextConnectionEditor } from "./providers/TextConnectionEditor";
import { ConfirmModal } from "../common";
import {
  cleanStateAfterSave,
  isConnectionDirty,
} from "../../utils/connectionDraft";

type EditorState =
  | { mode: "closed" }
  | { mode: "create" }
  | { mode: "edit"; connection: ProviderConnection };

type EditorStatus = { kind: "ok" | "err"; text: string } | null;

/**
 * Which two leaves of the `providers` group this kind owns. The text and image
 * lists sit side by side, so one shared value meant sorting one re-sorted the
 * other — each kind names its own pair here rather than branching per setter.
 */
const SORT_LEAVES: Record<
  ProviderKind,
  { by: "sortByText" | "sortByImage"; dir: "sortDirText" | "sortDirImage" }
> = {
  text: { by: "sortByText", dir: "sortDirText" },
  image: { by: "sortByImage", dir: "sortDirImage" },
};

/** One kind's sort as a `providers` patch. The leaves have different names, so the two keys are
 *  assigned by index off the map above — no cast, and never the other kind's pair. */
function sortPreferencePatch(
  kind: ProviderKind,
  sortBy: ProviderSortBy,
  sortDir: SortDirection,
): ViewPreferences["providers"] {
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
        apiKey: "",
        apiStyle: "openai",
        safeMode: false,
        size: "auto",
        aspectRatio: "",
        promptProviderId: null,
        stylePreset: "",
        hideWatermark: false,
        variants: 1,
        // Forge Couple regions (a1111 only). Stated rather than left to the
        // server's default so the switch and the select open in the state the
        // form actually holds: ON, Horizontal.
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
        apiKey: "",
        textSource: "openai_compatible",
        temperature: 0.8,
        maxTokens: 1200,
        contextWindow: 32768,
      };

/** Edit form seeded from a stored row. Image-only fields are carried so saving
 *  an image connection cannot silently drop them. */
const formFromConnection = (
  c: ProviderConnection,
): ProviderConnectionPayload =>
  c.kind === "image"
    ? {
        kind: "image",
        label: c.label,
        baseUrl: c.baseUrl,
        model: c.model,
        apiKey: "",
        apiStyle: c.apiStyle ?? "openai",
        safeMode: c.safeMode ?? false,
        size: c.size ?? "auto",
        aspectRatio: c.aspectRatio ?? "",
        promptProviderId: c.promptProviderId ?? null,
        stylePreset: c.stylePreset ?? "",
        hideWatermark: c.hideWatermark ?? false,
        variants: c.variants ?? 1,
        seed: c.seed,
        // a1111 sampling controls travel with the row for the same reason: a
        // save from the editor must never quietly erase the user's settings.
        steps: c.steps,
        cfgScale: c.cfgScale,
        sampler: c.sampler,
        scheduler: c.scheduler,
        timeoutMs: c.timeoutMs,
        // Forge Couple regions travel with the row too: a field the form does
        // not carry is a field the next save would quietly clear, which is the
        // same trap the sampling controls above were caught in.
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
        apiKey: "",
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

/**
 * Settings → Provider, both kinds. One container holds every request and every
 * piece of state (registry, editor mode, sort, probe statuses); the list and the
 * editors are presentational. `kind` selects which half of the registry is
 * listed, which slot the Active badge reads, and which editor opens.
 *
 * The parent mounts this with `key={kind}` so a tab switch remounts it: the
 * lazily-read sort preference is then the new kind's, and a half-filled editor
 * from the other kind cannot linger.
 */
export type ProviderConnectionsPanelProps = {
  kind: ProviderKind;
  /** True when this kind's list is the visible one. Gates the fetch so the two
   *  mounted instances do not both load on open, and refreshes this list after
   *  a save made in the other kind. */
  active?: boolean;
  /** Reports whether the currently open editor holds unsaved edits. */
  onDirtyChange?: (kind: ProviderKind, dirty: boolean) => void;
};

export type ProviderConnectionsProps = ProviderConnectionsPanelProps;

export function ProviderConnectionsPanel({
  kind,
  active = true,
  onDirtyChange,
}: ProviderConnectionsPanelProps) {
  const [registry, setRegistry] = useState<ProviderRegistry | null>(null);
  const [editor, setEditor] = useState<EditorState>({ mode: "closed" });
  const [form, setForm] = useState<ProviderConnectionPayload>(() =>
    emptyForm(kind),
  );
  /**
   * The form's CLEAN state, captured when an editor opens rather than derived on
   * the fly. `openEdit` fills the API key asynchronously afterwards, so a
   * baseline taken before it lands would report the form dirty the instant the
   * key arrived — merely opening a connection would look like an edit.
   */
  const [baseline, setBaseline] = useState<ProviderConnectionPayload>(() =>
    emptyForm(kind),
  );
  /** Which confirm dialog is open, if any. */
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ProviderConnection | null>(
    null,
  );
  const [showKey, setShowKey] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [testingResponse, setTestingResponse] = useState(false);
  const [testDrawerOpen, setTestDrawerOpen] = useState(false);
  const [testPrompt, setTestPrompt] = useState<string>(
    DEFAULT_PROVIDER_TEST_PROMPT,
  );
  const [testResponseResult, setTestResponseResult] =
    useState<ConnectionTestResponseResult | null>(null);
  const [status, setStatus] = useState<EditorStatus>(null);
  const [test, setTest] = useState<EditorStatus>(null);
  const [models, setModels] = useState<string[]>([]);
  // Capabilities for the models in `models`, parsed server-side from the SAME
  // listing response — the editor never fires a second models request for them.
  const [modelSpecs, setModelSpecs] = useState<ProviderModelCapabilities>({});
  // a1111 only: the WebUI's own sampler/scheduler names, from the SAME probe
  // response that filled `models` — the editor offers them as a datalist.
  const [dialectOptions, setDialectOptions] = useState<
    ConnectionModelsResult["dialectOptions"]
  >({});
  const [modelsStatus, setModelsStatus] = useState<EditorStatus>(null);
  const [fetchingModels, setFetchingModels] = useState(false);

  const [sortBy, setSortBy] = useState<ProviderSortBy>(
    () => PROVIDER_PREFERENCE_DEFAULTS[SORT_LEAVES[kind].by],
  );

  const [sortDir, setSortDir] = useState<SortDirection>(
    () => PROVIDER_PREFERENCE_DEFAULTS[SORT_LEAVES[kind].dir],
  );

  /** Set the moment the reader sorts this kind's list, so a read that lands later never overwrites
   *  the choice they just made. */
  const providersTouchedRef = useRef(false);

  /** One writer for this kind's sort: state first so the click feels instant, then only the two
   *  leaves this kind owns. The device keeps nothing. */
  function writeProviderPreference(
    nextBy: ProviderSortBy,
    nextDir: SortDirection,
  ) {
    providersTouchedRef.current = true;
    void updateViewPreferences({
      providers: sortPreferencePatch(kind, nextBy, nextDir),
    }).catch(() => {
      /* The next read reconciles; a failed write must not break the control. */
    });
  }

  // Sort preferences live on the server now (adopting whatever this device still holds first), so
  // they arrive after the first paint. The resolver answers all four leaves; this instance applies
  // only the two its kind owns, because the other kind's list has its own instance. Keying on
  // `kind` also covers a caller that swaps it without remounting.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { preferences } = await adoptLocalPreferences();
      if (cancelled || providersTouchedRef.current) return;
      const resolved = resolveProviderPreferences(preferences);
      setSortBy(resolved[SORT_LEAVES[kind].by]);
      setSortDir(resolved[SORT_LEAVES[kind].dir]);
    })().catch(() => {
      /* A failed read leaves the defaults; the next load tries again. */
    });
    return () => {
      cancelled = true;
    };
  }, [kind]);

  /** Connections of this kind only — never the other kind's rows. */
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

  function handleSortByChange(newSortBy: ProviderSortBy) {
    setSortBy(newSortBy);
    const nextDir: SortDirection = newSortBy === "label" ? "asc" : "desc";
    setSortDir(nextDir);
    writeProviderPreference(newSortBy, nextDir);
  }

  function handleToggleSortDir() {
    const nextDir: SortDirection = sortDir === "asc" ? "desc" : "asc";
    setSortDir(nextDir);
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

  // Fetches when this kind becomes the VISIBLE one. A mount-only effect would
  // load the list for a tab the user is not looking at (both kinds stay mounted
  // now), and would leave this list stale after a save in the other kind — each
  // instance holds its own registry snapshot.
  useEffect(() => {
    if (!active) return;
    listProviderConnections()
      .then((r) => {
        setRegistry(r);
        setTestPrompt(
          r.testPrompt?.trim() ? r.testPrompt : DEFAULT_PROVIDER_TEST_PROMPT,
        );
      })
      .catch((e) =>
        setStatus({
          kind: "err",
          text: e instanceof Error ? e.message : String(e),
        }),
      );
  }, [active]);

  async function reload() {
    const r = await listProviderConnections();
    setRegistry(r);
    setTestPrompt(
      r.testPrompt?.trim() ? r.testPrompt : DEFAULT_PROVIDER_TEST_PROMPT,
    );
    return r;
  }

  function openCreate() {
    const fresh = emptyForm(kind);
    setForm(fresh);
    setBaseline(fresh);
    setModels([]);
    setModelSpecs({});
    setDialectOptions({});
    setModelsStatus(null);
    setShowKey(false);
    setStatus(null);
    setTest(null);
    setTestResponseResult(null);
    setTestingConnection(false);
    setTestingResponse(false);
    setEditor({ mode: "create" });
  }

  function openEdit(c: ProviderConnection) {
    const seeded = formFromConnection(c);
    setForm(seeded);
    setBaseline(seeded);
    setModels([]);
    setModelSpecs({});
    setDialectOptions({});
    setModelsStatus(null);
    setShowKey(false);
    setStatus(null);
    setTest(null);
    setTestResponseResult(null);
    setTestingConnection(false);
    setTestingResponse(false);
    setEditor({ mode: "edit", connection: c });
    void loadModels({ id: c.id });

    if (c.hasApiKey) {
      setKeyBusy(true);
      getProviderApiKey(c.id)
        .then(({ apiKey }) => {
          // The baseline moves WITH the key. The loaded secret is part of the
          // form's clean state, so capturing it here (rather than before the
          // fetch) is what stops a freshly opened connection reading as dirty.
          const withKey = { ...seeded, apiKey };
          setForm(withKey);
          setBaseline(withKey);
        })
        .catch((err) => {
          setStatus({
            kind: "err",
            text: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          setKeyBusy(false);
        });
    }
  }

  function closeEditor() {
    setEditor({ mode: "closed" });
  }

  /** Cancel discards the draft just as surely as Close discards the modal, so it
   *  goes through the same confirm instead of throwing the work away silently. */
  function requestCloseEditor() {
    if (dirty) setConfirmDiscard(true);
    else closeEditor();
  }

  /** The dialect travels with EVERY probe. Without it the server falls back to
   *  the OpenAI-compatible path (`<base>/v1/models`) and an a1111 WebUI answers
   *  404 — which is exactly what "Failed (404): {detail: Not Found}" was: a
   *  saved `id` uses the STORED style server-side, so an unsaved draft (or one
   *  whose style was just changed) has to state it. */
  function probeTarget(): {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    apiStyle?: ImageApiStyle;
  } {
    const apiStyle = kind === "image" ? (form.apiStyle ?? "openai") : undefined;
    if (editor.mode === "edit") {
      const baseUrlChanged = form.baseUrl.trim() !== editor.connection.baseUrl;
      const apiKeyChanged = form.apiKey !== undefined && form.apiKey !== "";
      const styleChanged =
        kind === "image" &&
        apiStyle !== (editor.connection.apiStyle ?? "openai");
      if (baseUrlChanged || apiKeyChanged || styleChanged) {
        return {
          apiStyle,
          baseUrl: form.baseUrl.trim(),
          apiKey: form.apiKey !== null ? form.apiKey : undefined,
        };
      }
      return { id: editor.connection.id, apiStyle };
    }
    return {
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey ? form.apiKey : undefined,
      apiStyle,
    };
  }

  async function loadModels(target: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
  }) {
    if (fetchingModels) return;
    setFetchingModels(true);
    setModelsStatus(null);
    try {
      // Image endpoints expose their own model family; asking for it keeps the
      // listing (and the ids you can paste into Model) image-only.
      const r: ConnectionModelsResult = await fetchProviderModels(
        kind === "image" ? { ...target, type: "image" } : target,
      );
      setModels(r.models);
      // Capabilities ride along with the ids (same response). A server that
      // predates the field, or a listing with no specs, simply yields {} —
      // the editor shows no block rather than an error.
      setModelSpecs(r.modelSpecs ?? {});
      // …and so do the dialect's own lists (a1111's samplers/schedulers).
      setDialectOptions(r.dialectOptions ?? {});
      // Image endpoints frequently expose no /models listing at all. Keep the
      // server's message (a 401 must stay visible) and add why it is not fatal.
      const draftStyle =
        kind === "image" ? (form.apiStyle ?? "openai") : "openai";
      const imageHint =
        kind === "image"
          ? draftStyle === "a1111"
            ? " Check that the WebUI is running with --api, and that the URL is its root (http://host:port, no /v1) — the checkpoint list comes from /sdapi/v1/sd-models."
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
    } catch (err) {
      setModels([]);
      setModelSpecs({});
      setDialectOptions({});
      setModelsStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModels(false);
    }
  }

  /** Empty image-only strings are dropped rather than stored as "". */
  function toPayload(
    current: ProviderConnectionPayload,
  ): ProviderConnectionPayload {
    if (current.kind !== "image") return { ...current };
    return {
      ...current,
      aspectRatio: current.aspectRatio?.trim()
        ? current.aspectRatio.trim()
        : undefined,
      stylePreset: current.stylePreset?.trim()
        ? current.stylePreset.trim()
        : undefined,
      // The a1111 sampler/scheduler are free text: an emptied field means "send
      // nothing and let the WebUI default apply", not an empty string.
      sampler: current.sampler?.trim() ? current.sampler.trim() : undefined,
      scheduler: current.scheduler?.trim()
        ? current.scheduler.trim()
        : undefined,
    };
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    setTest(null);
    const payload: ProviderConnectionPayload = toPayload(form);
    try {
      if (editor.mode === "edit") {
        const p = editor.connection;
        await updateProviderConnection(p.id, payload);
        setStatus({ kind: "ok", text: "Saved." });
      } else {
        await createProviderConnection(payload);
        setStatus({ kind: "ok", text: "Provider created." });
      }
      const r = await reload();
      if (editor.mode === "edit" && r.connections.length) {
        const fresh = r.connections.find((c) => c.id === editor.connection.id);
        if (fresh) {
          // The clean state moves WITH the save. Without this the form stays
          // unequal to the baseline captured when the editor opened, and every
          // later close — Cancel, the X, and Settings' own Close — keeps offering
          // to discard work that is already stored.
          const clean = cleanStateAfterSave(
            formFromConnection(fresh),
            form,
            fresh.hasApiKey,
          );
          setForm(clean);
          setBaseline(clean);
          setEditor({ mode: "edit", connection: fresh });
        }
      } else {
        closeEditor();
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

  async function testCurrent(e: React.MouseEvent) {
    e.preventDefault();
    setStatus(null);
    setTest(null);
    const target = probeTarget();
    if (!target.id && !target.baseUrl?.trim()) {
      setTest({ kind: "err", text: "Enter a Base URL first." });
      return;
    }
    setTestingConnection(true);
    setTest({ kind: "ok", text: "Testing connection…" });
    try {
      const r: ConnectionTestResult = await testProviderConnection(target);
      setTest(
        r.ok
          ? { kind: "ok", text: `Connected (${r.latencyMs ?? "?"}ms).` }
          : {
              kind: "err",
              text: r.message
                ? `Failed (${r.status ?? ""}): ${r.message}`
                : "Connection failed.",
            },
      );
      if (r.ok) void loadModels(target);
    } catch (err) {
      setTest({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingConnection(false);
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
    setTest(null);
    setTestDrawerOpen(true);

    const apiKeyToSend =
      editor.mode === "edit"
        ? form.apiKey !== undefined && form.apiKey !== ""
          ? (form.apiKey ?? undefined)
          : undefined
        : form.apiKey || undefined;

    setTestingResponse(true);
    try {
      const r = await testProviderResponse({
        id: editor.mode === "edit" ? editor.connection.id : undefined,
        baseUrl: form.baseUrl.trim(),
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
        stop: form.stop,
      });
      setTestResponseResult(r);
      setTest(
        r.ok
          ? { kind: "ok", text: `Response received (${r.latencyMs ?? "?"}ms).` }
          : {
              kind: "err",
              text: r.message
                ? `Response failed${r.status ? ` (${r.status})` : ""}: ${r.message}`
                : "Response test failed.",
            },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setTestResponseResult({ ok: false, message });
      setTest({ kind: "err", text: message });
    } finally {
      setTestingResponse(false);
    }
  }

  async function activate(id: string) {
    setStatus(null);
    try {
      // Activation answers with the whole registry, so no follow-up reload.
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
      const r = await reload();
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

  /** Runs only once the ConfirmModal is accepted. The app's own dialog replaces
   *  the native window.confirm this used to open. */
  async function performRemove(c: ProviderConnection) {
    setStatus(null);
    try {
      const r = await deleteProviderConnection(c.id);
      setRegistry(r);
      if (editor.mode === "edit" && editor.connection.id === c.id)
        closeEditor();
      setStatus({ kind: "ok", text: `Deleted "${c.label}".` });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function clearKey() {
    setForm((f) => ({ ...f, apiKey: null }));
    setShowKey(false);
  }

  function restoreKey() {
    if (editor.mode !== "edit" || !editor.connection.hasApiKey) return;
    setKeyBusy(true);
    getProviderApiKey(editor.connection.id)
      .then(({ apiKey }) => {
        // Re-loading the stored key returns the form to its clean state, so the
        // baseline has to move with it or the form stays "dirty" forever.
        setForm((f) => ({ ...f, apiKey }));
        setBaseline((b) => ({ ...b, apiKey }));
      })
      .catch((err) => {
        setStatus({
          kind: "err",
          text: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        setKeyBusy(false);
      });
  }

  function toggleShowKey() {
    setShowKey((s) => !s);
  }

  const editable = editor.mode !== "closed";
  const editing = editor.mode === "edit" ? editor.connection : null;
  const isKeyCleared = form.apiKey === null;
  const isStoredKeyActive =
    editor.mode === "edit" && editor.connection.hasApiKey && !isKeyCleared;

  const apiKeyProps: ApiKeyFieldProps = {
    value: form.apiKey,
    onChange: (value) => setForm((f) => ({ ...f, apiKey: value })),
    showKey,
    onToggleShowKey: toggleShowKey,
    keyBusy,
    isKeyCleared,
    isStoredKeyActive,
    onClearKey: clearKey,
    onRestoreKey: restoreKey,
  };

  /**
   * Dirtiness, suppressed while the stored key is still in flight — the form is
   * mid-seed then and any verdict would be wrong.
   */
  const dirty = !keyBusy && isConnectionDirty(form, baseline);

  useEffect(() => {
    onDirtyChange?.(kind, dirty);
  }, [dirty, kind, onDirtyChange]);

  // Never leave a stale "dirty" behind for this kind once its editor closes.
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
    const style = c.apiStyle ?? "openai";
    return (
      <Badge
        variant="info"
        size="xs"
        leftIcon="Palette"
        title={
          style === "venice"
            ? "Venice endpoint (/image/generate)"
            : style === "a1111"
              ? "Local AUTOMATIC1111 / Forge WebUI (/sdapi/v1)"
              : "OpenAI-compatible endpoint (/images/generations)"
        }
      >
        {style === "venice"
          ? "Venice"
          : style === "a1111"
            ? "Automatic1111"
            : "OpenAI"}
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
    const style = c.apiStyle ?? "openai";
    if (style === "a1111") return null;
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

  function renderOverrideTags(c: ProviderConnection) {
    if (kind === "text") {
      const isGen = registry?.generationTextProviderId === c.id;
      const isChapter = registry?.chapterTextProviderId === c.id;
      const isChar = registry?.characterTextProviderId === c.id;
      const promptWriterImages = (registry?.connections ?? []).filter(
        (img) => img.kind === "image" && img.promptProviderId === c.id,
      );
      if (!isGen && !isChapter && !isChar && promptWriterImages.length === 0)
        return null;
      return (
        <>
          {isGen && (
            <Badge
              variant="accent"
              size="xs"
              leftIcon="Sparkles"
              title="Dedicated provider for New Story scenario and opening turn generation"
            >
              New Story
            </Badge>
          )}
          {isChapter && (
            <Badge
              variant="accent"
              size="xs"
              leftIcon="BookOpen"
              title="Dedicated provider for Close Chapter summaries and opening turns"
            >
              Close Chapter
            </Badge>
          )}
          {isChar && (
            <Badge
              variant="accent"
              size="xs"
              leftIcon="UserPlus"
              title="Dedicated provider for Character Creator and NPC sheet generation"
            >
              Character Creator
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
      );
    }

    if (!c.promptProviderId) return null;
    const writer = textConnections.find((t) => t.id === c.promptProviderId);
    if (!writer) {
      return (
        <Badge
          variant="warning"
          size="xs"
          leftIcon="AlertTriangle"
          title={`Prompt writer "${c.promptProviderId}" no longer exists — the active text provider writes the prompt instead`}
        >
          prompt writer missing — using active
        </Badge>
      );
    }
    return (
      <Badge
        variant="accent"
        size="xs"
        leftIcon="Wand2"
        title={`Scene image prompts are written by "${writer.label}"`}
      >
        Image Prompt Writer: {writer.label}
      </Badge>
    );
  }

  const emptyLabel =
    kind === "image"
      ? "No image providers yet. Add one to generate images for an assistant message."
      : "No connections yet. Add one to start generating.";

  const editorFooterStatus = test ?? status;
  const clearEditorStatuses = () => {
    setTest(null);
    setStatus(null);
  };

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
            mode={editor.mode === "create" ? "create" : "edit"}
            editing={editing}
            form={form}
            setForm={setForm}
            apiKey={apiKeyProps}
            models={models}
            modelSpecs={modelSpecs}
            dialectOptions={dialectOptions}
            modelsStatus={modelsStatus}
            fetchingModels={fetchingModels}
            onFetchModels={() => void loadModels(probeTarget())}
            testStatus={editorFooterStatus}
            onDismissStatus={clearEditorStatuses}
            testingConnection={testingConnection}
            busy={busy}
            dirty={dirty}
            onSubmit={save}
            onTest={(e) => void testCurrent(e)}
            onCancel={requestCloseEditor}
            onDelete={() => {
              if (editor.mode === "edit") setPendingDelete(editor.connection);
            }}
            textConnections={textConnections}
          />
        ) : (
          <TextConnectionEditor
            mode={editor.mode === "create" ? "create" : "edit"}
            editing={editing}
            form={form}
            setForm={setForm}
            apiKey={apiKeyProps}
            models={models}
            modelSpecs={modelSpecs}
            modelsStatus={modelsStatus}
            fetchingModels={fetchingModels}
            onFetchModels={() => void loadModels(probeTarget())}
            testStatus={editorFooterStatus}
            onDismissStatus={clearEditorStatuses}
            testingConnection={testingConnection}
            testingResponse={testingResponse}
            testDrawerOpen={testDrawerOpen}
            onToggleTestDrawer={() => setTestDrawerOpen((v) => !v)}
            testPrompt={testPrompt}
            onTestPromptChange={setTestPrompt}
            onSaveTestPrompt={(p) => void saveGlobalTestPrompt(p)}
            testResponseResult={testResponseResult}
            onClearTestResponse={() => setTestResponseResult(null)}
            busy={busy}
            dirty={dirty}
            onSubmit={save}
            onTest={(e) => void testCurrent(e)}
            onTestResponse={(e) => void testResponseCurrent(e)}
            onCancel={requestCloseEditor}
            onDelete={() => {
              if (editor.mode === "edit") setPendingDelete(editor.connection);
            }}
          />
        ))}

      {/* Cancel on an editor and Close on the modal are the same act — discarding
          the draft — so they share one dialog and one wording. */}
      {confirmDiscard && (
        <ConfirmModal
          title="Discard unsaved changes?"
          message="Your edits to this provider connection have not been saved."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onConfirm={() => {
            setConfirmDiscard(false);
            closeEditor();
          }}
          onCancel={() => setConfirmDiscard(false)}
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

export const ProviderConnections = ProviderConnectionsPanel;
