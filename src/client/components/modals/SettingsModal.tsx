import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  AutoScrollBehavior,
  MessageFontSize,
  ProviderKind,
} from "../../../schemas";
import {
  UI_PREFERENCE_DEFAULTS,
  adoptLocalPreferences,
  resolveUiPreferences,
  updateViewPreferences,
  type SettingsTab,
} from "../../api";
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
import { useSideNavMode } from "../../hooks/useSideNavMode";
import { ConfirmModal } from "../common";
import {
  Button,
  Header,
  Icon,
  Modal,
  SideNav,
  Stack,
  Tabs,
  Text,
  type TabItem,
} from "../base";

const SETTINGS_TABS: TabItem<SettingsTab>[] = [
  { id: "provider", label: "Providers", icon: "Cpu" },
  { id: "prompts", label: "Prompts", icon: "Sliders" },
  { id: "regex", label: "Regex", icon: "Code" },
  { id: "tags", label: "Tags & Taxonomy", icon: "Tag" },
  { id: "chat", label: "Chat", icon: "MessageSquare" },
  { id: "interface", label: "Interface", icon: "Layout" },
  { id: "appearance", label: "Appearance", icon: "Palette" },
  { id: "storage", label: "Files & Storage", icon: "HardDrive" },
];

type ProviderSubTab = ProviderKind | "overrides";

/** The Provider tab's own tabs: text and image connections are configured
 *  independently, and workflow overrides live in the third sub-tab. */
const PROVIDER_KIND_TABS: TabItem<ProviderSubTab>[] = [
  { id: "text", label: "Text Providers", icon: "MessageSquare" },
  { id: "image", label: "Image Providers", icon: "Image" },
  { id: "overrides", label: "Provider Overrides", icon: "Sliders" },
];

/** The tab choice and the provider kind are view preferences like any other: they live on the single
 *  server copy so the choice survives the modal unmounting when the view leaves Home, and follows the
 *  reader to their next device. The declarations below read them AFTER first paint, so until that read
 *  lands the defaults stand in. */

