import type { Playthrough } from "../schemas";

/**
 * Pure structural node compatible with `HierarchyGraphItem<Playthrough>` without
 * importing React or CSS into `src/engine/`.
 */
export type TimelineGraphNode<T = Playthrough> = {
  id: string;
  parentId: string | null;
  edgeLabel?: string;
  isActive?: boolean;
  isSelected?: boolean;
  data: T;
};

export type TimelineLineageMap = {
  byId: Map<string, Playthrough>;
  byBranchId: Map<string, Playthrough>;
  parentByPlaythroughId: Map<string, Playthrough | undefined>;
  rootByPlaythroughId: Map<string, Playthrough>;
  familyByRootId: Map<string, Playthrough[]>;
  childrenCountById: Map<string, number>;
};

/**
 * Canonical predicate for whether a playthrough record is a forked timeline branch
 * rather than the root/main timeline. Guards against self-rooted archive imports
 * where `rootPlaythroughId === p.id`.
 */
export function isTimelineBranchPlaythrough(
  p: Pick<
    Playthrough,
    "id" | "isTimelineBranch" | "parentBranchId" | "rootPlaythroughId"
  >,
): boolean {
  return Boolean(
    p.isTimelineBranch ||
      p.parentBranchId ||
      (p.rootPlaythroughId && p.rootPlaythroughId !== p.id),
  );
}

/**
 * Resolves parent/root/family lineage relationships across a set of playthroughs.
 *
 * Shared by both the server playthrough shelf (`store.ts`) and the client Timeline Tree
 * Graph (`TimelineModal.tsx`) so both surfaces agree on root-first `branchId` claiming,
 * cycle-safe root walking, and family ordering.
 */
export function resolveTimelineLineage(
  playthroughs: readonly Playthrough[],
): TimelineLineageMap {
  const byId = new Map<string, Playthrough>();
  const byBranchId = new Map<string, Playthrough>();

  for (const p of playthroughs) {
    byId.set(p.id, p);
  }

  // Ensure root playthroughs claim their branchId first if a legacy duplicate collided.
  const sortedForClaim = [...playthroughs].sort((a, b) => {
    const aIsChild = isTimelineBranchPlaythrough(a);
    const bIsChild = isTimelineBranchPlaythrough(b);
    if (aIsChild !== bIsChild) return aIsChild ? 1 : -1;
    return a.createdAt.localeCompare(b.createdAt);
  });

  for (const p of sortedForClaim) {
    const bId = p.branchId || p.id;
    if (!byBranchId.has(bId)) {
      byBranchId.set(bId, p);
    }
  }

  function resolveParentRecord(p: Playthrough): Playthrough | undefined {
    if (p.parentBranchId) {
      const parent = byBranchId.get(p.parentBranchId);
      if (parent && parent.id !== p.id) return parent;
    }
    if (p.rootPlaythroughId && p.rootPlaythroughId !== p.id) {
      const root = byId.get(p.rootPlaythroughId);
      if (root) return root;
    }
    return undefined;
  }

  function resolveRootRecord(p: Playthrough): Playthrough {
    if (p.rootPlaythroughId && byId.has(p.rootPlaythroughId)) {
      return byId.get(p.rootPlaythroughId)!;
    }
    let curr: Playthrough = p;
    const visited = new Set<string>([curr.id]);
    while (true) {
      const parent = resolveParentRecord(curr);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      curr = parent;
    }
    return curr;
  }

  const familyByRootId = new Map<string, Playthrough[]>();
  const rootByPlaythroughId = new Map<string, Playthrough>();
  const parentByPlaythroughId = new Map<string, Playthrough | undefined>();
  const childrenCountById = new Map<string, number>();

  for (const p of playthroughs) {
    const root = resolveRootRecord(p);
    const parent = resolveParentRecord(p);
    rootByPlaythroughId.set(p.id, root);
    parentByPlaythroughId.set(p.id, parent);
    if (parent) {
      childrenCountById.set(
        parent.id,
        (childrenCountById.get(parent.id) ?? 0) + 1,
      );
    }
    const list = familyByRootId.get(root.id) ?? [];
    list.push(p);
    familyByRootId.set(root.id, list);
  }

  // Sort each family: root first, then by createdFromTurn asc, then createdAt asc.
  for (const [rootId, members] of familyByRootId.entries()) {
    members.sort((a, b) => {
      if (a.id === rootId) return -1;
      if (b.id === rootId) return 1;
      const aTurn = a.createdFromTurn ?? 0;
      const bTurn = b.createdFromTurn ?? 0;
      if (aTurn !== bTurn) return aTurn - bTurn;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }

  return {
    byId,
    byBranchId,
    parentByPlaythroughId,
    rootByPlaythroughId,
    familyByRootId,
    childrenCountById,
  };
}

/**
 * Builds sorted structural hierarchy nodes for the Timeline Tree Graph from a family
 * of playthroughs.
 */
export function buildTimelineGraphNodes(
  playthroughs: readonly Playthrough[],
  options?: { activeId?: string | null; selectedId?: string | null },
): {
  graphItems: TimelineGraphNode<Playthrough>[];
  parentByChildId: Map<string, Playthrough>;
  childrenCountById: Map<string, number>;
} {
  const lineage = resolveTimelineLineage(playthroughs);
  const parentByChildId = new Map<string, Playthrough>();
  for (const [childId, parent] of lineage.parentByPlaythroughId.entries()) {
    if (parent) parentByChildId.set(childId, parent);
  }

  const sorted = [...playthroughs].sort((a, b) => {
    const aTurn = a.createdFromTurn ?? 0;
    const bTurn = b.createdFromTurn ?? 0;
    if (aTurn !== bTurn) return aTurn - bTurn;
    return a.createdAt.localeCompare(b.createdAt);
  });

  const graphItems: TimelineGraphNode<Playthrough>[] = sorted.map((p) => {
    const parent = parentByChildId.get(p.id);
    const edgeLabel =
      parent && p.createdFromTurn !== undefined
        ? `Forked at T${p.createdFromTurn}`
        : undefined;
    return {
      id: p.id,
      parentId: parent?.id ?? null,
      edgeLabel,
      isActive: p.id === options?.activeId,
      isSelected: p.id === options?.selectedId,
      data: p,
    };
  });

  return {
    graphItems,
    parentByChildId,
    childrenCountById: lineage.childrenCountById,
  };
}
