import { ancestorsOf, descendantsOf, indexById, type ObjectIndex } from './rules';
import type {
  Connection,
  ConnectionDirection,
  Diagram,
  DiagramObject,
  LandscapeSnapshot,
  ModelObject,
} from './schemas';

export interface ViewNode {
  placement: DiagramObject;
  object: ModelObject;
}

export interface ViewEdge {
  /** Stable React key: the connection id for direct edges, `lifted:<a>-><b>` for lifted ones. */
  id: string;
  kind: 'direct' | 'lifted';
  originId: string;
  targetId: string;
  /** The model connection for direct edges. */
  connection?: Connection;
  /**
   * Every model connection this edge represents: the direct connection itself plus any
   * lower-level connections implied by it.
   */
  connectionIds: string[];
  label: string;
  technology: string;
  direction: ConnectionDirection;
  /** Where the user dragged a direct edge's line on this diagram (absent: drawn automatically). */
  bend?: { x: number; y: number };
}

export interface DiagramView {
  diagram: Diagram;
  scope: ModelObject | null;
  nodes: ViewNode[];
  edges: ViewEdge[];
}

/**
 * Find the object that represents `objectId` on a diagram: the object itself if it is placed,
 * otherwise its nearest placed ancestor. Returns null when neither is on the diagram.
 */
export function representativeOn(
  objectId: string,
  placed: ReadonlySet<string>,
  index: ObjectIndex,
): string | null {
  if (placed.has(objectId)) return objectId;
  for (const a of ancestorsOf(objectId, index)) if (placed.has(a.id)) return a.id;
  return null;
}

function summarise(connections: Connection[]): { label: string; technology: string } {
  if (connections.length === 1) {
    return { label: connections[0]!.description, technology: connections[0]!.technology };
  }
  const descriptions = [...new Set(connections.map((c) => c.description).filter(Boolean))];
  const techs = [...new Set(connections.map((c) => c.technology).filter(Boolean))];
  return {
    label: descriptions.length === 1 ? descriptions[0]! : `${connections.length} connections`,
    technology: techs.join(', '),
  };
}

/**
 * Connection lifting — the core "zoomable map" rule.
 *
 * Given the objects placed on a diagram, every model connection is drawn
 *  - as a **direct** edge when both of its ends are placed on the diagram, unless the diagram
 *    hides it, or
 *  - as part of a **lifted** (implied) edge between the nearest placed ancestors of its ends,
 *    when at least one end is only represented by an ancestor (e.g. App in System A → App in
 *    System B is shown as System A → System B on the Context diagram).
 *
 * Lifted edges are aggregated per (origin, target) pair. If a direct connection already links the
 * same pair in the same direction, the lifted connections are folded into it instead of drawing a
 * second line. Connections whose ends collapse onto the same object are not drawn.
 */
export function liftConnections(
  placedObjectIds: ReadonlySet<string>,
  connections: readonly Connection[],
  objects: readonly ModelObject[] | ObjectIndex,
  hiddenConnectionIds: ReadonlySet<string> = new Set(),
): ViewEdge[] {
  const index = objects instanceof Map ? objects : indexById(objects);
  const direct = new Map<string, ViewEdge>();
  const lifted = new Map<string, { originId: string; targetId: string; conns: Connection[] }>();

  for (const c of connections) {
    const o = representativeOn(c.originId, placedObjectIds, index);
    const t = representativeOn(c.targetId, placedObjectIds, index);
    if (!o || !t || o === t) continue;
    if (o === c.originId && t === c.targetId) {
      if (hiddenConnectionIds.has(c.id)) continue;
      direct.set(c.id, {
        id: c.id,
        kind: 'direct',
        originId: o,
        targetId: t,
        connection: c,
        connectionIds: [c.id],
        label: c.description,
        technology: c.technology,
        direction: c.direction,
      });
      continue;
    }
    const key = `${o}->${t}`;
    const entry = lifted.get(key) ?? { originId: o, targetId: t, conns: [] };
    entry.conns.push(c);
    lifted.set(key, entry);
  }

  const directByPair = new Map<string, ViewEdge>();
  for (const e of direct.values()) {
    const key = `${e.originId}->${e.targetId}`;
    if (!directByPair.has(key)) directByPair.set(key, e);
  }

  const edges: ViewEdge[] = [...direct.values()];
  for (const [key, entry] of lifted) {
    const existing = directByPair.get(key);
    if (existing) {
      existing.connectionIds.push(...entry.conns.map((c) => c.id));
      continue;
    }
    const { label, technology } = summarise(entry.conns);
    edges.push({
      id: `lifted:${key}`,
      kind: 'lifted',
      originId: entry.originId,
      targetId: entry.targetId,
      connectionIds: entry.conns.map((c) => c.id),
      label,
      technology,
      direction: entry.conns.every((c) => c.direction === 'bidirectional')
        ? 'bidirectional'
        : 'outgoing',
    });
  }
  return edges;
}

