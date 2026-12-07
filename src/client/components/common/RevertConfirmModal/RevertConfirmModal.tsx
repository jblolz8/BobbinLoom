import { useMemo, useState } from "react";
import type { Playthrough } from "../../../../schemas";
import {
  describeDeletion,
  planDeletion,
  planRevert,
  retryAnchorMessageId,
  toRevertAnchor,
  type RevertTarget,
} from "../../../../engine/chapterRevert";
import { duplicatePlaythrough } from "../../../api";
import { Button } from "../../base";
import { ConfirmModal } from "../ConfirmModal/ConfirmModal";

/**
 * Which destructive rewind is being confirmed.
 *
 * A retry plans its deletion from the response's own user message and regenerates afterwards; a
 * revert plans it from the archived anchor and generates nothing. They share this dialog because they
 * ask the same question — how much goes — and one implementation of the facts block is what keeps the
 * two answers honest.
 */
export type RewindMode = "revert" | "retry";

export type RevertConfirmModalProps = {
  playthrough: Playthrough;
  /** The chapter or response being reverted to, or the response being replaced. For a retry only
   *  `id` is read; `label` is display-only and goes unused. */
  target: RevertTarget;
  mode?: RewindMode;
  /** The operation is in flight. A retry never sets this: its dialog closes on confirm and the turn
   *  runs inline in the chat, so this is the revert's own progress and the backup click's. */
  isLoading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * The guard in front of an irreversible revert.
 *
 * Two things make it honest rather than ominous: the numbers come from the SAME plan the server
 * executes (`planRevert` / `describeDeletion`), so the dialog cannot promise a smaller deletion than
 * the one that happens; and when the story has no restore point at that point it says so, because
 * the world state then stays as it is.
 *
 * **Duplicate as backup** is the only recovery path, and it is deliberately a separate click: the
 * copy runs on its own, reports itself, and leaves the dialog open. A failed copy can never ride
 * along with the destructive write.
 */
export function RevertConfirmModal({
  playthrough,
  target,
  mode = "revert",
  isLoading = false,
  onConfirm,
  onCancel,
}: RevertConfirmModalProps) {
  const [backupState, setBackupState] = useState<{
    kind: "idle" | "saving" | "done" | "error";
    name?: string;
    error?: string;
  }>({
    kind: "idle",
  });
  const isRetry = mode === "retry";

  // The plan the SERVER will execute, either way: a revert's anchor is the chapter or archived
  // message, a retry's is the user message that produced the response being replaced. Same planner,
  // same facts function, so neither dialog can promise a smaller deletion than the one that happens.
  const plan = useMemo(
    () =>
      isRetry
        ? (() => {
            const anchorId = retryAnchorMessageId(playthrough, target.id);
            return anchorId ? planDeletion(playthrough, anchorId) : null;
          })()
        : planRevert(playthrough, toRevertAnchor(target)),
    [playthrough, target, isRetry],
  );
  const facts = useMemo(
    () => (plan ? describeDeletion(plan, playthrough) : null),
    [plan, playthrough],
  );

  async function handleBackup() {
    setBackupState({ kind: "saving" });
    try {
      const copy = await duplicatePlaythrough(playthrough.id);
      setBackupState({ kind: "done", name: copy.name });
    } catch (error) {
      setBackupState({
        kind: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const title = isRetry
    ? "Retry this response?"
    : target.kind === "chapter"
      ? `Revert to “${target.label}”?`
      : "Revert from this response?";

  return (
    <ConfirmModal
      title={title}
      message={
        <>
          <p className="mb-3">
            {isRetry
              ? "The response and everything after it are discarded, the world state returns to how it was before that turn, and the same input runs again for a fresh result."
              : target.kind === "chapter"
                ? "Everything after this chapter is discarded, the chapter's messages return to the running story, and its summary is discarded."
                : "This response and everything after it are discarded. Your own message stays, so you can send it again or Retry."}
          </p>
          {facts ? (
            <ul className="list-none m-0 mb-[0.85rem] p-0 flex flex-col gap-[0.3rem] text-[0.86rem] text-secondary [&_strong]:text-primary [&_strong]:font-semibold [&_li]:before:content-['—'] [&_li]:before:mr-[0.45rem] [&_li]:before:text-muted">
              <li>
                <strong>{facts.messages}</strong> message
                {facts.messages === 1 ? "" : "s"} deleted
              </li>
              <li>
                <strong>{facts.turns}</strong> turn
                {facts.turns === 1 ? "" : "s"} discarded
              </li>
              {/* A retry only ever anchors a live message, so it drops no chapter record: an "0
                  chapter records" line would be noise dressed up as a fact. */}
              {isRetry ? null : (
                <li>
                  <strong>{facts.chapters}</strong> chapter record
                  {facts.chapters === 1 ? "" : "s"} discarded
                </li>
              )}
              {facts.images > 0 ? (
                <li>
                  <strong>{facts.images}</strong> image
                  {facts.images === 1 ? "" : "s"} left unreferenced and removed
                </li>
              ) : null}
              {/* The sheet is part of the state a restore point holds, so a revert that can rewind says
                  which characters it takes back with it — and which sheets it takes AWAY, because a
                  sheet that did not exist at the restore point does not "rewind", it goes. Silence here
                  means nothing changed. */}
              {facts.sheetsRewound.length > 0 ? (
                <li>
                  <strong>{facts.sheetsRewound.length}</strong> character sheet
                  {facts.sheetsRewound.length === 1 ? "" : "s"} rewound to this
                  point — {facts.sheetsRewound.join(", ")}
                </li>
              ) : null}
              {facts.sheetsRemoved.length > 0 ? (
                <li>
                  <strong>{facts.sheetsRemoved.length}</strong> character
                  {facts.sheetsRemoved.length === 1 ? "" : "s"} added after this
                  point, sheet and all — {facts.sheetsRemoved.join(", ")}
                </li>
              ) : null}
              {facts.sheetsRestored.length > 0 ? (
                <li>
                  <strong>{facts.sheetsRestored.length}</strong> character
                  {facts.sheetsRestored.length === 1 ? "" : "s"} gone since this
                  point come
                  {facts.sheetsRestored.length === 1 ? "s" : ""} back —{" "}
                  {facts.sheetsRestored.join(", ")}
                </li>
              ) : null}
            </ul>
          ) : null}
          {facts?.approximate ? (
            <p className="m-0 mb-3 py-[0.55rem] px-[0.7rem] border border-border-main rounded-surface bg-elevated text-[0.84rem] leading-[1.45] text-secondary">
              {isRetry
                ? "This story has no restore point here, so the messages go while the world state — the character sheets among it — stays as it is: the new response is written against the story as it stands now."
                : "This story has no restore point here, so the history and the chapters revert while the current world state, the character sheets included, stays as it is."}
            </p>
          ) : null}
          <p className="m-0 text-[0.84rem] leading-[1.45] text-secondary">
            {isRetry
              ? "Nothing is written until the new response arrives, so a failed or cancelled retry leaves the story as it is. Once it lands, the discarded messages are gone and this cannot be undone."
              : "Reverting restores the saved checkpoint at that point and cannot be undone (side effects already baked into that checkpoint remain). Duplicate the playthrough first if you may want this timeline back."}
          </p>
        </>
      }
      confirmLabel={
        isRetry ? "Retry this response" : isLoading ? "Reverting…" : "Revert"
      }
      danger
      isLoading={isLoading}
      confirmDisabled={!plan}
      maxWidth={520}
      secondaryActions={
        <Button
          variant="secondary"
          disabled={backupState.kind === "saving" || isLoading}
          isLoading={backupState.kind === "saving"}
          onClick={() => {
            void handleBackup();
          }}
        >
          {backupState.kind === "saving" ? "Copying…" : "Duplicate as backup"}
        </Button>
      }
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {/* The response being replaced is on screen right behind the dialog, so a preview of it would
          be telling the reader what they can already see. A revert's anchor is archived, so its text
          is the only place it appears. */}
      {target.kind === "message" && !isRetry ? (
        <blockquote className="border-l-[3px] border-l-accent-highlight m-0 mb-4 py-[0.6rem] px-[0.85rem] bg-elevated rounded-r-control text-secondary italic whitespace-pre-wrap text-[0.88rem] leading-[1.45]">
          {target.label.length > 200
            ? `${target.label.slice(0, 200)}…`
            : target.label}
        </blockquote>
      ) : null}

      {/* The backup's outcome is an ordinary line of the body: the ACTION belongs in the action row
          beside the confirm, but a status note in a row of buttons reads as one more button. */}
      {backupState.kind === "done" ? (
        <p className="mt-[0.6rem] mb-0 text-[0.82rem] text-secondary">
          Saved as “{backupState.name}” — it is on the shelf.
        </p>
      ) : null}
      {backupState.kind === "error" ? (
        <p className="mt-[0.6rem] mb-0 text-[0.82rem] text-danger">
          Copy failed: {backupState.error}
        </p>
      ) : null}
    </ConfirmModal>
  );
}
