import { resolveActiveEmbeddingModel } from "../engine/embeddingModel";
import type {
  ImageApiStyle,
  ProviderConnection,
  ScenarioCard,
  TextProviderSource,
} from "../schemas";
import type {
  AiTaskKey,
  TaskProviderOverrides,
} from "../schemas/settingsDefaults";
import type { ImageProvider } from "./imageProvider";
import {
  createImageProvider,
  UnconfiguredImageProvider,
} from "./imageProvider";
import { OpenAICompatibleProvider } from "./openAiCompatibleProvider";
import type { EmbeddingProvider, TurnProvider } from "./provider";
import { MockProvider } from "./provider";
import {
  normalizeImageBaseUrl,
  type PublicProviderConnection,
  type ResolvedProviderConfig,
  resolveConnectionConfig,
} from "./providerConfig";
import type {
  ModelsProbeResult,
  StylesProbeResult,
  TestResponseProbeResult,
} from "./providerProbes";
import {
  fetchProviderImageStyles,
  fetchProviderModels,
  testProviderConnection,
  testProviderResponse,
} from "./providerProbes";
import type {
  ProviderConnectionDraft,
  PublicProviderRegistry,
} from "./providerRegistry";
import {
  activeConnectionOfKind,
  createConnection,
  deleteConnection as deleteRegistryConnection,
  duplicateConnection as duplicateRegistryConnection,
  getRegistry,
  listConnections,
  providerNotFoundError,
  setActiveConnection as setActiveRegistryConnection,
  setEmbeddingTextProvider as setEmbeddingRegistryTextProvider,
  setProviderTestPrompt,
  setTaskProviderOverrides as setRegistryTaskProviderOverrides,
  updateConnection,
} from "./providerRegistry";
import { getScenario } from "./stores/scenarios";

export class ProviderManager {
  private readonly lookupScenario?: (id: string) => ScenarioCard | null;

  constructor(
    private readonly dataDir: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
    scenariosDirOrLookup?: string | ((id: string) => ScenarioCard | null),
  ) {
    if (typeof scenariosDirOrLookup === "function") {
      this.lookupScenario = scenariosDirOrLookup;
    } else if (typeof scenariosDirOrLookup === "string") {
      const dir = scenariosDirOrLookup;
      this.lookupScenario = (id: string) => getScenario(id, dir);
    }
  }

  /** The active TEXT connection, or null when no text connection is configured.
   *  Reads the persisted registry (never re-seeds over it — that would wipe
   *  user-created connections on every call). The kind filter is mandatory: the
   *  old `?? connections[0]` fallback could hand a text turn an image endpoint. */
  private activeTextConnection() {
    return activeConnectionOfKind(getRegistry(this.dataDir), "text");
  }

  /** The active IMAGE connection, or null. Never returns a text connection. */
  private activeImageConnection() {
    return activeConnectionOfKind(getRegistry(this.dataDir), "image");
  }

  /** Single-snapshot text connection lookup (avoids re-reading/decrypting
   *  `providers.json` multiple times within one resolution chain). */
  private findTextConnectionIn(
    reg: ReturnType<typeof getRegistry>,
    id?: string | null,
  ): ProviderConnection | null {
    const trimmed = id?.trim();
    if (!trimmed) return null;
    return (
      reg.connections.find((c) => c.id === trimmed && c.kind === "text") ?? null
    );
  }

  private turnProviderForConnection(
    conn: ProviderConnection | null,
  ): TurnProvider {
    if (!conn) return new MockProvider(); // no text connection configured yet
    return new OpenAICompatibleProvider(
      resolveConnectionConfig(conn, this.env),
      this.fetchImpl,
      this.lookupScenario,
    );
  }

  private resolvePlaythroughTextConn(
    playthroughTextProviderId?: string | null,
  ): ProviderConnection | null {
    const reg = getRegistry(this.dataDir);
    return (
      this.findTextConnectionIn(reg, playthroughTextProviderId) ??
      activeConnectionOfKind(reg, "text")
    );
  }

