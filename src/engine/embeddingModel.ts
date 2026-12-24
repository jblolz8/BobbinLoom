export type EmbeddingRegistryLike = {
  embeddingTextProviderId?: string | null;
  embeddingModel?: string | null;
  connections: ReadonlyArray<{
    id: string;
    kind: string;
    model: string;
  }>;
};

/**
 * Resolves the active embeddings model ID from a provider registry, or `null`
 * when embeddings are disabled or point to a missing/non-text connection.
 * Shared by server `ProviderManager` and client `JournalEventLogCard` so
 * coverage counts and backfill actions never drift from server stamping.
 */
export function resolveActiveEmbeddingModel(
  registry: EmbeddingRegistryLike | null | undefined,
): string | null {
  const id = registry?.embeddingTextProviderId;
  if (!id) return null;
  const conn = registry.connections.find(
    (c) => c.id === id && c.kind === "text",
  );
  if (!conn) return null;
  return registry.embeddingModel?.trim() || conn.model.trim() || null;
}
