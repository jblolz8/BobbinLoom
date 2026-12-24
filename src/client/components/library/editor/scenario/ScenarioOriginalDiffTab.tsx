import { useMemo } from "react";
import { foldCcv2ToScenarioContent } from "../../../../../engine/scenarioCards";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import type { ScenarioCard } from "../../../../../schemas";
import {
  Badge,
  Button,
  Card,
  Stack,
  Tabs,
  TagChip,
  Text,
  TextArea,
} from "../../../base";
import { TwoPaneDiff } from "../../../common";
import {
  TagDiffViewer,
  type OriginalDiffViewMode,
} from "../character/CharacterOriginalDiffTab";

export type ScenarioOriginalDiffTabProps = {
  scenario: ScenarioCard;
  viewMode: OriginalDiffViewMode;
  onViewModeChange: (mode: OriginalDiffViewMode) => void;
  currentContent: string;
  currentCreatorNotes: string;
  currentTags: string[];
  onRestoreOriginalTags: () => void;
  taxonomyConfig?: TagTaxonomyConfig | null;
};

export function ScenarioOriginalDiffTab({
  scenario,
  viewMode,
  onViewModeChange,
  currentContent,
  currentCreatorNotes,
  currentTags,
  onRestoreOriginalTags,
  taxonomyConfig,
}: ScenarioOriginalDiffTabProps) {
  const originalFoldedContent = useMemo(
    () =>
      foldCcv2ToScenarioContent({
        description: scenario.ccv2Content,
        scenario: scenario.ccv2Scenario,
        personality: scenario.ccv2Personality,
        mesExample: scenario.ccv2MesExample,
      }),
    [
      scenario.ccv2Content,
      scenario.ccv2Scenario,
      scenario.ccv2Personality,
      scenario.ccv2MesExample,
    ],
  );

  const originalCreatorNotes = scenario.ccv2CreatorNotes ?? "";
  const originalTags = scenario.ccv2Tags ?? [];

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <Stack direction="row" align="center" justify="between" gap="sm" wrap>
        <Tabs<OriginalDiffViewMode>
          variant="segmented"
          size="sm"
          ariaLabel="Original scenario comparison view"
          activeTab={viewMode}
          onChange={onViewModeChange}
          tabs={[
            { id: "diff", label: "Side-by-side Diff", icon: "Columns" },
            { id: "original", label: "Original Only", icon: "FileText" },
          ]}
        />
      </Stack>

      {viewMode === "diff" ? (
        <Stack direction="column" align="stretch" gap="md" fullWidth>
          <Stack direction="column" gap="xs" fullWidth>
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              Scenario Content (Folded CCv2 vs Current)
            </Text>
            <TwoPaneDiff
              leftLabel="Original CCv2 (Folded)"
              rightLabel="Current Scenario"
              leftContent={originalFoldedContent}
              rightContent={currentContent}
              size="md"
            />
          </Stack>

          <Stack direction="column" gap="xs" fullWidth>
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              Creator&apos;s Notes
            </Text>
            <TwoPaneDiff
              leftLabel="Original Creator's Notes"
              rightLabel="Current Scenario"
              leftContent={originalCreatorNotes}
              rightContent={currentCreatorNotes}
              size="sm"
            />
          </Stack>

          <TagDiffViewer
            originalTags={originalTags}
            currentTags={currentTags}
            onRestore={onRestoreOriginalTags}
            taxonomy="playthrough"
            rightHeading="Scenario Tags"
            taxonomyConfig={taxonomyConfig}
          />
        </Stack>
      ) : (
        <Stack direction="column" align="stretch" gap="md" fullWidth>
          {scenario.ccv2Content !== undefined ? (
            <TextArea
              label={
                <Stack direction="row" align="center" gap="xs">
                  <span>Original CCv2 Description</span>
                  <Badge variant="outline" size="xs" pill>
                    Read-only
                  </Badge>
                </Stack>
              }
              rows={4}
              autoGrow
              shrinkToContent
              minHeight="4rem"
              value={scenario.ccv2Content}
              readOnly
            />
          ) : null}

          {scenario.ccv2Scenario !== undefined ? (
            <TextArea
              label={
                <Stack direction="row" align="center" gap="xs">
                  <span>Original CCv2 Scenario</span>
                  <Badge variant="outline" size="xs" pill>
                    Read-only
                  </Badge>
                </Stack>
              }
              rows={3}
              autoGrow
              shrinkToContent
              minHeight="3.5rem"
              value={scenario.ccv2Scenario}
              readOnly
            />
          ) : null}

          {scenario.ccv2Personality !== undefined ? (
            <TextArea
              label={
                <Stack direction="row" align="center" gap="xs">
                  <span>Original CCv2 Personality</span>
                  <Badge variant="outline" size="xs" pill>
                    Read-only
                  </Badge>
                </Stack>
              }
              rows={2}
              autoGrow
              shrinkToContent
              minHeight="3.5rem"
              value={scenario.ccv2Personality}
              readOnly
            />
          ) : null}

          {scenario.ccv2MesExample !== undefined ? (
            <TextArea
              label={
                <Stack direction="row" align="center" gap="xs">
                  <span>Original CCv2 Example Dialogue</span>
                  <Badge variant="outline" size="xs" pill>
                    Read-only
                  </Badge>
                </Stack>
              }
              rows={3}
              autoGrow
              shrinkToContent
              minHeight="3.5rem"
              value={scenario.ccv2MesExample}
              readOnly
            />
          ) : null}

          <TextArea
            label={
              <Stack direction="row" align="center" gap="xs">
                <span>Original Creator&apos;s Notes</span>
                <Badge variant="outline" size="xs" pill>
                  Read-only
                </Badge>
              </Stack>
            }
            rows={2}
            autoGrow
            shrinkToContent
            minHeight="3.5rem"
            value={originalCreatorNotes}
            readOnly
            placeholder="(no original creator notes)"
          />

          <Stack direction="column" gap="xs" fullWidth>
            <Stack
              direction="row"
              justify="between"
              align="center"
              gap="sm"
              fullWidth
            >
              <Text as="span" size="xs" weight="semibold" tone="secondary">
                Original CCv2 Tags
              </Text>
              {originalTags.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  leftIcon="RotateCcw"
                  onClick={onRestoreOriginalTags}
                  title="Restore original CCv2 tags to current scenario"
                >
                  Restore Original Tags
                </Button>
              ) : null}
            </Stack>
            <Card variant="panel" padding="sm">
              <Stack direction="row" gap="xs" wrap align="center">
                {originalTags.length > 0 ? (
                  originalTags.map((tag) => (
                    <TagChip
                      key={tag}
                      tag={tag}
                      taxonomy="playthrough"
                      userConfig={taxonomyConfig}
                      size="sm"
                    />
                  ))
                ) : (
                  <Text as="span" size="xs" tone="muted" italic>
                    (no original tags)
                  </Text>
                )}
              </Stack>
            </Card>
          </Stack>
        </Stack>
      )}
    </Stack>
  );
}
