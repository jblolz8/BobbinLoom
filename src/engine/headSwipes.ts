import type {
  ChatMessage,
  Playthrough,
  SwipeCandidate,
  SwipeStateDelta,
  TurnSnapshot,
} from "../schemas";
import { isHeadAssistantMessage } from "./chapterRevert";
import {
  getAllMemoryEvents,
  pruneLorebookTimingStates,
  rotateMemoryEvents,
} from "./contextBudgeting";
import { restoreSnapshotState } from "./playthroughFactory";
import { applyStatePatch } from "./stateMutations";

export type ApplyHeadSwipeResult =
  | { ok: true; state: Playthrough; choices?: string[] }
  | { ok: false; status: number; error: string };

export { isHeadAssistantMessage };

function diffKeyedList<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
): {
  added: T[];
  updated: T[];
  removedIds: string[];
} {
  const beforeMap = new Map(before.map((item) => [item.id, item]));
  const afterIds = new Set(after.map((item) => item.id));
  const added: T[] = [];
  const updated: T[] = [];
  const removedIds: string[] = [];

  for (const item of after) {
    const prev = beforeMap.get(item.id);
    if (!prev) {
      added.push(structuredClone(item));
    } else if (JSON.stringify(prev) !== JSON.stringify(item)) {
      updated.push(structuredClone(item));
    }
  }
  for (const item of before) {
    if (!afterIds.has(item.id)) {
      removedIds.push(item.id);
    }
  }
  return { added, updated, removedIds };
}

function applyKeyedDelta<T extends { id: string }>(
  base: readonly T[],
  added?: readonly T[],
  updated?: readonly T[],
  removedIds?: readonly string[],
): T[] {
  const removedSet =
    removedIds && removedIds.length > 0 ? new Set(removedIds) : null;
  const updatedMap =
    updated && updated.length > 0
      ? new Map(updated.map((item) => [item.id, item]))
      : null;

  const result: T[] = [];
  for (const item of base) {
    if (removedSet?.has(item.id)) continue;
    const replacement = updatedMap?.get(item.id);
    result.push(structuredClone(replacement ?? item));
  }
  if (added && added.length > 0) {
    for (const item of added) {
      result.push(structuredClone(item));
    }
  }
  return result;
}

/**
 * Retroactively captures Candidate 0's lightweight deterministic bundle from
 * `(preHeadSnapshot, currentPlaythrough)` when `headSwipeState` wasn't initialized
 * yet (e.g. first swipe on a normal turn or a pre-Phase-9 save).
 *
 * Strictly obeys ADR-0002: stores ONLY changed entries and newly created events
 * (never clones unchanged characters, templates, world state, or historical events).
 */