  private resolvePlaythroughTaskConn(
    task: AiTaskKey,
    playthroughTextProviderId?: string | null,
    explicitOverrideId?: string | null,
  ): ProviderConnection | null {
    const reg = getRegistry(this.dataDir);
    return (
      this.findTextConnectionIn(reg, explicitOverrideId) ??
      this.findTextConnectionIn(reg, reg.taskProviders?.[task]) ??
      this.findTextConnectionIn(reg, playthroughTextProviderId) ??
      activeConnectionOfKind(reg, "text")
    );
  }

  /** Exact text connection lookup without active-connection fallback.
   *  Null when the id is unknown or names an image connection. */
  textConnectionById(id: string): ProviderConnection | null {
    return this.findTextConnectionIn(getRegistry(this.dataDir), id);
  }

  /** The text connection a request should use: an explicit id when given (and it
   *  really is a text connection), else the active text connection. Same rule as
   *  `imageConnection`, and the reason a deleted choice degrades instead of failing. */
  textConnection(id?: string): ProviderConnection | null {
    const reg = getRegistry(this.dataDir);
    return (
      this.findTextConnectionIn(reg, id) ?? activeConnectionOfKind(reg, "text")
    );
  }

  /** Resolve a playthrough's pinned text provider ID (`playthrough.textProviderId > active`).
   *  Returns `undefined` when unset, blank, deleted, or non-text so downstream
   *  `getProvider` / `getContextWindow` / `getMaxTokens` gracefully fall back to global active. */
  resolvePlaythroughTextProviderId(
    playthroughTextProviderId?: string | null,
  ): string | undefined {
    const trimmed = playthroughTextProviderId?.trim();
    if (!trimmed) return undefined;
    return this.findTextConnectionIn(getRegistry(this.dataDir), trimmed)?.id;
  }

  /** Resolve a story-turn `TurnProvider` honoring `playthrough.textProviderId > active`. */
  getPlaythroughProvider(
    playthroughTextProviderId?: string | null,
  ): TurnProvider {
    return this.turnProviderForConnection(
      this.resolvePlaythroughTextConn(playthroughTextProviderId),
    );
  }

  /** Resolve a standalone ADR-0003 `ResolvedProviderConfig` for story-scoped
   *  calls like `/impersonate` (`playthrough.textProviderId > active`). */
  getPlaythroughProviderConfig(
    playthroughTextProviderId?: string | null,
  ): ResolvedProviderConfig | null {
    const conn = this.resolvePlaythroughTextConn(playthroughTextProviderId);
    return conn ? resolveConnectionConfig(conn, this.env) : null;
  }

  /** Single-snapshot resolver for `/turn` & `/retry` routes: reads `providers.json`
   *  once to produce the story-turn provider, resolved config, and auxiliary character provider. */
  resolveStoryTurnBundle(playthroughTextProviderId?: string | null): {
    provider: TurnProvider;
    config: ResolvedProviderConfig | null;
    characterProvider: TurnProvider;
  } {
    const reg = getRegistry(this.dataDir);
    const storyConn =
      this.findTextConnectionIn(reg, playthroughTextProviderId) ??
      activeConnectionOfKind(reg, "text");
    const characterConn =
      this.findTextConnectionIn(reg, reg.taskProviders?.character) ??
      this.findTextConnectionIn(reg, playthroughTextProviderId) ??
      activeConnectionOfKind(reg, "text");
    return {
      provider: this.turnProviderForConnection(storyConn),
      config: storyConn ? resolveConnectionConfig(storyConn, this.env) : null,
      characterProvider: this.turnProviderForConnection(characterConn),
    };
  }

  /** Context window matching `getPlaythroughProvider` so metering & budgeting
   *  always reflect the pinned model's window (or global active when unpinned/deleted). */
  getPlaythroughContextWindow(
    playthroughTextProviderId?: string | null,
  ): number {
    return (
      this.resolvePlaythroughTextConn(playthroughTextProviderId)
        ?.contextWindow ?? 32768
    );
  }

  /** Max output tokens matching `getPlaythroughProvider`. */
  getPlaythroughMaxTokens(playthroughTextProviderId?: string | null): number {
    return (
      this.resolvePlaythroughTextConn(playthroughTextProviderId)?.maxTokens ??
      1200
    );
  }

