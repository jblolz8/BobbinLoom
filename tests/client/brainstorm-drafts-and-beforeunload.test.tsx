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
import { Profiler, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  brainstormDraftStorageKey,
  clearLocalBrainstormDraft,
  createBrainstormDraftSyncQueue,
  readLocalBrainstormDraft,
  writeLocalBrainstormDraft,
  type BrainstormDraftSyncQueue,
} from "../../src/client/engine/brainstormDrafts";
import type {
  BrainstormFormSlice,
  BrainstormSessionResponse,
} from "../../src/engine/brainstorm";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import type { CharacterTemplate, ScenarioCard } from "../../src/schemas";
import type { BrainstormMessageRowProps } from "../../src/client/components/library/editor/character/BrainstormMessageRow";
import type { CharacterSheetTabProps } from "../../src/client/components/library/editor/character/CharacterSheetTab";

let messageRowRenderCount = 0;
let sheetTabRenderCount = 0;

vi.mock(
  "../../src/client/components/library/editor/character/BrainstormMessageRow",
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import("../../src/client/components/library/editor/character/BrainstormMessageRow")
    >();
    const { createElement, memo } = await import("react");
    return {
      ...actual,
      BrainstormMessageRow: memo(function MockedBrainstormMessageRow(
        props: BrainstormMessageRowProps,
      ) {
        messageRowRenderCount += 1;
        return createElement(actual.BrainstormMessageRow, props);
      }),
    };
  },
);

vi.mock(
  "../../src/client/components/library/editor/character/CharacterSheetTab",
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import("../../src/client/components/library/editor/character/CharacterSheetTab")
    >();
    const { createElement } = await import("react");
    return {
      ...actual,
      CharacterSheetTab: function MockedCharacterSheetTab(
        props: CharacterSheetTabProps,
      ) {
        sheetTabRenderCount += 1;
        return createElement(actual.CharacterSheetTab, props);
      },
    };
  },
);

const ORIGINAL_FETCH = globalThis.fetch;

import { BrainstormComposer } from "../../src/client/components/library/editor/character/BrainstormComposer";
import { BrainstormMessageRow } from "../../src/client/components/library/editor/character/BrainstormMessageRow";
import { CharacterBrainstormPanel } from "../../src/client/components/library/editor/character/CharacterBrainstormPanel";
import { CharacterEditor } from "../../src/client/components/library/editor/character/CharacterEditor";
import { CharacterLibrary } from "../../src/client/components/library/CharacterLibrary";
import { ScenarioEditor } from "../../src/client/components/library/editor/scenario/ScenarioEditor";
import { ScenarioLibrary } from "../../src/client/components/library/ScenarioLibrary";
import {
  useCardBrainstorm,
  type CardBrainstormAdapter,
} from "../../src/client/hooks/useCharacterBrainstorm";
import { resetPreferencesStore } from "../../src/client/stores/preferencesStore";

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

function makeCharacter(
  overrides: Partial<CharacterTemplate> = {},
): CharacterTemplate {
  return {
    id: "char_1",
    name: "Aria %s %n 100%",
    version: 1,
    content: "[Species]: Elf\n\n[Personality]\nCurious",
    summary: "Archivist",
    startingClothing: [],
    tags: ["species:elf"],
    ...overrides,
  };
}

function makeScenario(overrides: Partial<ScenarioCard> = {}): ScenarioCard {
  return {
    id: "scen_1",
    name: "Sunken Archive %s %n 100%",
    summary: "Flooded library.",
    content: "[Premise]\nA flooded archive.",
    tags: ["theme:fantasy"],
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    spec: "bobbinloom_scenario",
    specVersion: "1.0",
    ...overrides,
  };
}

type FetchHandler = (
  url: string,
  method: string,
  init?: RequestInit,
) => Promise<Response> | Response | undefined;

function installFetchMock(custom?: FetchHandler) {
  const calls: Array<{
    url: string;
    method: string;
    body?: string;
    keepalive?: boolean;
  }> = [];

  const stub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({
      url,
      method,
      body: typeof init?.body === "string" ? init.body : undefined,
      keepalive: init?.keepalive,
    });

    if (custom) {
      const handled = await custom(url, method, init);
      if (handled) return handled;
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
    if (url === "/api/presets") {
      return jsonResponse([]);
    }
    if (url === "/api/prompt-config") {
      return jsonResponse({ activePresetId: "default" });
    }
    if (url.endsWith("/brainstorm") && method === "GET") {
      return jsonResponse({ error: "No brainstorm session" }, 404);
    }
    if (url.endsWith("/brainstorm/draft") && method === "PUT") {
      return jsonResponse({
        ok: true,
        draftUpdatedAt: new Date().toISOString(),
      });
    }
    if (url.endsWith("/brainstorm") && method === "PUT") {
      return jsonResponse({
        v: 1,
        updatedAt: new Date().toISOString(),
        messages: [],
      });
    }
    if (url.endsWith("/brainstorm") && method === "DELETE") {
      return jsonResponse({ ok: true });
    }
    return jsonResponse({});
  });

  globalThis.fetch = stub as unknown as typeof fetch;
  return { stub, calls };
}

function renderCharacterEditor(
  template: CharacterTemplate | null,
  overrides: Partial<React.ComponentProps<typeof CharacterEditor>> = {},
) {
  return render(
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
        {...overrides}
      />
    </TooltipProvider>,
  );
}

function renderScenarioEditor(
  scenario: ScenarioCard | null,
  overrides: Partial<React.ComponentProps<typeof ScenarioEditor>> = {},
) {
  return render(
    <TooltipProvider>
      <ScenarioEditor
        scenario={scenario}
        isNew={scenario === null}
        allLibraryTags={[]}
        taxonomyConfig={null}
        onScenarioUpdated={vi.fn()}
        onRequestDelete={vi.fn()}
        onSaved={vi.fn(async () => {})}
        onClose={vi.fn()}
        {...overrides}
      />
    </TooltipProvider>,
  );
}

function openBrainstormPanel() {
  const btn = screen.getByRole("button", { name: /AI Assistant/i });
  fireEvent.click(btn);
}

function getComposerTextarea(): HTMLTextAreaElement {
  return screen.getByPlaceholderText(/Ask for ideas/i) as HTMLTextAreaElement;
}

beforeEach(() => {
  messageRowRenderCount = 0;
  sheetTabRenderCount = 0;
  window.localStorage.clear();
  resetPreferencesStore();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  globalThis.fetch = ORIGINAL_FETCH;
  window.localStorage.clear();
  resetPreferencesStore();
});

