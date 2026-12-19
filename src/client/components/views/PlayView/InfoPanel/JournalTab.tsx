import { useEffect, useMemo, useState } from "react";
import type { Playthrough } from "../../../../../schemas";
import {
  buildImageUrl,
  clearPlaythroughCover,
  deleteCharacterPortrait,
  deleteGalleryImage,
  getCharacterAvatarUrl,
  listProviderConnections,
  setOrUploadCharacterPortrait,
  setPlaythroughCover,
  uploadGalleryImage,
  type ProviderRegistry,
  type TokenUsage,
} from "../../../../api";
import { usePreferencesStore } from "../../../../stores/preferencesStore";
import {
  AvatarBadge,
  Badge,
  Button,
  Card,
  FormGrid,
  Header,
  Icon,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";
import { buildCoverMedia } from "../../../../engine/coverMedia";
import {
  GalleryModal,
  type GalleryUploadFile,
} from "../../../modals/GalleryModal";
import { JournalChaptersCard } from "./JournalChaptersCard";
import { JournalEventLogCard } from "./JournalEventLogCard";
import { JournalStoryContextCard } from "./JournalStoryContextCard";

export function JournalTab({
  playthrough,
  tokenUsage,
  journalFocusNonce,
  actionLoading,
  onPlaythroughChange,
  onViewChapter,
  onCloseChapterComplete,
  onResummarizeChapter,
  resummarizingChapterId,
  onRevertToChapter,
  onStartNewWithSameScenario,
  onOpenTimelines,
}: {
  playthrough: Playthrough;
  tokenUsage?: TokenUsage | null;
  journalFocusNonce?: number;
  actionLoading?: boolean;
  onPlaythroughChange: (
    updated: Playthrough,
    options?: { skipContextRefresh?: boolean },
  ) => void;
  onViewChapter: (chapterId: string) => void;
  onCloseChapterComplete: (tokenUsage: TokenUsage) => void;
  /** Re-runs the summarizer on an archived chapter (one implementation: the chat's own
   *  "Re-summarize previous chapter" action calls the same handler). */
  onResummarizeChapter: (chapterId: string) => void;
  resummarizingChapterId: string | null;
  /** Ask to revert to this chapter: everything after it is discarded and it becomes the running
   *  chapter again. The confirm dialog (with the counts and the backup button) lives in PlayView. */
  onRevertToChapter: (chapterId: string, chapterName: string) => void;
  onStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
  ) => void;
  onOpenTimelines?: () => void;
}) {
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [coverSaving, setCoverSaving] = useState(false);
  const [galleryUploading, setGalleryUploading] = useState(false);
  const [galleryDeletingFile, setGalleryDeletingFile] = useState<string | null>(
    null,
  );
  const [coverError, setCoverError] = useState<string | null>(null);

  // Shared provider registry for both Story Model & Preset and Event Log embeddings
  // so JournalTab issues a single /api/settings/providers request per playthrough/revision.
  const providersRevision = usePreferencesStore((s) => s.providersRevision);
  const [providerRegistry, setProviderRegistry] =
    useState<ProviderRegistry | null>(null);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [providersLoadFailed, setProvidersLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    listProviderConnections()
      .then((reg) => {
        if (active) {
          setProviderRegistry(reg);
          setProvidersLoaded(true);
          setProvidersLoadFailed(false);
        }
      })
      .catch(() => {
        if (active) {
          setProviderRegistry(null);
          setProvidersLoaded(false);
          setProvidersLoadFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [playthrough.id, providersRevision]);

  // Newest first, hidden messages skipped, one entry per file — see buildCoverMedia.
  const media = useMemo(() => buildCoverMedia(playthrough), [playthrough]);

  // Both writes answer with the whole document, which the play view already owns: handing it
  // back through the existing change channel is what keeps the card, the gallery badge and the
  // journal strip agreeing with the server without a second read.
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
    try {
      let latest = playthrough;
      for (const f of files) {
        const res = await uploadGalleryImage(playthrough.id, {
          dataBase64: f.dataBase64,
          fileName: f.fileName,
        });
        latest = res.playthrough;
      }
      onPlaythroughChange(latest);
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : String(e));
    } finally {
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
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {/* Header Row */}
      <Header
        variant="section"
        icon="BookOpen"
        title="Journal"
        actions={
          onOpenTimelines ? (
            <Button
              variant="outline"
              size="sm"
              leftIcon="GitFork"
              onClick={onOpenTimelines}
              title="View alternative timeline branches for this playthrough"
            >
              View Timelines
            </Button>
          ) : undefined
        }
      />

      {/* Live Story Context: Setting & Scenario, Story Model & Preset, Author's Note, Lorebooks */}
      <JournalStoryContextCard
        playthrough={playthrough}
        actionLoading={actionLoading}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={onStartNewWithSameScenario}
        providerRegistry={providerRegistry}
        providersLoaded={providersLoaded}
        providersLoadFailed={providersLoadFailed}
      />

      {/* Chapters & Earlier Story */}
      <JournalChaptersCard
        playthrough={playthrough}
        tokenUsage={tokenUsage}
        journalFocusNonce={journalFocusNonce}
        providerRegistry={providerRegistry}
        providersLoaded={providersLoaded}
        actionLoading={actionLoading}
        onPlaythroughChange={onPlaythroughChange}
        onViewChapter={onViewChapter}
        onCloseChapterComplete={onCloseChapterComplete}
        onResummarizeChapter={onResummarizeChapter}
        resummarizingChapterId={resummarizingChapterId}
        onRevertToChapter={onRevertToChapter}
      />

      {/* Media */}
      <Card
        as="section"
        variant="elevated"
        padding="md"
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
          onClose={() => setGalleryOpen(false)}
        />
      ) : null}

      {/* Dramatis Personae (Cast & Acquaintances) */}
      <Card
        as="section"
        variant="elevated"
        padding="md"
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
            <Icon name="Users" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Dramatis Personae
            </Text>
          </Stack>
          <Badge variant="neutral" size="xs" pill>
            {playthrough.characters.length} persons
          </Badge>
        </Stack>

        {playthrough.characters.length === 0 ? (
          <StatusMessage variant="inline" tone="neutral" icon="UserX">
            No cast or characters encountered yet
          </StatusMessage>
        ) : (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            {playthrough.characters.map((c) => {
              const isActive = (playthrough.activeCharacters ?? []).includes(
                c.id,
              );
              const localTpl = c.templateId
                ? playthrough.characterTemplates.find(
                    (t) => t.id === c.templateId,
                  )
                : undefined;
              const avatarSrc = c.avatarFile
                ? buildImageUrl(c.avatarFile, playthrough.id)
                : c.templateId
                  ? getCharacterAvatarUrl(
                      c.templateId,
                      "profile",
                      localTpl?.avatarUpdatedAt,
                    )
                  : undefined;
              return (
                <Card key={c.id} variant="panel" padding="sm" fullWidth>
                  <Stack direction="row" align="start" gap="sm" fullWidth>
                    <AvatarBadge
                      src={avatarSrc}
                      name={c.name}
                      icon="User"
                      size="sm"
                    />
                    <Stack
                      direction="column"
                      align="stretch"
                      gap="2xs"
                      flex1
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
                          <Text
                            as="strong"
                            size="xs"
                            weight="semibold"
                            title={c.name}
                          >
                            {c.name}
                          </Text>
                          {c.storyRole ? (
                            <Badge
                              variant="neutral"
                              size="xs"
                              title={`Role: ${c.storyRole}`}
                            >
                              {c.storyRole}
                            </Badge>
                          ) : null}
                        </Stack>
                        <Badge
                          variant={isActive ? "success" : "neutral"}
                          size="xs"
                          pill
                        >
                          {isActive ? "● In Scene" : "○ Off-Screen"}
                        </Badge>
                      </Stack>
                      {c.description ? (
                        <Text as="p" size="xs" tone="muted" leading="snug">
                          {c.description}
                        </Text>
                      ) : c.memorySummary ? (
                        <Text as="p" size="xs" tone="muted" leading="snug">
                          {c.memorySummary}
                        </Text>
                      ) : null}
                    </Stack>
                  </Stack>
                </Card>
              );
            })}
          </Stack>
        )}
      </Card>

      {/* Event Log (Curatable Chronological Adventure Log) */}
      <JournalEventLogCard
        playthrough={playthrough}
        actionLoading={actionLoading}
        onPlaythroughChange={onPlaythroughChange}
        providerRegistry={providerRegistry}
      />
    </Stack>
  );
}
