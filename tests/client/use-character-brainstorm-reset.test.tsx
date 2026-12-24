import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Dispatch, SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainstormSettings } from "../../src/client/api";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import type { CharacterTemplate } from "../../src/schemas";

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    getBrainstormSession: vi.fn(),
    saveBrainstormSession: vi.fn(),
    clearBrainstormSession: vi.fn(),
    getBrainstormSettings: vi.fn(),
    setBrainstormSettings: vi.fn(),
    brainstormCharacter: vi.fn(),
  };
});

import {
  brainstormCharacter,
  clearBrainstormSession,
  getBrainstormSession,
  getBrainstormSettings,
  saveBrainstormSession,
  setBrainstormSettings,
} from "../../src/client/api";
import { useCharacterBrainstorm } from "../../src/client/hooks/useCharacterBrainstorm";

const mockGetBrainstormSession = vi.mocked(getBrainstormSession);
const mockSaveBrainstormSession = vi.mocked(saveBrainstormSession);
const mockClearBrainstormSession = vi.mocked(clearBrainstormSession);
const mockGetBrainstormSettings = vi.mocked(getBrainstormSettings);
const mockSetBrainstormSettings = vi.mocked(setBrainstormSettings);
const mockBrainstormCharacter = vi.mocked(brainstormCharacter);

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

const DEFAULT_SETTINGS: BrainstormSettings = {
  includeOriginalCard: false,
  textProviderId: null,
  allowNewSections: true,
  confirmReset: true,
};

type TestForm = {
  name: string;
  content: string;
  creatorNotes: string;
  tags: string[];
};

function renderBrainstormHook(
  editingId: string | null = "char_reset",
  template: CharacterTemplate | null = null,
) {
  const form: TestForm = {
    name: "Aria",
    content: "[Species]: Human",
    creatorNotes: "",
    tags: [],
  };
  const setForm = vi.fn<Dispatch<SetStateAction<TestForm>>>();
  return renderHook(() =>
    useCharacterBrainstorm({
      editingId,
      template,
      form,
      setForm,
      targetFormat: DEFAULT_CHARACTER_FORMAT,
      taxonomyConfig: null,
    }),
  );
}

