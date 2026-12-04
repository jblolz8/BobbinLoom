import { useState } from "react";
import type { SettingsTab } from "../api";
import type { TaxonomyScope } from "../../engine/tagTaxonomy";

export type ModalType =
  | "settings"
  | "persona"
  | "character"
  | "lorebook"
  | "setup"
  | null;

export type RequestedSettingsTab = {
  tab: SettingsTab;
  taxonomyScope?: TaxonomyScope;
  nonce: number;
};

export function useModalState() {
  const [activeModal, setActiveModal] = useState<ModalType>(null);
  const [returnToSetup, setReturnToSetup] = useState(false);
  const [characterEditingId, setCharacterEditingId] = useState<
    string | undefined
  >(undefined);
  const [requestedSettingsTab, setRequestedSettingsTab] = useState<
    RequestedSettingsTab | undefined
  >(undefined);

  function openSubModal(target: Exclude<ModalType, "setup" | null>) {
    setActiveModal((prev) => {
      if (prev === "setup") {
        setReturnToSetup(true);
      }
      return target;
    });
  }

  function closeModal() {
    setCharacterEditingId(undefined);
    setRequestedSettingsTab(undefined);
    setActiveModal((prev) => {
      if (prev !== "setup" && returnToSetup) {
        setReturnToSetup(false);
        return "setup";
      }
      setReturnToSetup(false);
      return null;
    });
  }

  return {
    activeModal,
    characterEditingId,
    requestedSettingsTab,
    settingsOpen: activeModal === "settings",
    personaManagerOpen: activeModal === "persona",
    characterManagerOpen: activeModal === "character",
    lorebookManagerOpen: activeModal === "lorebook",
    setupOpen: activeModal === "setup",
    openSettings: (
      tab?: SettingsTab,
      options?: { taxonomyScope?: TaxonomyScope },
    ) => {
      if (typeof tab === "string" && tab.length > 0) {
        setRequestedSettingsTab((prev) => ({
          tab,
          taxonomyScope: options?.taxonomyScope,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      } else {
        setRequestedSettingsTab(undefined);
      }
      openSubModal("settings");
    },
    openPersona: () => openSubModal("persona"),
    openCharacter: (editingId?: string) => {
      setCharacterEditingId(editingId);
      openSubModal("character");
    },
    openLorebook: () => openSubModal("lorebook"),
    openSetup: () => {
      setReturnToSetup(false);
      setActiveModal("setup");
    },
    closeModal,
    setSettingsOpen: (open: boolean) => {
      if (open) openSubModal("settings");
      else closeModal();
    },
    setPersonaManagerOpen: (open: boolean) => {
      if (open) openSubModal("persona");
      else closeModal();
    },
    setCharacterManagerOpen: (open: boolean) => {
      if (open) openSubModal("character");
      else closeModal();
    },
    setLorebookManagerOpen: (open: boolean) => {
      if (open) openSubModal("lorebook");
      else closeModal();
    },
    setSetupOpen: (open: boolean) => {
      setReturnToSetup(false);
      setActiveModal(open ? "setup" : null);
    },
  };
}
