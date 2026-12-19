import { useCallback, useEffect, useState } from "react";
import { listProviderConnections, type ProviderRegistry } from "../api";
import {
  preferencesStore,
  usePreferencesStore,
} from "../stores/preferencesStore";

type CacheState = {
  registry: ProviderRegistry | null;
  loadedRevision: number;
  inFlight: Promise<ProviderRegistry> | null;
  inFlightRevision: number;
  version: number;
};

const cache: CacheState = {
  registry: null,
  loadedRevision: -1,
  inFlight: null,
  inFlightRevision: -1,
  version: 0,
};

const subscribers = new Set<() => void>();

function emit(): void {
  for (const listener of subscribers) {
    listener();
  }
}

function resetCache(): void {
  cache.registry = null;
  cache.loadedRevision = -1;
  cache.inFlight = null;
  cache.inFlightRevision = -1;
  cache.version += 1;
}

function writeCache(next: ProviderRegistry): void {
  cache.registry = next;
  cache.loadedRevision = preferencesStore.getState().providersRevision;
  cache.version += 1;
  emit();
}

function fetchSharedRegistry(force = false): Promise<ProviderRegistry> {
  const revision = preferencesStore.getState().providersRevision;
  if (!force && cache.registry && cache.loadedRevision === revision) {
    return Promise.resolve(cache.registry);
  }
  if (!force && cache.inFlight && cache.inFlightRevision === revision) {
    return cache.inFlight;
  }
  const versionAtStart = ++cache.version;
  const promise = listProviderConnections()
    .then((reg) => {
      if (cache.version === versionAtStart) {
        cache.registry = reg;
        cache.loadedRevision = revision;
        emit();
        return reg;
      }
      return cache.registry ?? reg;
    })
    .finally(() => {
      if (cache.inFlight === promise) {
        cache.inFlight = null;
        cache.inFlightRevision = -1;
      }
    });
  cache.inFlight = promise;
  cache.inFlightRevision = revision;
  return promise;
}

/**
 * Shared client cache for `GET /api/settings/providers` across the Providers
 * Settings sub-tabs (`Text Providers`, `Image Providers`, `Provider Overrides`).
 *
 * Synced via `preferencesStore.providersRevision` so switching sub-tabs never
 * fires redundant GETs while external mutations still refresh cleanly. Clears
 * automatically when all mounted consumers unmount (e.g. closing Settings).
 */
export function useProviderRegistry(enabled = true): {
  registry: ProviderRegistry | null;
  error: string | null;
  setRegistry: (next: ProviderRegistry) => void;
  refresh: () => Promise<ProviderRegistry>;
} {
  const providersRevision = usePreferencesStore((s) => s.providersRevision);
  const [registry, setLocalRegistry] = useState<ProviderRegistry | null>(
    () => cache.registry,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => setLocalRegistry(cache.registry);
    subscribers.add(sync);
    sync();
    return () => {
      subscribers.delete(sync);
      if (subscribers.size === 0) {
        resetCache();
      }
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (cache.registry && cache.loadedRevision === providersRevision) {
      setLocalRegistry(cache.registry);
      return;
    }
    let cancelled = false;
    void fetchSharedRegistry(false)
      .then((reg) => {
        if (!cancelled) {
          setLocalRegistry(cache.registry ?? reg);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, providersRevision]);

  const setRegistry = useCallback((next: ProviderRegistry) => {
    setError(null);
    writeCache(next);
  }, []);

  const refresh = useCallback(async () => {
    setError(null);
    const next = await fetchSharedRegistry(true);
    setLocalRegistry(next);
    return next;
  }, []);

  return { registry, error, setRegistry, refresh };
}
