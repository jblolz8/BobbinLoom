import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AutoScrollBehavior,
  MessageFontSize,
  ProviderKind,
} from "../../../schemas";
import type { SettingsProviderKind, SettingsTab } from "../../api";
import {
  PromptEditorPanel,
  type PromptPanelHandle,
} from "../settings/PromptEditorPanel";
import {
  RegexScriptsPanel,
  type RegexPanelHandle,
} from "../settings/RegexScriptsPanel";
import { ProviderConnectionsPanel } from "../settings/ProviderConnectionsPanel";
import { ProviderOverridesPanel } from "../settings/ProviderOverridesPanel";
import type { TaxonomyScope } from "../../../engine/tagTaxonomy";
import { TagTaxonomyPanel } from "../settings/TagTaxonomyPanel";
import { AppearanceSettingsPanel } from "../settings/AppearanceSettingsPanel";
import { InterfaceSettingsPanel } from "../settings/InterfaceSettingsPanel";
import { FilesStorageSettingsPanel } from "../settings/FilesStorageSettingsPanel";
import { ChatSettingsPanel } from "../settings/ChatSettingsPanel";
import {
  preferencesStore,
  usePreferencesStore,
} from "../../stores/preferencesStore";
import { ConfirmModal } from "../common";
import {
  Button,
  Header,
  Modal,
  Stack,
  Tabs,
  type TabItem,
} from "../base";

const SETTINGS_TABS: TabItem<SettingsTab>[] = [
  { id: "provider", label: "Providers", icon: "Cpu" },
  { id: "prompts", label: "Prompts", icon: "Sliders" },
  { id: "regex", label: "Regex", icon: "Code" },
  { id: "tags", label: "Tags", title: "Tags & Taxonomy", icon: "Tag" },
  { id: "chat", label: "Chat", icon: "MessageSquare" },
  { id: "interface", label: "Interface", icon: "Layout" },
  { id: "appearance", label: "Appearance", icon: "Palette" },
  {
    id: "storage",
    label: "Storage",
    title: "Files & Storage",
    icon: "HardDrive",
  },
];

/** The Provider tab's own tabs: text and image connections are configured
 *  independently, and workflow overrides live in the third sub-tab. */
const PROVIDER_KIND_TABS: TabItem<SettingsProviderKind>[] = [
  { id: "text", label: "Text Providers", icon: "MessageSquare" },
  { id: "image", label: "Image Providers", icon: "Image" },
  { id: "overrides", label: "Provider Overrides", icon: "Sliders" },
];

const SETTINGS_TAB_IDS = new Set<SettingsTab>(SETTINGS_TABS.map((t) => t.id));
const PROVIDER_KIND_TAB_IDS = new Set<SettingsProviderKind>(
  PROVIDER_KIND_TABS.map((t) => t.id),
);

function sanitizeSettingsTab(tab: unknown): SettingsTab {
  return typeof tab === "string" && SETTINGS_TAB_IDS.has(tab as SettingsTab)
    ? (tab as SettingsTab)
    : "provider";
}

type TagTaxonomyRequest = {
  scope: TaxonomyScope;
  nonce?: number;
};

const DEFAULT_TAG_TAXONOMY_REQUEST: TagTaxonomyRequest = {
  scope: "character",
};

function sanitizeProviderKind(kind: unknown): SettingsProviderKind {
  return typeof kind === "string" &&
    PROVIDER_KIND_TAB_IDS.has(kind as SettingsProviderKind)
    ? (kind as SettingsProviderKind)
    : "text";
}

/** The last visited tab and provider sub-tab live in transient client memory (`preferencesStore`)
 *  so closing and reopening Settings within the current session lands directly on the user's last
 *  context even when `App.tsx` unmounts the modal while closed — never persisted to disk (ADR-0003). */

