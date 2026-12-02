import type { DiagramView } from '@archlens/model';

/** Layered left-to-right auto-layout with elkjs (loaded on demand: it is large). */
export async function autoLayout(
  view: DiagramView,
): Promise<{ id: string; x: number; y: number }[]> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const elk = new ELK();
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.spacing.nodeNode': '70',
      'elk.layered.spacing.nodeNodeBetweenLayers': '130',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.edgeRouting': 'POLYLINE',
    },
    children: view.nodes.map((n) => ({
      id: n.object.id,
      width: n.placement.w,
      height: n.placement.h,
    })),
    edges: view.edges.map((e) => ({ id: e.id, sources: [e.originId], targets: [e.targetId] })),
  };
  const res = await elk.layout(graph);
  const byObject = new Map(view.nodes.map((n) => [n.object.id, n.placement.id]));
  return (res.children ?? []).map((c) => ({
    id: byObject.get(c.id)!,
    x: Math.round(c.x ?? 0),
    y: Math.round(c.y ?? 0),
  }));
}
