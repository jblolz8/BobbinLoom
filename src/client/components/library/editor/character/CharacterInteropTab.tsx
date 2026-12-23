import { useMemo, type Dispatch, type SetStateAction } from "react";
import type { LorebookSummary } from "../../../../../schemas";
import {
  Badge,
  Button,
  IconButton,
  SimpleSelect,
  Stack,
  StatusMessage,
  Text,
  TextArea,
} from "../../../base";
import type { CharacterForm } from "./characterEditorForm";

export type CharacterInteropTabProps = {
  editingIsCcv2: boolean;
  form: CharacterForm;
  setForm: Dispatch<SetStateAction<CharacterForm>>;
  availableLorebooks: LorebookSummary[];
};

export function CharacterInteropTab({
  editingIsCcv2,
  form,
  setForm,
  availableLorebooks,
}: CharacterInteropTabProps) {
  const unlinkableLorebooks = useMemo(
    () =>
      availableLorebooks.filter(
        (lb) => !form.linkedLorebookIds.includes(lb.id),
      ),
    [availableLorebooks, form.linkedLorebookIds],
  );

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {editingIsCcv2 ? (
        <StatusMessage variant="banner" tone="neutral" icon="Lock">
          Interop fields are read-only on unconverted CCv2 cards. Convert this
          card to BL Format to edit greetings, dialogue examples, or linked
          lorebooks.
        </StatusMessage>
      ) : null}

      <TextArea
        label="Personality (CCv2)"
        rows={3}
        autoGrow
        value={form.personality}
        onChange={(e) =>
          setForm((f) => ({ ...f, personality: e.target.value }))
        }
        placeholder="Optional concise personality summary injected via Character Personality marker / {{personality}}..."
        disabled={editingIsCcv2}
      />

      <TextArea
        label="Dialogue Examples (mes_example)"
        rows={4}
        autoGrow
        value={form.mesExample}
        onChange={(e) => setForm((f) => ({ ...f, mesExample: e.target.value }))}
        placeholder="<START>\n{{char}}: Example dialogue showing speech patterns..."
        disabled={editingIsCcv2}
      />

      <TextArea
        label="Opening Greeting (first_mes)"
        rows={4}
        autoGrow
        value={form.firstMes}
        onChange={(e) => setForm((f) => ({ ...f, firstMes: e.target.value }))}
        placeholder="First opening message for Start from Card Greeting (supports {{char}} and {{user}})..."
        disabled={editingIsCcv2}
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
          {!editingIsCcv2 ? (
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
          ) : null}
        </Stack>

        {form.alternateGreetings.length === 0 ? (
          <Text as="span" size="xs" tone="muted" italic>
            No alternate greetings configured.
          </Text>
        ) : (
          form.alternateGreetings.map((alt, idx) => (
            <Stack
              key={`alt-greeting-${idx}`}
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
                {!editingIsCcv2 ? (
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
                ) : null}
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
                placeholder={`Alternate opening scene #${idx + 1}...`}
                disabled={editingIsCcv2}
              />
            </Stack>
          ))
        )}
      </Stack>

      <Stack direction="column" align="stretch" gap="xs" fullWidth>
        <Text as="span" size="xs" weight="semibold" tone="secondary">
          Linked Lorebooks ({form.linkedLorebookIds.length})
        </Text>
        {form.linkedLorebookIds.length > 0 ? (
          <Stack direction="row" align="center" gap="xs" wrap>
            {form.linkedLorebookIds.map((lbId) => {
              const match = availableLorebooks.find((lb) => lb.id === lbId);
              const label = match?.name ?? lbId;
              return (
                <Badge
                  key={lbId}
                  variant="accent"
                  size="sm"
                  pill
                  leftIcon="BookOpen"
                  rightIcon={
                    !editingIsCcv2 ? (
                      <IconButton
                        icon="X"
                        size="xs"
                        variant="ghost"
                        label={`Unlink ${label}`}
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            linkedLorebookIds: f.linkedLorebookIds.filter(
                              (id) => id !== lbId,
                            ),
                          }))
                        }
                      />
                    ) : undefined
                  }
                >
                  {label}
                </Badge>
              );
            })}
          </Stack>
        ) : (
          <Text as="span" size="xs" tone="muted" italic>
            No lorebooks linked to this character.
          </Text>
        )}

        {!editingIsCcv2 && unlinkableLorebooks.length > 0 ? (
          <SimpleSelect
            label="Link a Lorebook"
            size="sm"
            fullWidth
            value=""
            placeholder="Select a lorebook to link…"
            options={unlinkableLorebooks.map((lb) => ({
              value: lb.id,
              label: `${lb.name} (${lb.entryCount} ${lb.entryCount === 1 ? "entry" : "entries"})`,
            }))}
            onChange={(lbId) => {
              if (!lbId) return;
              setForm((f) =>
                f.linkedLorebookIds.includes(lbId)
                  ? f
                  : {
                      ...f,
                      linkedLorebookIds: [...f.linkedLorebookIds, lbId],
                    },
              );
            }}
          />
        ) : null}
      </Stack>
    </Stack>
  );
}
