import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { CharacterFormat, CharacterTemplate } from "../../schemas";
import {
  brainstormCharacter,
  clearBrainstormSession,
  getBrainstormSession,
  getBrainstormSettings,
  saveBrainstormSession,
  setBrainstormSettings,
  type ProposedSectionChange,
} from "../api";
import {
  applyAllBrainstormChanges,
  applyBrainstormField,
  applyBrainstormSection,
  brainstormHistoryContent,
  brainstormSectionAppliedKey,
  brainstormStorageKey,
  collectAppliedProposalKeys,
  decodeLegacyBrainstormSession,
  isBrainstormMessage,
  stripUncommittedAppliedChanges,
  trimBrainstormMessages,
  type BrainstormChatMessage,
  type BrainstormFieldKey,
  type BrainstormFormSlice,
  type BrainstormProposal,
  type BrainstormSession,
} from "../../engine/brainstorm";
import {
  sortTags,
  type TagTaxonomyConfig,
} from "../../engine/tagTaxonomy";

export type BrainstormRestoredDraft = {
  token: number;
  text: string;
};

export type CardBrainstormTurnRequest<TForm extends BrainstormFormSlice> = {
  form: TForm;
  chatHistory: Array<{ role: "user" | "assistant"; content: string }>;
  userMessage: string;
  includeOriginalCard: boolean;
  allowNewSections: boolean;
  signal: AbortSignal;
};

export type CardBrainstormTurnResponse = {
  reply: string;
  unmappedHeaders?: string[];
  newSections?: string[];
  model?: string;
  proposedChanges?: BrainstormProposal;
};

export type CardBrainstormAdapter<TForm extends BrainstormFormSlice> = {
  sendTurn: (
    req: CardBrainstormTurnRequest<TForm>,
  ) => Promise<CardBrainstormTurnResponse>;
  loadSession: (id: string) => Promise<BrainstormSession | null>;
  saveSession: (
    id: string,
    messages: unknown[],
  ) => Promise<BrainstormSession>;
  clearSession: (id: string) => Promise<{ ok: boolean }>;
  legacyStorageKey?: (id: string) => string;
};

/** Merge any live `appliedChanges` flags onto a target message array (used on both settle and rollback). */
function mergeAppliedOnto(
  target: BrainstormChatMessage[],
  live: BrainstormChatMessage[],
): BrainstormChatMessage[] {
  const liveApplied = new Map<string, Record<string, boolean>>();
  for (const m of live) {
    if (m.appliedChanges) liveApplied.set(m.id, m.appliedChanges);
  }
  return target.map((m) => {
    const latest = liveApplied.get(m.id);
    return latest ? { ...m, appliedChanges: latest } : m;
  });
}

export interface UseCardBrainstormOptions<TForm extends BrainstormFormSlice> {
  editingId: string | null;
  form: TForm;
  setForm: Dispatch<SetStateAction<TForm>>;
  adapter: CardBrainstormAdapter<TForm>;
  sectionOrder?: readonly string[];
  inlineHeaders?: readonly string[];
  sortTags?: (tags: string[]) => string[];
  /** Optional allowlist filter applied before any field or "Apply All" mutation (`DEC-008`). */
  filterProposal?: (
    proposal: BrainstormProposal,
  ) => BrainstormProposal | undefined;
}

/**
 * Character Brainstorm 5-field allowlist (`DEC-008`): strips Scenario-only fields
 * (`summary`, `firstMes`, `alternateGreetings`) before applying any proposal onto
 * a Character draft, even when loaded from persisted sessions or custom adapters.
 */
