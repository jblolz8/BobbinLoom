import { useState } from "react";
import {
  formatClothingToText,
  parseClothingFromText,
} from "../../../../../engine/guidedSectionHelpers";
import type { Playthrough } from "../../../../../schemas";
import type { EditPlayerPayload } from "../../../../api";
import { Stack, StatusMessage, TextArea, TextInput } from "../../../base";
import { ConfirmModal, GuidedTextArea } from "../../../common";

export interface PlayerProfileModalProps {
  player: Playthrough["playerCharacter"];
  saving: boolean;
  error: string | null;
  onSave: (payload: EditPlayerPayload) => Promise<void>;
  onCancel: () => void;
}

export function PlayerProfileModal({
  player,
  saving,
  error,
  onSave,
  onCancel,
}: PlayerProfileModalProps) {
  const [name, setName] = useState(player.name);
  const [description, setDescription] = useState(player.description ?? "");
  const [bodyType, setBodyType] = useState(player.bodyType ?? "");
  const [appearance, setAppearance] = useState(player.appearance ?? "");
  const [clothingText, setClothingText] = useState(() =>
    formatClothingToText(player.clothing ?? []),
  );

  const trimmedName = name.trim();

  async function handleConfirm() {
    if (!trimmedName || saving) return;
    await onSave({
      name: trimmedName,
      description: description.trim(),
      bodyType: bodyType.trim(),
      appearance: appearance.trim(),
      clothing: parseClothingFromText(clothingText),
    });
  }

  return (
    <ConfirmModal
      title="Edit Player Profile"
      confirmLabel={saving ? "Saving…" : "Save Profile"}
      confirmDisabled={!trimmedName || saving}
      isLoading={saving}
      onConfirm={() => void handleConfirm()}
      onCancel={onCancel}
      maxWidth={560}
    >
      <Stack direction="column" align="stretch" gap="sm" fullWidth>
        {error ? (
          <StatusMessage variant="banner" tone="err">
            {error}
          </StatusMessage>
        ) : null}

        <TextInput
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Player character name"
          size="sm"
          autoFocus
        />

        <TextArea
          label="Description"
          rows={3}
          autoGrow
          autoGrowMax={180}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Background, personality, role in the story…"
          size="sm"
        />

        <GuidedTextArea
          sectionKind="body"
          label="Body"
          rows={3}
          value={bodyType}
          onChange={setBodyType}
          placeholder={"- Height: 5'10\"\n- Build: Average"}
        />

        <GuidedTextArea
          sectionKind="appearance"
          label="Appearance"
          rows={3}
          value={appearance}
          onChange={setAppearance}
          placeholder={"- Eyes: Alert\n- Hair: Dark"}
        />

        <GuidedTextArea
          sectionKind="clothing"
          label="Clothing"
          helperText="One garment per line as '- Slot: Garment' (optional '(state)' at end)."
          rows={4}
          value={clothingText}
          onChange={setClothingText}
          placeholder={"- Top: Linen shirt\n- Bottom: Travel trousers"}
        />
      </Stack>
    </ConfirmModal>
  );
}
