import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScenarioCard } from "../../src/schemas";
import { ScenarioLibrary } from "../../src/client/components/library/ScenarioLibrary";
import { BrainstormMessageRow } from "../../src/client/components/library/editor/character/BrainstormMessageRow";
import { ScenarioEditor } from "../../src/client/components/library/editor/scenario/ScenarioEditor";
import { ScenarioMetaArtTab } from "../../src/client/components/library/editor/scenario/ScenarioMetaArtTab";
import {
  reconcileExternalScenarioForm,
  scenarioFormToUpdate,
  scenarioToForm,
  type ScenarioForm,
} from "../../src/client/components/library/editor/scenario/scenarioEditorForm";
import { filterScenarios } from "../../src/engine/scenarioCards";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

const ORIGINAL_FETCH = globalThis.fetch;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeScenario(overrides: Partial<ScenarioCard> = {}): ScenarioCard {
  return {
    id: "scen_1",
    name: "Sunken Archive",
    summary: "Flooded library beneath the glass sea.",
    content: "[Premise]\nA flooded archive where {{user}} bargains with {{char}}.",
    tags: ["theme:fantasy", "setting:dungeon"],
    creator: "Worldsmith",
    creatorNotes: "Keep pacing eerie.",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    spec: "bobbinloom_scenario",
    specVersion: "1.0",
    cardVersion: "1.0",
    firstMes: "The tide laps against the archive steps, {{user}}.",
    alternateGreetings: ["Stormy arrival.", "Lanternlit descent."],
    linkedLorebookIds: ["lb_harbor"],
    ...overrides,
  };
}

function readRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function readRequestMethod(
  input: RequestInfo | URL,
  init?: RequestInit,
): string {
  return (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
}

function handleCommonSettingsRequest(
  url: string,
  method: string,
  brainstormSettings: {
    includeOriginalCard: boolean;
    textProviderId: string | null;
    allowNewSections: boolean;
    confirmReset: boolean;
  } = {
    includeOriginalCard: false,
    textProviderId: null,
    allowNewSections: true,
    confirmReset: true,
  },
): Response | null {
  if (url === "/api/settings/preferences" && method === "GET") {
    return jsonResponse({ preferences: {} });
  }
  if (url === "/api/settings/tag-taxonomy" && method === "GET") {
    return jsonResponse({
      tagTaxonomy: { customCategories: [], tagOverrides: {} },
    });
  }
  if (url === "/api/settings/brainstorm" && method === "GET") {
    return jsonResponse(brainstormSettings);
  }
  if (url === "/api/settings/providers" && method === "GET") {
    return jsonResponse({
      activeTextProviderId: "txt_1",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    });
  }
  if (url === "/api/lorebooks" && method === "GET") {
    return jsonResponse([]);
  }
  if (/^\/api\/scenarios\/[^/]+\/brainstorm$/.test(url) && method === "GET") {
    return jsonResponse({ error: "Not found" }, 404);
  }
  if (/^\/api\/scenarios\/[^/]+\/brainstorm$/.test(url) && method === "PUT") {
    return jsonResponse({
      v: 1,
      updatedAt: "2026-12-24T00:00:00.000Z",
      messages: [],
    });
  }
  return null;
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  });
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  const nextRand = mulberry32(seed);
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function readSidebarTagOrder(): string[] {
  const sidebar = screen.getByRole("complementary", {
    name: /Tags filter sidebar/i,
  });
  return within(sidebar)
    .getAllByRole("button")
    .map((btn) => btn.getAttribute("title") ?? "")
    .filter((title) => title.includes('Filter by "'));
}

function findPaginationSummary(pattern: RegExp): HTMLElement | null {
  return (
    screen.queryAllByText(
      (_, el) =>
        el?.classList.contains("base-pagination__summary") === true &&
        pattern.test(el.textContent ?? ""),
    )[0] ?? null
  );
}

