# ADR-0002: Single-File Playthrough Storage, No-Embedding Snapshots & Phase 9 Swipe Candidates

**Status:** Accepted

Playthroughs remain a single atomic `data/playthroughs/<id>/<id>.json` document for zero-daemon crash safety across Windows, Linux, macOS, and Android Termux, while eliminating the `O(T²)` snapshot/draft bottlenecks identified by benchmarking a 150-turn 768d-embedded playthrough (208.68 MB / 5.5 s per draft save):

1. **No Derived Embeddings Inside `TurnSnapshot`s:** `takeTurnSnapshot` strips derived `embedding` and `embeddingModel` vectors from `memoryEvents` and `memoryLayers.{recent,compressed}` (and read-time repair strips legacy v2 snapshots without bumping `CURRENT_PLAYTHROUGH_VERSION`). Reverts preserve live embeddings for surviving event IDs via `restoreSnapshotState`'s `liveEmbeddingsById` map.
2. **Isolated `draft.json` Sidecar:** Hot typing drafts (`PUT /api/playthroughs/:id/draft`) write to `data/playthroughs/<id>/draft.json` under `withPlaythroughLock` without parsing, Zod-validating, or rewriting `<id>.json` or invalidating the shelf cache. Single-record reads merge `draft.json` transparently; shelf scans (`readAllPlaythroughRecords` / `folderContainsId`) ignore it.
3. **Deterministic Phase 9 Head-Turn Swipe Candidates (No Full `TurnSnapshot` Clones):** Phase 9 head-turn swipes must **never** clone full `TurnSnapshot` objects per candidate. Each candidate stores a lightweight deterministic bundle—`{ message, resolvedStatePatch, newEventArtifacts, nextLorebookTimingStates, metadata }` (with pre-resolved `characterFleshOut` results and pinned event IDs/embeddings rather than minting fresh IDs via raw `applyStatePatch`)—re-applied onto the single pre-head snapshot when cycling `< 1 / N >`.

## Considered Options

- **Full 3-File Split (`meta.json` + `state.json` + `checkpoints/*.json`):** Deferred because stripping snapshot embeddings alone reduces 150-turn files from 208.68 MB to ~8–10 MB while keeping single-file atomic crash consistency and `.blplay.zip` packaging simple.
- **Raw `{ message, statePatch }` Swipe Re-Execution:** Rejected because `applyStatePatch` mints non-deterministic IDs (`newId("ws")`) and `executeTurn` attaches post-LLM embeddings, `characterFleshOut`, and `lorebookTimingStates`.
