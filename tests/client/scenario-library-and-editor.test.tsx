import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type {
  CharacterTemplate,
  LorebookSummary,
  Playthrough,
  ScenarioCard,
} from "../../src/schemas";

const ORIGINAL_FETCH = globalThis.fetch;

// ── Pure / Store / Navigation / API Imports ──
import {
  copyCharacterToScenario,
  createScenario,
  deleteScenario,
  deleteScenarioCover,
  duplicateScenario,
  exportScenario,
  fetchScenario,
  fetchScenarios,
  getScenarioCoverUrl,
  importScenario,
  notifyLorebooksUpdated,
  onLorebooksUpdated,
  updateScenario,
  uploadScenarioCover,
} from "../../src/client/api";
import { HOME_TABS, parseRouteFromSearch, routeToUrl } from "../../src/client/engine/urlSync";
import { useModalState } from "../../src/client/hooks/useModalState";
import { didPromptContextChange } from "../../src/client/stores/playthroughLifecycleActions";
import {
  createPlaythroughStore,
  playthroughStore,
  resetPlaythroughStore,
} from "../../src/client/stores/playthroughStore";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import { AppHeader } from "../../src/client/components/navigation/AppHeader";
import { BrainstormMessageRow } from "../../src/client/components/library/editor/character/BrainstormMessageRow";
import { CharacterEditor } from "../../src/client/components/library/editor/character/CharacterEditor";
import { CharacterLibrary } from "../../src/client/components/library/CharacterLibrary";
import { ScenarioLibrary } from "../../src/client/components/library/ScenarioLibrary";
import { ScenarioEditor } from "../../src/client/components/library/editor/scenario/ScenarioEditor";
import { PlayView } from "../../src/client/components/views/PlayView/PlayView";

