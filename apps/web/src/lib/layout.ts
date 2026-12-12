import { descendantsOf, type DiagramView, type ModelObject } from '@archlens/model';

/** One box to lay out. `inside`: it belongs in the diagram's scope frame. */
export interface LayoutNode {
  id: string;
  w: number;
  h: number;
  inside: boolean;
}

export interface LayoutEdge {
  id: string;
  from: string;
  to: string;
}

const SCOPE = '__scope';
/** Room around the scope's boxes for its frame and title (the canvas draws it 40px out). */
const SCOPE_PADDING = '[top=70,left=60,bottom=60,right=60]';

/**
 * Layered left-to-right layout with elkjs (loaded on demand: it is large). On a system or app
 * diagram the parts inside the scope are laid out together inside a frame, and what they talk to
 * outside goes around it, so the frame holds only its own parts. Returns top-left positions per node id.
 */
export async function layoutGraph(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
): Promise<Map<string, { x: number; y: number }>> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const elk = new ELK();
  const box = (n: LayoutNode) => ({ id: n.id, width: n.w, height: n.h });
  const inside = nodes.filter((n) => n.inside);
  const scoped = inside.length > 0 && inside.length < nodes.length;
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.spacing.nodeNode': '70',
      'elk.layered.spacing.nodeNodeBetweenLayers': '130',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.edgeRouting': 'POLYLINE',
    },
    children: scoped
      ? [
          ...nodes.filter((n) => !n.inside).map(box),
          {
            id: SCOPE,
            layoutOptions: { 'elk.padding': SCOPE_PADDING },
            children: inside.map(box),
          },
        ]
      : nodes.map(box),
    edges: edges.map((e) => ({
      id: e.id,
      sources: [e.from],
      targets: [e.to],
    })),
  };
  const res = await elk.layout(graph);
  const out = new Map<string, { x: number; y: number }>();
  for (const c of res.children ?? []) {
    if (c.id === SCOPE) {
      for (const k of c.children ?? [])
        out.set(k.id, {
          x: Math.round((c.x ?? 0) + (k.x ?? 0)),
          y: Math.round((c.y ?? 0) + (k.y ?? 0)),
        });
    } else {
      out.set(c.id, { x: Math.round(c.x ?? 0), y: Math.round(c.y ?? 0) });
    }
  }
  return out;
}

/** Positions for every placement on a diagram (what the toolbar's Layout button does). */
export async function autoLayout(
  view: DiagramView,
  objects: readonly ModelObject[],
): Promise<{ id: string; x: number; y: number }[]> {
  const inner = view.scope
    ? new Set(descendantsOf(view.scope.id, objects).map((o) => o.id))
    : new Set<string>();
  const positions = await layoutGraph(
    view.nodes.map((n) => ({
      id: n.object.id,
      w: n.placement.w,
      h: n.placement.h,
      inside: inner.has(n.object.id),
    })),
    view.edges.map((e) => ({ id: e.id, from: e.originId, to: e.targetId })),
  );
  return view.nodes.flatMap((n) => {
    const p = positions.get(n.object.id);
    return p ? [{ id: n.placement.id, ...p }] : [];
  });
}
