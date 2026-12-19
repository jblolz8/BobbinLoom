/** The chapter lifecycle's pure rules: how the next chapter opens, and whether a chapter's summary
 *  still describes what its messages say.
 *
 *  Sibling of `chapterRevert.ts`, and shared the same way: the server builds the opening instruction
 *  from this table, the close dialog renders its options from it, and the Chapters list derives
 *  freshness from the predicate. ONE table, so a mode the route would reject, or a blurb that
 *  promises something the prompt does not ask for, is a compile error rather than a runtime
 *  surprise.
 */
import type {
  Chapter,
  ChapterMetaSummary,
  ChapterOpeningMode,
  ChatMessage,
  Playthrough,
} from "../schemas";

/** Most-recent chapters injected verbatim into STORY SO FAR; older ones fold into
 *  the single rolling meta-summary (see ChapterMetaSummary). */
export const VERBATIM_CHAPTER_LIMIT = 3;
/** Auto-compact once verbatim chapters would exceed this count. */
export const COMPACT_TRIGGER_COUNT = 4;
/** Minimum visible current-chapter messages required before a chapter can be closed. */
export const MIN_CHAPTER_MESSAGES = 6;
/** Memory events at or above this importance pass verbatim into the compaction
 *  prompt — a deterministic floor so high-importance beats are never lost. */
export const IMPORTANCE_FLOOR = 3;

export type ChapterOpeningModeInfo = {
  id: ChapterOpeningMode;
  /** What the choice is called in the close dialog. */
  label: string;
  /** What it does, in the player's words — shown under the control, and never restated anywhere
   *  else. */
  blurb: string;
  /** The prompt clause that carries it. Not exported for display: it is the machine's copy of the
   *  same promise the blurb makes. */
  instruction: string;
};

const HAND_BACK =
  "Do not take actions on behalf of the player. Write in second person. End by presenting the current moment as an invitation for the player to act.";

export const CHAPTER_OPENING_MODES: readonly ChapterOpeningModeInfo[] = [
  {
    id: "continuation",
    label: "Continuation",
    blurb: "Resumes the scene in place, from the last thing that happened.",
    instruction:
      "Write an opening that resumes the story seamlessly: ground the player in their current location and situation, acknowledge what just happened where relevant, and pick up from the last thing that happened.",
  },
  {
    id: "shortJump",
    label: "Short time jump",
    blurb: "Opens moments later, close by, in a new situation.",
    instruction:
      "Write an opening set MOMENTS LATER. The immediate moment has passed: the player is still near where they were, and you may put them into a new but nearby situation.",
  },
  {
    id: "longJump",
    label: "Long time jump",
    blurb: "Opens after days, weeks or months, with the situation moved on.",
    instruction:
      "Write an opening set AFTER A LONG STRETCH OF TIME — days, weeks or months, whichever the story supports. The situation has moved on: say how much time has passed and what changed, and let the player arrive into a world that carried on without them.",
  },
  {
    id: "custom",
    label: "Custom — my message decides",
    blurb: "Opens exactly as the message you write describes.",
    instruction:
      "The player wrote the opening message below themselves: follow it exactly. It says when, where and how this chapter begins.",
  },
];

export function chapterOpeningModeInfo(
  mode: ChapterOpeningMode,
): ChapterOpeningModeInfo {
  return (
    CHAPTER_OPENING_MODES.find((entry) => entry.id === mode) ??
    CHAPTER_OPENING_MODES[0]
  );
}

/** `custom` is the one mode that cannot work without the player's own words. */
export function chapterOpeningModeNeedsMessage(
  mode: ChapterOpeningMode,
): boolean {
  return mode === "custom";
}

/**
 * The hidden user message that opens a chapter — the input of the opening turn.
 *
 * It is a USER message on purpose (the machinery needs a preceding user message for Retry to find,
 * and the turn contract parses user input), but it is recorded hidden so the chat shows only the
 * opening the model writes. The player's own opening message, when there is one, is a SEPARATE
 * visible message appended BEFORE this one: it stays in history, so a Retry re-opens with it
 * without this instruction being confused for it.
 */