function buildCollidingTagScenarios(): ScenarioCard[] {
  const collidingUpdatedAt = "2026-12-02T10:00:00.000Z";
  const tagFixtures: string[][] = [
    ["Theme:Fantasy", "setting:harbor"],
    ["theme:fantasy", "Mood:Noir"],
    ["THEME:FANTASY", "Setting:Harbor", "trope:mystery"],
    ["mood:noir", "theme:fantasy"],
    ["setting:harbor", "Trope:Mystery"],
    ["Theme:Cyberpunk", "Mood:Noir"],
    ["theme:cyberpunk", "setting:academy"],
    ["Setting:Academy", "trope:mystery"],
    ["alpha:one", "theme:fantasy"],
    ["Alpha:One", "setting:harbor"],
    ["beta:two", "mood:noir"],
    ["Beta:Two", "theme:cyberpunk"],
    ["gamma:three", "setting:harbor"],
  ];

  return tagFixtures.map((tags, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    return makeScenario({
      id: `scen_${num}`,
      name: `Scenario ${num}`,
      summary: `Deterministic fixture scenario ${num}.`,
      tags,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: collidingUpdatedAt,
    });
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetPreferencesStore();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = ORIGINAL_FETCH;
  resetPreferencesStore();
  window.localStorage.clear();
});

describe("ScenarioLibrary, ScenarioEditor & scenarioEditorForm hardening", () => {
  it.each([
    { label: "HTTP 500", mode: "http-500" as const },
    { label: "network rejection", mode: "network-reject" as const },
  ])(
    "BUG-205: ScenarioLibrary_TransientFetchFailureOnScenariosRevision_PreservesLoadedScenariosOpenEditorDraftAndStatus ($label)",
    async ({ mode }) => {
      // Arrange
      const initialScenario = makeScenario({
        id: "scen_1",
        name: "Sunken Archive",
        firstMes: "Initial opening",
      });
      let scenariosFetchCount = 0;
      let failureMode: "ok" | "http-500" | "network-reject" = "ok";

      globalThis.fetch = vi.fn(
        async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ): Promise<Response> => {
          const url = readRequestUrl(input);
          const method = readRequestMethod(input, init);
          if (url === "/api/scenarios" && method === "GET") {
            scenariosFetchCount += 1;
            if (failureMode === "http-500") {
              return jsonResponse({ error: "Temporary outage" }, 500);
            }
            if (failureMode === "network-reject") {
              return Promise.reject(new Error("Network offline"));
            }
            return jsonResponse([initialScenario]);
          }
          return (
            handleCommonSettingsRequest(url, method) ?? jsonResponse({})
          );
        },
      ) as unknown as typeof fetch;

      render(
        <TooltipProvider>
          <ScenarioLibrary variant="page" />
        </TooltipProvider>,
      );

      fireEvent.click(await screen.findByText("Sunken Archive"));
      expect(
        await screen.findByRole("heading", { name: /Edit: Sunken Archive/i }),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole("tab", { name: /Greetings/i }));
      fireEvent.change(screen.getByLabelText(/Primary Greeting/i), {
        target: { value: "Unsaved harbor greeting" },
      });
      expect(screen.getByText(/^Unsaved$/i)).toBeInTheDocument();

      // Act
      failureMode = mode;
      act(() => {
        preferencesStore.getState().bumpScenariosRevision();
      });
      await waitFor(() => {
        expect(scenariosFetchCount).toBeGreaterThanOrEqual(2);
      });
      await flushAsync();

      // Assert
      expect(scenariosFetchCount).toBeGreaterThanOrEqual(2);
      expect(
        screen.getByRole("heading", { name: /Edit: Sunken Archive/i }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: /New Scenario/i }),
      ).toBeNull();
      expect(screen.getByRole("tab", { name: /Greetings/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByLabelText(/Primary Greeting/i)).toHaveValue(
        "Unsaved harbor greeting",
      );
      expect(screen.getByText(/^Unsaved$/i)).toBeInTheDocument();

      const statusBanners = [
        ...screen.queryAllByRole("alert"),
        ...screen.queryAllByRole("status"),
      ];
      expect(
        statusBanners.some((el) =>
          /refresh|fail|outage|offline|error|could not|unable/i.test(
            el.textContent ?? "",
          ),
        ),
      ).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: /Back to List/i }));
      expect(
        await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i }),
      ).toBeInTheDocument();
    },
  );

  it("BUG-205: ScenarioLibrary_NewScenarioSaveThenRefreshFailure_FollowUpSaveUsesPutNotDuplicatePost", async () => {
    // Arrange
    const created = makeScenario({
      id: "scen_created",
      name: "Storm Spire",
      content: "[Premise]\nHigh cliffs.",
    });
    let serverScenarios: ScenarioCard[] = [];
    let failGetScenarios = false;
    let getScenariosCount = 0;
    const postBodies: unknown[] = [];
    const putCalls: Array<{ url: string; body: Partial<ScenarioCard> }> = [];

    globalThis.fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = readRequestUrl(input);
        const method = readRequestMethod(input, init);

        if (url === "/api/scenarios" && method === "GET") {
          getScenariosCount += 1;
          if (failGetScenarios) {
            return jsonResponse({ error: "Temporary outage" }, 500);
          }
          return jsonResponse(serverScenarios);
        }
        if (url === "/api/scenarios" && method === "POST") {
          postBodies.push(JSON.parse(String(init?.body ?? "{}")));
          serverScenarios = [created];
          return jsonResponse(created, 201);
        }
        if (url === "/api/scenarios/scen_created" && method === "PUT") {
          const parsed = JSON.parse(
            String(init?.body ?? "{}"),
          ) as Partial<ScenarioCard>;
          putCalls.push({ url, body: parsed });
          const updated: ScenarioCard = {
            ...created,
            ...parsed,
            id: created.id,
            name: parsed.name ?? created.name,
            content: parsed.content ?? created.content,
            tags: parsed.tags ?? created.tags,
            createdAt: created.createdAt,
            updatedAt: parsed.updatedAt ?? created.updatedAt,
          };
          serverScenarios = [updated];
          return jsonResponse(updated);
        }
        return handleCommonSettingsRequest(url, method) ?? jsonResponse({});
      },
    ) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <ScenarioLibrary variant="page" />
      </TooltipProvider>,
    );

    expect(await screen.findByText(/No scenarios yet/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /New Scenario/i }));

    fireEvent.change(screen.getByLabelText(/Scenario Name/i), {
      target: { value: "Storm Spire" },
    });
    fireEvent.change(screen.getByLabelText(/^Scenario Content$/i), {
      target: { value: "[Premise]\nHigh cliffs." },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    expect(
      await screen.findByRole("heading", { name: /Edit: Storm Spire/i }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
    });
    await flushAsync();

    // Act: edit again, survive a transient refresh outage, then save again
    fireEvent.change(screen.getByLabelText(/Scenario Name/i), {
      target: { value: "Storm Spire Revised" },
    });

    const getsBeforeFailure = getScenariosCount;
    failGetScenarios = true;
    act(() => {
      preferencesStore.getState().bumpScenariosRevision();
    });
    await waitFor(() => {
      expect(getScenariosCount).toBeGreaterThan(getsBeforeFailure);
    });
    await flushAsync();

    failGetScenarios = false;
    const saveButton = screen.getByRole("button", { name: /^Save$/i });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    // Assert
    await waitFor(() => {
      expect(putCalls).toHaveLength(1);
    });
    expect(postBodies).toHaveLength(1);
    expect(putCalls[0]).toMatchObject({
      url: "/api/scenarios/scen_created",
      body: expect.objectContaining({ name: "Storm Spire Revised" }),
    });
  });

  it("ScenarioLibrary_RefreshOrderFencingPageClampAndDeterministicTagCounts", async () => {
    // Arrange
    const all13 = buildCollidingTagScenarios();
    const all12 = all13.filter((card) => card.id !== "scen_13");
    const shuffled13 = shuffleWithSeed(all13, 1337);
    expect(shuffled13.map((c) => c.id)).not.toEqual(all13.map((c) => c.id));

    const rev1Deferred = createDeferred<Response>();
    const rev2Deferred = createDeferred<Response>();
    let scenarioResponses: Array<() => Promise<Response>> = [
      async () => jsonResponse(all13),
      () => rev1Deferred.promise,
      () => rev2Deferred.promise,
    ];
    let scenariosFetchCount = 0;

    globalThis.fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = readRequestUrl(input);
        const method = readRequestMethod(input, init);
        if (url === "/api/scenarios" && method === "GET") {
          const handler = scenarioResponses[scenariosFetchCount];
          scenariosFetchCount += 1;
          return handler ? handler() : jsonResponse(all12);
        }
        return handleCommonSettingsRequest(url, method) ?? jsonResponse({});
      },
    ) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <ScenarioLibrary variant="page" />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(findPaginationSummary(/Showing 1[–-]12 of 13 scenarios/i)).not.toBeNull();
    });
    const initialTagOrder = readSidebarTagOrder();
    expect(initialTagOrder.length).toBeGreaterThan(0);

    // Navigate to page 2 -> 1 card remaining (13 - 12 = 1)
    fireEvent.click(screen.getAllByRole("button", { name: /Next page/i })[0]!);
    await waitFor(() => {
      expect(screen.getAllByRole("article")).toHaveLength(1);
    });
    expect(
      findPaginationSummary(/Showing 13[–-]13 of 13 scenarios/i),
    ).not.toBeNull();

    // Act: trigger overlapping rev1 (stale 13 cards) then rev2 (12 cards); resolve rev2 first
    act(() => {
      preferencesStore.getState().bumpScenariosRevision();
    });
    act(() => {
      preferencesStore.getState().bumpScenariosRevision();
    });
    await waitFor(() => {
      expect(scenariosFetchCount).toBe(3);
    });

    await act(async () => {
      rev2Deferred.resolve(jsonResponse(all12));
      await rev2Deferred.promise;
    });
    await flushAsync();

    await act(async () => {
      rev1Deferred.resolve(jsonResponse(all13));
      await rev1Deferred.promise;
    });
    await flushAsync();

    // Assert: late rev1 never overwrites rev2, and pagination clamped to page 1 with 12 cards
    expect(screen.getAllByRole("article")).toHaveLength(12);
    expect(screen.queryByText("Scenario 13")).toBeNull();
    expect(findPaginationSummary(/of 13 scenarios/i)).toBeNull();
    expect(
      findPaginationSummary(/Showing 1[–-]12 of 12 scenarios/i),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Next page/i })).toBeNull();

    // Assert: seed-1337 permutation yields identical rendered tag sidebar ordering
    cleanup();
    resetPreferencesStore();
    scenariosFetchCount = 0;
    scenarioResponses = [async () => jsonResponse(shuffled13)];

    render(
      <TooltipProvider>
        <ScenarioLibrary variant="page" />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(findPaginationSummary(/Showing 1[–-]12 of 13 scenarios/i)).not.toBeNull();
    });
    expect(readSidebarTagOrder()).toEqual(initialTagOrder);
  });

  async function runScenarioBrainstormAllowNewSectionsCase({
    includeOriginalCard,
    allowNewSections,
  }: {
    includeOriginalCard: boolean;
    allowNewSections: boolean;
  }) {
    // Arrange
    let brainstormSettingsCalls = 0;
    const capturedBodies: Array<{
      allowNewSections?: boolean;
      includeOriginalCard?: boolean;
      scenario?: { ccv2Content?: string };
    }> = [];

    globalThis.fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = readRequestUrl(input);
        const method = readRequestMethod(input, init);

        if (url === "/api/settings/brainstorm" && method === "GET") {
          brainstormSettingsCalls += 1;
          return jsonResponse({
            includeOriginalCard,
            textProviderId: null,
            allowNewSections,
            confirmReset: true,
          });
        }
        if (url === "/api/scenarios/brainstorm" && method === "POST") {
          capturedBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as {
              allowNewSections?: boolean;
              includeOriginalCard?: boolean;
              scenario?: { ccv2Content?: string };
            },
          );
          return jsonResponse({
            reply: "Added [Factions].",
            proposedChanges: {
              sections: [{ header: "Factions", body: "Lantern Guild" }],
            },
          });
        }
        return handleCommonSettingsRequest(url, method) ?? jsonResponse({});
      },
    ) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <ScenarioEditor
          scenario={makeScenario({ ccv2Content: "ORIG CCV2" })}
          allLibraryTags={[]}
          taxonomyConfig={null}
          onScenarioUpdated={vi.fn()}
          onRequestDelete={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(brainstormSettingsCalls).toBeGreaterThanOrEqual(1);
    });
    await flushAsync();

    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    const callsBeforeOpenSettings = brainstormSettingsCalls;
    fireEvent.click(
      await screen.findByRole("button", {
        name: /AI Brainstorm Assistant settings/i,
      }),
    );

    await waitFor(() => {
      expect(brainstormSettingsCalls).toBeGreaterThan(callsBeforeOpenSettings);
      expect(
        (
          screen.getByRole("checkbox", {
            name: /Include Original Card Context/i,
          }) as HTMLInputElement
        ).checked,
      ).toBe(includeOriginalCard);
    });
    await flushAsync();

    expect(
      screen.queryByText(/Allow sections outside the current structure/i),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Done$/i }));

    // Act
    const composer = await screen.findByPlaceholderText(/Ask for ideas/i);
    fireEvent.change(composer, {
      target: { value: "Add a Factions section" },
    });
    fireEvent.click(screen.getByTitle(/Send message/i));

    expect(await screen.findByText("Added [Factions].")).toBeInTheDocument();

    // Assert
    expect(capturedBodies).toHaveLength(1);
    const body = capturedBodies[0]!;
    expect(body.allowNewSections).toBe(true);
    expect(body.includeOriginalCard).toBe(includeOriginalCard);
    if (includeOriginalCard) {
      expect(body.scenario?.ccv2Content).toBe("ORIG CCV2");
    } else {
      expect(body.scenario?.ccv2Content).toBeUndefined();
    }
  }

  it.each([
    { includeOriginalCard: false, allowNewSections: false },
    { includeOriginalCard: true, allowNewSections: false },
  ])(
    "BUG-206: ScenarioEditor_HiddenAllowNewSectionsFalse_AlwaysSendsAllowNewSectionsTrueToBrainstorm (includeOriginalCard=$includeOriginalCard, allowNewSections=$allowNewSections)",
    async (params) => {
      await runScenarioBrainstormAllowNewSectionsCase(params);
    },
  );

  it("ScenarioEditor_HiddenAllowNewSectionsTrue_SendsAllowNewSectionsTrueAndRespectsIncludeOriginalCard", async () => {
    await runScenarioBrainstormAllowNewSectionsCase({
      includeOriginalCard: false,
      allowNewSections: true,
    });
  });

  it("ScenarioEditorForm_50ExternalSyncReconciliationsAndUpdateIdempotency", () => {
    // Arrange
    const baseCard = makeScenario({
      id: "scen_sync",
      name: "Base Name",
      summary: "Base summary",
      content: "[Premise]\nBase content.",
      creator: "Base Creator",
      tags: ["theme:fantasy"],
      firstMes: "Base greeting",
      alternateGreetings: ["Alt 1"],
      linkedLorebookIds: ["lb_1"],
      updatedAt: "2026-12-01T00:00:00.000Z",
      avatarUpdatedAt: 1,
    });
    let prevInit: ScenarioForm = scenarioToForm(baseCard);
    let form: ScenarioForm = {
      ...prevInit,
      name: "Local Dirty Name",
      firstMes: "Local Dirty Greeting",
    };
    let latestCard: ScenarioCard = baseCard;

    // Act: 50 deterministic external sync reconciliations
    for (let i = 1; i <= 50; i += 1) {
      const nextCard: ScenarioCard = {
        ...latestCard,
        name: `External Name ${i}`,
        firstMes: `External Greeting ${i}`,
        creator: `Creator ${i}`,
        summary: `Summary ${i}`,
        tags: [`theme:iter_${i}`, "setting:harbor"],
        updatedAt: `2026-12-02T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
        avatarUpdatedAt: 100 + i,
      };
      const nextForm = scenarioToForm(nextCard);
      form = reconcileExternalScenarioForm(form, prevInit, nextForm);
      prevInit = nextForm;
      latestCard = nextCard;
    }

    // Assert: dirty local fields stay bit-identical; clean fields track iteration #50
    expect(form.name).toBe("Local Dirty Name");
    expect(form.firstMes).toBe("Local Dirty Greeting");
    expect(form.creator).toBe("Creator 50");
    expect(form.summary).toBe("Summary 50");
    expect(form.tags).toEqual(["theme:iter_50", "setting:harbor"]);

    // Act & Assert: scenarioFormToUpdate normalization and round-trip idempotency
    const messyForm: ScenarioForm = {
      ...form,
      name: "  Trimmed Scenario  ",
      summary: "  Short blurb  ",
      creator: "  Author  ",
      cardVersion: " 2.1 ",
      alternateGreetings: ["  ", "Line A", ""],
      linkedLorebookIds: [" lb_1 ", "", "lb_1", "lb_2"],
    };
    const firstUpdate = scenarioFormToUpdate(messyForm);
    expect(firstUpdate.linkedLorebookIds).toEqual(["lb_1", "lb_2"]);
    expect(firstUpdate.alternateGreetings).toEqual(["Line A"]);

    const roundTrippedCard: ScenarioCard = {
      ...latestCard,
      ...firstUpdate,
      name: firstUpdate.name ?? latestCard.name,
      content: firstUpdate.content ?? latestCard.content,
      tags: firstUpdate.tags ?? latestCard.tags,
    };
    const secondUpdate = scenarioFormToUpdate(scenarioToForm(roundTrippedCard));
    expect(secondUpdate).toEqual(firstUpdate);
  });

  it("ScenarioLibrary_PostSaveRefreshOutage_StillCompletesSaveClearsUnsavedAndUsesPutNext", async () => {
    // Arrange: POST/PUT succeed while every post-save GET /api/scenarios returns 500
    const created = makeScenario({
      id: "scen_post_outage",
      name: "Beacon Ridge",
      content: "[Premise]\nSignal tower.",
    });
    let initialLoadDone = false;
    let postCount = 0;
    const putCalls: Array<{ url: string; body: Partial<ScenarioCard> }> = [];

    globalThis.fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = readRequestUrl(input);
        const method = readRequestMethod(input, init);

        if (url === "/api/scenarios" && method === "GET") {
          if (!initialLoadDone) {
            initialLoadDone = true;
            return jsonResponse([]);
          }
          return jsonResponse({ error: "List refresh outage" }, 500);
        }
        if (url === "/api/scenarios" && method === "POST") {
          postCount += 1;
          return jsonResponse(created, 201);
        }
        if (url === "/api/scenarios/scen_post_outage" && method === "PUT") {
          const parsed = JSON.parse(
            String(init?.body ?? "{}"),
          ) as Partial<ScenarioCard>;
          putCalls.push({ url, body: parsed });
          return jsonResponse({ ...created, ...parsed });
        }
        return handleCommonSettingsRequest(url, method) ?? jsonResponse({});
      },
    ) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <ScenarioLibrary variant="page" />
      </TooltipProvider>,
    );

    expect(await screen.findByText(/No scenarios yet/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /New Scenario/i }));

    fireEvent.change(screen.getByLabelText(/Scenario Name/i), {
      target: { value: "Beacon Ridge" },
    });
    fireEvent.change(screen.getByLabelText(/^Scenario Content$/i), {
      target: { value: "[Premise]\nSignal tower." },
    });

    // Act: save while background GET /api/scenarios fails
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    // Assert: save succeeds, Unsaved clears, editor switches to Edit: Beacon Ridge
    expect(
      await screen.findByRole("heading", { name: /Edit: Beacon Ridge/i }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText(/^Unsaved$/i)).toBeNull();
      expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
    });
    expect(
      screen.getByText(/created and saved successfully/i),
    ).toBeInTheDocument();

    // Act: edit and save again -> must PUT, not duplicate POST
    fireEvent.change(screen.getByLabelText(/Scenario Name/i), {
      target: { value: "Beacon Ridge v2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(putCalls).toHaveLength(1);
    });
    expect(postCount).toBe(1);
    expect(putCalls[0]?.body.name).toBe("Beacon Ridge v2");
  });

  it("ScenarioMetaArtTab_CoverCropUploadFailure_RendersErrorInsideOpenCropModal", async () => {
    // Arrange: mock Image load + canvas drawing so ImageCropModal enables Apply headlessly
    const originalImage = globalThis.Image;
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        save: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        closePath: vi.fn(),
        clip: vi.fn(),
        restore: vi.fn(),
      } as unknown as CanvasRenderingContext2D);
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/png;base64,ZmFrZQ==");

    class MockImage {
      crossOrigin = "";
      naturalWidth = 400;
      naturalHeight = 400;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    globalThis.fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = readRequestUrl(input);
        const method = readRequestMethod(input, init);
        if (url === "/api/scenarios/scen_1/cover" && method === "POST") {
          return jsonResponse({ error: "Cover payload too large" }, 413);
        }
        return handleCommonSettingsRequest(url, method) ?? jsonResponse({});
      },
    ) as unknown as typeof fetch;

    try {
      const card = makeScenario();
      render(
        <TooltipProvider>
          <ScenarioMetaArtTab
            editingId={card.id}
            scenario={card}
            form={scenarioToForm(card)}
            setForm={vi.fn()}
            saving={false}
            onScenarioUpdated={vi.fn()}
            onRequestDelete={vi.fn()}
          />
        </TooltipProvider>,
      );

      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      const pngFile = new File(["fake-png"], "cover.png", {
        type: "image/png",
      });
      fireEvent.change(fileInput, { target: { files: [pngFile] } });

      const cropDialog = await screen.findByRole("dialog", {
        name: /Crop 1:1 Profile Avatar/i,
      });
      const applyBtn = await within(cropDialog).findByRole("button", {
        name: /Apply Profile Avatar/i,
      });
      await waitFor(() => {
        expect(applyBtn).toBeEnabled();
      });

      // Act
      fireEvent.click(applyBtn);

      // Assert: error is visible inside the open ImageCropModal without losing framing
      expect(
        await within(cropDialog).findByText(/Cover payload too large/i),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("dialog", { name: /Crop 1:1 Profile Avatar/i }),
      ).toBeInTheDocument();
    } finally {
      globalThis.Image = originalImage;
      getContextSpy.mockRestore();
      toDataUrlSpy.mockRestore();
    }
  });

  it("BrainstormMessageRow_EmptyCreatorNotesClearAndScenarioCopy_RendersClearRowAndScenarioLabels", () => {
    // Arrange
    const onApplyField = vi.fn();
    render(
      <TooltipProvider>
        <BrainstormMessageRow
          entityType="scenario"
          message={{
            id: "m_clear",
            role: "assistant",
            content: "Clearing notes and tags, renaming scenario.",
            proposedChanges: {
              name: "Renamed Harbor",
              tags: [],
              creatorNotes: "",
            },
          }}
          characterName="Sunken Archive"
          isLastAssistant
          loading={false}
          onEditMessage={vi.fn()}
          onRevertAndRetry={vi.fn()}
          onRegenerate={vi.fn()}
          onApplySection={vi.fn()}
          onApplyField={onApplyField}
          onApplyAll={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Assert: empty-string creatorNotes renders Clear Notes action + scenario copy
    const clearNotesBtn = screen.getByRole("button", { name: /Clear Notes/i });
    expect(clearNotesBtn).toBeInTheDocument();
    expect(clearNotesBtn).toHaveAttribute(
      "title",
      expect.stringMatching(/Clear Creator's Notes on this scenario/i),
    );
    expect(
      screen.getByText(/Clears Creator's Notes on the scenario draft\./i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Clears all tags on the scenario draft\./i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Apply Name/i }),
    ).toHaveAttribute("title", "Apply proposed scenario name");
    expect(
      screen.getByRole("button", { name: /Clear Tags/i }),
    ).toHaveAttribute("title", "Clear all tags on this scenario");

    // Act: clicking Clear Notes dispatches creatorNotes field apply
    fireEvent.click(clearNotesBtn);
    expect(onApplyField).toHaveBeenCalledWith(
      "creatorNotes",
      expect.objectContaining({ creatorNotes: "" }),
      "m_clear",
    );
  });

  it("filterScenarios_SupportsQuotedPhrasesNegationWildcardsAndTagCanonicalization", () => {
    const cards = [
      makeScenario({
        id: "scen_fantasy",
        name: "Sunken Archive",
        creator: "Worldsmith",
        tags: ["theme:dark_fantasy", "setting:harbor"],
      }),
      makeScenario({
        id: "scen_cyber",
        name: "Neon Archive",
        creator: "CyberDev",
        tags: ["theme:cyberpunk", "setting:spire"],
      }),
    ];

    expect(filterScenarios(cards, '"sunken archive"').map((c) => c.id)).toEqual(
      ["scen_fantasy"],
    );
    expect(filterScenarios(cards, "archive -cyberpunk").map((c) => c.id)).toEqual(
      ["scen_fantasy"],
    );
    expect(filterScenarios(cards, "tag:theme:* -tag:theme:cyberpunk").map((c) => c.id)).toEqual(
      ["scen_fantasy"],
    );
    expect(filterScenarios(cards, "creator:worldsmith").map((c) => c.id)).toEqual(
      ["scen_fantasy"],
    );
  });
});