export type SettingsModalProps = {
  open: boolean;
  onClose: () => void;
  /** Optional deep-link tab request (e.g. from TagSidebar gear button -> "tags"). */
  requestedTab?: {
    tab: SettingsTab;
    taxonomyScope?: TaxonomyScope;
    nonce: number;
  };
  choicesEnabled: boolean;
  setChoicesEnabled: (enabled: boolean) => void;
  showDebug: boolean;
  setShowDebug: (show: boolean) => void;
  showContextUsage: boolean;
  setShowContextUsage: (show: boolean) => void;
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
    showGenerationTime = true,
    setShowGenerationTime,
    showMessageTimestamps = true,
    setShowMessageTimestamps,
    showModelName = true,
    setShowModelName,
    showMessageNumbers = true,
    setShowMessageNumbers,
    imagePromptPreview = true,
    autoImageAfterTurn = false,
    setAutoImageAfterTurn,
    alwaysDiscardOldImage = false,
    setAlwaysDiscardOldImage,
    setImagePromptPreview,
    autoScrollBehavior = "start",
    setAutoScrollBehavior,
    messageFontSize = "standard",
    setMessageFontSize,
  } = props;

  const titleId = useId();
  const nav = useSideNavMode();

  const [settingsTab, setSettingsTabState] = useState<SettingsTab>(
    UI_PREFERENCE_DEFAULTS.settingsTab,
  );
  const activeTabItem =
    SETTINGS_TABS.find((t) => t.id === settingsTab) ?? SETTINGS_TABS[0];
  const [providerKind, setProviderKindState] = useState<ProviderSubTab>(
    UI_PREFERENCE_DEFAULTS.settingsProviderKind,
  );

  /** Set the moment the reader picks a tab or provider kind so the initial server read never overwrites their choice. */
  const settingsTabTouchedRef = useRef(false);
  const providerKindTouchedRef = useRef(false);

  /** The reader picked a tab: state first so the click feels instant, then the one leaf that changed. */
  const setSettingsTab = (tab: SettingsTab) => {
    settingsTabTouchedRef.current = true;
    setSettingsTabState(tab);
    void updateViewPreferences({ ui: { settingsTab: tab } }).catch(() => {
      /* The next read reconciles; a failed write must not break the tabs. */
    });
  };

  const setProviderKind = (kind: ProviderSubTab) => {
    providerKindTouchedRef.current = true;
    setProviderKindState(kind);
    void updateViewPreferences({ ui: { settingsProviderKind: kind } }).catch(
      () => {
        /* The next read reconciles; a failed write must not break the tabs. */
      },
    );
  };

  /**
   * Panels are mounted on FIRST VISIT and then KEPT mounted — hidden rather than
   * unmounted — so switching tabs can no longer throw away an in-progress
   * provider draft. Lazily mounting on first visit preserves the previous
   * behaviour of not fetching a panel the user never opened.
   *
   * Seeded from the default so the initial paint has content to show; the read
   * below adds the stored tab, which the effects further down then visit.
   */
  const [visitedTabs, setVisitedTabs] = useState<Set<SettingsTab>>(
    () => new Set<SettingsTab>([UI_PREFERENCE_DEFAULTS.settingsTab]),
  );
  const [visitedKinds, setVisitedKinds] = useState<Set<ProviderSubTab>>(
    () =>
      new Set<ProviderSubTab>([UI_PREFERENCE_DEFAULTS.settingsProviderKind]),
  );

  /** Reported up from ProviderConnections, which owns the form. Keyed by kind
   *  because both provider instances are mounted at once. */
  const [dirtyKinds, setDirtyKinds] = useState<Record<ProviderKind, boolean>>({
    text: false,
    image: false,
  });
  const [confirmClose, setConfirmClose] = useState(false);
  const promptPanelRef = useRef<PromptPanelHandle>(null);
  const regexPanelRef = useRef<RegexPanelHandle>(null);

  const dirty = dirtyKinds.text || dirtyKinds.image;

  // Both leaves come from the server (adopting whatever this device still held first), so they arrive
  // after first paint — which is what keeps the swap invisible.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { preferences } = await adoptLocalPreferences();
      if (cancelled) return;
      const resolved = resolveUiPreferences(preferences);
      if (!settingsTabTouchedRef.current) {
        setSettingsTabState(resolved.settingsTab);
      }
      if (!providerKindTouchedRef.current) {
        setProviderKindState(resolved.settingsProviderKind);
      }
    })().catch(() => {
      /* A failed read leaves the defaults on screen; nothing is written, so nothing is lost. */
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open || !requestedTab) return;
    if (!SETTINGS_TABS.some((t) => t.id === requestedTab.tab)) return;
    settingsTabTouchedRef.current = true;
    setSettingsTabState(requestedTab.tab);
    setVisitedTabs((prev) =>
      prev.has(requestedTab.tab) ? prev : new Set(prev).add(requestedTab.tab),
    );
  }, [open, requestedTab]);

  useEffect(() => {
    setVisitedTabs((prev) =>
      prev.has(settingsTab) ? prev : new Set(prev).add(settingsTab),
    );
  }, [settingsTab]);

  useEffect(() => {
    setVisitedKinds((prev) =>
      prev.has(providerKind) ? prev : new Set(prev).add(providerKind),
    );
  }, [providerKind]);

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

  const requestClose = useCallback(() => {
    const hasSubDraft =
      Boolean(promptPanelRef.current?.hasOpenSubDraft()) ||
      Boolean(regexPanelRef.current?.hasOpenSubDraft());
    if (dirty || hasSubDraft) {
      setConfirmClose(true);
      return;
    }
    // Await any pending debounced Working Prompt Config save BEFORE firing onClose()
    // so PlayView & ContextMeter read already-persisted state (ADR-0001).
    void Promise.all([
      promptPanelRef.current?.flushPendingSave(),
      regexPanelRef.current?.flushPendingSave(),
    ])
      .catch(() => {})
      .finally(() => onClose());
  }, [dirty, onClose]);

  return (
    <Modal
      open={open}
      onClose={requestClose}
      dismissDisabled={confirmClose}
      size="wide"
      fullScreenMobile
      ariaLabelledBy={titleId}
    >
      <Header
        variant="modal"
        title="Settings"
        titleId={titleId}
        bordered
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

      <Modal.Body layout="split">
        <SideNav
          id="settings-category-nav"
          ariaLabel="Settings categories"
          width="sm"
          items={SETTINGS_TABS}
          activeId={settingsTab}
          onSelect={(id) => {
            const nextTab = id as SettingsTab;
            if (nav.narrow) nav.closeDrawer();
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
                .finally(() => setSettingsTab(nextTab));
            } else {
              setSettingsTab(nextTab);
            }
          }}
          hidden={!nav.narrow && nav.collapsed}
          open={nav.narrow && nav.drawerOpen}
          showScrim={nav.narrow && nav.drawerOpen}
          onScrimClick={nav.closeDrawer}
        />

        <Modal.Content>
          <SideNav.Toolbar bordered>
            <SideNav.Trigger
              controlsId="settings-category-nav"
              open={nav.shown}
              onClick={nav.toggle}
              label={
                <Stack direction="row" align="center" gap="xs" inline>
                  <Text as="span" size="xs" tone="secondary">
                    {nav.shown ? "Hide Categories ·" : "Categories:"}
                  </Text>
                  {activeTabItem.icon ? (
                    <Icon name={activeTabItem.icon} size={14} />
                  ) : null}
                  <span>{activeTabItem.label}</span>
                </Stack>
              }
              trailingIcon={nav.shown ? undefined : "ChevronsUpDown"}
              tooltip={
                nav.shown
                  ? "Hide settings categories"
                  : "Show settings categories"
              }
            />
          </SideNav.Toolbar>

          <Tabs.Panel active={settingsTab === "provider"}>
            {visitedTabs.has("provider") && (
              <Stack direction="column" align="stretch" gap="xs">
                <Tabs<ProviderSubTab>
                  tabs={PROVIDER_KIND_TABS}
                  activeTab={providerKind}
                  onChange={setProviderKind}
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
                    />
                  )}
                </Tabs.Panel>
                <Tabs.Panel active={providerKind === "overrides"}>
                  {visitedKinds.has("overrides") && (
                    <ProviderOverridesPanel
                      active={providerKind === "overrides"}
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
                initialScope={requestedTab?.taxonomyScope ?? "character"}
                scopeNonce={requestedTab?.nonce}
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
          onConfirm={() => {
            setConfirmClose(false);
            void Promise.all([
              promptPanelRef.current?.flushPendingSave(),
              regexPanelRef.current?.flushPendingSave(),
            ])
              .catch(() => {})
              .finally(() => onClose());
          }}
          onCancel={() => setConfirmClose(false)}
        />
      )}
    </Modal>
  );
}