export function buildChapterOpeningInstruction(
  mode: ChapterOpeningMode,
  message?: string,
): string {
  const info = chapterOpeningModeInfo(mode);
  const note = message?.trim() ?? "";
  const parts = [
    "A new chapter begins. The previous chapter has been archived and summarized — read the STORY SO FAR and CURRENT STATE before you write.",
    info.instruction,
  ];
  if (note) {
    parts.push(
      "The player opened this chapter with this message; treat it as their own contribution and honour it:\n<<<\n" +
        note +
        "\n>>>",
    );
  }
  parts.push(HAND_BACK);
  return parts.join(" ");
}

/** The moment a chapter's summary was last written. */
export function chapterSummaryStamp(chapter: Chapter): string {
  return chapter.updatedAt ?? chapter.createdAt;
}

/**
 * Whether the chapter's messages have been edited since its summary was written.
 *
 * Derived, never stored: `editChatMessage` is not the only writer of a message, and a stored flag
 * would rot on the first path that forgets it. Deriving it also means re-summarizing — which stamps
 * `chapter.updatedAt` — clears it with no second write to keep in sync.
 */
export function chapterSummaryIsStale(
  chapter: Chapter,
  messages: ChatMessage[],
): boolean {
  const stamp = chapterSummaryStamp(chapter);
  return messages.some(
    (message) =>
      message.chapterId === chapter.id &&
      typeof message.editedAt === "string" &&
      message.editedAt > stamp,
  );
}

/**
 * What a dismissal records: the chapter plus the latest edit it was dismissed FOR. Keying on the
 * chapter alone would silence the warning after the NEXT edit, which is the opposite of what
 * dismissing "I know about this edit" means.
 */
export function chapterStaleSignature(
  chapter: Chapter,
  messages: ChatMessage[],
): string {
  let latest = "";
  for (const message of messages) {
    if (
      message.chapterId !== chapter.id ||
      typeof message.editedAt !== "string"
    )
      continue;
    if (message.editedAt > latest) latest = message.editedAt;
  }
  return `${chapter.id}:${latest}`;
}

/**
 * Reconciles chapter records, meta-summaries, archived messages, and memory-event chapter tags
 * after a truncation or branch cut.
 *
 * - Drops any chapter whose messages are no longer completely present in `playthrough.messages`.
 * - When `unarchiveTrailingChapter` is true (used when branching from a message inside or at the
 *   end of a closed chapter), also un-archives the chapter owning the final surviving message so
 *   the newly created branch resumes live rather than opening empty.
 * - Un-archives surviving messages whose `chapterId` is no longer in `playthrough.chapters`
 *   (`delete msg.chapterId; msg.hidden = false`), while preserving synthetic hidden messages
 *   without a `chapterId`.
 * - Clears orphaned `chapterId` tags from all three memory layers and strips dropped chapter IDs
 *   from `storyMetaSummaries`.
 */
