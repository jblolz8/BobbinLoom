import type { ChatMessage, Playthrough } from "../schemas";
import { sanitizeFilenameSlug } from "./promptEditorState";

export interface StoryExportOptions {
  /** Include archived chapter summaries under chapter headings (default true). */
  includeChapterSummaries?: boolean;
  /** Include the scenario description header when present (default true). */
  includeScenario?: boolean;
}

/**
 * Canonical visibility predicate shared by Story Search, Story Export, and ChatPanel.
 * Archived chapter messages carry BOTH `hidden: true` and `chapterId`, whereas
 * synthetic Continue AI / system instructions carry `hidden: true` with no `chapterId`.
 */
export function isVisibleStoryMessage(
  msg: Pick<ChatMessage, "hidden" | "chapterId">,
): boolean {
  return !msg.hidden || Boolean(msg.chapterId);
}

export function speakerLabel(
  role: ChatMessage["role"],
  playerName: string,
): string {
  if (role === "user") return playerName.trim() || "Player";
  if (role === "assistant") return "Narrator";
  return "System";
}

interface ExportChapterGroup {
  title: string;
  summary?: string;
  messages: ChatMessage[];
}

function groupStoryMessages(playthrough: Playthrough): ExportChapterGroup[] {
  const visible = playthrough.messages.filter(isVisibleStoryMessage);
  const chapters = playthrough.chapters ?? [];
  const byChapterId = new Map<string, ChatMessage[]>();
  const liveMessages: ChatMessage[] = [];

  for (const msg of visible) {
    if (msg.chapterId) {
      const bucket = byChapterId.get(msg.chapterId);
      if (bucket) {
        bucket.push(msg);
      } else {
        byChapterId.set(msg.chapterId, [msg]);
      }
    } else {
      liveMessages.push(msg);
    }
  }

  const groups: ExportChapterGroup[] = [];
  const consumedChapterIds = new Set<string>();

  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    consumedChapterIds.add(ch.id);
    const msgs = byChapterId.get(ch.id) ?? [];
    groups.push({
      title: `Chapter ${i + 1}: ${ch.name || "Untitled Chapter"}`,
      summary:
        ch.fullSummary?.trim() || ch.shortDescription?.trim() || undefined,
      messages: msgs,
    });
  }

  // Include any orphaned chapter-tagged messages defensively rather than dropping them.
  for (const [chapterId, msgs] of byChapterId) {
    if (consumedChapterIds.has(chapterId)) continue;
    groups.push({
      title: `Archived Chapter (${chapterId})`,
      messages: msgs,
    });
  }

  if (liveMessages.length > 0) {
    groups.push({
      title:
        chapters.length > 0
          ? `Chapter ${chapters.length + 1} (Current)`
          : "Story Transcript",
      messages: liveMessages,
    });
  }

  return groups;
}

/** Format a playthrough as clean human-readable Markdown prose. */
export function formatPlaythroughAsMarkdown(
  playthrough: Playthrough,
  options: StoryExportOptions = {},
): string {
  const includeChapterSummaries = options.includeChapterSummaries !== false;
  const includeScenario = options.includeScenario !== false;
  const playerName = playthrough.playerCharacter?.name ?? "Player";

  const lines: string[] = [];
  lines.push(`# ${playthrough.name || "Untitled Story"}`);
  lines.push("");

  if (includeScenario && playthrough.scenarioDescription?.trim()) {
    lines.push("## Scenario");
    lines.push("");
    lines.push(playthrough.scenarioDescription.trim());
    lines.push("");
  }

  const groups = groupStoryMessages(playthrough);
  for (const group of groups) {
    lines.push(`## ${group.title}`);
    lines.push("");
    if (includeChapterSummaries && group.summary) {
      lines.push(
        group.summary
          .split(/\r?\n/)
          .map((l) => `> ${l}`)
          .join("\n"),
      );
      lines.push("");
    }
    for (const msg of group.messages) {
      const text = msg.content.trim();
      if (!text) continue;
      lines.push(`### ${speakerLabel(msg.role, playerName)}`);
      lines.push("");
      lines.push(text);
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/** Format a playthrough as clean human-readable plain text. */
export function formatPlaythroughAsText(
  playthrough: Playthrough,
  options: StoryExportOptions = {},
): string {
  const includeChapterSummaries = options.includeChapterSummaries !== false;
  const includeScenario = options.includeScenario !== false;
  const playerName = playthrough.playerCharacter?.name ?? "Player";

  const title = playthrough.name || "Untitled Story";
  const lines: string[] = [];
  lines.push(title);
  lines.push("=".repeat(Math.max(3, title.length)));
  lines.push("");

  if (includeScenario && playthrough.scenarioDescription?.trim()) {
    lines.push("SCENARIO");
    lines.push("--------");
    lines.push(playthrough.scenarioDescription.trim());
    lines.push("");
  }

  const groups = groupStoryMessages(playthrough);
  for (const group of groups) {
    lines.push(group.title);
    lines.push("-".repeat(Math.max(3, group.title.length)));
    lines.push("");
    if (includeChapterSummaries && group.summary) {
      lines.push(`Summary: ${group.summary}`);
      lines.push("");
    }
    for (const msg of group.messages) {
      const text = msg.content.trim();
      if (!text) continue;
      lines.push(`[${speakerLabel(msg.role, playerName)}]`);
      lines.push(text);
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function buildStoryExportFileName(
  playthroughName: string,
  format: "md" | "txt",
): string {
  const slug =
    sanitizeFilenameSlug(playthroughName, "story")
      .slice(0, 64)
      .replace(/-+$/, "") || "story";
  return `${slug}.${format}`;
}
