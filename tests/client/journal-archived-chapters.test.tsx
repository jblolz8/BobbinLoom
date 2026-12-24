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
import type {
  Chapter,
  ChapterMetaSummary,
  ChatMessage,
  Playthrough,
} from "../../src/schemas";

vi.mock("../../src/client/api/settings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/settings")>();
  return {
    ...actual,
    getViewPreferences: vi.fn(),
    updateViewPreferences: vi.fn(),
  };
});

vi.mock("../../src/client/api/playthroughs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/playthroughs")>();
  return {
    ...actual,
    updateChapter: vi.fn(),
    updateMetaSummary: vi.fn(),
    recompactMetaSummary: vi.fn(),
  };
});

import * as api from "../../src/client/api";
import {
  JournalArchivedChaptersCard,
  type JournalArchivedChaptersCardProps,
} from "../../src/client/components/views/PlayView/InfoPanel/JournalArchivedChaptersCard";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDeterministic<T>(items: readonly T[], seed: number): T[] {
  const next = [...items];
  const rng = mulberry32(seed);
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function makeChapter(index: number, overrides: Partial<Chapter> = {}): Chapter {
  const day = String(index).padStart(2, "0");
  return {
    id: `ch_${index}`,
    name: `Chapter ${index}`,
    shortDescription: `Short summary for chapter ${index}`,
    fullSummary: `Full archived summary body for chapter ${index}`,
    turnRange: { start: (index - 1) * 5 + 1, end: index * 5 },
    messageIds: [],
    memoryEventIds: [],
    createdAt: `2026-01-${day}T00:00:00.000Z`,
    updatedAt: `2026-01-${day}T01:00:00.000Z`,
    ...overrides,
  };
}

function makeMessage(
  id: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role: "assistant",
    content: `Message content for ${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMeta(
  overrides: Partial<ChapterMetaSummary> = {},
): ChapterMetaSummary {
  return {
    id: "mch_1",
    chapterIds: ["ch_1"],
    turnRange: { start: 1, end: 5 },
    summary: "Compacted earlier story summary text",
    createdAt: "2026-01-30T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  return {
    schemaVersion: 2,
    id: "pt_1",
    name: "Test Playthrough",
    branchId: "br_main",
    turn: 80,
    worldState: [],
    playerCharacter: {
      name: "Hero",
      description: "An adventurer",
      bodyType: "average",
      appearance: "weathered cloak",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    memoryEvents: [],
    messages: [],
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeProps(
  playthrough: Playthrough,
  overrides: Partial<JournalArchivedChaptersCardProps> = {},
): JournalArchivedChaptersCardProps {
  return {
    playthrough,
    onPlaythroughChange: vi.fn(),
    onViewChapter: vi.fn(),
    onResummarizeChapter: vi.fn(),
    resummarizingChapterId: null,
    onRevertToChapter: vi.fn(),
    ...overrides,
  };
}

function getAccordionTrigger(title: string): HTMLButtonElement {
  const match = screen
    .getAllByRole("button")
    .find(
      (btn) =>
        btn.querySelector(".base-accordion__title")?.textContent === title,
    );
  if (!match) {
    throw new Error(`Accordion trigger not found for "${title}"`);
  }
  return match as HTMLButtonElement;
}

function getAccordionRegion(title: string): HTMLElement {
  const trigger = getAccordionTrigger(title);
  const panelId = trigger.getAttribute("aria-controls");
  const region = panelId ? document.getElementById(panelId) : null;
  if (!region) {
    throw new Error(`Accordion region is not open for "${title}"`);
  }
  return region;
}

describe("JournalArchivedChaptersCard", () => {
  beforeEach(() => {
    resetPreferencesStore();
    vi.mocked(api.getViewPreferences).mockReset().mockResolvedValue({});
    vi.mocked(api.updateViewPreferences).mockReset().mockResolvedValue({});
    vi.mocked(api.updateChapter).mockReset();
    vi.mocked(api.updateMetaSummary).mockReset();
    vi.mocked(api.recompactMetaSummary).mockReset();
  });

  afterEach(() => {
    cleanup();
    resetPreferencesStore();
    vi.restoreAllMocks();
  });

  it("JournalArchivedChaptersCard_DeferredHydrationAndLazyCollapsedRendering_DefersDomAndPrefs", async () => {
    // Arrange: inactive empty panel should skip preference hydration
    const emptyPlaythrough = makePlaythrough({
      chapters: [],
      storyMetaSummaries: [],
      messages: [],
    });
    const { container, rerender } = render(
      <JournalArchivedChaptersCard
        {...makeProps(emptyPlaythrough, { isPanelActive: false })}
      />,
    );

    // Act: flush microtasks while inactive
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Assert: inactive empty state
    expect(api.getViewPreferences).toHaveBeenCalledTimes(0);
    expect(screen.getByText("0 archived")).toBeInTheDocument();
    expect(screen.getByText(/No archived chapters yet\./)).toBeInTheDocument();
    expect(screen.queryByText("Earlier Story")).toBeNull();

    // Arrange: active panel with 16 archived chapters, fresh meta covering ch_1..ch_13, and 120 messages
    const chapters = Array.from({ length: 16 }, (_, idx) =>
      makeChapter(idx + 1),
    );
    const chapterById = new Map(chapters.map((ch) => [ch.id, ch]));
    const staleChapterIds = new Set([
      "ch_2",
      "ch_5",
      "ch_7",
      "ch_10",
      "ch_13",
      "ch_16",
    ]);
    const markedChapterIds = new Set<string>();
    const messages = Array.from({ length: 120 }, (_, idx) => {
      const chapterId = `ch_${(idx % 16) + 1}`;
      const ch = chapterById.get(chapterId);
      let editedAt: string | undefined;
      if (!markedChapterIds.has(chapterId)) {
        markedChapterIds.add(chapterId);
        editedAt = staleChapterIds.has(chapterId)
          ? "2026-01-25T12:00:00.000Z"
          : ch?.updatedAt;
      }
      return makeMessage(`msg_${idx}`, {
        chapterId,
        role: idx % 2 === 0 ? "user" : "assistant",
        editedAt,
      });
    });
    const freshMeta = makeMeta({
      chapterIds: chapters.slice(0, 13).map((ch) => ch.id),
      turnRange: { start: 1, end: 65 },
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    const populatedPlaythrough = makePlaythrough({
      chapters,
      storyMetaSummaries: [freshMeta],
      messages,
    });

    // Act: activate panel
    rerender(
      <JournalArchivedChaptersCard
        {...makeProps(populatedPlaythrough, { isPanelActive: true })}
      />,
    );

    // Assert: single hydration fetch, newest-first order, exact stale badges, lazy collapsed DOM
    await waitFor(() => {
      expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
    });

    const renderedTitles = Array.from(
      container.querySelectorAll(".base-accordion__title"),
    ).map((el) => el.textContent);
    expect(renderedTitles).toEqual([
      "Earlier Story",
      ...Array.from({ length: 16 }, (_, idx) => `Chapter ${16 - idx}`),
    ]);
    expect(getAccordionTrigger("Earlier Story")).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    expect(screen.getAllByText("Stale")).toHaveLength(6);
    for (const ch of chapters) {
      const trigger = getAccordionTrigger(ch.name);
      if (staleChapterIds.has(ch.id)) {
        expect(within(trigger).getByText("Stale")).toBeInTheDocument();
      } else {
        expect(within(trigger).queryByText("Stale")).toBeNull();
      }
      expect(screen.getByText(ch.shortDescription)).toBeInTheDocument();
      expect(screen.queryByText(ch.fullSummary)).toBeNull();
    }

    expect(screen.queryByText(freshMeta.summary)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit$/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Re-summarize$/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^View Transcript$/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Revert to this Chapter$/i }),
    ).toBeNull();
    expect(screen.queryByText(/written before a later edit/i)).toBeNull();
  });

  it("JournalArchivedChaptersCard_StaleTimestampsAndDismissalPersistence_MergesKeysAndRearmsOnNewerEdit", async () => {
    // Arrange
    const existingDismissal = "ch_existing:2026-01-05T00:00:00.000Z";
    vi.mocked(api.getViewPreferences).mockResolvedValue({
      staleNoteDismissals: { ch_existing: existingDismissal },
    });

    const baseCreatedAt = "2026-01-01T00:00:00.000Z";
    const baseUpdatedAt = "2026-01-02T00:00:00.000Z";
    const chapters = [
      makeChapter(1, {
        id: "ch_empty",
        name: "Chapter Empty",
        createdAt: baseCreatedAt,
        updatedAt: baseUpdatedAt,
      }),
      makeChapter(2, {
        id: "ch_tie",
        name: "Chapter Tie",
        createdAt: baseCreatedAt,
        updatedAt: baseUpdatedAt,
      }),
      makeChapter(3, {
        id: "ch_between",
        name: "Chapter Between",
        createdAt: baseCreatedAt,
        updatedAt: baseUpdatedAt,
      }),
      makeChapter(4, {
        id: "ch_stale",
        name: "Chapter Stale",
        createdAt: baseCreatedAt,
        updatedAt: baseUpdatedAt,
      }),
    ];
    const canonicalMessages = [
      makeMessage("m_empty", { chapterId: "ch_empty", editedAt: "" }),
      makeMessage("m_tie", { chapterId: "ch_tie", editedAt: baseUpdatedAt }),
      makeMessage("m_between", {
        chapterId: "ch_between",
        editedAt: "2026-01-01T12:00:00.000Z",
      }),
      makeMessage("m_stale_1", {
        chapterId: "ch_stale",
        editedAt: "2026-01-02T00:00:00.001Z",
      }),
      makeMessage("m_stale_max", {
        chapterId: "ch_stale",
        editedAt: "2026-01-02T00:00:00.005Z",
      }),
      makeMessage("m_stale_2", {
        chapterId: "ch_stale",
        editedAt: "2026-01-02T00:00:00.002Z",
      }),
      makeMessage("m_orphan", {
        chapterId: "ch_gone",
        editedAt: "2026-12-01T00:00:00.000Z",
      }),
    ];

    const assertOnlyChStaleMarked = () => {
      expect(screen.getAllByText("Stale")).toHaveLength(1);
      expect(
        within(getAccordionTrigger("Chapter Stale")).getByText("Stale"),
      ).toBeInTheDocument();
      for (const name of ["Chapter Empty", "Chapter Tie", "Chapter Between"]) {
        expect(within(getAccordionTrigger(name)).queryByText("Stale")).toBeNull();
      }
    };

    const canonicalPlaythrough = makePlaythrough({
      chapters,
      messages: canonicalMessages,
    });
    const { rerender, unmount } = render(
      <JournalArchivedChaptersCard {...makeProps(canonicalPlaythrough)} />,
    );

    await waitFor(() => {
      expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
      expect(preferencesStore.getState().hydrated).toBe(true);
    });

    // Assert: identical staleness across canonical and two seeded shuffles
    assertOnlyChStaleMarked();
    for (const seed of [1337, 9001]) {
      rerender(
        <JournalArchivedChaptersCard
          {...makeProps(
            makePlaythrough({
              chapters,
              messages: shuffleDeterministic(canonicalMessages, seed),
            }),
          )}
        />,
      );
      assertOnlyChStaleMarked();
    }

    // Act: expand ch_stale and dismiss its stale warning banner
    fireEvent.click(getAccordionTrigger("Chapter Stale"));
    const staleRegion = getAccordionRegion("Chapter Stale");
    const staleBanner = within(staleRegion).getByRole("status");
    expect(staleBanner).toHaveTextContent(/written before a later edit/i);
    fireEvent.click(
      within(staleBanner).getByRole("button", { name: /dismiss/i }),
    );

    // Assert: merged dismissal map persisted without clobbering existing key
    const expectedDismissals = {
      ch_existing: existingDismissal,
      ch_stale: "ch_stale:2026-01-02T00:00:00.005Z",
    };
    expect(
      preferencesStore.getState().viewPreferences.staleNoteDismissals,
    ).toEqual(expectedDismissals);
    expect(api.updateViewPreferences).toHaveBeenCalledTimes(1);
    expect(api.updateViewPreferences).toHaveBeenCalledWith({
      staleNoteDismissals: expectedDismissals,
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.queryByText(/written before a later edit/i)).toBeNull();

    // Act: unmount and remount without resetting preferencesStore, then re-expand ch_stale
    unmount();
    const remounted = render(
      <JournalArchivedChaptersCard {...makeProps(canonicalPlaythrough)} />,
    );
    fireEvent.click(getAccordionTrigger("Chapter Stale"));

    // Assert: dismissal persists across remount without re-fetching preferences
    expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.queryByText(/written before a later edit/i)).toBeNull();

    // Act: bump newest edit by +1ms
    const bumpedMessages = canonicalMessages.map((msg) =>
      msg.id === "m_stale_max"
        ? { ...msg, editedAt: "2026-01-02T00:00:00.006Z" }
        : msg,
    );
    remounted.rerender(
      <JournalArchivedChaptersCard
        {...makeProps(
          makePlaythrough({
            chapters,
            messages: bumpedMessages,
          }),
        )}
      />,
    );

    // Assert: stale badge and banner re-arm on newer edit
    expect(screen.getAllByText("Stale")).toHaveLength(1);
    expect(
      within(getAccordionTrigger("Chapter Stale")).getByText("Stale"),
    ).toBeInTheDocument();
    expect(
      within(getAccordionRegion("Chapter Stale")).getByText(
        /written before a later edit/i,
      ),
    ).toBeInTheDocument();
  });

  it("JournalArchivedChaptersCard_EditValidationOverflowThresholdAndErrorRecovery_EnforcesGuards", async () => {
    // Arrange Part A: 3 uncompacted chapters stay below COMPACT_TRIGGER_COUNT
    let rejectUpdate!: (reason?: unknown) => void;
    vi.mocked(api.updateChapter).mockImplementationOnce(
      () =>
        new Promise<Playthrough>((_resolve, reject) => {
          rejectUpdate = reject;
        }),
    );
    const onBusyChange = vi.fn<(busy: boolean) => void>();

    const threeChapters = [makeChapter(1), makeChapter(2), makeChapter(3)];
    const fourChapters = [...threeChapters, makeChapter(4)];

    const { rerender, unmount } = render(
      <JournalArchivedChaptersCard
        {...makeProps(
          makePlaythrough({ chapters: threeChapters, storyMetaSummaries: [] }),
          { onBusyChange },
        )}
      />,
    );

    await waitFor(() => {
      expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText("Earlier Story")).toBeNull();

    // Act Part A: 4th uncompacted chapter crosses overflow threshold
    rerender(
      <JournalArchivedChaptersCard
        {...makeProps(
          makePlaythrough({ chapters: fourChapters, storyMetaSummaries: [] }),
          { onBusyChange },
        )}
      />,
    );

    // Assert Part A: Earlier Story auto-expands with "1 pending" and no Edit button
    const earlierTrigger = getAccordionTrigger("Earlier Story");
    expect(earlierTrigger).toHaveAttribute("aria-expanded", "true");
    const earlierRegion = getAccordionRegion("Earlier Story");
    expect(within(earlierTrigger).getByText("1 pending")).toBeInTheDocument();
    expect(
      within(earlierRegion).getByRole("button", {
        name: /Re-compact Earlier Story/i,
      }),
    ).toBeInTheDocument();
    expect(within(earlierRegion).queryByRole("button", { name: /^Edit$/i })).toBeNull();

    // Act Part B: open chapter 1 inline editor and check field validation rules
    fireEvent.click(getAccordionTrigger("Chapter 1"));
    const ch1Region = getAccordionRegion("Chapter 1");
    fireEvent.click(within(ch1Region).getByRole("button", { name: /^Edit$/i }));

    const titleInput = within(ch1Region).getByLabelText("Chapter title");
    const shortInput = within(ch1Region).getByLabelText("Short description");
    const fullInput = within(ch1Region).getByLabelText("Full summary");
    const saveButton = within(ch1Region).getByRole("button", { name: /^Save$/i });

    // Blank title disables Save
    fireEvent.change(titleInput, { target: { value: "   " } });
    expect(saveButton).toBeDisabled();

    // Restore title, blank full summary disables Save
    fireEvent.change(titleInput, { target: { value: "Chapter 1 Revised" } });
    fireEvent.change(fullInput, { target: { value: "\t\n " } });
    expect(saveButton).toBeDisabled();

    // Restore full summary, empty short description keeps Save enabled
    fireEvent.change(fullInput, {
      target: { value: "Revised full summary for chapter 1" },
    });
    fireEvent.change(shortInput, { target: { value: "" } });
    expect(saveButton).toBeEnabled();

    // Act Part B: submit save and reject with disk write error
    onBusyChange.mockClear();
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(onBusyChange).toHaveBeenCalledWith(true);
    });

    await act(async () => {
      rejectUpdate(new Error("Disk write error"));
    });

    // Assert Part B: error banner renders, draft stays intact, busy resets true -> false
    expect(within(ch1Region).getByText("Disk write error")).toBeInTheDocument();
    expect(titleInput).toHaveValue("Chapter 1 Revised");
    expect(shortInput).toHaveValue("");
    expect(fullInput).toHaveValue("Revised full summary for chapter 1");
    expect(onBusyChange.mock.calls.map(([busy]) => busy)).toEqual([true, false]);

    // Arrange & Act Part C: Earlier Story meta inline edit rejects blank summary
    unmount();
    render(
      <JournalArchivedChaptersCard
        {...makeProps(
          makePlaythrough({
            chapters: [makeChapter(1)],
            storyMetaSummaries: [
              makeMeta({
                chapterIds: ["ch_1"],
                updatedAt: "2026-02-01T00:00:00.000Z",
              }),
            ],
          }),
        )}
      />,
    );

    const metaTrigger = getAccordionTrigger("Earlier Story");
    if (metaTrigger.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(metaTrigger);
    }
    const metaRegion = getAccordionRegion("Earlier Story");
    fireEvent.click(within(metaRegion).getByRole("button", { name: /^Edit$/i }));

    const metaSummaryInput = within(metaRegion).getByLabelText(
      "Earlier Story summary",
    );
    fireEvent.change(metaSummaryInput, { target: { value: "   " } });

    // Assert Part C
    expect(
      within(metaRegion).getByRole("button", { name: /^Save$/i }),
    ).toBeDisabled();
  });

  it("JournalArchivedChaptersCard_ExternalBusyAndCrossChapterResummarize_LocksMutationsExceptViewTranscript", async () => {
    // Arrange: stale meta defaults Earlier Story open alongside 2 archived chapters
    const chapters = [makeChapter(1), makeChapter(2)];
    const staleMeta = makeMeta({
      chapterIds: ["ch_1"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const playthrough = makePlaythrough({
      chapters,
      storyMetaSummaries: [staleMeta],
    });
    const onViewChapter = vi.fn();

    const { rerender } = render(
      <JournalArchivedChaptersCard
        {...makeProps(playthrough, { onViewChapter, externalBusy: false })}
      />,
    );

    await waitFor(() => {
      expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(getAccordionTrigger("Chapter 1"));
    fireEvent.click(getAccordionTrigger("Chapter 2"));

    // Act: lock panel via externalBusy
    rerender(
      <JournalArchivedChaptersCard
        {...makeProps(playthrough, { onViewChapter, externalBusy: true })}
      />,
    );

    // Assert: mutation controls disabled, View Transcript stays enabled and fires callback
    const earlierRegion = getAccordionRegion("Earlier Story");
    expect(
      within(earlierRegion).getByRole("button", { name: /^Edit$/i }),
    ).toBeDisabled();
    expect(
      within(earlierRegion).getByRole("button", {
        name: /Re-compact Earlier Story/i,
      }),
    ).toBeDisabled();

    const ch1Region = getAccordionRegion("Chapter 1");
    const ch2Region = getAccordionRegion("Chapter 2");
    for (const region of [ch1Region, ch2Region]) {
      expect(
        within(region).getByRole("button", { name: /^Edit$/i }),
      ).toBeDisabled();
      expect(
        within(region).getByRole("button", { name: /^Re-summarize$/i }),
      ).toBeDisabled();
      expect(
        within(region).getByRole("button", { name: /^Revert to this Chapter$/i }),
      ).toBeDisabled();
      expect(
        within(region).getByRole("button", { name: /^View Transcript$/i }),
      ).toBeEnabled();
    }

    fireEvent.click(
      within(ch1Region).getByRole("button", { name: /^View Transcript$/i }),
    );
    expect(onViewChapter).toHaveBeenCalledTimes(1);
    expect(onViewChapter).toHaveBeenCalledWith("ch_1");

    // Act: release externalBusy and mark ch_1 as resummarizing
    rerender(
      <JournalArchivedChaptersCard
        {...makeProps(playthrough, {
          onViewChapter,
          externalBusy: false,
          resummarizingChapterId: "ch_1",
        })}
      />,
    );

    // Assert: ch_1 shows disabled Summarizing… and ch_2 mutation controls are disabled
    const ch1SummarizingBtn = within(ch1Region).getByRole("button", {
      name: /^Summarizing…$/i,
    });
    expect(ch1SummarizingBtn).toBeDisabled();

    expect(
      within(ch2Region).getByRole("button", { name: /^Edit$/i }),
    ).toBeDisabled();
    expect(
      within(ch2Region).getByRole("button", { name: /^Re-summarize$/i }),
    ).toBeDisabled();
    expect(
      within(ch2Region).getByRole("button", { name: /^Revert to this Chapter$/i }),
    ).toBeDisabled();
  });

  // Regression guard for BUG-194: open chapter & Earlier Story Save buttons disable on externalBusy/actionLoading
  it("JournalArchivedChaptersCard_ExternalBusyMidEdit_DisablesOpenSaveButtons", async () => {
    // Arrange: 1 chapter and 1 stale meta summary so Earlier Story defaults open
    const playthrough = makePlaythrough({
      chapters: [makeChapter(1)],
      storyMetaSummaries: [
        makeMeta({
          chapterIds: ["ch_1"],
          updatedAt: "2026-01-01T00:00:00.000Z",
        }),
      ],
    });

    const { rerender } = render(
      <JournalArchivedChaptersCard
        {...makeProps(playthrough, { externalBusy: false })}
      />,
    );

    await waitFor(() => {
      expect(api.getViewPreferences).toHaveBeenCalledTimes(1);
    });

    // Act: open both chapter and Earlier Story inline editors with valid non-blank drafts
    fireEvent.click(getAccordionTrigger("Chapter 1"));
    fireEvent.click(
      within(getAccordionRegion("Chapter 1")).getByRole("button", {
        name: /^Edit$/i,
      }),
    );
    fireEvent.click(
      within(getAccordionRegion("Earlier Story")).getByRole("button", {
        name: /^Edit$/i,
      }),
    );

    const initialSaveButtons = screen.getAllByRole("button", {
      name: /^Save$/i,
    });
    expect(initialSaveButtons).toHaveLength(2);
    for (const btn of initialSaveButtons) {
      expect(btn).toBeEnabled();
    }

    // Act: externalBusy flips true while both inline editors stay open
    rerender(
      <JournalArchivedChaptersCard
        {...makeProps(playthrough, { externalBusy: true })}
      />,
    );

    // Assert: both open Save buttons must be disabled so they cannot trigger silent no-ops
    const busySaveButtons = screen.getAllByRole("button", { name: /^Save$/i });
    expect(busySaveButtons).toHaveLength(2);
    for (const btn of busySaveButtons) {
      expect(btn).toBeDisabled();
    }
  });
});
