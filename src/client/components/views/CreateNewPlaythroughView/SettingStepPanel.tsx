import { useMemo, useState } from "react";
import { clampGreetingIndex } from "../../../../engine/ccv2Interop";
import { displayTitle } from "../../../../engine/characterCards";
import { expandMacros } from "../../../../engine/macros";
import type { TagTaxonomyConfig } from "../../../../engine/tagTaxonomy";
import type {
  CharacterTemplate,
  LorebookSummary,
  ScenarioCard,
} from "../../../../schemas";
import { usePagination } from "../../../hooks/usePagination";
import {
  Accordion,
  Badge,
  Button,
  Card,
  CheckboxRow,
  CoverArt,
  FormGrid,
  FormSection,
  Icon,
  IconButton,
  Pagination,
  SearchBar,
  Separator,
  SimpleSelect,
  Stack,
  StatusMessage,
  TagInput,
  Text,
  TextArea,
  TextInput,
} from "../../base";
import type { SetupFormState } from "./CreateNewPlaythroughView";

export type GreetingCastOption = {
  template: CharacterTemplate;
  greetings: string[];
};

export type ScenarioGreetingOption = {
  scenario: ScenarioCard;
  greetings: string[];
};

type ResolvedGreetingSource =
  | {
      kind: "scenario";
      key: string;
      label: string;
      macroCharName: string;
      greetings: string[];
    }
  | {
      kind: "character";
      key: string;
      legacyId: string;
      label: string;
      macroCharName: string;
      greetings: string[];
    };

export type SettingStepPanelProps = {
  lorebookLibrary: LorebookSummary[];
  selectedLorebookIds: string[];
  onToggleLorebookId: (id: string) => void;
  onOpenLorebookManager?: () => void;
  showLorebooks?: boolean;
  onChangeShowLorebooks?: (open: boolean) => void;
  selectedScenario?: ScenarioCard | null;
  onChangeScenarioStep?: () => void;
  taxonomyConfig?: TagTaxonomyConfig | null;
  cardSettings: Array<{ title: string; scenario: string }>;
  setupForm: SetupFormState;
  onSetupFormChange: (updater: (f: SetupFormState) => SetupFormState) => void;
  textProviderOptions: Array<{ value: string; label: string }>;
  onProviderChange: (id: string) => void;
  characterProviderId: string;
  characterProviderOptions: Array<{ value: string; label: string }>;
  onCharacterProviderChange: (id: string) => void;
  providerChoiceError: string | null;
  genError: string | null;
  onGenerate: () => void;
  onStartBlank: () => void;
  scenarioGreetingOption?: ScenarioGreetingOption | null;
  greetingCastOptions?: GreetingCastOption[];
  selectedGreetingSourceKey?: string;
  onSelectGreetingSourceKey?: (key: string) => void;
  selectedGreetingCastId?: string;
  onSelectGreetingCastId?: (id: string) => void;
  selectedGreetingIndex?: number;
  onSelectGreetingIndex?: (index: number) => void;
  selectedPersonaName?: string;
};