  /** Resolve an auxiliary story-scoped task provider ID (ADR-0003 / Decision #10):
   *  `explicitOverrideId (if valid) > taskProviders[task] (if valid) > playthrough.textProviderId (if valid) > active`. */
  resolvePlaythroughTaskProviderId(
    task: AiTaskKey,
    playthroughTextProviderId?: string | null,
    explicitOverrideId?: string | null,
  ): string | undefined {
    const reg = getRegistry(this.dataDir);
    const conn =
      this.findTextConnectionIn(reg, explicitOverrideId) ??
      this.findTextConnectionIn(reg, reg.taskProviders?.[task]) ??
      this.findTextConnectionIn(reg, playthroughTextProviderId);
    return conn?.id;
  }

  /** Resolve an auxiliary story-scoped task `TurnProvider`. */
  resolvePlaythroughTaskProvider(
    task: AiTaskKey,
    playthroughTextProviderId?: string | null,
    explicitOverrideId?: string | null,
  ): TurnProvider {
    return this.turnProviderForConnection(
      this.resolvePlaythroughTaskConn(
        task,
        playthroughTextProviderId,
        explicitOverrideId,
      ),
    );
  }

  /** Resolve an auxiliary story-scoped task `ResolvedProviderConfig`. */
  resolvePlaythroughTaskProviderConfig(
    task: AiTaskKey,
    playthroughTextProviderId?: string | null,
    explicitOverrideId?: string | null,
  ): ResolvedProviderConfig | null {
    const conn = this.resolvePlaythroughTaskConn(
      task,
      playthroughTextProviderId,
      explicitOverrideId,
    );
    return conn ? resolveConnectionConfig(conn, this.env) : null;
  }

  /** Unified per-task text-provider lookup (ADR-0003). `null` means follow active. */
  taskProviderId(task: AiTaskKey): string | null {
    return getRegistry(this.dataDir).taskProviders?.[task] ?? null;
  }

  /** Whether `taskProviders` explicitly owns `task` (including explicit `null` = "Follow active"). */
  hasExplicitTaskProvider(task: AiTaskKey): boolean {
    return task in (getRegistry(this.dataDir).taskProviders ?? {});
  }

  /** Unified per-task text-provider mutator (ADR-0003). */
  setTaskProviderOverrides(
    patch: TaskProviderOverrides,
  ): PublicProviderRegistry {
    return setRegistryTaskProviderOverrides(this.dataDir, patch);
  }

  /** Resolve effective provider ID: `explicitOverrideId > taskProviders[task] > active`. */
  resolveTaskProviderId(
    task: AiTaskKey,
    explicitOverrideId?: string | null,
  ): string | undefined {
    const trimmed = explicitOverrideId?.trim();
    if (trimmed) return trimmed;
    return this.taskProviderId(task) ?? undefined;
  }

  /** Resolve a `TurnProvider` for a task (`explicitOverrideId > taskProviders[task] > active`). */
  resolveTaskProvider(
    task: AiTaskKey,
    explicitOverrideId?: string | null,
  ): TurnProvider {
    return this.getProvider(
      this.resolveTaskProviderId(task, explicitOverrideId),
    );
  }

  /** Resolve a `ResolvedProviderConfig` for standalone ADR-0003 AI tasks
   *  (e.g. `impersonate`), returning `null` when no text connection is configured (mock mode). */
  resolveTaskProviderConfig(
    task: AiTaskKey,
    explicitOverrideId?: string | null,
  ): ResolvedProviderConfig | null {
    const id = this.resolveTaskProviderId(task, explicitOverrideId);
    const conn = this.textConnection(id);
    return conn ? resolveConnectionConfig(conn, this.env) : null;
  }

  /** Expose this manager's injected `fetchImpl` so standalone ADR-0003 tasks share test stubs. */
  getFetchImpl(): typeof fetch {
    return this.fetchImpl;
  }

  generationTextProviderId(): string | null {
    return this.taskProviderId("generation");
  }

  setGenerationTextProvider(id: string | null): PublicProviderRegistry {
    return this.setTaskProviderOverrides({ generation: id });
  }