function makeScenario(overrides: Partial<ScenarioCard> = {}): ScenarioCard {
  return {
    id: "scen_1",
    name: "Sunken Archive %s %n 100%",
    summary: "Flooded library beneath the glass sea.",
    content: "[Premise]\nA flooded archive where {{user}} bargains with {{char}}.",
    tags: ["theme:fantasy", "setting:dungeon"],
    creator: "Worldsmith",
    creatorNotes: "Keep pacing eerie %s 100%.",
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

function makeCharacter(
  overrides: Partial<CharacterTemplate> = {},
): CharacterTemplate {
  return {
    id: "char_1",
    name: "Aria",
    version: 1,
    content: "[Species]: Elf\n\n[Personality]\nCurious",
    summary: "Archivist",
    startingClothing: [],
    tags: ["species:elf"],
    ...overrides,
  };
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  const base = createInitialPlaythrough("Run 1");
  return {
    ...base,
    id: "pt_1",
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createDefaultSettingsFetchStub(): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/settings/preferences") {
      return jsonResponse({ preferences: {} });
    }
    if (url === "/api/settings/tag-taxonomy") {
      return jsonResponse({
        tagTaxonomy: { customCategories: [], tagOverrides: {} },
      });
    }
    if (url === "/api/settings/brainstorm") {
      return jsonResponse({
        includeOriginalCard: false,
        textProviderId: null,
        allowNewSections: true,
        confirmReset: true,
      });
    }
    if (url === "/api/settings/providers") {
      return jsonResponse({
        activeTextProviderId: "",
        activeImageProviderId: "",
        connections: [],
        warnings: [],
      });
    }
    if (url === "/api/lorebooks") {
      return jsonResponse([]);
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetPreferencesStore();
  globalThis.fetch = createDefaultSettingsFetchStub();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = ORIGINAL_FETCH;
  resetPlaythroughStore();
  resetPreferencesStore();
});

describe("Tranche 3.1: Client API, Store Reactivity & Navigation Alignment", () => {
  it("exposes complete scenario CRUD, cover, import/export, and copyCharacterToScenario APIs wired to scenariosRevision", async () => {
    const scenario = makeScenario();
    const lorebookListener = vi.fn();
    const unsubLorebook = onLorebooksUpdated(lorebookListener);

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const createObjectURLSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:scenario-export");
    const revokeObjectURLSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/scenarios" && method === "GET") {
        return jsonResponse([scenario]);
      }
      if (url === "/api/scenarios/scen_1" && method === "GET") {
        return jsonResponse(scenario);
      }
      if (url === "/api/scenarios" && method === "POST") {
        return jsonResponse(scenario, 201);
      }
      if (url === "/api/scenarios/scen_1" && method === "PUT") {
        return jsonResponse({ ...scenario, name: "Renamed" });
      }
      if (url === "/api/scenarios/scen_1/duplicate" && method === "POST") {
        return jsonResponse({ ...scenario, id: "scen_2", name: "Copy" }, 201);
      }
      if (url === "/api/scenarios/scen_1" && method === "DELETE") {
        return jsonResponse({ ok: true });
      }
      if (url === "/api/scenarios/import" && method === "POST") {
        return jsonResponse(
          {
            record: scenario,
            created: true,
            importedLorebook: { id: "lb_1", name: "Auto Lore", entryCount: 3 },
          },
          201,
        );
      }
      if (url.startsWith("/api/scenarios/scen_1/export") && method === "GET") {
        const parsedUrl = new URL(url, "http://localhost");
        const fmt = parsedUrl.searchParams.get("format") ?? "webp";
        return new Response(new Blob(["exported"]), {
          status: 200,
          headers: {
            "X-Export-Format": fmt,
            "Content-Disposition": `attachment; filename="sunken.${fmt}"`,
          },
        });
      }
      if (url === "/api/scenarios/scen_1/cover" && method === "POST") {
        return jsonResponse({
          record: { ...scenario, customPortrait: "cover.webp", avatarUpdatedAt: 123 },
        });
      }
      if (url === "/api/scenarios/scen_1/cover" && method === "DELETE") {
        return jsonResponse({
          record: { ...scenario, customPortrait: undefined, avatarUpdatedAt: undefined },
        });
      }
      if (url === "/api/characters/char_1/copy-to-scenario" && method === "POST") {
        return jsonResponse({ record: { ...scenario, id: "scen_from_char" } }, 201);
      }
      return jsonResponse({ error: `Unhandled ${method} ${url}` }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      expect(preferencesStore.getState().scenariosRevision).toBe(0);
      expect(getScenarioCoverUrl("scen_1", 99)).toBe("/api/scenarios/scen_1/cover?t=99");

      expect(await fetchScenarios()).toHaveLength(1);
      expect((await fetchScenario("scen_1")).id).toBe("scen_1");

      await createScenario({ name: "Sunken Archive", content: "Body" });
      expect(preferencesStore.getState().scenariosRevision).toBe(1);

      await updateScenario("scen_1", { name: "Renamed" });
      expect(preferencesStore.getState().scenariosRevision).toBe(2);

      await duplicateScenario("scen_1");
      expect(preferencesStore.getState().scenariosRevision).toBe(3);

      await uploadScenarioCover("scen_1", "AAAA", "cover.png");
      expect(preferencesStore.getState().scenariosRevision).toBe(4);

      await deleteScenarioCover("scen_1");
      expect(preferencesStore.getState().scenariosRevision).toBe(5);

      await importScenario("world.png", "AAAA");
      expect(preferencesStore.getState().scenariosRevision).toBe(6);
      expect(lorebookListener).toHaveBeenCalledTimes(1);

      await deleteScenario("scen_1");
      expect(preferencesStore.getState().scenariosRevision).toBe(7);

      const copied = await copyCharacterToScenario("char_1");
      expect(copied.record.id).toBe("scen_from_char");
      expect(preferencesStore.getState().scenariosRevision).toBe(8);

      for (const format of [
        "webp",
        "png",
        "json",
        "ccv2-png",
        "ccv2-json",
      ] as const) {
        const actual = await exportScenario("scen_1", "Sunken Archive", { format });
        expect(actual).toBe(format);
      }
      expect(anchorClickSpy).toHaveBeenCalledTimes(5);
      expect(createObjectURLSpy).toHaveBeenCalledTimes(5);
      expect(revokeObjectURLSpy).toHaveBeenCalledTimes(5);
    } finally {
      unsubLorebook();
    }
  });

  it("tracks scenarioId changes in didPromptContextChange", () => {
    const base = makePlaythrough({ scenarioId: undefined });
    const same = { ...base, scenarioId: undefined };
    const attached = { ...base, scenarioId: "scen_1" };
    const swapped = { ...base, scenarioId: "scen_2" };

    expect(didPromptContextChange(base, same)).toBe(false);
    expect(didPromptContextChange(base, attached)).toBe(true);
    expect(didPromptContextChange(attached, swapped)).toBe(true);
    expect(didPromptContextChange(swapped, base)).toBe(true);
  });

  it("aligns HOME_TABS, urlSync, AppHeader tabs, and useModalState with Scenarios after Playthroughs", () => {
    expect(HOME_TABS).toEqual([
      "playthroughs",
      "scenarios",
      "characters",
      "lorebooks",
      "personas",
      "docs",
    ]);
    expect(parseRouteFromSearch("?tab=scenarios")).toEqual({
      view: "home",
      tab: "scenarios",
    });
    expect(routeToUrl({ view: "home", tab: "scenarios" })).toBe(
      "/?tab=scenarios",
    );

    const onOpenModal = vi.fn();
    const { rerender } = render(
      <TooltipProvider>
        <AppHeader
          view="home"
          activeHomeTab="scenarios"
          onSelectHomeTab={vi.fn()}
          onOpenModal={onOpenModal}
          onGoHome={vi.fn()}
          onNewPlaythrough={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenDocs={vi.fn()}
        />
      </TooltipProvider>,
    );

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.trim())).toEqual([
      "Playthroughs",
      "Scenarios",
      "Characters",
      "Lorebooks",
      "Personas",
      "Docs",
    ]);

    rerender(
      <TooltipProvider>
        <AppHeader
          view="play"
          activeHomeTab="playthroughs"
          activePlaythroughName="Test Run"
          onSelectHomeTab={vi.fn()}
          onOpenModal={onOpenModal}
          onGoHome={vi.fn()}
          onNewPlaythrough={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenDocs={vi.fn()}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /Scenarios/i }));
    expect(onOpenModal).toHaveBeenCalledWith("scenarios");

    const { result } = renderHook(() => useModalState());
    expect(result.current.scenarioManagerOpen).toBe(false);
    act(() => {
      result.current.openScenario("scen_42");
    });
    expect(result.current.scenarioManagerOpen).toBe(true);
    expect(result.current.scenarioEditingId).toBe("scen_42");
    act(() => {
      result.current.closeModal();
    });
    expect(result.current.scenarioManagerOpen).toBe(false);
    expect(result.current.scenarioEditingId).toBeUndefined();
  });
});