export function SettingStepPanel({
  lorebookLibrary,
  selectedLorebookIds,
  onToggleLorebookId,
  onOpenLorebookManager,
  showLorebooks,
  onChangeShowLorebooks,
  selectedScenario = null,
  onChangeScenarioStep,
  taxonomyConfig = null,
  cardSettings,
  setupForm,
  onSetupFormChange,
  textProviderOptions,
  onProviderChange,
  characterProviderId,
  characterProviderOptions,
  onCharacterProviderChange,
  providerChoiceError,
  genError,
  onGenerate,
  onStartBlank,
  scenarioGreetingOption = null,
  greetingCastOptions = [],
  selectedGreetingSourceKey = "",
  onSelectGreetingSourceKey,
  selectedGreetingCastId = "",
  onSelectGreetingCastId,
  selectedGreetingIndex = 0,
  onSelectGreetingIndex,
  selectedPersonaName = "User",
}: SettingStepPanelProps) {
  const [lorebookSearch, setLorebookSearch] = useState("");

  const usableGreetingSources = useMemo<ResolvedGreetingSource[]>(() => {
    const sources: ResolvedGreetingSource[] = [];
    if (scenarioGreetingOption && scenarioGreetingOption.greetings.length > 0) {
      sources.push({
        kind: "scenario",
        key: `scenario:${scenarioGreetingOption.scenario.id}`,
        label: `Scenario: ${scenarioGreetingOption.scenario.name} (${scenarioGreetingOption.greetings.length})`,
        macroCharName: scenarioGreetingOption.scenario.name,
        greetings: scenarioGreetingOption.greetings,
      });
    }
    for (const opt of greetingCastOptions) {
      if (opt.greetings.length > 0) {
        sources.push({
          kind: "character",
          key: `character:${opt.template.id}`,
          legacyId: opt.template.id,
          label: `${displayTitle(opt.template)} (${opt.greetings.length})`,
          macroCharName: opt.template.name,
          greetings: opt.greetings,
        });
      }
    }
    return sources;
  }, [scenarioGreetingOption, greetingCastOptions]);

  const hasScenarioGreeting = usableGreetingSources.some(
    (s) => s.kind === "scenario",
  );

  const activeGreetingSource = useMemo(() => {
    if (usableGreetingSources.length === 0) return null;
    if (selectedGreetingSourceKey) {
      const byKey = usableGreetingSources.find(
        (s) => s.key === selectedGreetingSourceKey,
      );
      if (byKey) return byKey;
    }
    if (selectedGreetingCastId) {
      const byLegacyId = usableGreetingSources.find(
        (s) => s.kind === "character" && s.legacyId === selectedGreetingCastId,
      );
      if (byLegacyId) return byLegacyId;
    }
    return usableGreetingSources[0];
  }, [usableGreetingSources, selectedGreetingSourceKey, selectedGreetingCastId]);

  const effectiveGreetingIndex = activeGreetingSource
    ? clampGreetingIndex(
        selectedGreetingIndex,
        activeGreetingSource.greetings.length,
      )
    : 0;

  const greetingSourceSelectOptions = useMemo(
    () =>
      usableGreetingSources.map((src) => ({
        value: src.key,
        label: src.label,
      })),
    [usableGreetingSources],
  );

  const greetingIndexSelectOptions = useMemo(() => {
    if (!activeGreetingSource) return [];
    return activeGreetingSource.greetings.map((greeting, idx) => {
      const prefix = idx === 0 ? "Greeting 1" : `Alternate ${idx + 1}`;
      const normalized = greeting.replace(/\s+/g, " ").trim();
      const chars = Array.from(normalized);
      const snippet =
        chars.length > 0
          ? ` — ${chars.slice(0, 48).join("")}${chars.length > 48 ? "…" : ""}`
          : "";
      return {
        value: String(idx),
        label: `${prefix}${snippet}`,
      };
    });
  }, [activeGreetingSource]);

  const activeGreetingPreview = useMemo(() => {
    if (!activeGreetingSource) return "";
    const raw =
      activeGreetingSource.greetings[effectiveGreetingIndex] ??
      activeGreetingSource.greetings[0] ??
      "";
    return expandMacros(
      raw,
      activeGreetingSource.macroCharName,
      selectedPersonaName,
    );
  }, [activeGreetingSource, effectiveGreetingIndex, selectedPersonaName]);

  const selectedLorebooks = useMemo(
    () => lorebookLibrary.filter((lb) => selectedLorebookIds.includes(lb.id)),
    [lorebookLibrary, selectedLorebookIds],
  );

  const filteredLorebooks = useMemo(() => {
    const q = lorebookSearch.trim().toLowerCase();
    if (!q) return lorebookLibrary;
    return lorebookLibrary.filter((lb) => lb.name.toLowerCase().includes(q));
  }, [lorebookLibrary, lorebookSearch]);

  const lorebookPager = usePagination({
    items: filteredLorebooks,
    persistAs: "setupLorebook",
    resetDeps: [lorebookSearch],
  });

  const selectedCount = selectedLorebookIds.length;

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {/* Lorebooks Accordion Section */}
      <Accordion
        variant="elevated"
        icon="BookOpen"
        title="Lorebooks"
        open={showLorebooks}
        defaultOpen={false}
        onOpenChange={onChangeShowLorebooks}
        badge={
          <Badge
            variant={selectedCount > 0 ? "accent" : "neutral"}
            size="xs"
            pill
          >
            {selectedCount} selected
          </Badge>
        }
        description="World Info lorebooks are automatically scanned for keyword matches each turn."
        action={
          onOpenLorebookManager ? (
            <Button
              variant="secondary"
              size="xs"
              leftIcon="BookOpen"
              onClick={onOpenLorebookManager}
            >
              Manage Lorebooks
            </Button>
          ) : undefined
        }
        summary={
          selectedLorebooks.length > 0 ? (
            <Stack direction="row" align="center" gap="xs" wrap fullWidth>
              {selectedLorebooks.map((lb) => (
                <Badge
                  key={lb.id}
                  variant="accent"
                  size="sm"
                  pill
                  truncate
                  maxWidth={220}
                  title={lb.name}
                  leftIcon="BookOpen"
                  rightIcon={
                    <IconButton
                      icon="X"
                      size="xs"
                      variant="ghost"
                      onClick={() => onToggleLorebookId(lb.id)}
                      label={`Remove ${lb.name}`}
                      title={`Remove ${lb.name}`}
                    />
                  }
                >
                  {lb.name}
                </Badge>
              ))}
            </Stack>
          ) : undefined
        }
      >
        {lorebookLibrary.length === 0 ? (
          <Card variant="panel" padding="sm" fullWidth>
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="sm"
              wrap
              fullWidth
            >
              <Text size="xs" tone="secondary">
                No lorebooks imported yet. Import lorebooks in the Lorebook
                Manager or proceed without world info.
              </Text>
              {onOpenLorebookManager ? (
                <Button
                  variant="secondary"
                  size="xs"
                  leftIcon="Plus"
                  onClick={onOpenLorebookManager}
                >
                  Open Lorebook Manager
                </Button>
              ) : null}
            </Stack>
          </Card>
        ) : (
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            {lorebookLibrary.length > 6 ? (
              <SearchBar
                value={lorebookSearch}
                onChange={setLorebookSearch}
                onClear={() => setLorebookSearch("")}
                placeholder="Filter lorebooks by name…"
                size="sm"
                flex1
                aria-label="Filter lorebooks"
              />
            ) : null}

            {filteredLorebooks.length === 0 ? (
              <Card variant="panel" padding="sm" fullWidth>
                <Stack
                  direction="row"
                  align="center"
                  justify="between"
                  gap="sm"
                  wrap
                  fullWidth
                >
                  <Text size="xs" tone="secondary">
                    No lorebooks match &ldquo;{lorebookSearch}&rdquo;.
                  </Text>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setLorebookSearch("")}
                  >
                    Clear Filter
                  </Button>
                </Stack>
              </Card>
            ) : (
              <>
                <FormGrid cols={3} gap="sm">
                  {lorebookPager.pageItems.map((lb) => {
                    const isSelected = selectedLorebookIds.includes(lb.id);
                    return (
                      <Card
                        key={lb.id}
                        variant="panel"
                        padding="xs"
                        layout="column"
                        hoverable
                        active={isSelected}
                        role="checkbox"
                        aria-checked={isSelected}
                        tabIndex={0}
                        onClick={() => onToggleLorebookId(lb.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onToggleLorebookId(lb.id);
                          }
                        }}
                      >
                        <Stack
                          direction="row"
                          align="center"
                          justify="between"
                          gap="xs"
                          fullWidth
                        >
                          <Stack
                            direction="row"
                            align="center"
                            gap="xs"
                            flex1
                          >
                            <Icon name="BookOpen" size={14} />
                            <Text
                              size="sm"
                              weight="semibold"
                              truncate
                              title={lb.name}
                            >
                              {lb.name}
                            </Text>
                          </Stack>

                          <Card.SelectIndicator checked={isSelected} />
                        </Stack>

                        <Stack direction="row" align="center" gap="xs" wrap>
                          <Badge variant="info" size="xs">
                            {lb.entryCount}{" "}
                            {lb.entryCount === 1 ? "entry" : "entries"}
                          </Badge>
                          <Badge variant="neutral" size="xs">
                            Depth: {lb.scanDepth}
                          </Badge>
                        </Stack>
                      </Card>
                    );
                  })}
                </FormGrid>

                <Pagination
                  page={lorebookPager.page}
                  pageSize={lorebookPager.pageSize}
                  total={lorebookPager.totalItems}
                  onPageChange={lorebookPager.setPage}
                  onPageSizeChange={lorebookPager.setPageSize}
                  onCommitCustomPageSize={lorebookPager.commitCustomPageSize}
                  itemLabel="lorebooks"
                />
              </>
            )}
          </Stack>
        )}
      </Accordion>

      <Separator spacing="none" />

      {/* Playthrough Details & Opening Style */}
      <FormSection
        icon="Sparkles"
        title="World Setting & Opening Scene"
        description="Name your playthrough, add an optional Local Story Hook, and configure opening generation options."
      >
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          {selectedScenario ? (
            <Card variant="panel" padding="sm" fullWidth>
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="sm"
                fullWidth
              >
                <Stack direction="row" align="center" gap="sm" className="min-w-0 flex-1">
                  <CoverArt
                    cover={
                      selectedScenario.customPortrait ||
                      selectedScenario.avatarUpdatedAt
                        ? {
                            source: "scenario",
                            scenario: {
                              id: selectedScenario.id,
                              name: selectedScenario.name,
                              avatarUpdatedAt: selectedScenario.avatarUpdatedAt,
                            },
                          }
                        : null
                    }
                    size="thumb"
                  />
                  <Stack direction="column" align="stretch" gap="2xs" className="min-w-0 flex-1">
                    <Stack direction="row" align="center" gap="xs" wrap>
                      <Text size="sm" weight="semibold" truncate>
                        {selectedScenario.name}
                      </Text>
                      <Badge variant="accent" size="xs" pill>
                        Live-linked Scenario
                      </Badge>
                    </Stack>
                    {selectedScenario.summary?.trim() ? (
                      <Text size="xs" tone="secondary" lineClamp={2}>
                        {selectedScenario.summary}
                      </Text>
                    ) : (
                      <Text size="xs" tone="muted">
                        Library edits to this Scenario Card update the playthrough automatically.
                      </Text>
                    )}
                  </Stack>
                </Stack>
                {onChangeScenarioStep ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={onChangeScenarioStep}
                    className="shrink-0"
                  >
                    Change
                  </Button>
                ) : null}
              </Stack>
            </Card>
          ) : null}

          <TextInput
            label="Playthrough Name"
            value={setupForm.name}
            onChange={(e) =>
              onSetupFormChange((f) => ({
                ...f,
                name: e.target.value,
              }))
            }
            placeholder={
              selectedScenario ? selectedScenario.name : "e.g. Dragon's Rest"
            }
          />

          <TextArea
            label={
              selectedScenario
                ? "Local Story Hook (Optional)"
                : "Local Story Hook / World Setting"
            }
            helperText={
              selectedScenario
                ? "Optional per-playthrough premise, starting twist, or local details appended alongside the linked Scenario Card."
                : "Describe the world, tone, genre, factions, and initial situation. The AI uses this to craft your scenario."
            }
            value={setupForm.setting}
            onChange={(e) =>
              onSetupFormChange((f) => ({
                ...f,
                setting: e.target.value,
              }))
            }
            rows={4}
            autoGrow
            autoGrowMax={240}
            placeholder={
              selectedScenario
                ? "Optional starting hook, local twist, or opening situation for this run…"
                : "Describe the world, tone, genre, factions, and initial situation. Include starting location or goals..."
            }
          />

          <TagInput
            label="Playthrough Tags"
            taxonomy="playthrough"
            userConfig={taxonomyConfig}
            value={setupForm.tags ?? []}
            onChange={(tags) =>
              onSetupFormChange((f) => ({
                ...f,
                tags,
              }))
            }
            placeholder="Add tags (comma or Enter)…"
            sortOnChange
          />

          {cardSettings.length > 0 ? (
            <SimpleSelect
              label="Use Existing Card Scenario"
              helperText="Optionally populate the local story hook from an imported character card's scenario."
              value=""
              placeholder="Choose a card scenario…"
              fullWidth
              size="md"
              options={cardSettings.map((s) => ({
                value: s.scenario,
                label: s.title,
              }))}
              onChange={(scenario) => {
                if (!scenario) return;
                const picked = cardSettings.find(
                  (s) => s.scenario === scenario,
                );
                if (picked)
                  onSetupFormChange((f) => ({
                    ...f,
                    setting: picked.scenario,
                  }));
              }}
              aria-label="Choose a card scenario"
            />
          ) : null}

          {activeGreetingSource ? (
            <Card variant="panel" padding="sm" fullWidth>
              <Stack direction="column" align="stretch" gap="xs" fullWidth>
                <Stack
                  direction="row"
                  align="center"
                  justify="between"
                  gap="xs"
                  wrap
                  fullWidth
                >
                  <Stack direction="row" align="center" gap="xs">
                    <Icon name="MessageSquare" size={14} />
                    <Text size="xs" weight="semibold" tone="primary">
                      Start from Card Greeting
                    </Text>
                  </Stack>
                  <Badge variant="accent" size="xs" pill>
                    {activeGreetingSource.greetings.length}{" "}
                    {activeGreetingSource.greetings.length === 1
                      ? "greeting"
                      : "greetings"}
                  </Badge>
                </Stack>
                <Text size="xs" tone="secondary">
                  {activeGreetingSource.kind === "scenario"
                    ? "Skip AI opening generation and start turn 0 directly with this scenario card's greeting."
                    : "Skip AI opening generation and start turn 0 directly with a cast card's greeting."}
                  {activeGreetingSource.greetings.length > 1
                    ? " All alternate greetings will be available as turn-0 swipes."
                    : ""}
                </Text>

                <FormGrid
                  cols={usableGreetingSources.length > 1 ? 2 : 1}
                  gap="sm"
                >
                  {usableGreetingSources.length > 1 ? (
                    <SimpleSelect
                      label={
                        hasScenarioGreeting
                          ? "Greeting Source"
                          : "Greeting Character"
                      }
                      size="sm"
                      variant="filled"
                      fullWidth
                      value={activeGreetingSource.key}
                      options={greetingSourceSelectOptions}
                      onChange={(key) => {
                        onSelectGreetingSourceKey?.(key);
                        const chosen = usableGreetingSources.find(
                          (s) => s.key === key,
                        );
                        if (chosen?.kind === "character") {
                          onSelectGreetingCastId?.(chosen.legacyId);
                        }
                      }}
                    />
                  ) : null}

                  <SimpleSelect
                    label="Card Greeting"
                    size="sm"
                    variant="filled"
                    fullWidth
                    value={String(effectiveGreetingIndex)}
                    options={greetingIndexSelectOptions}
                    onChange={(val) => {
                      const parsed = Number(val);
                      if (Number.isInteger(parsed) && parsed >= 0) {
                        onSelectGreetingIndex?.(parsed);
                      }
                    }}
                  />
                </FormGrid>

                {activeGreetingPreview ? (
                  <Text
                    size="xs"
                    tone="secondary"
                    preWrap
                    lineClamp={3}
                  >
                    {activeGreetingPreview}
                  </Text>
                ) : null}
              </Stack>
            </Card>
          ) : null}

          <Separator spacing="xs" />

          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            <Text size="xs" weight="semibold" tone="secondary">
              Opening Style
            </Text>
            <FormGrid cols={2} gap="sm">
              <Card
                variant="elevated"
                padding="sm"
                hoverable
                active={setupForm.openingMode === "quick"}
                role="radio"
                aria-checked={setupForm.openingMode === "quick"}
                tabIndex={0}
                onClick={() =>
                  onSetupFormChange((f) => ({
                    ...f,
                    openingMode: "quick",
                  }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSetupFormChange((f) => ({
                      ...f,
                      openingMode: "quick",
                    }));
                  }
                }}
              >
                <Stack direction="column" align="stretch" gap="2xs" fullWidth>
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="xs"
                    fullWidth
                  >
                    <Text size="sm" weight="semibold">
                      Quick start
                    </Text>
                    {setupForm.openingMode === "quick" ? (
                      <Badge variant="accent" size="xs">
                        Selected
                      </Badge>
                    ) : null}
                  </Stack>
                  <Text size="xs" tone="secondary">
                    Scenario + short opening · 1 call · faster
                  </Text>
                </Stack>
              </Card>

              <Card
                variant="elevated"
                padding="sm"
                hoverable
                active={setupForm.openingMode === "fleshedOut"}
                role="radio"
                aria-checked={setupForm.openingMode === "fleshedOut"}
                tabIndex={0}
                onClick={() =>
                  onSetupFormChange((f) => ({
                    ...f,
                    openingMode: "fleshedOut",
                  }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSetupFormChange((f) => ({
                      ...f,
                      openingMode: "fleshedOut",
                    }));
                  }
                }}
              >
                <Stack direction="column" align="stretch" gap="2xs" fullWidth>
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="xs"
                    fullWidth
                  >
                    <Text size="sm" weight="semibold">
                      Fleshed-out opening
                    </Text>
                    {setupForm.openingMode === "fleshedOut" ? (
                      <Badge variant="accent" size="xs">
                        Selected
                      </Badge>
                    ) : null}
                  </Stack>
                  <Text size="xs" tone="secondary">
                    Generate, then write rich first scene · 2 calls · immersive
                  </Text>
                </Stack>
              </Card>
            </FormGrid>
          </Stack>

          <CheckboxRow
            icon="UserPlus"
            title="Allow AI to invent additional characters"
            description="Let the story introduce new characters organically as events unfold, or restrict encounters strictly to your selected cast."
            checked={setupForm.allowAdditionalCharacters}
            onChange={(e) =>
              onSetupFormChange((f) => ({
                ...f,
                allowAdditionalCharacters: e.target.checked,
              }))
            }
          />

          <CheckboxRow
            icon="ListOrdered"
            title="Generate Initial Choices"
            description="Provide 3 suggested action choices at the end of the opening scene to kickstart gameplay."
            checked={setupForm.generateOpeningChoices}
            onChange={(e) =>
              onSetupFormChange((f) => ({
                ...f,
                generateOpeningChoices: e.target.checked,
              }))
            }
          />
        </Stack>
      </FormSection>

      <Separator spacing="none" />

      {/* Text Providers Section */}
      <FormSection
        icon="Cpu"
        title="Text Providers"
        description="Choose which text connections generate the world scenario and flesh out character sheets. Falls back to the active connection if the chosen one is deleted."
      >
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          <FormGrid cols={2} gap="md">
            <SimpleSelect
              label="Playthrough Creation"
              helperText="Writes the world and the opening scene. Later turns follow the playthrough's pinned text provider, or the active connection when set to Follow Global."
              size="sm"
              variant="filled"
              fullWidth
              value={setupForm.providerId}
              onChange={onProviderChange}
              options={textProviderOptions}
              placeholder="Current active text provider"
              aria-label="Text provider for Playthrough Creation"
            />

            <SimpleSelect
              label="Character Flesh Out"
              helperText="Builds detailed character sheets during scenario generation and mid-turn automation."
              size="sm"
              variant="filled"
              fullWidth
              value={characterProviderId}
              onChange={onCharacterProviderChange}
              options={characterProviderOptions}
              placeholder="Current active text provider"
              aria-label="Text provider for Character Flesh Out"
            />
          </FormGrid>

          {providerChoiceError ? (
            <StatusMessage variant="banner" tone="err">
              {providerChoiceError}
            </StatusMessage>
          ) : null}
        </Stack>
      </FormSection>

      {/* Error Box if previous attempt failed */}
      {genError ? (
        <StatusMessage variant="banner" tone="err">
          <Stack direction="column" align="start" gap="xs">
            <Text size="sm">{genError}</Text>
            <Stack direction="row" align="center" gap="xs" wrap>
              <Button
                variant="secondary"
                size="sm"
                leftIcon="RotateCcw"
                onClick={onGenerate}
              >
                Retry
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon="FilePlus"
                onClick={onStartBlank}
              >
                Use Start Blank Instead
              </Button>
            </Stack>
          </Stack>
        </StatusMessage>
      ) : null}
    </Stack>
  );
}