  chapterTextProviderId(): string | null {
    return this.taskProviderId("chapter");
  }

  setChapterTextProvider(id: string | null): PublicProviderRegistry {
    return this.setTaskProviderOverrides({ chapter: id });
  }

  characterTextProviderId(): string | null {
    return this.taskProviderId("character");
  }

  setCharacterTextProvider(id: string | null): PublicProviderRegistry {
    return this.setTaskProviderOverrides({ character: id });
  }

  tagTextProviderId(): string | null {
    return this.taskProviderId("tag");
  }

  setTagTextProvider(id: string | null): PublicProviderRegistry {
    return this.setTaskProviderOverrides({ tag: id });
  }

  getTagProvider(): TurnProvider {
    return this.resolveTaskProvider("tag");
  }

  /** The stored embeddings provider override, or null when disabled (keyword-only).
   *  Unlike the other task overrides, null NEVER falls back to the active text connection. */
  embeddingTextProviderId(): string | null {
    return getRegistry(this.dataDir).embeddingTextProviderId ?? null;
  }

  embeddingModel(): string | null {
    return getRegistry(this.dataDir).embeddingModel ?? null;
  }

  setEmbeddingTextProvider(
    id: string | null,
    model?: string | null,
  ): PublicProviderRegistry {
    return setEmbeddingRegistryTextProvider(this.dataDir, id, model);
  }

  /** Lightweight lookup for the active embeddings model ID (or `null` when
   *  disabled / dangling), avoiding secret decryption or provider construction
   *  on read-only metering routes like `/context-usage`. */
  activeEmbeddingModel(): string | null {
    return resolveActiveEmbeddingModel(getRegistry(this.dataDir));
  }

  /** Returns an `EmbeddingProvider` when an explicit embeddings override is
   *  configured and matches an existing text connection; otherwise `null`
   *  (**Disabled — Keyword Only**). Never falls back to `activeTextConnection()`. */
  getEmbeddingProvider(): EmbeddingProvider | null {
    const reg = getRegistry(this.dataDir);
    const id = reg.embeddingTextProviderId;
    if (!id) return null;
    const conn = reg.connections.find((c) => c.id === id && c.kind === "text");
    if (!conn) return null;
    const resolvedModel = resolveActiveEmbeddingModel(reg);
    if (!resolvedModel) return null;
    const baseConfig = resolveConnectionConfig(conn, this.env);
    const provider = new OpenAICompatibleProvider(
      { ...baseConfig, model: resolvedModel },
      this.fetchImpl,
    );
    return {
      providerId: conn.id,
      model: resolvedModel,
      embedTexts: (texts, signal) =>
        provider.embedTexts(texts, signal, { throwOnError: true }),
    };
  }

  getProvider(id?: string): TurnProvider {
    const conn = this.textConnection(id);
    if (!conn) return new MockProvider(); // no text connection configured yet
    return new OpenAICompatibleProvider(
      resolveConnectionConfig(conn, this.env),
      this.fetchImpl,
      this.lookupScenario,
    );
  }

  /** The chosen connection's budget. Must take the same id as `getProvider`: budgeting
   *  the opening turn for a different model than the one writing it is silent. */
  getContextWindow(id?: string): number {
    return this.textConnection(id)?.contextWindow ?? 32768;
  }

  getMaxTokens(id?: string): number {
    return this.textConnection(id)?.maxTokens ?? 1200;
  }

  /** The image connection a request should use: an explicit id when given (and
   *  it really is an image connection), else the active image connection. */
  imageConnection(id?: string): ProviderConnection | null {
    if (id) {
      const explicit = this.imageConnectionById(id);
      if (explicit) return explicit;
    }
    return this.activeImageConnection();
  }

  /** The image connection an id names EXACTLY, without `imageConnection`'s
   *  active-connection fallback. Null when the id is unknown or names a text
   *  connection.
   *
   *  The re-send path needs this: a stored request body was composed for ONE
   *  dialect and ONE endpoint (and, on a1111, names the checkpoint it pinned), so
   *  a body whose connection has been deleted must be REPORTED — falling back to
   *  whatever is active now would post a body nothing ever composed to an
   *  endpoint that never asked for it, usually without an error. */
  imageConnectionById(id: string): ProviderConnection | null {
    const explicit = getRegistry(this.dataDir).connections.find(
      (c) => c.id === id && c.kind === "image",
    );
    return explicit ?? null;
  }

