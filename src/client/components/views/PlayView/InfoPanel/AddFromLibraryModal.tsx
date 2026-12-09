import { useMemo, useState } from "react";
import { displayTitle } from "../../../../../engine/characterCards";
import type { CharacterInstance, CharacterTemplate } from "../../../../../schemas";
import { getCharacterAvatarUrl } from "../../../../api";
import { getAddableLibraryTemplates } from "../../../../engine/castSelectors";
import {
  AvatarBadge,
  Badge,
  Card,
  CheckboxRow,
  SearchBar,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";
import { ConfirmModal } from "../../../common";

export interface AddFromLibraryModalProps {
  libraryTemplates: readonly CharacterTemplate[];
  playthroughCharacters: readonly CharacterInstance[];
  saving: boolean;
  error: string | null;
  onAdd: (templateId: string, inScene: boolean) => Promise<void>;
  onCancel: () => void;
}

export function AddFromLibraryModal({
  libraryTemplates,
  playthroughCharacters,
  saving,
  error,
  onAdd,
  onCancel,
}: AddFromLibraryModalProps) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inScene, setInScene] = useState(true);

  const addable = useMemo(
    () =>
      getAddableLibraryTemplates(libraryTemplates, playthroughCharacters, query),
    [libraryTemplates, playthroughCharacters, query],
  );

  const selectedTemplate = useMemo(
    () => addable.find((t) => t.id === selectedId) ?? null,
    [addable, selectedId],
  );

  async function handleConfirm() {
    if (!selectedTemplate || saving) return;
    await onAdd(selectedTemplate.id, inScene);
  }

  return (
    <ConfirmModal
      title="Add Character from Library"
      confirmLabel={saving ? "Adding…" : "Add to Story"}
      confirmDisabled={!selectedTemplate || saving}
      isLoading={saving}
      onConfirm={() => void handleConfirm()}
      onCancel={onCancel}
      maxWidth={540}
    >
      <Stack direction="column" align="stretch" gap="sm" fullWidth>
        {error ? (
          <StatusMessage variant="banner" tone="err">
            {error}
          </StatusMessage>
        ) : null}

        <SearchBar
          value={query}
          onChange={setQuery}
          placeholder="Search library characters by name, tag, or creator…"
          size="sm"
        />

        <CheckboxRow
          icon="UserCheck"
          title="Place Active (In Scene)"
          checked={inScene}
          onChange={(e) => setInScene(e.target.checked)}
          description="Include this character in the current scene immediately; uncheck to add them Off-Screen."
        />

        {addable.length === 0 ? (
          <StatusMessage variant="inline" tone="neutral" icon="Users">
            {query.trim()
              ? "No eligible library characters match your search."
              : "No additional BobbinLoom characters available to add (CCv2 cards must be converted first, and characters already in this story are hidden)."}
          </StatusMessage>
        ) : (
          <div className="max-h-[300px] overflow-y-auto flex flex-col gap-1.5 pr-1">
            {addable.map((tpl) => {
              const active = tpl.id === selectedId;
              return (
                <Card
                  key={tpl.id}
                  as="button"
                  type="button"
                  variant="panel"
                  padding="sm"
                  active={active}
                  hoverable
                  fullWidth
                  onClick={() => setSelectedId(tpl.id)}
                >
                  <Stack direction="row" align="center" gap="sm" fullWidth>
                    <AvatarBadge
                      src={getCharacterAvatarUrl(
                        tpl.id,
                        "profile",
                        tpl.avatarUpdatedAt,
                      )}
                      name={tpl.name}
                      icon="User"
                      size="sm"
                    />
                    <Stack direction="column" align="start" gap="2xs" flex1>
                      <Stack direction="row" align="center" gap="xs" wrap>
                        <Text as="strong" size="sm" weight="semibold">
                          {displayTitle(tpl)}
                        </Text>
                        {tpl.creator ? (
                          <Badge variant="outline" size="xs">
                            by {tpl.creator}
                          </Badge>
                        ) : null}
                      </Stack>
                      {tpl.summary ? (
                        <Text
                          size="xs"
                          tone="secondary"
                          leading="snug"
                          truncate
                        >
                          {tpl.summary}
                        </Text>
                      ) : null}
                    </Stack>
                  </Stack>
                </Card>
              );
            })}
          </div>
        )}
      </Stack>
    </ConfirmModal>
  );
}
