import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  createRef,
  type ErrorInfo,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  onProvidersUpdated,
  setActiveProviderConnection,
} from "../../src/client/api/providers";
import {
  applyTheme,
  MESSAGE_FONT_SIZE_VALUES,
  onTagTaxonomyUpdated,
  onThemeApplied,
  onViewPreferencesUpdated,
  updateTagTaxonomy,
  updateViewPreferences,
} from "../../src/client/api/settings";
import { resetAdoptionCache } from "../../src/client/api/settingsAdoption";
import { ErrorBoundary } from "../../src/client/components/common/ErrorBoundary/ErrorBoundary";
import { ChatSettingsPanel } from "../../src/client/components/settings/ChatSettingsPanel";
import {
  createPreferencesStore,
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import type {
  ExportFormat,
  ThemeMode,
  ViewPreferences,
} from "../../src/schemas";

class CustomBoomError extends Error {
  constructor() {
    super("");
    this.name = "CustomBoomError";
  }
}

function ThrowError({ error }: { error: Error }): ReactNode {
  throw error;
}

function ThrowEmptyString(): ReactNode {
  throw "";
}

function ControlledThrower({
  broken,
  message,
}: {
  broken: boolean;
  message: string;
}) {
  if (broken) {
    throw new Error(message);
  }
  return <div>Healthy: {message}</div>;
}

function PlayChild({
  broken,
  onRender,
  onUnmount,
  onBreak,
}: {
  broken: boolean;
  onRender: () => void;
  onUnmount: () => void;
  onBreak: () => void;
}) {
  const onUnmountRef = useRef(onUnmount);
  onUnmountRef.current = onUnmount;

  onRender();
  useEffect(() => {
    return () => {
      onUnmountRef.current();
    };
  }, []);

  if (broken) {
    throw new Error("Play view exploded");
  }

  return (
    <div>
      <span>Play View Active</span>
      <button type="button" onClick={onBreak}>
        Trigger Play Error
      </button>
    </div>
  );
}

function HomeChild({ onRender }: { onRender: () => void }) {
  onRender();
  return <div>Safe Home Content</div>;
}

function ReturnHomeOrderHarness({
  boundaryRef,
  callOrder,
  onPlayRender,
  onPlayUnmount,
  onBoundaryError,
  isBoundaryErrorStillActive,
}: {
  boundaryRef: RefObject<ErrorBoundary | null>;
  callOrder: string[];
  onPlayRender: () => void;
  onPlayUnmount: () => void;
  onBoundaryError: (error: Error, info: ErrorInfo) => void;
  isBoundaryErrorStillActive: () => boolean;
}) {
  const [view, setView] = useState<"play" | "home">("play");
  const [playBroken, setPlayBroken] = useState(false);

  return (
    <ErrorBoundary
      ref={boundaryRef}
      onError={onBoundaryError}
      onReturnHome={() => {
        callOrder.push("onReturnHome");
        if (isBoundaryErrorStillActive()) {
          callOrder.push("error-active-during-onReturnHome");
        }
        setView("home");
      }}
    >
      {view === "play" ? (
        <PlayChild
          broken={playBroken}
          onRender={onPlayRender}
          onUnmount={onPlayUnmount}
          onBreak={() => setPlayBroken(true)}
        />
      ) : (
        <HomeChild onRender={() => callOrder.push("render:home")} />
      )}
    </ErrorBoundary>
  );
}

function resetDocumentElementState(): void {
  const root = document.documentElement;
  root.removeAttribute("data-message-font-size");
  root.removeAttribute("data-theme");
  root.removeAttribute("data-adapt-display-light");
  root.removeAttribute("data-avatar-shape");
  root.removeAttribute("data-cover-aspect");
  root.removeAttribute("data-landscape-card-width");

  const customProps: string[] = [];
  for (let i = 0; i < root.style.length; i += 1) {
    const prop = root.style[i];
    if (prop?.startsWith("--")) {
      customProps.push(prop);
    }
  }
  for (const prop of customProps) {
    root.style.removeProperty(prop);
  }
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function buildSeededLibraryPatch(
  nextRand: () => number,
): NonNullable<ViewPreferences["library"]> {
  const patch: NonNullable<ViewPreferences["library"]> = {};
  const viewModes = ["portrait", "list", "grid"] as const;
  const sortBys = ["name", "createdAt", "updatedAt"] as const;
  const sortDirs = ["asc", "desc"] as const;
  const shelfViews = ["grid", "list"] as const;

  if (nextRand() < 0.5) {
    patch.viewMode = viewModes[Math.floor(nextRand() * viewModes.length)];
  }
  if (nextRand() < 0.5) {
    patch.sortBy = sortBys[Math.floor(nextRand() * sortBys.length)];
  }
  if (nextRand() < 0.5) {
    patch.sortDir = sortDirs[Math.floor(nextRand() * sortDirs.length)];
  }
  if (nextRand() < 0.4) {
    patch.search = `query-${Math.floor(nextRand() * 10)}`;
  }
  if (nextRand() < 0.35) {
    patch.collapsedCategories = [`cat-${Math.floor(nextRand() * 4)}`];
  }
  if (nextRand() < 0.35) {
    patch.playthroughViewMode =
      shelfViews[Math.floor(nextRand() * shelfViews.length)];
  }
  if (nextRand() < 0.35) {
    patch.characterShowAllTags = nextRand() < 0.5;
  }

  return patch;
}

function buildSeededStoragePatch(
  nextRand: () => number,
): NonNullable<ViewPreferences["storage"]> {
  const patch: NonNullable<ViewPreferences["storage"]> = {};
  const formats: ExportFormat[] = ["webp", "png", "json"];

  if (nextRand() < 0.6) {
    patch.exportFormat = formats[Math.floor(nextRand() * formats.length)];
  }
  if (nextRand() < 0.6) {
    patch.alwaysAskExportFormat = nextRand() < 0.5;
  }

  return patch;
}

afterEach(() => {
  cleanup();
  resetPreferencesStore();
  resetAdoptionCache();
  localStorage.clear();
  resetDocumentElementState();
  vi.restoreAllMocks();
});

describe("Phase 6C UI resilience", () => {
  it("ErrorBoundary_RecoveryOrderingConditionalButtonsAndEmptyErrorDetails", () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      // 1. Default fallback text, conditional button visibility, and onError signature
      const onErrorDefault = vi.fn<(error: Error, info: ErrorInfo) => void>();
      const boom = new Error("Scene explosion");

      render(
        <ErrorBoundary onError={onErrorDefault}>
          <ThrowError error={boom} />
        </ErrorBoundary>,
      );

      expect(onErrorDefault).toHaveBeenCalledTimes(1);
      const [caughtError, errorInfo] = onErrorDefault.mock.calls[0];
      expect(caughtError).toBe(boom);
      expect(typeof errorInfo.componentStack).toBe("string");
      expect((errorInfo.componentStack ?? "").length).toBeGreaterThan(0);

      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      expect(
        screen.getByText(
          "An unexpected display error occurred in this view. Your saved data is safe on disk.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Try Again" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Return Home" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Reload App" })).toBeNull();

      cleanup();

      // 2. Custom fallbackTitle/fallbackDescription and showReload + onReturnHome visibility
      render(
        <ErrorBoundary
          fallbackTitle="Custom Scene Crash"
          fallbackDescription="Custom recovery description."
          onReturnHome={vi.fn()}
          showReload
          onError={vi.fn()}
        >
          <ThrowError error={new Error("Custom boom")} />
        </ErrorBoundary>,
      );

      expect(screen.getByText("Custom Scene Crash")).toBeInTheDocument();
      expect(
        screen.getByText("Custom recovery description."),
      ).toBeInTheDocument();
      expect(screen.queryByText("Something went wrong")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Try Again" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Return Home" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Reload App" }),
      ).toBeInTheDocument();

      cleanup();

      render(
        <ErrorBoundary showReload onError={vi.fn()}>
          <ThrowError error={new Error("Reload only")} />
        </ErrorBoundary>,
      );

      expect(screen.queryByRole("button", { name: "Return Home" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Reload App" }),
      ).toBeInTheDocument();

      cleanup();

      // 3. Recovery ordering: onReturnHome sets view="home" BEFORE clearing boundary error
      const boundaryRef = createRef<ErrorBoundary>();
      const callOrder: string[] = [];
      let playRenderCount = 0;
      let playUnmountCount = 0;
      let boundaryErrorCount = 0;
      let checkErrorStillActive = () => false;

      render(
        <ReturnHomeOrderHarness
          boundaryRef={boundaryRef}
          callOrder={callOrder}
          onPlayRender={() => {
            playRenderCount += 1;
          }}
          onPlayUnmount={() => {
            playUnmountCount += 1;
          }}
          onBoundaryError={() => {
            boundaryErrorCount += 1;
          }}
          isBoundaryErrorStillActive={() => checkErrorStillActive()}
        />,
      );

      expect(screen.getByText("Play View Active")).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "Trigger Play Error" }),
      );

      expect(boundaryErrorCount).toBe(1);
      expect(playUnmountCount).toBe(1);
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reload App" })).toBeNull();

      const boundary = boundaryRef.current;
      expect(boundary).not.toBeNull();
      if (!boundary) {
        throw new Error("Expected ErrorBoundary ref to be attached");
      }

      const setStateSpy = vi.spyOn(boundary, "setState");
      checkErrorStillActive = () =>
        setStateSpy.mock.calls.length === 0 && boundary.state.error !== null;

      const playRendersBeforeReturnHome = playRenderCount;
      const orderStartIndex = callOrder.length;

      fireEvent.click(screen.getByRole("button", { name: "Return Home" }));

      expect(setStateSpy).toHaveBeenCalledTimes(1);
      expect(setStateSpy).toHaveBeenCalledWith({ hasError: false, error: null });
      expect(callOrder.slice(orderStartIndex)).toEqual([
        "onReturnHome",
        "error-active-during-onReturnHome",
        "render:home",
      ]);
      expect(playRenderCount).toBe(playRendersBeforeReturnHome);
      expect(boundaryErrorCount).toBe(1);
      expect(screen.getByText("Safe Home Content")).toBeInTheDocument();
      expect(screen.queryByText("Something went wrong")).toBeNull();

      cleanup();

      // 4. Empty message errors expose Details button and reveal error name in <pre>
      const emptyDefaultView = render(
        <ErrorBoundary onError={vi.fn()}>
          <ThrowError error={new Error("")} />
        </ErrorBoundary>,
      );

      const defaultDetailsBtn = screen.getByRole("button", { name: "Details" });
      expect(defaultDetailsBtn).toBeInTheDocument();
      expect(emptyDefaultView.container.querySelector("pre")).toBeNull();
      fireEvent.click(defaultDetailsBtn);
      const defaultPre = emptyDefaultView.container.querySelector("pre");
      expect(defaultPre).not.toBeNull();
      expect(defaultPre?.textContent).toBe("Error");

      cleanup();

      const customEmptyView = render(
        <ErrorBoundary onError={vi.fn()}>
          <ThrowError error={new CustomBoomError()} />
        </ErrorBoundary>,
      );

      const customDetailsBtn = screen.getByRole("button", { name: "Details" });
      expect(customDetailsBtn).toBeInTheDocument();
      expect(customEmptyView.container.querySelector("pre")).toBeNull();
      fireEvent.click(customDetailsBtn);
      const customPre = customEmptyView.container.querySelector("pre");
      expect(customPre).not.toBeNull();
      expect(customPre?.textContent).toBe("CustomBoomError");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("BUG-075: ErrorBoundary_FalsyPrimitiveThrow_RendersFallbackInsteadOfLooping", () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const onError = vi.fn();

      render(
        <ErrorBoundary onError={onError}>
          <ThrowEmptyString />
        </ErrorBoundary>,
      );

      expect(onError).toHaveBeenCalled();
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("ErrorBoundary_ResetKeysObjectIsEdgesAndRepeatedThrows", () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const onError = vi.fn<(error: Error, info: ErrorInfo) => void>();
      const onReset = vi.fn();

      // 1. Throw "Boom 1"
      const { rerender } = render(
        <ErrorBoundary
          resetKeys={["slot-a", Number.NaN]}
          onReset={onReset}
          onError={onError}
        >
          <ControlledThrower broken message="Boom 1" />
        </ErrorBoundary>,
      );

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0].message).toBe("Boom 1");
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();

      // 2. Click "Try Again" while still broken -> calls onReset and re-catches
      fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(2);
      expect(onError.mock.calls[1]?.[0].message).toBe("Boom 1");
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();

      // 3. New array ref with same Object.is values (including NaN) stays caught even when fixed
      rerender(
        <ErrorBoundary
          resetKeys={["slot-a", Number.NaN]}
          onReset={onReset}
          onError={onError}
        >
          <ControlledThrower broken={false} message="Boom 1" />
        </ErrorBoundary>,
      );
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      expect(screen.queryByText("Healthy: Boom 1")).toBeNull();
      expect(onError).toHaveBeenCalledTimes(2);

      // 4. Transition to [0] while broken, stay caught on new [0], then auto-recover on [-0] when fixed
      rerender(
        <ErrorBoundary resetKeys={[0]} onReset={onReset} onError={onError}>
          <ControlledThrower broken message="Boom 1" />
        </ErrorBoundary>,
      );
      expect(onError).toHaveBeenCalledTimes(3);
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();

      rerender(
        <ErrorBoundary resetKeys={[0]} onReset={onReset} onError={onError}>
          <ControlledThrower broken={false} message="Boom 1" />
        </ErrorBoundary>,
      );
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      expect(screen.queryByText("Healthy: Boom 1")).toBeNull();

      rerender(
        <ErrorBoundary resetKeys={[-0]} onReset={onReset} onError={onError}>
          <ControlledThrower broken={false} message="Boom 1" />
        </ErrorBoundary>,
      );
      expect(screen.queryByText("Something went wrong")).toBeNull();
      expect(screen.getByText("Healthy: Boom 1")).toBeInTheDocument();

      // 5. Move resetKeys to [] while healthy, then throw "Boom 2" with unchanged resetKeys={[]}
      rerender(
        <ErrorBoundary resetKeys={[]} onReset={onReset} onError={onError}>
          <ControlledThrower broken={false} message="Boom 2" />
        </ErrorBoundary>,
      );
      rerender(
        <ErrorBoundary resetKeys={[]} onReset={onReset} onError={onError}>
          <ControlledThrower broken message="Boom 2" />
        </ErrorBoundary>,
      );
      expect(onError).toHaveBeenCalledTimes(4);
      expect(onError.mock.calls[3]?.[0].message).toBe("Boom 2");
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();

      // 6. New empty array ref [] stays caught
      rerender(
        <ErrorBoundary resetKeys={[]} onReset={onReset} onError={onError}>
          <ControlledThrower broken={false} message="Boom 2" />
        </ErrorBoundary>,
      );
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      expect(screen.queryByText("Healthy: Boom 2")).toBeNull();

      // 7. Length change ["a"] auto-recovers
      rerender(
        <ErrorBoundary resetKeys={["a"]} onReset={onReset} onError={onError}>
          <ControlledThrower broken={false} message="Boom 2" />
        </ErrorBoundary>,
      );
      expect(screen.queryByText("Something went wrong")).toBeNull();
      expect(screen.getByText("Healthy: Boom 2")).toBeInTheDocument();

      // 8. Flip broken -> catches "Boom 3"
      rerender(
        <ErrorBoundary resetKeys={["a"]} onReset={onReset} onError={onError}>
          <ControlledThrower broken message="Boom 3" />
        </ErrorBoundary>,
      );
      expect(onError).toHaveBeenCalledTimes(5);
      expect(onError.mock.calls[4]?.[0].message).toBe("Boom 3");
      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("BUG-076: ErrorBoundary_NavigatingToBrokenViewWithChangedResetKeys_DoesNotDoubleThrow", () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const onError = vi.fn<(error: Error, info: ErrorInfo) => void>();

      const { rerender } = render(
        <ErrorBoundary resetKeys={["route-a"]} onError={onError}>
          <ControlledThrower broken={false} message="Route A" />
        </ErrorBoundary>,
      );
      expect(screen.getByText("Healthy: Route A")).toBeInTheDocument();

      // Navigating from healthy Route A to throwing Route B changes resetKeys in the same commit
      rerender(
        <ErrorBoundary resetKeys={["route-b"]} onError={onError}>
          <ControlledThrower broken message="Broken Route B" />
        </ErrorBoundary>,
      );

      expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      // Should catch once, not immediately reset in componentDidUpdate and throw a second time
      expect(onError).toHaveBeenCalledTimes(1);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("ChatSettingsPanel_ZeroPropStoreBindingDomFontSyncHydrationAndPropOverrides", async () => {
    resetPreferencesStore();
    resetAdoptionCache();
    localStorage.clear();
    resetDocumentElementState();

    const fetchCalls: Array<{
      url: string;
      method: string;
      body: string | null;
    }> = [];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        const body = typeof init?.body === "string" ? init.body : null;
        fetchCalls.push({ url, method, body });

        if (url === "/api/settings/preferences" && method === "GET") {
          return new Response(
            JSON.stringify({
              preferences: {
                chat: {
                  showDebug: false,
                  autoScrollBehavior: "bottom",
                },
              },
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        if (url === "/api/settings/preferences" && method === "PUT") {
          const parsed = body ? (JSON.parse(body) as ViewPreferences) : {};
          return new Response(JSON.stringify({ preferences: parsed }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }

        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });

    try {
      // 1. Zero-prop defaults
      render(<ChatSettingsPanel />);

      const showChoicesCheckbox = screen.getByRole("checkbox", {
        name: /Show Choices/i,
      });
      expect(showChoicesCheckbox).toBeChecked();

      const standardButton = screen.getByRole("button", {
        name: /^Standard\b/i,
      });
      expect(standardButton).toHaveAttribute("aria-pressed", "true");

      // 2. Click "Show Choices" -> updates store & sends PUT /api/settings/preferences
      fireEvent.click(showChoicesCheckbox);
      expect(preferencesStore.getState().chat.choicesEnabled).toBe(false);
      expect(showChoicesCheckbox).not.toBeChecked();
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toEqual({
        url: "/api/settings/preferences",
        method: "PUT",
        body: '{"chat":{"choicesEnabled":false}}',
      });

      // 3. Click "Large" font button -> syncs DOM attribute & CSS custom property
      const largeButton = screen.getByRole("button", { name: /^Large\b/i });
      fireEvent.click(largeButton);
      expect(
        document.documentElement.getAttribute("data-message-font-size"),
      ).toBe("lg");
      expect(
        document.documentElement.style.getPropertyValue(
          "--chat-message-font-size",
        ),
      ).toBe(MESSAGE_FONT_SIZE_VALUES.lg);
      expect(largeButton).toHaveAttribute("aria-pressed", "true");

      // Flush pending async preference PUT microtasks before hydration
      await act(async () => {});

      // 4. Hydrate store -> updates untouched preferences in UI
      await act(async () => {
        await preferencesStore.getState().hydratePreferences();
      });

      const showDebugCheckbox = screen.getByRole("checkbox", {
        name: /Show Debug Accordion/i,
      });
      expect(showDebugCheckbox).not.toBeChecked();

      const bottomScrollButton = screen.getByRole("button", {
        name: /^Bottom of Message\b/i,
      });
      expect(bottomScrollButton).toHaveAttribute("aria-pressed", "true");

      // 5. Explicit prop override while store has choicesEnabled: true
      cleanup();
      resetPreferencesStore();
      fetchCalls.length = 0;
      fetchSpy.mockClear();
      expect(preferencesStore.getState().chat.choicesEnabled).toBe(true);

      const setChoicesSpy = vi.fn<(enabled: boolean) => void>();
      render(
        <ChatSettingsPanel
          choicesEnabled={false}
          setChoicesEnabled={setChoicesSpy}
        />,
      );

      const overrideCheckbox = screen.getByRole("checkbox", {
        name: /Show Choices/i,
      });
      expect(overrideCheckbox).not.toBeChecked();

      fireEvent.click(overrideCheckbox);
      expect(setChoicesSpy).toHaveBeenCalledTimes(1);
      expect(setChoicesSpy).toHaveBeenCalledWith(true);
      expect(preferencesStore.getState().chat.choicesEnabled).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await act(async () => {});
      fetchSpy.mockRestore();
      resetPreferencesStore();
      resetAdoptionCache();
      localStorage.clear();
      resetDocumentElementState();
    }
  });

  it("apiObserversThemeMediaListenerAndPatchOracle_ZeroLeaksAndExactMerge", async () => {
    const originalMatchMedia = window.matchMedia;

    let currentMedia = "(prefers-color-scheme: light)";
    const changeListeners = new Set<unknown>();
    const fakeMediaQueryList: MediaQueryList = {
      matches: false,
      get media() {
        return currentMedia;
      },
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener(
        type: string,
        listener:
          | EventListenerOrEventListenerObject
          | ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown)
          | null,
      ) {
        if (type === "change" && listener) {
          changeListeners.add(listener);
        }
      },
      removeEventListener(
        type: string,
        listener:
          | EventListenerOrEventListenerObject
          | ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown)
          | null,
      ) {
        if (type === "change" && listener) {
          changeListeners.delete(listener);
        }
      },
      dispatchEvent: () => true,
    };

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => {
        currentMedia = query;
        return fakeMediaQueryList;
      }),
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;

        if (url === "/api/settings/preferences") {
          return new Response(JSON.stringify({ preferences: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }

        if (url === "/api/settings/tag-taxonomy") {
          return new Response(
            JSON.stringify({
              tagTaxonomy: { customCategories: [], tagOverrides: {} },
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        if (url.startsWith("/api/settings/providers/")) {
          return new Response(
            JSON.stringify({
              activeTextProviderId: "prov-1",
              activeImageProviderId: "",
              connections: [],
              warnings: [],
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });

    try {
      // 1. 300 rapid subscribe/unsubscribe cycles across all 4 API observers
      let leakedCount = 0;

      for (let i = 0; i < 300; i += 1) {
        const unsubPrefs = onViewPreferencesUpdated(() => {
          leakedCount += 1;
        });
        const unsubTax = onTagTaxonomyUpdated(() => {
          leakedCount += 1;
        });
        const unsubTheme = onThemeApplied(() => {
          leakedCount += 1;
        });
        const unsubProv = onProvidersUpdated(() => {
          leakedCount += 1;
        });

        unsubPrefs();
        unsubTax();
        unsubTheme();
        unsubProv();
      }

      await updateViewPreferences({ chat: { choicesEnabled: true } });
      await updateTagTaxonomy({ customCategories: [], tagOverrides: {} });
      applyTheme({ themeMode: "dark" });
      await setActiveProviderConnection("prov-1");

      expect(leakedCount).toBe(0);

      // 2. 60 rapid applyTheme transitions across "system", "dark", "light"
      const modeCycle: ThemeMode[] = [
        "system",
        "system",
        "dark",
        "system",
        "light",
        "system",
        "system",
        "light",
        "dark",
        "system",
        "dark",
        "light",
      ];
      const transitions: ThemeMode[] = [];
      for (let rep = 0; rep < 5; rep += 1) {
        transitions.push(...modeCycle);
      }
      expect(transitions).toHaveLength(60);

      let prevMode: ThemeMode = "dark";
      let consecutiveSystemCalls = 0;

      for (const mode of transitions) {
        applyTheme({ themeMode: mode });
        expect(changeListeners.size).toBeLessThanOrEqual(1);
        if (mode === "system") {
          expect(changeListeners.size).toBe(1);
          if (prevMode === "system") {
            consecutiveSystemCalls += 1;
          }
        } else {
          expect(changeListeners.size).toBe(0);
        }
        prevMode = mode;
      }
      expect(consecutiveSystemCalls).toBeGreaterThan(0);

      // Cleanly clear active system listener before restoring matchMedia
      applyTheme({ themeMode: "dark" });
      expect(changeListeners.size).toBe(0);

      // 3. 400 deterministic seeded applyViewPreferencesPatch calls verified against reference oracle
      const isolatedStore = createPreferencesStore();
      const nextRand = createSeededRng(42);

      let oracleLibrary: NonNullable<ViewPreferences["library"]> | null = null;
      let oracleLibraryRev = 0;
      let oracleStorage: NonNullable<ViewPreferences["storage"]> | null = null;
      let oracleStorageRev = 0;

      for (let step = 0; step < 400; step += 1) {
        const variant = Math.floor(nextRand() * 4);
        let patch: ViewPreferences;

        if (variant === 0) {
          patch =
            nextRand() < 0.5
              ? {}
              : { chat: { choicesEnabled: nextRand() < 0.5 } };
        } else if (variant === 1) {
          patch = { library: buildSeededLibraryPatch(nextRand) };
        } else if (variant === 2) {
          patch = { storage: buildSeededStoragePatch(nextRand) };
        } else {
          patch = {
            library: buildSeededLibraryPatch(nextRand),
            storage: buildSeededStoragePatch(nextRand),
          };
        }

        isolatedStore.getState().applyViewPreferencesPatch(patch);

        if (patch.library) {
          oracleLibrary = { ...(oracleLibrary ?? {}), ...patch.library };
          oracleLibraryRev += 1;
        }
        if (patch.storage) {
          oracleStorage = { ...(oracleStorage ?? {}), ...patch.storage };
          oracleStorageRev += 1;
        }

        const state = isolatedStore.getState();
        expect(state.lastLibraryPatch).toEqual(oracleLibrary);
        expect(state.libraryPrefsRevision).toBe(oracleLibraryRev);
        expect(state.lastStoragePatch).toEqual(oracleStorage);
        expect(state.storagePrefsRevision).toBe(oracleStorageRev);
      }

      expect(oracleLibraryRev).toBeGreaterThan(0);
      expect(oracleStorageRev).toBeGreaterThan(0);
    } finally {
      applyTheme({ themeMode: "dark" });
      if (originalMatchMedia) {
        Object.defineProperty(window, "matchMedia", {
          configurable: true,
          writable: true,
          value: originalMatchMedia,
        });
      } else {
        Reflect.deleteProperty(window, "matchMedia");
      }
      fetchSpy.mockRestore();
      resetPreferencesStore();
      resetAdoptionCache();
      resetDocumentElementState();
    }
  });
});
