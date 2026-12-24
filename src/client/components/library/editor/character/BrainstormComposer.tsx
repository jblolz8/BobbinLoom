import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  clearLocalBrainstormDraft,
  isBrainstormDraftDeleted,
  readLocalBrainstormDraft,
  resolveBrainstormDraft,
  writeLocalBrainstormDraft,
  type BrainstormDraftController,
  type BrainstormDraftSyncQueue,
  type BrainstormEntityType,
  type BrainstormRestoredDraft,
  type BrainstormServerDraftSnapshot,
} from "../../../../engine/brainstormDrafts";
import { PromptComposer } from "../../../common";

export type { BrainstormRestoredDraft };

const DRAFT_DEBOUNCE_MS = 400;

export interface BrainstormComposerProps {
  loading: boolean;
  onSendMessage: (text: string) => Promise<void> | void;
  onCancel: () => void;
  /** When a send turn is cancelled or fails, restores the prompt if the user has not typed something else. */
  restoredDraft?: BrainstormRestoredDraft | null;
  /** Unified memoized draft controller from `useCardBrainstorm` (preferred). */
  draftController?: BrainstormDraftController;
  /** Optional individual fallbacks for standalone tests rendering `BrainstormComposer` directly. */
  entityType?: BrainstormEntityType;
  editingId?: string | null;
  serverDraft?: BrainstormServerDraftSnapshot | null;
  draftSyncQueue?: BrainstormDraftSyncQueue;
  tryConsumeServerDraftToken?: (loadToken: number) => boolean;
  tryConsumeRestoredDraftToken?: (token: number) => boolean;
}

function readInitialComposerDraft(
  entityType: BrainstormEntityType | undefined,
  editingId: string | null,
  draftController: BrainstormDraftController | undefined,
): string {
  if (!entityType) return "";
  const local = readLocalBrainstormDraft(entityType, editingId);
  if (local) return local.text;
  return draftController?.getMemoryDraft(editingId) ?? "";
}

