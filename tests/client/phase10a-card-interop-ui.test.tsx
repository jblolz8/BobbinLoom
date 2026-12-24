import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CharacterTemplate, LorebookSummary } from "../../src/schemas";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import {
  importCharacter,
  type ImportCharacterResult,
} from "../../src/client/api/characters";
import {
  notifyLorebooksUpdated,
  onLorebooksUpdated,
} from "../../src/client/api/lorebooks";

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
    getTagTaxonomy: vi.fn(async () => ({ customCategories: [], tagOverrides: {} })),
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

import { CharacterEditor } from "../../src/client/components/library/editor/character/CharacterEditor";
import {
  CreateNewPlaythroughView,
  defaultSetupForm,
  type SetupFormState,
} from "../../src/client/components/views/CreateNewPlaythroughView/CreateNewPlaythroughView";

const ORIGINAL_FETCH = globalThis.fetch;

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
  globalThis.fetch = ORIGINAL_FETCH;
});

describe("Phase 10A: Card Interop UI & Client Integration", () => {
  it("CharacterEditor renders Card Interop & Greetings (empty, populated, adversarial), edits & saves fields, and triggers CCv2 export", async () => {
    const baseTemplate: CharacterTemplate = {
      id: "char_aria",
      name: "Aria %s %n 100%",
      version: 1,
      content: "[Species]: Elf\n\n[Personality]\nCurious",
      summary: "",
      startingClothing: [],
      personality: "Curious %s %n 100%",
      mesExample: "<START>\n{{char}}: Hello {{user}}!",
      firstMes: "Greetings {{user}} — 100% ready.",
      alternateGreetings: ["Alternate 1 {{char}}"],
      linkedLorebookIds: ["lb_harbor"],
    };

    const onSaved = vi.fn(async () => {});
    // Render-pass smoke test on empty (new character) state first
    const { unmount: unmountEmpty } = render(
      <TooltipProvider>
        <CharacterEditor
          template={null}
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
          onSaved={onSaved}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(
      screen.getByRole("tab", { name: /Greetings & Interop/i }),
    ).toBeInTheDocument();
    unmountEmpty();

    render(
      <TooltipProvider>
        <CharacterEditor
          template={baseTemplate}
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
          onSaved={onSaved}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Open "Greetings & Interop" tab
    const interopTab = screen.getByRole("tab", {
      name: /Greetings & Interop/i,
    });
    fireEvent.click(interopTab);

    // Verify populated values appear
    const personalityInput = screen.getByLabelText(
      /Personality \(CCv2\)/i,
    ) as HTMLTextAreaElement;
    expect(personalityInput.value).toBe("Curious %s %n 100%");

    const mesExampleInput = screen.getByLabelText(
      /Dialogue Examples/i,
    ) as HTMLTextAreaElement;
    expect(mesExampleInput.value).toBe("<START>\n{{char}}: Hello {{user}}!");

    const firstMesInput = screen.getByLabelText(
      /Opening Greeting/i,
    ) as HTMLTextAreaElement;
    expect(firstMesInput.value).toBe("Greetings {{user}} — 100% ready.");

    // Edit personality & add an alternate greeting
    fireEvent.change(personalityInput, {
      target: { value: "Bold and observant" },
    });
    fireEvent.change(firstMesInput, {
      target: { value: "Welcome aboard, {{user}}!" },
    });

    const addAltBtn = screen.getByRole("button", {
      name: /Add Alternate Greeting/i,
    });
    fireEvent.click(addAltBtn);

    const altInputs = screen.getAllByLabelText(
      /Alternate Greeting \d+/i,
    ) as HTMLTextAreaElement[];
    expect(altInputs).toHaveLength(2);
    fireEvent.change(altInputs[1], {
      target: { value: "Second alternate scene." },
    });

    // Save changes
    const saveButtons = screen.getAllByRole("button", { name: /^Save$/i });
    fireEvent.click(saveButtons[0]);

    await waitFor(() => {
      expect(mockUpdateCharacter).toHaveBeenCalledWith(
        "char_aria",
        expect.objectContaining({
          personality: "Bold and observant",
          firstMes: "Welcome aboard, {{user}}!",
          alternateGreetings: [
            "Alternate 1 {{char}}",
            "Second alternate scene.",
          ],
          linkedLorebookIds: ["lb_harbor"],
        }),
      );
    });

    // Trigger CCv2 export (.png and .json) via unified Export dropdown menu
    const exportTrigger = screen.getByRole("button", { name: /^Export$/i });
    fireEvent.pointerDown(exportTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(exportTrigger);
    const exportPngItem = await screen.findByRole("menuitem", {
      name: /Export CCv2 \(\.png\)/i,
    });
    fireEvent.click(exportPngItem);
    await waitFor(() => {
      expect(mockDownloadCharacterCcv2Export).toHaveBeenCalledWith(
        "char_aria",
        expect.any(String),
        expect.objectContaining({ format: "png" }),
      );
    });

    fireEvent.pointerDown(exportTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(exportTrigger);
    const exportJsonItem = await screen.findByRole("menuitem", {
      name: /Export CCv2 \(\.json\)/i,
    });
    fireEvent.click(exportJsonItem);
    await waitFor(() => {
      expect(mockDownloadCharacterCcv2Export).toHaveBeenCalledWith(
        "char_aria",
        expect.any(String),
        expect.objectContaining({ format: "json" }),
      );
    });
  });

  it("CreateNewPlaythroughView auto-selects linked lorebooks and offers Start from Card Greeting picker", async () => {
    const lorebookLibrary: LorebookSummary[] = [
      { id: "lb_harbor", name: "Harbor Lore", entryCount: 3, scanDepth: 2 },
      { id: "lb_other", name: "Other Lore", entryCount: 1, scanDepth: 2 },
    ];
    const castLibrary: CharacterTemplate[] = [
      {
        id: "char_seraphina",
        name: "Seraphina",
        version: 1,
        content: "Sheet",
        summary: "",
        startingClothing: [],
        firstMes: "Greeting one for {{user}}.",
        alternateGreetings: ["Greeting two for {{user}}."],
        linkedLorebookIds: ["lb_harbor"],
      },
    ];

    const setSelectedLorebookIds = vi.fn();
    const onStartFromCardGreeting = vi.fn();
    const setupForm: SetupFormState = { ...defaultSetupForm, name: "Harbor Run" };

    const { rerender } = render(
      <TooltipProvider>
        <CreateNewPlaythroughView
          open
          onClose={vi.fn()}
          personas={[
            {
              id: "p_1",
              name: "Rowan",
              description: "Scout",
              bodyType: "average",
              appearance: "Cloak",
              initialClothing: [],
              isDefault: true,
            },
          ]}
          selectedPersonaId="p_1"
          onSelectPersona={vi.fn()}
          castLibrary={castLibrary}
          selectedCastIds={[]}
          onToggleCastId={vi.fn()}
          lorebookLibrary={lorebookLibrary}
          selectedLorebookIds={[]}
          onToggleLorebookId={vi.fn()}
          setSelectedLorebookIds={setSelectedLorebookIds}
          cardSettings={[]}
          setupForm={setupForm}
          onSetupFormChange={vi.fn()}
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
      </TooltipProvider>,
    );

    // Select Seraphina -> auto-selects linked lb_harbor
    rerender(
      <TooltipProvider>
        <CreateNewPlaythroughView
          open
          onClose={vi.fn()}
          personas={[
            {
              id: "p_1",
              name: "Rowan",
              description: "Scout",
              bodyType: "average",
              appearance: "Cloak",
              initialClothing: [],
              isDefault: true,
            },
          ]}
          selectedPersonaId="p_1"
          onSelectPersona={vi.fn()}
          castLibrary={castLibrary}
          selectedCastIds={["char_seraphina"]}
          onToggleCastId={vi.fn()}
          lorebookLibrary={lorebookLibrary}
          selectedLorebookIds={[]}
          onToggleLorebookId={vi.fn()}
          setSelectedLorebookIds={setSelectedLorebookIds}
          cardSettings={[]}
          setupForm={setupForm}
          onSetupFormChange={vi.fn()}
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
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(setSelectedLorebookIds).toHaveBeenCalledWith(["lb_harbor"]);
    });

    // Switch to Step 4: Setting
    const settingTab = screen.getByRole("tab", { name: /4\. Setting/i });
    fireEvent.click(settingTab);

    // Pick Alternate Greeting 2 and click "Start from Card Greeting"
    const greetingSelect = screen.getByRole("combobox", {
      name: /Card Greeting/i,
    });
    fireEvent.click(greetingSelect);
    fireEvent.click(
      await screen.findByRole("option", { name: /Alternate 2/i }),
    );

    const startGreetingBtn = screen.getByRole("button", {
      name: /Start from Card Greeting/i,
    });
    fireEvent.click(startGreetingBtn);

    expect(onStartFromCardGreeting).toHaveBeenCalledWith({
      source: "character",
      characterTemplateId: "char_seraphina",
      greetingIndex: 1,
    });
  });

  it("importCharacter notifies lorebook subscribers when a bundled character_book is auto-imported", async () => {
    const listener = vi.fn();
    const unsubscribe = onLorebooksUpdated(listener);

    const payload: ImportCharacterResult = {
      record: {
        id: "char_1",
        name: "Nadia",
        version: 1,
        content: "Desc",
        summary: "",
        startingClothing: [],
        linkedLorebookIds: ["nadia-lorebook"],
      },
      created: true,
      importedLorebook: {
        id: "nadia-lorebook",
        name: "Nadia Lorebook",
        entryCount: 2,
      },
    };
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 201,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    })) as unknown as typeof fetch;

    try {
      const res = await importCharacter("nadia.png", "AAAA");
      expect(res.importedLorebook?.id).toBe("nadia-lorebook");
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("CreateNewPlaythroughView still auto-links lorebooks when castLibrary arrives after selectedCastIds, and CharacterEditor syncs external interop updates + lorebook refreshes", async () => {
    const lorebookLibrary: LorebookSummary[] = [
      { id: "lb_harbor", name: "Harbor Lore", entryCount: 3, scanDepth: 2 },
    ];
    const delayedCast: CharacterTemplate[] = [
      {
        id: "char_delayed",
        name: "Delayed",
        version: 1,
        content: "Sheet",
        summary: "",
        startingClothing: [],
        linkedLorebookIds: ["lb_harbor"],
      },
    ];
    const setSelectedLorebookIds = vi.fn();
    const setupForm: SetupFormState = { ...defaultSetupForm, name: "Race Run" };

    // 1) selectedCastIds arrives BEFORE castLibrary finishes loading
    const { rerender: rerenderSetup, unmount: unmountSetup } = render(
      <TooltipProvider>
        <CreateNewPlaythroughView
          open
          onClose={vi.fn()}
          personas={[]}
          selectedPersonaId=""
          onSelectPersona={vi.fn()}
          castLibrary={[]}
          selectedCastIds={["char_delayed"]}
          onToggleCastId={vi.fn()}
          lorebookLibrary={lorebookLibrary}
          selectedLorebookIds={[]}
          onToggleLorebookId={vi.fn()}
          setSelectedLorebookIds={setSelectedLorebookIds}
          cardSettings={[]}
          setupForm={setupForm}
          onSetupFormChange={vi.fn()}
          generating={false}
          genError={null}
          onGenerate={vi.fn()}
          onCancelGenerate={vi.fn()}
          onStartBlank={vi.fn()}
          onBack={vi.fn()}
          onOpenPersonaManager={vi.fn()}
          onOpenLorebookManager={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(setSelectedLorebookIds).not.toHaveBeenCalled();

    // Now castLibrary arrives -> must still auto-link lb_harbor (no premature lock!)
    rerenderSetup(
      <TooltipProvider>
        <CreateNewPlaythroughView
          open
          onClose={vi.fn()}
          personas={[]}
          selectedPersonaId=""
          onSelectPersona={vi.fn()}
          castLibrary={delayedCast}
          selectedCastIds={["char_delayed"]}
          onToggleCastId={vi.fn()}
          lorebookLibrary={lorebookLibrary}
          selectedLorebookIds={[]}
          onToggleLorebookId={vi.fn()}
          setSelectedLorebookIds={setSelectedLorebookIds}
          cardSettings={[]}
          setupForm={setupForm}
          onSetupFormChange={vi.fn()}
          generating={false}
          genError={null}
          onGenerate={vi.fn()}
          onCancelGenerate={vi.fn()}
          onStartBlank={vi.fn()}
          onBack={vi.fn()}
          onOpenPersonaManager={vi.fn()}
          onOpenLorebookManager={vi.fn()}
        />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(setSelectedLorebookIds).toHaveBeenCalledWith(["lb_harbor"]);
    });
    unmountSetup();

    // 2) CharacterEditor syncs external interop updates on same id/version/content AND refreshes lorebooks on notifyLorebooksUpdated
    const tplInitial: CharacterTemplate = {
      id: "char_sync",
      name: "SyncChar",
      version: 1,
      content: "Unchanged content",
      summary: "",
      startingClothing: [],
      personality: "Initial personality",
      linkedLorebookIds: ["lb_harbor"],
    };
    const { rerender: rerenderEditor } = render(
      <TooltipProvider>
        <CharacterEditor
          template={tplInitial}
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

    fireEvent.click(
      screen.getByRole("tab", { name: /Greetings & Interop/i }),
    );
    expect(
      (screen.getByLabelText(/Personality \(CCv2\)/i) as HTMLTextAreaElement)
        .value,
    ).toBe("Initial personality");

    const tplUpdated: CharacterTemplate = {
      ...tplInitial,
      personality: "Externally updated personality",
      linkedLorebookIds: ["lb_harbor", "lb_magic"],
    };
    rerenderEditor(
      <TooltipProvider>
        <CharacterEditor
          template={tplUpdated}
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
      expect(
        (screen.getByLabelText(/Personality \(CCv2\)/i) as HTMLTextAreaElement)
          .value,
      ).toBe("Externally updated personality");
    });

    // Notify lorebooks updated -> CharacterEditor re-fetches listLorebooks()
    const callsBefore = mockListLorebooks.mock.calls.length;
    notifyLorebooksUpdated();
    await waitFor(() => {
      expect(mockListLorebooks.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });
});