  /** The image provider for a request: the explicit connection when it resolves
   *  to a real image connection, else the active one, else the throwing
   *  placeholder that the route turns into a 400. */
  getImageProvider(id?: string): ImageProvider {
    const conn = this.imageConnection(id);
    if (!conn) return new UnconfiguredImageProvider();
    return createImageProvider(conn, this.env, this.fetchImpl);
  }

  /** The config used to WRITE image prompts: the image connection's
   *  promptProviderId when it still resolves to a text connection, else the
   *  playthrough's pinned textProviderId (if valid), else the active text
   *  connection. null ⇒ no text provider available (the route turns that into a 400). */
  resolveImagePromptConfig(
    imageConn: ProviderConnection | null,
    playthroughTextProviderId?: string | null,
  ): ResolvedProviderConfig | null {
    const reg = getRegistry(this.dataDir);
    if (imageConn?.promptProviderId) {
      const writer = reg.connections.find(
        (c) => c.id === imageConn.promptProviderId && c.kind === "text",
      );
      if (writer) return resolveConnectionConfig(writer, this.env);
    }
    const pinnedId = playthroughTextProviderId?.trim();
    if (pinnedId) {
      const pinned = reg.connections.find(
        (c) => c.id === pinnedId && c.kind === "text",
      );
      if (pinned) return resolveConnectionConfig(pinned, this.env);
    }
    const active = activeConnectionOfKind(reg, "text");
    return active ? resolveConnectionConfig(active, this.env) : null;
  }

  // ── Connection CRUD ──
  listConnections(): PublicProviderRegistry {
    return listConnections(this.dataDir);
  }
  createConnection(input: ProviderConnectionDraft): PublicProviderConnection {
    return createConnection(this.dataDir, input);
  }
  updateConnection(
    id: string,
    input: ProviderConnectionDraft,
  ): PublicProviderConnection {
    return updateConnection(this.dataDir, id, input);
  }
  duplicateConnection(id: string): PublicProviderConnection {
    return duplicateRegistryConnection(this.dataDir, id);
  }
  deleteConnection(id: string): PublicProviderRegistry {
    return deleteRegistryConnection(this.dataDir, id);
  }
  setActiveConnection(id: string): PublicProviderRegistry {
    return setActiveRegistryConnection(this.dataDir, id);
  }

  /** Unified probe target resolution with strict secret isolation:
   *  - When `allowOverrides` is `false` (`/test`, `/models`, `/image-styles`), a
   *    saved `id` is strictly pinned to its stored `baseUrl`, `apiKey`, and
   *    `apiStyle`, ignoring caller overrides so a saved secret can never be
   *    redirected to another host or dialect.
   *  - When `allowOverrides` is `true` (`/test-response`), caller `baseUrl` /
   *    `apiKey` overrides are permitted, guarded by the same-host check
   *    (`canReuseSavedKey`): stored secrets are reused ONLY when `baseUrl` is
   *    absent or normalizes to the same host as the saved connection, and
   *    `apiKey: null` explicitly suppresses the stored secret. */
  private resolveProbeTarget(
    input: {
      id?: string;
      baseUrl?: string;
      apiKey?: string | null;
      apiStyle?: ImageApiStyle;
    },
    options: {
      allowOverrides?: boolean;
      preloadedRegistry?: ReturnType<typeof getRegistry>;
    } = {},
  ): { baseUrl: string; apiKey?: string; apiStyle?: ImageApiStyle } {
    const { allowOverrides = false, preloadedRegistry } = options;
    const trimmedId = input.id?.trim();
    const saved = trimmedId
      ? (preloadedRegistry ?? getRegistry(this.dataDir)).connections.find(
          (c) => c.id === trimmedId,
        )
      : undefined;
    if (trimmedId && !saved) {
      throw providerNotFoundError(trimmedId);
    }

    if (saved && !allowOverrides) {
      return {
        baseUrl: saved.baseUrl,
        apiKey: saved.apiKey,
        apiStyle: saved.apiStyle,
      };
    }

    const effectiveApiStyle = input.apiStyle ?? saved?.apiStyle;
    const trimmedInputBaseUrl = input.baseUrl?.trim();
    const baseUrl = trimmedInputBaseUrl || saved?.baseUrl || "";
    if (!baseUrl) {
      throw new Error("baseUrl is required when no connection id is given");
    }

    const canReuseSavedKey =
      Boolean(saved) &&
      (!trimmedInputBaseUrl ||
        normalizeImageBaseUrl(trimmedInputBaseUrl, effectiveApiStyle) ===
          normalizeImageBaseUrl(saved!.baseUrl, saved!.apiStyle));

    const apiKey =
      input.apiKey === null
        ? undefined
        : typeof input.apiKey === "string" && input.apiKey.trim() !== ""
          ? input.apiKey.trim()
          : canReuseSavedKey
            ? saved?.apiKey
            : undefined;

    return {
      baseUrl,
      apiKey,
      apiStyle: effectiveApiStyle,
    };
  }

