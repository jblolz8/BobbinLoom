import { lazy, Suspense, useState } from "react";
import type { TaxonomyScope } from "../../../engine/tagTaxonomy";
import type { Persona, SettingsTab } from "../../api";
import type { HomeTab } from "../../engine/urlSync";
import { PageShell, StatusMessage, Text } from "../base";
import { ErrorBoundary } from "../common/ErrorBoundary/ErrorBoundary";
import { PlaythroughLibrary } from "../library/PlaythroughLibrary";

export type { HomeTab };

const ScenarioLibrary = lazy(() =>
  import("../library/ScenarioLibrary").then((m) => ({
    default: m.ScenarioLibrary,
  })),
);
const CharacterLibrary = lazy(() =>
  import("../library/CharacterLibrary").then((m) => ({
    default: m.CharacterLibrary,
  })),
);
const LorebookLibrary = lazy(() =>
  import("../library/LorebookLibrary").then((m) => ({
    default: m.LorebookLibrary,
  })),
);
const PersonaLibrary = lazy(() =>
  import("../library/PersonaLibrary").then((m) => ({
    default: m.PersonaLibrary,
  })),
);
const DocsView = lazy(() =>
  import("./DocsView").then((m) => ({
    default: m.DocsView,
  })),
);

function SectionLoadingFallback({ label }: { label: string }) {
  return (
    <PageShell.Section>
      <div style={{ padding: "32px 16px", textAlign: "center" }}>
        <Text as="p" size="sm" tone="secondary">
          Loading {label}…
        </Text>
      </div>
    </PageShell.Section>
  );
}

export type HomeViewProps = {
  activeTab: HomeTab;
  externalError?: string | null;
  onDismissExternalError?: () => void;
  onOpenPlaythrough: (playthroughId: string) => void | Promise<void>;
  onNewPlaythrough: () => void;
  onOpenSettings: (
    tab?: SettingsTab,
    options?: { taxonomyScope?: TaxonomyScope },
  ) => void;
  onPersonasChanged: (personas: Persona[]) => void;
};

export function HomeView({
  activeTab,
  externalError,
  onDismissExternalError,
  onOpenPlaythrough,
  onNewPlaythrough,
  onOpenSettings,
  onPersonasChanged,
}: HomeViewProps) {
  const [error, setError] = useState<string | null>(null);
  const bannerError = error ?? externalError ?? null;

  return (
    <PageShell>
      {bannerError ? (
        <StatusMessage
          variant="banner"
          tone="err"
          onDismiss={() => {
            setError(null);
            onDismissExternalError?.();
          }}
        >
          {bannerError}
        </StatusMessage>
      ) : null}

      <ErrorBoundary
        resetKeys={[activeTab]}
        fallbackTitle="This section ran into a display error"
        showReload
      >
        {activeTab === "scenarios" ? (
          <Suspense fallback={<SectionLoadingFallback label="Scenarios" />}>
            <PageShell.Section>
              <ScenarioLibrary
                variant="page"
                onOpenTagSettings={() =>
                  onOpenSettings("tags", { taxonomyScope: "playthrough" })
                }
              />
            </PageShell.Section>
          </Suspense>
        ) : activeTab === "characters" ? (
          <Suspense fallback={<SectionLoadingFallback label="Characters" />}>
            <PageShell.Section>
              <CharacterLibrary
                variant="page"
                onOpenTagSettings={() =>
                  onOpenSettings("tags", { taxonomyScope: "character" })
                }
              />
            </PageShell.Section>
          </Suspense>
        ) : activeTab === "lorebooks" ? (
          <Suspense fallback={<SectionLoadingFallback label="Lorebooks" />}>
            <PageShell.Section>
              <LorebookLibrary variant="page" />
            </PageShell.Section>
          </Suspense>
        ) : activeTab === "docs" ? (
          <Suspense fallback={<SectionLoadingFallback label="Documentation" />}>
            <PageShell.Section>
              <DocsView variant="page" />
            </PageShell.Section>
          </Suspense>
        ) : activeTab === "personas" ? (
          <Suspense fallback={<SectionLoadingFallback label="Personas" />}>
            <PageShell.Section>
              <PersonaLibrary
                variant="page"
                onPersonasChanged={onPersonasChanged}
              />
            </PageShell.Section>
          </Suspense>
        ) : (
          <PageShell.Section>
            <PlaythroughLibrary
              variant="page"
              onOpen={(id) => {
                setError(null);
                onDismissExternalError?.();
                void onOpenPlaythrough(id);
              }}
              onNewPlaythrough={onNewPlaythrough}
              onOpenTagSettings={() =>
                onOpenSettings("tags", { taxonomyScope: "playthrough" })
              }
              onError={setError}
            />
          </PageShell.Section>
        )}
      </ErrorBoundary>
    </PageShell>
  );
}
