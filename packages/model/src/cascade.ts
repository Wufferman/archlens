import { descendantsOf } from './rules';
import type { Flow, LandscapeSnapshot } from './schemas';

/** The set of records a delete operation removes or rewrites. Computed purely from a snapshot. */
export interface DeletionPlan {
  objectIds: string[];
  connectionIds: string[];
  diagramIds: string[];
  diagramObjectIds: string[];
  diagramConnectionIds: string[];
  flowIds: string[];
  /** Flows that survive but lose steps referencing deleted connections. */
  flowUpdates: Flow[];
}

export function emptyPlan(): DeletionPlan {
  return {
    objectIds: [],
    connectionIds: [],
    diagramIds: [],
    diagramObjectIds: [],
    diagramConnectionIds: [],
    flowIds: [],
    flowUpdates: [],
  };
}

function finishPlan(
  snapshot: LandscapeSnapshot,
  objectIds: Set<string>,
  connectionIds: Set<string>,
  diagramIds: Set<string>,
  extraPlacementIds: Set<string> = new Set(),
): DeletionPlan {
  const diagramObjectIds = snapshot.diagramObjects
    .filter(
      (p) =>
        objectIds.has(p.objectId) || diagramIds.has(p.diagramId) || extraPlacementIds.has(p.id),
    )
    .map((p) => p.id);
  const diagramConnectionIds = snapshot.diagramConnections
    .filter((dc) => connectionIds.has(dc.connectionId) || diagramIds.has(dc.diagramId))
    .map((dc) => dc.id);
  const flowIds: string[] = [];
  const flowUpdates: Flow[] = [];
  for (const flow of snapshot.flows) {
    if (diagramIds.has(flow.diagramId)) {
      flowIds.push(flow.id);
      continue;
    }
    const steps = flow.steps.filter((s) => !connectionIds.has(s.connectionId));
    if (steps.length !== flow.steps.length) flowUpdates.push({ ...flow, steps });
  }
  return {
    objectIds: [...objectIds],
    connectionIds: [...connectionIds],
    diagramIds: [...diagramIds],
    diagramObjectIds,
    diagramConnectionIds,
    flowIds,
    flowUpdates,
  };
}

/**
 * Deleting an object from the model deletes its descendants, every connection touching any of
 * them, every placement of them on any diagram, the diagrams they own (and everything on those
 * diagrams), and flow steps that used the deleted connections.
 */
export function planObjectDeletion(snapshot: LandscapeSnapshot, objectId: string): DeletionPlan {
  const root = snapshot.objects.find((o) => o.id === objectId);
  if (!root) return emptyPlan();
  const objectIds = new Set([
    root.id,
    ...descendantsOf(root.id, snapshot.objects).map((o) => o.id),
  ]);
  const connectionIds = new Set(
    snapshot.connections
      .filter((c) => objectIds.has(c.originId) || objectIds.has(c.targetId))
      .map((c) => c.id),
  );
  const diagramIds = new Set(
    snapshot.diagrams
      .filter((d) => d.scopeObjectId && objectIds.has(d.scopeObjectId))
      .map((d) => d.id),
  );
  return finishPlan(snapshot, objectIds, connectionIds, diagramIds);
}

export function planConnectionDeletion(
  snapshot: LandscapeSnapshot,
  connectionId: string,
): DeletionPlan {
  if (!snapshot.connections.some((c) => c.id === connectionId)) return emptyPlan();
  return finishPlan(snapshot, new Set(), new Set([connectionId]), new Set());
}

/** Order in which a plan's deletes are applied: references first, referenced records last. */
export const DELETION_ORDER = [
  'flows',
  'diagramConnections',
  'diagramObjects',
  'connections',
  'diagrams',
  'objects',
] as const;

export function planIsEmpty(plan: DeletionPlan): boolean {
  return (
    plan.objectIds.length +
      plan.connectionIds.length +
      plan.diagramIds.length +
      plan.diagramObjectIds.length +
      plan.diagramConnectionIds.length +
      plan.flowIds.length +
      plan.flowUpdates.length ===
    0
  );
}
