import { useMemo, useState } from "react";
import type { Playthrough } from "../../../../../schemas";
import {
  buildImageUrl,
  clearPlaythroughCover,
  deleteCharacterPortrait,
  deleteGalleryImage,
  setOrUploadCharacterPortrait,
  setPlaythroughCover,
  uploadGalleryImage,
} from "../../../../api";
import { buildCoverMedia } from "../../../../engine/coverMedia";
import {
  Badge,
  Button,
  Card,
  FormGrid,
  Icon,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";
import {
  GalleryModal,
  type GalleryUploadFile,
} from "../../../modals/GalleryModal";

export type JournalMediaCardProps = {
  playthrough: Playthrough;
  onPlaythroughChange: (
    updated: Playthrough,
    options?: { skipContextRefresh?: boolean },
  ) => void;
};

/**
 * Archive-tab Media card showing the 2x2 cover preview grid and owning the GalleryModal
 * cover, gallery upload/delete, and character portrait actions.
 */
export function JournalMediaCard({
  playthrough,
  onPlaythroughChange,
}: JournalMediaCardProps) {
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [coverSaving, setCoverSaving] = useState(false);
  const [galleryUploading, setGalleryUploading] = useState(false);
  const [galleryDeletingFile, setGalleryDeletingFile] = useState<string | null>(
    null,
  );
  const [coverError, setCoverError] = useState<string | null>(null);

  // Newest first, hidden messages skipped, one entry per file — see buildCoverMedia.
  // Memoized on media-bearing slices so unrelated playthrough edits never rescan all messages.
  const { messages, chapters, galleryImages } = playthrough;
  const media = useMemo(
    () => buildCoverMedia({ messages, chapters, galleryImages }),
    [messages, chapters, galleryImages],
  );

  async function handlePickCover(file: string) {
    setCoverSaving(true);
    setCoverError(null);
    try {
      onPlaythroughChange(await setPlaythroughCover(playthrough.id, { file }));
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
      setCoverSaving(false);
    }
  }

  async function handleClearCover() {
    setCoverSaving(true);
    setCoverError(null);
    try {
      onPlaythroughChange(await clearPlaythroughCover(playthrough.id));
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
      setCoverSaving(false);
    }
  }

  async function handleUploadGallery(files: GalleryUploadFile[]) {
    if (!files.length) return;
    setGalleryUploading(true);
    setCoverError(null);
    let latest = playthrough;
    try {
      for (const f of files) {
        const res = await uploadGalleryImage(playthrough.id, {
          dataBase64: f.dataBase64,
          fileName: f.fileName,
        });
        latest = res.playthrough;
      }
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
      if (latest !== playthrough) {
        onPlaythroughChange(latest);
      }
      setGalleryUploading(false);
    }
  }

  async function handleDeleteGalleryImage(file: string) {
    setGalleryDeletingFile(file);
    setCoverError(null);
    try {
      const res = await deleteGalleryImage(playthrough.id, file);
      onPlaythroughChange(res.playthrough);
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
      setGalleryDeletingFile(null);
    }
  }

  async function handleSelectCharacterPortrait(
    characterId: string,
    file: string,
  ) {
    setCoverSaving(true);
    setCoverError(null);
    try {
      const res = await setOrUploadCharacterPortrait(
        playthrough.id,
        characterId,
        { file },
      );
      onPlaythroughChange(res.playthrough);
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
      setCoverSaving(false);
    }
  }

  async function handleDeleteCharacterPortrait(
    characterId: string,
    file: string,
  ) {
    setGalleryDeletingFile(file);
    setCoverError(null);
    try {
      const res = await deleteCharacterPortrait(
        playthrough.id,
        characterId,
        file,
      );
      onPlaythroughChange(res.playthrough);
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
      setGalleryDeletingFile(null);
    }
  }

  return (
    <>
      <Card
        as="section"
        variant="elevated"
        padding="sm"
        layout="column"
        fullWidth
      >
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs">
            <Icon name="Image" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Media
            </Text>
          </Stack>
          {media.length > 0 ? (
            <Badge variant="neutral" size="xs" pill>
              {media.length}
            </Badge>
          ) : null}
        </Stack>

        {media.length === 0 ? (
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            <StatusMessage variant="inline" tone="neutral" icon="Image">
              No images yet. An image on a message or uploaded to the gallery
              becomes this story&apos;s cover, and every image can be chosen or
              managed here.
            </StatusMessage>
            <Stack direction="row" justify="end" fullWidth>
              <Button
                variant="secondary"
                size="sm"
                leftIcon="Images"
                onClick={() => setGalleryOpen(true)}
              >
                Open Gallery Media
              </Button>
            </Stack>
          </Stack>
        ) : (
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            <FormGrid cols={2} gap="xs" keepColumnsOnMobile>
              {media.slice(0, 4).map((item) => {
                const isCurrentCover = playthrough.cover?.file === item.file;
                return (
                  <Card
                    key={item.file}
                    as="button"
                    type="button"
                    variant="panel"
                    padding="none"
                    active={isCurrentCover}
                    hoverable
                    onClick={() => setGalleryOpen(true)}
                    title={item.prompt || "Open the gallery"}
                  >
                    <Card.Cover
                      position="top"
                      aspect="square"
                      overlay={
                        isCurrentCover ? (
                          <Badge
                            variant="accent"
                            size="xs"
                            pill
                            leftIcon="Check"
                          >
                            Cover
                          </Badge>
                        ) : undefined
                      }
                    >
                      <img
                        src={buildImageUrl(item.file)}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                    </Card.Cover>
                  </Card>
                );
              })}
            </FormGrid>

            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              wrap
              fullWidth
            >
              <Text size="xs" tone="secondary">
                {media.length} {media.length === 1 ? "image" : "images"} across
                every chapter
              </Text>
              <Button
                variant="secondary"
                size="sm"
                leftIcon="Images"
                onClick={() => setGalleryOpen(true)}
              >
                Open Gallery Media
              </Button>
            </Stack>
          </Stack>
        )}
      </Card>

      {galleryOpen ? (
        <GalleryModal
          playthroughName={playthrough.name}
          media={media}
          chapters={playthrough.chapters ?? []}
          characters={playthrough.characters}
          currentFile={playthrough.cover?.file}
          hasManualCover={Boolean(playthrough.cover)}
          saving={coverSaving}
          uploading={galleryUploading}
          deletingFile={galleryDeletingFile}
          errorMessage={coverError ?? undefined}
          onPick={(file) => {
            void handlePickCover(file);
          }}
          onClear={() => {
            void handleClearCover();
          }}
          onUpload={(files) => {
            void handleUploadGallery(files);
          }}
          onDelete={(file) => {
            void handleDeleteGalleryImage(file);
          }}
          onSelectCharacterPortrait={(characterId, file) => {
            void handleSelectCharacterPortrait(characterId, file);
          }}
          onDeleteCharacterPortrait={(characterId, file) => {
            void handleDeleteCharacterPortrait(characterId, file);
          }}
          onClose={() => {
            setGalleryOpen(false);
            setCoverError(null);
          }}
        />
      ) : null}
    </>
  );
}