export const BrainstormComposer = memo(function BrainstormComposer({
  loading,
  onSendMessage,
  onCancel,
  restoredDraft,
  draftController,
  entityType: propEntityType,
  editingId: propEditingId = null,
  serverDraft: propServerDraft = null,
  draftSyncQueue: propDraftSyncQueue,
  tryConsumeServerDraftToken: propTryConsumeServerDraftToken,
  tryConsumeRestoredDraftToken: propTryConsumeRestoredDraftToken,
}: BrainstormComposerProps) {
  const entityType = draftController?.entityType ?? propEntityType;
  const editingId = draftController ? draftController.editingId : propEditingId;
  const serverDraft = draftController
    ? draftController.serverDraft
    : propServerDraft;
  const draftSyncQueue = draftController?.syncQueue ?? propDraftSyncQueue;
  const tryConsumeServerDraftToken =
    draftController?.tryConsumeServerDraftToken ??
    propTryConsumeServerDraftToken;
  const tryConsumeRestoredDraftToken =
    draftController?.tryConsumeRestoredDraftToken ??
    propTryConsumeRestoredDraftToken;

  const [inputText, setInputText] = useState<string>(() =>
    readInitialComposerDraft(entityType, editingId, draftController),
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const inputTextRef = useRef<string>(inputText);
  inputTextRef.current = inputText;

  const entityTypeRef = useRef<BrainstormEntityType | undefined>(entityType);
  entityTypeRef.current = entityType;

  const editingIdRef = useRef<string | null>(editingId);
  editingIdRef.current = editingId;

  const prevEditingIdRef = useRef<string | null>(editingId);
  const draftControllerRef = useRef<BrainstormDraftController | undefined>(
    draftController,
  );
  draftControllerRef.current = draftController;

  const draftSyncQueueRef = useRef<BrainstormDraftSyncQueue | undefined>(
    draftSyncQueue,
  );
  draftSyncQueueRef.current = draftSyncQueue;

  const debounceTimerRef = useRef<number | null>(null);
  const dirtyServerSyncRef = useRef<boolean>(false);
  const userEditedRef = useRef<boolean>(false);
  const lastRestoredTokenRef = useRef<number>(0);

  const cancelDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const flushToServerNow = useCallback(
    (targetId: string | null, text: string, keepalive: boolean) => {
      cancelDebounce();
      dirtyServerSyncRef.current = false;
      const queue = draftSyncQueueRef.current;
      const kind = entityTypeRef.current;
      if (!targetId || !queue) return;
      if (kind && isBrainstormDraftDeleted(kind, targetId)) return;
      if (keepalive) {
        queue.flushKeepalive(targetId, text);
      } else {
        queue.enqueue(targetId, text);
      }
    },
    [cancelDebounce],
  );

  // Handle card switches vs new -> saved promotion.
  useEffect(() => {
    const prevId = prevEditingIdRef.current;
    prevEditingIdRef.current = editingId;
    if (prevId === editingId) return;

    // Promoting brand-new card (`null` -> `<savedId>`): keep live composer text intact.
    // When `draftController` is present, `useCardBrainstorm` reconciles mid-save edits/clears
    // (even across panel unmount). Without `draftController`, reconcile locally as fallback.
    if (prevId === null && editingId !== null) {
      cancelDebounce();
      dirtyServerSyncRef.current = false;
      if (!draftControllerRef.current && entityType) {
        const currentText = inputTextRef.current;
        clearLocalBrainstormDraft(entityType, null);
        const existingSaved = readLocalBrainstormDraft(entityType, editingId);
        if (currentText) {
          if (!existingSaved || existingSaved.text !== currentText) {
            writeLocalBrainstormDraft(entityType, editingId, currentText);
            draftSyncQueueRef.current?.enqueue(editingId, currentText);
          }
        } else if (existingSaved) {
          clearLocalBrainstormDraft(entityType, editingId);
          draftSyncQueueRef.current?.enqueue(editingId, "");
        }
      }
      return;
    }

    // Switching away from an existing card: flush any pending debounced write first.
    if (
      prevId !== null &&
      (dirtyServerSyncRef.current || debounceTimerRef.current !== null)
    ) {
      flushToServerNow(prevId, inputTextRef.current, false);
    } else {
      cancelDebounce();
      dirtyServerSyncRef.current = false;
    }

    userEditedRef.current = false;
    const nextLocal = readInitialComposerDraft(
      entityType,
      editingId,
      draftControllerRef.current,
    );
    inputTextRef.current = nextLocal;
    setInputText(nextLocal);
  }, [editingId, entityType, cancelDebounce, flushToServerNow]);

  // Reconcile server `draft.json` snapshot once per load (newest-timestamp-wins).
  useEffect(() => {
    if (!entityType || !editingId || !serverDraft) return;
    if (serverDraft.entityId !== editingId) return;
    if (
      tryConsumeServerDraftToken &&
      !tryConsumeServerDraftToken(serverDraft.loadToken)
    ) {
      return;
    }
    if (userEditedRef.current) return;

    const resolved = resolveBrainstormDraft(entityType, editingId, serverDraft);
    if (resolved.localWins) {
      if (inputTextRef.current !== resolved.text) {
        inputTextRef.current = resolved.text;
        setInputText(resolved.text);
      }
      draftControllerRef.current?.setMemoryDraft(editingId, resolved.text);
      draftSyncQueueRef.current?.enqueue(editingId, resolved.text);
    } else {
      inputTextRef.current = resolved.text;
      setInputText(resolved.text);
      draftControllerRef.current?.setMemoryDraft(editingId, resolved.text);
      if (resolved.text) {
        const parsedServerAt = serverDraft.draftUpdatedAt
          ? Date.parse(serverDraft.draftUpdatedAt)
          : Date.now();
        writeLocalBrainstormDraft(
          entityType,
          editingId,
          resolved.text,
          undefined,
          Number.isFinite(parsedServerAt) && parsedServerAt > 0
            ? parsedServerAt
            : Date.now(),
        );
      } else {
        clearLocalBrainstormDraft(entityType, editingId);
      }
    }
  }, [entityType, editingId, serverDraft, tryConsumeServerDraftToken]);

  // Restore failed/cancelled prompt only when the user has not typed a newer draft,
  // and re-persist the restored text to both localStorage and server `draft.json`.
  useEffect(() => {
    if (
      !restoredDraft ||
      restoredDraft.token === lastRestoredTokenRef.current
    ) {
      return;
    }
    if (
      tryConsumeRestoredDraftToken &&
      !tryConsumeRestoredDraftToken(restoredDraft.token)
    ) {
      lastRestoredTokenRef.current = restoredDraft.token;
      return;
    }
    lastRestoredTokenRef.current = restoredDraft.token;
    if (inputTextRef.current.trim()) {
      inputRef.current?.focus();
      return;
    }
    const restoredText = restoredDraft.text;
    inputTextRef.current = restoredText;
    setInputText(restoredText);
    userEditedRef.current = true;
    cancelDebounce();
    dirtyServerSyncRef.current = false;
    draftControllerRef.current?.setMemoryDraft(
      editingIdRef.current,
      restoredText,
    );
    if (entityTypeRef.current) {
      writeLocalBrainstormDraft(
        entityTypeRef.current,
        editingIdRef.current,
        restoredText,
      );
    }
    if (editingIdRef.current && draftSyncQueueRef.current) {
      draftSyncQueueRef.current.enqueue(editingIdRef.current, restoredText);
    }
    inputRef.current?.focus();
  }, [restoredDraft, cancelDebounce, tryConsumeRestoredDraftToken]);

  // Flush pending debounced server writes on `beforeunload` (keepalive: true) and on unmount.
  useEffect(() => {
    const handleBeforeUnload = () => {
      const id = editingIdRef.current;
      const queue = draftSyncQueueRef.current;
      if (!id || !queue) return;
      if (
        dirtyServerSyncRef.current ||
        debounceTimerRef.current !== null ||
        queue.hasPending(id)
      ) {
        flushToServerNow(id, inputTextRef.current, true);
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      const id = editingIdRef.current;
      if (
        id &&
        (dirtyServerSyncRef.current || debounceTimerRef.current !== null)
      ) {
        flushToServerNow(id, inputTextRef.current, false);
      } else {
        cancelDebounce();
      }
    };
  }, [cancelDebounce, flushToServerNow]);

  const handleChange = useCallback(
    (nextText: string) => {
      inputTextRef.current = nextText;
      setInputText(nextText);
      userEditedRef.current = true;
      const kind = entityTypeRef.current;
      const targetId = editingIdRef.current;
      draftControllerRef.current?.setMemoryDraft(targetId, nextText);
      if (kind) {
        writeLocalBrainstormDraft(kind, targetId, nextText);
      }
      if (targetId && draftSyncQueueRef.current) {
        dirtyServerSyncRef.current = true;
        cancelDebounce();
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          dirtyServerSyncRef.current = false;
          if (kind && isBrainstormDraftDeleted(kind, targetId)) return;
          draftSyncQueueRef.current?.enqueue(targetId, inputTextRef.current);
        }, DRAFT_DEBOUNCE_MS);
      }
    },
    [cancelDebounce],
  );

  const handleSend = useCallback(() => {
    const text = inputTextRef.current.trim();
    if (!text || loading) return;
    cancelDebounce();
    dirtyServerSyncRef.current = false;
    userEditedRef.current = true;
    inputTextRef.current = "";
    setInputText("");
    const kind = entityTypeRef.current;
    const targetId = editingIdRef.current;
    draftControllerRef.current?.setMemoryDraft(targetId, "");
    if (kind) {
      clearLocalBrainstormDraft(kind, targetId);
    }
    if (targetId && draftSyncQueueRef.current) {
      if (!kind || !isBrainstormDraftDeleted(kind, targetId)) {
        draftSyncQueueRef.current.enqueue(targetId, "");
      }
    }
    void onSendMessage(text);
    inputRef.current?.focus();
  }, [loading, onSendMessage, cancelDebounce]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  return (
    <div
      style={{
        padding: "10px 12px",
        background: "var(--bg-surface-elevated)",
        borderTop: "1px solid var(--border-subtle)",
        flexShrink: 0,
      }}
    >
      <PromptComposer
        ref={inputRef}
        value={inputText}
        onChange={handleChange}
        onSend={handleSend}
        onKeyDown={handleKeyDown}
        loading={loading}
        inputDisabled={false}
        canContinue={false}
        onCancel={onCancel}
        rows={2}
        sendVariant="ai"
        placeholder="Ask for ideas, section edits (e.g. 'Update [Likes] to include tea brewing'), or dialogue…"
        sendTitle="Send message (Enter)"
      />
    </div>
  );
});
