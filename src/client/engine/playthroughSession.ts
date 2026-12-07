import type { ChatMessage } from "../../schemas";

export type PlaythroughRequestSlot = "turn" | "image" | "action";

/**
 * Pure monotonic session & request-slot fence for `usePlaythrough`.
 *
 * Unlike an ID-only ref check, tracking both `sessionEpoch` and per-slot
 * `token` counters protects against:
 *  - out-of-order `loadPlaythrough(A)` settling after `loadPlaythrough(B)`,
 *  - same-ID re-entry (`A -> B -> A`) where an aborted request's `finally`
 *    would otherwise clobber the newly active request's loading flag or
 *    `AbortController` ref, and
 *  - Phase 6 SSE chunks arriving after a switch, cancel, or retry.
 */
export type PlaythroughSessionState = {
  activePlaythroughId: string | null;
  sessionEpoch: number;
  loadSeq: number;
  slots: Record<PlaythroughRequestSlot, number>;
};

export type PlaythroughRequestTicket = {
  playthroughId: string | null;
  sessionEpoch: number;
  slot: PlaythroughRequestSlot;
  token: number;
};

export type ContinueTurnMode = "reply" | "resume_truncated" | "continue_scene";

export type ContinueTurnResolution = {
  mode: ContinueTurnMode;
  instruction: string;
  tooltip: string;
};

const CONTINUE_REPLY_INSTRUCTION =
  "Continue the story from the player's last message. Respond directly to what the player said or did.";

const CONTINUE_RESUME_TRUNCATED_INSTRUCTION =
  "Continue seamlessly from where the previous assistant message was cut off. Pick up mid-thought or mid-scene without repeating earlier prose, and do not speak or act for the player.";

const CONTINUE_SCENE_INSTRUCTION =
  "Continue the scene naturally from the last assistant message without repeating earlier prose and without speaking or acting for the player.";

export function createPlaythroughSession(
  initialPlaythroughId: string | null = null,
): PlaythroughSessionState {
  return {
    activePlaythroughId: initialPlaythroughId,
    sessionEpoch: 0,
    loadSeq: 0,
    slots: {
      turn: 0,
      image: 0,
      action: 0,
    },
  };
}

/** Mint a load sequence token for an in-flight `getPlaythrough(id)` call. */
export function beginPlaythroughLoad(session: PlaythroughSessionState): number {
  session.loadSeq += 1;
  return session.loadSeq;
}

/** Returns true only if `loadSeq` is still the latest `loadPlaythrough` request. */
export function isLoadCurrent(
  session: PlaythroughSessionState,
  loadSeq: number,
): boolean {
  return session.loadSeq === loadSeq;
}

/**
 * Advance the active playthrough session, bumping `sessionEpoch` and every
 * slot token so all previously minted tickets (including same-ID re-entry)
 * become stale immediately.
 */
export function advancePlaythroughSession(
  session: PlaythroughSessionState,
  nextPlaythroughId: string | null,
): number {
  session.activePlaythroughId = nextPlaythroughId;
  session.sessionEpoch += 1;
  session.slots.turn += 1;
  session.slots.image += 1;
  session.slots.action += 1;
  return session.sessionEpoch;
}

/** Mint a per-slot ticket for an in-flight turn, image, or playthrough action. */
export function beginSlotRequest(
  session: PlaythroughSessionState,
  slot: PlaythroughRequestSlot,
): PlaythroughRequestTicket {
  session.slots[slot] += 1;
  return {
    playthroughId: session.activePlaythroughId,
    sessionEpoch: session.sessionEpoch,
    slot,
    token: session.slots[slot],
  };
}

/**
 * True iff the session has not switched/reset AND no newer request has
 * superseded this ticket in the same slot.
 */
export function isRequestCurrent(
  session: PlaythroughSessionState,
  ticket: PlaythroughRequestTicket,
): boolean {
  return (
    session.sessionEpoch === ticket.sessionEpoch &&
    session.activePlaythroughId === ticket.playthroughId &&
    session.slots[ticket.slot] === ticket.token
  );
}

/**
 * True iff the session is still on the same playthrough & epoch (useful for
 * fire-and-forget follow-ups like `maybeAutoGenerateImage` that are not bound
 * to a single slot token).
 */
export function isSessionCurrent(
  session: PlaythroughSessionState,
  playthroughId: string | null,
  sessionEpoch: number,
): boolean {
  return (
    session.sessionEpoch === sessionEpoch &&
    session.activePlaythroughId === playthroughId
  );
}

/**
 * Determine whether sending an empty composer can continue the story, and
 * choose the synthetic hidden instruction + tooltip matching the last visible
 * chat message.
 */
