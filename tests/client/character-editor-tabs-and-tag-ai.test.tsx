import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import { sortTags } from "../../src/engine/tagTaxonomy";
import type { CharacterFormat, CharacterTemplate } from "../../src/schemas";

const {
  mockSuggestCharacterTags,
  mockListProviderConnections,
  mockSetTagTextProvider,
  mockListLorebooks,
  mockGetBrainstormSession,
  mockSaveBrainstormSession,
  mockClearBrainstormSession,
  mockGetBrainstormSettings,
  mockSetBrainstormSettings,
} = vi.hoisted(() => ({
  mockSuggestCharacterTags: vi.fn(),
  mockListProviderConnections: vi.fn(),
  mockSetTagTextProvider: vi.fn(),
  mockListLorebooks: vi.fn(),
  mockGetBrainstormSession: vi.fn(),
  mockSaveBrainstormSession: vi.fn(),
  mockClearBrainstormSession: vi.fn(),
  mockGetBrainstormSettings: vi.fn(),
  mockSetBrainstormSettings: vi.fn(),
}));

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    suggestCharacterTags: mockSuggestCharacterTags,
    listProviderConnections: mockListProviderConnections,
    setTagTextProvider: mockSetTagTextProvider,
    listLorebooks: mockListLorebooks,
    getBrainstormSession: mockGetBrainstormSession,
    saveBrainstormSession: mockSaveBrainstormSession,
    clearBrainstormSession: mockClearBrainstormSession,
    getBrainstormSettings: mockGetBrainstormSettings,
    setBrainstormSettings: mockSetBrainstormSettings,
  };
});

import {
  CharacterEditor,
  CharacterTagAiModal,
  TagDiffViewer,
  buildBlankFormatTemplate,
} from "../../src/client/components/library/editor/character";

const DEFAULT_PROVIDER_REGISTRY = {
  activeTextProviderId: "txt_1",
  activeImageProviderId: "",
  connections: [],
  warnings: [],
};

const DEFAULT_BRAINSTORM_SETTINGS = {
  includeOriginalCard: false,
  textProviderId: null,
  allowNewSections: true,
  confirmReset: true,
};