export function filterCharacterBrainstormProposal(
  proposal: BrainstormProposal,
): BrainstormProposal | undefined {
  const filtered: BrainstormProposal = {
    ...(proposal.sections && proposal.sections.length > 0
      ? { sections: proposal.sections }
      : {}),
    ...(proposal.name ? { name: proposal.name } : {}),
    ...(proposal.creatorNotes !== undefined
      ? { creatorNotes: proposal.creatorNotes }
      : {}),
    ...(Array.isArray(proposal.tags) ? { tags: proposal.tags } : {}),
    ...(proposal.fullContent ? { fullContent: proposal.fullContent } : {}),
  };
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

export function useCardBrainstorm<TForm extends BrainstormFormSlice>({
  editingId,
  form,
  setForm,
  adapter,
  sectionOrder,
  inlineHeaders,
  sortTags: sortTagsFn,
  filterProposal,
}: UseCardBrainstormOptions<TForm>) {
  const [aiMessages, setAiMessages] = useState<BrainstormChatMessage[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [loadingStartedAt, setLoadingStartedAt] = useState<number | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [restoredDraft, setRestoredDraft] =
    useState<BrainstormRestoredDraft | null>(null);

  const [includeOriginalCcv2, setIncludeOriginalCcv2] = useState(false);
  const [brainstormProviderId, setBrainstormProviderId] = useState<
    string | null
  >(null);
  const [brainstormAllowNewSections, setBrainstormAllowNewSections] =
    useState(true);
  const [brainstormConfirmReset, setBrainstormConfirmReset] = useState(true);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [brainstormSettingsOpen, setBrainstormSettingsOpen] = useState(false);
  const [brainstormSettingsError, setBrainstormSettingsError] = useState<
    string | null
  >(null);
  const [revertRetryTarget, setRevertRetryTarget] = useState<{
    id: string;
    drops: number;
  } | null>(null);

  // Refs for stable callbacks, race guards, and uncommitted appliedChanges tracking.
  const aiMessagesRef = useRef<BrainstormChatMessage[]>(aiMessages);
  aiMessagesRef.current = aiMessages;

  const formRef = useRef<TForm>(form);
  formRef.current = form;

  const adapterRef = useRef<CardBrainstormAdapter<TForm>>(adapter);
  adapterRef.current = adapter;

  const editingIdRef = useRef<string | null>(editingId);
  editingIdRef.current = editingId;

  const prevEditingIdRef = useRef<string | null>(editingId);
  const aiAbortControllerRef = useRef<AbortController | null>(null);
  const turnTokenRef = useRef<number>(0);
  const draftTokenRef = useRef<number>(0);
  const settingsSeqRef = useRef({
    include: 0,
    allow: 0,
    provider: 0,
    confirmReset: 0,
  });

  // Last-committed appliedChanges per message ID (initialized on load and updated ONLY on Save).
  const savedAppliedByMsgRef = useRef<Map<string, Record<string, boolean>>>(
    new Map(),
  );
  // Write-guard: when loadSession fails for an existing card, refuse overwriting disk history
  // until the card switches, loads cleanly, or the user explicitly clears/resets the session.
  const sessionLoadFailedRef = useRef<boolean>(false);

  const settingsRef = useRef({
    includeOriginalCcv2,
    brainstormProviderId,
    brainstormAllowNewSections,
    brainstormConfirmReset,
    sortTagsFn,
    filterProposal,
  });
  settingsRef.current = {
    includeOriginalCcv2,
    brainstormProviderId,
    brainstormAllowNewSections,
    brainstormConfirmReset,
    sortTagsFn,
    filterProposal,
  };

  const formatSectionOptsRef = useRef({ sectionOrder, inlineHeaders });
  formatSectionOptsRef.current = { sectionOrder, inlineHeaders };

  const brainstormSettingsOpenRef = useRef(brainstormSettingsOpen);
  brainstormSettingsOpenRef.current = brainstormSettingsOpen;
  const confirmedSettingsRef = useRef<{
    includeOriginalCard: boolean;
    textProviderId: string | null;
    allowNewSections: boolean;
    confirmReset: boolean;
  }>({
    includeOriginalCard: false,
    textProviderId: null,
    allowNewSections: true,
    confirmReset: true,
  });
  const refreshSettingsSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const refreshSettings = useCallback(() => {
    const refreshSeq = ++refreshSettingsSeqRef.current;
    const seqSnapshot = { ...settingsSeqRef.current };
    getBrainstormSettings()
      .then((settings) => {
        if (!mountedRef.current || refreshSettingsSeqRef.current !== refreshSeq) {
          return;
        }
        if (settingsSeqRef.current.include === seqSnapshot.include) {
          confirmedSettingsRef.current.includeOriginalCard =
            settings.includeOriginalCard;
          setIncludeOriginalCcv2(settings.includeOriginalCard);
        }
        if (settingsSeqRef.current.provider === seqSnapshot.provider) {
          confirmedSettingsRef.current.textProviderId = settings.textProviderId;
          setBrainstormProviderId(settings.textProviderId);
        }
        if (settingsSeqRef.current.allow === seqSnapshot.allow) {
          confirmedSettingsRef.current.allowNewSections =
            settings.allowNewSections;
          setBrainstormAllowNewSections(settings.allowNewSections);
        }
        if (settingsSeqRef.current.confirmReset === seqSnapshot.confirmReset) {
          confirmedSettingsRef.current.confirmReset = settings.confirmReset;
          setBrainstormConfirmReset(settings.confirmReset);
        }
      })
      .catch(() => {
        /* Defaults apply when settings cannot be read. */
      });
    return () => {
      if (refreshSettingsSeqRef.current === refreshSeq) {
        refreshSettingsSeqRef.current += 1;
      }
    };
  }, []);

  // Load settings on mount and track unmount cleanup.
  useEffect(() => {
    mountedRef.current = true;
    const cancel = refreshSettings();
    return () => {
      mountedRef.current = false;
      cancel();
    };
  }, [refreshSettings]);

  const recordCommittedApplied = useCallback(
    (messages: BrainstormChatMessage[]) => {
      const nextMap = new Map<string, Record<string, boolean>>();
      for (const msg of messages) {
        if (msg.appliedChanges && Object.keys(msg.appliedChanges).length > 0) {
          nextMap.set(msg.id, { ...msg.appliedChanges });
        }
      }
      savedAppliedByMsgRef.current = nextMap;
    },
    [],
  );

  /** Mid-session persist: strips uncommitted draft `appliedChanges` so Discard/reload never leaves stale Applied badges on disk. */
  const persistMidSession = useCallback(
    (messages: BrainstormChatMessage[], id = editingIdRef.current) => {
      if (!id || sessionLoadFailedRef.current) return;
      const projected = stripUncommittedAppliedChanges(
        trimBrainstormMessages(messages),
        savedAppliedByMsgRef.current,
      );
      void adapterRef.current.saveSession(id, projected).catch(() => {});
    },
    [],
  );

  /** Commit live `appliedChanges` + thread to disk on Save (awaited BEFORE `onSaved(savedId)`). */
  const commitSession = useCallback(
    async (targetId: string) => {
      if (sessionLoadFailedRef.current) return;
      const trimmed = trimBrainstormMessages(aiMessagesRef.current);
      recordCommittedApplied(trimmed);
      if (trimmed.length === 0) return;
      try {
        await adapterRef.current.saveSession(targetId, trimmed);
      } catch {
        /* Don't block card save if auxiliary session persist fails. */
      }
    },
    [recordCommittedApplied],
  );

  // Load brainstorm session for an existing card; skip clobber on new -> saved promotion.
  useEffect(() => {
    const prevId = prevEditingIdRef.current;
    prevEditingIdRef.current = editingId;

    // Promoting an unsaved card (`null` -> `<created.id>`) keeps in-memory chat intact.
    if (prevId === null && editingId !== null) {
      return;
    }

    // Abort and fence any in-flight turn on entity switch or reset to unsaved card.
    if (aiAbortControllerRef.current) {
      aiAbortControllerRef.current.abort();
      aiAbortControllerRef.current = null;
    }
    ++turnTokenRef.current;
    sessionLoadFailedRef.current = false;
    setAiLoading(false);
    setLoadingStartedAt(null);
    setAiError(null);
    setRestoredDraft(null);
    setRevertRetryTarget(null);
    setResetConfirmOpen(false);
    savedAppliedByMsgRef.current = new Map();
    setAiMessages([]);

    if (!editingId) {
      return;
    }

    let cancelled = false;
    const legacyKey = adapterRef.current.legacyStorageKey?.(editingId) ?? null;
    const legacy = legacyKey
      ? ((
          decodeLegacyBrainstormSession(window.localStorage.getItem(legacyKey)) ??
          []
        ).filter(isBrainstormMessage) as BrainstormChatMessage[])
      : [];

    void (async () => {
      try {
        const fromServer = await adapterRef.current.loadSession(editingId);
        if (cancelled) return;
        sessionLoadFailedRef.current = false;
        if (fromServer && fromServer.messages.length > 0) {
          const loaded = trimBrainstormMessages(
            fromServer.messages as BrainstormChatMessage[],
          );
          recordCommittedApplied(loaded);
          setAiMessages(loaded);
          if (legacyKey) {
            try {
              window.localStorage.removeItem(legacyKey);
            } catch {
              /* Ignore storage errors. */
            }
          }
        } else if (legacy.length > 0 && legacyKey) {
          const adopted = trimBrainstormMessages(legacy);
          recordCommittedApplied(adopted);
          setAiMessages(adopted);
          try {
            await adapterRef.current.saveSession(editingId, adopted);
            window.localStorage.removeItem(legacyKey);
          } catch {
            /* Keep legacy copy until migration write succeeds. */
          }
        } else {
          savedAppliedByMsgRef.current = new Map();
          setAiMessages([]);
        }
      } catch (err) {
        if (cancelled) return;
        // Guard disk writes so subsequent sends/saves cannot overwrite unreadable history.
        sessionLoadFailedRef.current = true;
        setAiError(
          err instanceof Error
            ? `Failed to load brainstorm history: ${err.message}`
            : "Failed to load brainstorm history.",
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [editingId, recordCommittedApplied]);

  // Abort and fence any in-flight brainstorm call on unmount.
  useEffect(() => {
    return () => {
      aiAbortControllerRef.current?.abort();
      aiAbortControllerRef.current = null;
      ++turnTokenRef.current;
    };
  }, []);

  const handleCancelBrainstorm = useCallback(() => {
    if (aiAbortControllerRef.current) {
      aiAbortControllerRef.current.abort();
      aiAbortControllerRef.current = null;
    }
    setAiLoading(false);
    setLoadingStartedAt(null);
  }, []);

  const runBrainstormTurn = useCallback(
    async (
      history: BrainstormChatMessage[],
      userMessage: BrainstormChatMessage,
      mode: "send" | "retry" | "edit",
    ) => {
      if (aiAbortControllerRef.current) {
        aiAbortControllerRef.current.abort();
      }
      const controller = new AbortController();
      aiAbortControllerRef.current = controller;
      const myToken = ++turnTokenRef.current;
      const originEditingId = editingIdRef.current;

      const rollbackMessages = aiMessagesRef.current;
      const optimisticHistory = trimBrainstormMessages([
        ...history,
        userMessage,
      ]);

      setAiMessages(optimisticHistory);
      setAiLoading(true);
      setLoadingStartedAt(performance.now());
      setAiError(null);

      try {
        const currentForm = formRef.current;
        const cfg = settingsRef.current;

        const res = await adapterRef.current.sendTurn({
          form: currentForm,
          chatHistory: history.map((m) => ({
            role: m.role,
            content: brainstormHistoryContent(m),
          })),
          userMessage: userMessage.content,
          includeOriginalCard: cfg.includeOriginalCcv2,
          allowNewSections: cfg.brainstormAllowNewSections,
          signal: controller.signal,
        });

        if (
          turnTokenRef.current !== myToken ||
          (originEditingId !== null && editingIdRef.current !== originEditingId)
        ) {
          return;
        }

        // Guard late-resolving cancelled turns (e.g. microtask settle or adapters ignoring signal).
        if (controller.signal.aborted) {
          setAiMessages((prev) => mergeAppliedOnto(rollbackMessages, prev));
          if (mode === "send") {
            setRestoredDraft({
              token: ++draftTokenRef.current,
              text: userMessage.content,
            });
          }
          return;
        }

        const assistantMsg: BrainstormChatMessage = {
          id: crypto.randomUUID(),
          role: "assistant",
          content: res.reply,
          proposedChanges: res.proposedChanges,
          unmappedHeaders: res.unmappedHeaders,
          newSections: res.newSections,
          model: res.model,
          appliedChanges: {},
        };

        const settledForPersist = trimBrainstormMessages([
          ...mergeAppliedOnto(optimisticHistory, aiMessagesRef.current),
          assistantMsg,
        ]);
        setAiMessages((prev) =>
          trimBrainstormMessages([
            ...mergeAppliedOnto(optimisticHistory, prev),
            assistantMsg,
          ]),
        );
        persistMidSession(
          settledForPersist,
          originEditingId ?? editingIdRef.current,
        );
      } catch (e) {
        if (
          turnTokenRef.current !== myToken ||
          (originEditingId !== null && editingIdRef.current !== originEditingId)
        ) {
          return;
        }

        // Guard late-resolving cancelled turns (e.g. microtask settle or adapters ignoring signal).
        if (controller.signal.aborted) {
          setAiMessages((prev) => mergeAppliedOnto(rollbackMessages, prev));
          if (mode === "send") {
            setRestoredDraft({
              token: ++draftTokenRef.current,
              text: userMessage.content,
            });
          }
          return;
        }

        // Roll back optimistic state while preserving any `appliedChanges` clicked mid-flight.
        setAiMessages((prev) => mergeAppliedOnto(rollbackMessages, prev));
        if (mode === "send") {
          setRestoredDraft({
            token: ++draftTokenRef.current,
            text: userMessage.content,
          });
        }

        const isClientAbort =
          controller.signal.aborted ||
          (e instanceof DOMException && e.name === "AbortError");
        if (isClientAbort) {
          return;
        }
        setAiError(e instanceof Error ? e.message : String(e));
      } finally {
        if (aiAbortControllerRef.current === controller) {
          setAiLoading(false);
          setLoadingStartedAt(null);
          aiAbortControllerRef.current = null;
        }
      }
    },
    [persistMidSession],
  );

  const handleSendBrainstormMessage = useCallback(
    (userText: string) => {
      return runBrainstormTurn(
        aiMessagesRef.current,
        {
          id: crypto.randomUUID(),
          role: "user",
          content: userText,
        },
        "send",
      );
    },
    [runBrainstormTurn],
  );

  const performRevertRetry = useCallback(
    (messageId: string) => {
      const current = aiMessagesRef.current;
      const index = current.findIndex((m) => m.id === messageId);
      if (index <= 0) return;
      for (let i = index - 1; i >= 0; i -= 1) {
        const candidate = current[i];
        if (candidate?.role === "user") {
          void runBrainstormTurn(current.slice(0, i), candidate, "retry");
          return;
        }
      }
    },
    [runBrainstormTurn],
  );

  const handleRegenerateBrainstorm = useCallback(
    (messageId: string) => {
      performRevertRetry(messageId);
    },
    [performRevertRetry],
  );

  const handleRevertAndRetryBrainstorm = useCallback(
    (messageId: string) => {
      const current = aiMessagesRef.current;
      const index = current.findIndex((m) => m.id === messageId);
      const drops = index === -1 ? 0 : current.length - (index + 1);
      if (drops > 0) {
        setRevertRetryTarget({ id: messageId, drops });
        return;
      }
      performRevertRetry(messageId);
    },
    [performRevertRetry],
  );

  const handleEditBrainstormMessage = useCallback(
    (messageId: string, text: string) => {
      const current = aiMessagesRef.current;
      const index = current.findIndex((m) => m.id === messageId);
      if (index === -1) return;
      const edited: BrainstormChatMessage = {
        ...current[index]!,
        content: text,
      };
      if (index === current.length - 1) {
        void runBrainstormTurn(current.slice(0, index), edited, "edit");
      } else {
        // Defensively invalidate any in-flight request before truncating earlier history.
        if (aiAbortControllerRef.current) {
          aiAbortControllerRef.current.abort();
          aiAbortControllerRef.current = null;
        }
        ++turnTokenRef.current;
        setAiLoading(false);
        setLoadingStartedAt(null);
        const kept = trimBrainstormMessages([...current.slice(0, index), edited]);
        setAiMessages(kept);
        persistMidSession(kept);
      }
    },
    [persistMidSession, runBrainstormTurn],
  );

  const handleApplySection = useCallback(
    (section: ProposedSectionChange, messageId: string) => {
      setForm((f) =>
        applyBrainstormSection(f, section, formatSectionOptsRef.current),
      );
      const sectionKey = brainstormSectionAppliedKey(section.header);
      setAiMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId
            ? {
                ...msg,
                appliedChanges: {
                  ...msg.appliedChanges,
                  [sectionKey]: true,
                },
              }
            : msg,
        ),
      );
    },
    [setForm],
  );

  const handleApplyBrainstormField = useCallback(
    (
      field: BrainstormFieldKey,
      proposed: BrainstormProposal,
      messageId: string,
    ) => {
      const effective = settingsRef.current.filterProposal
        ? settingsRef.current.filterProposal(proposed)
        : proposed;
      if (!effective || !collectAppliedProposalKeys(effective)[field]) return;
      setForm((f) =>
        applyBrainstormField(f, effective, field, {
          sortTags: settingsRef.current.sortTagsFn,
        }),
      );
      setAiMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId
            ? {
                ...msg,
                appliedChanges: {
                  ...msg.appliedChanges,
                  [field]: true,
                },
              }
            : msg,
        ),
      );
    },
    [setForm],
  );

  const handleApplyAllProposed = useCallback(
    (proposed: BrainstormProposal | undefined, messageId: string) => {
      if (!proposed) return;
      const effective = settingsRef.current.filterProposal
        ? settingsRef.current.filterProposal(proposed)
        : proposed;
      if (!effective) return;
      const applyOpts = {
        ...formatSectionOptsRef.current,
        sortTags: settingsRef.current.sortTagsFn,
      };
      const appliedKeys = collectAppliedProposalKeys(effective);
      setForm((f) => applyAllBrainstormChanges(f, effective, applyOpts).form);
      setAiMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId
            ? {
                ...msg,
                appliedChanges: {
                  ...msg.appliedChanges,
                  all: true,
                  ...appliedKeys,
                },
              }
            : msg,
        ),
      );
    },
    [setForm],
  );

  const handleClearBrainstormChat = useCallback(() => {
    if (aiAbortControllerRef.current) {
      aiAbortControllerRef.current.abort();
      aiAbortControllerRef.current = null;
    }
    ++turnTokenRef.current;
    sessionLoadFailedRef.current = false;
    setAiLoading(false);
    setLoadingStartedAt(null);
    setRevertRetryTarget(null);
    savedAppliedByMsgRef.current = new Map();
    setAiMessages([]);
    setAiError(null);
    const id = editingIdRef.current;
    if (!id) return;
    void adapterRef.current.clearSession(id).catch((err: unknown) => {
      setAiError(
        err instanceof Error
          ? `Failed to clear brainstorm session on disk: ${err.message}`
          : "Failed to clear brainstorm session on disk.",
      );
    });
  }, []);

  const handleOpenBrainstormSettings = useCallback(() => {
    refreshSettings();
    setBrainstormSettingsError(null);
    setBrainstormSettingsOpen(true);
  }, [refreshSettings]);

  const handleCloseBrainstormSettings = useCallback(() => {
    setBrainstormSettingsOpen(false);
    setBrainstormSettingsError(null);
  }, []);

  const handleToggleIncludeOriginalCard = useCallback((include: boolean) => {
    const seq = ++settingsSeqRef.current.include;
    setIncludeOriginalCcv2(include);
    setBrainstormSettingsError(null);
    setBrainstormSettings({ includeOriginalCard: include })
      .then((saved) => {
        if (!mountedRef.current || settingsSeqRef.current.include !== seq) {
          return;
        }
        confirmedSettingsRef.current.includeOriginalCard =
          saved.includeOriginalCard;
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || settingsSeqRef.current.include !== seq) {
          return;
        }
        setIncludeOriginalCcv2(
          confirmedSettingsRef.current.includeOriginalCard,
        );
        setBrainstormSettingsError(
          error instanceof Error
            ? error.message
            : "Could not save that preference",
        );
      });
  }, []);

  const handleToggleAllowNewSections = useCallback((allow: boolean) => {
    const seq = ++settingsSeqRef.current.allow;
    setBrainstormAllowNewSections(allow);
    setBrainstormSettingsError(null);
    setBrainstormSettings({ allowNewSections: allow })
      .then((saved) => {
        if (!mountedRef.current || settingsSeqRef.current.allow !== seq) {
          return;
        }
        confirmedSettingsRef.current.allowNewSections = saved.allowNewSections;
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || settingsSeqRef.current.allow !== seq) {
          return;
        }
        setBrainstormAllowNewSections(
          confirmedSettingsRef.current.allowNewSections,
        );
        setBrainstormSettingsError(
          error instanceof Error
            ? error.message
            : "Could not save that preference",
        );
      });
  }, []);

  const handleToggleBrainstormConfirmReset = useCallback((confirm: boolean) => {
    const seq = ++settingsSeqRef.current.confirmReset;
    setBrainstormConfirmReset(confirm);
    setBrainstormSettingsError(null);
    setBrainstormSettings({ confirmReset: confirm })
      .then((saved) => {
        if (
          !mountedRef.current ||
          settingsSeqRef.current.confirmReset !== seq
        ) {
          return;
        }
        confirmedSettingsRef.current.confirmReset = saved.confirmReset;
      })
      .catch((error: unknown) => {
        if (
          !mountedRef.current ||
          settingsSeqRef.current.confirmReset !== seq
        ) {
          return;
        }
        setBrainstormConfirmReset(confirmedSettingsRef.current.confirmReset);
        const msg =
          error instanceof Error
            ? error.message
            : "Could not save that preference";
        if (brainstormSettingsOpenRef.current) {
          setBrainstormSettingsError(msg);
        } else {
          setAiError(`Could not save reset confirmation preference: ${msg}`);
        }
      });
  }, []);

  const handleRequestClearBrainstormChat = useCallback(() => {
    if (!settingsRef.current.brainstormConfirmReset) {
      handleClearBrainstormChat();
      return;
    }
    setResetConfirmOpen(true);
  }, [handleClearBrainstormChat]);

  const handleConfirmClearBrainstormChat = useCallback(
    (neverAskAgain: boolean) => {
      setResetConfirmOpen(false);
      handleClearBrainstormChat();
      if (neverAskAgain) {
        handleToggleBrainstormConfirmReset(false);
      }
    },
    [handleClearBrainstormChat, handleToggleBrainstormConfirmReset],
  );

  const handleCancelClearBrainstormChat = useCallback(() => {
    setResetConfirmOpen(false);
  }, []);

  const handleBrainstormProviderChange = useCallback((id: string | null) => {
    const seq = ++settingsSeqRef.current.provider;
    setBrainstormProviderId(id);
    setBrainstormSettingsError(null);
    setBrainstormSettings({ textProviderId: id })
      .then((saved) => {
        if (!mountedRef.current || settingsSeqRef.current.provider !== seq) {
          return;
        }
        confirmedSettingsRef.current.textProviderId = saved.textProviderId;
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || settingsSeqRef.current.provider !== seq) {
          return;
        }
        setBrainstormProviderId(confirmedSettingsRef.current.textProviderId);
        setBrainstormSettingsError(
          error instanceof Error
            ? error.message
            : "Could not save that connection",
        );
      });
  }, []);

  return {
    aiMessages,
    aiLoading,
    loadingStartedAt,
    aiError,
    restoredDraft,
    includeOriginalCcv2,
    brainstormProviderId,
    brainstormAllowNewSections,
    brainstormConfirmReset,
    resetConfirmOpen,
    brainstormSettingsOpen,
    brainstormSettingsError,
    revertRetryTarget,
    setRevertRetryTarget,
    commitSession,
    handleCancelBrainstorm,
    handleSendBrainstormMessage,
    handleEditBrainstormMessage,
    handleRevertAndRetryBrainstorm,
    handleRegenerateBrainstorm,
    performRevertRetry,
    handleApplySection,
    handleApplyBrainstormField,
    handleApplyAllProposed,
    handleClearBrainstormChat,
    handleRequestClearBrainstormChat,
    handleConfirmClearBrainstormChat,
    handleCancelClearBrainstormChat,
    handleOpenBrainstormSettings,
    handleCloseBrainstormSettings,
    handleToggleIncludeOriginalCard,
    handleToggleAllowNewSections,
    handleToggleBrainstormConfirmReset,
    handleBrainstormProviderChange,
  };
}

