import { useMemo, useState } from "react";
import {
  DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH,
  MAX_LOREBOOK_RECURSION_DEPTH,
  scanLorebooks,
  toActivatedLorebookEntryInfo,
} from "../../../../../engine/lorebookScanner";
import type { LorebookFile } from "../../../../../schemas";
import {
  Badge,
  Button,
  Card,
  CheckboxRow,
  FormGrid,
  FormSection,
  Icon,
  Stack,
  Text,
  TextArea,
} from "../../../base";
import { NumericDraftInput } from "./NumericDraftInput";

export interface LorebookScanTesterProps {
  lorebookId: string;
  lorebook: LorebookFile;
}

const SOURCE_BADGE_VARIANT = {
  keyword: "info",
  constant: "neutral",
  sticky: "warning",
  recursion: "accent",
} as const;

export function LorebookScanTester({
  lorebookId,
  lorebook,
}: LorebookScanTesterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [sampleInput, setSampleInput] = useState("");
  const [deterministicProb, setDeterministicProb] = useState(true);
  const [maxHops, setMaxHops] = useState(DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH);
  const [rollSeed, setRollSeed] = useState(0);

  const activated = useMemo(() => {
    // Skip scanning completely while the collapsible tester is closed so typing
    // in LorebookEditor never triggers redundant full-book scans.
    if (!isOpen) return [];

    const lines = sampleInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const messages = lines.map((content) => ({ role: "user", content }));

    // When `deterministicProb` is on, use `() => 0` so any entry with probability > 0 passes
    // and weighted groups resolve predictably; otherwise use a simple seeded PRNG bumped by `rollSeed`.
    let state = (rollSeed + 1) * 1664525 + 1013904223;
    const rng = deterministicProb
      ? () => 0
      : () => {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
          return state / 0x100000000;
        };

    return scanLorebooks({
      books: [{ id: lorebookId, lorebook }],
      messages,
      maxRecursionDepth: maxHops,
      rng,
    }).map(toActivatedLorebookEntryInfo);
  }, [
    isOpen,
    lorebookId,
    lorebook,
    sampleInput,
    deterministicProb,
    maxHops,
    rollSeed,
  ]);

  const hasSample = sampleInput.trim().length > 0;

  return (
    <Card variant="elevated" padding="sm" fullWidth>
      <FormSection
        title="Quick Lorebook Scan Tester"
        icon="FlaskConical"
        collapsible
        defaultOpen={false}
        onToggleOpen={setIsOpen}
      >
        {isOpen ? (
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            <TextArea
              label="Sample Transcript (one message per line, newest last)"
              value={sampleInput}
              onChange={(e) => setSampleInput(e.target.value)}
              placeholder="Type sample player/narrator messages here to preview which entries activate (including unsaved edits and recursion hops)…"
              rows={3}
              size="sm"
              autoGrow
              helperText="Each non-empty line is treated as a separate turn for Scan Depth testing. Includes your current unsaved entry edits."
            />

            <FormGrid cols={2} gap="md">
              <CheckboxRow
                icon="Dices"
                title="Deterministic Probability & Groups"
                checked={deterministicProb}
                onChange={(e) => setDeterministicProb(e.target.checked)}
                description="Always pass probability > 0% and pick first group weight deterministically. Uncheck to re-roll."
              />
              <Stack direction="row" align="end" gap="xs" fullWidth>
                <NumericDraftInput
                  label="Max Recursion Hops"
                  value={maxHops}
                  fallback={DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH}
                  min={0}
                  max={MAX_LOREBOOK_RECURSION_DEPTH}
                  onCommit={setMaxHops}
                  helperText={`0 disables recursion (max ${MAX_LOREBOOK_RECURSION_DEPTH}).`}
                />
                {!deterministicProb ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon="RefreshCw"
                    onClick={() => setRollSeed((s) => s + 1)}
                  >
                    Re-roll
                  </Button>
                ) : null}
              </Stack>
            </FormGrid>

            <Stack direction="row" align="center" gap="xs" wrap>
              <Badge
                variant={activated.length > 0 ? "info" : "neutral"}
                size="xs"
                pill
                leftIcon="BookOpen"
              >
                {activated.length}{" "}
                {activated.length === 1 ? "entry" : "entries"} activated
              </Badge>
              {!hasSample && activated.length > 0 ? (
                <Text as="span" size="xs" tone="secondary">
                  (constant entries activate even with empty input)
                </Text>
              ) : null}
            </Stack>

            {activated.length === 0 ? (
              <Text size="xs" tone="secondary">
                {hasSample
                  ? "No entries activated for this sample transcript."
                  : "Enter sample text above to test keyword, regex, selective, group, and recursive triggers."}
              </Text>
            ) : (
              <Stack direction="column" align="stretch" gap="xs" fullWidth>
                {activated.map((item) => (
                  <Card
                    key={`${item.lorebookId}:${item.uid}`}
                    variant="panel"
                    padding="xs"
                    fullWidth
                  >
                    <Stack
                      direction="row"
                      align="center"
                      justify="between"
                      gap="xs"
                      wrap
                      fullWidth
                    >
                      <Stack direction="row" align="center" gap="xs" wrap>
                        <Text as="span" size="xs" weight="semibold">
                          #{item.uid}
                          {item.comment ? ` — ${item.comment}` : ""}
                        </Text>
                        <Badge
                          variant={SOURCE_BADGE_VARIANT[item.source]}
                          size="xs"
                          pill
                        >
                          {item.source}
                        </Badge>
                        {item.recursionDepth > 0 ? (
                          <Badge variant="outline" size="xs" pill>
                            hop {item.recursionDepth}
                          </Badge>
                        ) : null}
                        {item.group ? (
                          <Badge
                            variant="outline"
                            size="xs"
                            pill
                            leftIcon={<Icon name="Layers" size={10} />}
                          >
                            {item.group}
                          </Badge>
                        ) : null}
                      </Stack>

                      <Text as="span" size="xs" tone="secondary">
                        pos {item.position}
                        {item.depth !== undefined
                          ? ` @depth ${item.depth}`
                          : ""}
                        {item.matchedKeys.length > 0
                          ? ` · keys: ${item.matchedKeys.join(", ")}`
                          : ""}
                      </Text>
                    </Stack>
                  </Card>
                ))}
              </Stack>
            )}
          </Stack>
        ) : null}
      </FormSection>
    </Card>
  );
}
