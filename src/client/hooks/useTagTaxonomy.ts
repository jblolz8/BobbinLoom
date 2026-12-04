import { useEffect, useState } from "react";
import type { TagTaxonomyConfig } from "../../schemas";
import { getTagTaxonomy, TAG_TAXONOMY_UPDATED_EVENT } from "../api";

/**
 * Hydrates the shared tag taxonomy configuration and keeps it live-synced
 * whenever the user saves updates in Settings → Tags & Taxonomy.
 */
export function useTagTaxonomy(enabled = true): TagTaxonomyConfig | null {
  const [config, setConfig] = useState<TagTaxonomyConfig | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void getTagTaxonomy()
      .then((res) => {
        if (!cancelled) setConfig(res.tagTaxonomy);
      })
      .catch(() => {
        /* keep current config on transient read errors */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<TagTaxonomyConfig>).detail;
      if (detail) {
        setConfig(detail);
      }
    };
    window.addEventListener(TAG_TAXONOMY_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(TAG_TAXONOMY_UPDATED_EVENT, onUpdated);
    };
  }, []);

  return config;
}
