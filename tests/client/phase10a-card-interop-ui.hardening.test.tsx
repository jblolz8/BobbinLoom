import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import type {
  CharacterTemplate,
  LorebookSummary,
  PlayerPersona,
} from "../../src/schemas";

const mockUpdateCharacter = vi.fn();
const mockCreateCharacter = vi.fn();
const mockDownloadCharacterCcv2Export = vi.fn();
const mockListLorebooks = vi.fn<() => Promise<LorebookSummary[]>>();

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    updateCharacter: (...args: unknown[]) => mockUpdateCharacter(...args),
    createCharacter: (...args: unknown[]) => mockCreateCharacter(...args),
    downloadCharacterCcv2Export: (...args: unknown[]) =>
      mockDownloadCharacterCcv2Export(...args),
    listLorebooks: () => mockListLorebooks(),
    getBrainstormSession: vi.fn(async () => null),
    saveBrainstormSession: vi.fn(async () => ({ messages: [] })),
    getViewPreferences: vi.fn(async () => ({})),
    updateViewPreferences: vi.fn(async () => ({})),
    getTagTaxonomy: vi.fn(async () => ({
      customCategories: [],
      tagOverrides: {},
    })),
  };
});

vi.mock("../../src/client/api/providers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/providers")>();
  return {
    ...actual,
    listProviderConnections: vi.fn(async () => ({
      activeTextProviderId: "txt_1",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    })),
  };
});

import type { CardGreetingOption } from "../../src/client/api";
import { CharacterEditor } from "../../src/client/components/library/editor/character/CharacterEditor";
import {
  CreateNewPlaythroughView,
  defaultSetupForm,
  type SetupFormState,
} from "../../src/client/components/views/CreateNewPlaythroughView/CreateNewPlaythroughView";

beforeEach(() => {
  vi.clearAllMocks();
  mockListLorebooks.mockResolvedValue([
    { id: "lb_harbor", name: "Harbor Lore", entryCount: 4, scanDepth: 2 },
    { id: "lb_magic", name: "Arcane Codex", entryCount: 10, scanDepth: 3 },
  ]);
  mockUpdateCharacter.mockImplementation(async (id: string, patch: unknown) => ({
    id,
    name: "Aria",
    version: 1,
    content: "Sheet",
    summary: "",
    startingClothing: [],
    ...(patch as Record<string, unknown>),
  }));
  mockDownloadCharacterCcv2Export.mockResolvedValue("png");
});

afterEach(() => {
  cleanup();
});

const HARNESS_LOREBOOKS: LorebookSummary[] = [
  { id: "lb_harbor", name: "Harbor Lore", entryCount: 3, scanDepth: 2 },
  { id: "lb_arcane", name: "Arcane Codex", entryCount: 5, scanDepth: 3 },
];