describe("Tranche 3.1: ScenarioLibrary (Booru Gallery, Modal Mode & Safe Delete)", () => {
  it("renders empty, populated, and adversarial cards in page & dialog modes, supports search/tag filter, duplicate, and ConfirmModal delete", async () => {
    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    let scenarios: ScenarioCard[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/scenarios" && method === "GET") {
        return jsonResponse(scenarios);
      }
      if (url === "/api/scenarios/scen_1/duplicate" && method === "POST") {
        const copy = makeScenario({
          id: "scen_copy",
          name: "Sunken Archive (Copy)",
        });
        scenarios = [...scenarios, copy];
        return jsonResponse(copy, 201);
      }
      if (url === "/api/scenarios/scen_1" && method === "DELETE") {
        scenarios = scenarios.filter((s) => s.id !== "scen_1");
        return jsonResponse({ ok: true });
      }
      if (url === "/api/lorebooks" && method === "GET") {
        return jsonResponse([]);
      }
      if (url === "/api/settings/preferences" && method === "GET") {
        return jsonResponse({ preferences: {} });
      }
      if (url === "/api/settings/tag-taxonomy" && method === "GET") {
        return jsonResponse({
          tagTaxonomy: { customCategories: [], tagOverrides: {} },
        });
      }
      if (url === "/api/settings/brainstorm" && method === "GET") {
        return jsonResponse({
          includeOriginalCard: false,
          textProviderId: null,
          allowNewSections: true,
          confirmReset: true,
        });
      }
      if (url.endsWith("/brainstorm") && method === "GET") {
        return jsonResponse({ error: "Not found" }, 404);
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1. Empty state in page variant
    const { unmount } = render(
      <TooltipProvider>
        <ScenarioLibrary variant="page" />
      </TooltipProvider>,
    );
    expect(await screen.findByText(/No scenarios yet/i)).toBeInTheDocument();
    unmount();

    // 2. Populated + adversarial strings in dialog variant
    scenarios = [
      makeScenario({
        id: "scen_1",
        name: "Sunken Archive %s %n 100% <script>alert(1)</script>",
        tags: ["theme:fantasy", "setting:dungeon"],
      }),
      makeScenario({
        id: "scen_2",
        name: "Neon Spire",
        summary: "Rainy cyberpunk tower",
        tags: ["theme:cyberpunk"],
      }),
    ];

    render(
      <TooltipProvider>
        <ScenarioLibrary variant="dialog" open onClose={vi.fn()} />
      </TooltipProvider>,
    );

    expect(
      await screen.findByText(
        "Sunken Archive %s %n 100% <script>alert(1)</script>",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Neon Spire")).toBeInTheDocument();

    // Search filters list
    const searchBox = screen.getByLabelText(/Search scenarios/i);
    fireEvent.change(searchBox, { target: { value: "Neon" } });
    expect(screen.getByText("Neon Spire")).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Sunken Archive %s %n 100% <script>alert(1)</script>",
      ),
    ).toBeNull();
    fireEvent.change(searchBox, { target: { value: "" } });

    // Open card action menu and delete -> opens ConfirmModal (never window.confirm)
    const menuBtn = screen.getByRole("button", {
      name: /Actions for Sunken Archive/i,
    });
    fireEvent.pointerDown(menuBtn, { button: 0, ctrlKey: false });
    fireEvent.click(menuBtn);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Delete$/i }));

    const confirmDialog = await screen.findByRole("dialog", {
      name: /Delete Scenario/i,
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: /^Delete$/i }),
    );

    await waitFor(() => {
      expect(
        screen.queryByText(
          "Sunken Archive %s %n 100% <script>alert(1)</script>",
        ),
      ).toBeNull();
    });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("opens ScenarioEditor once for initialEditingId and stays on library list after clicking Back to List", async () => {
    const scenario = makeScenario({ id: "scen_initial", name: "Clockwork Vault" });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/scenarios" && method === "GET") {
        return jsonResponse([scenario]);
      }
      if (url === "/api/lorebooks" && method === "GET") {
        return jsonResponse([]);
      }
      if (url === "/api/settings/preferences") {
        return jsonResponse({ preferences: {} });
      }
      if (url === "/api/settings/tag-taxonomy") {
        return jsonResponse({
          tagTaxonomy: { customCategories: [], tagOverrides: {} },
        });
      }
      if (url === "/api/settings/brainstorm") {
        return jsonResponse({
          includeOriginalCard: false,
          textProviderId: null,
          allowNewSections: true,
          confirmReset: true,
        });
      }
      if (url.endsWith("/brainstorm") && method === "GET") {
        return jsonResponse({ error: "Not found" }, 404);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <ScenarioLibrary
          variant="dialog"
          open
          initialEditingId="scen_initial"
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Auto-opens ScenarioEditor for `scen_initial`
    expect(
      await screen.findByRole("heading", { name: /Edit: Clockwork Vault/i }),
    ).toBeInTheDocument();

    // Clicking "Back to List" must close ScenarioEditor and STAY closed showing the gallery
    fireEvent.click(screen.getByRole("button", { name: /Back to List/i }));

    expect(
      await screen.findByLabelText(/Search scenarios/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Edit: Clockwork Vault/i })).toBeNull();
    expect(screen.getByText("Clockwork Vault")).toBeInTheDocument();
  });

  it("supports import (with auto-imported lorebook revisions), duplicate, and unsaved ConfirmModal when closing dialog variant", async () => {
    let scenarios: ScenarioCard[] = [
      makeScenario({ id: "scen_1", name: "Glass Sea" }),
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/scenarios" && method === "GET") {
        return jsonResponse(scenarios);
      }
      if (url === "/api/scenarios/import" && method === "POST") {
        const imported = makeScenario({
          id: "scen_imported",
          name: "Imported Realm",
          linkedLorebookIds: ["lb_auto"],
        });
        scenarios = [...scenarios, imported];
        return jsonResponse(
          {
            record: imported,
            created: true,
            importedLorebook: {
              id: "lb_auto",
              name: "Realm Lore",
              entryCount: 5,
            },
          },
          201,
        );
      }
      if (url === "/api/scenarios/scen_1/duplicate" && method === "POST") {
        const dup = makeScenario({
          id: "scen_dup",
          name: "Glass Sea (Copy)",
        });
        scenarios = [...scenarios, dup];
        return jsonResponse(dup, 201);
      }
      if (url === "/api/lorebooks" && method === "GET") {
        return jsonResponse([]);
      }
      if (url === "/api/settings/preferences") {
        return jsonResponse({ preferences: {} });
      }
      if (url === "/api/settings/tag-taxonomy") {
        return jsonResponse({
          tagTaxonomy: { customCategories: [], tagOverrides: {} },
        });
      }
      if (url === "/api/settings/brainstorm") {
        return jsonResponse({
          includeOriginalCard: false,
          textProviderId: null,
          allowNewSections: true,
          confirmReset: true,
        });
      }
      if (url.endsWith("/brainstorm") && method === "GET") {
        return jsonResponse({ error: "Not found" }, 404);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const onClose = vi.fn();
    const { container } = render(
      <TooltipProvider>
        <ScenarioLibrary variant="dialog" open onClose={onClose} />
      </TooltipProvider>,
    );

    expect(await screen.findByText("Glass Sea")).toBeInTheDocument();
    expect(preferencesStore.getState().scenariosRevision).toBe(0);
    expect(preferencesStore.getState().lorebooksRevision).toBe(0);

    // 1. Import .json returning importedLorebook -> bumps BOTH scenariosRevision and lorebooksRevision
    const fileInput = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const importFile = new File(['{"name":"Imported Realm"}'], "realm.json", {
      type: "application/json",
    });
    fireEvent.change(fileInput, { target: { files: [importFile] } });

    await waitFor(() => {
      expect(preferencesStore.getState().scenariosRevision).toBe(1);
      expect(preferencesStore.getState().lorebooksRevision).toBe(1);
    });
    expect(
      await screen.findByText(/^Imported Realm$/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Realm Lore/i)).toBeInTheDocument();

    // 2. Duplicate via card action menu -> creates copy & opens in editor
    const menuBtn = screen.getByRole("button", {
      name: /Actions for Glass Sea$/i,
    });
    fireEvent.pointerDown(menuBtn, { button: 0, ctrlKey: false });
    fireEvent.click(menuBtn);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Duplicate$/i }),
    );

    expect(
      await screen.findByRole("heading", { name: /Edit: Glass Sea \(Copy\)/i }),
    ).toBeInTheDocument();
    expect(preferencesStore.getState().scenariosRevision).toBe(2);

    // 3. Make an unsaved edit and click dialog Close -> intercepts with ConfirmModal
    const nameInput = screen.getByLabelText(/Scenario Name/i);
    fireEvent.change(nameInput, { target: { value: "Unsaved Edit Name" } });
    fireEvent.click(screen.getByRole("button", { name: /^Close$/i }));

    expect(onClose).not.toHaveBeenCalled();
    const discardDialog = await screen.findByRole("dialog", {
      name: /Discard unsaved changes\?/i,
    });
    expect(discardDialog).toBeInTheDocument();
  });
});

