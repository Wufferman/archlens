import { changedFields, type CommitEntry } from './history';
import { ancestorsOf, indexById } from './rules';
import type { Connection, DiagramObject, LandscapeSnapshot, ModelObject } from './schemas';
import type { DiagramView } from './view';

export type ChangeKind = 'added' | 'changed' | 'removed';

/** A commit's changes as they show on one diagram. */
export interface DiagramChanges {
  /** Boxes on the diagram the commit added or changed. */
  objects: Map<string, 'added' | 'changed'>;
  /** Boxes with changes inside them (on a diagram further in): how many. */
  inside: Map<string, number>;
  /** Edges (by view edge id) that stand for a connection the commit added or changed. */
  edges: Map<string, 'added' | 'changed'>;
  /** Boxes the commit took away, where they were. */
  removed: { object: ModelObject; placement: DiagramObject }[];
  /** Connections it took away whose two ends are both still shown (as they are, or as removed). */
  removedConnections: Connection[];
}

const isRecordChange = (e: CommitEntry) =>
  !e.before || !e.after || changedFields(e).some((f) => f !== 'updatedAt');

/** What a commit did, drawn on the diagram as it is now. */
export function changesOnDiagram(
  view: DiagramView,
  snapshot: Pick<LandscapeSnapshot, 'objects'>,
  changes: readonly CommitEntry[],
): DiagramChanges {
  const placed = new Set(view.nodes.map((n) => n.object.id));
  // Removed boxes keep their place in the tree through the commit's own records.
  const index = indexById(snapshot.objects);
  const before = new Map(index);
  for (const e of changes)
    if (e.entity === 'objects' && e.before && !index.has(e.id))
      before.set(e.id, e.before as unknown as ModelObject);

  const objects: DiagramChanges['objects'] = new Map();
  const inside: DiagramChanges['inside'] = new Map();
  const removed: DiagramChanges['removed'] = [];
  const ghostPlacements = new Map(
    changes
      .filter(
        (e) => e.entity === 'diagramObjects' && e.before?.diagramId === view.diagram.id && !e.after,
      )
      .map((e) => [String(e.before!.objectId), e.before as unknown as DiagramObject]),
  );
  for (const e of changes) {
    if (e.entity !== 'objects' || !isRecordChange(e)) continue;
    if (e.before && !e.after && !index.has(e.id)) {
      const placement = ghostPlacements.get(e.id);
      if (placement) {
        removed.push({ object: e.before as unknown as ModelObject, placement });
        continue;
      }
    } else if (placed.has(e.id)) {
      objects.set(e.id, e.before ? 'changed' : 'added');
      continue;
    }
    const holder = ancestorsOf(e.id, before).find((a) => placed.has(a.id));
    if (holder) inside.set(holder.id, (inside.get(holder.id) ?? 0) + 1);
  }

  const edges: DiagramChanges['edges'] = new Map();
  const removedConnections: Connection[] = [];
  const shown = new Set([...placed, ...removed.map((r) => r.object.id)]);
  for (const e of changes) {
    if (e.entity !== 'connections' || !isRecordChange(e)) continue;
    const edge = view.edges.find((x) => x.connectionIds.includes(e.id));
    if (edge) {
      // A line standing for several connections is only new when all of them are.
      const added = !e.before && edge.connectionIds.length === 1;
      if (!added || !edges.has(edge.id)) edges.set(edge.id, added ? 'added' : 'changed');
    } else if (e.before && !e.after) {
      const c = e.before as unknown as Connection;
      if (shown.has(c.originId) && shown.has(c.targetId)) removedConnections.push(c);
    }
  }
  return { objects, inside, edges, removed, removedConnections };
}

/**
 * The diagrams a commit shows something on, the ones with most to see first. `changesOnDiagram` tells what; this
 * counts from the commit's records alone, so it is quick on a big landscape.
 */
export function diagramsChanged(
  snapshot: Pick<LandscapeSnapshot, 'objects' | 'diagrams' | 'diagramObjects'>,
  changes: readonly CommitEntry[],
): { diagramId: string; count: number }[] {
  const on = new Map<string, Set<string>>();
  const place = (objectId: string, diagramId: string) => {
    if (!on.has(objectId)) on.set(objectId, new Set());
    on.get(objectId)!.add(diagramId);
  };
  for (const p of snapshot.diagramObjects) place(p.objectId, p.diagramId);
  for (const e of changes)
    if (e.entity === 'diagramObjects' && e.before && !e.after)
      place(String(e.before.objectId), String(e.before.diagramId));
  const count = new Map<string, number>();
  const add = (d: string) => count.set(d, (count.get(d) ?? 0) + 1);
  for (const e of changes) {
    if (!isRecordChange(e)) continue;
    if (e.entity === 'objects') for (const d of on.get(e.id) ?? []) add(d);
    if (e.entity === 'connections') {
      const c = (e.after ?? e.before)!;
      const target = on.get(String(c.targetId));
      for (const d of on.get(String(c.originId)) ?? []) if (target?.has(d)) add(d);
    }
  }
  const exists = new Set(snapshot.diagrams.map((d) => d.id));
  return [...count]
    .filter(([d]) => exists.has(d))
    .map(([diagramId, n]) => ({ diagramId, count: n }))
    .sort((a, b) => b.count - a.count);
}