export function captureRetroactiveSwipeCandidate(
  playthrough: Playthrough,
  preHeadSnapshot: TurnSnapshot | undefined,
  headMessage: ChatMessage,
  choices?: string[],
): SwipeCandidate {
  const candidateMessage = structuredClone(headMessage);
  if (!preHeadSnapshot) {
    return {
      message: candidateMessage,
      ...(choices ? { choices: [...choices] } : {}),
      turn: playthrough.turn,
    };
  }

  const delta: SwipeStateDelta = {};
  let hasDelta = false;

  const wsDiff = diffKeyedList(preHeadSnapshot.worldState, playthrough.worldState);
  if (wsDiff.added.length > 0) {
    delta.worldStateAdded = wsDiff.added;
    hasDelta = true;
  }
  if (wsDiff.updated.length > 0) {
    delta.worldStateUpdated = wsDiff.updated;
    hasDelta = true;
  }
  if (wsDiff.removedIds.length > 0) {
    delta.worldStateRemovedIds = wsDiff.removedIds;
    hasDelta = true;
  }

  if (
    JSON.stringify(preHeadSnapshot.playerCharacter) !==
    JSON.stringify(playthrough.playerCharacter)
  ) {
    delta.playerCharacter = structuredClone(playthrough.playerCharacter);
    hasDelta = true;
  }

  if (
    JSON.stringify(preHeadSnapshot.activeCharacters ?? []) !==
    JSON.stringify(playthrough.activeCharacters ?? [])
  ) {
    delta.activeCharacters = [...(playthrough.activeCharacters ?? [])];
    hasDelta = true;
  }

  const charDiff = diffKeyedList(preHeadSnapshot.characters, playthrough.characters);
  if (charDiff.added.length > 0) {
    delta.charactersAdded = charDiff.added;
    hasDelta = true;
  }
  if (charDiff.updated.length > 0) {
    delta.charactersUpdated = charDiff.updated;
    hasDelta = true;
  }
  if (charDiff.removedIds.length > 0) {
    delta.charactersRemovedIds = charDiff.removedIds;
    hasDelta = true;
  }

  const tplDiff = diffKeyedList(
    preHeadSnapshot.characterTemplates,
    playthrough.characterTemplates,
  );
  if (tplDiff.added.length > 0) {
    delta.characterTemplatesAdded = tplDiff.added;
    hasDelta = true;
  }
  if (tplDiff.updated.length > 0) {
    delta.characterTemplatesUpdated = tplDiff.updated;
    hasDelta = true;
  }
  if (tplDiff.removedIds.length > 0) {
    delta.characterTemplatesRemovedIds = tplDiff.removedIds;
    hasDelta = true;
  }

  if (
    JSON.stringify(preHeadSnapshot.inventory) !==
    JSON.stringify(playthrough.inventory)
  ) {
    delta.inventory = structuredClone(playthrough.inventory);
    hasDelta = true;
  }

  const itemDiff = diffKeyedList(
    preHeadSnapshot.itemCatalog ?? [],
    playthrough.itemCatalog ?? [],
  );
  if (itemDiff.added.length > 0) {
    delta.itemCatalogAdded = itemDiff.added;
    hasDelta = true;
  }
  if (itemDiff.updated.length > 0) {
    delta.itemCatalogUpdated = itemDiff.updated;
    hasDelta = true;
  }
  if (itemDiff.removedIds.length > 0) {
    delta.itemCatalogRemovedIds = itemDiff.removedIds;
    hasDelta = true;
  }

  const preEventIds = new Set(
    getAllMemoryEvents(preHeadSnapshot).map((e) => e.id),
  );
  const newEventArtifacts = getAllMemoryEvents(playthrough)
    .filter((e) => !preEventIds.has(e.id))
    .map((e) => structuredClone(e));

  const preTimingJson = JSON.stringify(
    preHeadSnapshot.lorebookTimingStates ?? {},
  );
  const curTiming = playthrough.lorebookTimingStates;
  const curTimingJson = JSON.stringify(curTiming ?? {});
  const timingChanged = curTimingJson !== preTimingJson;
  const hasCurTiming = Boolean(curTiming && Object.keys(curTiming).length > 0);

  return {
    message: candidateMessage,
    ...(choices ? { choices: [...choices] } : {}),
    ...(hasDelta ? { retroactiveDelta: delta } : {}),
    ...(newEventArtifacts.length > 0 ? { newEventArtifacts } : {}),
    ...(timingChanged && hasCurTiming
      ? { nextLorebookTimingStates: structuredClone(curTiming) }
      : {}),
    ...(timingChanged && !hasCurTiming
      ? { clearLorebookTimingStates: true }
      : {}),
    turn: playthrough.turn,
  };
}

