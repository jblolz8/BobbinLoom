import { useEffect } from "react";
import type { TagTaxonomyConfig } from "../../schemas";
import { usePreferencesStore } from "../stores/preferencesStore";

/**
 * Hydrates the shared tag taxonomy configuration and keeps it live-synced
 * whenever the user saves updates in Settings → Tags & Taxonomy.
 */
export function useTagTaxonomy(enabled = true): TagTaxonomyConfig | null {
  const config = usePreferencesStore((s) => s.tagTaxonomy);
  const ensureLoaded = usePreferencesStore((s) => s.ensureTagTaxonomyLoaded);

  useEffect(() => {
    if (!enabled) return;
    void ensureLoaded();
  }, [enabled, ensureLoaded]);

  return config;
}
