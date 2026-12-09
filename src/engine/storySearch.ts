import type { ChatMessage, Playthrough } from "../schemas";
import { countOccurrences, snippetAround } from "./docsSearch";
import { isVisibleStoryMessage } from "./storyExport";

export const STORY_SEARCH_MIN_QUERY = 2;
export const STORY_SEARCH_MAX_QUERY = 120;
const STORY_SNIPPET_RADIUS = 60;

export interface StorySearchHit {
  messageId: string;
  role: ChatMessage["role"];
  chapterId: string | null;
  chapterLabel: string;
  turn?: number;
  matchCount: number;
  snippet: string;
}

export interface StorySearchResult {
  query: string;
  totalMatches: number;
  hits: StorySearchHit[];
}

/**
 * Search across all visible live AND archived chapter messages of a playthrough.
 * Exact literal, case-insensitive phrase matching reusing `docsSearch` primitives.
 */
export function searchPlaythroughMessages(
  playthrough: Playthrough,
  rawQuery: string,
): StorySearchResult {
  const query = rawQuery.trim().slice(0, STORY_SEARCH_MAX_QUERY);
  if (query.length < STORY_SEARCH_MIN_QUERY) {
    return { query, totalMatches: 0, hits: [] };
  }

  const chapterLabels = new Map<string, string>();
  const chapters = playthrough.chapters ?? [];
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    chapterLabels.set(
      ch.id,
      `Ch. ${i + 1}: ${ch.name || "Untitled Chapter"}`,
    );
  }

  const needleLower = query.toLowerCase();
  const hits: StorySearchHit[] = [];
  let totalMatches = 0;

  for (const msg of playthrough.messages) {
    if (!isVisibleStoryMessage(msg)) continue;
    const content = msg.content ?? "";
    if (!content) continue;
    const matchCount = countOccurrences(content, query);
    if (matchCount === 0) continue;

    const firstIndex = content.toLowerCase().indexOf(needleLower);
    const chapterId = msg.chapterId ?? null;
    const chapterLabel = chapterId
      ? (chapterLabels.get(chapterId) ?? "Archived Chapter")
      : "Current Chapter";

    totalMatches += matchCount;
    hits.push({
      messageId: msg.id,
      role: msg.role,
      chapterId,
      chapterLabel,
      ...(msg.turn !== undefined ? { turn: msg.turn } : {}),
      matchCount,
      snippet: snippetAround(
        content,
        Math.max(0, firstIndex),
        query.length,
        STORY_SNIPPET_RADIUS,
      ),
    });
  }

  return { query, totalMatches, hits };
}
