import { useMemo, type Dispatch, type SetStateAction } from "react";
import type { LorebookSummary } from "../../../../../schemas";
import {
  Badge,
  Button,
  Card,
  CheckboxRow,
  IconButton,
  Stack,
  Text,
  TextArea,
} from "../../../base";
import type { ScenarioForm } from "./scenarioEditorForm";

export type ScenarioGreetingsTabProps = {
  form: ScenarioForm;
  setForm: Dispatch<SetStateAction<ScenarioForm>>;
  availableLorebooks: LorebookSummary[];
  lorebooksLoaded?: boolean;
};

export function ScenarioGreetingsTab({
  form,
  setForm,
  availableLorebooks,
  lorebooksLoaded = true,
}: ScenarioGreetingsTabProps) {
  const missingLinkedLorebookIds = useMemo(() => {
    if (!lorebooksLoaded) return [];
    const known = new Set(availableLorebooks.map((lb) => lb.id));
    return form.linkedLorebookIds.filter((id) => !known.has(id));
  }, [availableLorebooks, form.linkedLorebookIds, lorebooksLoaded]);

  function moveAlternateGreeting(index: number, delta: -1 | 1) {
    setForm((f) => {
      const target = index + delta;
      if (target < 0 || target >= f.alternateGreetings.length) return f;
      const next = [...f.alternateGreetings];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return { ...f, alternateGreetings: next };
    });
  }

  function toggleLorebook(lbId: string, checked: boolean) {
    setForm((f) => {
      if (checked) {
        return f.linkedLorebookIds.includes(lbId)
          ? f
          : { ...f, linkedLorebookIds: [...f.linkedLorebookIds, lbId] };
      }
      return {
        ...f,
        linkedLorebookIds: f.linkedLorebookIds.filter((id) => id !== lbId),
      };
    });
  }

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <TextArea
        label="Primary Greeting (first_mes)"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight="5rem"
        value={form.firstMes}
        onChange={(e) => setForm((f) => ({ ...f, firstMes: e.target.value }))}
        placeholder="Opening scene when starting a playthrough from this Scenario's greeting (supports {{user}} and {{char}})…"
      />

      <Stack direction="column" align="stretch" gap="xs" fullWidth>
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="sm"
          fullWidth
        >
          <Text as="span" size="xs" weight="semibold" tone="secondary">
            Alternate Greetings ({form.alternateGreetings.length})
          </Text>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon="Plus"
            onClick={() =>
              setForm((f) => ({
                ...f,
                alternateGreetings: [...f.alternateGreetings, ""],
              }))
            }
          >
            Add Alternate Greeting
          </Button>
        </Stack>

        {form.alternateGreetings.length === 0 ? (
          <Text as="span" size="xs" tone="muted" italic>
            No alternate greetings configured.
          </Text>
        ) : (
          form.alternateGreetings.map((alt, idx) => (
            <Stack
              key={`scenario-alt-greeting-${idx}`}
              direction="column"
              align="stretch"
              gap="2xs"
              fullWidth
            >
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="xs"
                fullWidth
              >
                <Text as="span" size="xs" weight="medium" tone="secondary">
                  Alternate Greeting {idx + 1}
                </Text>
                <Stack direction="row" align="center" gap="2xs">
                  <IconButton
                    icon="ArrowUp"
                    size="xs"
                    variant="ghost"
                    label={`Move Alternate Greeting ${idx + 1} up`}
                    disabled={idx === 0}
                    onClick={() => moveAlternateGreeting(idx, -1)}
                  />
                  <IconButton
                    icon="ArrowDown"
                    size="xs"
                    variant="ghost"
                    label={`Move Alternate Greeting ${idx + 1} down`}
                    disabled={idx === form.alternateGreetings.length - 1}
                    onClick={() => moveAlternateGreeting(idx, 1)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    leftIcon="Trash2"
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        alternateGreetings: f.alternateGreetings.filter(
                          (_, i) => i !== idx,
                        ),
                      }))
                    }
                  >
                    Remove
                  </Button>
                </Stack>
              </Stack>
              <TextArea
                aria-label={`Alternate Greeting ${idx + 1}`}
                rows={3}
                autoGrow
                value={alt}
                onChange={(e) =>
                  setForm((f) => {
                    const next = [...f.alternateGreetings];
                    next[idx] = e.target.value;
                    return { ...f, alternateGreetings: next };
                  })
                }
                placeholder={`Alternate opening scene #${idx + 1}…`}
              />
            </Stack>
          ))
        )}
      </Stack>

      <Stack direction="column" align="stretch" gap="xs" fullWidth>
        <Stack direction="row" align="center" justify="between" gap="xs" wrap>
          <Text as="span" size="xs" weight="semibold" tone="secondary">
            Linked Lorebooks ({form.linkedLorebookIds.length})
          </Text>
          <Text as="span" size="xs" tone="muted">
            Pre-selected automatically when choosing this Scenario in Setup.
          </Text>
        </Stack>

        {missingLinkedLorebookIds.length > 0 ? (
          <Stack direction="row" align="center" gap="xs" wrap>
            {missingLinkedLorebookIds.map((lbId) => (
              <Badge
                key={lbId}
                variant="warning"
                size="sm"
                pill
                leftIcon="AlertCircle"
                rightIcon={
                  <IconButton
                    icon="X"
                    size="xs"
                    variant="ghost"
                    label={`Unlink missing lorebook ${lbId}`}
                    onClick={() => toggleLorebook(lbId, false)}
                  />
                }
              >
                Missing: {lbId}
              </Badge>
            ))}
          </Stack>
        ) : null}

        {!lorebooksLoaded && availableLorebooks.length === 0 ? (
          <Card variant="panel" padding="sm" fullWidth>
            <Text as="span" size="xs" tone="muted" italic>
              Loading lorebooks…
            </Text>
          </Card>
        ) : availableLorebooks.length === 0 ? (
          <Card variant="panel" padding="sm" fullWidth>
            <Text as="span" size="xs" tone="muted" italic>
              No lorebooks in your library yet. Import or create a lorebook to
              link it here.
            </Text>
          </Card>
        ) : (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            {availableLorebooks.map((lb) => {
              const checked = form.linkedLorebookIds.includes(lb.id);
              return (
                <CheckboxRow
                  key={lb.id}
                  icon="BookMarked"
                  title={lb.name}
                  description={`${lb.entryCount} ${lb.entryCount === 1 ? "entry" : "entries"} · scan depth ${lb.scanDepth}`}
                  checked={checked}
                  onChange={(e) => toggleLorebook(lb.id, e.target.checked)}
                />
              );
            })}
          </Stack>
        )}
      </Stack>
    </Stack>
  );
}