export type SettingsModalProps = {
  open: boolean;
  onClose: () => void;
  /** Optional deep-link tab request (e.g. from TagSidebar gear button -> "tags"). */
  requestedTab?: {
    tab: SettingsTab;
    taxonomyScope?: TaxonomyScope;
    nonce: number;
  };
  choicesEnabled?: boolean;
  setChoicesEnabled?: (enabled: boolean) => void;
  showDebug?: boolean;
  setShowDebug?: (show: boolean) => void;
  showContextUsage?: boolean;
  setShowContextUsage?: (show: boolean) => void;
  showGenerationTime?: boolean;
  setShowGenerationTime?: (show: boolean) => void;
  showMessageTimestamps?: boolean;
  setShowMessageTimestamps?: (show: boolean) => void;
  showModelName?: boolean;
  setShowModelName?: (show: boolean) => void;
  showMessageNumbers?: boolean;
  setShowMessageNumbers?: (show: boolean) => void;
  /** Review the text model's image prompt before it is sent to the image
   *  provider. Optional (default on) so the modal can be rendered without a
   *  chat-settings source. */
  imagePromptPreview?: boolean;
  /** Generate an image for every completed turn, without pressing the button. */
  autoImageAfterTurn?: boolean;
  setAutoImageAfterTurn?: (auto: boolean) => void;
  /** Skip the confirmation when an image's request body is re-sent. Ticked from
   *  that confirmation's own checkbox as well, which is why the switch has to
   *  live somewhere the user can find it again. */
  alwaysDiscardOldImage?: boolean;
  setAlwaysDiscardOldImage?: (always: boolean) => void;
  setImagePromptPreview?: (show: boolean) => void;
  autoScrollBehavior?: AutoScrollBehavior;
  setAutoScrollBehavior?: (behavior: AutoScrollBehavior) => void;
  messageFontSize?: MessageFontSize;
  setMessageFontSize?: (size: MessageFontSize) => void;
};