describe("CharacterTagAiModal, TagDiffViewer & buildBlankFormatTemplate", () => {
  beforeEach(() => {
    mockSuggestCharacterTags.mockReset();
    mockListProviderConnections.mockReset();
    mockSetTagTextProvider.mockReset();
    mockListLorebooks.mockReset();
    mockGetBrainstormSession.mockReset();
    mockSaveBrainstormSession.mockReset();
    mockClearBrainstormSession.mockReset();
    mockGetBrainstormSettings.mockReset();
    mockSetBrainstormSettings.mockReset();

    mockListProviderConnections.mockResolvedValue(DEFAULT_PROVIDER_REGISTRY);
    mockSetTagTextProvider.mockResolvedValue(DEFAULT_PROVIDER_REGISTRY);
    mockListLorebooks.mockResolvedValue([]);
    mockGetBrainstormSession.mockResolvedValue(null);
    mockSaveBrainstormSession.mockResolvedValue({ messages: [], updatedAt: "" });
    mockClearBrainstormSession.mockResolvedValue({ ok: true });
    mockGetBrainstormSettings.mockResolvedValue(DEFAULT_BRAINSTORM_SETTINGS);
    mockSetBrainstormSettings.mockResolvedValue(DEFAULT_BRAINSTORM_SETTINGS);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("checks all context options by default, filters suggestCharacterTags payload on toggle, and sorts saved tags canonically", async () => {
    // Arrange
    const aiSuggested = ["z_custom", "species:fox", "rating:sfw"];
    mockSuggestCharacterTags.mockResolvedValue({ tags: aiSuggested });
    const onSaveTags = vi.fn();
    const onClose = vi.fn();

    render(
      <CharacterTagAiModal
        entityName="Lyra"
        content="Tall fox mage"
        creatorNotes="Keep SFW"
        ccv2Content="Original CCv2 fox"
        ccv2CreatorNotes="Orig note"
        scenario="Moonlit inn"
        originalTags={["Species:Fox", "theme:fantasy"]}
        tags={["unsorted", "theme:fantasy"]}
        allLibraryTags={[]}
        taxonomyConfig={null}
        onSaveTags={onSaveTags}
        onClose={onClose}
      />,
    );

    // Act — open AI panel and verify defaults
    fireEvent.click(screen.getByRole("button", { name: "Edit Tags with AI" }));
    await waitFor(() =>
      expect(mockListProviderConnections).toHaveBeenCalledTimes(1),
    );

    const sheetCheckbox = getContextCheckbox("Character Sheet / Description");
    const notesCheckbox = getContextCheckbox("Creator's Notes / Comment");
    const originalCardCheckbox = getContextCheckbox(
      "Original CCv2 Sheet & Scenario",
    );
    const originalTagsCheckbox = getContextCheckbox("Original CCv2 Tags");

    // Assert — all 4 context checkboxes checked by default
    expect(sheetCheckbox).toBeChecked();
    expect(notesCheckbox).toBeChecked();
    expect(originalCardCheckbox).toBeChecked();
    expect(originalTagsCheckbox).toBeChecked();

    // Act — 1st suggestion request with full context
    fireEvent.click(getActionButton("Suggest Tags"));
    await waitFor(() =>
      expect(mockSuggestCharacterTags).toHaveBeenCalledTimes(1),
    );

    // Assert — 1st payload contains current & original context
    const firstPayload = mockSuggestCharacterTags.mock.calls[0]?.[0];
    expect(firstPayload.name).toBe("Lyra");
    expect(firstPayload.content).toContain("Tall fox mage");
    expect(firstPayload.content).toContain(
      "[Original CCv2 Description]\nOriginal CCv2 fox",
    );
    expect(firstPayload.content).toContain("[Scenario]\nMoonlit inn");
    expect(firstPayload.creatorNotes).toContain("Keep SFW");
    expect(firstPayload.creatorNotes).toContain(
      "[Original CCv2 Creator Notes]\nOrig note",
    );
    expect(firstPayload.guidance).toContain("Species:Fox, theme:fantasy");

    // Act — wait for Regenerate button, uncheck optional context, and regenerate
    const regenerateBtn = await waitFor(() => getActionButton("Regenerate"));
    fireEvent.click(notesCheckbox);
    fireEvent.click(originalCardCheckbox);
    fireEvent.click(originalTagsCheckbox);
    expect(notesCheckbox).not.toBeChecked();
    expect(originalCardCheckbox).not.toBeChecked();
    expect(originalTagsCheckbox).not.toBeChecked();

    fireEvent.click(regenerateBtn);
    await waitFor(() =>
      expect(mockSuggestCharacterTags).toHaveBeenCalledTimes(2),
    );

    // Assert — 2nd payload excludes unchecked fields
    const secondPayload = mockSuggestCharacterTags.mock.calls[1]?.[0];
    expect(secondPayload.content).toBe("Tall fox mage");
    expect(secondPayload.content).not.toContain("[Original CCv2 Description]");
    expect(secondPayload.content).not.toContain("[Scenario]");
    expect(secondPayload.creatorNotes).toBeUndefined();
    expect(secondPayload.guidance).toBeUndefined();

    // Act — wait for the 2nd request to settle, apply staged AI tags to draft, and save
    await waitFor(() => expect(getActionButton("Regenerate")).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Apply to Draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Tags" }));

    // Assert — saved tags follow canonical taxonomy ordering
    const expectedSorted = sortTags(aiSuggested, null);
    expect(expectedSorted).toEqual(["rating:sfw", "species:fox", "z_custom"]);
    expect(onSaveTags).toHaveBeenCalledTimes(1);
    expect(onSaveTags).toHaveBeenCalledWith(expectedSorted);
  });

  it("deduplicates whitespace-identical CCv2 fields, hides absent original options, and handles blank entityName / blank notes", async () => {
    // Arrange — Case A: blank entityName, duplicate trimmed CCv2 content/notes, blank scenario, no originalTags
    mockSuggestCharacterTags.mockResolvedValue({ tags: ["rating:sfw"] });
    const firstRender = render(
      <CharacterTagAiModal
        entityName="   "
        content="  Same sheet  "
        ccv2Content="Same sheet"
        creatorNotes="  Same note  "
        ccv2CreatorNotes="Same note"
        scenario="   "
        originalTags={[]}
        tags={["z_custom", "Species:Elf", "rating:sfw"]}
        allLibraryTags={[]}
        taxonomyConfig={null}
        onSaveTags={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Assert — Case A dialog fallback name and hidden restore button
    expect(
      screen.getByRole("dialog", { name: "Edit tags for New Character" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Restore CCv2 Tags" }),
    ).not.toBeInTheDocument();

    // Act — open AI panel and request suggestions
    fireEvent.click(screen.getByRole("button", { name: "Edit Tags with AI" }));
    await waitFor(() =>
      expect(mockListProviderConnections).toHaveBeenCalledTimes(1),
    );

    expect(
      screen.queryByText("Original CCv2 Sheet & Scenario"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Original CCv2 Tags")).not.toBeInTheDocument();

    fireEvent.click(getActionButton("Suggest Tags"));
    await waitFor(() =>
      expect(mockSuggestCharacterTags).toHaveBeenCalledTimes(1),
    );

    // Assert — Case A API fallback name and deduplicated notes
    const payload = mockSuggestCharacterTags.mock.calls[0]?.[0];
    expect(payload.name).toBe("Character");
    expect(payload.creatorNotes).toBe("Same note");
    expect(payload.creatorNotes).not.toContain(
      "[Original CCv2 Creator Notes]",
    );

    firstRender.unmount();

    // Arrange — Case B: blank notes and no ccv2CreatorNotes, with originalTags present
    render(
      <CharacterTagAiModal
        entityName="Lyra"
        content="Fox mage"
        creatorNotes="   "
        ccv2CreatorNotes={undefined}
        originalTags={["legacy"]}
        tags={[]}
        allLibraryTags={[]}
        taxonomyConfig={null}
        onSaveTags={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Act — open AI panel
    fireEvent.click(screen.getByRole("button", { name: "Edit Tags with AI" }));
    await waitFor(() =>
      expect(mockListProviderConnections).toHaveBeenCalledTimes(2),
    );

    // Assert — Case B leaves empty Creator's Notes unchecked by default
    expect(getContextCheckbox("Creator's Notes / Comment").checked).toBe(false);
    expect(getContextCheckbox("Original CCv2 Tags")).toBeChecked();
  });

  it("BUG-192: sends empty content when Character Sheet / Description is unchecked", async () => {
    // Arrange
    mockSuggestCharacterTags.mockResolvedValue({ tags: ["rating:sfw"] });
    render(
      <CharacterTagAiModal
        entityName="Lyra"
        content="Secret sheet body"
        creatorNotes="Author note"
        ccv2Content={undefined}
        scenario={undefined}
        originalTags={[]}
        tags={[]}
        allLibraryTags={[]}
        taxonomyConfig={null}
        onSaveTags={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Act — open AI panel, uncheck Character Sheet / Description, leave Creator's Notes checked
    fireEvent.click(screen.getByRole("button", { name: "Edit Tags with AI" }));
    await waitFor(() =>
      expect(mockListProviderConnections).toHaveBeenCalledTimes(1),
    );

    const sheetCheckbox = getContextCheckbox("Character Sheet / Description");
    const notesCheckbox = getContextCheckbox("Creator's Notes / Comment");
    fireEvent.click(sheetCheckbox);
    expect(sheetCheckbox).not.toBeChecked();
    expect(notesCheckbox).toBeChecked();

    fireEvent.click(getActionButton("Suggest Tags"));
    await waitFor(() =>
      expect(mockSuggestCharacterTags).toHaveBeenCalledTimes(1),
    );

    // Assert — contract forbids leaking unchecked sheet body
    expect(mockSuggestCharacterTags).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "",
        creatorNotes: "Author note",
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("classifies TagDiffViewer diffs case-insensitively, hides restore when empty, and stays deterministic across 100x100 shuffles", () => {
    // Arrange & Act — Case A: empty originalTags guard
    const onRestoreEmpty = vi.fn();
    const emptyRender = render(
      <TagDiffViewer
        originalTags={[]}
        currentTags={["alpha"]}
        onRestore={onRestoreEmpty}
      />,
    );

    // Assert — Case A
    expect(screen.getByText("Original CCv2 Tags (0)")).toBeInTheDocument();
    expect(screen.getByText("BL Format Tags (1)")).toBeInTheDocument();
    expect(screen.getByText("(no original tags)")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Restore Original Tags" }),
    ).not.toBeInTheDocument();
    emptyRender.unmount();

    // Arrange — Case B: 40 case-flipped overlaps + 60 removed-only + 60 added-only
    const origOverlaps = Array.from(
      { length: 40 },
      (_, i) => `SPECIES:TAG_${i}`,
    );
    const currOverlaps = Array.from(
      { length: 40 },
      (_, i) => `species:tag_${i}`,
    );
    const removedOnly = Array.from({ length: 60 }, (_, i) => `removed:orig_${i}`);
    const addedOnly = Array.from({ length: 60 }, (_, i) => `added:curr_${i}`);
    const baseOriginal = [...origOverlaps, ...removedOnly];
    const baseCurrent = [...currOverlaps, ...addedOnly];

    const rng1337 = mulberry32(1337);
    const origSeed1 = shuffleWithSeed(baseOriginal, rng1337);
    const currSeed1 = shuffleWithSeed(baseCurrent, rng1337);

    const onRestore = vi.fn();
    const { rerender } = render(
      <TagDiffViewer
        originalTags={origSeed1}
        currentTags={currSeed1}
        onRestore={onRestore}
      />,
    );

    // Assert — seed 1337 classification
    expect(screen.getByText("Original CCv2 Tags (100)")).toBeInTheDocument();
    expect(screen.getByText("BL Format Tags (100)")).toBeInTheDocument();
    assertExactDiffStats(
      inspectDiffPanel("Original CCv2 Tags (100)"),
      inspectDiffPanel("BL Format Tags (100)"),
    );

    // Act — re-render with second deterministic shuffle (seed 2026)
    const rng2026 = mulberry32(2026);
    const origSeed2 = shuffleWithSeed(baseOriginal, rng2026);
    const currSeed2 = shuffleWithSeed(baseCurrent, rng2026);
    rerender(
      <TagDiffViewer
        originalTags={origSeed2}
        currentTags={currSeed2}
        onRestore={onRestore}
      />,
    );

    // Assert — seed 2026 yields identical classification counts
    assertExactDiffStats(
      inspectDiffPanel("Original CCv2 Tags (100)"),
      inspectDiffPanel("BL Format Tags (100)"),
    );

    // Act — click Restore Original Tags
    fireEvent.click(
      screen.getByRole("button", { name: "Restore Original Tags" }),
    );

    // Assert
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it("restores original CCv2 tags from CharacterEditor Original Diff tab, cloning tags and marking Sheet dirty", async () => {
    // Arrange
    const originalTags = ["orig:alpha", "orig:beta"];
    const convertedTemplate: CharacterTemplate = {
      id: "char-converted-1",
      name: "Lyra",
      version: 2,
      content: "[Species]: Fox\n[Gender]: Female",
      summary: "",
      startingClothing: [],
      ccv2Content: "Original CCv2",
      ccv2Tags: originalTags,
      tags: ["new:gamma"],
    };

    render(
      <TooltipProvider>
        <CharacterEditor
          template={convertedTemplate}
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

    await waitFor(() => {
      expect(mockListLorebooks).toHaveBeenCalledTimes(1);
      expect(mockGetBrainstormSession).toHaveBeenCalledTimes(1);
      expect(mockGetBrainstormSettings).toHaveBeenCalledTimes(1);
    });

    expect(screen.queryByTestId("tab-dirty-dot-sheet")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    // Act — switch to Original Diff tab and inspect counts
    fireEvent.click(screen.getByRole("tab", { name: "Original Diff" }));

    const origStats = inspectDiffPanel("Original CCv2 Tags (2)");
    const currStats = inspectDiffPanel("BL Format Tags (1)");
    expect(origStats.removedTags.sort()).toEqual(["orig:alpha", "orig:beta"]);
    expect(origStats.addedTags).toEqual([]);
    expect(currStats.addedTags).toEqual(["new:gamma"]);
    expect(currStats.removedTags).toEqual([]);

    // Act — restore original tags
    fireEvent.click(
      screen.getByRole("button", { name: "Restore Original Tags" }),
    );

    // Assert — Sheet is marked dirty, Save is enabled, and source array untouched
    expect(screen.getByTestId("tab-dirty-dot-sheet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(convertedTemplate.ccv2Tags).toEqual(["orig:alpha", "orig:beta"]);

    // Act — switch back to Sheet tab and verify restored tags
    fireEvent.click(screen.getByRole("tab", { name: /Sheet/i }));

    expect(
      screen.getByRole("button", { name: 'Remove tag "orig:alpha"' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: 'Remove tag "orig:beta"' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: 'Remove tag "new:gamma"' }),
    ).not.toBeInTheDocument();
  });

  it("buildBlankFormatTemplate formats mixed, all-inline, all-block, empty, and undefined formats", () => {
    // Arrange
    const mixedFormat: CharacterFormat = {
      sections: [
        makeFormatSection("Species", 1, true),
        makeFormatSection("Gender", 2, true),
        makeFormatSection("Body", 3, false),
        makeFormatSection("Appearance", 4, false),
        makeFormatSection("Status", 5, true),
      ],
    };
    const allInlineFormat: CharacterFormat = {
      sections: [
        makeFormatSection("Species", 1, true),
        makeFormatSection("Gender", 2, true),
        makeFormatSection("Role", 3, true),
      ],
    };
    const allBlockFormat: CharacterFormat = {
      sections: [
        makeFormatSection("Body", 1, false),
        makeFormatSection("Appearance", 2, false),
        makeFormatSection("Personality", 3, false),
      ],
    };
    const expectedDefault = buildBlankFormatTemplate(DEFAULT_CHARACTER_FORMAT);

    // Act & Assert
    expect(buildBlankFormatTemplate(mixedFormat)).toBe(
      "[Species]: \n[Gender]: \n\n[Body]\n\n[Appearance]\n\n[Status]: ",
    );
    expect(buildBlankFormatTemplate(allInlineFormat)).toBe(
      "[Species]: \n[Gender]: \n[Role]: ",
    );
    expect(buildBlankFormatTemplate(allBlockFormat)).toBe(
      "[Body]\n\n[Appearance]\n\n[Personality]",
    );
    expect(
      buildBlankFormatTemplate({ sections: [] } as unknown as CharacterFormat),
    ).toBe(expectedDefault);
    expect(buildBlankFormatTemplate(undefined)).toBe(expectedDefault);
  });
});

function getActionButton(label: string): HTMLButtonElement {
  const btn = screen.getByText(label).closest("button");
  if (!btn) {
    throw new Error(`Expected <button> ancestor for "${label}"`);
  }
  return btn;
}

function getContextCheckbox(title: string): HTMLInputElement {
  const titleEl = screen.getByText(title);
  const label = titleEl.closest("label");
  if (!label) {
    throw new Error(`Expected <label> ancestor for context option "${title}"`);
  }
  const input = label.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) {
    throw new Error(`Expected checkbox input for context option "${title}"`);
  }
  return input;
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

function shuffleWithSeed<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

type DiffPanelStats = {
  total: number;
  removedTags: string[];
  addedTags: string[];
  unchangedTags: string[];
};

function inspectDiffPanel(headingText: string): DiffPanelStats {
  const heading = screen.getByText(headingText);
  const panel = heading.parentElement;
  if (!panel) {
    throw new Error(`Expected parent container for heading "${headingText}"`);
  }
  const chips = Array.from(panel.querySelectorAll<HTMLElement>(".color-tag-chip"));
  const removedTags: string[] = [];
  const addedTags: string[] = [];
  const unchangedTags: string[] = [];

  for (const chip of chips) {
    const wrapper = chip.parentElement;
    if (!wrapper) {
      throw new Error(`Expected wrapper element for tag chip "${chip.textContent}"`);
    }
    const tagText = (chip.textContent ?? "").trim().toLowerCase();
    const isRemoved =
      wrapper.style.textDecoration === "line-through" &&
      wrapper.style.opacity === "0.5";
    const isAdded = wrapper.style.filter.includes("drop-shadow");

    if (isRemoved) {
      removedTags.push(tagText);
    } else if (isAdded) {
      addedTags.push(tagText);
    } else {
      unchangedTags.push(tagText);
    }
  }

  return {
    total: chips.length,
    removedTags,
    addedTags,
    unchangedTags,
  };
}

function assertExactDiffStats(
  origStats: DiffPanelStats,
  currStats: DiffPanelStats,
): void {
  expect(origStats.total).toBe(100);
  expect(origStats.removedTags).toHaveLength(60);
  expect(origStats.removedTags.every((t) => t.startsWith("removed:orig_"))).toBe(
    true,
  );
  expect(origStats.unchangedTags).toHaveLength(40);
  expect(
    origStats.unchangedTags.every((t) => t.startsWith("species:tag_")),
  ).toBe(true);
  expect(origStats.addedTags).toHaveLength(0);

  expect(currStats.total).toBe(100);
  expect(currStats.addedTags).toHaveLength(60);
  expect(currStats.addedTags.every((t) => t.startsWith("added:curr_"))).toBe(
    true,
  );
  expect(currStats.unchangedTags).toHaveLength(40);
  expect(
    currStats.unchangedTags.every((t) => t.startsWith("species:tag_")),
  ).toBe(true);
  expect(currStats.removedTags).toHaveLength(0);
}

function makeFormatSection(name: string, order: number, inline: boolean) {
  return {
    name,
    order,
    instruction: "",
    examples: [],
    exampleBody: "",
    inline,
  };
}
