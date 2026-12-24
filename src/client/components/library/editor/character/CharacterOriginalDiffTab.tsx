import { useMemo } from "react";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import {
  Badge,
  Button,
  Card,
  FormGrid,
  Stack,
  Tabs,
  TagChip,
  Text,
  TextArea,
} from "../../../base";
import { TwoPaneDiff } from "../../../common";

export type OriginalDiffViewMode = "diff" | "original";

/** Side-by-side tag diff viewer with restore button, built on base primitives. */
export function TagDiffViewer({
  originalTags,
  currentTags,
  onRestore,
  taxonomy = "character",
  rightHeading = "BL Format Tags",
  taxonomyConfig,
}: {
  originalTags: string[];
  currentTags: string[];
  onRestore: () => void;
  taxonomy?: "character" | "playthrough";
  rightHeading?: string;
  taxonomyConfig?: TagTaxonomyConfig | null;
}) {
  const normOriginal = useMemo(
    () => originalTags.map((t) => t.toLowerCase()),
    [originalTags],
  );
  const normCurrent = useMemo(
    () => currentTags.map((t) => t.toLowerCase()),
    [currentTags],
  );

  const added = normCurrent.filter((t) => !normOriginal.includes(t));
  const removed = normOriginal.filter((t) => !normCurrent.includes(t));

  return (
    <Stack direction="column" gap="xs" fullWidth>
      <Stack
        direction="row"
        justify="between"
        align="center"
        gap="sm"
        fullWidth
      >
        <Text as="span" size="xs" weight="semibold" tone="secondary">
          Tags Comparison
        </Text>
        {originalTags.length > 0 ? (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon="RotateCcw"
            onClick={onRestore}
            title="Restore original CCv2 tags"
          >
            Restore Original Tags
          </Button>
        ) : null}
      </Stack>

      <FormGrid cols={2} gap="sm">
        <Card variant="panel" padding="sm">
          <Stack direction="column" gap="xs">
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              Original CCv2 Tags ({originalTags.length})
            </Text>
            <Stack direction="row" gap="2xs" wrap align="center">
              {originalTags.length === 0 ? (
                <Text as="span" size="xs" tone="muted" italic>
                  (no original tags)
                </Text>
              ) : (
                originalTags.map((tag) => {
                  const isRemoved = removed.includes(tag.toLowerCase());
                  return (
                    <span
                      key={tag}
                      style={
                        isRemoved
                          ? { opacity: 0.5, textDecoration: "line-through" }
                          : undefined
                      }
                    >
                      <TagChip
                        tag={tag}
                        taxonomy={taxonomy}
                        userConfig={taxonomyConfig}
                        size="sm"
                      />
                    </span>
                  );
                })
              )}
            </Stack>
          </Stack>
        </Card>

        <Card variant="panel" padding="sm">
          <Stack direction="column" gap="xs">
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              {rightHeading} ({currentTags.length})
            </Text>
            <Stack direction="row" gap="2xs" wrap align="center">
              {currentTags.length === 0 ? (
                <Text as="span" size="xs" tone="muted" italic>
                  (none)
                </Text>
              ) : (
                currentTags.map((tag) => {
                  const isAdded = added.includes(tag.toLowerCase());
                  return (
                    <span
                      key={tag}
                      style={
                        isAdded
                          ? {
                              filter:
                                "drop-shadow(0 0 4px rgba(74, 222, 128, 0.35))",
                            }
                          : undefined
                      }
                    >
                      <TagChip
                        tag={tag}
                        taxonomy={taxonomy}
                        userConfig={taxonomyConfig}
                        size="sm"
                      />
                    </span>
                  );
                })
              )}
            </Stack>
          </Stack>
        </Card>
      </FormGrid>
    </Stack>
  );
}

export type CharacterOriginalDiffTabProps = {
  viewMode: OriginalDiffViewMode;
  onViewModeChange: (mode: OriginalDiffViewMode) => void;
  originalCreatorNotes: string;
  currentCreatorNotes: string;
  originalTags: string[];
  currentTags: string[];
  originalContent: string;
  currentContent: string;
  onRestoreOriginalTags: () => void;
  taxonomyConfig?: TagTaxonomyConfig | null;
};

export function CharacterOriginalDiffTab({
  viewMode,
  onViewModeChange,
  originalCreatorNotes,
  currentCreatorNotes,
  originalTags,
  currentTags,
  originalContent,
  currentContent,
  onRestoreOriginalTags,
  taxonomyConfig,
}: CharacterOriginalDiffTabProps) {
  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <Stack direction="row" align="center" justify="between" gap="sm" wrap>
        <Tabs<OriginalDiffViewMode>
          variant="segmented"
          size="sm"
          ariaLabel="Original card comparison view"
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
              Creator&apos;s Notes
            </Text>
            <TwoPaneDiff
              leftLabel="Original Creator's Notes"
              rightLabel="BL Format"
              leftContent={originalCreatorNotes}
              rightContent={currentCreatorNotes}
              size="sm"
            />
          </Stack>

          <TagDiffViewer
            originalTags={originalTags}
            currentTags={currentTags}
            onRestore={onRestoreOriginalTags}
            taxonomyConfig={taxonomyConfig}
          />

          <Stack direction="column" gap="xs" fullWidth>
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              Content
            </Text>
            <TwoPaneDiff
              leftLabel="Original CCv2"
              rightLabel="BL Format"
              leftContent={originalContent}
              rightContent={currentContent}
              size="md"
            />
          </Stack>
        </Stack>
      ) : (
        <Stack direction="column" align="stretch" gap="md" fullWidth>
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
                  title="Restore original CCv2 tags to current character sheet"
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

          <TextArea
            label={
              <Stack direction="row" align="center" gap="xs">
                <span>Original CCv2 Content</span>
                <Badge variant="outline" size="xs" pill>
                  Read-only
                </Badge>
              </Stack>
            }
            rows={4}
            autoGrow
            shrinkToContent
            minHeight="6rem"
            value={originalContent}
            readOnly
          />
        </Stack>
      )}
    </Stack>
  );
}