export function SettingsModal(props: SettingsModalProps) {
  const {
    open,
    onClose,
    requestedTab,
    choicesEnabled,
    setChoicesEnabled,
    showDebug,
    setShowDebug,
    showContextUsage,
    setShowContextUsage,
    showGenerationTime,
    setShowGenerationTime,
    showMessageTimestamps,
    setShowMessageTimestamps,
    showModelName,
    setShowModelName,
    showMessageNumbers,
    setShowMessageNumbers,
    imagePromptPreview,
    autoImageAfterTurn,
    setAutoImageAfterTurn,
    alwaysDiscardOldImage,
    setAlwaysDiscardOldImage,
    setImagePromptPreview,
    autoScrollBehavior,
    setAutoScrollBehavior,
    messageFontSize,
    setMessageFontSize,
  } = props;

  const titleId = useId();
  const setLastSettingsTab = usePreferencesStore((s) => s.setLastSettingsTab);
  const setLastSettingsProviderKind = usePreferencesStore(
    (s) => s.setLastSettingsProviderKind,
  );

  const [settingsTab, setSettingsTabState] = useState<SettingsTab>(() => {
    if (open && requestedTab && SETTINGS_TAB_IDS.has(requestedTab.tab)) {
      return requestedTab.tab;
    }
    return sanitizeSettingsTab(preferencesStore.getState().lastSettingsTab);
  });
  const [providerKind, setProviderKindState] = useState<SettingsProviderKind>(
    () =>
      sanitizeProviderKind(
        preferencesStore.getState().lastSettingsProviderKind,
      ),
  );

  const [visitedTabs, setVisitedTabs] = useState<Set<SettingsTab>>(() =>
    open ? new Set<SettingsTab>([settingsTab]) : new Set<SettingsTab>(),
  );
  const [visitedKinds, setVisitedKinds] = useState<Set<SettingsProviderKind>>(
    () =>
      open
        ? new Set<SettingsProviderKind>([providerKind])
        : new Set<SettingsProviderKind>(),
  );
  const [tagTaxonomyRequest, setTagTaxonomyRequest] =
    useState<TagTaxonomyRequest>(() =>
      open && requestedTab?.tab === "tags"
        ? {
            scope: requestedTab.taxonomyScope ?? "character",
            nonce: requestedTab.nonce,
          }
        : DEFAULT_TAG_TAXONOMY_REQUEST,
    );

  /** Reported up from ProviderConnections, which owns the form. Keyed by kind
   *  because both provider instances are mounted at once. */
  const [dirtyKinds, setDirtyKinds] = useState<Record<ProviderKind, boolean>>({
    text: false,
    image: false,
  });
  const [requestedImageEdit, setRequestedImageEdit] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const promptPanelRef = useRef<PromptPanelHandle>(null);
  const regexPanelRef = useRef<RegexPanelHandle>(null);
  const mountedRef = useRef(true);
  const wasOpenRef = useRef(open);
  const lastAppliedNonceRef = useRef<number | null>(null);
  const tabSwitchSeqRef = useRef(0);
  const closingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      tabSwitchSeqRef.current += 1;
    };
  }, []);

  const dirty = dirtyKinds.text || dirtyKinds.image;

  const commitSettingsTab = useCallback(
    (nextTab: SettingsTab) => {
      setSettingsTabState(nextTab);
      setLastSettingsTab(nextTab);
      setVisitedTabs((prev) =>
        prev.has(nextTab) ? prev : new Set(prev).add(nextTab),
      );
    },
    [setLastSettingsTab],
  );

  const handleSelectProviderKind = useCallback(
    (nextKind: SettingsProviderKind) => {
      setProviderKindState(nextKind);
      setLastSettingsProviderKind(nextKind);
      setVisitedKinds((prev) =>
        prev.has(nextKind) ? prev : new Set(prev).add(nextKind),
      );
    },
    [setLastSettingsProviderKind],
  );

  const handleEditImageConnection = useCallback(
    (connectionId: string) => {
      handleSelectProviderKind("image");
      setRequestedImageEdit((prev) => ({
        id: connectionId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    },
    [handleSelectProviderKind],
  );

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;

    if (!requestedTab) {
      lastAppliedNonceRef.current = null;
    }

    if (!open) {
      if (wasOpen) {
        tabSwitchSeqRef.current += 1;
        closingRef.current = false;
        setIsClosing(false);
        setConfirmClose(false);
        setDirtyKinds({ text: false, image: false });
        setRequestedImageEdit(null);
        setVisitedTabs(new Set<SettingsTab>());
        setVisitedKinds(new Set<SettingsProviderKind>());
        setTagTaxonomyRequest(DEFAULT_TAG_TAXONOMY_REQUEST);
      }
      return;
    }

    const hasFreshRequestedTab = Boolean(
      requestedTab &&
        SETTINGS_TAB_IDS.has(requestedTab.tab) &&
        requestedTab.nonce !== lastAppliedNonceRef.current,
    );

    if (!wasOpen) {
      tabSwitchSeqRef.current += 1;
      closingRef.current = false;
      setIsClosing(false);
      setConfirmClose(false);
      setDirtyKinds({ text: false, image: false });

      const { lastSettingsTab, lastSettingsProviderKind } =
        preferencesStore.getState();
      const nextKind = sanitizeProviderKind(lastSettingsProviderKind);
      let nextTab: SettingsTab;
      if (hasFreshRequestedTab && requestedTab) {
        lastAppliedNonceRef.current = requestedTab.nonce;
        nextTab = requestedTab.tab;
        setLastSettingsTab(nextTab);
        setTagTaxonomyRequest(
          requestedTab.tab === "tags"
            ? {
                scope: requestedTab.taxonomyScope ?? "character",
                nonce: requestedTab.nonce,
              }
            : DEFAULT_TAG_TAXONOMY_REQUEST,
        );
      } else {
        nextTab = sanitizeSettingsTab(lastSettingsTab);
        setTagTaxonomyRequest(DEFAULT_TAG_TAXONOMY_REQUEST);
      }

      setSettingsTabState(nextTab);
      setProviderKindState(nextKind);
      setVisitedTabs(new Set<SettingsTab>([nextTab]));
      setVisitedKinds(new Set<SettingsProviderKind>([nextKind]));
      return;
    }

    if (hasFreshRequestedTab && requestedTab) {
      lastAppliedNonceRef.current = requestedTab.nonce;
      tabSwitchSeqRef.current += 1;
      setSettingsTabState(requestedTab.tab);
      setLastSettingsTab(requestedTab.tab);
      setVisitedTabs((prev) =>
        prev.has(requestedTab.tab) ? prev : new Set(prev).add(requestedTab.tab),
      );
      if (requestedTab.tab === "tags") {
        const nextScope = requestedTab.taxonomyScope ?? "character";
        const nextNonce = requestedTab.nonce;
        setTagTaxonomyRequest((prev) =>
          prev.scope === nextScope && prev.nonce === nextNonce
            ? prev
            : { scope: nextScope, nonce: nextNonce },
        );
      }
    }
  }, [open, requestedTab, setLastSettingsTab]);

  // Stable identity: ProviderConnections calls this from an effect, so a new
  // function every render would re-run that effect on every render.
  const handleDirtyChange = useCallback(
    (kind: ProviderKind, isDirty: boolean) => {
      setDirtyKinds((prev) =>
        prev[kind] === isDirty ? prev : { ...prev, [kind]: isDirty },
      );
    },
    [],
  );

  const handleSelectSettingsTab = useCallback(
    (nextTab: SettingsTab) => {
      if (closingRef.current) return;
      const seq = ++tabSwitchSeqRef.current;
      if (nextTab === settingsTab) return;
      const pendingFlush =
        settingsTab === "prompts"
          ? promptPanelRef.current?.flushPendingSave()
          : settingsTab === "regex"
            ? regexPanelRef.current?.flushPendingSave()
            : undefined;
      if (pendingFlush) {
        void pendingFlush
          .catch(() => {})
          .finally(() => {
            if (
              !mountedRef.current ||
              closingRef.current ||
              tabSwitchSeqRef.current !== seq
            ) {
              return;
            }
            commitSettingsTab(nextTab);
          });
      } else {
        commitSettingsTab(nextTab);
      }
    },
    [commitSettingsTab, settingsTab],
  );

  const settingsTabs = useMemo<TabItem<SettingsTab>[]>(() => {
    if (!dirty) return SETTINGS_TABS;
    return SETTINGS_TABS.map((tab) =>
      tab.id === "provider"
        ? {
            ...tab,
            badge: (
              <span
                role="img"
                aria-label="Unsaved changes"
                title="Unsaved provider changes"
                className="inline-block h-2 w-2 rounded-full bg-warning"
              />
            ),
          }
        : tab,
    );
  }, [dirty]);

  const flushAndClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    tabSwitchSeqRef.current += 1;
    setIsClosing(true);
    setConfirmClose(false);
    // Await any pending debounced Working Prompt Config save BEFORE firing onClose()
    // so PlayView & ContextMeter read already-persisted state (ADR-0001).
    void Promise.all([
      promptPanelRef.current?.flushPendingSave(),
      regexPanelRef.current?.flushPendingSave(),
    ])
      .catch(() => {})
      .finally(() => {
        if (mountedRef.current) {
          onClose();
        }
      });
  }, [onClose]);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    const hasSubDraft =
      Boolean(promptPanelRef.current?.hasOpenSubDraft()) ||
      Boolean(regexPanelRef.current?.hasOpenSubDraft());
    if (dirty || hasSubDraft) {
      setConfirmClose(true);
      return;
    }
    flushAndClose();
  }, [dirty, flushAndClose]);

  return (
    <Modal
      open={open}
      onClose={requestClose}
      dismissDisabled={confirmClose || isClosing}
      size="wide"
      fullScreenMobile
      ariaLabelledBy={titleId}
    >
      <div className="flex shrink-0 flex-col gap-1">
        <Header
          variant="modal"
          title="Settings"
          titleId={titleId}
          className="mb-0"
          actions={
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              leftIcon="X"
              tooltip="Close"
              tooltipSide="bottom"
              onClick={requestClose}
              aria-label="Close Settings"
            />
          }
        />

        <Tabs<SettingsTab>
          tabs={settingsTabs}
          activeTab={settingsTab}
          onChange={handleSelectSettingsTab}
          variant="underline"
          size="sm"
          allowReselect
          scrollArrows
          ariaLabel="Settings categories"
        />
      </div>

      <Modal.Body>
        <Modal.Content>
          <Tabs.Panel active={settingsTab === "provider"}>
            {visitedTabs.has("provider") && (
              <Stack direction="column" align="stretch" gap="xs">
                <Tabs<SettingsProviderKind>
                  tabs={PROVIDER_KIND_TABS}
                  activeTab={providerKind}
                  onChange={handleSelectProviderKind}
                  variant="segmented"
                  size="sm"
                  fullWidth
                  ariaLabel="Provider kind"
                />
                {/* Two instances, each pinned to ONE kind. This replaces the old
                    `key={providerKind}` remount that discarded a half-filled
                    draft on every kind switch: each editor here only ever holds
                    its own kind's fields, so the problem that remount guarded
                    against (a text draft rendered into the image form) cannot
                    arise. */}
                <Tabs.Panel active={providerKind === "text"}>
                  {visitedKinds.has("text") && (
                    <ProviderConnectionsPanel
                      kind="text"
                      active={providerKind === "text"}
                      onDirtyChange={handleDirtyChange}
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel active={providerKind === "image"}>
                  {visitedKinds.has("image") && (
                    <ProviderConnectionsPanel
                      kind="image"
                      active={providerKind === "image"}
                      onDirtyChange={handleDirtyChange}
                      requestedEditConnection={requestedImageEdit}
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel active={providerKind === "overrides"}>
                  {visitedKinds.has("overrides") && (
                    <ProviderOverridesPanel
                      active={providerKind === "overrides"}
                      onEditImageConnection={handleEditImageConnection}
                    />
                  )}
                </Tabs.Panel>
              </Stack>
            )}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "prompts"}>
            {visitedTabs.has("prompts") && (
              <PromptEditorPanel
                active={settingsTab === "prompts"}
                panelRef={promptPanelRef}
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "regex"}>
            {visitedTabs.has("regex") && (
              <RegexScriptsPanel
                active={settingsTab === "regex"}
                panelRef={regexPanelRef}
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "tags"}>
            {visitedTabs.has("tags") && (
              <TagTaxonomyPanel
                initialScope={tagTaxonomyRequest.scope}
                scopeNonce={tagTaxonomyRequest.nonce}
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "chat"}>
            {visitedTabs.has("chat") && (
              <ChatSettingsPanel
                choicesEnabled={choicesEnabled}
                setChoicesEnabled={setChoicesEnabled}
                showDebug={showDebug}
                setShowDebug={setShowDebug}
                showContextUsage={showContextUsage}
                setShowContextUsage={setShowContextUsage}
                showGenerationTime={showGenerationTime}
                setShowGenerationTime={setShowGenerationTime}
                showMessageTimestamps={showMessageTimestamps}
                setShowMessageTimestamps={setShowMessageTimestamps}
                showModelName={showModelName}
                setShowModelName={setShowModelName}
                showMessageNumbers={showMessageNumbers}
                setShowMessageNumbers={setShowMessageNumbers}
                imagePromptPreview={imagePromptPreview}
                setImagePromptPreview={setImagePromptPreview}
                autoImageAfterTurn={autoImageAfterTurn}
                setAutoImageAfterTurn={setAutoImageAfterTurn}
                alwaysDiscardOldImage={alwaysDiscardOldImage}
                setAlwaysDiscardOldImage={setAlwaysDiscardOldImage}
                autoScrollBehavior={autoScrollBehavior}
                setAutoScrollBehavior={setAutoScrollBehavior}
                messageFontSize={messageFontSize}
                setMessageFontSize={setMessageFontSize}
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "interface"}>
            {visitedTabs.has("interface") && <InterfaceSettingsPanel />}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "appearance"}>
            {visitedTabs.has("appearance") && <AppearanceSettingsPanel />}
          </Tabs.Panel>

          <Tabs.Panel active={settingsTab === "storage"}>
            {visitedTabs.has("storage") && <FilesStorageSettingsPanel />}
          </Tabs.Panel>
        </Modal.Content>
      </Modal.Body>

      {/* The only way to leave a dirty draft. ConfirmModal renders its own
          backdrop and sits on top of the dialog stack, so Escape or backdrop
          dismissal cannot close the Settings modal underneath it. */}
      {confirmClose && (
        <ConfirmModal
          title="Discard unsaved changes?"
          message={
            dirty
              ? "Your edits to this provider connection have not been saved."
              : "You have an open prompt or regex edit dialog with unapplied changes."
          }
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onConfirm={flushAndClose}
          onCancel={() => setConfirmClose(false)}
        />
      )}
    </Modal>
  );
}