export interface UseCharacterBrainstormOptions<TForm extends BrainstormFormSlice> {
  editingId: string | null;
  template: CharacterTemplate | null;
  form: TForm;
  setForm: Dispatch<SetStateAction<TForm>>;
  targetFormat: CharacterFormat;
  taxonomyConfig: TagTaxonomyConfig | null;
}

export function useCharacterBrainstorm<TForm extends BrainstormFormSlice>({
  editingId,
  template,
  form,
  setForm,
  targetFormat,
  taxonomyConfig,
}: UseCharacterBrainstormOptions<TForm>) {
  const templateRef = useRef<CharacterTemplate | null>(template);
  templateRef.current = template;

  const targetFormatRef = useRef<CharacterFormat>(targetFormat);
  targetFormatRef.current = targetFormat;

  const sectionOrder = useMemo(
    () => targetFormat.sections.map((s) => s.name),
    [targetFormat],
  );
  const inlineHeaders = useMemo(
    () => targetFormat.sections.filter((s) => s.inline).map((s) => s.name),
    [targetFormat],
  );

  const adapter = useMemo<CardBrainstormAdapter<TForm>>(
    () => ({
      sendTurn: ({
        form: currentForm,
        chatHistory,
        userMessage,
        includeOriginalCard,
        allowNewSections,
        signal,
      }) => {
        const currentTemplate = templateRef.current;
        return brainstormCharacter(
          {
            character: {
              name: currentForm.name,
              content: currentForm.content,
              creatorNotes: currentForm.creatorNotes,
              tags: currentForm.tags,
              ...(includeOriginalCard && currentTemplate
                ? {
                    ...(currentTemplate.ccv2Content
                      ? { ccv2Content: currentTemplate.ccv2Content }
                      : {}),
                    ...(currentTemplate.scenario
                      ? { scenario: currentTemplate.scenario }
                      : {}),
                    ...(currentTemplate.personality
                      ? { personality: currentTemplate.personality }
                      : {}),
                    ...(currentTemplate.mesExample
                      ? { mesExample: currentTemplate.mesExample }
                      : {}),
                    ...(currentTemplate.firstMes
                      ? { firstMes: currentTemplate.firstMes }
                      : {}),
                    ...(currentTemplate.alternateGreetings?.length
                      ? {
                          alternateGreetings:
                            currentTemplate.alternateGreetings,
                        }
                      : {}),
                    ...(currentTemplate.ccv2CreatorNotes
                      ? { ccv2CreatorNotes: currentTemplate.ccv2CreatorNotes }
                      : {}),
                    ...(currentTemplate.ccv2Tags?.length
                      ? { ccv2Tags: currentTemplate.ccv2Tags }
                      : {}),
                  }
                : {}),
            },
            chatHistory,
            userMessage,
            includeOriginalCard,
            allowNewSections,
            // Omit `providerId` so persisted `brainstormTextProviderId` on the server stays the single source of truth across Settings & Brainstorm modals.
            format: targetFormatRef.current,
          },
          { signal },
        );
      },
      loadSession: getBrainstormSession,
      saveSession: saveBrainstormSession,
      clearSession: clearBrainstormSession,
      legacyStorageKey: brainstormStorageKey,
    }),
    [],
  );

  const sortTagsForCharacter = useCallback(
    (tags: string[]) => sortTags(tags, taxonomyConfig),
    [taxonomyConfig],
  );

  return useCardBrainstorm({
    editingId,
    form,
    setForm,
    adapter,
    sectionOrder,
    inlineHeaders,
    sortTags: sortTagsForCharacter,
    filterProposal: filterCharacterBrainstormProposal,
  });
}