  async testConnection(input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string | null;
    apiStyle?: ImageApiStyle;
  }) {
    return testProviderConnection(
      this.resolveProbeTarget(input),
      this.fetchImpl,
    );
  }

  setTestPrompt(testPrompt: string | null): PublicProviderRegistry {
    return setProviderTestPrompt(this.dataDir, testPrompt);
  }

  async testResponse(input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string | null;
    model: string;
    textSource?: TextProviderSource | null;
    temperature?: number;
    maxTokens?: number;
    topP?: number | null;
    minP?: number | null;
    topA?: number | null;
    topK?: number | null;
    frequencyPenalty?: number | null;
    presencePenalty?: number | null;
    repetitionPenalty?: number | null;
    prompt?: string | null;
  }): Promise<TestResponseProbeResult> {
    const reg = getRegistry(this.dataDir);
    const target = this.resolveProbeTarget(
      {
        id: input.id,
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
      },
      { allowOverrides: true, preloadedRegistry: reg },
    );

    const promptToUse =
      input.prompt !== undefined ? input.prompt : reg.testPrompt;

    return testProviderResponse(
      {
        ...input,
        baseUrl: target.baseUrl,
        apiKey: target.apiKey,
        prompt: promptToUse,
      },
      this.fetchImpl,
    );
  }

  async fetchModels(input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string | null;
    type?: string;
    apiStyle?: ImageApiStyle;
  }): Promise<ModelsProbeResult> {
    return fetchProviderModels(
      { ...this.resolveProbeTarget(input), type: input.type },
      this.fetchImpl,
    );
  }

  /** Probe the provider's image style list (`GET <baseUrl>/image/styles`).
   *  Same target resolution as the models probe — a saved id uses the STORED
   *  key, which is never sent back to the client — except that a base URL is
   *  OPTIONAL: the endpoint is keyless and has a documented default host, so
   *  the probe's own fallback applies when the caller has none. An unknown id
   *  throws a 404 `ProviderRegistryError` (mapped by provider routes). */
  async fetchImageStyles(input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
  }): Promise<StylesProbeResult> {
    const trimmedId = input.id?.trim();
    if (trimmedId) {
      return fetchProviderImageStyles(
        this.resolveProbeTarget({ id: trimmedId }),
        this.fetchImpl,
      );
    }
    return fetchProviderImageStyles(
      { baseUrl: input.baseUrl, apiKey: input.apiKey },
      this.fetchImpl,
    );
  }

  /** Full stored key for a connection — used only for on-demand reveal in the UI. */
  getApiKey(id: string): { apiKey: string } {
    const reg = getRegistry(this.dataDir);
    const conn = reg.connections.find((c) => c.id === id);
    if (!conn) throw providerNotFoundError(id);
    return { apiKey: conn.apiKey ?? "" };
  }
}

export function createProviderManager(
  dataDir: string,
  scenariosDirOrLookup?: string | ((id: string) => ScenarioCard | null),
): ProviderManager {
  return new ProviderManager(dataDir, process.env, fetch, scenariosDirOrLookup);
}
