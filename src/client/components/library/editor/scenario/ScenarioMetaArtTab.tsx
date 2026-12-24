import {
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { ScenarioCard } from "../../../../../schemas";
import {
  deleteScenarioCover,
  getScenarioCoverUrl,
  uploadScenarioCover,
} from "../../../../api";
import {
  Badge,
  Button,
  Card,
  CoverArt,
  FormGrid,
  Separator,
  Stack,
  StatusMessage,
  Text,
  TextInput,
  Tooltip,
} from "../../../base";
import { ImageCropModal } from "../../../common";
import type { ScenarioForm } from "./scenarioEditorForm";

export type ScenarioMetaArtTabProps = {
  editingId: string | null;
  scenario: ScenarioCard | null;
  form: ScenarioForm;
  setForm: Dispatch<SetStateAction<ScenarioForm>>;
  saving: boolean;
  onScenarioUpdated: (updated: ScenarioCard) => void;
  onRequestDelete: (id: string, name: string) => void;
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });
}

export function ScenarioMetaArtTab({
  editingId,
  scenario,
  form,
  setForm,
  saving,
  onScenarioUpdated,
  onRequestDelete,
}: ScenarioMetaArtTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverStatus, setCoverStatus] = useState<{
    text: string;
    isError?: boolean;
  } | null>(null);
  const [pendingCropSrc, setPendingCropSrc] = useState<{
    src: string;
    fileName: string;
  } | null>(null);

  const hasCover = Boolean(
    scenario && (scenario.customPortrait || scenario.avatarUpdatedAt),
  );

  async function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !editingId) return;
    setCoverStatus(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setPendingCropSrc({ src: dataUrl, fileName: file.name });
    } catch (err) {
      setCoverStatus({
        text:
          err instanceof Error ? err.message : "Failed to read selected image.",
        isError: true,
      });
    }
  }

  async function handleApplyCrop(dataBase64: string) {
    if (!editingId) return;
    setCoverBusy(true);
    setCoverStatus(null);
    try {
      const fileName = pendingCropSrc?.fileName ?? "cover.png";
      const res = await uploadScenarioCover(editingId, dataBase64, fileName);
      onScenarioUpdated(res.record);
      setPendingCropSrc(null);
      setCoverStatus({ text: "Scenario cover art updated." });
    } catch (err) {
      setCoverStatus({
        text:
          err instanceof Error ? err.message : "Failed to upload cover art.",
        isError: true,
      });
    } finally {
      setCoverBusy(false);
    }
  }

  async function handleDeleteCover() {
    if (!editingId) return;
    setCoverBusy(true);
    setCoverStatus(null);
    try {
      const res = await deleteScenarioCover(editingId);
      onScenarioUpdated(res.record);
      setCoverStatus({ text: "Scenario cover art removed." });
    } catch (err) {
      setCoverStatus({
        text:
          err instanceof Error ? err.message : "Failed to remove cover art.",
        isError: true,
      });
    } finally {
      setCoverBusy(false);
    }
  }

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {/* Cover Art Management */}
      <Card variant="panel" padding="md" fullWidth>
        <Stack direction="column" align="stretch" gap="sm" fullWidth>
          <Stack direction="row" align="center" justify="between" gap="xs" wrap>
            <Stack direction="row" align="center" gap="xs">
              <Text as="span" size="sm" weight="semibold">
                Scenario Cover Art
              </Text>
              {hasCover ? (
                <Badge variant="accent" size="xs" pill>
                  Cover Set
                </Badge>
              ) : (
                <Badge variant="neutral" size="xs" pill>
                  Placeholder
                </Badge>
              )}
            </Stack>
            <Text as="span" size="xs" tone="muted">
              Used in the Scenario Library and as Playthrough Cover Priority #3.
            </Text>
          </Stack>

          {coverStatus ? (
            <StatusMessage
              variant="banner"
              tone={coverStatus.isError ? "err" : "ok"}
              onDismiss={() => setCoverStatus(null)}
            >
              {coverStatus.text}
            </StatusMessage>
          ) : null}

          {!editingId ? (
            <StatusMessage variant="banner" tone="neutral">
              Save this scenario card first to upload and crop cover art.
            </StatusMessage>
          ) : (
            <Stack
              direction="row"
              align="start"
              gap="md"
              wrap
              fullWidth
            >
              <div className="w-[220px] shrink-0 overflow-hidden rounded-card border border-subtle">
                <CoverArt
                  cover={
                    hasCover && scenario
                      ? {
                          source: "scenario",
                          scenario: {
                            id: scenario.id,
                            name: form.name || scenario.name,
                            avatarUpdatedAt: scenario.avatarUpdatedAt,
                          },
                        }
                      : null
                  }
                  size="card"
                />
              </div>

              <Stack
                direction="column"
                align="start"
                gap="sm"
                flex1
              >
                <Text as="p" size="xs" tone="secondary">
                  Upload a PNG, JPEG, or WebP cover image and crop it cleanly
                  for gallery cards and playthrough covers.
                </Text>

                <Stack direction="row" align="center" gap="xs" wrap>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    leftIcon="Upload"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={saving || coverBusy}
                    isLoading={coverBusy}
                  >
                    Upload Cover
                  </Button>

                  {hasCover && scenario ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        leftIcon="Scissors"
                        onClick={() =>
                          setPendingCropSrc({
                            src: getScenarioCoverUrl(
                              scenario.id,
                              scenario.avatarUpdatedAt,
                            ),
                            fileName: "cover.png",
                          })
                        }
                        disabled={saving || coverBusy}
                      >
                        Crop Existing
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        leftIcon="Trash2"
                        onClick={() => void handleDeleteCover()}
                        disabled={saving || coverBusy}
                      >
                        Delete Cover
                      </Button>
                    </>
                  ) : null}
                </Stack>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => void handleFileSelected(e)}
                />
              </Stack>
            </Stack>
          )}
        </Stack>
      </Card>

      {/* Card Version & Spec Metadata */}
      <FormGrid cols={2} gap="sm">
        <TextInput
          label="Card Version (Optional)"
          value={form.cardVersion}
          placeholder="e.g. 1.0"
          helperText="Displayed on the scenario badge in the library when set."
          onChange={(e) =>
            setForm((f) => ({ ...f, cardVersion: e.target.value }))
          }
        />

        <Card variant="panel" padding="sm" fullWidth>
          <Stack direction="column" align="stretch" gap="2xs">
            <Text as="span" size="xs" weight="semibold" tone="secondary">
              Card Spec Metadata
            </Text>
            <Stack direction="row" align="center" gap="xs" wrap>
              <Badge variant="outline" size="xs" pill>
                {scenario?.spec ?? "bobbinloom_scenario"}
              </Badge>
              <Badge variant="neutral" size="xs" pill>
                v{scenario?.specVersion ?? "1.0"}
              </Badge>
              {scenario?.id ? (
                <Text as="span" size="xs" tone="muted" mono>
                  {scenario.id}
                </Text>
              ) : null}
            </Stack>
            {scenario?.updatedAt ? (
              <Text as="span" size="xs" tone="muted">
                Updated: {new Date(scenario.updatedAt).toLocaleString()}
              </Text>
            ) : null}
          </Stack>
        </Card>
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
                  Delete this scenario card and its saved assets from the
                  library. Linked playthroughs degrade gracefully without
                  crashing.
                </Text>
              </Stack>

              <Tooltip content="Delete this scenario card from the library">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  leftIcon="Trash2"
                  onClick={() => {
                    onRequestDelete(
                      editingId,
                      form.name.trim() || scenario?.name || "Scenario",
                    );
                  }}
                  disabled={saving || coverBusy}
                >
                  Delete Scenario
                </Button>
              </Tooltip>
            </Stack>
          </Card>
        </>
      ) : null}

      {pendingCropSrc ? (
        <ImageCropModal
          imageSrc={pendingCropSrc.src}
          characterName={form.name.trim() || scenario?.name || "Scenario"}
          onApply={(base64) => void handleApplyCrop(base64)}
          onClose={() => {
            if (!coverBusy) {
              setPendingCropSrc(null);
              setCoverStatus(null);
            }
          }}
          loading={coverBusy}
          error={coverStatus?.isError ? coverStatus.text : null}
        />
      ) : null}
    </Stack>
  );
}
