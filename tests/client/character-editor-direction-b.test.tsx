import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import type { CharacterTemplate, LorebookSummary } from "../../src/schemas";

const mockUpdateCharacter = vi.fn();
const mockCreateCharacter = vi.fn();
const mockDownloadCharacterExport = vi.fn();
const mockDownloadCharacterCcv2Export = vi.fn();
const mockListLorebooks = vi.fn<() => Promise<LorebookSummary[]>>();
const mockGetBrainstormSession = vi.fn();
const mockSaveBrainstormSession = vi.fn();
const mockClearBrainstormSession = vi.fn();
const mockGetBrainstormSettings = vi.fn();
const mockSetBrainstormSettings = vi.fn();

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    updateCharacter: (...args: unknown[]) => mockUpdateCharacter(...args),
    createCharacter: (...args: unknown[]) => mockCreateCharacter(...args),
    downloadCharacterExport: (...args: unknown[]) =>
      mockDownloadCharacterExport(...args),
    downloadCharacterCcv2Export: (...args: unknown[]) =>
      mockDownloadCharacterCcv2Export(...args),
    listLorebooks: () => mockListLorebooks(),
    getBrainstormSession: (...args: unknown[]) =>
      mockGetBrainstormSession(...args),
    saveBrainstormSession: (...args: unknown[]) =>
      mockSaveBrainstormSession(...args),
    clearBrainstormSession: (...args: unknown[]) =>
      mockClearBrainstormSession(...args),
    getBrainstormSettings: () => mockGetBrainstormSettings(),
    setBrainstormSettings: (...args: unknown[]) =>
      mockSetBrainstormSettings(...args),
    listProviderConnections: vi.fn(async () => ({
      activeTextProviderId: "txt_1",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    })),
  };
});

import {
  CharacterEditor,
  blankCharacterForm,
  characterFormToUpdate,
  templateToCharacterForm,
} from "../../src/client/components/library/editor/character";

