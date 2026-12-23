import type { Dispatch, SetStateAction } from "react";
import type { CharacterTemplate } from "../../../../../schemas";
import { displayTitle } from "../../../../../engine/characterCards";
import {
  deleteCharacterProfileAvatar,
  getCharacterAvatarUrl,
  restoreOriginalCharacterAvatar,
  uploadCharacterAvatar,
} from "../../../../api";
import {
  Button,
  Card,
  FormGrid,
  Separator,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from "../../../base";
import { CharacterPortraitDrawer } from "../../../common";
import type { CharacterForm } from "./characterEditorForm";

export type CharacterMetaArtTabProps = {
  editingId: string | null;
  template: CharacterTemplate | null;
  form: CharacterForm;
  setForm: Dispatch<SetStateAction<CharacterForm>>;
  saving: boolean;
  onTemplateUpdated: (updated: CharacterTemplate) => void;
  onRequestDelete: (id: string, name: string) => void;
};

export function CharacterMetaArtTab({
  editingId,
  template,
  form,
  setForm,
  saving,
  onTemplateUpdated,
  onRequestDelete,
}: CharacterMetaArtTabProps) {
  const hasOriginalCcv2 = template?.cardRef?.kind === "png";
  const updatedAt = template?.avatarUpdatedAt;

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <CharacterPortraitDrawer
        entityId={template?.id}
        entityName={form.name}
        entityLabel="character card"
        portraitUrl={
          template
            ? getCharacterAvatarUrl(template.id, "portrait", updatedAt)
            : null
        }
        profileUrl={
          template
            ? getCharacterAvatarUrl(template.id, "profile", updatedAt)
            : null
        }
        originalUrl={
          template && hasOriginalCcv2
            ? getCharacterAvatarUrl(template.id, "original", updatedAt)
            : null
        }
        hasOriginalCcv2={hasOriginalCcv2}
        hasCustomPortrait={Boolean(template?.customPortrait)}
        hasProfileImage={Boolean(template?.profileImage)}
        onUploadPortrait={async (dataBase64, fileName) => {
          if (!editingId) return;
          const res = await uploadCharacterAvatar(
            editingId,
            "portrait",
            dataBase64,
            fileName,
          );
          onTemplateUpdated(res.record);
        }}
        onUploadProfile={async (dataBase64, fileName) => {
          if (!editingId) return;
          const res = await uploadCharacterAvatar(
            editingId,
            "profile",
            dataBase64,
            fileName,
          );
          onTemplateUpdated(res.record);
        }}
        onRestoreOriginalPortrait={async () => {
          if (!editingId) return;
          const res = await restoreOriginalCharacterAvatar(editingId);
          onTemplateUpdated(res.record);
        }}
        onDeletePortrait={async () => {
          if (!editingId) return;
          const res = await restoreOriginalCharacterAvatar(editingId);
          onTemplateUpdated(res.record);
        }}
        onDeleteProfile={async () => {
          if (!editingId) return;
          const res = await deleteCharacterProfileAvatar(editingId);
          onTemplateUpdated(res.record);
        }}
        disabled={saving}
      />

      <FormGrid cols={2} gap="sm">
        <TextInput
          label="Creator / Author (Optional)"
          value={form.creator}
          placeholder="e.g. @author or Anonymous"
          helperText="Credit for the original card author or creator."
          onChange={(e) => setForm((f) => ({ ...f, creator: e.target.value }))}
        />
        <TextInput
          label="Card Version (Optional)"
          value={form.cardVersion}
          placeholder="e.g. 1.0"
          helperText="Displayed on the card badge in the library when set (hidden if blank)."
          onChange={(e) =>
            setForm((f) => ({ ...f, cardVersion: e.target.value }))
          }
        />
      </FormGrid>

      {editingId ? (
        <>
          <Separator />
          <Card variant="panel" padding="md">
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="md"
              wrap
              fullWidth
            >
              <Stack direction="column" align="start" gap="2xs">
                <Text as="span" size="sm" weight="semibold" tone="danger">
                  Danger Zone
                </Text>
                <Text as="span" size="xs" tone="secondary">
                  Delete this character card and its saved assets from the
                  library.
                </Text>
              </Stack>

              <Tooltip content="Delete this character card from the library">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  leftIcon="Trash2"
                  onClick={() => {
                    const targetName = template
                      ? displayTitle(template)
                      : form.name;
                    onRequestDelete(editingId, targetName);
                  }}
                  disabled={saving}
                >
                  Delete Character
                </Button>
              </Tooltip>
            </Stack>
          </Card>
        </>
      ) : null}
    </Stack>
  );
}