function applyRetroactiveDelta(
  target: Playthrough,
  delta: SwipeStateDelta,
): void {
  if (
    delta.worldStateAdded ||
    delta.worldStateUpdated ||
    delta.worldStateRemovedIds
  ) {
    target.worldState = applyKeyedDelta(
      target.worldState,
      delta.worldStateAdded,
      delta.worldStateUpdated,
      delta.worldStateRemovedIds,
    );
  }
  if (delta.playerCharacter) {
    target.playerCharacter = structuredClone(delta.playerCharacter);
  }
  if (delta.activeCharacters) {
    target.activeCharacters = [...delta.activeCharacters];
  }
  if (
    delta.charactersAdded ||
    delta.charactersUpdated ||
    delta.charactersRemovedIds
  ) {
    target.characters = applyKeyedDelta(
      target.characters,
      delta.charactersAdded,
      delta.charactersUpdated,
      delta.charactersRemovedIds,
    );
  }
  if (
    delta.characterTemplatesAdded ||
    delta.characterTemplatesUpdated ||
    delta.characterTemplatesRemovedIds
  ) {
    target.characterTemplates = applyKeyedDelta(
      target.characterTemplates,
      delta.characterTemplatesAdded,
      delta.characterTemplatesUpdated,
      delta.characterTemplatesRemovedIds,
    );
  }
  if (delta.inventory) {
    target.inventory = structuredClone(delta.inventory);
  }
  if (
    delta.itemCatalogAdded ||
    delta.itemCatalogUpdated ||
    delta.itemCatalogRemovedIds
  ) {
    target.itemCatalog = applyKeyedDelta(
      target.itemCatalog ?? [],
      delta.itemCatalogAdded,
      delta.itemCatalogUpdated,
      delta.itemCatalogRemovedIds,
    );
  }
}

function candidateHasStateMutations(candidate: SwipeCandidate): boolean {
  return Boolean(
    candidate.resolvedStatePatch ||
      candidate.retroactiveDelta ||
      (candidate.newEventArtifacts && candidate.newEventArtifacts.length > 0) ||
      candidate.nextLorebookTimingStates ||
      candidate.clearLorebookTimingStates,
  );
}

/**
 * Deterministically switches the active head-turn swipe candidate (`< 1 / N >`)
 * by restoring the single pre-head `TurnSnapshot` and re-applying the chosen
 * candidate's lightweight bundle without minting new IDs or calling any LLM/embedding API.
 */
export function applyHeadSwipe(
  playthrough: Playthrough,
  messageId: string,
  index: number,
): ApplyHeadSwipeResult {
  const swipeState = playthrough.headSwipeState;
  if (!swipeState || swipeState.messageId !== messageId) {
    return {
      ok: false,
      status: 400,
      error: "No head swipe candidates exist for this message",
    };
  }
  if (!isHeadAssistantMessage(playthrough, messageId)) {
    return {
      ok: false,
      status: 400,
      error: "Only the latest assistant message can be swiped",
    };
  }
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= swipeState.candidates.length
  ) {
    return {
      ok: false,
      status: 400,
      error: `Swipe index out of bounds (expected 0..${swipeState.candidates.length - 1})`,
    };
  }

  const candidate = swipeState.candidates[index];
  if (index === swipeState.activeIndex) {
    return {
      ok: true,
      state: structuredClone(playthrough),
      choices: candidate.choices ? [...candidate.choices] : undefined,
    };
  }

  const preHeadSnapshot = playthrough.snapshots?.[messageId];
  const headIdx = playthrough.messages.length - 1;

  if (!preHeadSnapshot) {
    if (candidateHasStateMutations(candidate)) {
      return {
        ok: false,
        status: 400,
        error: "Pre-turn snapshot missing for head swipe state replay",
      };
    }
    const next = structuredClone(playthrough);
    next.messages[headIdx] = {
      ...structuredClone(candidate.message),
      id: messageId,
    };
    if (candidate.turn !== undefined) {
      next.turn = candidate.turn;
    }
    next.headSwipeState = {
      ...next.headSwipeState!,
      activeIndex: index,
    };
    next.updatedAt = new Date().toISOString();
    return {
      ok: true,
      state: next,
      choices: candidate.choices ? [...candidate.choices] : undefined,
    };
  }

  let next = structuredClone(playthrough);
  restoreSnapshotState(next, preHeadSnapshot);

  const headMsg = playthrough.messages[headIdx];
  const targetTurn =
    candidate.turn ??
    (headMsg.turn === 0 && preHeadSnapshot.turn === 0
      ? 0
      : preHeadSnapshot.turn + 1);

  if (candidate.retroactiveDelta) {
    applyRetroactiveDelta(next, candidate.retroactiveDelta);
    next.turn = targetTurn;
  } else if (candidate.resolvedStatePatch) {
    const patchRes = applyStatePatch(
      next,
      candidate.resolvedStatePatch,
      candidate.characterFormat,
      {
        pinnedWorldStateIds: candidate.deterministicIds?.worldStateIds,
        pinnedSimpleCharacterIds:
          candidate.deterministicIds?.simpleCharacterIds,
        pinnedSimpleCharacterTimestamps:
          candidate.deterministicIds?.simpleCharacterTimestamps,
        timestamp:
          candidate.deterministicIds?.updatedAt ?? candidate.message.createdAt,
        skipMemoryEvents: true,
        mutateInPlace: true,
      },
    );
    next = patchRes.state;
    next.turn = targetTurn;
    if (candidate.resolvedStatePatch.characterFleshOut?.characterId) {
      const fleshedChar = next.characters.find(
        (c) =>
          c.id === candidate.resolvedStatePatch?.characterFleshOut?.characterId,
      );
      if (fleshedChar && fleshedChar.fleshedOutAtTurn !== undefined) {
        fleshedChar.fleshedOutAtTurn = targetTurn;
      }
    }
  } else {
    next.turn = targetTurn;
  }

  if (candidate.newEventArtifacts && candidate.newEventArtifacts.length > 0) {
    for (const ev of candidate.newEventArtifacts) {
      next.memoryEvents.push(structuredClone(ev));
    }
    const rotated = rotateMemoryEvents(next);
    next.memoryEvents = rotated.memoryEvents;
    next.memoryLayers = rotated.memoryLayers;
  }

  if (candidate.clearLorebookTimingStates) {
    delete next.lorebookTimingStates;
  } else if (candidate.nextLorebookTimingStates !== undefined) {
    const pruned = pruneLorebookTimingStates(
      structuredClone(candidate.nextLorebookTimingStates),
      next.lorebookIds ?? [],
    );
    if (Object.keys(pruned).length > 0) {
      next.lorebookTimingStates = pruned;
    } else {
      delete next.lorebookTimingStates;
    }
  }

  next.messages[headIdx] = {
    ...structuredClone(candidate.message),
    id: messageId,
  };
  next.headSwipeState = {
    ...next.headSwipeState!,
    activeIndex: index,
  };
  next.updatedAt = new Date().toISOString();

  return {
    ok: true,
    state: next,
    choices: candidate.choices ? [...candidate.choices] : undefined,
  };
}