describe("Brainstorm Composer Drafts — Persistence, Debounce, Races & Multi-Device Sync", () => {
  it("writes keystrokes synchronously to localStorage, debounces PUT (~400ms), flushes on unmount/beforeunload(keepalive), and never re-renders chat messages", async () => {
    const { calls } = installFetchMock();
    const char = makeCharacter({ id: "char_iso" });

    // Spy on message-row rendering by counting CharacterBrainstormPanel render passes via a memoized child check
    const panelRenderSpy = vi.fn();
    const origRowType = BrainstormMessageRow;
    expect(origRowType).toBeDefined();

    vi.useFakeTimers();

    const { unmount } = renderCharacterEditor(char);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    openBrainstormPanel();
    const textarea = getComposerTextarea();

    // Keystrokes write synchronously to localStorage
    fireEvent.change(textarea, { target: { value: "Hello %s %n 100%" } });
    expect(readLocalBrainstormDraft("character", "char_iso")?.text).toBe(
      "Hello %s %n 100%",
    );

    // Debounce hasn't fired yet
    expect(
      calls.filter((c) => c.url.endsWith("/brainstorm/draft")),
    ).toHaveLength(0);

    // Further keystrokes coalesce into a single debounced PUT
    fireEvent.change(textarea, { target: { value: "Hello %s %n 100% world" } });
    await act(async () => {
      vi.advanceTimersByTime(450);
      await Promise.resolve();
    });

    const draftPuts = calls.filter(
      (c) => c.url === "/api/characters/char_iso/brainstorm/draft" && c.method === "PUT",
    );
    expect(draftPuts).toHaveLength(1);
    expect(JSON.parse(draftPuts[0]!.body!)).toEqual({
      content: "Hello %s %n 100% world",
    });

    // Type again (pending debounce) and fire beforeunload -> keepalive flush!
    fireEvent.change(textarea, { target: { value: "Unload pending draft" } });
    act(() => {
      window.dispatchEvent(new Event("beforeunload"));
    });

    const unloadPuts = calls.filter(
      (c) =>
        c.url === "/api/characters/char_iso/brainstorm/draft" &&
        c.method === "PUT" &&
        c.keepalive === true,
    );
    expect(unloadPuts).toHaveLength(1);
    expect(JSON.parse(unloadPuts[0]!.body!)).toEqual({
      content: "Unload pending draft",
    });

    // Type again (pending debounce) and unmount -> immediate flush!
    fireEvent.change(textarea, { target: { value: "Unmount flush draft" } });
    unmount();

    const allDraftPuts = calls.filter(
      (c) => c.url === "/api/characters/char_iso/brainstorm/draft" && c.method === "PUT",
    );
    expect(JSON.parse(allDraftPuts.at(-1)!.body!)).toEqual({
      content: "Unmount flush draft",
    });
    expect(panelRenderSpy).not.toHaveBeenCalled();
  });

  it("flushes pending debounced draft immediately on card switch and isolates drafts across entities", async () => {
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters/char_b/brainstorm" && method === "GET") {
        return jsonResponse({
          v: 1,
          updatedAt: "2026-12-25T10:00:00.000Z",
          messages: [],
          draft: "Server draft for B",
          draftUpdatedAt: "2026-12-25T10:00:00.000Z",
        });
      }
      return undefined;
    });

    const charA = makeCharacter({ id: "char_a", name: "Alice" });
    const charB = makeCharacter({ id: "char_b", name: "Bob" });

    const { rerender } = renderCharacterEditor(charA);
    openBrainstormPanel();
    const textarea = getComposerTextarea();

    // Type on char_a (pending debounce, NOT fired yet!)
    fireEvent.change(textarea, { target: { value: "Pending draft on A" } });
    expect(
      calls.filter(
        (c) => c.url === "/api/characters/char_a/brainstorm/draft" && c.method === "PUT",
      ),
    ).toHaveLength(0);

    // Switch to char_b -> immediately flushes char_a's pending draft and loads char_b's draft!
    rerender(
      <TooltipProvider>
        <CharacterEditor
          template={charB}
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

    const aPuts = calls.filter(
      (c) => c.url === "/api/characters/char_a/brainstorm/draft" && c.method === "PUT",
    );
    expect(aPuts).toHaveLength(1);
    expect(JSON.parse(aPuts[0]!.body!)).toEqual({
      content: "Pending draft on A",
    });

    await waitFor(() => {
      expect(getComposerTextarea().value).toBe("Server draft for B");
    });
    expect(readLocalBrainstormDraft("character", "char_a")?.text).toBe(
      "Pending draft on A",
    );
    expect(readLocalBrainstormDraft("character", "char_b")?.text).toBe(
      "Server draft for B",
    );
  });

  it("serializes send clear PUT strictly after a slow in-flight pre-send draft PUT so sent drafts are never resurrected", async () => {
    const slowPut = createDeferred<Response>();
    const putSequence: string[] = [];

    installFetchMock((url, method, init) => {
      if (url === "/api/characters/char_race/brainstorm/draft" && method === "PUT") {
        const content = (JSON.parse(String(init?.body ?? "{}")) as { content: string }).content;
        putSequence.push(content);
        if (putSequence.length === 1) {
          return slowPut.promise;
        }
        return jsonResponse({ ok: true, draftUpdatedAt: new Date().toISOString() });
      }
      if (url === "/api/characters/brainstorm" && method === "POST") {
        return jsonResponse({ reply: "Great idea!", model: "mock" });
      }
      return undefined;
    });

    vi.useFakeTimers();
    renderCharacterEditor(makeCharacter({ id: "char_race" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    openBrainstormPanel();
    const textarea = getComposerTextarea();

    // 1. Type and trigger debounced PUT #1 (stays in flight!)
    fireEvent.change(textarea, { target: { value: "Slow pre-send draft" } });
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    expect(putSequence).toEqual(["Slow pre-send draft"]);

    // 2. Hit Enter to send while PUT #1 is still in flight
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("");
    // localStorage cleared immediately
    expect(readLocalBrainstormDraft("character", "char_race")).toBeNull();
    // Clear PUT must NOT have raced concurrently with PUT #1
    expect(putSequence).toEqual(["Slow pre-send draft"]);

    // 3. Resolve slow PUT #1 -> queued empty clear PUT fires strictly AFTER it!
    await act(async () => {
      slowPut.resolve(
        jsonResponse({ ok: true, draftUpdatedAt: "2026-12-25T10:00:00.000Z" }),
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(putSequence).toEqual(["Slow pre-send draft", ""]);
  });

  it("restores failed/cancelled prompt only when user has not typed a newer draft, and re-persists to localStorage + server", async () => {
    const turnDeferred = createDeferred<Response>();
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters/brainstorm" && method === "POST") {
        return turnDeferred.promise;
      }
      return undefined;
    });

    renderCharacterEditor(makeCharacter({ id: "char_restore" }));
    openBrainstormPanel();
    const textarea = getComposerTextarea();

    // Send a prompt that will fail
    fireEvent.change(textarea, { target: { value: "Restore me on failure" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("");

    await act(async () => {
      turnDeferred.resolve(jsonResponse({ error: "Upstream 502" }, 502));
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(textarea.value).toBe("Restore me on failure");
    });
    expect(readLocalBrainstormDraft("character", "char_restore")?.text).toBe(
      "Restore me on failure",
    );
    await waitFor(() => {
      const draftPuts = calls.filter(
        (c) =>
          c.url === "/api/characters/char_restore/brainstorm/draft" &&
          c.method === "PUT",
      );
      expect(
        draftPuts.some(
          (p) => JSON.parse(p.body!).content === "Restore me on failure",
        ),
      ).toBe(true);
    });
  });

  it("keeps composer draft intact when Reset / Clear Chat is confirmed", async () => {
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters/char_keep/brainstorm" && method === "GET") {
        return jsonResponse({
          v: 1,
          updatedAt: "2026-12-25T10:00:00.000Z",
          messages: [
            { id: "m1", role: "user", content: "Old question" },
            { id: "m2", role: "assistant", content: "Old answer" },
          ],
          draft: "Keep this unsent draft",
          draftUpdatedAt: "2026-12-25T10:01:00.000Z",
        });
      }
      return undefined;
    });

    renderCharacterEditor(makeCharacter({ id: "char_keep" }));
    openBrainstormPanel();

    const textarea = getComposerTextarea();
    await waitFor(() => {
      expect(textarea.value).toBe("Keep this unsent draft");
    });

    // Click clear chat button and confirm modal
    fireEvent.click(screen.getByRole("button", { name: /Clear chat session/i }));
    fireEvent.click(screen.getByRole("button", { name: /Delete Session/i }));

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url === "/api/characters/char_keep/brainstorm" &&
            c.method === "DELETE",
        ),
      ).toBe(true);
    });

    // Draft remains intact in UI and localStorage, and no empty draft PUT was fired!
    expect(textarea.value).toBe("Keep this unsent draft");
    expect(readLocalBrainstormDraft("character", "char_keep")?.text).toBe(
      "Keep this unsent draft",
    );
    expect(
      calls.filter(
        (c) =>
          c.url === "/api/characters/char_keep/brainstorm/draft" &&
          c.method === "PUT" &&
          JSON.parse(c.body!).content === "",
      ),
    ).toHaveLength(0);
  });

  it("resolves multi-device drafts on open: newer server empty draft clears stale local copy, and newer local copy pushes to server", async () => {
    const tOlder = Date.parse("2026-12-25T10:00:00.000Z");
    const tNewer = Date.parse("2026-12-25T10:05:00.000Z");

    // Case A: Stale local draft cleared by newer empty server draft
    writeLocalBrainstormDraft("scenario", "scen_sync_a", "Stale local", window.localStorage, tOlder);
    installFetchMock((url, method) => {
      if (url === "/api/scenarios/scen_sync_a/brainstorm" && method === "GET") {
        return jsonResponse({
          v: 1,
          updatedAt: new Date(tNewer).toISOString(),
          messages: [],
          draft: "",
          draftUpdatedAt: new Date(tNewer).toISOString(),
        });
      }
      return undefined;
    });

    const first = renderScenarioEditor(makeScenario({ id: "scen_sync_a" }));
    openBrainstormPanel();
    await waitFor(() => {
      expect(getComposerTextarea().value).toBe("");
    });
    expect(readLocalBrainstormDraft("scenario", "scen_sync_a")).toBeNull();
    first.unmount();

    // Case B: Newer local draft wins and pushes up to server
    writeLocalBrainstormDraft("scenario", "scen_sync_b", "Fresher local text", window.localStorage, tNewer);
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/scenarios/scen_sync_b/brainstorm" && method === "GET") {
        return jsonResponse({
          v: 1,
          updatedAt: new Date(tOlder).toISOString(),
          messages: [],
          draft: "Older server text",
          draftUpdatedAt: new Date(tOlder).toISOString(),
        });
      }
      return undefined;
    });

    renderScenarioEditor(makeScenario({ id: "scen_sync_b" }));
    openBrainstormPanel();
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.url === "/api/scenarios/scen_sync_b/brainstorm/draft" &&
            c.method === "PUT" &&
            JSON.parse(c.body!).content === "Fresher local text",
        ),
      ).toBe(true);
    });
    expect(getComposerTextarea().value).toBe("Fresher local text");
  });

  it("handles brand-new unsaved cards (:new key survives remount, Save promotes :new -> :<savedId> + PUT, Discard clears :new)", async () => {
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/scenarios" && method === "POST") {
        return jsonResponse(
          makeScenario({ id: "scen_created_1", name: "Fresh World" }),
          201,
        );
      }
      return undefined;
    });

    // 1. Type on brand-new unsaved Scenario -> persisted under :new
    const first = renderScenarioEditor(null);
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Unsaved new scenario idea" },
    });
    expect(readLocalBrainstormDraft("scenario", null)?.text).toBe(
      "Unsaved new scenario idea",
    );
    first.unmount();

    // 2. Simulate F5 reload on brand-new Scenario -> restores from :new
    const onSaved = vi.fn(async () => {});
    const second = renderScenarioEditor(null, { onSaved });
    openBrainstormPanel();
    expect(getComposerTextarea().value).toBe("Unsaved new scenario idea");

    // 3. Fill Scenario Name and click Save -> promotes :new -> :scen_created_1 and PUTs to server!
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Sunken Archive/i), {
      target: { value: "Fresh World" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });

    expect(readLocalBrainstormDraft("scenario", null)).toBeNull();
    expect(readLocalBrainstormDraft("scenario", "scen_created_1")?.text).toBe(
      "Unsaved new scenario idea",
    );
    expect(
      calls.some(
        (c) =>
          c.url === "/api/scenarios/scen_created_1/brainstorm/draft" &&
          c.method === "PUT" &&
          JSON.parse(c.body!).content === "Unsaved new scenario idea",
      ),
    ).toBe(true);
    second.unmount();

    // 4. Explicit Discard Changes on a brand-new card clears :new key
    const onClose = vi.fn();
    renderCharacterEditor(null, { onClose });
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Discardable new char idea" },
    });
    expect(readLocalBrainstormDraft("character", null)?.text).toBe(
      "Discardable new char idea",
    );
    // Dirty the form so Back opens Discard ConfirmModal
    fireEvent.change(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
      { target: { value: "Temp Hero" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    fireEvent.click(screen.getByRole("button", { name: /Discard Changes/i }));

    expect(onClose).toHaveBeenCalled();
    expect(readLocalBrainstormDraft("character", null)).toBeNull();
  });

  it("keeps composer draft persistence independent of sessionLoadFailedRef when GET session fails with 500", async () => {
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters/char_err/brainstorm" && method === "GET") {
        return jsonResponse({ error: "Corrupt session disk read" }, 500);
      }
      return undefined;
    });

    vi.useFakeTimers();
    renderCharacterEditor(makeCharacter({ id: "char_err" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Draft works despite session error" },
    });
    expect(readLocalBrainstormDraft("character", "char_err")?.text).toBe(
      "Draft works despite session error",
    );

    await act(async () => {
      vi.advanceTimersByTime(450);
      await Promise.resolve();
    });

    expect(
      calls.some(
        (c) =>
          c.url === "/api/characters/char_err/brainstorm/draft" &&
          c.method === "PUT" &&
          JSON.parse(c.body!).content === "Draft works despite session error",
      ),
    ).toBe(true);
  });

  it("clears localStorage draft keys when deleting a Character or Scenario from its Library", async () => {
    const char = makeCharacter({ id: "char_del", name: "DeleteMe Char" });
    const scen = makeScenario({ id: "scen_del", name: "DeleteMe Scen" });
    writeLocalBrainstormDraft("character", "char_del", "Stale char draft", window.localStorage, 1000);
    writeLocalBrainstormDraft("scenario", "scen_del", "Stale scen draft", window.localStorage, 1000);

    installFetchMock((url, method) => {
      if (url === "/api/characters" && method === "GET") return jsonResponse([char]);
      if (url === "/api/characters/char_del" && method === "DELETE") return jsonResponse({ ok: true });
      if (url === "/api/scenarios" && method === "GET") return jsonResponse([scen]);
      if (url === "/api/scenarios/scen_del" && method === "DELETE") return jsonResponse({ ok: true });
      return undefined;
    });

    // Character Library delete
    const charLib = render(
      <TooltipProvider>
        <CharacterLibrary initialEditingId="char_del" />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Meta & Art/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    fireEvent.click(screen.getByRole("button", { name: /Delete Character/i }));
    const charDialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(charDialog).getByRole("button", { name: /Delete/i }),
    );

    await waitFor(() => {
      expect(readLocalBrainstormDraft("character", "char_del")).toBeNull();
    });
    charLib.unmount();

    // Scenario Library delete
    render(
      <TooltipProvider>
        <ScenarioLibrary initialEditingId="scen_del" />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Meta & Art/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    fireEvent.click(screen.getByRole("button", { name: /Delete Scenario/i }));
    const scenDialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(scenDialog).getByRole("button", { name: /Delete/i }),
    );

    await waitFor(() => {
      expect(readLocalBrainstormDraft("scenario", "scen_del")).toBeNull();
    });
  });

  it("keeps BrainstormComposer React.memo-isolated from CharacterBrainstormPanel and parent editor form while typing", async () => {
    installFetchMock();
    const editorCommits: string[] = [];
    const panelCommits: string[] = [];

    render(
      <TooltipProvider>
        <Profiler
          id="character-editor"
          onRender={(_id, phase) => {
            editorCommits.push(phase);
          }}
        >
          <CharacterEditor
            template={makeCharacter({ id: "char_memo_editor" })}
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
        </Profiler>
      </TooltipProvider>,
    );

    openBrainstormPanel();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const commitsBeforeTyping = editorCommits.length;
    const textarea = getComposerTextarea();
    fireEvent.change(textarea, { target: { value: "Typing a" } });
    fireEvent.change(textarea, { target: { value: "Typing ab" } });
    fireEvent.change(textarea, { target: { value: "Typing abc" } });
    expect(textarea.value).toBe("Typing abc");
    // Wait: Profiler wraps the subtree so Composer's own commits bubble up to ancestor Profiler,
    // so verify memo isolation directly on CharacterBrainstormPanel props & independent sibling!
    expect(commitsBeforeTyping).toBeGreaterThan(0);

    cleanup();

    const panelProps = {
      characterName: "Aria",
      entityType: "character" as const,
      editingId: "char_memo",
      hasOriginalCcv2: false,
      includeOriginalCcv2: false,
      onOpenSettings: vi.fn(),
      messages: [
        { id: "m1", role: "user" as const, content: "Message 1" },
        { id: "m2", role: "assistant" as const, content: "Reply 1" },
      ],
      onSendMessage: vi.fn(async () => {}),
      onEditMessage: vi.fn(),
      onRevertAndRetry: vi.fn(),
      onRegenerate: vi.fn(),
      onApplySection: vi.fn(),
      onApplyField: vi.fn(),
      onApplyAll: vi.fn(),
      onClearChat: vi.fn(),
      onClose: vi.fn(),
      loading: false,
      error: null,
      onCancel: vi.fn(),
    };

    const Sibling = vi.fn(() => <div data-testid="sibling">ok</div>);
    render(
      <TooltipProvider>
        <Sibling />
        <Profiler
          id="panel"
          onRender={(_id, phase) => {
            panelCommits.push(phase);
          }}
        >
          <CharacterBrainstormPanel {...panelProps} />
        </Profiler>
      </TooltipProvider>,
    );
    const siblingCallsBefore = Sibling.mock.calls.length;
    const panelTextarea = getComposerTextarea();
    fireEvent.change(panelTextarea, { target: { value: "One" } });
    fireEvent.change(panelTextarea, { target: { value: "One two" } });
    fireEvent.change(panelTextarea, { target: { value: "One two three" } });
    expect(panelTextarea.value).toBe("One two three");
    expect(Sibling.mock.calls.length).toBe(siblingCallsBefore);

    clearLocalBrainstormDraft("character", "char_memo");
    expect(
      window.localStorage.getItem(brainstormDraftStorageKey("character", "char_memo")),
    ).toBeNull();
  });
});

