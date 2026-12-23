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
  buildTemplateSyncSignature,
  characterFormToUpdate,
  getCharacterDirtyFlags,
  reconcileExternalTemplateForm,
  templateToCharacterForm,
  type CharacterDirtyFlags,
  type CharacterForm,
} from "../../src/client/components/library/editor/character";

type DirtyBucket = Exclude<keyof CharacterDirtyFlags, "isFormDirty">;

function createBaseForm(): CharacterForm {
  return {
    name: "Aria",
    title: "Aria — Ranger",
    creator: "Orig",
    cardVersion: "1.0",
    creatorNotes: "Initial notes",
    tags: ["species:elf", "rating:sfw"],
    content: "Server v1",
    personality: "Sharp and calm",
    mesExample: "<START>\nAria: Watch the treeline.",
    firstMes: "Greetings, traveler.",
    alternateGreetings: ["Welcome to camp.", "Stay quiet."],
    linkedLorebookIds: ["lb_harbor", "lb_forest"],
  };
}

function cloneForm(form: CharacterForm): CharacterForm {
  return {
    ...form,
    tags: [...form.tags],
    alternateGreetings: [...form.alternateGreetings],
    linkedLorebookIds: [...form.linkedLorebookIds],
  };
}

function stringArraysEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectedFlags(bucket: DirtyBucket): CharacterDirtyFlags {
  return {
    identityDirty: bucket === "identityDirty",
    sheetDirty: bucket === "sheetDirty",
    interopDirty: bucket === "interopDirty",
    metaDirty: bucket === "metaDirty",
    isFormDirty: true,
  };
}

