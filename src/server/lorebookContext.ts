import {
  collectLorebookEntries,
  scanLorebooks,
  type ActivatedEntry,
} from "../engine/lorebookScanner";
import type { LorebookEntry, LorebookFile } from "../schemas";
import { getLorebook } from "./store";

/** Budget estimate: 25% of max_tokens, ~4 chars/token. */
export function lorebookBudgetChars(maxTokens: number): number {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return 0;
  return Math.floor(maxTokens * 0.25 * 4);
}

function formatBudgetedLorebookContext(
  activated: readonly ActivatedEntry[],
  budgetChars: number,
): string {
  let used = 0;
  const included: string[] = [];
  for (const { entry: e } of activated) {
    if (!e.content || !e.content.trim()) continue;
    if (used + e.content.length > budgetChars) break;
    included.push(e.content);
    used += e.content.length;
  }
  if (included.length === 0) return "";
  return (
    "WORLD LORE (use this to ground your generation):\n" + included.join("\n\n")
  );
}

export function buildLorebookContextFromEntries(
  entries: LorebookEntry[],
  haystackText: string,
  budgetChars: number,
  lorebookDefaults: {
    scanDepth: number;
    caseSensitive: boolean;
    matchWholeWords: boolean;
  } = {
    scanDepth: 2,
    caseSensitive: false,
    matchWholeWords: false,
  },
): string {
  if (!Number.isFinite(budgetChars) || budgetChars <= 0) return "";
  const activated = scanLorebooks({
    messages: [{ role: "user", content: haystackText }],
    entries,
    lorebookDefaults,
  });
  return formatBudgetedLorebookContext(activated, budgetChars);
}

export function buildLorebookContext(
  lorebookIds: string[] | undefined,
  haystackText: string,
  budgetChars: number,
  lookupLorebook: (id: string) => LorebookFile | null = getLorebook,
): string {
  if (!lorebookIds || lorebookIds.length === 0) return "";
  if (!Number.isFinite(budgetChars) || budgetChars <= 0) return "";
  const books: Array<{ id: string; lorebook: LorebookFile }> = [];
  for (const id of new Set(lorebookIds)) {
    const lb = lookupLorebook(id);
    if (lb) books.push({ id, lorebook: lb });
  }
  const collected = collectLorebookEntries(books);
  if (collected.length === 0) return "";
  const activated = scanLorebooks({
    messages: [{ role: "user", content: haystackText }],
    collectedEntries: collected,
  });
  return formatBudgetedLorebookContext(activated, budgetChars);
}
