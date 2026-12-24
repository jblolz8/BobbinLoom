import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryEvent, Playthrough } from "../../src/schemas";
import * as api from "../../src/client/api";
import type { ProviderRegistry } from "../../src/client/api";
import { JournalEventLogCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalEventLogCard";

function makeEvent(overrides: Partial<MemoryEvent> = {}): MemoryEvent {
  return {
    id: "ev_1",
    playthroughId: "pt_events",
    branchId: "main",
    turn: 2,
    summary: "Discovered the brass harbor key",
    type: "discovery",
    importance: 4,
    tags: ["key", "harbor"],
    pinned: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  return {
    schemaVersion: 2,
    id: "pt_events",
    name: "Harbor Mystery",
    branchId: "main",
    turn: 5,
    worldState: [],
    playerCharacter: {
      name: "Rowan",
      description: "Investigator",
      bodyType: "Average",
      appearance: "Weathered coat",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    memoryEvents: [
      makeEvent({
        id: "ev_low",
        turn: 2,
        summary: "Ordered black coffee at the pier",
        type: "action",
        importance: 2,
        tags: ["coffee"],
      }),
      makeEvent({
        id: "ev_high",
        turn: 4,
        summary: "Uncovered the smuggler ledger",
        type: "milestone",
        importance: 5,
        tags: ["ledger"],
        embedding: [0.1, 0.2, 0.3],
        embeddingModel: "text-embedding-3-small",
      }),
    ],
    messages: [],
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const REGISTRY_NO_EMBEDDINGS: ProviderRegistry = {
  activeTextProviderId: "conn_text",
  activeImageProviderId: "",
  warnings: [],
  connections: [
    {
      id: "conn_text",
      kind: "text",
      label: "Story LLM",
      baseUrl: "http://127.0.0.1:4000/v1",
      model: "story-v1",
      temperature: 0.7,
      maxTokens: 2048,
      contextWindow: 32768,
      hasApiKey: false,
      apiKeyMasked: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

const REGISTRY_WITH_EMBEDDINGS: ProviderRegistry = {
  ...REGISTRY_NO_EMBEDDINGS,
  embeddingTextProviderId: "conn_text",
  embeddingModel: "text-embedding-3-small",
};

describe("JournalEventLogCard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("defaults current chapter group collapsed, auto-expands on search/importance filter or manual add, and never fetches providers", async () => {
    const listProvidersSpy = vi.spyOn(api, "listProviderConnections");
    const pt = makePlaythrough();
    const updatedWithNewEvent: Playthrough = {
      ...pt,
      memoryEvents: [
        ...pt.memoryEvents,
        makeEvent({
          id: "ev_manual",
          turn: 5,
          summary: "Bribed the night watchman",
          type: "manual",
          importance: 3,
          tags: ["watchman"],
        }),
      ],
    };
    const createSpy = vi
      .spyOn(api, "createMemoryEvent")
      .mockResolvedValue({
        state: updatedWithNewEvent,
        event: updatedWithNewEvent.memoryEvents[2]!,
      });
    const onPlaythroughChange = vi.fn();

    const { rerender } = render(
      <JournalEventLogCard
        playthrough={pt}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={REGISTRY_NO_EMBEDDINGS}
      />,
    );

    // Never fetches providers on its own
    expect(listProvidersSpy).not.toHaveBeenCalled();

    // "Current Chapter" group defaults collapsed so event bodies are hidden
    const currentGroupBtn = screen.getByRole("button", {
      name: /Current Chapter/i,
    });
    expect(currentGroupBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Ordered black coffee at the pier")).toBeNull();
    expect(screen.queryByText("Uncovered the smuggler ledger")).toBeNull();

    // Typing a search query auto-expands matching groups
    const searchInput = screen.getByPlaceholderText(/Search events/i);
    fireEvent.change(searchInput, { target: { value: "ledger" } });
    expect(currentGroupBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText("Uncovered the smuggler ledger"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ordered black coffee at the pier")).toBeNull();

    // Clearing search returns to collapsed state
    fireEvent.change(searchInput, { target: { value: "" } });
    expect(currentGroupBtn).toHaveAttribute("aria-expanded", "false");

    // SimpleSelect importance filter auto-expands and filters accurately
    const importanceSelect = screen.getByRole("combobox", {
      name: /Filter events by minimum importance/i,
    });
    fireEvent.click(importanceSelect);
    fireEvent.click(await screen.findByRole("option", { name: "4★+" }));

    expect(currentGroupBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText("Uncovered the smuggler ledger"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ordered black coffee at the pier")).toBeNull();

    // Resetting importance back to All collapses again
    fireEvent.click(importanceSelect);
    fireEvent.click(await screen.findByRole("option", { name: "All" }));
    expect(currentGroupBtn).toHaveAttribute("aria-expanded", "false");

    // Adding a manual event expands the "current" group so the new entry is visible
    fireEvent.click(screen.getByRole("button", { name: /^Add Event$/i }));
    fireEvent.change(screen.getByLabelText("Event Summary"), {
      target: { value: "Bribed the night watchman" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Event/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(onPlaythroughChange).toHaveBeenCalledWith(updatedWithNewEvent);
    });

    rerender(
      <JournalEventLogCard
        playthrough={updatedWithNewEvent}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={REGISTRY_NO_EMBEDDINGS}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Current Chapter/i }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Bribed the night watchman")).toBeInTheDocument();
  });

  it("hides vector pill in keyword-only mode (null or unconfigured registry) and renders coverage pill when embeddings are configured", () => {
    const pt = makePlaythrough();

    const { rerender } = render(
      <JournalEventLogCard
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        providerRegistry={null}
      />,
    );
    expect(screen.queryByText(/Keyword only/i)).toBeNull();
    expect(screen.queryByText(/vectorized/i)).toBeNull();

    rerender(
      <JournalEventLogCard
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        providerRegistry={REGISTRY_NO_EMBEDDINGS}
      />,
    );
    expect(screen.queryByText(/Keyword only/i)).toBeNull();
    expect(screen.queryByText(/vectorized/i)).toBeNull();

    rerender(
      <JournalEventLogCard
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        providerRegistry={REGISTRY_WITH_EMBEDDINGS}
      />,
    );
    expect(screen.getByText("1/2 vectorized")).toBeInTheDocument();
  });

  it("JournalEventLogCard_FilteredAccordionCollapse_PreservesPreFilterStateAndResetsOnCriteriaChange", async () => {
    // Arrange
    const pt = makePlaythrough({
      chapters: [
        {
          id: "ch_1",
          name: "Chapter 1: Harbor",
          shortDescription: "Harbor arrival",
          fullSummary: "Arrived at the harbor.",
          turnRange: { start: 1, end: 2 },
          messageIds: [],
          memoryEventIds: ["ev_ch1"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      memoryEvents: [
        makeEvent({
          id: "ev_curr_low",
          turn: 3,
          summary: "Routine pier coffee",
          type: "action",
          importance: 2,
          tags: ["coffee"],
        }),
        makeEvent({
          id: "ev_curr_high",
          turn: 4,
          summary: "Uncovered the smuggler ledger",
          type: "milestone",
          importance: 5,
          tags: ["clue"],
        }),
        makeEvent({
          id: "ev_ch1",
          chapterId: "ch_1",
          turn: 1,
          summary: "Harbor ledger sighting",
          type: "discovery",
          importance: 4,
          tags: ["clue"],
        }),
      ],
    });

    render(
      <JournalEventLogCard
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        providerRegistry={REGISTRY_NO_EMBEDDINGS}
      />,
    );

    const currentBtn = screen.getByRole("button", { name: /Current Chapter/i });
    const ch1Btn = screen.getByRole("button", { name: /Chapter 1: Harbor/i });
    const searchInput = screen.getByPlaceholderText(/Search events/i);
    const importanceSelect = screen.getByRole("combobox", {
      name: /Filter events by minimum importance/i,
    });

    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "false");

    // Act & Assert: whitespace-only search does not activate filter
    fireEvent.change(searchInput, { target: { value: "   \t  " } });
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "false");
    fireEvent.change(searchInput, { target: { value: "" } });

    // Manually expand only Current Chapter before filtering
    fireEvent.click(currentBtn);
    expect(currentBtn).toHaveAttribute("aria-expanded", "true");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "false");

    // Active search expands both matching groups
    fireEvent.change(searchInput, { target: { value: "ledger" } });
    expect(currentBtn).toHaveAttribute("aria-expanded", "true");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "true");

    // Collapse Current Chapter while filtered; ch_1 stays open
    fireEvent.click(currentBtn);
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "true");

    // Padding whitespace around same trimmed query keeps manual collapse intact
    fireEvent.change(searchInput, { target: { value: "  ledger  " } });
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "true");

    // Changing minimum importance clears collapsedDuringFilter and re-expands Current Chapter
    fireEvent.click(importanceSelect);
    fireEvent.click(await screen.findByRole("option", { name: "4★+" }));
    expect(currentBtn).toHaveAttribute("aria-expanded", "true");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "true");

    // Collapse Current Chapter again, then click the "clue" tag badge inside ch_1
    fireEvent.click(currentBtn);
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByTitle('Filter Event Log by "clue"'));
    expect(searchInput).toHaveValue("clue");
    expect(currentBtn).toHaveAttribute("aria-expanded", "true");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "true");

    // Collapse Current Chapter once more, then clear search and reset importance to All
    fireEvent.click(currentBtn);
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(importanceSelect);
    fireEvent.click(await screen.findByRole("option", { name: "All" }));

    // Pre-filter expansion states are restored (Current Chapter open, ch_1 collapsed)
    expect(currentBtn).toHaveAttribute("aria-expanded", "true");
    expect(ch1Btn).toHaveAttribute("aria-expanded", "false");
  });

  it("JournalEventLogCard_CreateHistoricalManualEvent_ExpandsExactTargetGroupAndClearsCollapsedDuringFilter", async () => {
    // Arrange
    const initialPt = makePlaythrough({
      chapters: [
        {
          id: "ch_1",
          name: "Chapter 1: Bay",
          shortDescription: "Bay arc",
          fullSummary: "Bay summary.",
          turnRange: { start: 1, end: 2 },
          messageIds: [],
          memoryEventIds: ["ev_ch1"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "ch_2",
          name: "Chapter 2: Docks",
          shortDescription: "Docks arc",
          fullSummary: "Docks summary.",
          turnRange: { start: 3, end: 4 },
          messageIds: [],
          memoryEventIds: ["ev_ch2"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      storyMetaSummaries: [
        {
          id: "meta_1",
          chapterIds: ["ch_1"],
          turnRange: { start: 1, end: 2 },
          summary: "Earlier harbor arc",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      memoryEvents: [
        makeEvent({
          id: "ev_curr",
          turn: 5,
          summary: "Current harbor watch",
          type: "action",
          importance: 3,
          tags: [],
        }),
        makeEvent({
          id: "ev_ch2",
          chapterId: "ch_2",
          turn: 3,
          summary: "Docks harbor patrol",
          type: "action",
          importance: 3,
          tags: [],
        }),
        makeEvent({
          id: "ev_ch1",
          chapterId: "ch_1",
          turn: 1,
          summary: "Earlier harbor sighting",
          type: "discovery",
          importance: 3,
          tags: [],
        }),
      ],
    });

    const newCh2Event = makeEvent({
      id: "ev_new_ch2",
      chapterId: "ch_2",
      turn: 4,
      summary: "Archived dockside ledger",
      type: "manual",
      importance: 3,
      tags: [],
    });
    const stateWithCh2Event: Playthrough = {
      ...initialPt,
      memoryEvents: [...initialPt.memoryEvents, newCh2Event],
    };

    const newCh1Event = makeEvent({
      id: "ev_new_ch1",
      chapterId: "ch_1",
      turn: 2,
      summary: "Compacted harbor secret",
      type: "manual",
      importance: 3,
      tags: [],
    });
    const stateWithCh1Event: Playthrough = {
      ...stateWithCh2Event,
      memoryEvents: [...stateWithCh2Event.memoryEvents, newCh1Event],
    };

    const createSpy = vi
      .spyOn(api, "createMemoryEvent")
      .mockResolvedValueOnce({ state: stateWithCh2Event, event: newCh2Event })
      .mockResolvedValueOnce({ state: stateWithCh1Event, event: newCh1Event });

    function StatefulHarness() {
      const [pt, setPt] = useState(initialPt);
      return (
        <JournalEventLogCard
          playthrough={pt}
          onPlaythroughChange={setPt}
          providerRegistry={REGISTRY_NO_EMBEDDINGS}
        />
      );
    }

    render(<StatefulHarness />);

    const currentBtn = screen.getByRole("button", { name: /Current Chapter/i });
    const ch2Btn = screen.getByRole("button", { name: /Chapter 2: Docks/i });
    const compactedBtn = screen.getByRole("button", {
      name: /Earlier Story \(1 chapter\)/i,
    });
    const searchInput = screen.getByPlaceholderText(/Search events/i);

    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(ch2Btn).toHaveAttribute("aria-expanded", "false");
    expect(compactedBtn).toHaveAttribute("aria-expanded", "false");

    // Act 1: unfiltered manual add targeting uncompacted archived chapter ch_2
    fireEvent.click(screen.getByRole("button", { name: /^Add Event$/i }));
    fireEvent.change(screen.getByLabelText("Event Summary"), {
      target: { value: "Archived dockside ledger" },
    });
    fireEvent.change(screen.getByLabelText("Turn"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Event/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
    });
    expect(
      await screen.findByText("Archived dockside ledger"),
    ).toBeInTheDocument();
    expect(ch2Btn).toHaveAttribute("aria-expanded", "true");
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(compactedBtn).toHaveAttribute("aria-expanded", "false");

    // Act 2: collapse ch_2, activate "harbor" filter, collapse compacted group while filtered,
    // then add a manual event targeting compacted chapter ch_1
    fireEvent.click(ch2Btn);
    expect(ch2Btn).toHaveAttribute("aria-expanded", "false");

    fireEvent.change(searchInput, { target: { value: "harbor" } });
    expect(currentBtn).toHaveAttribute("aria-expanded", "true");
    expect(ch2Btn).toHaveAttribute("aria-expanded", "true");
    expect(compactedBtn).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(compactedBtn);
    expect(compactedBtn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByRole("button", { name: /^Add Event$/i }));
    fireEvent.change(screen.getByLabelText("Event Summary"), {
      target: { value: "Compacted harbor secret" },
    });
    fireEvent.change(screen.getByLabelText("Turn"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Event/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByText("Compacted harbor secret"),
    ).toBeInTheDocument();
    expect(compactedBtn).toHaveAttribute("aria-expanded", "true");

    // Act 3: clearing search preserves expansion of compacted group only
    fireEvent.change(searchInput, { target: { value: "" } });
    expect(compactedBtn).toHaveAttribute("aria-expanded", "true");
    expect(currentBtn).toHaveAttribute("aria-expanded", "false");
    expect(ch2Btn).toHaveAttribute("aria-expanded", "false");
  });

  it("JournalEventLogCard_VectorCoverageAndBackfillLifecycle_HandlesEmptyPartialReadyWhitespaceAndNonText", async () => {
    // Arrange
    const baseRegistry: ProviderRegistry = {
      activeTextProviderId: "conn_text",
      activeImageProviderId: "conn_img",
      warnings: [],
      connections: [
        {
          ...REGISTRY_NO_EMBEDDINGS.connections[0]!,
          id: "conn_text",
          kind: "text",
          model: "embed-conn-v2",
        },
        {
          ...REGISTRY_NO_EMBEDDINGS.connections[0]!,
          id: "conn_img",
          kind: "image",
          label: "Image Provider",
          model: "sdxl",
        },
      ],
    };

    const registryWhitespaceOverride: ProviderRegistry = {
      ...baseRegistry,
      embeddingTextProviderId: "conn_text",
      embeddingModel: "   ",
    };

    const onPlaythroughChange = vi.fn();

    // Case A: empty events + whitespace-only embeddingModel falls back to conn.model
    const ptEmpty = makePlaythrough({ id: "pt_vec", memoryEvents: [] });
    const { rerender } = render(
      <JournalEventLogCard
        playthrough={ptEmpty}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={registryWhitespaceOverride}
      />,
    );
    expect(screen.getByText("Vectors ready")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Backfill/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Re-embed All/i })).toBeNull();

    // Case B: partial/outdated coverage + whitespace fallback to conn.model ("embed-conn-v2")
    const evOk = makeEvent({
      id: "ev_ok",
      playthroughId: "pt_vec",
      turn: 1,
      summary: "Up to date event",
      embedding: [0.1],
      embeddingModel: "embed-conn-v2",
    });
    const evStale = makeEvent({
      id: "ev_stale",
      playthroughId: "pt_vec",
      turn: 2,
      summary: "Stale embedding event",
      embedding: [0.2],
      embeddingModel: "legacy-v0",
    });
    const evMissing = makeEvent({
      id: "ev_missing",
      playthroughId: "pt_vec",
      turn: 3,
      summary: "Missing embedding event",
    });
    const ptPartial = makePlaythrough({
      id: "pt_vec",
      memoryEvents: [evOk, evStale, evMissing],
    });
    const ptAfterPartialBackfill = makePlaythrough({
      id: "pt_vec",
      memoryEvents: [
        evOk,
        evStale,
        {
          ...evMissing,
          embedding: [0.3],
          embeddingModel: "embed-conn-v2",
        },
      ],
    });
    const ptAllReady = makePlaythrough({
      id: "pt_vec",
      memoryEvents: [
        evOk,
        {
          ...evStale,
          embeddingModel: "embed-conn-v2",
        },
        {
          ...evMissing,
          embedding: [0.3],
          embeddingModel: "embed-conn-v2",
        },
      ],
    });

    const backfillSpy = vi
      .spyOn(api, "backfillMemoryEvents")
      .mockResolvedValueOnce({
        state: ptAfterPartialBackfill,
        embeddedCount: 1,
        skippedCount: 1,
        failedCount: 1,
        error: "rate limit",
      })
      .mockResolvedValueOnce({
        state: ptAllReady,
        embeddedCount: 3,
        skippedCount: 0,
        failedCount: 0,
      });

    rerender(
      <JournalEventLogCard
        playthrough={ptPartial}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={registryWhitespaceOverride}
      />,
    );
    expect(screen.getByText("1/3 vectorized")).toBeInTheDocument();
    const backfillBtn = screen.getByRole("button", { name: "Backfill (2)" });
    fireEvent.click(backfillBtn);

    await waitFor(() => {
      expect(backfillSpy).toHaveBeenCalledWith(ptPartial.id, { force: false });
      expect(onPlaythroughChange).toHaveBeenCalledWith(ptAfterPartialBackfill);
    });
    const failureBanner = await screen.findByText(/1 failed/i);
    expect(failureBanner).toHaveTextContent(/rate limit/i);

    // Case C: all events vectorized with active model -> "Re-embed All" with force: true
    rerender(
      <JournalEventLogCard
        playthrough={ptAllReady}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={registryWhitespaceOverride}
      />,
    );
    expect(screen.getByText("3/3 vectorized")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Re-embed All" }));

    await waitFor(() => {
      expect(backfillSpy).toHaveBeenCalledWith(ptAllReady.id, { force: true });
    });
    expect(
      await screen.findByText(/Vectorized 3 events/i),
    ).toBeInTheDocument();
    // Dismiss the success banner so Case D asserts strictly on vector pill/button absence.
    fireEvent.click(screen.getByRole("button", { name: "Dismiss status" }));
    expect(screen.queryByText(/Vectorized 3 events/i)).toBeNull();

    // Case D: image provider and dangling provider ID hide vector pill and backfill actions
    rerender(
      <JournalEventLogCard
        playthrough={ptAllReady}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={{
          ...baseRegistry,
          embeddingTextProviderId: "conn_img",
          embeddingModel: "embed-conn-v2",
        }}
      />,
    );
    expect(screen.queryByText("Vectors ready")).toBeNull();
    expect(screen.queryByText(/vectorized/i)).toBeNull();
    expect(screen.queryByText(/Keyword only/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Backfill/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Re-embed All/i })).toBeNull();

    rerender(
      <JournalEventLogCard
        playthrough={ptAllReady}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={{
          ...baseRegistry,
          embeddingTextProviderId: "conn_deleted",
          embeddingModel: "embed-conn-v2",
        }}
      />,
    );
    expect(screen.queryByText("Vectors ready")).toBeNull();
    expect(screen.queryByText(/vectorized/i)).toBeNull();
    expect(screen.queryByText(/Keyword only/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Backfill/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Re-embed All/i })).toBeNull();
  });

  // Regression guard for BUG-198: whitespace-only conn.model hides both vector pill and backfill/re-embed action
  it("JournalEventLogCard_WhitespaceOnlyConnectionModel_HidesVectorPillAndBackfillAction", () => {
    // Arrange
    const pt = makePlaythrough({
      memoryEvents: [makeEvent({ id: "ev_only" })],
    });
    const registryWhitespaceConn: ProviderRegistry = {
      activeTextProviderId: "conn_ws",
      activeImageProviderId: "",
      embeddingTextProviderId: "conn_ws",
      embeddingModel: "   ",
      warnings: [],
      connections: [
        {
          ...REGISTRY_NO_EMBEDDINGS.connections[0]!,
          id: "conn_ws",
          kind: "text",
          model: "   ",
        },
      ],
    };

    // Act
    render(
      <JournalEventLogCard
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        providerRegistry={registryWhitespaceConn}
      />,
    );

    // Assert
    expect(screen.queryByText("Vectors ready")).toBeNull();
    expect(screen.queryByText(/vectorized/i)).toBeNull();
    expect(screen.queryByText(/Keyword only/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Backfill/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Re-embed All/i })).toBeNull();
  });

  it("JournalEventLogCard_PlaythroughIdSwitchAndLazyCollapsedMount_ResetsAllLocalStateAndDefersDom", async () => {
    // Arrange
    const ptA = makePlaythrough({ id: "pt_a", turn: 5 });

    const ptBCurrentEvents = Array.from({ length: 20 }, (_, i) =>
      makeEvent({
        id: `ev_ptb_${i}`,
        playthroughId: "pt_b",
        turn: 12,
        summary: `PTB event #${i}`,
        importance: 3,
        tags: [],
      }),
    );
    const ptBCh2Events = Array.from({ length: 20 }, (_, i) =>
      makeEvent({
        id: `ev_ptb_${20 + i}`,
        playthroughId: "pt_b",
        chapterId: "ch_b2",
        turn: 8,
        summary: `PTB event #${20 + i}`,
        importance: 3,
        tags: [],
      }),
    );
    const ptBCh1Events = Array.from({ length: 20 }, (_, i) =>
      makeEvent({
        id: `ev_ptb_${40 + i}`,
        playthroughId: "pt_b",
        chapterId: "ch_b1",
        turn: 4,
        summary: `PTB event #${40 + i}`,
        importance: 3,
        tags: [],
      }),
    );
    const ptB = makePlaythrough({
      id: "pt_b",
      turn: 12,
      chapters: [
        {
          id: "ch_b1",
          name: "Chapter B1",
          shortDescription: "B1",
          fullSummary: "B1 summary.",
          turnRange: { start: 1, end: 5 },
          messageIds: [],
          memoryEventIds: ptBCh1Events.map((e) => e.id),
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "ch_b2",
          name: "Chapter B2",
          shortDescription: "B2",
          fullSummary: "B2 summary.",
          turnRange: { start: 6, end: 10 },
          messageIds: [],
          memoryEventIds: ptBCh2Events.map((e) => e.id),
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      memoryEvents: [...ptBCurrentEvents, ...ptBCh2Events, ...ptBCh1Events],
    });

    const { rerender } = render(
      <JournalEventLogCard
        playthrough={ptA}
        onPlaythroughChange={vi.fn()}
        providerRegistry={REGISTRY_NO_EMBEDDINGS}
      />,
    );

    // Dirty local state on pt_a: expand group, open Edit on ev_low and Delete confirm on ev_high,
    // set search query and importance filter.
    fireEvent.click(screen.getByRole("button", { name: /Current Chapter/i }));
    const editButtons = screen.getAllByRole("button", { name: "Edit event" });
    // Sorted newest-first: index 0 is ev_high (T4), index 1 is ev_low (T2).
    fireEvent.click(editButtons[1]!);
    expect(
      screen.getByDisplayValue("Ordered black coffee at the pier"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete event" }));
    expect(
      screen.getByRole("button", { name: /^Delete$/i }),
    ).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText(/Search events/i);
    const importanceSelect = screen.getByRole("combobox", {
      name: /Filter events by minimum importance/i,
    });
    fireEvent.change(searchInput, { target: { value: "ledger" } });
    fireEvent.click(importanceSelect);
    fireEvent.click(await screen.findByRole("option", { name: "4★+" }));

    // Act: switch playthrough prop without remounting (no key={playthrough.id})
    rerender(
      <JournalEventLogCard
        playthrough={ptB}
        onPlaythroughChange={vi.fn()}
        providerRegistry={REGISTRY_NO_EMBEDDINGS}
      />,
    );

    // Assert: filters, inline edit/delete forms, and accordions reset cleanly; collapsed bodies deferred
    expect(searchInput).toHaveValue("");
    expect(importanceSelect).toHaveTextContent("All");
    expect(screen.queryByRole("button", { name: /^Save$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete$/i })).toBeNull();

    const currentBtnB = screen.getByRole("button", {
      name: /Current Chapter/i,
    });
    const chB2Btn = screen.getByRole("button", { name: /Chapter B2/i });
    const chB1Btn = screen.getByRole("button", { name: /Chapter B1/i });
    expect(currentBtnB).toHaveAttribute("aria-expanded", "false");
    expect(chB2Btn).toHaveAttribute("aria-expanded", "false");
    expect(chB1Btn).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("60 events")).toBeInTheDocument();
    expect(screen.queryAllByText(/PTB event #/)).toHaveLength(0);

    // Expanding Current Chapter mounts strictly its 20 entries (not the other 40)
    fireEvent.click(currentBtnB);
    expect(currentBtnB).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByText(/PTB event #/)).toHaveLength(20);
    expect(screen.getByText("PTB event #0")).toBeInTheDocument();
    expect(screen.getByText("PTB event #19")).toBeInTheDocument();
    expect(screen.queryByText("PTB event #20")).toBeNull();
    expect(screen.queryByText("PTB event #59")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Save$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete$/i })).toBeNull();

    // Add Event pre-fills Turn from pt_b (12), not stale pt_a (5)
    fireEvent.click(screen.getByRole("button", { name: /^Add Event$/i }));
    expect((screen.getByLabelText("Turn") as HTMLInputElement).value).toBe(
      "12",
    );
  });
});