/** Compute everything needed to render one diagram from a landscape snapshot. */
export function computeDiagramView(
  snapshot: LandscapeSnapshot,
  diagramId: string,
): DiagramView | null {
  const diagram = snapshot.diagrams.find((d) => d.id === diagramId);
  if (!diagram) return null;
  const index = indexById(snapshot.objects);
  const nodes: ViewNode[] = [];
  for (const p of snapshot.diagramObjects) {
    if (p.diagramId !== diagramId) continue;
    const object = index.get(p.objectId);
    if (object) nodes.push({ placement: p, object });
  }
  const placed = new Set(nodes.map((n) => n.object.id));
  const hidden = new Set(
    snapshot.diagramConnections
      .filter((dc) => dc.diagramId === diagramId && dc.hidden)
      .map((dc) => dc.connectionId),
  );
  const edges = liftConnections(placed, snapshot.connections, index, hidden);
  const bends = new Map(
    snapshot.diagramConnections
      .filter((dc) => dc.diagramId === diagramId && (dc.bendX || dc.bendY))
      .map((dc) => [dc.connectionId, { x: dc.bendX, y: dc.bendY }]),
  );
  for (const e of edges) {
    const bend = e.kind === 'direct' ? bends.get(e.id) : undefined;
    if (bend) e.bend = bend;
  }
  const scope = diagram.scopeObjectId ? (index.get(diagram.scopeObjectId) ?? null) : null;
  return { diagram, scope, nodes, edges };
}

/**
 * On a diagram zoomed into a system or app, the lines between two boxes outside it: they show
 * how its neighbours talk to each other, not to it. Empty on a diagram without a scope.
 */
export function outsideEdgeIds(view: DiagramView, objects: readonly ModelObject[]): Set<string> {
  if (!view.scope) return new Set();
  const inside = new Set([
    view.scope.id,
    ...descendantsOf(view.scope.id, objects).map((o) => o.id),
  ]);
  return new Set(
    view.edges.filter((e) => !inside.has(e.originId) && !inside.has(e.targetId)).map((e) => e.id),
  );
}

/** The edge on a view that carries `connectionId` (directly or lifted), if any. */
export function edgeForConnection(view: DiagramView, connectionId: string): ViewEdge | undefined {
  return (
    view.edges.find((e) => e.kind === 'direct' && e.connection?.id === connectionId) ??
    view.edges.find((e) => e.connectionIds.includes(connectionId))
  );
}

/** All diagrams an object is placed on. */
export function diagramsContaining(
  objectId: string,
  snapshot: Pick<LandscapeSnapshot, 'diagrams' | 'diagramObjects'>,
): Diagram[] {
  const ids = new Set(
    snapshot.diagramObjects.filter((p) => p.objectId === objectId).map((p) => p.diagramId),
  );
  return snapshot.diagrams.filter((d) => ids.has(d.id));
}
