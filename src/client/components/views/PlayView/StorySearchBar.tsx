import { useEffect, useMemo, useState } from "react";
import {
  buildStoryExportFileName,
  formatPlaythroughAsMarkdown,
  formatPlaythroughAsText,
  speakerLabel,
} from "../../../../engine/storyExport";
import {
  STORY_SEARCH_MIN_QUERY,
  searchPlaythroughMessages,
  type StorySearchHit,
} from "../../../../engine/storySearch";
import type { Playthrough } from "../../../../schemas";
import { downloadBlob } from "../../../utils/download";
import {
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SearchBar,
  Stack,
  Text,
} from "../../base";

export interface StorySearchBarProps {
  playthrough: Playthrough;
  onJumpToMessage: (messageId: string, chapterId: string | null) => void;
}

export function StorySearchBar({
  playthrough,
  onJumpToMessage,
}: StorySearchBarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeHitIdx, setActiveHitIdx] = useState(0);

  // Reset search state cleanly when switching playthroughs.
  useEffect(() => {
    setQuery("");
    setActiveHitIdx(0);
    setSearchOpen(false);
  }, [playthrough.id]);

  const result = useMemo(
    () =>
      searchOpen
        ? searchPlaythroughMessages(playthrough, query)
        : { query: "", totalMatches: 0, hits: [] as StorySearchHit[] },
    [searchOpen, playthrough, query],
  );

  const clampedIdx =
    result.hits.length > 0 ? Math.min(activeHitIdx, result.hits.length - 1) : 0;

  function handleJump(idx: number) {
    const hit = result.hits[idx];
    if (!hit) return;
    setActiveHitIdx(idx);
    onJumpToMessage(hit.messageId, hit.chapterId);
  }

  function handleStep(delta: number) {
    if (result.hits.length === 0) return;
    const next =
      (clampedIdx + delta + result.hits.length) % result.hits.length;
    handleJump(next);
  }

  function handleExportStory(format: "md" | "txt") {
    const text =
      format === "txt"
        ? formatPlaythroughAsText(playthrough)
        : formatPlaythroughAsMarkdown(playthrough);
    const mime =
      format === "txt"
        ? "text/plain; charset=utf-8"
        : "text/markdown; charset=utf-8";
    const fileName = buildStoryExportFileName(playthrough.name, format);
    downloadBlob(new Blob([text], { type: mime }), fileName);
  }

  const trimmedQuery = query.trim();

  return (
    <div className="px-3 pt-2 pb-1 border-b border-border-subtle bg-panel/60">
      <Stack direction="column" align="stretch" gap="xs" fullWidth>
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          wrap
          fullWidth
        >
          <Button
            variant={searchOpen ? "secondary" : "ghost"}
            size="xs"
            leftIcon="Search"
            onClick={() => setSearchOpen((prev) => !prev)}
            title="Search across all live and archived chapter messages"
          >
            Search Story
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                leftIcon="Download"
                title="Download readable story transcript"
              >
                Export Story
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                icon="FileText"
                onSelect={() => handleExportStory("md")}
              >
                Export Story (.md)
              </DropdownMenuItem>
              <DropdownMenuItem
                icon="AlignLeft"
                onSelect={() => handleExportStory("txt")}
              >
                Export Story (.txt)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Stack>

        {searchOpen ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            <Stack direction="row" align="center" gap="xs" fullWidth>
              <div className="flex-1 min-w-0">
                <SearchBar
                  value={query}
                  onChange={(val) => {
                    setQuery(val);
                    setActiveHitIdx(0);
                  }}
                  placeholder="Search story transcript across all chapters…"
                  size="sm"
                />
              </div>
              {result.hits.length > 0 ? (
                <Stack direction="row" align="center" gap="2xs">
                  <Badge variant="info" size="xs" pill>
                    {clampedIdx + 1}/{result.hits.length} ({result.totalMatches}{" "}
                    {result.totalMatches === 1 ? "hit" : "hits"})
                  </Badge>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    leftIcon="ChevronUp"
                    aria-label="Previous search hit"
                    title="Previous match"
                    onClick={() => handleStep(-1)}
                  />
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    leftIcon="ChevronDown"
                    aria-label="Next search hit"
                    title="Next match"
                    onClick={() => handleStep(1)}
                  />
                </Stack>
              ) : null}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setSearchOpen(false);
                  setQuery("");
                }}
              >
                Close
              </Button>
            </Stack>

            {trimmedQuery.length >= STORY_SEARCH_MIN_QUERY ? (
              result.hits.length === 0 ? (
                <Text size="xs" tone="secondary">
                  No messages match &ldquo;{trimmedQuery}&rdquo;.
                </Text>
              ) : (
                <div className="max-h-[180px] overflow-y-auto flex flex-col gap-1 pr-1">
                  {result.hits.map((hit, idx) => (
                    <Card
                      key={hit.messageId}
                      as="button"
                      type="button"
                      variant="panel"
                      padding="xs"
                      active={idx === clampedIdx}
                      hoverable
                      fullWidth
                      onClick={() => handleJump(idx)}
                    >
                      <Stack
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
                          <Stack direction="row" align="center" gap="2xs" wrap>
                            <Badge
                              variant={hit.chapterId ? "outline" : "accent"}
                              size="xs"
                              pill
                            >
                              {hit.chapterLabel}
                            </Badge>
                            <Badge variant="neutral" size="xs">
                              {speakerLabel(
                                hit.role,
                                playthrough.playerCharacter.name,
                              )}
                            </Badge>
                          </Stack>
                          {hit.matchCount > 1 ? (
                            <Text as="span" size="xs" tone="muted">
                              {hit.matchCount} matches
                            </Text>
                          ) : null}
                        </Stack>
                        <Text
                          size="xs"
                          tone="secondary"
                          leading="snug"
                          truncate
                        >
                          {hit.snippet}
                        </Text>
                      </Stack>
                    </Card>
                  ))}
                </div>
              )
            ) : trimmedQuery.length > 0 ? (
              <Text size="xs" tone="muted">
                Type at least {STORY_SEARCH_MIN_QUERY} characters to search.
              </Text>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </div>
  );
}