export function resolveContinueTurn(
  messages: readonly Pick<ChatMessage, "role" | "hidden" | "finishReason">[],
): ContinueTurnResolution | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.hidden) continue;

    if (message.role === "user") {
      return {
        mode: "reply",
        instruction: CONTINUE_REPLY_INSTRUCTION,
        tooltip: "Continue — ask the AI to respond to your last message",
      };
    }

    if (message.role === "assistant") {
      if (message.finishReason === "length") {
        return {
          mode: "resume_truncated",
          instruction: CONTINUE_RESUME_TRUNCATED_INSTRUCTION,
          tooltip: "Continue AI — resume the truncated response",
        };
      }
      return {
        mode: "continue_scene",
        instruction: CONTINUE_SCENE_INSTRUCTION,
        tooltip: "Continue AI — advance the scene without sending a player turn",
      };
    }

    return null;
  }

  return null;
}

/**
 * Determine which draft text (if any) to flush when switching away from a
 * playthrough. When a normal player send is in flight, `input` was transiently
 * cleared while `sendingMessage` holds the user's text — flush `sendingMessage`
 * so switching stories never wipes it. Skip flushing during a Continue turn
 * (`loading && sendingMessage === null`) or when deleting the playthrough.
 */
export function resolveDraftToFlushOnSwitch(opts: {
  input: string;
  sendingMessage: string | null;
  loading: boolean;
  skipDraftFlush?: boolean;
}): string | null {
  if (opts.skipDraftFlush) return null;
  if (opts.loading && opts.sendingMessage === null) return null;
  return opts.sendingMessage ?? opts.input;
}

export type ImageActionBusyFlags = {
  imageGeneratingId: string | null;
  imagePreviewMessageId: string | null;
  imageDeletingId: string | null;
  imageSaving: boolean;
  hasImageAbort: boolean;
};

/**
 * Single authoritative busy predicate across all message-image operations so
 * generate, preview, delete, save, and auto-image never overlap on the same
 * playthrough image slot.
 */
export function isImageActionBusy(flags: ImageActionBusyFlags): boolean {
  return Boolean(
    flags.imageGeneratingId ||
      flags.imagePreviewMessageId ||
      flags.imageDeletingId ||
      flags.imageSaving ||
      flags.hasImageAbort,
  );
}

export type DraftStorageLike = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

const DRAFT_KEY_PREFIX = "bobbinloom_draft_";

export function draftStorageKey(playthroughId: string): string {
  return `${DRAFT_KEY_PREFIX}${playthroughId}`;
}

export function defaultDraftStorage(): DraftStorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readLocalDraft(
  playthroughId: string,
  storage: DraftStorageLike | null = defaultDraftStorage(),
): { text: string; at: number } | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(draftStorageKey(playthroughId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { text?: unknown; at?: unknown };
    if (
      typeof parsed.text !== "string" ||
      typeof parsed.at !== "number" ||
      !Number.isFinite(parsed.at)
    ) {
      return null;
    }
    return { text: parsed.text, at: parsed.at };
  } catch {
    return null;
  }
}

export function writeLocalDraft(
  playthroughId: string,
  text: string,
  storage: DraftStorageLike | null = defaultDraftStorage(),
  now: number = Date.now(),
): void {
  if (!storage) return;
  try {
    if (text) {
      storage.setItem(
        draftStorageKey(playthroughId),
        JSON.stringify({ text, at: now }),
      );
    } else {
      storage.removeItem(draftStorageKey(playthroughId));
    }
  } catch {
    /* ignore storage quota / private-mode failures */
  }
}

/** Newer-wins resolution between the local and server draft copies. */
export function resolveDraft(
  playthrough: { id: string; draft?: string; draftUpdatedAt?: string } | null,
  storage: DraftStorageLike | null = defaultDraftStorage(),
): {
  text: string;
  localWins: boolean;
} {
  if (!playthrough) return { text: "", localWins: false };
  const local = readLocalDraft(playthrough.id, storage);
  const serverText = playthrough.draft ?? "";
  const parsedServerAt = playthrough.draftUpdatedAt
    ? new Date(playthrough.draftUpdatedAt).getTime()
    : 0;
  const serverAt = Number.isFinite(parsedServerAt) ? parsedServerAt : 0;
  if (local) {
    return local.at > serverAt
      ? { text: local.text, localWins: true }
      : { text: serverText, localWins: false };
  }
  return { text: serverText, localWins: false };
}

export function extractRawError(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "rawBody" in error &&
    typeof (error as { rawBody?: unknown }).rawBody === "string" &&
    (error as { rawBody: string }).rawBody.length > 0
  ) {
    return (error as { rawBody: string }).rawBody;
  }
  return error instanceof Error ? error.message : String(error);
}

export function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}