function openExportMenu() {
  const trigger = screen.getByRole("button", { name: /^Export$/i });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(trigger);
  return trigger;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListLorebooks.mockResolvedValue([
    { id: "lb_harbor", name: "Harbor Lore", entryCount: 4, scanDepth: 2 },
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
  mockDownloadCharacterExport.mockResolvedValue("webp");
  mockDownloadCharacterCcv2Export.mockResolvedValue("png");
  mockGetBrainstormSession.mockResolvedValue(null);
  mockSaveBrainstormSession.mockResolvedValue({ messages: [] });
  mockClearBrainstormSession.mockResolvedValue(undefined);
  mockGetBrainstormSettings.mockResolvedValue({
    includeOriginalCard: false,
    textProviderId: null,
    allowNewSections: true,
    confirmReset: true,
  });
  mockSetBrainstormSettings.mockImplementation(
    async (patch: Record<string, unknown>) => ({
      includeOriginalCard: false,
      textProviderId: null,
      allowNewSections: true,
      confirmReset: true,
      ...patch,
    }),
  );
});

afterEach(() => {
  cleanup();
});

describe("CharacterEditor Direction B — Unified Tabbed Studio, Auto-Shrink & Blank Template Pill", () => {
  it("preserves public helper exports and renders single sticky header + pinned identity + peer tabs without duplicate bottom Save/Cancel", async () => {
    expect(typeof blankCharacterForm).toBe("function");
    expect(typeof templateToCharacterForm).toBe("function");
    expect(typeof characterFormToUpdate).toBe("function");

    const template: CharacterTemplate = {
      id: "char_aria",
      name: "Aria %s %n 100%",
      title: "",
      version: 1,
      content: "[Species]: Elf\n[Gender]: Female\n\n[Body]\n- Height: 5'6\"",
      summary: "",
      startingClothing: [],
      creator: "Maker",
      cardVersion: "1.2",
      creatorNotes: "Notes %s %n 100%",
      tags: ["species:elf"],
      personality: "Curious",
      firstMes: "Hello {{user}}",
      alternateGreetings: [],
      linkedLorebookIds: ["lb_harbor"],
    };

    const onRequestDelete = vi.fn();

    render(
      <TooltipProvider>
        <CharacterEditor
          template={template}
          allLibraryTags={["species:elf"]}
          taxonomyConfig={null}
          presetOptions={[]}
          targetFormatId={null}
          onTargetFormatChange={vi.fn()}
          targetFormat={DEFAULT_CHARACTER_FORMAT}
          convertLoading={false}
          onRequestConvert={vi.fn()}
          onRequestReformat={vi.fn()}
          onRequestDelete={onRequestDelete}
          onTemplateUpdated={vi.fn()}
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Only ONE Save button (no duplicate bottom bar) and no standalone bottom Cancel button
    expect(screen.getAllByRole("button", { name: /^Save$/i })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Cancel$/i })).toBeNull();

    // Pinned Identity Strip present with Copy Name shortcut
    expect(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Copy Name/i }),
    ).toBeInTheDocument();

    // Single peer Tabs bar: Sheet, Greetings & Interop (with count badge), Meta & Art (no Original Diff on non-converted card)
    expect(screen.getByRole("tab", { name: /^Sheet/i })).toBeInTheDocument();
    const interopTab = screen.getByRole("tab", {
      name: /Greetings & Interop/i,
    });
    expect(interopTab).toBeInTheDocument();
    expect(interopTab).toHaveTextContent("3"); // personality + firstMes + 1 linked lorebook
    expect(screen.getByRole("tab", { name: /Meta & Art/i })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Original Diff/i })).toBeNull();

    // Unified Export dropdown triggers both Native and CCv2 exports
    openExportMenu();
    const webpItem = await screen.findByRole("menuitem", {
      name: /WebP \(\.webp\)/i,
    });
    fireEvent.click(webpItem);
    await waitFor(() => {
      expect(mockDownloadCharacterExport).toHaveBeenCalledWith(
        "char_aria",
        expect.any(String),
        expect.objectContaining({ format: "webp" }),
      );
    });

    openExportMenu();
    const ccv2PngItem = await screen.findByRole("menuitem", {
      name: /CCv2 \(\.png\)/i,
    });
    fireEvent.click(ccv2PngItem);
    await waitFor(() => {
      expect(mockDownloadCharacterCcv2Export).toHaveBeenCalledWith(
        "char_aria",
        expect.any(String),
        expect.objectContaining({ format: "png" }),
      );
    });

    // Switch to Meta & Art -> Identity strip stays visible, Creator/Card Version & Danger Delete live here
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    expect(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Creator \/ Author/i)).toHaveValue("Maker");
    expect(screen.getByLabelText(/Card Version/i)).toHaveValue("1.2");

    fireEvent.change(screen.getByLabelText(/Card Version/i), {
      target: { value: "2.0" },
    });
    // Per-tab dirty dot appears on Meta & Art
    expect(screen.getByTestId("tab-dirty-dot-meta")).toBeInTheDocument();
    expect(screen.queryByTestId("tab-dirty-dot-sheet")).toBeNull();

    // Delete button calls onRequestDelete
    fireEvent.click(screen.getByRole("button", { name: /Delete/i }));
    expect(onRequestDelete).toHaveBeenCalledWith(
      "char_aria",
      expect.any(String),
    );
  });

  it("shows '+ Insert format template' pill on blank card and inserts active targetFormat headers", () => {
    render(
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
          onSaved={vi.fn(async () => {})}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );

    const insertBtn = screen.getByRole("button", {
      name: /\+ Insert format template/i,
    });
    fireEvent.click(insertBtn);

    const contentBox = screen.getByLabelText(
      /Content \(full character sheet\)/i,
    ) as HTMLTextAreaElement;
    expect(contentBox.value).toContain("[Species]");
    expect(contentBox.value).toContain("[Body]");
    expect(contentBox.value).toContain("[Personality]");

    // Pill hides once content is non-empty
    expect(
      screen.queryByRole("button", { name: /\+ Insert format template/i }),
    ).toBeNull();
  });

  it("shows Original Diff tab on converted cards with 2-way toggle and stacks cleanly when AI Brainstorm is open", () => {
    const converted: CharacterTemplate = {
      id: "char_conv",
      name: "Lyra",
      version: 1,
      content: "[Species]: Human\n\n[Body]\n- Tall",
      ccv2Content: "Original CCv2 description",
      ccv2CreatorNotes: "Original notes",
      ccv2Tags: ["orig:tag"],
      tags: ["new:tag"],
      summary: "",
      startingClothing: [],
    };

    render(
      <TooltipProvider>
        <CharacterEditor
          template={converted}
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

    const diffTab = screen.getByRole("tab", { name: /Original Diff/i });
    fireEvent.click(diffTab);

    // Side-by-side Diff is active by default
    expect(
      screen.getByRole("tab", { name: /Side-by-side Diff/i }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Original CCv2")).toBeInTheDocument();

    // Open AI Brainstorm alongside Side-by-side Diff -> layout stacks cleanly
    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    const workspace = screen.getByTestId("character-editor-workspace");
    expect(workspace).toHaveAttribute("data-stacked-layout", "true");

    // Toggle to Original Only -> shows read-only original fields and unstacks aside
    fireEvent.click(screen.getByRole("tab", { name: /Original Only/i }));
    expect(screen.getByLabelText(/Original CCv2 Content/i)).toHaveValue(
      "Original CCv2 description",
    );
    expect(workspace).toHaveAttribute("data-stacked-layout", "false");
  });

  it("shows inactive-tab feedback when AI Brainstorm applies a section while viewing another tab", async () => {
    mockGetBrainstormSession.mockResolvedValue({
      v: 1,
      updatedAt: new Date().toISOString(),
      messages: [
        { id: "m1", role: "user", content: "Improve personality" },
        {
          id: "m2",
          role: "assistant",
          content: "Here is a sharper Personality section.",
          proposedChanges: {
            sections: [
              { header: "Personality", body: "- Sharp, decisive, fiercely loyal." },
            ],
          },
        },
      ],
    });

    const template: CharacterTemplate = {
      id: "char_ai",
      name: "Kael",
      version: 1,
      content: "[Personality]\n- Calm",
      summary: "",
      startingClothing: [],
    };

    render(
      <TooltipProvider>
        <CharacterEditor
          template={template}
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

    // Open AI Assistant and switch away from Sheet to Greetings & Interop
    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    await screen.findByText(/Here is a sharper Personality section/i);

    fireEvent.click(screen.getByRole("tab", { name: /Greetings & Interop/i }));

    // Apply the proposed Personality section from the brainstorm panel
    const applyBtn = screen.getByRole("button", {
      name: /Apply \[Personality\]/i,
    });
    fireEvent.click(applyBtn);

    // Brief non-blocking notice appears telling user Sheet was updated
    const statusNotice = await screen.findByRole("status");
    expect(statusNotice).toHaveTextContent(/Updated \[Personality\] on Sheet/i);
  });
});

describe("Brainstorm Reset ConfirmModal & BrainstormSettingsModal sync", () => {
  const savedTemplate: CharacterTemplate = {
    id: "char_reset",
    name: "Mina",
    version: 1,
    content: "[Species]: Human",
    summary: "",
    startingClothing: [],
  };

  const sessionWithMessages = {
    v: 1,
    updatedAt: new Date().toISOString(),
    messages: [
      { id: "u1", role: "user", content: "Hello" },
      { id: "a1", role: "assistant", content: "Hi there!" },
    ],
  };

  it("opens danger ConfirmModal with Cancel focused, NEVER persists 'Never ask again' on Cancel/Escape, and persists only on Delete Session", async () => {
    mockGetBrainstormSession.mockResolvedValue(sessionWithMessages);

    render(
      <TooltipProvider>
        <CharacterEditor
          template={savedTemplate}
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
    await screen.findByText("Hi there!");

    // Click Reset -> opens ConfirmModal with Cancel focused and "Never ask again" unchecked
    fireEvent.click(
      screen.getByRole("button", { name: /Clear chat session/i }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/permanently/i);
    expect(dialog).toHaveTextContent(/character sheet edits/i);
    const cancelBtn = within(dialog).getByRole("button", { name: /^Cancel$/i });
    expect(document.activeElement).toBe(cancelBtn);

    const neverAskBox = within(dialog).getByLabelText(
      /Never ask again/i,
    ) as HTMLInputElement;
    expect(neverAskBox.checked).toBe(false);

    // Check "Never ask again" and click Cancel -> MUST NOT persist or clear
    fireEvent.click(neverAskBox);
    expect(neverAskBox.checked).toBe(true);
    fireEvent.click(cancelBtn);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockSetBrainstormSettings).not.toHaveBeenCalled();
    expect(mockClearBrainstormSession).not.toHaveBeenCalled();
    expect(screen.getByText("Hi there!")).toBeInTheDocument();

    // Re-open Reset modal -> checkbox must be unchecked again; press Escape -> MUST NOT persist
    fireEvent.click(
      screen.getByRole("button", { name: /Clear chat session/i }),
    );
    const dialog2 = await screen.findByRole("dialog");
    const neverAskBox2 = within(dialog2).getByLabelText(
      /Never ask again/i,
    ) as HTMLInputElement;
    expect(neverAskBox2.checked).toBe(false);
    fireEvent.click(neverAskBox2);
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockSetBrainstormSettings).not.toHaveBeenCalled();
    expect(mockClearBrainstormSession).not.toHaveBeenCalled();

    // Re-open, check "Never ask again", and click Delete Session -> persists confirmReset: false AND clears
    fireEvent.click(
      screen.getByRole("button", { name: /Clear chat session/i }),
    );
    const dialog3 = await screen.findByRole("dialog");
    fireEvent.click(within(dialog3).getByLabelText(/Never ask again/i));
    fireEvent.click(
      within(dialog3).getByRole("button", { name: /Delete Session/i }),
    );

    await waitFor(() => {
      expect(mockSetBrainstormSettings).toHaveBeenCalledWith({
        confirmReset: false,
      });
      expect(mockClearBrainstormSession).toHaveBeenCalledWith("char_reset");
    });
    expect(screen.queryByText("Hi there!")).toBeNull();
  });

  it("clears immediately when confirmReset is false and syncs bidirectionally in BrainstormSettingsModal", async () => {
    mockGetBrainstormSettings.mockResolvedValue({
      includeOriginalCard: false,
      textProviderId: null,
      allowNewSections: true,
      confirmReset: false,
    });
    mockGetBrainstormSession.mockResolvedValue(sessionWithMessages);

    render(
      <TooltipProvider>
        <CharacterEditor
          template={savedTemplate}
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
    await screen.findByText("Hi there!");

    // Open BrainstormSettingsModal -> subtitle updated & checkbox reflects confirmReset=false
    fireEvent.click(
      screen.getByRole("button", { name: /AI Brainstorm Assistant settings/i }),
    );
    expect(
      await screen.findByText(/Preferences are remembered as you change them/i),
    ).toBeInTheDocument();
    const askCheckbox = screen.getByLabelText(
      /Ask before clearing brainstorm chat/i,
    ) as HTMLInputElement;
    expect(askCheckbox.checked).toBe(false);

    // Toggle back to true -> calls setBrainstormSettings({ confirmReset: true })
    fireEvent.click(askCheckbox);
    await waitFor(() => {
      expect(mockSetBrainstormSettings).toHaveBeenCalledWith({
        confirmReset: true,
      });
    });

    // Toggle back to false and close settings modal
    fireEvent.click(askCheckbox);
    await waitFor(() => {
      expect(mockSetBrainstormSettings).toHaveBeenCalledWith({
        confirmReset: false,
      });
    });
    fireEvent.click(screen.getByRole("button", { name: /^Done$/i }));

    // With confirmReset=false, Reset clears immediately with no ConfirmModal
    fireEvent.click(
      screen.getByRole("button", { name: /Clear chat session/i }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(mockClearBrainstormSession).toHaveBeenCalledWith("char_reset");
    });
  });
});