describe("Tranche 3.1: 4-Tab ScenarioEditor, Brainstorm Parity & DEC-008 Guard", () => {
  it("supports all 4 tabs, token indicator, greetings reorder, lorebook checklist, AI tags with libraryTags, export menu, and Scenario Brainstorm with all 7 fields", async () => {
    const lorebooks: LorebookSummary[] = [
      { id: "lb_harbor", name: "Harbor Lore", entryCount: 4, scanDepth: 2 },
      { id: "lb_spire", name: "Spire Lore", entryCount: 8, scanDepth: 2 },
    ];
    const scenario = makeScenario({
      ccv2Content: "Original CCv2 description text",
      ccv2Scenario: "Original CCv2 scenario text",
      ccv2Personality: "Original CCv2 personality text",
      ccv2MesExample: "<START>\n{{char}}: Hi",
      ccv2CreatorNotes: "Original CCv2 creator notes",
      ccv2Tags: ["theme:horror"],
    });

    const suggestBodies: unknown[] = [];
    const brainstormBodies: unknown[] = [];
    const updateBodies: unknown[] = [];
    const exportedFormats: string[] = [];

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:exp");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();

        if (url === "/api/lorebooks" && method === "GET") {
          return jsonResponse(lorebooks);
        }
        if (url === "/api/settings/providers" && method === "GET") {
          return jsonResponse({
            activeTextProviderId: "txt_1",
            activeImageProviderId: "",
            connections: [],
            warnings: [],
          });
        }
        if (url === "/api/settings/brainstorm" && method === "GET") {
          return jsonResponse({
            includeOriginalCard: true,
            textProviderId: null,
            allowNewSections: true,
            confirmReset: true,
          });
        }
        if (url === "/api/scenarios/scen_1/brainstorm" && method === "GET") {
          return jsonResponse({ error: "Not found" }, 404);
        }
        if (url === "/api/scenarios/scen_1/brainstorm" && method === "PUT") {
          return jsonResponse({ v: 1, updatedAt: "", messages: [] });
        }
        if (url === "/api/scenarios/scen_1/brainstorm" && method === "DELETE") {
          return jsonResponse({ ok: true });
        }
        if (url === "/api/scenarios/brainstorm" && method === "POST") {
          brainstormBodies.push(JSON.parse(String(init?.body ?? "{}")));
          return jsonResponse({
            reply: "Here are full scenario proposals.",
            proposedChanges: {
              name: "Glass Sea Archive",
              summary: "A perilous sunken vault of forgotten laws.",
              fullContent: "[Premise]\nRewritten sunken archive content.",
              creatorNotes: "Updated notes.",
              tags: ["theme:mystery", "setting:underwater"],
              firstMes: "Water rises around your ankles, {{user}}.",
              alternateGreetings: ["Alt A", "Alt B"],
            },
          });
        }
        if (url === "/api/scenarios/suggest-tags" && method === "POST") {
          suggestBodies.push(JSON.parse(String(init?.body ?? "{}")));
          return jsonResponse({ tags: ["theme:mystery", "setting:dungeon"] });
        }
        if (url === "/api/scenarios/scen_1" && method === "PUT") {
          const parsed = JSON.parse(String(init?.body ?? "{}"));
          updateBodies.push(parsed);
          return jsonResponse({ ...scenario, ...parsed });
        }
        if (url.startsWith("/api/scenarios/scen_1/export") && method === "GET") {
          const parsedUrl = new URL(url, "http://localhost");
          const fmt = parsedUrl.searchParams.get("format") ?? "webp";
          exportedFormats.push(fmt);
          return new Response(new Blob(["data"]), {
            status: 200,
            headers: {
              "X-Export-Format": fmt,
              "Content-Disposition": `attachment; filename="scen.${fmt}"`,
            },
          });
        }
        return jsonResponse({});
      },
    ) as unknown as typeof fetch;

    const onSaved = vi.fn(async () => {});
    render(
      <TooltipProvider>
        <ScenarioEditor
          scenario={scenario}
          allLibraryTags={["theme:fantasy", "setting:dungeon"]}
          taxonomyConfig={null}
          onScenarioUpdated={vi.fn()}
          onRequestDelete={vi.fn()}
          onSaved={onSaved}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Header has estimated token indicator (~N tok) and all 4 tabs (including Original Diff)
    expect(screen.getByText(/~\d+ tok/i)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Content/i })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /Greetings & Lorebooks/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Meta & Art/i })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /Original Diff/i }),
    ).toBeInTheDocument();

    // Export dropdown triggers webp native export
    const exportBtn = screen.getByRole("button", { name: /^Export$/i });
    fireEvent.pointerDown(exportBtn, { button: 0, ctrlKey: false });
    fireEvent.click(exportBtn);
    fireEvent.click(await screen.findByRole("menuitem", { name: /WebP \(\.webp\)/i }));
    await waitFor(() => {
      expect(exportedFormats).toContain("webp");
      expect(anchorClickSpy).toHaveBeenCalled();
    });

    // Tab 1: AI Tag Suggestion modal sends `libraryTags` (DEC-009)
    fireEvent.click(screen.getByRole("button", { name: /Edit Tags by AI/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Edit Tags with AI/i }),
    );
    const suggestBtn = screen.getByText("Suggest Tags").closest("button");
    expect(suggestBtn).not.toBeNull();
    fireEvent.click(suggestBtn!);
    await waitFor(() => {
      expect(suggestBodies).toHaveLength(1);
    });
    expect(suggestBodies[0]).toMatchObject({
      libraryTags: ["theme:fantasy", "setting:dungeon"],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));

    // Tab 2: Greetings & Lorebooks — reorder alternate greetings + toggle lorebook checklist
    fireEvent.click(
      screen.getByRole("tab", { name: /Greetings & Lorebooks/i }),
    );
    await screen.findByText("Spire Lore");
    const altBefore = screen.getAllByLabelText(
      /^Alternate Greeting \d+$/i,
    ) as HTMLTextAreaElement[];
    expect(altBefore.map((el) => el.value)).toEqual([
      "Stormy arrival.",
      "Lanternlit descent.",
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: /Move Alternate Greeting 2 up/i }),
    );
    const altAfter = screen.getAllByLabelText(
      /^Alternate Greeting \d+$/i,
    ) as HTMLTextAreaElement[];
    expect(altAfter.map((el) => el.value)).toEqual([
      "Lanternlit descent.",
      "Stormy arrival.",
    ]);

    // Check Spire Lore in linked lorebooks checklist
    const spireCheckbox = screen.getByRole("checkbox", {
      name: /Spire Lore/i,
    }) as HTMLInputElement;
    expect(spireCheckbox.checked).toBe(false);
    fireEvent.click(spireCheckbox);
    expect(spireCheckbox.checked).toBe(true);

    // Tab 3: Meta & Art shows spec metadata, cover controls, and Danger Zone
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    expect(screen.getByText("bobbinloom_scenario")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Upload Cover/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Delete Scenario/i }),
    ).toBeInTheDocument();

    // Tab 4: Original Diff shows preserved CCv2 fields
    fireEvent.click(screen.getByRole("tab", { name: /Original Diff/i }));
    expect(
      screen.getByText(/Original CCv2 description text/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Original CCv2 scenario text/i),
    ).toBeInTheDocument();

    // Open AI Brainstorm side panel, send prompt, verify all 7 fields render & apply
    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    const composer = await screen.findByPlaceholderText(/Ask for ideas/i);
    fireEvent.change(composer, {
      target: { value: "Upgrade this scenario completely" },
    });
    fireEvent.click(screen.getByTitle(/Send message/i));

    expect(
      await screen.findByText(/Here are full scenario proposals\./i),
    ).toBeInTheDocument();
    expect(brainstormBodies).toHaveLength(1);
    expect(brainstormBodies[0]).toMatchObject({
      includeOriginalCard: true,
      scenario: expect.objectContaining({
        ccv2Content: "Original CCv2 description text",
        ccv2Scenario: "Original CCv2 scenario text",
        ccv2Personality: "Original CCv2 personality text",
        ccv2MesExample: "<START>\n{{char}}: Hi",
        ccv2CreatorNotes: "Original CCv2 creator notes",
        ccv2Tags: ["theme:horror"],
      }),
    });

    // Scenario brainstorm renders summary, firstMes, and alternateGreetings proposals
    expect(
      screen.getByRole("button", { name: /Apply Summary/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Apply Opening Greeting/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Apply Alternate Greetings/i }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Apply All Proposed Changes/i }),
    );

    // Reset button honors confirmReset safety modal
    fireEvent.click(
      screen.getByRole("button", { name: /Clear chat session/i }),
    );
    const resetDialog = await screen.findByRole("dialog");
    expect(resetDialog).toHaveTextContent(/permanently delete/i);
    fireEvent.click(within(resetDialog).getByRole("button", { name: /^Cancel$/i }));

    // Save persists applied brainstorm edits + linked lorebooks
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(updateBodies).toHaveLength(1);
    });
    expect(updateBodies[0]).toMatchObject({
      name: "Glass Sea Archive",
      summary: "A perilous sunken vault of forgotten laws.",
      content: "[Premise]\nRewritten sunken archive content.",
      firstMes: "Water rises around your ankles, {{user}}.",
      alternateGreetings: ["Alt A", "Alt B"],
      linkedLorebookIds: ["lb_harbor", "lb_spire"],
    });
  });

  it("DEC-008 guard: keeps Character Brainstorm strictly scoped to its 5 fields (never rendering summary, firstMes, or alternateGreetings)", () => {
    render(
      <BrainstormMessageRow
        message={{
          id: "m1",
          role: "assistant",
          content: "Proposal with extra fields",
          proposedChanges: {
            name: "Lyra",
            summary: "Should NOT render in character mode",
            firstMes: "Greeting should NOT render in character mode",
            alternateGreetings: ["Alt should NOT render in character mode"],
            creatorNotes: "Visible notes",
          },
        }}
        characterName="Aria"
        isLastAssistant
        loading={false}
        onEditMessage={vi.fn()}
        onRevertAndRetry={vi.fn()}
        onRegenerate={vi.fn()}
        onApplySection={vi.fn()}
        onApplyField={vi.fn()}
        onApplyAll={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /Apply Name/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Apply Notes/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Apply Summary/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Apply Opening Greeting/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Apply Alternate Greetings/i }),
    ).toBeNull();
  });

  it("DEC-008 client-boundary guard: Apply All in CharacterEditor never mutates hidden firstMes or alternateGreetings from a persisted proposal", async () => {
    const updatePayloads: unknown[] = [];
    const character = makeCharacter({
      id: "char_dec008",
      name: "Aria",
      creatorNotes: "Original notes",
      firstMes: "Original opening greeting {{user}}",
      alternateGreetings: ["Original alt 1", "Original alt 2"],
    });

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/lorebooks" && method === "GET") {
          return jsonResponse([]);
        }
        if (url === "/api/settings/brainstorm" && method === "GET") {
          return jsonResponse({
            includeOriginalCard: false,
            textProviderId: null,
            allowNewSections: true,
            confirmReset: true,
          });
        }
        if (url === "/api/characters/char_dec008/brainstorm" && method === "GET") {
          return jsonResponse({
            v: 1,
            updatedAt: "2026-12-24T00:00:00.000Z",
            messages: [
              { id: "u1", role: "user", content: "Tweak Aria" },
              {
                id: "a1",
                role: "assistant",
                content: "Here is a proposal carrying extra hidden fields.",
                proposedChanges: {
                  name: "Aria Prime",
                  creatorNotes: "Refined notes",
                  summary: "Poisoned summary",
                  firstMes: "OVERWRITTEN GREETING",
                  alternateGreetings: ["OVERWRITTEN ALT"],
                },
              },
            ],
          });
        }
        if (url === "/api/characters/char_dec008/brainstorm" && method === "PUT") {
          return jsonResponse({ v: 1, updatedAt: "", messages: [] });
        }
        if (url === "/api/characters/char_dec008" && method === "PUT") {
          const parsed = JSON.parse(String(init?.body ?? "{}"));
          updatePayloads.push(parsed);
          return jsonResponse({ ...character, ...parsed });
        }
        return jsonResponse({});
      },
    ) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <CharacterEditor
          template={character}
          allLibraryTags={[]}
          taxonomyConfig={null}
          presetOptions={[]}
          targetFormatId={null}
          onTargetFormatChange={vi.fn()}
          targetFormat={DEFAULT_CHARACTER_FORMAT}
          convertLoading={false}
          onRequestConvert={vi.fn()}
          onRequestReformat={vi.fn()}
          onRequestDelete={vi.fn()}
          onTemplateUpdated={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    await screen.findByText(/Here is a proposal carrying extra hidden fields/i);

    fireEvent.click(
      screen.getByRole("button", { name: /Apply All Proposed Changes/i }),
    );

    // Allowed fields (name, creatorNotes) applied; hidden interop greetings untouched!
    expect(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
    ).toHaveValue("Aria Prime");

    fireEvent.click(
      screen.getByRole("tab", { name: /Greetings & Interop/i }),
    );
    expect(screen.getByLabelText(/Opening Greeting/i)).toHaveValue(
      "Original opening greeting {{user}}",
    );
    const altInputs = screen.getAllByLabelText(
      /^Alternate Greeting \d+$/i,
    ) as HTMLTextAreaElement[];
    expect(altInputs.map((el) => el.value)).toEqual([
      "Original alt 1",
      "Original alt 2",
    ]);

    // Save and verify wire payload preserves original greetings
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(updatePayloads).toHaveLength(1);
    });
    expect(updatePayloads[0]).toMatchObject({
      name: "Aria Prime",
      creatorNotes: "Refined notes",
      firstMes: "Original opening greeting {{user}}",
      alternateGreetings: ["Original alt 1", "Original alt 2"],
    });
  });

  it("hides Original Diff tab when scenario has no CCv2 backup fields and supports cover delete on Meta & Art", async () => {
    const deleteCoverCalls: string[] = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/lorebooks" && method === "GET") {
          return jsonResponse([]);
        }
        if (url === "/api/settings/brainstorm" && method === "GET") {
          return jsonResponse({
            includeOriginalCard: false,
            textProviderId: null,
            allowNewSections: true,
            confirmReset: true,
          });
        }
        if (url === "/api/scenarios/scen_plain/brainstorm" && method === "GET") {
          return jsonResponse({ error: "Not found" }, 404);
        }
        if (url === "/api/scenarios/scen_plain/cover" && method === "DELETE") {
          deleteCoverCalls.push(url);
          return jsonResponse({
            record: makeScenario({
              id: "scen_plain",
              customPortrait: undefined,
              avatarUpdatedAt: undefined,
            }),
          });
        }
        return jsonResponse({});
      },
    ) as unknown as typeof fetch;

    const onScenarioUpdated = vi.fn();
    render(
      <TooltipProvider>
        <ScenarioEditor
          scenario={makeScenario({
            id: "scen_plain",
            customPortrait: "cover.webp",
            avatarUpdatedAt: 42,
          })}
          allLibraryTags={[]}
          taxonomyConfig={null}
          onScenarioUpdated={onScenarioUpdated}
          onRequestDelete={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: /Original Diff/i })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    fireEvent.click(screen.getByRole("button", { name: /Delete Cover/i }));
    await waitFor(() => {
      expect(deleteCoverCalls).toHaveLength(1);
      expect(onScenarioUpdated).toHaveBeenCalledTimes(1);
    });
  });
});

