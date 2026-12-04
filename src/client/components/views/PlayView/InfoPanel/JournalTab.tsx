import { useEffect, useMemo, useState } from "react";
import type { LorebookSummary, Playthrough } from "../../../../../schemas";
import {
  buildImageUrl,
  clearPlaythroughCover,
  deleteCharacterPortrait,
  deleteGalleryImage,
  getCharacterAvatarUrl,
  listLorebooks,
  setOrUploadCharacterPortrait,
  setPlaythroughCover,
  uploadGalleryImage,
  type TokenUsage,
} from "../../../../api";
import {
  Accordion,
  AvatarBadge,
  Badge,
  Button,
  Card,
  FormGrid,
  Header,
  Icon,
  SearchBar,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";
import { buildCoverMedia } from "../../../../engine/coverMedia";
import {
  filterChapterEventGroups,
  getSortedMemoryEvents,
  groupEventsByChapter,
} from "../../../../engine/journalEvents";
import {
  GalleryModal,
  type GalleryUploadFile,
} from "../../../modals/GalleryModal";
import { JournalChaptersCard } from "./JournalChaptersCard";

export function JournalTab({
  playthrough,
  tokenUsage,
  actionLoading,
  onPlaythroughChange,
  onViewChapter,
  onCloseChapterComplete,
  onResummarizeChapter,
  resummarizingChapterId,
  onRevertToChapter,
  onStartNewWithSameScenario,
  onOpenTimelines,
  onRefreshContextUsage,
}: {
  playthrough: Playthrough;
  tokenUsage?: TokenUsage | null;
  actionLoading?: boolean;
  onPlaythroughChange: (updated: Playthrough) => void;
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
  onRefreshContextUsage?: (playthroughId: string) => void;
}) {
  const [lorebookSummaries, setLorebookSummaries] = useState<LorebookSummary[]>(
    [],
  );
  // Independent Event Log accordion state (decoupled from Chapters; Current Chapter defaults open).
  const [expandedEventGroups, setExpandedEventGroups] = useState<Set<string>>(
    () => new Set(["current"]),
  );
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [coverSaving, setCoverSaving] = useState(false);
  const [galleryUploading, setGalleryUploading] = useState(false);
  const [galleryDeletingFile, setGalleryDeletingFile] = useState<string | null>(
    null,
  );
  const [coverError, setCoverError] = useState<string | null>(null);

  // Filter state for Event Log
  const [eventSearch, setEventSearch] = useState("");
  const [minImportance, setMinImportance] = useState<number>(0);
  const [hoverImportance, setHoverImportance] = useState<number | null>(null);

  useEffect(() => {
    listLorebooks()
      .then(setLorebookSummaries)
      .catch(() => setLorebookSummaries([]));
  }, [playthrough.id]);

  const attachedLorebooks = lorebookSummaries.filter((lb) =>
    playthrough.lorebookIds?.includes(lb.id),
  );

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

  const events = useMemo(() => getSortedMemoryEvents(playthrough), [playthrough]);

  const chapterGroups = useMemo(
    () => groupEventsByChapter(playthrough),
    [playthrough],
  );

  // Filtered groups based on search & importance (includes tag matching)
  const filteredChapterGroups = useMemo(
    () => filterChapterEventGroups(chapterGroups, eventSearch, minImportance),
    [chapterGroups, eventSearch, minImportance],
  );

  function setEventGroupExpanded(groupKey: string, open: boolean) {
    setExpandedEventGroups((prev) => {
      const next = new Set(prev);
      if (open) next.add(groupKey);
      else next.delete(groupKey);
      return next;
    });
  }

  function renderStars(importance: number) {
    const count = Math.max(1, Math.min(5, Math.round(importance)));
    return (
      <Stack
        direction="row"
        align="center"
        gap="2xs"
        title={`Importance: ${importance.toFixed(1)}/5`}
      >
        {Array.from({ length: 5 }).map((_, i) => (
          <Icon
            key={i}
            name="Star"
            size={11}
            style={{
              opacity: i < count ? 1 : 0.2,
              color: "var(--status-warning)",
              fill: i < count ? "currentColor" : "none",
            }}
          />
        ))}
      </Stack>
    );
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

      {/* About this Playthrough (Setting & Scenario) */}
      {playthrough.scenarioDescription ? (
        <Card
          as="article"
          variant="elevated"
          padding="md"
          layout="column"
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs">
            <Icon name="Compass" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Setting &amp; Scenario
            </Text>
          </Stack>
          <Text as="p" size="xs" tone="secondary" leading="relaxed" preWrap>
            {playthrough.scenarioDescription}
          </Text>
          <Stack direction="row" align="center" justify="end" fullWidth>
            <Button
              variant="primary"
              size="sm"
              leftIcon="Copy"
              onClick={() =>
                onStartNewWithSameScenario(
                  playthrough.scenarioDescription!,
                  playthrough.personaId,
                  playthrough.initialCastIds,
                  playthrough.name,
                )
              }
              title="Start a new game using this scenario, cast, and persona"
            >
              Start New with Same Scenario
            </Button>
          </Stack>
        </Card>
      ) : null}

      {/* Lorebooks */}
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
            <Icon name="BookMarked" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Lorebooks
            </Text>
          </Stack>
          {attachedLorebooks.length > 0 ? (
            <Badge variant="neutral" size="xs" pill>
              {attachedLorebooks.length} attached
            </Badge>
          ) : null}
        </Stack>

        {attachedLorebooks.length === 0 ? (
          <StatusMessage variant="inline" tone="neutral" icon="BookX">
            No lorebooks attached to this playthrough
          </StatusMessage>
        ) : (
          <Stack direction="row" align="center" gap="xs" wrap fullWidth>
            {attachedLorebooks.map((lb) => (
              <Badge
                key={lb.id}
                variant="outline"
                size="sm"
                leftIcon="BookOpen"
                title={`${lb.entryCount} active lore entries`}
              >
                <Text as="span" size="xs" weight="medium">
                  {lb.name}
                </Text>
                <Text as="span" size="xs" tone="muted">
                  ({lb.entryCount} entries)
                </Text>
              </Badge>
            ))}
          </Stack>
        )}
      </Card>

      {/* Chapters & Earlier Story */}
      <JournalChaptersCard
        playthrough={playthrough}
        tokenUsage={tokenUsage}
        actionLoading={actionLoading}
        onPlaythroughChange={onPlaythroughChange}
        onViewChapter={onViewChapter}
        onCloseChapterComplete={onCloseChapterComplete}
        onResummarizeChapter={onResummarizeChapter}
        resummarizingChapterId={resummarizingChapterId}
        onRevertToChapter={onRevertToChapter}
        onRefreshContextUsage={onRefreshContextUsage}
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

      {/* Event Log (Chronological Adventure Log) */}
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
            <Icon name="Clock" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Event Log
            </Text>
          </Stack>
          <Badge variant="neutral" size="xs" pill>
            {events.length} event{events.length === 1 ? "" : "s"}
          </Badge>
        </Stack>

        {/* Filter Toolbar */}
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          wrap
          fullWidth
        >
          <Stack flex1>
            <SearchBar
              value={eventSearch}
              onChange={setEventSearch}
              placeholder="Search events (turn, type, tag, text)…"
              size="sm"
            />
          </Stack>
          <Card
            variant="panel"
            padding="xs"
            role="group"
            aria-label="Filter events by importance"
          >
            <Stack direction="row" align="center" gap="2xs">
              <Button
                variant={minImportance === 0 ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setMinImportance(0)}
                title="Show all events"
                aria-pressed={minImportance === 0}
              >
                All
              </Button>
              <Stack
                direction="row"
                align="center"
                gap="2xs"
                onMouseLeave={() => setHoverImportance(null)}
                role="radiogroup"
                aria-label="Minimum importance rating"
              >
                {[1, 2, 3, 4, 5].map((star) => {
                  const effectiveRating = hoverImportance ?? minImportance;
                  const isLit = star <= effectiveRating;
                  const isSelected = minImportance === star;

                  return (
                    <Button
                      key={star}
                      type="button"
                      size="xs"
                      variant={isSelected ? "secondary" : "ghost"}
                      iconOnly
                      onClick={() => {
                        setMinImportance((prev) => (prev === star ? 0 : star));
                      }}
                      onMouseEnter={() => setHoverImportance(star)}
                      title={`Filter by ${star}★ or higher (click again to reset)`}
                      aria-label={`${star} star${star === 1 ? "" : "s"} or higher`}
                    >
                      <Icon
                        name="Star"
                        size={12}
                        style={{
                          color: isLit
                            ? "var(--status-warning, #fbbf24)"
                            : "var(--text-disabled)",
                          fill: isLit ? "currentColor" : "none",
                        }}
                      />
                    </Button>
                  );
                })}
              </Stack>
            </Stack>
          </Card>
        </Stack>

        {events.length === 0 ? (
          <StatusMessage variant="inline" tone="neutral" icon="CalendarX">
            No recorded events yet
          </StatusMessage>
        ) : filteredChapterGroups.length === 0 ? (
          <StatusMessage variant="inline" tone="neutral" icon="Search">
            No events match current filter criteria
          </StatusMessage>
        ) : (
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            {filteredChapterGroups.map((group) => {
              const groupKey = group.chapterId ?? "current";
              const isExpanded = expandedEventGroups.has(groupKey);
              return (
                <Accordion
                  key={groupKey}
                  variant="panel"
                  size="sm"
                  icon={group.chapterId ? "BookOpen" : "Bookmark"}
                  title={group.chapterName}
                  open={isExpanded}
                  onOpenChange={(open) => setEventGroupExpanded(groupKey, open)}
                  badge={
                    <Stack direction="row" align="center" gap="2xs">
                      <Badge variant="neutral" size="xs" pill>
                        {group.events.length} event
                        {group.events.length !== 1 ? "s" : ""}
                      </Badge>
                      {group.turnRange ? (
                        <Badge variant="outline" size="xs">
                          T{group.turnRange.start} – T{group.turnRange.end}
                        </Badge>
                      ) : null}
                    </Stack>
                  }
                >
                  <Stack direction="column" align="stretch" gap="xs" fullWidth>
                    {group.events.map((e) => {
                      const isHigh = e.importance >= 4 && e.importance < 5;
                      const isCritical = e.importance >= 5;
                      return (
                        <Card
                          key={e.id}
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
                            wrap
                            fullWidth
                          >
                            <Stack direction="row" align="center" gap="xs" wrap>
                              <Badge
                                variant={
                                  isCritical
                                    ? "danger"
                                    : isHigh
                                      ? "warning"
                                      : "accent"
                                }
                                size="xs"
                              >
                                T{e.turn}
                              </Badge>
                              <Badge variant="outline" size="xs">
                                {e.type}
                              </Badge>
                            </Stack>
                            {renderStars(e.importance)}
                          </Stack>
                          <Text
                            as="p"
                            size="xs"
                            tone="secondary"
                            leading="snug"
                          >
                            {e.summary}
                          </Text>
                          {e.tags && e.tags.length > 0 ? (
                            <Stack direction="row" align="center" gap="2xs" wrap>
                              {e.tags.map((tag) => (
                                <Badge
                                  key={tag}
                                  variant="neutral"
                                  size="xs"
                                  pill
                                  style={{ cursor: "pointer" }}
                                  onClick={() => setEventSearch(tag)}
                                  title={`Filter Event Log by "${tag}"`}
                                >
                                  {tag}
                                </Badge>
                              ))}
                            </Stack>
                          ) : null}
                        </Card>
                      );
                    })}
                  </Stack>
                </Accordion>
              );
            })}
          </Stack>
        )}
      </Card>
    </Stack>
  );
}