export function reconcileChaptersAfterTruncation(
  playthrough: Playthrough,
  options?: {
    unarchiveTrailingChapter?: boolean;
    dropChapterIds?: readonly string[];
  },
): void {
  const liveMessageIds = new Set(playthrough.messages.map((m) => m.id));
  const originalChapters = playthrough.chapters ?? [];
  const explicitDropIds = options?.dropChapterIds?.length
    ? new Set(options.dropChapterIds)
    : null;

  const droppedTrailingChapterId = options?.unarchiveTrailingChapter
    ? playthrough.messages[playthrough.messages.length - 1]?.chapterId
    : undefined;

  const survivingChapters = originalChapters.filter((ch) => {
    if (explicitDropIds?.has(ch.id)) return false;
    if (droppedTrailingChapterId && ch.id === droppedTrailingChapterId) {
      return false;
    }
    if (ch.messageIds.length > 0) {
      return ch.messageIds.every((id) => liveMessageIds.has(id));
    }
    return playthrough.messages.some((m) => m.chapterId === ch.id);
  });

  const validChapterIds = new Set(survivingChapters.map((c) => c.id));
  const survivingById = new Map(survivingChapters.map((c) => [c.id, c]));
  const chaptersChanged = survivingChapters.length !== originalChapters.length;

  if (chaptersChanged) {
    playthrough.chapters = survivingChapters;
  }

  if (playthrough.storyMetaSummaries?.length) {
    playthrough.storyMetaSummaries = playthrough.storyMetaSummaries
      .map((meta) => {
        const filteredIds = meta.chapterIds.filter((id) =>
          validChapterIds.has(id),
        );
        if (filteredIds.length === 0) {
          return { ...meta, chapterIds: filteredIds };
        }
        if (filteredIds.length === meta.chapterIds.length) {
          return meta;
        }
        const survivingMetaChapters = filteredIds
          .map((id) => survivingById.get(id))
          .filter((ch): ch is Chapter => Boolean(ch));
        const turnRange =
          survivingMetaChapters.length > 0
            ? {
                start: Math.min(
                  ...survivingMetaChapters.map((ch) => ch.turnRange.start),
                ),
                end: Math.max(
                  ...survivingMetaChapters.map((ch) => ch.turnRange.end),
                ),
              }
            : meta.turnRange;
        if (survivingMetaChapters.length === 1) {
          const sole = survivingMetaChapters[0];
          return {
            ...meta,
            chapterIds: filteredIds,
            turnRange,
            summary: sole.fullSummary,
            updatedAt: chapterSummaryStamp(sole),
          };
        }
        // Multiple chapters survive after dropping folded chapters: reset updatedAt
        // so `metaSummaryIsStale` surfaces the Stale badge immediately.
        return {
          ...meta,
          chapterIds: filteredIds,
          turnRange,
          updatedAt: "",
        };
      })
      .filter((meta) => meta.chapterIds.length > 0);
  }

  for (const msg of playthrough.messages) {
    if (msg.chapterId && !validChapterIds.has(msg.chapterId)) {
      delete msg.chapterId;
      msg.hidden = false;
    }
  }

  const untagOrphan = <T extends { chapterId?: string }>(event: T) => {
    if (event.chapterId && !validChapterIds.has(event.chapterId)) {
      delete event.chapterId;
    }
  };
  playthrough.memoryEvents.forEach(untagOrphan);
  playthrough.memoryLayers?.recent.forEach(untagOrphan);
  playthrough.memoryLayers?.compressed.forEach(untagOrphan);

  if (chaptersChanged) {
    const lastRemaining = survivingChapters[survivingChapters.length - 1];
    playthrough.currentChapterStartedAtTurn = lastRemaining
      ? lastRemaining.turnRange.end + 1
      : 1;
  }
}

/**
 * Resolves which archived chapter precedes a chapter-opening message.
 * - In the live chat (`viewingChapterId === null`), returns the most recently closed chapter.
 * - When viewing an archived chapter transcript, returns the chapter immediately before it
 *   (or `undefined` when viewing the very first chapter).
 */
export function findPreviousChapterForOpening(
  chapters: readonly Chapter[],
  viewingChapterId: string | null,
): Chapter | undefined {
  if (chapters.length === 0) return undefined;
  if (!viewingChapterId) return chapters[chapters.length - 1];
  const idx = chapters.findIndex((c) => c.id === viewingChapterId);
  return idx > 0 ? chapters[idx - 1] : undefined;
}

/**
 * Derived, never stored: whether any chapter folded into `meta` has had its summary
 * updated (re-summarized or manually edited) after `meta.updatedAt`.
 */
export function metaSummaryIsStale(
  meta: ChapterMetaSummary,
  chapters: readonly Chapter[],
): boolean {
  const foldedIds = new Set(meta.chapterIds);
  return chapters.some(
    (ch) => foldedIds.has(ch.id) && chapterSummaryStamp(ch) > meta.updatedAt,
  );
}

/**
 * Deterministic chronological ordering for chapters: compares `createdAt`, then
 * breaks same-millisecond ties by `turnRange.start` and `turnRange.end`.
 */
export function compareChaptersChronologically(a: Chapter, b: Chapter): number {
  return (
    a.createdAt.localeCompare(b.createdAt) ||
    a.turnRange.start - b.turnRange.start ||
    a.turnRange.end - b.turnRange.end
  );
}

/**
 * Returns oldest-first uncompacted chapters that exceed `verbatimLimit` and are eligible
 * (or pending retry after a failed compaction) to fold into `storyMetaSummaries`.
 */
export function pendingCompactionChapters(
  chapters: readonly Chapter[],
  metas: readonly ChapterMetaSummary[],
  verbatimLimit: number = VERBATIM_CHAPTER_LIMIT,
): Chapter[] {
  const foldedIds = new Set(metas.flatMap((m) => m.chapterIds));
  const uncompacted = chapters
    .filter((ch) => !foldedIds.has(ch.id))
    .sort(compareChaptersChronologically);
  if (uncompacted.length <= verbatimLimit) return [];
  return uncompacted.slice(0, uncompacted.length - verbatimLimit);
}