describe("Tranche 3.1: Non-Destructive Copy to Scenarios on Character Cards", () => {
  it("triggers Copy to Scenarios from CharacterEditor header and CharacterLibrary menu without mutating or deleting the character", async () => {
    const character = makeCharacter({ id: "char_copy", name: "Vesper" });
    const copyCalls: string[] = [];

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();

        if (url === "/api/characters" && method === "GET") {
          return jsonResponse([character]);
        }
        if (
          url === "/api/characters/char_copy/copy-to-scenario" &&
          method === "POST"
        ) {
          copyCalls.push(url);
          return jsonResponse(
            { record: makeScenario({ id: "scen_copied", name: "Vesper" }) },
            201,
          );
        }
        if (url === "/api/lorebooks" && method === "GET") {
          return jsonResponse([]);
        }
        if (url === "/api/presets" && method === "GET") {
          return jsonResponse([]);
        }
        if (url === "/api/prompt-config" && method === "GET") {
          return jsonResponse({ activePresetId: "" });
        }
        if (url === "/api/settings/preferences" && method === "GET") {
          return jsonResponse({ preferences: {} });
        }
        if (url === "/api/settings/providers" && method === "GET") {
          return jsonResponse({
            activeTextProviderId: "",
            activeImageProviderId: "",
            connections: [],
            warnings: [],
          });
        }
        if (url === "/api/settings/brainstorm" && method === "GET") {
          return jsonResponse({
            includeOriginalCard: false,
            textProviderId: null,
            allowNewSections: true,
            confirmReset: true,
          });
        }
        if (url.endsWith("/brainstorm") && method === "GET") {
          return jsonResponse({ error: "Not found" }, 404);
        }
        return jsonResponse({});
      },
    ) as unknown as typeof fetch;

    // 1. CharacterEditor header action
    const { unmount } = render(
      <TooltipProvider>
        <CharacterEditor
          template={character}
          allLibraryTags={[]}
          taxonomyConfig={null}
          presetOptions={[]}
          targetFormatId={null}
          onTargetFormatChange={vi.fn()}
          targetFormat={DEFAULT_CHARACTER_FORMAT}
          convertLoading={false}
          onRequestConvert={vi.fn()}
          onRequestReformat={vi.fn()}
          onRequestDelete={vi.fn()}
          onTemplateUpdated={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(preferencesStore.getState().scenariosRevision).toBe(0);
    fireEvent.click(
      screen.getByRole("button", { name: /Copy to Scenarios/i }),
    );
    await waitFor(() => {
      expect(copyCalls).toHaveLength(1);
      expect(preferencesStore.getState().scenariosRevision).toBe(1);
    });
    expect(
      await screen.findByText(/Copied.*Vesper.*Scenarios/i),
    ).toBeInTheDocument();
    unmount();

    // 2. CharacterLibrary card action menu
    render(
      <TooltipProvider>
        <CharacterLibrary variant="page" />
      </TooltipProvider>,
    );

    expect(await screen.findByText("Vesper")).toBeInTheDocument();
    const menuTrigger = screen.getByRole("button", {
      name: /Actions for Vesper/i,
    });
    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(menuTrigger);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Copy to Scenarios/i }),
    );

    await waitFor(() => {
      expect(copyCalls).toHaveLength(2);
      expect(preferencesStore.getState().scenariosRevision).toBe(2);
    });
    // Non-destructive: character remains in library list
    expect(screen.getByText("Vesper")).toBeInTheDocument();
  });
});