describe("useCharacterBrainstorm reset rollback & sequence fencing", () => {
  beforeEach(() => {
    window.localStorage.clear();

    mockGetBrainstormSession.mockReset();
    mockSaveBrainstormSession.mockReset();
    mockClearBrainstormSession.mockReset();
    mockGetBrainstormSettings.mockReset();
    mockSetBrainstormSettings.mockReset();
    mockBrainstormCharacter.mockReset();

    mockGetBrainstormSession.mockResolvedValue(null);
    mockSaveBrainstormSession.mockResolvedValue({
      v: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      messages: [],
    });
    mockClearBrainstormSession.mockResolvedValue({ ok: true });
    mockGetBrainstormSettings.mockResolvedValue({ ...DEFAULT_SETTINGS });
    mockSetBrainstormSettings.mockImplementation(async (patch) => ({
      includeOriginalCard:
        patch.includeOriginalCard ?? DEFAULT_SETTINGS.includeOriginalCard,
      textProviderId:
        patch.textProviderId !== undefined
          ? patch.textProviderId
          : DEFAULT_SETTINGS.textProviderId,
      allowNewSections:
        patch.allowNewSections ?? DEFAULT_SETTINGS.allowNewSections,
      confirmReset: patch.confirmReset ?? DEFAULT_SETTINGS.confirmReset,
    }));
    mockBrainstormCharacter.mockResolvedValue({ reply: "ok" });
  });

  afterEach(() => {
    cleanup();
  });

  it("rolls back confirmReset, surfaces aiError, and re-arms the confirmation guard when never-ask-again PUT fails with modal closed", async () => {
    // Arrange
    const initialGet = createDeferred<BrainstormSettings>();
    mockGetBrainstormSettings.mockReturnValueOnce(initialGet.promise);
    mockGetBrainstormSession.mockResolvedValueOnce({
      v: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      messages: [
        { id: "m1", role: "user", content: "First message" },
        { id: "m2", role: "assistant", content: "Second message" },
      ],
    });

    const { result } = renderBrainstormHook("char_reset");

    await act(async () => {
      initialGet.resolve({ ...DEFAULT_SETTINGS });
      await initialGet.promise;
    });
    await waitFor(() => {
      expect(result.current.aiMessages).toHaveLength(2);
    });
    expect(result.current.brainstormConfirmReset).toBe(true);

    const errorPut = createDeferred<BrainstormSettings>();
    mockSetBrainstormSettings.mockReturnValueOnce(errorPut.promise);

    // Act — request reset, confirm with neverAskAgain = true
    act(() => {
      result.current.handleRequestClearBrainstormChat();
    });
    expect(result.current.resetConfirmOpen).toBe(true);

    act(() => {
      result.current.handleConfirmClearBrainstormChat(true);
    });

    // Assert — optimistic immediate effects
    expect(result.current.resetConfirmOpen).toBe(false);
    expect(result.current.aiMessages).toEqual([]);
    expect(mockClearBrainstormSession).toHaveBeenCalledTimes(1);
    expect(mockClearBrainstormSession).toHaveBeenCalledWith("char_reset");
    expect(result.current.brainstormConfirmReset).toBe(false);
    expect(mockSetBrainstormSettings).toHaveBeenCalledWith({
      confirmReset: false,
    });

    // Act — reject PUT with Error
    await act(async () => {
      errorPut.reject(new Error("Disk full"));
      await errorPut.promise.catch(() => {});
    });

    // Assert — rollback, modal-closed error routing, and guard re-armed
    expect(result.current.brainstormConfirmReset).toBe(true);
    expect(result.current.brainstormSettingsError).toBeNull();
    expect(result.current.aiError).toBe(
      "Could not save reset confirmation preference: Disk full",
    );

    act(() => {
      result.current.handleRequestClearBrainstormChat();
    });
    expect(result.current.resetConfirmOpen).toBe(true);

    // Repeat with non-Error rejection value
    const nonErrorPut = createDeferred<BrainstormSettings>();
    mockSetBrainstormSettings.mockReturnValueOnce(nonErrorPut.promise);

    act(() => {
      result.current.handleConfirmClearBrainstormChat(true);
    });
    expect(result.current.resetConfirmOpen).toBe(false);
    expect(result.current.brainstormConfirmReset).toBe(false);

    await act(async () => {
      nonErrorPut.reject("offline");
      await nonErrorPut.promise.catch(() => {});
    });

    expect(result.current.brainstormConfirmReset).toBe(true);
    expect(result.current.brainstormSettingsError).toBeNull();
    expect(result.current.aiError).toBe(
      "Could not save reset confirmation preference: Could not save that preference",
    );
  });

  it("routes confirmReset PUT failure to brainstormSettingsError without overwriting aiError when settings modal is open", async () => {
    // Arrange
    const initialGet = createDeferred<BrainstormSettings>();
    const openGet = createDeferred<BrainstormSettings>();
    mockGetBrainstormSettings
      .mockReturnValueOnce(initialGet.promise)
      .mockReturnValueOnce(openGet.promise);

    const { result } = renderBrainstormHook("char_reset");

    await act(async () => {
      initialGet.resolve({ ...DEFAULT_SETTINGS, confirmReset: true });
      await initialGet.promise;
    });

    await act(async () => {
      result.current.handleOpenBrainstormSettings();
      openGet.resolve({ ...DEFAULT_SETTINGS, confirmReset: true });
      await openGet.promise;
    });
    expect(result.current.brainstormSettingsOpen).toBe(true);

    const put = createDeferred<BrainstormSettings>();
    mockSetBrainstormSettings.mockReturnValueOnce(put.promise);

    // Act
    act(() => {
      result.current.handleToggleBrainstormConfirmReset(false);
    });
    expect(result.current.brainstormConfirmReset).toBe(false);

    await act(async () => {
      put.reject(new Error("Timeout"));
      await put.promise.catch(() => {});
    });

    // Assert
    expect(result.current.brainstormConfirmReset).toBe(true);
    expect(result.current.brainstormSettingsError).toBe("Timeout");
    expect(result.current.aiError).toBeNull();
  });

  it("preserves fenced optimistic toggles while hydrating unfenced sibling fields from a slow stale GET", async () => {
    // Arrange
    const d1 = createDeferred<BrainstormSettings>();
    mockGetBrainstormSettings.mockReturnValueOnce(d1.promise);
    mockSetBrainstormSettings
      .mockResolvedValueOnce({
        includeOriginalCard: false,
        textProviderId: null,
        allowNewSections: true,
        confirmReset: false,
      })
      .mockResolvedValueOnce({
        includeOriginalCard: true,
        textProviderId: null,
        allowNewSections: true,
        confirmReset: false,
      });

    const { result } = renderBrainstormHook("char_reset");
    expect(mockGetBrainstormSettings).toHaveBeenCalledTimes(1);

    // Act — optimistic toggles complete before initial GET resolves
    await act(async () => {
      result.current.handleToggleBrainstormConfirmReset(false);
      result.current.handleToggleIncludeOriginalCard(true);
      await Promise.resolve();
    });

    // Now resolve the slow stale mount GET
    await act(async () => {
      d1.resolve({
        includeOriginalCard: false,
        textProviderId: "prov_old",
        allowNewSections: false,
        confirmReset: true,
      });
      await d1.promise;
    });

    // Assert — fenced fields keep optimistic values; unfenced siblings hydrate
    expect(result.current.brainstormConfirmReset).toBe(false);
    expect(result.current.includeOriginalCcv2).toBe(true);
    expect(result.current.brainstormProviderId).toBe("prov_old");
    expect(result.current.brainstormAllowNewSections).toBe(false);
  });

  it("ignores out-of-order refreshSettings resolutions and stale rapid toggle PUT rejections", async () => {
    // Arrange — three overlapping refreshSettings() calls
    const get1 = createDeferred<BrainstormSettings>();
    const get2 = createDeferred<BrainstormSettings>();
    const get3 = createDeferred<BrainstormSettings>();
    mockGetBrainstormSettings
      .mockReturnValueOnce(get1.promise)
      .mockReturnValueOnce(get2.promise)
      .mockReturnValueOnce(get3.promise);

    const { result } = renderBrainstormHook("char_reset"); // #1 (mount)

    act(() => {
      result.current.handleOpenBrainstormSettings(); // #2
    });
    act(() => {
      result.current.handleCloseBrainstormSettings();
      result.current.handleOpenBrainstormSettings(); // #3
    });
    expect(mockGetBrainstormSettings).toHaveBeenCalledTimes(3);

    // Act — resolve #3 first, then stale #1, then stale #2
    await act(async () => {
      get3.resolve({
        includeOriginalCard: false,
        textProviderId: "p3",
        allowNewSections: true,
        confirmReset: false,
      });
      await get3.promise;
    });
    await act(async () => {
      get1.resolve({
        includeOriginalCard: true,
        textProviderId: "p1",
        allowNewSections: false,
        confirmReset: true,
      });
      await get1.promise;
    });
    await act(async () => {
      get2.resolve({
        includeOriginalCard: true,
        textProviderId: "p2",
        allowNewSections: false,
        confirmReset: true,
      });
      await get2.promise;
    });

    // Assert — #3 wins cleanly
    expect(result.current.brainstormConfirmReset).toBe(false);
    expect(result.current.brainstormProviderId).toBe("p3");

    // Arrange — rapid overlapping confirmReset PUTs while modal is open
    const put1 = createDeferred<BrainstormSettings>();
    const put2 = createDeferred<BrainstormSettings>();
    const put3 = createDeferred<BrainstormSettings>();
    mockSetBrainstormSettings
      .mockReturnValueOnce(put1.promise)
      .mockReturnValueOnce(put2.promise)
      .mockReturnValueOnce(put3.promise);

    expect(result.current.brainstormSettingsOpen).toBe(true);

    // Act — fire p1 (held), p2 (resolves), p3 (resolves), then reject stale p1
    act(() => {
      result.current.handleToggleBrainstormConfirmReset(true); // p1
      result.current.handleToggleBrainstormConfirmReset(false); // p2
      result.current.handleToggleBrainstormConfirmReset(true); // p3
    });

    await act(async () => {
      put2.resolve({
        includeOriginalCard: false,
        textProviderId: "p3",
        allowNewSections: true,
        confirmReset: false,
      });
      put3.resolve({
        includeOriginalCard: false,
        textProviderId: "p3",
        allowNewSections: true,
        confirmReset: true,
      });
      await Promise.all([put2.promise, put3.promise]);
    });

    await act(async () => {
      put1.reject(new Error("stale fail"));
      await put1.promise.catch(() => {});
    });

    // Assert — stale rejection p1 is ignored
    expect(result.current.brainstormConfirmReset).toBe(true);
    expect(result.current.brainstormSettingsError).toBeNull();
  });

  it("BUG-193: keeps confirmReset at the last server-confirmed value when consecutive toggles both reject", async () => {
    // Arrange — server confirms confirmReset: true
    const initialGet = createDeferred<BrainstormSettings>();
    mockGetBrainstormSettings.mockReturnValueOnce(initialGet.promise);

    const { result } = renderBrainstormHook("char_reset");

    await act(async () => {
      initialGet.resolve({
        includeOriginalCard: false,
        textProviderId: null,
        allowNewSections: true,
        confirmReset: true,
      });
      await initialGet.promise;
    });
    expect(result.current.brainstormConfirmReset).toBe(true);

    const p1 = createDeferred<BrainstormSettings>();
    const p2 = createDeferred<BrainstormSettings>();
    mockSetBrainstormSettings
      .mockReturnValueOnce(p1.promise)
      .mockReturnValueOnce(p2.promise);

    // Act — toggle false (held), toggle true (held), then reject both
    act(() => {
      result.current.handleToggleBrainstormConfirmReset(false);
    });
    act(() => {
      result.current.handleToggleBrainstormConfirmReset(true);
    });

    await act(async () => {
      p1.reject(new Error("net1"));
      await p1.promise.catch(() => {});
    });
    await act(async () => {
      p2.reject(new Error("net2"));
      await p2.promise.catch(() => {});
    });

    // Assert — server never acknowledged false, so confirmReset must remain true
    expect(result.current.brainstormConfirmReset).toBe(true);
  });

  it("sends all 8 original CCv2 fields when includeOriginalCard is true and omits all 8 when false", async () => {
    const fullTemplate: CharacterTemplate = {
      id: "char_ccv2_full",
      name: "Aria",
      version: 1,
      content: "[Species]: Human",
      summary: "",
      startingClothing: [],
      ccv2Content: "ORIG_DESC",
      scenario: "ORIG_SCENARIO",
      personality: "ORIG_PERSONALITY",
      mesExample: "ORIG_MES_EXAMPLE",
      firstMes: "ORIG_FIRST_MES",
      alternateGreetings: ["ORIG_ALT_1", "ORIG_ALT_2"],
      ccv2CreatorNotes: "ORIG_CREATOR_NOTES",
      ccv2Tags: ["orig_tag_a", "orig_tag_b"],
    };

    mockGetBrainstormSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      includeOriginalCard: true,
    });

    const { result } = renderBrainstormHook("char_ccv2_full", fullTemplate);

    await waitFor(() => {
      expect(result.current.includeOriginalCcv2).toBe(true);
    });

    await act(async () => {
      await result.current.handleSendBrainstormMessage("Check original fields");
    });

    expect(mockBrainstormCharacter).toHaveBeenCalledTimes(1);
    const payloadWith = mockBrainstormCharacter.mock.calls[0]?.[0];
    expect(payloadWith?.includeOriginalCard).toBe(true);
    expect(payloadWith?.character).toMatchObject({
      ccv2Content: "ORIG_DESC",
      scenario: "ORIG_SCENARIO",
      personality: "ORIG_PERSONALITY",
      mesExample: "ORIG_MES_EXAMPLE",
      firstMes: "ORIG_FIRST_MES",
      alternateGreetings: ["ORIG_ALT_1", "ORIG_ALT_2"],
      ccv2CreatorNotes: "ORIG_CREATOR_NOTES",
      ccv2Tags: ["orig_tag_a", "orig_tag_b"],
    });

    // Now disable includeOriginalCard and verify all 8 original CCv2 fields are omitted.
    act(() => {
      result.current.handleToggleIncludeOriginalCard(false);
    });

    await act(async () => {
      await result.current.handleSendBrainstormMessage("Without original");
    });

    expect(mockBrainstormCharacter).toHaveBeenCalledTimes(2);
    const payloadWithout = mockBrainstormCharacter.mock.calls[1]?.[0];
    expect(payloadWithout?.includeOriginalCard).toBe(false);
    expect(payloadWithout?.character).not.toHaveProperty("ccv2Content");
    expect(payloadWithout?.character).not.toHaveProperty("scenario");
    expect(payloadWithout?.character).not.toHaveProperty("personality");
    expect(payloadWithout?.character).not.toHaveProperty("mesExample");
    expect(payloadWithout?.character).not.toHaveProperty("firstMes");
    expect(payloadWithout?.character).not.toHaveProperty("alternateGreetings");
    expect(payloadWithout?.character).not.toHaveProperty("ccv2CreatorNotes");
    expect(payloadWithout?.character).not.toHaveProperty("ccv2Tags");
  });

  it("rolls back failed includeOriginalCard toggle and isolates all 8 CCv2 fields across character switches", async () => {
    // Arrange
    const ccv2Keys = [
      "ccv2Content",
      "scenario",
      "personality",
      "mesExample",
      "firstMes",
      "alternateGreetings",
      "ccv2CreatorNotes",
      "ccv2Tags",
    ] as const;

    const charAWithAll8: CharacterTemplate = {
      id: "char_a",
      name: "Aria",
      version: 1,
      content: "[Species]: Human",
      summary: "",
      startingClothing: [],
      ccv2Content: "A_DESC",
      scenario: "A_SCEN",
      personality: "A_PERS",
      mesExample: "A_MES",
      firstMes: "A_FIRST",
      alternateGreetings: ["A_ALT_1", "A_ALT_2"],
      ccv2CreatorNotes: "A_NOTES",
      ccv2Tags: ["a_tag_1", "a_tag_2"],
    };

    const charBPlain: CharacterTemplate = {
      id: "char_b",
      name: "Bram",
      version: 1,
      content: "[Species]: Dwarf",
      summary: "",
      startingClothing: [],
    };

    mockGetBrainstormSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      includeOriginalCard: true,
    });

    const setForm = vi.fn<Dispatch<SetStateAction<TestForm>>>();
    const { result, rerender } = renderHook(
      (props: {
        editingId: string | null;
        template: CharacterTemplate | null;
        form: TestForm;
      }) =>
        useCharacterBrainstorm({
          ...props,
          setForm,
          targetFormat: DEFAULT_CHARACTER_FORMAT,
          taxonomyConfig: null,
        }),
      {
        initialProps: {
          editingId: "char_a",
          template: charAWithAll8,
          form: {
            name: "Aria",
            content: "[Species]: Human",
            creatorNotes: "",
            tags: [],
          },
        },
      },
    );

    await waitFor(() => {
      expect(result.current.includeOriginalCcv2).toBe(true);
    });

    // Step 1: Optimistic toggle off while PUT is pending
    const putDeferred = createDeferred<BrainstormSettings>();
    mockSetBrainstormSettings.mockReturnValueOnce(putDeferred.promise);

    act(() => {
      result.current.handleToggleIncludeOriginalCard(false);
    });
    expect(result.current.includeOriginalCcv2).toBe(false);

    await act(async () => {
      await result.current.handleSendBrainstormMessage("Turn 1 optimistic off");
    });

    expect(mockBrainstormCharacter).toHaveBeenCalledTimes(1);
    const turn1Payload = mockBrainstormCharacter.mock.calls[0]?.[0];
    expect(turn1Payload?.includeOriginalCard).toBe(false);
    for (const key of ccv2Keys) {
      expect(turn1Payload?.character).not.toHaveProperty(key);
    }

    // Step 2: PUT rejects -> rollback restores all 8 CCv2 fields
    await act(async () => {
      putDeferred.reject(new Error("Write failed"));
      await putDeferred.promise.catch(() => {});
    });

    expect(result.current.includeOriginalCcv2).toBe(true);
    expect(result.current.brainstormSettingsError).toBe("Write failed");

    await act(async () => {
      await result.current.handleSendBrainstormMessage("Turn 2 after rollback");
    });

    expect(mockBrainstormCharacter).toHaveBeenCalledTimes(2);
    const turn2Payload = mockBrainstormCharacter.mock.calls[1]?.[0];
    expect(turn2Payload?.includeOriginalCard).toBe(true);
    expect(turn2Payload?.character).toMatchObject({
      ccv2Content: "A_DESC",
      scenario: "A_SCEN",
      personality: "A_PERS",
      mesExample: "A_MES",
      firstMes: "A_FIRST",
      alternateGreetings: ["A_ALT_1", "A_ALT_2"],
      ccv2CreatorNotes: "A_NOTES",
      ccv2Tags: ["a_tag_1", "a_tag_2"],
    });

    // Step 3: Character switch char_a -> char_b
    mockGetBrainstormSession.mockResolvedValueOnce(null);
    rerender({
      editingId: "char_b",
      template: charBPlain,
      form: {
        name: "Bram",
        content: "[Species]: Dwarf",
        creatorNotes: "",
        tags: [],
      },
    });

    await waitFor(() => {
      expect(mockGetBrainstormSession).toHaveBeenCalledWith("char_b");
      expect(result.current.aiMessages).toEqual([]);
    });

    // Step 4: Send on char_b -> no CCv2 field leakage from char_a
    await act(async () => {
      await result.current.handleSendBrainstormMessage("Turn 3 on char B");
    });

    expect(mockBrainstormCharacter).toHaveBeenCalledTimes(3);
    const turn3Payload = mockBrainstormCharacter.mock.calls[2]?.[0];
    expect(turn3Payload?.includeOriginalCard).toBe(true);
    expect(turn3Payload?.character.name).toBe("Bram");
    for (const key of ccv2Keys) {
      expect(turn3Payload?.character).not.toHaveProperty(key);
    }
  });

  it("does not mark appliedChanges or invoke setForm when handleApplyBrainstormField targets a field absent from proposed", async () => {
    mockBrainstormCharacter.mockResolvedValueOnce({
      reply: "Renamed character.",
      proposedChanges: { name: "Mira" },
    });

    const form: TestForm = {
      name: "Aria",
      content: "[Species]: Human",
      creatorNotes: "",
      tags: [],
    };
    const setForm = vi.fn<Dispatch<SetStateAction<TestForm>>>();
    const { result } = renderHook(() =>
      useCharacterBrainstorm({
        editingId: "char_absent_guard",
        template: null,
        form,
        setForm,
        targetFormat: DEFAULT_CHARACTER_FORMAT,
        taxonomyConfig: null,
      }),
    );

    await act(async () => {
      await result.current.handleSendBrainstormMessage("Rename her");
    });

    const assistantMsg = result.current.aiMessages.find(
      (m) => m.role === "assistant",
    );
    expect(assistantMsg).toBeDefined();

    act(() => {
      result.current.handleApplyBrainstormField(
        "summary",
        { name: "Mira" },
        assistantMsg!.id,
      );
    });

    const updatedMsg = result.current.aiMessages.find(
      (m) => m.id === assistantMsg!.id,
    );
    expect(updatedMsg?.appliedChanges?.summary).toBeUndefined();
    expect(setForm).not.toHaveBeenCalled();
  });
});