function renderEditor(template: CharacterTemplate) {
  return (
    <TooltipProvider>
      <CharacterEditor
        template={template}
        allLibraryTags={["species:elf", "species:orc"]}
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
    </TooltipProvider>
  );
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

describe("CharacterEditor form reconciliation and dirty flags", () => {
  it("maps all 12 fields to exact dirty buckets, respects array value/order equality, and collapses duplicate case-insensitive title", () => {
    // Arrange — cloned-reference equal arrays must remain clean
    const initial = createBaseForm();
    const cloned = cloneForm(initial);
    expect(cloned.tags).not.toBe(initial.tags);
    expect(cloned.alternateGreetings).not.toBe(initial.alternateGreetings);
    expect(cloned.linkedLorebookIds).not.toBe(initial.linkedLorebookIds);

    // Act & Assert — clean cloned baseline
    expect(getCharacterDirtyFlags(cloned, initial)).toEqual({
      identityDirty: false,
      sheetDirty: false,
      interopDirty: false,
      metaDirty: false,
      isFormDirty: false,
    });

    // Act & Assert — exact bucket mapping for every single CharacterForm field
    const fieldMutations: Array<{
      field: keyof CharacterForm;
      bucket: DirtyBucket;
      mutate: (base: CharacterForm) => CharacterForm;
    }> = [
      {
        field: "name",
        bucket: "identityDirty",
        mutate: (b) => ({ ...b, name: "Aria Renamed" }),
      },
      {
        field: "title",
        bucket: "identityDirty",
        mutate: (b) => ({ ...b, title: "Aria — Scout" }),
      },
      {
        field: "creatorNotes",
        bucket: "sheetDirty",
        mutate: (b) => ({ ...b, creatorNotes: "" }),
      },
      {
        field: "content",
        bucket: "sheetDirty",
        mutate: (b) => ({ ...b, content: "Local draft" }),
      },
      {
        field: "tags",
        bucket: "sheetDirty",
        mutate: (b) => ({ ...b, tags: [...b.tags, "mood:tense"] }),
      },
      {
        field: "personality",
        bucket: "interopDirty",
        mutate: (b) => ({ ...b, personality: "Wary" }),
      },
      {
        field: "mesExample",
        bucket: "interopDirty",
        mutate: (b) => ({ ...b, mesExample: "" }),
      },
      {
        field: "firstMes",
        bucket: "interopDirty",
        mutate: (b) => ({ ...b, firstMes: "Hello there." }),
      },
      {
        field: "alternateGreetings",
        bucket: "interopDirty",
        mutate: (b) => ({ ...b, alternateGreetings: ["Only one"] }),
      },
      {
        field: "linkedLorebookIds",
        bucket: "interopDirty",
        mutate: (b) => ({ ...b, linkedLorebookIds: ["lb_harbor"] }),
      },
      {
        field: "creator",
        bucket: "metaDirty",
        mutate: (b) => ({ ...b, creator: "New Author" }),
      },
      {
        field: "cardVersion",
        bucket: "metaDirty",
        mutate: (b) => ({ ...b, cardVersion: "2.0" }),
      },
    ];

    for (const { field, bucket, mutate } of fieldMutations) {
      const next = mutate(cloneForm(initial));
      expect(getCharacterDirtyFlags(next, initial), `field: ${field}`).toEqual(
        expectedFlags(bucket),
      );
    }

    // Act & Assert — array positional sensitivity and trailing blanks
    const arrayBase: CharacterForm = {
      ...blankCharacterForm(),
      tags: ["a", "b"],
      alternateGreetings: ["a", "b"],
      linkedLorebookIds: ["a", "b"],
    };

    expect(
      getCharacterDirtyFlags({ ...arrayBase, tags: ["b", "a"] }, arrayBase),
    ).toEqual(expectedFlags("sheetDirty"));
    expect(
      getCharacterDirtyFlags(
        { ...arrayBase, tags: ["a", ""] },
        { ...arrayBase, tags: ["a"] },
      ),
    ).toEqual(expectedFlags("sheetDirty"));

    expect(
      getCharacterDirtyFlags(
        { ...arrayBase, alternateGreetings: ["b", "a"] },
        arrayBase,
      ),
    ).toEqual(expectedFlags("interopDirty"));
    expect(
      getCharacterDirtyFlags(
        { ...arrayBase, alternateGreetings: ["a", ""] },
        { ...arrayBase, alternateGreetings: ["a"] },
      ),
    ).toEqual(expectedFlags("interopDirty"));

    expect(
      getCharacterDirtyFlags(
        { ...arrayBase, linkedLorebookIds: ["b", "a"] },
        arrayBase,
      ),
    ).toEqual(expectedFlags("interopDirty"));
    expect(
      getCharacterDirtyFlags(
        { ...arrayBase, linkedLorebookIds: ["a", ""] },
        { ...arrayBase, linkedLorebookIds: ["a"] },
      ),
    ).toEqual(expectedFlags("interopDirty"));

    // Act & Assert — duplicate case-insensitive title collapses to "" (no phantom identityDirty)
    const baseTemplate: CharacterTemplate = {
      id: "char_dup",
      name: " Aria ",
      title: "aria",
      version: 1,
      content: "Sheet body",
      summary: "",
      startingClothing: [],
    };
    const mapped = templateToCharacterForm(baseTemplate);
    expect(mapped.title).toBe("");
    expect(getCharacterDirtyFlags(mapped, { ...mapped, title: "" })).toEqual({
      identityDirty: false,
      sheetDirty: false,
      interopDirty: false,
      metaDirty: false,
      isFormDirty: false,
    });
  });

  it("reconciles avatar updates vs server content rewrites while preserving falsy clears and array boundaries", () => {
    // Case A — avatar updatedAt bump (next.content === prevInit.content)
    const baseTemplate: CharacterTemplate = {
      id: "char_reconcile",
      name: "Aria",
      version: 1,
      content: "Server v1",
      creator: "Orig",
      cardVersion: "1.0",
      creatorNotes: "Initial",
      tags: ["species:elf"],
      summary: "",
      startingClothing: [],
      linkedLorebookIds: ["lb_init"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const avatarUpdatedTemplate: CharacterTemplate = {
      ...baseTemplate,
      updatedAt: "2026-01-01T00:01:00.000Z",
      avatarUpdatedAt: 123456,
      customPortrait: "portrait.png",
    };
    expect(buildTemplateSyncSignature(avatarUpdatedTemplate)).not.toBe(
      buildTemplateSyncSignature(baseTemplate),
    );

    const prevInitA: CharacterForm = {
      ...createBaseForm(),
      content: "Server v1",
      creatorNotes: "Initial",
      tags: ["species:elf"],
      linkedLorebookIds: ["lb_init"],
      creator: "Orig",
      cardVersion: "1.0",
    };
    const prevA: CharacterForm = {
      ...cloneForm(prevInitA),
      content: "Local sheet draft",
      tags: ["species:orc"],
      linkedLorebookIds: ["lb_local"],
      creatorNotes: "",
    };
    const nextA: CharacterForm = {
      ...cloneForm(prevInitA),
      content: "Server v1",
      creatorNotes: "Server notes",
      tags: ["species:dwarf"],
      linkedLorebookIds: ["lb_server"],
      creator: "Server Creator",
      cardVersion: "2.0",
    };

    const reconciledA = reconcileExternalTemplateForm(prevA, prevInitA, nextA);
    expect(reconciledA.content).toBe("Local sheet draft");
    expect(reconciledA.tags).toEqual(["species:orc"]);
    expect(reconciledA.linkedLorebookIds).toEqual(["lb_local"]);
    expect(reconciledA.creatorNotes).toBe("");
    expect(reconciledA.creator).toBe("Server Creator");
    expect(reconciledA.cardVersion).toBe("2.0");

    // Case B — Convert/Reformat server content rewrite (next.content !== prevInit.content)
    const prevInitB: CharacterForm = {
      ...createBaseForm(),
      content: "Server v1",
      creatorNotes: "Initial notes",
      tags: ["species:elf"],
      cardVersion: "1.0",
      creator: "Orig",
    };
    const prevB: CharacterForm = {
      ...cloneForm(prevInitB),
      content: "Local sheet draft",
      creatorNotes: "Local notes",
      tags: ["species:orc"],
      cardVersion: "1.5",
    };
    const nextB: CharacterForm = {
      ...cloneForm(prevInitB),
      content: "[Species]: Orc",
      creatorNotes: "Server rewritten notes",
      tags: ["server:tag"],
      cardVersion: "2.0",
      creator: "Server Creator",
    };

    const reconciledB = reconcileExternalTemplateForm(prevB, prevInitB, nextB);
    expect(reconciledB.content).toBe("[Species]: Orc");
    expect(reconciledB.creatorNotes).toBe("Local notes");
    expect(reconciledB.tags).toEqual(["species:orc"]);
    expect(reconciledB.cardVersion).toBe("1.5");
    expect(reconciledB.creator).toBe("Server Creator");

    // Case C — array boundaries: dirty reorder survives, clean distinct reference adopts next
    const prevInitC: CharacterForm = {
      ...createBaseForm(),
      alternateGreetings: ["a", "b"],
    };
    const prevCDirty: CharacterForm = {
      ...cloneForm(prevInitC),
      alternateGreetings: ["b", "a"],
    };
    const nextCDirty: CharacterForm = {
      ...cloneForm(prevInitC),
      alternateGreetings: ["a", "b", "c"],
    };
    expect(
      reconcileExternalTemplateForm(prevCDirty, prevInitC, nextCDirty)
        .alternateGreetings,
    ).toEqual(["b", "a"]);

    const prevCClean: CharacterForm = {
      ...cloneForm(prevInitC),
      alternateGreetings: ["a", "b"],
    };
    expect(prevCClean.alternateGreetings).not.toBe(
      prevInitC.alternateGreetings,
    );
    const nextCClean: CharacterForm = {
      ...cloneForm(prevInitC),
      alternateGreetings: ["x"],
    };
    expect(
      reconcileExternalTemplateForm(prevCClean, prevInitC, nextCClean)
        .alternateGreetings,
    ).toEqual(["x"]);
  });

  it("stays deterministic across a seeded 100-step reconciliation soak and preserves characterFormToUpdate normalization", () => {
    const scalarFields = [
      "name",
      "title",
      "creator",
      "cardVersion",
      "creatorNotes",
      "personality",
      "mesExample",
      "firstMes",
    ] as const;
    const arrayFields = [
      "tags",
      "alternateGreetings",
      "linkedLorebookIds",
    ] as const;
    const allFields: ReadonlyArray<keyof CharacterForm> = [
      ...scalarFields,
      "content",
      ...arrayFields,
    ];

    const runSoak = (seed: number) => {
      const rng = createMulberry32(seed);
      const dirtyCounts: Record<keyof CharacterForm, number> = {
        name: 0,
        title: 0,
        creator: 0,
        cardVersion: 0,
        creatorNotes: 0,
        tags: 0,
        content: 0,
        personality: 0,
        mesExample: 0,
        firstMes: 0,
        alternateGreetings: 0,
        linkedLorebookIds: 0,
      };

      const pickScalar = (prefix: string, step: number): string => {
        const roll = rng();
        if (roll < 0.2) return "";
        if (roll < 0.4) return `  ${prefix}-${step}  `;
        return `${prefix}-${step}`;
      };

      const pickArray = (prefix: string, step: number): string[] => {
        const roll = rng();
        if (roll < 0.15) return [];
        if (roll < 0.45) {
          return [` ${prefix}_${step}_a `, "", "   ", `${prefix}_${step}_a`];
        }
        if (roll < 0.75) {
          return [`${prefix}_${step}_b`, `${prefix}_${step}_a`];
        }
        return [
          ` ${prefix}_${step}_1 `,
          `${prefix}_${step}_2`,
          `${prefix}_${step}_1`,
          "",
        ];
      };

      let prevInit = createBaseForm();
      let prev = cloneForm(prevInit);
      const trace: Array<{
        step: number;
        syncKind: "avatar" | "content-rewrite" | "metadata-interop";
        form: CharacterForm;
        flags: CharacterDirtyFlags;
        update: ReturnType<typeof characterFormToUpdate>;
      }> = [];

      for (let step = 0; step < 100; step++) {
        // Randomly dirty subsets of all 12 fields before external sync arrives
        for (const field of scalarFields) {
          if (rng() < 0.3) {
            if (field === "title" && rng() < 0.35) {
              prev.title = ` ${prev.name.trim().toUpperCase()} `;
            } else {
              prev[field] = pickScalar(`local-${field}`, step);
            }
          }
        }
        if (rng() < 0.35) {
          prev.content = pickScalar("local-content", step);
        }
        for (const field of arrayFields) {
          if (rng() < 0.3) {
            prev[field] = pickArray(`local-${field}`, step);
          }
        }

        const prePrev = cloneForm(prev);
        const preInit = cloneForm(prevInit);

        for (const field of allFields) {
          const isDirty =
            field === "tags" ||
            field === "alternateGreetings" ||
            field === "linkedLorebookIds"
              ? !stringArraysEqual(prePrev[field], preInit[field])
              : prePrev[field] !== preInit[field];
          if (isDirty) dirtyCounts[field]++;
        }

        const modeRoll = rng();
        const syncKind: "avatar" | "content-rewrite" | "metadata-interop" =
          modeRoll < 0.35
            ? "avatar"
            : modeRoll < 0.7
              ? "content-rewrite"
              : "metadata-interop";

        const next = cloneForm(preInit);
        if (syncKind === "avatar") {
          next.content = preInit.content;
          if (rng() < 0.5) next.creator = pickScalar("srv-creator", step);
          if (rng() < 0.5) next.cardVersion = pickScalar("srv-ver", step);
        } else if (syncKind === "content-rewrite") {
          next.content = `Server rewrite ${step} (was ${preInit.content.length})`;
          if (next.content === preInit.content) {
            next.content = `${next.content}!`;
          }
          if (rng() < 0.5) {
            next.creatorNotes = pickScalar("srv-notes", step);
          }
          if (rng() < 0.5) next.tags = pickArray("srv-tags", step);
        } else {
          for (const field of scalarFields) {
            if (rng() < 0.4) next[field] = pickScalar(`srv-${field}`, step);
          }
          for (const field of arrayFields) {
            if (rng() < 0.4) next[field] = pickArray(`srv-${field}`, step);
          }
        }

        const reconciled = reconcileExternalTemplateForm(
          prePrev,
          preInit,
          next,
        );

        // Per-field preservation invariant for all 11 non-content fields
        for (const field of scalarFields) {
          const expected =
            prePrev[field] !== preInit[field] ? prePrev[field] : next[field];
          expect(reconciled[field], `step ${step} field ${field}`).toBe(
            expected,
          );
        }
        for (const field of arrayFields) {
          const expected = !stringArraysEqual(prePrev[field], preInit[field])
            ? prePrev[field]
            : next[field];
          expect(reconciled[field], `step ${step} field ${field}`).toEqual(
            expected,
          );
        }

        // Exact content reconciliation rule
        const expectedContent =
          prePrev.content !== preInit.content &&
          next.content === preInit.content
            ? prePrev.content
            : next.content;
        expect(reconciled.content, `step ${step} content`).toBe(
          expectedContent,
        );

        prev = reconciled;
        prevInit = next;

        const flags = getCharacterDirtyFlags(prev, prevInit);
        expect(flags.isFormDirty, `step ${step} isFormDirty`).toBe(
          flags.identityDirty ||
            flags.sheetDirty ||
            flags.interopDirty ||
            flags.metaDirty,
        );

        const update = characterFormToUpdate(prev);
        const expectedGreetings = prev.alternateGreetings
          .map((g) => g.trim())
          .filter(Boolean);
        const expectedLorebooks = Array.from(
          new Set(prev.linkedLorebookIds.map((id) => id.trim()).filter(Boolean)),
        );
        const trimmedTitle = prev.title.trim();
        const trimmedName = prev.name.trim();
        const expectedTitle =
          trimmedTitle &&
          trimmedTitle.toLowerCase() !== trimmedName.toLowerCase()
            ? trimmedTitle
            : "";

        expect(update.alternateGreetings, `step ${step} greetings`).toEqual(
          expectedGreetings,
        );
        expect(update.linkedLorebookIds, `step ${step} lorebooks`).toEqual(
          expectedLorebooks,
        );
        expect(update.title, `step ${step} title`).toBe(expectedTitle);

        trace.push({
          step,
          syncKind,
          form: cloneForm(prev),
          flags,
          update,
        });
      }

      for (const field of allFields) {
        expect(
          dirtyCounts[field],
          `expected soak to dirty ${field} at least once`,
        ).toBeGreaterThan(0);
      }

      return trace;
    };

    // Act
    const runA = runSoak(1337);
    const runB = runSoak(1337);

    // Assert — bit-exact determinism across independent seeded runs
    expect(runB).toEqual(runA);

    // Explicit round-trip check for characterFormToUpdate normalization
    const edgeUpdate = characterFormToUpdate({
      ...createBaseForm(),
      name: "  Aria ",
      title: "aria",
      creator: "  Maker  ",
      cardVersion: "  2.1  ",
      alternateGreetings: ["  Hello  ", "", "   ", "World"],
      linkedLorebookIds: [" lb_2 ", "", "lb_1", "lb_2", "  lb_3  ", "lb_1"],
    });
    expect(edgeUpdate.title).toBe("");
    expect(edgeUpdate.creator).toBe("Maker");
    expect(edgeUpdate.cardVersion).toBe("2.1");
    expect(edgeUpdate.alternateGreetings).toEqual(["Hello", "World"]);
    expect(edgeUpdate.linkedLorebookIds).toEqual(["lb_2", "lb_1", "lb_3"]);
  });

  it("preserves dirty Sheet content across Meta & Art avatar updatedAt bump then adopts server Convert/Reformat content", async () => {
    // Arrange
    const baseTemplate: CharacterTemplate = {
      id: "char_1",
      name: "Aria",
      version: 1,
      content: "Server v1",
      creator: "Orig",
      cardVersion: "1.0",
      creatorNotes: "Orig notes",
      tags: ["species:elf"],
      summary: "",
      startingClothing: [],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const { rerender } = render(renderEditor(baseTemplate));

    // Act — dirty Sheet fields and Meta & Art Creator / Author
    fireEvent.change(
      screen.getByLabelText(/Content \(full character sheet\)/i),
      { target: { value: "Local sheet draft" } },
    );
    fireEvent.change(screen.getByLabelText(/Creator's Notes/i), {
      target: { value: "Local notes" },
    });
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    fireEvent.change(screen.getByLabelText(/Creator \/ Author/i), {
      target: { value: "Local author" },
    });

    // Assert — both tab dirty dots are present
    expect(screen.getByTestId("tab-dirty-dot-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("tab-dirty-dot-meta")).toBeInTheDocument();

    // Act — avatar updatedAt bump with unchanged content and updated untouched cardVersion
    const avatarBumpedTemplate: CharacterTemplate = {
      ...baseTemplate,
      updatedAt: "2026-01-01T00:01:00.000Z",
      avatarUpdatedAt: 123456,
      customPortrait: "portrait.png",
      cardVersion: "2.0",
    };
    rerender(renderEditor(avatarBumpedTemplate));

    // Assert — clean cardVersion updates, dirty Creator / Author and Sheet fields stay preserved
    expect(screen.getByLabelText(/Card Version/i)).toHaveValue("2.0");
    expect(screen.getByLabelText(/Creator \/ Author/i)).toHaveValue(
      "Local author",
    );

    fireEvent.click(screen.getByRole("tab", { name: /^Sheet/i }));
    expect(
      screen.getByLabelText(/Content \(full character sheet\)/i),
    ).toHaveValue("Local sheet draft");
    expect(screen.getByLabelText(/Creator's Notes/i)).toHaveValue(
      "Local notes",
    );
    expect(screen.getByTestId("tab-dirty-dot-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("tab-dirty-dot-meta")).toBeInTheDocument();

    // Act — server Convert/Reformat rewrite changes server content
    const reformattedTemplate: CharacterTemplate = {
      ...avatarBumpedTemplate,
      updatedAt: "2026-01-01T00:02:00.000Z",
      content: "[Species]: Orc",
    };
    rerender(renderEditor(reformattedTemplate));

    // Assert — content adopts server rewrite while dirty Creator's Notes & dirty dots stay
    expect(
      screen.getByLabelText(/Content \(full character sheet\)/i),
    ).toHaveValue("[Species]: Orc");
    expect(screen.getByLabelText(/Creator's Notes/i)).toHaveValue(
      "Local notes",
    );
    expect(screen.getByTestId("tab-dirty-dot-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("tab-dirty-dot-meta")).toBeInTheDocument();

    // Act — save and verify merged payload
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(mockUpdateCharacter).toHaveBeenCalledWith(
        "char_1",
        expect.objectContaining({
          content: "[Species]: Orc",
          creatorNotes: "Local notes",
          creator: "Local author",
        }),
      );
    });
  });
});
