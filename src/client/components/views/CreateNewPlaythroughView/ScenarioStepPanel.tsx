import { useMemo, useState } from "react";
import { collectCharacterGreetings } from "../../../../engine/ccv2Interop";
import { sortPlaythroughTags } from "../../../../engine/playthroughTagTaxonomy";
import { filterScenarios } from "../../../../engine/scenarioCards";
import type { TagTaxonomyConfig } from "../../../../engine/tagTaxonomy";
import type { ScenarioCard } from "../../../../schemas";
import {
  Badge,
  Button,
  Card,
  CoverArt,
  FormGrid,
  Header,
  Icon,
  SearchBar,
  Separator,
  Stack,
  TagRow,
  Text,
} from "../../base";

export type ScenarioStepPanelProps = {
  scenarios: ScenarioCard[];
  selectedScenarioId: string;
  onSelectScenario: (id: string) => void;
  taxonomyConfig?: TagTaxonomyConfig | null;
  onOpenScenarioManager?: () => void;
};

function scenarioHasCover(card: ScenarioCard): boolean {
  return Boolean(card.customPortrait || card.avatarUpdatedAt);
}

export function ScenarioStepPanel({
  scenarios,
  selectedScenarioId,
  onSelectScenario,
  taxonomyConfig = null,
  onOpenScenarioManager,
}: ScenarioStepPanelProps) {
  const [search, setSearch] = useState("");

  const filteredScenarios = useMemo(
    () => filterScenarios(scenarios, search),
    [scenarios, search],
  );

  const selectedScenario = useMemo(
    () => scenarios.find((s) => s.id === selectedScenarioId) ?? null,
    [scenarios, selectedScenarioId],
  );

  const isCustomSelected = !selectedScenarioId;

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <Header
        variant="section"
        title="Choose a Scenario"
        subtitle="Optionally live-link a reusable Scenario Card to establish world rules and premise, or choose None for a custom setting."
        actions={
          onOpenScenarioManager ? (
            <Button
              variant="secondary"
              size="xs"
              leftIcon="Compass"
              onClick={onOpenScenarioManager}
            >
              Manage Scenarios
            </Button>
          ) : undefined
        }
      />

      {/* Optional None / Custom Setting radio card */}
      <Card
        variant="elevated"
        padding="sm"
        layout="row"
        hoverable
        active={isCustomSelected}
        fullWidth
        role="radio"
        aria-checked={isCustomSelected}
        aria-label="None / Custom Setting"
        tabIndex={0}
        onClick={() => onSelectScenario("")}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectScenario("");
          }
        }}
      >
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="sm"
          fullWidth
        >
          <Stack direction="row" align="center" gap="sm" flex1>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-border-subtle bg-surface-muted text-secondary">
              <Icon name="Sparkles" size={16} />
            </div>
            <Stack direction="column" align="stretch" gap="2xs" flex1>
              <Text size="sm" weight="semibold">
                None / Custom Setting
              </Text>
              <Text size="xs" tone="secondary">
                Write a custom Local Story Hook or generate a fresh world from
                scratch in Step 4.
              </Text>
            </Stack>
          </Stack>
          <Card.SelectIndicator checked={isCustomSelected} />
        </Stack>
      </Card>

      {selectedScenario ? (
        <Card variant="panel" padding="xs" fullWidth>
          <Stack
            direction="row"
            align="center"
            justify="between"
            gap="sm"
            wrap
            fullWidth
          >
            <Stack direction="row" align="center" gap="xs" className="min-w-0">
              <Icon name="Compass" size={14} className="shrink-0 text-accent" />
              <Text size="xs" tone="secondary" className="shrink-0">
                Linked Scenario:
              </Text>
              <Text size="xs" weight="semibold" truncate>
                {selectedScenario.name}
              </Text>
            </Stack>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onSelectScenario("")}
            >
              Clear Selection
            </Button>
          </Stack>
        </Card>
      ) : null}

      {scenarios.length === 0 ? (
        <Card variant="panel" padding="lg" fullWidth>
          <Stack direction="column" align="center" gap="sm">
            <Icon name="Compass" size={28} />
            <Text size="md" weight="semibold">
              No scenarios in library
            </Text>
            <Text size="sm" tone="secondary" align="center">
              Proceed with None / Custom Setting, or create and import Scenario
              Cards in the Scenario Library.
            </Text>
            {onOpenScenarioManager ? (
              <Button
                variant="secondary"
                size="sm"
                leftIcon="Plus"
                onClick={onOpenScenarioManager}
              >
                Open Scenario Library
              </Button>
            ) : null}
          </Stack>
        </Card>
      ) : (
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          <SearchBar
            value={search}
            onChange={setSearch}
            onClear={() => setSearch("")}
            placeholder="Search scenarios by name, summary, tag, or creator…"
            size="sm"
            flex1
            aria-label="Search scenarios"
          />

          {filteredScenarios.length === 0 ? (
            <Card variant="panel" padding="lg" fullWidth>
              <Stack direction="column" align="center" gap="sm">
                <Icon name="SearchX" size={28} />
                <Text size="md" weight="semibold">
                  No scenarios match &ldquo;{search}&rdquo;
                </Text>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setSearch("")}
                >
                  Clear Search
                </Button>
              </Stack>
            </Card>
          ) : (
            <FormGrid cols="portrait" gap="md">
              {filteredScenarios.map((card) => {
                const isSelected = selectedScenarioId === card.id;
                const greetingCount = collectCharacterGreetings(card).length;
                const lorebookCount = card.linkedLorebookIds?.length ?? 0;
                const sortedTags = sortPlaythroughTags(
                  card.tags ?? [],
                  taxonomyConfig,
                );
                const cover = scenarioHasCover(card)
                  ? {
                      source: "scenario" as const,
                      scenario: {
                        id: card.id,
                        name: card.name,
                        avatarUpdatedAt: card.avatarUpdatedAt,
                      },
                    }
                  : null;

                return (
                  <Card
                    key={card.id}
                    as="article"
                    variant="panel"
                    padding="none"
                    layout="column"
                    hoverable
                    active={isSelected}
                    role="radio"
                    aria-checked={isSelected}
                    aria-label={card.name}
                    tabIndex={0}
                    onClick={() => onSelectScenario(card.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectScenario(card.id);
                      }
                    }}
                  >
                    <Card.Cover
                      position="top"
                      overlay={<Card.SelectIndicator checked={isSelected} />}
                    >
                      <CoverArt cover={cover} size="card" />
                    </Card.Cover>

                    <Card.Body padding="sm" gap="xs">
                      <Text
                        as="span"
                        size="md"
                        weight="semibold"
                        lineClamp={2}
                        title={card.name}
                      >
                        {card.name}
                      </Text>

                      {card.summary?.trim() ? (
                        <Text
                          as="p"
                          size="xs"
                          tone="secondary"
                          lineClamp={3}
                          title={card.summary}
                        >
                          {card.summary}
                        </Text>
                      ) : null}

                      {lorebookCount > 0 || greetingCount > 0 ? (
                        <Stack direction="row" align="center" gap="2xs" wrap>
                          {lorebookCount > 0 ? (
                            <Badge
                              variant="info"
                              size="xs"
                              leftIcon="BookOpen"
                            >
                              {lorebookCount}{" "}
                              {lorebookCount === 1 ? "lorebook" : "lorebooks"}
                            </Badge>
                          ) : null}
                          {greetingCount > 0 ? (
                            <Badge
                              variant="accent"
                              size="xs"
                              leftIcon="MessageSquare"
                            >
                              {greetingCount}{" "}
                              {greetingCount === 1 ? "greeting" : "greetings"}
                            </Badge>
                          ) : null}
                        </Stack>
                      ) : null}

                      {card.creator?.trim() ? (
                        <Text as="span" size="xs" tone="muted" italic>
                          by {card.creator.trim()}
                        </Text>
                      ) : null}

                      {sortedTags.length > 0 ? (
                        <>
                          <Separator spacing="none" />
                          <TagRow
                            taxonomy="playthrough"
                            userConfig={taxonomyConfig}
                            tags={sortedTags}
                            maxRows={2}
                          />
                        </>
                      ) : null}
                    </Card.Body>
                  </Card>
                );
              })}
            </FormGrid>
          )}
        </Stack>
      )}
    </Stack>
  );
}