/** Commits the currently active head swipe by collapsing `headSwipeState` in place.
 *  Returns `true` if a `headSwipeState` was present and cleared. */
export function commitHeadSwipeState(playthrough: Playthrough): boolean {
  if (!playthrough.headSwipeState) return false;
  delete playthrough.headSwipeState;
  return true;
}

/** Keeps `headSwipeState.candidates[activeIndex].message` in sync when the head
 *  assistant message's text or images are edited, leaving sibling swipes intact. */
export function syncHeadSwipeActiveMessage(
  playthrough: Playthrough,
  message: ChatMessage,
): void {
  const swipeState = playthrough.headSwipeState;
  if (!swipeState || swipeState.messageId !== message.id) return;
  const active = swipeState.candidates[swipeState.activeIndex];
  if (!active) return;
  active.message = structuredClone(message);
}

/** Detaches a deleted gallery image file from all live swipe candidates. */
export function removeImageFromHeadSwipeCandidates(
  playthrough: Playthrough,
  file: string,
): boolean {
  const swipeState = playthrough.headSwipeState;
  if (!swipeState) return false;
  let changed = false;
  for (const cand of swipeState.candidates) {
    if (!cand.message.images?.length) continue;
    const nextImages = cand.message.images.filter((img) => img.file !== file);
    if (nextImages.length !== cand.message.images.length) {
      changed = true;
      if (nextImages.length > 0) cand.message.images = nextImages;
      else delete cand.message.images;
    }
  }
  return changed;
}

/** True when any non-active swipe candidate references images that may become
 *  orphans once `headSwipeState` is committed/cleared. */
export function hasNonActiveSwipeImages(playthrough: Playthrough): boolean {
  const swipeState = playthrough.headSwipeState;
  if (!swipeState || swipeState.candidates.length <= 1) return false;
  return swipeState.candidates.some(
    (cand, idx) =>
      idx !== swipeState.activeIndex && (cand.message.images?.length ?? 0) > 0,
  );
}