function CreateNewPlaythroughHarness({
  personas,
  castLibrary,
  initialCastIds,
  initialLorebooks = [],
  initialLorebookIds = [],
  onStartFromCardGreeting,
}: {
  personas: PlayerPersona[];
  castLibrary: CharacterTemplate[];
  initialCastIds: string[];
  initialLorebooks?: LorebookSummary[];
  initialLorebookIds?: string[];
  onStartFromCardGreeting: (greeting: CardGreetingOption) => void;
}) {
  const [selectedCastIds, setSelectedCastIds] =
    useState<string[]>(initialCastIds);
  const [lorebookLibrary, setLorebookLibrary] =
    useState<LorebookSummary[]>(initialLorebooks);
  const [selectedLorebookIds, setSelectedLorebookIds] =
    useState<string[]>(initialLorebookIds);
  const [setupForm, setSetupForm] = useState<SetupFormState>({
    ...defaultSetupForm,
    name: "Harbor Run",
  });

  function toggleCastId(id: string) {
    setSelectedCastIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function toggleLorebookId(id: string) {
    setSelectedLorebookIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  return (
    <TooltipProvider>
      <output data-testid="selected-lorebook-ids">
        {JSON.stringify(selectedLorebookIds)}
      </output>
      <output data-testid="selected-cast-ids">
        {JSON.stringify(selectedCastIds)}
      </output>
      <button
        type="button"
        onClick={() => setLorebookLibrary(HARNESS_LOREBOOKS)}
      >
        Load Lorebooks
      </button>
      <button type="button" onClick={() => toggleLorebookId("lb_harbor")}>
        Toggle Harbor Lorebook
      </button>
      <button type="button" onClick={() => toggleCastId("char_kael")}>
        Toggle Kael Cast
      </button>

      <CreateNewPlaythroughView
        open
        onClose={vi.fn()}
        personas={personas}
        selectedPersonaId={personas[0]?.id ?? ""}
        onSelectPersona={vi.fn()}
        castLibrary={castLibrary}
        selectedCastIds={selectedCastIds}
        onToggleCastId={toggleCastId}
        setSelectedCastIds={setSelectedCastIds}
        lorebookLibrary={lorebookLibrary}
        selectedLorebookIds={selectedLorebookIds}
        onToggleLorebookId={toggleLorebookId}
        setSelectedLorebookIds={setSelectedLorebookIds}
        cardSettings={[]}
        setupForm={setupForm}
        onSetupFormChange={setSetupForm}
        generating={false}
        genError={null}
        onGenerate={vi.fn()}
        onCancelGenerate={vi.fn()}
        onStartBlank={vi.fn()}
        onStartFromCardGreeting={onStartFromCardGreeting}
        onBack={vi.fn()}
        onOpenPersonaManager={vi.fn()}
        onOpenLorebookManager={vi.fn()}
      />
    </TooltipProvider>
  );
}

describe("Phase 10A Hardening: Card Interop UI Boundaries", () => {
  it("CharacterEditor locks interop fields on unconverted CCv2 cards, keeps CCv2 export enabled, and omits interop fields from Save payload", async () => {
    // Arrange
    const ccv2Template: CharacterTemplate = {
      id: "char_ccv2_seraphina",
      name: "Seraphina",
      version: 1,
      content: "Original CCv2 sheet",
      summary: "",
      startingClothing: [],
      format: "ccv2",
      creator: "Card Author",
      cardVersion: "2.0",
      personality: "Locked",
      mesExample: "Ex",
      firstMes: "Hi",
      alternateGreetings: ["Alt 1"],
      linkedLorebookIds: ["lb_harbor"],
    };

    render(
      <TooltipProvider>
        <CharacterEditor
          template={ccv2Template}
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

    // Act: switch to "Greetings & Interop" tab and wait for lorebook labels to resolve
    fireEvent.click(
      screen.getByRole("tab", { name: /Greetings & Interop/i }),
    );
    await screen.findByText("Harbor Lore");

    // Assert: interop textareas are locked and edit/link controls are absent
    expect(screen.getByLabelText(/Personality \(CCv2\)/i)).toBeDisabled();
    expect(screen.getByLabelText(/Dialogue Examples/i)).toBeDisabled();
    expect(screen.getByLabelText(/Opening Greeting/i)).toBeDisabled();
    expect(screen.getByLabelText(/Alternate Greeting 1/i)).toBeDisabled();

    expect(
      screen.queryByRole("button", { name: /Add Alternate Greeting/i }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove$/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Unlink Harbor Lore/i }),
    ).toBeNull();
    expect(screen.queryByText(/Link a Lorebook/i)).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: /Link a Lorebook/i }),
    ).toBeNull();

    // Assert: CCv2 export stays enabled on unconverted cards inside Export dropdown
    const exportTrigger = screen.getByRole("button", { name: /^Export$/i });
    expect(exportTrigger).not.toBeDisabled();
    fireEvent.pointerDown(exportTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(exportTrigger);
    expect(
      await screen.findByRole("menuitem", { name: /Export CCv2 \(\.png\)/i }),
    ).not.toHaveAttribute("data-disabled");
    expect(
      screen.getByRole("menuitem", { name: /Export CCv2 \(\.json\)/i }),
    ).not.toHaveAttribute("data-disabled");
    fireEvent.keyDown(document, { key: "Escape" });

    // Act: edit allowed metadata (Card Title) and save
    fireEvent.change(
      screen.getByLabelText(/Card Title \/ Variant/i, { selector: "input" }),
      {
        target: { value: "Seraphina Variant" },
      },
    );
    fireEvent.click(screen.getAllByRole("button", { name: /^Save$/i })[0]);

    // Assert: Save payload contains metadata only and strictly omits interop keys
    await waitFor(() => {
      expect(mockUpdateCharacter).toHaveBeenCalledTimes(1);
    });
    const [calledId, calledPatch] = mockUpdateCharacter.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(calledId).toBe(ccv2Template.id);
    expect(calledPatch).toEqual({
      name: ccv2Template.name,
      title: "Seraphina Variant",
      creator: "Card Author",
      cardVersion: "2.0",
    });
    expect("personality" in calledPatch).toBe(false);
    expect("mesExample" in calledPatch).toBe(false);
    expect("firstMes" in calledPatch).toBe(false);
    expect("alternateGreetings" in calledPatch).toBe(false);
    expect("linkedLorebookIds" in calledPatch).toBe(false);
  });

  it("CharacterEditor clears BL interop fields, strips whitespace alternate greetings, unlinks deleted lorebook IDs, and resets dirty Save state", async () => {
    // Arrange
    const blTemplate: CharacterTemplate = {
      id: "char_bl_aria",
      name: "Aria",
      version: 1,
      content: "Sheet",
      summary: "",
      startingClothing: [],
      personality: "Old trait",
      alternateGreetings: ["Alt 1"],
      linkedLorebookIds: ["lb_deleted_unknown"],
    };

    render(
      <TooltipProvider>
        <CharacterEditor
          template={blTemplate}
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
    });
    expect(screen.getAllByRole("button", { name: /^Save$/i })[0]).toBeDisabled();

    // Act: open interop tab, inspect fallback badge, clear & strip fields
    fireEvent.click(
      screen.getByRole("tab", { name: /Greetings & Interop/i }),
    );
    expect(screen.getByText("lb_deleted_unknown")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Personality \(CCv2\)/i), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/i }));
    fireEvent.click(
      screen.getByRole("button", { name: /Add Alternate Greeting/i }),
    );
    fireEvent.change(screen.getByLabelText(/Alternate Greeting 1/i), {
      target: { value: "   " },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Unlink lb_deleted_unknown/i }),
    );
    expect(screen.queryByText("lb_deleted_unknown")).toBeNull();

    const saveBtn = screen.getAllByRole("button", { name: /^Save$/i })[0];
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    // Assert: cleared/stripped interop fields persisted and dirty Save state resets
    await waitFor(() => {
      expect(mockUpdateCharacter).toHaveBeenCalledWith(
        "char_bl_aria",
        expect.objectContaining({
          personality: "",
          alternateGreetings: [],
          linkedLorebookIds: [],
        }),
      );
    });

    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Save$/i })[0],
      ).toBeDisabled();
    });
  });

  it("CreateNewPlaythroughView waits for async lorebooks, respects manual uncheck across cast changes, resets/clamps greeting selection, and preserves literal dollar tokens in preview", async () => {
    // Arrange
    const personas: PlayerPersona[] = [
      {
        id: "p_1",
        name: "Rowan $& $$ %s",
        description: "Scout",
        bodyType: "average",
        appearance: "Cloak",
        initialClothing: [],
        isDefault: true,
      },
    ];
    const castLibrary: CharacterTemplate[] = [
      {
        id: "char_seraphina",
        name: "Seraphina",
        version: 1,
        content: "Sheet",
        summary: "",
        startingClothing: [],
        linkedLorebookIds: ["lb_harbor", "lb_deleted"],
        firstMes: "{{char}} A0 {{user}}",
        alternateGreetings: ["{{char}} A1 {{user}}"],
      },
      {
        id: "char_kael",
        name: "Kael",
        version: 1,
        content: "Sheet",
        summary: "",
        startingClothing: [],
        linkedLorebookIds: ["lb_arcane"],
        firstMes: "   ",
        alternateGreetings: [
          "",
          "{{char}} K0 for {{user}}.",
          "{{char}} K1 for {{user}}.",
          "{{char}} K2 for {{user}}.",
        ],
      },
    ];
    const onStartFromCardGreeting = vi.fn();

    render(
      <CreateNewPlaythroughHarness
        personas={personas}
        castLibrary={castLibrary}
        initialCastIds={["char_seraphina"]}
        initialLorebooks={[]}
        initialLorebookIds={[]}
        onStartFromCardGreeting={onStartFromCardGreeting}
      />,
    );

    const getSelectedLorebookIds = () =>
      JSON.parse(
        screen.getByTestId("selected-lorebook-ids").textContent ?? "[]",
      ) as string[];
    const getSelectedCastIds = () =>
      JSON.parse(
        screen.getByTestId("selected-cast-ids").textContent ?? "[]",
      ) as string[];

    // 1. Lorebook selection stays empty while lorebookLibrary is empty
    expect(getSelectedLorebookIds()).toEqual([]);

    // 2. Async lorebook arrival auto-links existing lb_harbor (ignoring lb_deleted)
    fireEvent.click(screen.getByRole("button", { name: "Load Lorebooks" }));
    await waitFor(() => {
      expect(getSelectedLorebookIds()).toEqual(["lb_harbor"]);
    });

    // 3. Manual uncheck persists when adding char_kael (links lb_arcane only)
    fireEvent.click(
      screen.getByRole("button", { name: "Toggle Harbor Lorebook" }),
    );
    expect(getSelectedLorebookIds()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Kael Cast" }));
    await waitFor(() => {
      expect(getSelectedLorebookIds()).toEqual(["lb_arcane"]);
    });
    expect(getSelectedCastIds()).toEqual(["char_seraphina", "char_kael"]);

    // 4. Open Setting tab, pick char_kael & greeting "2", verify literal dollar tokens
    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/i }));

    const greetingCastTrigger = screen.getByRole("combobox", {
      name: /Greeting Character/i,
    });
    fireEvent.click(greetingCastTrigger);
    fireEvent.click(await screen.findByRole("option", { name: /Kael/i }));

    const greetingIndexTrigger = screen.getByRole("combobox", {
      name: /Card Greeting/i,
    });
    fireEvent.click(greetingIndexTrigger);
    expect(await screen.findAllByRole("option")).toHaveLength(3);

    fireEvent.click(
      screen.getByRole("option", { name: /Alternate 3/i }),
    );
    expect(greetingIndexTrigger).toHaveTextContent(/Alternate 3/i);
    expect(
      screen.getByText("Kael K2 for Rowan $& $$ %s."),
    ).toBeInTheDocument();

    // 5. Switching Greeting Character resets Card Greeting index to "0"
    fireEvent.click(greetingCastTrigger);
    fireEvent.click(await screen.findByRole("option", { name: /Seraphina/i }));
    expect(
      screen.getByRole("combobox", { name: /Card Greeting/i }),
    ).toHaveTextContent(/Greeting 1/i);

    // 6. Select char_kael index "2", then remove char_kael -> falls back & clamps to 1
    fireEvent.click(greetingCastTrigger);
    fireEvent.click(await screen.findByRole("option", { name: /Kael/i }));
    fireEvent.click(screen.getByRole("combobox", { name: /Card Greeting/i }));
    fireEvent.click(
      await screen.findByRole("option", { name: /Alternate 3/i }),
    );
    expect(
      screen.getByRole("combobox", { name: /Card Greeting/i }),
    ).toHaveTextContent(/Alternate 3/i);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Kael Cast" }));
    await waitFor(() => {
      expect(getSelectedCastIds()).toEqual(["char_seraphina"]);
      expect(
        screen.queryByRole("combobox", { name: /Greeting Character/i }),
      ).toBeNull();
      expect(
        screen.getByRole("combobox", { name: /Card Greeting/i }),
      ).toHaveTextContent(/Alternate 2/i);
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Start from Card Greeting/i }),
    );
    expect(onStartFromCardGreeting).toHaveBeenCalledTimes(1);
    expect(onStartFromCardGreeting).toHaveBeenCalledWith({
      source: "character",
      characterTemplateId: "char_seraphina",
      greetingIndex: 1,
    });

    // 7. Uncheck lb_arcane via UI badge button, re-add char_kael -> lb_arcane re-links while lb_harbor stays unchecked
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Arcane Codex/i }),
    );
    await waitFor(() => {
      expect(getSelectedLorebookIds()).toEqual([]);
    });

    fireEvent.click(screen.getByRole("button", { name: "Toggle Kael Cast" }));
    await waitFor(() => {
      expect(getSelectedLorebookIds()).toEqual(["lb_arcane"]);
    });
    expect(getSelectedCastIds()).toEqual(["char_seraphina", "char_kael"]);
  });
});