describe("Tranche 3.1 Pass 2: Empty Proposal Card, Lorebook Loading Guard & PlayView/Turn Reactivity", () => {
  it("renders zero Proposed Sheet Updates card in BrainstormMessageRow and CharacterEditor when a Character proposal carries only Scenario-only fields", async () => {
    // 1. Direct BrainstormMessageRow check
    const { unmount } = render(
      <BrainstormMessageRow
        message={{
          id: "m_scen_only",
          role: "assistant",
          content: "Only scenario fields in this proposal.",
          proposedChanges: {
            summary: "Hidden summary",
            firstMes: "Hidden opening greeting",
            alternateGreetings: ["Hidden alt 1"],
          },
        }}
        characterName="Aria"
        isLastAssistant
        loading={false}
        onEditMessage={vi.fn()}
        onRevertAndRetry={vi.fn()}
        onRegenerate={vi.fn()}
        onApplySection={vi.fn()}
        onApplyField={vi.fn()}
        onApplyAll={vi.fn()}
      />,
    );

    expect(
      screen.getByText("Only scenario fields in this proposal."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Proposed Sheet Updates/i)).toBeNull();
    unmount();

    // 2. CharacterEditor with persisted session carrying only Scenario-only fields
    const character = makeCharacter({ id: "char_hidden_only", name: "Aria" });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/lorebooks" && method === "GET") return jsonResponse([]);
      if (url === "/api/settings/brainstorm" && method === "GET") {
        return jsonResponse({
          includeOriginalCard: false,
          textProviderId: null,
          allowNewSections: true,
          confirmReset: true,
        });
      }
      if (
        url === "/api/characters/char_hidden_only/brainstorm" &&
        method === "GET"
      ) {
        return jsonResponse({
          v: 1,
          updatedAt: "2026-12-24T00:00:00.000Z",
          messages: [
            { id: "u1", role: "user", content: "Suggest greetings" },
            {
              id: "a1",
              role: "assistant",
              content: "Persisted scenario-only reply.",
              proposedChanges: {
                summary: "Hidden summary",
                firstMes: "Hidden greeting",
                alternateGreetings: ["Hidden alt"],
              },
            },
          ],
        });
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <CharacterEditor
          template={character}
          allLibraryTags={[]}
          taxonomyConfig={null}
          presetOptions={[]}
          targetFormatId={null}
          onTargetFormatChange={vi.fn()}
          targetFormat={DEFAULT_CHARACTER_FORMAT}
          convertLoading={false}
          onRequestConvert={vi.fn()}
          onRequestReformat={vi.fn()}
          onRequestDelete={vi.fn()}
          onTemplateUpdated={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    expect(
      await screen.findByText(/Persisted scenario-only reply\./i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Proposed Sheet Updates/i)).toBeNull();
  });

  it("suppresses Missing lorebook badges while listLorebooks is pending or fails transiently, then surfaces them once resolved without the linked ID", async () => {
    let resolvePendingLorebooks: ((res: Response) => void) | null = null;
    let lorebookCallCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/lorebooks" && method === "GET") {
        lorebookCallCount += 1;
        if (lorebookCallCount === 1) {
          // Call 1: pending promise
          return new Promise<Response>((resolve) => {
            resolvePendingLorebooks = resolve;
          });
        }
        if (lorebookCallCount === 2) {
          // Call 2: transient server error
          return jsonResponse({ error: "Temporary failure" }, 500);
        }
        // Call 3: resolves with a different lorebook (lb_harbor truly missing)
        return jsonResponse([
          { id: "lb_other", name: "Other Lore", entryCount: 2, scanDepth: 2 },
        ]);
      }
      if (url === "/api/settings/brainstorm") {
        return jsonResponse({
          includeOriginalCard: false,
          textProviderId: null,
          allowNewSections: true,
          confirmReset: true,
        });
      }
      if (url.endsWith("/brainstorm") && method === "GET") {
        return jsonResponse({ error: "Not found" }, 404);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    render(
      <TooltipProvider>
        <ScenarioEditor
          scenario={makeScenario({ linkedLorebookIds: ["lb_harbor"] })}
          allLibraryTags={[]}
          taxonomyConfig={null}
          onScenarioUpdated={vi.fn()}
          onRequestDelete={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Switch to Greetings & Lorebooks while call #1 is still pending
    fireEvent.click(
      screen.getByRole("tab", { name: /Greetings & Lorebooks/i }),
    );
    expect(screen.queryByText(/Missing: lb_harbor/i)).toBeNull();
    expect(screen.queryByText(/No lorebooks in your library yet/i)).toBeNull();
    expect(screen.getByText(/Loading lorebooks/i)).toBeInTheDocument();

    // Reject call #1 (simulating transient error) and trigger call #2 (also 500 error)
    await act(async () => {
      resolvePendingLorebooks?.(jsonResponse({ error: "Offline" }, 500));
      await Promise.resolve();
    });
    act(() => {
      notifyLorebooksUpdated();
    });
    await waitFor(() => {
      expect(lorebookCallCount).toBe(2);
    });
    expect(screen.queryByText(/Missing: lb_harbor/i)).toBeNull();
    expect(screen.queryByText(/No lorebooks in your library yet/i)).toBeNull();

    // Trigger call #3 which succeeds without `lb_harbor` -> now surfaces `Missing: lb_harbor`
    act(() => {
      notifyLorebooksUpdated();
    });
    expect(await screen.findByText(/Missing: lb_harbor/i)).toBeInTheDocument();
    expect(screen.getByText("Other Lore")).toBeInTheDocument();
  });

  it("refreshes context usage in PlayView on scenariosRevision when scenarioId is linked, and in playthroughTurnActions on mid-turn scenarioId swap", async () => {
    // 1. Headless playthroughTurnActions (`didConcurrentJournalContextChange` detects mid-turn `scenarioId` swap)
    const getContextUsageMock = vi.fn(async () => ({
      promptTokens: 200,
      maxTokens: 4096,
      budgetPercent: 5,
      breakdown: [],
    }));
    const startPt = makePlaythrough({ id: "pt_swap", scenarioId: "scen_a" });
    const afterSwapPt = makePlaythrough({
      id: "pt_swap",
      scenarioId: "scen_b",
      messages: [
        {
          id: "m_user",
          role: "user",
          content: "Look around",
          createdAt: "2026-12-24T00:00:00.000Z",
        },
        {
          id: "m_ai",
          role: "assistant",
          content: "The hall echoes.",
          createdAt: "2026-12-24T00:00:01.000Z",
        },
      ],
    });
    const sendTurnMock = vi.fn(async () => ({
      state: afterSwapPt,
      narrative: "The hall echoes.",
      choices: [],
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: {
        promptTokens: 150,
        maxTokens: 4096,
        budgetPercent: 4,
        breakdown: [],
      },
    }));

    const store = createPlaythroughStore({
      sendTurn: sendTurnMock as never,
      getContextUsage: getContextUsageMock as never,
      saveDraft: vi.fn(async () => {}) as never,
      getDraftStorage: () => null,
      draftDebounceMs: 0,
    });
    store.getState().resetTurnState(startPt, [], {
      initialTokenUsage: {
        promptTokens: 100,
        maxTokens: 4096,
        budgetPercent: 2,
        breakdown: [],
      } as never,
    });
    getContextUsageMock.mockClear();

    store.getState().setInput("Look around");
    await store.getState().handleSend();

    expect(sendTurnMock).toHaveBeenCalledTimes(1);
    expect(getContextUsageMock).toHaveBeenCalledWith("pt_swap", expect.any(Boolean));

    // 2. PlayView refreshes context usage on `scenariosRevision` bump when `playthrough.scenarioId` is set
    const contextUsageUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/context-usage")) {
        contextUsageUrls.push(url);
        return jsonResponse({
          promptTokens: 250,
          maxTokens: 4096,
          budgetPercent: 6,
          breakdown: [],
        });
      }
      if (url === "/api/settings/appearance") {
        return jsonResponse({ paneSwipeEnabled: true });
      }
      if (url === "/api/settings/providers") {
        return jsonResponse({
          activeTextProviderId: "",
          activeImageProviderId: "",
          connections: [],
          warnings: [],
        });
      }
      if (url === "/api/settings/regex-scripts") {
        return jsonResponse({ scripts: [] });
      }
      if (url === "/api/prompt-config") {
        return jsonResponse({ activePresetId: "", config: { regexScripts: [] } });
      }
      if (url === "/api/settings/preferences") {
        return jsonResponse({ preferences: {} });
      }
      if (url === "/api/characters") {
        return jsonResponse([]);
      }
      if (url === "/api/lorebooks") {
        return jsonResponse([]);
      }
      if (url === "/api/scenarios") {
        return jsonResponse([]);
      }
      if (url === "/api/personas") {
        return jsonResponse([]);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const linkedPt = makePlaythrough({ id: "pt_linked", scenarioId: "scen_1" });
    playthroughStore.getState().resetTurnState(linkedPt, [], {
      initialTokenUsage: {
        promptTokens: 120,
        maxTokens: 4096,
        budgetPercent: 3,
        breakdown: [],
      } as never,
    });

    render(
      <TooltipProvider>
        <PlayView
          onGoHome={vi.fn()}
          onOpenSetup={vi.fn()}
          onSwitchPlaythrough={vi.fn(async () => {})}
          onPlaythroughNavigated={vi.fn()}
          openCharacterManager={vi.fn()}
          handleStartNewWithSameScenario={vi.fn()}
          isMobile={false}
          mobileTab="chat"
          setMobileTab={vi.fn()}
          saveLoadOpen={false}
          setSaveLoadOpen={vi.fn()}
        />
      </TooltipProvider>,
    );

    const callsBeforeBump = contextUsageUrls.length;
    act(() => {
      preferencesStore.getState().bumpScenariosRevision();
    });

    await waitFor(() => {
      expect(contextUsageUrls.length).toBeGreaterThan(callsBeforeBump);
    });
    expect(contextUsageUrls[contextUsageUrls.length - 1]).toContain(
      "/api/playthroughs/pt_linked/context-usage",
    );
  });
});