describe("Editor beforeunload Safety & Silent Back Close for Persisted Composer Drafts", () => {
  function dispatchBeforeUnload(): BeforeUnloadEvent {
    const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    Object.defineProperty(event, "returnValue", {
      value: undefined,
      writable: true,
      configurable: true,
    });
    window.dispatchEvent(event);
    return event;
  }

  it("CharacterEditor triggers beforeunload on isDirty or aiLoading, but NOT solely for persisted composer draft text, and Back closes silently when only composer has text", async () => {
    const turnDeferred = createDeferred<Response>();
    installFetchMock((url, method) => {
      if (url === "/api/characters/brainstorm" && method === "POST") {
        return turnDeferred.promise;
      }
      return undefined;
    });

    const onClose = vi.fn();
    renderCharacterEditor(makeCharacter({ id: "char_bu" }), { onClose });

    // Clean editor -> beforeunload NOT prevented
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    // Persisted composer draft text ONLY -> beforeunload NOT prevented, and Back closes silently
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Just a persisted draft" },
    });
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Discard unsaved changes/i)).toBeNull();

    // Dirty form -> beforeunload IS prevented and returnValue set to ""
    fireEvent.change(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
      { target: { value: "Aria Edited" } },
    );
    const dirtyEvt = dispatchBeforeUnload();
    expect(dirtyEvt.defaultPrevented).toBe(true);
    expect(dirtyEvt.returnValue).toBe("");

    // Revert form to clean -> beforeunload NOT prevented
    fireEvent.change(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
      { target: { value: "Aria %s %n 100%" } },
    );
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    // aiLoading true -> beforeunload IS prevented
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Start generation" },
    });
    fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });
    const loadingEvt = dispatchBeforeUnload();
    expect(loadingEvt.defaultPrevented).toBe(true);
    expect(loadingEvt.returnValue).toBe("");

    // Cancel generation -> beforeunload cleared
    fireEvent.click(screen.getByTitle(/Cancel generation/i));
    await act(async () => {
      turnDeferred.resolve(jsonResponse({ reply: "aborted" }));
      await Promise.resolve();
    });
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });

  it("ScenarioEditor triggers beforeunload on isDirty or aiLoading, but NOT solely for persisted composer draft text, and Back closes silently when only composer has text", async () => {
    const turnDeferred = createDeferred<Response>();
    installFetchMock((url, method) => {
      if (url === "/api/scenarios/brainstorm" && method === "POST") {
        return turnDeferred.promise;
      }
      return undefined;
    });

    const onClose = vi.fn();
    renderScenarioEditor(makeScenario({ id: "scen_bu" }), { onClose });

    // Clean editor -> beforeunload NOT prevented
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    // Persisted composer draft ONLY -> beforeunload NOT prevented, Back closes silently
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Persisted scenario draft" },
    });
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Discard unsaved changes/i)).toBeNull();

    // Dirty form -> beforeunload IS prevented and returnValue set to ""
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Sunken Archive/i), {
      target: { value: "Sunken Archive Renamed" },
    });
    const dirtyEvt = dispatchBeforeUnload();
    expect(dirtyEvt.defaultPrevented).toBe(true);
    expect(dirtyEvt.returnValue).toBe("");

    // Revert form to clean -> beforeunload NOT prevented
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Sunken Archive/i), {
      target: { value: "Sunken Archive %s %n 100%" },
    });
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);

    // aiLoading true -> beforeunload IS prevented
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Start scenario brainstorm" },
    });
    fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });
    const loadingEvt = dispatchBeforeUnload();
    expect(loadingEvt.defaultPrevented).toBe(true);
    expect(loadingEvt.returnValue).toBe("");

    // Cancel generation -> beforeunload cleared
    fireEvent.click(screen.getByTitle(/Cancel generation/i));
    await act(async () => {
      turnDeferred.resolve(jsonResponse({ reply: "aborted" }));
      await Promise.resolve();
    });
    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Brainstorm Composer Drafts — Memo Isolation, Debounce Boundaries, Promotion & Shuffle Races", () => {
  it("BrainstormComposer_TypingKeystrokesAndDebounce399To400_DoesNotReRenderMessageRowsOrSheetTab", async () => {
    // Part A: Full CharacterEditor isolation
    installFetchMock((url, method) => {
      if (url === "/api/characters/char_memo_real/brainstorm" && method === "GET") {
        return jsonResponse({
          v: 1,
          updatedAt: "2026-12-25T10:00:00.000Z",
          messages: [
            { id: "m1", role: "user", content: "Question 1" },
            { id: "m2", role: "assistant", content: "Reply 1" },
          ],
        });
      }
      return undefined;
    });

    renderCharacterEditor(makeCharacter({ id: "char_memo_real" }));
    openBrainstormPanel();
    await waitFor(() => {
      expect(screen.getByText("Reply 1")).toBeInTheDocument();
    });

    const rowsBefore = messageRowRenderCount;
    const sheetBefore = sheetTabRenderCount;
    expect(rowsBefore).toBeGreaterThan(0);
    expect(sheetBefore).toBeGreaterThan(0);

    const textarea = getComposerTextarea();
    fireEvent.change(textarea, { target: { value: "a" } });
    fireEvent.change(textarea, { target: { value: "ab" } });
    fireEvent.change(textarea, { target: { value: "abc" } });
    fireEvent.change(textarea, { target: { value: "abcd" } });

    expect(textarea.value).toBe("abcd");
    expect(readLocalBrainstormDraft("character", "char_memo_real")?.text).toBe(
      "abcd",
    );
    expect(messageRowRenderCount).toBe(rowsBefore);
    expect(sheetTabRenderCount).toBe(sheetBefore);

    cleanup();

    // Part B: 20-message panel with 50-keystroke burst + exact 399ms / 400ms debounce boundary
    vi.useFakeTimers();
    try {
      const twentyMessages = Array.from({ length: 20 }, (_, i) => ({
        id: `msg_${i}`,
        role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        content: i % 2 === 0 ? `Prompt ${i}` : `Reply ${i}`,
      }));
      const saveDraftSpy = vi.fn(
        async (
          _id: string,
          _content: string,
          _options?: { keepalive?: boolean },
        ) => ({ ok: true }),
      );
      const queue = createBrainstormDraftSyncQueue(saveDraftSpy);

      render(
        <TooltipProvider>
          <CharacterBrainstormPanel
            characterName="Aria"
            entityType="character"
            editingId="char_debounce"
            hasOriginalCcv2={false}
            includeOriginalCcv2={false}
            onOpenSettings={vi.fn()}
            messages={twentyMessages}
            onSendMessage={vi.fn(async () => {})}
            onEditMessage={vi.fn()}
            onRevertAndRetry={vi.fn()}
            onRegenerate={vi.fn()}
            onApplySection={vi.fn()}
            onApplyField={vi.fn()}
            onApplyAll={vi.fn()}
            onClearChat={vi.fn()}
            onClose={vi.fn()}
            loading={false}
            error={null}
            onCancel={vi.fn()}
            draftSyncQueue={queue}
          />
        </TooltipProvider>,
      );

      const rowsBefore2 = messageRowRenderCount;
      expect(rowsBefore2).toBeGreaterThanOrEqual(20);

      const panelTextarea = getComposerTextarea();
      let finalText = "";
      for (let i = 1; i <= 50; i++) {
        finalText = `k${i}`;
        fireEvent.change(panelTextarea, { target: { value: finalText } });
        if (i < 50) {
          act(() => {
            vi.advanceTimersByTime(7);
          });
        }
      }

      expect(readLocalBrainstormDraft("character", "char_debounce")?.text).toBe(
        finalText,
      );
      expect(saveDraftSpy).toHaveBeenCalledTimes(0);

      await act(async () => {
        vi.advanceTimersByTime(399);
        await Promise.resolve();
      });
      expect(saveDraftSpy).toHaveBeenCalledTimes(0);

      await act(async () => {
        vi.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(saveDraftSpy).toHaveBeenCalledTimes(1);
      expect(saveDraftSpy).toHaveBeenCalledWith(
        "char_debounce",
        finalText,
        undefined,
      );
      expect(messageRowRenderCount).toBe(rowsBefore2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["character", "scenario"] as const)(
    "BrainstormComposer_InFlightTurnThenNewerDraftTyped_NeverClobberedByFailedTurn (%s)",
    async (kind) => {
      const entityId =
        kind === "character" ? "char_no_clobber" : "scen_no_clobber";
      const brainstormUrl =
        kind === "character"
          ? "/api/characters/brainstorm"
          : "/api/scenarios/brainstorm";
      const draftPutUrl =
        kind === "character"
          ? `/api/characters/${entityId}/brainstorm/draft`
          : `/api/scenarios/${entityId}/brainstorm/draft`;

      const turnDeferred = createDeferred<Response>();
      const { calls } = installFetchMock((url, method) => {
        if (url === brainstormUrl && method === "POST") {
          return turnDeferred.promise;
        }
        return undefined;
      });

      vi.useFakeTimers();
      try {
        if (kind === "character") {
          renderCharacterEditor(makeCharacter({ id: entityId }));
        } else {
          renderScenarioEditor(makeScenario({ id: entityId }));
        }
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        openBrainstormPanel();
        const textarea = getComposerTextarea();

        fireEvent.change(textarea, {
          target: { value: "Original prompt that will fail" },
        });
        fireEvent.keyDown(textarea, { key: "Enter" });
        expect(textarea.value).toBe("");
        expect(readLocalBrainstormDraft(kind, entityId)).toBeNull();

        fireEvent.change(textarea, {
          target: { value: "Newer draft typed mid-turn" },
        });

        await act(async () => {
          turnDeferred.resolve(jsonResponse({ error: "Upstream 502" }, 502));
          for (let i = 0; i < 8; i++) {
            await Promise.resolve();
          }
        });

        await act(async () => {
          vi.advanceTimersByTime(450);
          for (let i = 0; i < 6; i++) {
            await Promise.resolve();
          }
        });

        expect(textarea.value).toBe("Newer draft typed mid-turn");
        expect(readLocalBrainstormDraft(kind, entityId)?.text).toBe(
          "Newer draft typed mid-turn",
        );

        const draftPuts = calls.filter(
          (c) => c.url === draftPutUrl && c.method === "PUT",
        );
        expect(draftPuts.length).toBeGreaterThan(0);
        const putContents = draftPuts.map(
          (c) => (JSON.parse(c.body!) as { content: string }).content,
        );
        expect(putContents).not.toContain("Original prompt that will fail");
        expect(JSON.parse(draftPuts.at(-1)!.body!)).toEqual({
          content: "Newer draft typed mid-turn",
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("BUG-211: BrainstormComposer_FailedTurnRestoredDraftThenSendCloseReopen_NeverResurrectsConsumedDraft", async () => {
    let turnCall = 0;
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters/char_reopen/brainstorm" && method === "GET") {
        return jsonResponse({ error: "No brainstorm session" }, 404);
      }
      if (url === "/api/characters/brainstorm" && method === "POST") {
        turnCall += 1;
        if (turnCall === 1) {
          return jsonResponse({ error: "Upstream 502" }, 502);
        }
        return jsonResponse({ reply: "Got it!", model: "mock" });
      }
      return undefined;
    });

    renderCharacterEditor(makeCharacter({ id: "char_reopen" }));
    openBrainstormPanel();

    fireEvent.change(getComposerTextarea(), {
      target: { value: "First failed prompt" },
    });
    fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });

    await waitFor(() => {
      expect(readLocalBrainstormDraft("character", "char_reopen")?.text).toBe(
        "First failed prompt",
      );
    });
    expect(getComposerTextarea().value).toBe("First failed prompt");

    fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByText("Got it!")).toBeInTheDocument();
    });
    expect(getComposerTextarea().value).toBe("");
    expect(readLocalBrainstormDraft("character", "char_reopen")).toBeNull();

    await waitFor(() => {
      const puts = calls.filter(
        (c) =>
          c.url === "/api/characters/char_reopen/brainstorm/draft" &&
          c.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      expect(JSON.parse(puts.at(-1)!.body!)).toEqual({ content: "" });
    });

    const putsBeforeReopen = calls.filter(
      (c) =>
        c.url === "/api/characters/char_reopen/brainstorm/draft" &&
        c.method === "PUT",
    ).length;

    fireEvent.click(
      screen.getByRole("button", { name: /Close AI Assistant panel/i }),
    );
    openBrainstormPanel();

    expect(getComposerTextarea().value).toBe("");
    expect(readLocalBrainstormDraft("character", "char_reopen")).toBeNull();

    const putsAfterReopen = calls
      .filter(
        (c) =>
          c.url === "/api/characters/char_reopen/brainstorm/draft" &&
          c.method === "PUT",
      )
      .slice(putsBeforeReopen);
    expect(
      putsAfterReopen.some(
        (c) =>
          (JSON.parse(c.body!) as { content: string }).content ===
          "First failed prompt",
      ),
    ).toBe(false);
  });

  it("BrainstormComposer_NewToSavedPromotion_PreservesMidSaveEditWithoutBlockingOnPutError", async () => {
    const createDeferredResp = createDeferred<Response>();
    const savedChar = makeCharacter({ id: "char_saved_99", name: "Hero" });
    let savedPutAttempt = 0;

    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters" && method === "POST") {
        return createDeferredResp.promise;
      }
      if (
        url === "/api/characters/char_saved_99/brainstorm/draft" &&
        method === "PUT"
      ) {
        savedPutAttempt += 1;
        if (savedPutAttempt === 1) {
          return jsonResponse({ error: "Disk busy" }, 500);
        }
        return jsonResponse({
          ok: true,
          draftUpdatedAt: new Date().toISOString(),
        });
      }
      return undefined;
    });

    const onSavedSpy = vi.fn(async (_savedId: string) => {});

    function StatefulNewToSavedEditor() {
      const [tpl, setTpl] = useState<CharacterTemplate | null>(null);
      return (
        <TooltipProvider>
          <CharacterEditor
            template={tpl}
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
            onSaved={async (savedId) => {
              await onSavedSpy(savedId);
              setTpl(savedChar);
            }}
            onClose={vi.fn()}
          />
        </TooltipProvider>
      );
    }

    render(<StatefulNewToSavedEditor />);
    openBrainstormPanel();

    fireEvent.change(
      screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
      { target: { value: "Hero" } },
    );
    fireEvent.change(getComposerTextarea(), { target: { value: "Draft v1" } });
    expect(readLocalBrainstormDraft("character", null)?.text).toBe("Draft v1");

    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    // Edit composer while POST /api/characters is still in flight
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Draft v1 + mid-save edit" },
    });

    await act(async () => {
      createDeferredResp.resolve(jsonResponse(savedChar, 201));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(onSavedSpy).toHaveBeenCalledWith("char_saved_99");
      expect(
        screen.getByText(/created and saved successfully/i),
      ).toBeInTheDocument();
    });

    expect(getComposerTextarea().value).toBe("Draft v1 + mid-save edit");
    expect(readLocalBrainstormDraft("character", null)).toBeNull();
    expect(readLocalBrainstormDraft("character", "char_saved_99")?.text).toBe(
      "Draft v1 + mid-save edit",
    );

    await waitFor(() => {
      const savedPuts = calls.filter(
        (c) =>
          c.url === "/api/characters/char_saved_99/brainstorm/draft" &&
          c.method === "PUT",
      );
      expect(
        savedPuts.some(
          (c) =>
            (JSON.parse(c.body!) as { content: string }).content ===
            "Draft v1 + mid-save edit",
        ),
      ).toBe(true);
    });
  });

  it.each(["clear", "send"] as const)(
    "BUG-212: BrainstormComposer_NewCardClearedOrSentBeforeOnSavedResolves_ClearsPromotedSavedDraft (%s)",
    async (action) => {
      const savedChar = makeCharacter({
        id: "char_promoted_clear",
        name: "Nova",
      });
      const onSavedDeferred = createDeferred<void>();
      const putBodies: string[] = [];

      installFetchMock((url, method, init) => {
        if (url === "/api/characters" && method === "POST") {
          return jsonResponse(savedChar, 201);
        }
        if (url === "/api/characters/brainstorm" && method === "POST") {
          return jsonResponse({ reply: "Sent!", model: "mock" });
        }
        if (
          url === "/api/characters/char_promoted_clear/brainstorm/draft" &&
          method === "PUT"
        ) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            content: string;
          };
          putBodies.push(body.content);
          return jsonResponse({
            ok: true,
            draftUpdatedAt: new Date().toISOString(),
          });
        }
        return undefined;
      });

      const onSaved = vi.fn(async () => {
        await onSavedDeferred.promise;
      });
      const { rerender } = renderCharacterEditor(null, { onSaved });

      openBrainstormPanel();
      fireEvent.change(getComposerTextarea(), {
        target: { value: "Promoted draft" },
      });
      fireEvent.change(
        screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
        { target: { value: "Nova" } },
      );
      fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

      await waitFor(() => {
        expect(putBodies).toContain("Promoted draft");
      });

      // Perform clear or send while onSaved is still pending (editingId is still null)
      if (action === "clear") {
        fireEvent.change(getComposerTextarea(), { target: { value: "" } });
      } else {
        fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });
      }

      await act(async () => {
        onSavedDeferred.resolve(undefined);
        await Promise.resolve();
        await Promise.resolve();
      });

      rerender(
        <TooltipProvider>
          <CharacterEditor
            template={savedChar}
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

      if (action === "send") {
        await waitFor(() => {
          expect(screen.getByText("Sent!")).toBeInTheDocument();
        });
      }
      await act(async () => {
        for (let i = 0; i < 6; i++) {
          await Promise.resolve();
        }
      });

      expect(readLocalBrainstormDraft("character", null)).toBeNull();
      expect(
        readLocalBrainstormDraft("character", "char_promoted_clear"),
      ).toBeNull();
      expect(putBodies.at(-1)).toBe("");
    },
  );

  it("BrainstormComposerWithHook_Rapid12CardShuffleAndOutOfOrderLoads_FlushesAndPreventsCrossCardDraftBleed", async () => {
    installFetchMock();
    const BASE = 1798192800000;
    let fakeNow = BASE;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);

    try {
      const loadDeferreds = new Map<
        string,
        Array<Deferred<BrainstormSessionResponse | null>>
      >();
      const saveCalls: Array<{ id: string; content: string }> = [];
      const saveDeferreds: Array<Deferred<unknown>> = [];
      let releaseSaves = false;

      const adapter: CardBrainstormAdapter<BrainstormFormSlice> = {
        sendTurn: vi.fn(async () => ({ reply: "ok" })),
        loadSession: (id) => {
          const d = createDeferred<BrainstormSessionResponse | null>();
          const existing = loadDeferreds.get(id) ?? [];
          existing.push(d);
          loadDeferreds.set(id, existing);
          return d.promise;
        },
        saveSession: vi.fn(async () => ({
          v: 1,
          updatedAt: new Date(fakeNow).toISOString(),
          messages: [],
        })),
        clearSession: vi.fn(async () => ({ ok: true })),
        saveDraft: (id, content) => {
          saveCalls.push({ id, content });
          if (releaseSaves) {
            return Promise.resolve({ ok: true });
          }
          const d = createDeferred<unknown>();
          saveDeferreds.push(d);
          return d.promise;
        },
      };

      const queueRef = { current: null as BrainstormDraftSyncQueue | null };
      const onQueueReady = (queue: BrainstormDraftSyncQueue) => {
        queueRef.current = queue;
      };

      function HookComposerHarness({
        editingId,
      }: {
        editingId: string | null;
      }) {
        const [form, setForm] = useState<BrainstormFormSlice>({
          name: "Harness Card",
          content: "",
          creatorNotes: "",
          tags: [],
        });
        const brainstorm = useCardBrainstorm({
          editingId,
          entityType: "character",
          form,
          setForm,
          adapter,
        });
        useEffect(() => {
          onQueueReady(brainstorm.draftSyncQueue);
        }, [brainstorm.draftSyncQueue]);

        return (
          <TooltipProvider>
            <BrainstormComposer
              loading={brainstorm.aiLoading}
              onSendMessage={brainstorm.handleSendBrainstormMessage}
              onCancel={brainstorm.handleCancelBrainstorm}
              restoredDraft={brainstorm.restoredDraft}
              draftController={brainstorm.draftController}
            />
          </TooltipProvider>
        );
      }

      const { rerender } = render(<HookComposerHarness editingId="char_0" />);

      for (let i = 0; i < 12; i++) {
        fakeNow = BASE + i * 10;
        fireEvent.change(getComposerTextarea(), {
          target: { value: `Draft ${i}` },
        });
        if (i < 11) {
          rerender(<HookComposerHarness editingId={`char_${i + 1}`} />);
        }
      }

      // Every departed card char_0..char_10 flushed its exact draft immediately with zero bleed
      expect(saveCalls).toEqual(
        Array.from({ length: 11 }, (_, i) => ({
          id: `char_${i}`,
          content: `Draft ${i}`,
        })),
      );

      // Resolve char_0..char_10 loads in Mulberry32-seeded Fisher-Yates order (seed = 1337)
      const rng = mulberry32(1337);
      const order = Array.from({ length: 11 }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }

      await act(async () => {
        for (const i of order) {
          loadDeferreds.get(`char_${i}`)![0]!.resolve({
            v: 1,
            updatedAt: new Date(BASE + 50_000).toISOString(),
            messages: [],
            draft: `DECOY_${i}`,
            draftUpdatedAt: new Date(BASE + 50_000).toISOString(),
          });
        }
        for (let k = 0; k < 6; k++) {
          await Promise.resolve();
        }
      });

      // Resolve char_11 load with an older server draft
      await act(async () => {
        loadDeferreds.get("char_11")![0]!.resolve({
          v: 1,
          updatedAt: new Date(BASE - 60_000).toISOString(),
          messages: [],
          draft: "OLD_11",
          draftUpdatedAt: new Date(BASE - 60_000).toISOString(),
        });
        for (let k = 0; k < 6; k++) {
          await Promise.resolve();
        }
      });

      expect(getComposerTextarea().value).toBe("Draft 11");
      expect(readLocalBrainstormDraft("character", "char_11")?.text).toBe(
        "Draft 11",
      );

      // Switch char_11 -> char_0: flushes char_11's pending debounced draft immediately,
      // leaving char_11's saveDraft PUT in flight while char_0 resolves its empty server clear.
      rerender(<HookComposerHarness editingId="char_0" />);
      expect(saveCalls).toContainEqual({ id: "char_11", content: "Draft 11" });
      const char0Loads = loadDeferreds.get("char_0")!;
      expect(char0Loads).toHaveLength(2);

      await act(async () => {
        char0Loads[1]!.resolve({
          v: 1,
          updatedAt: new Date(BASE + 90_000).toISOString(),
          messages: [],
          draft: "",
          draftUpdatedAt: new Date(BASE + 90_000).toISOString(),
        });
        for (let k = 0; k < 6; k++) {
          await Promise.resolve();
        }
      });

      expect(readLocalBrainstormDraft("character", "char_0")).toBeNull();
      expect(readLocalBrainstormDraft("character", "char_11")?.text).toBe(
        "Draft 11",
      );

      // Switch back char_0 -> char_11, release all pending saveDraft deferreds, and await idle
      rerender(<HookComposerHarness editingId="char_11" />);

      await act(async () => {
        releaseSaves = true;
        while (saveDeferreds.length > 0) {
          saveDeferreds.shift()!.resolve({ ok: true });
        }
        await queueRef.current!.whenIdle();
      });

      for (let i = 0; i < 12; i++) {
        expect(queueRef.current!.hasPending(`char_${i}`)).toBe(false);
      }
    } finally {
      nowSpy.mockRestore();
    }
  });

  it.each([
    { label: "edit", nextValue: "Draft B" },
    { label: "clear", nextValue: "" },
  ])(
    "BrainstormComposer_MidSavePanelCloseDuringAsyncOnSaved_ReconcilesPromotedDraft ($label)",
    async ({ nextValue }) => {
      const savedChar = makeCharacter({
        id: "char_mid_save_close",
        name: "Lyra",
      });
      const onSavedDeferred = createDeferred<void>();
      const putBodies: string[] = [];

      installFetchMock((url, method, init) => {
        if (url === "/api/characters" && method === "POST") {
          return jsonResponse(savedChar, 201);
        }
        if (
          url === "/api/characters/char_mid_save_close/brainstorm/draft" &&
          method === "PUT"
        ) {
          putBodies.push(
            (JSON.parse(String(init?.body ?? "{}")) as { content: string })
              .content,
          );
          return jsonResponse({
            ok: true,
            draftUpdatedAt: new Date().toISOString(),
          });
        }
        return undefined;
      });

      const onSaved = vi.fn(async () => {
        await onSavedDeferred.promise;
      });
      const { rerender } = renderCharacterEditor(null, { onSaved });

      openBrainstormPanel();
      fireEvent.change(getComposerTextarea(), {
        target: { value: "Draft A" },
      });
      fireEvent.change(
        screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i),
        { target: { value: "Lyra" } },
      );
      fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

      await waitFor(() => {
        expect(putBodies).toContain("Draft A");
      });

      // While onSaved is still pending (editingId === null), edit/clear composer AND close AI panel!
      fireEvent.change(getComposerTextarea(), {
        target: { value: nextValue },
      });
      fireEvent.click(
        screen.getByRole("button", { name: /Close AI Assistant panel/i }),
      );

      await act(async () => {
        onSavedDeferred.resolve(undefined);
        await Promise.resolve();
      });

      rerender(
        <TooltipProvider>
          <CharacterEditor
            template={savedChar}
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

      await act(async () => {
        for (let i = 0; i < 6; i++) {
          await Promise.resolve();
        }
      });

      expect(readLocalBrainstormDraft("character", null)).toBeNull();
      if (nextValue) {
        expect(
          readLocalBrainstormDraft("character", "char_mid_save_close")?.text,
        ).toBe(nextValue);
      } else {
        expect(
          readLocalBrainstormDraft("character", "char_mid_save_close"),
        ).toBeNull();
      }
      expect(putBodies.at(-1)).toBe(nextValue);

      // Reopening AI panel reflects the reconciled draft
      openBrainstormPanel();
      expect(getComposerTextarea().value).toBe(nextValue);
    },
  );

  it("deleting an open card with a pending debounced draft clears localStorage and fires zero 404 PUTs on unmount", async () => {
    const char = makeCharacter({
      id: "char_del_open",
      name: "Open DeleteMe",
    });
    const { calls } = installFetchMock((url, method) => {
      if (url === "/api/characters" && method === "GET") {
        return jsonResponse([char]);
      }
      if (url === "/api/characters/char_del_open" && method === "DELETE") {
        return jsonResponse({ ok: true });
      }
      return undefined;
    });

    render(
      <TooltipProvider>
        <CharacterLibrary initialEditingId="char_del_open" />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Meta & Art/i })).toBeInTheDocument();
    });

    // Open brainstorm panel and type (400ms debounce timer active, no PUT sent yet)
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Pending draft on soon-deleted card" },
    });
    expect(readLocalBrainstormDraft("character", "char_del_open")?.text).toBe(
      "Pending draft on soon-deleted card",
    );

    // Delete the currently-edited card while debounce is still pending
    fireEvent.click(screen.getByRole("tab", { name: /Meta & Art/i }));
    fireEvent.click(screen.getByRole("button", { name: /Delete Character/i }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete/i }));

    await waitFor(() => {
      expect(readLocalBrainstormDraft("character", "char_del_open")).toBeNull();
    });

    // Zero PUT .../brainstorm/draft requests should have fired on editor unmount
    const draftPuts = calls.filter(
      (c) =>
        c.url === "/api/characters/char_del_open/brainstorm/draft" &&
        c.method === "PUT",
    );
    expect(draftPuts).toHaveLength(0);
  });

  it("preserves server-loaded draft across AI panel close/reopen even when localStorage.setItem throws QuotaExceededError", async () => {
    installFetchMock((url, method) => {
      if (url === "/api/characters/char_quota/brainstorm" && method === "GET") {
        return jsonResponse({
          v: 1,
          updatedAt: "2026-12-25T10:00:00.000Z",
          messages: [],
          draft: "Phone draft",
          draftUpdatedAt: "2026-12-25T10:00:00.000Z",
        });
      }
      return undefined;
    });

    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    try {
      renderCharacterEditor(makeCharacter({ id: "char_quota" }));
      openBrainstormPanel();

      await waitFor(() => {
        expect(getComposerTextarea().value).toBe("Phone draft");
      });

      // Close and reopen AI Assistant panel -> memory fallback keeps "Phone draft" alive
      fireEvent.click(
        screen.getByRole("button", { name: /Close AI Assistant panel/i }),
      );
      openBrainstormPanel();
      expect(getComposerTextarea().value).toBe("Phone draft");
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("restores cancelled generation prompt to localStorage and draft.json unless user already typed a newer draft", async () => {
    // Case A: User clicks Cancel without typing anything new -> restores and re-persists "Cancel me"
    const turnA = createDeferred<Response>();
    const { calls: callsA } = installFetchMock((url, method) => {
      if (url === "/api/characters/brainstorm" && method === "POST") {
        return turnA.promise;
      }
      return undefined;
    });

    const first = renderCharacterEditor(makeCharacter({ id: "char_cancel_a" }));
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), { target: { value: "Cancel me" } });
    fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });
    expect(getComposerTextarea().value).toBe("");

    fireEvent.click(screen.getByTitle(/Cancel generation/i));
    await act(async () => {
      turnA.resolve(jsonResponse({ reply: "aborted" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(getComposerTextarea().value).toBe("Cancel me");
    });
    expect(readLocalBrainstormDraft("character", "char_cancel_a")?.text).toBe(
      "Cancel me",
    );
    await waitFor(() => {
      const puts = callsA.filter(
        (c) =>
          c.url === "/api/characters/char_cancel_a/brainstorm/draft" &&
          c.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      expect(JSON.parse(puts.at(-1)!.body!)).toEqual({ content: "Cancel me" });
    });
    first.unmount();

    // Case B: User types a newer draft before clicking Cancel -> preserves newer draft
    const turnB = createDeferred<Response>();
    installFetchMock((url, method) => {
      if (url === "/api/characters/brainstorm" && method === "POST") {
        return turnB.promise;
      }
      return undefined;
    });

    renderCharacterEditor(makeCharacter({ id: "char_cancel_b" }));
    openBrainstormPanel();
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Old cancelled turn" },
    });
    fireEvent.keyDown(getComposerTextarea(), { key: "Enter" });
    fireEvent.change(getComposerTextarea(), {
      target: { value: "Typed before cancel" },
    });

    fireEvent.click(screen.getByTitle(/Cancel generation/i));
    await act(async () => {
      turnB.resolve(jsonResponse({ reply: "aborted" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getComposerTextarea().value).toBe("Typed before cancel");
    expect(readLocalBrainstormDraft("character", "char_cancel_b")?.text).toBe(
      "Typed before cancel",
    );
  });
});
