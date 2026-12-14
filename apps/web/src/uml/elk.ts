import { useEffect, useState } from 'react';

export interface GraphNode {
  id: string;
  w: number;
  h: number;
  /** Nested nodes (a frame or a host): laid out inside this one. */
  children?: GraphNode[];
  /** Room around the children, e.g. for a title: [top, left, bottom, right]. */
  padding?: [number, number, number, number];
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  /** Size of the edge's label: ELK makes room for it so it never sits on a box. */
  label?: { w: number; h: number };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GraphLayout {
  width: number;
  height: number;
  /** Absolute boxes for every node, nested ones included. */
  nodes: Map<string, Box>;
  /** Absolute polyline for every edge. */
  edges: Map<string, { x: number; y: number }[]>;
  /** Where ELK put each edge's label (top-left corner and size). */
  labels: Map<string, Box>;
}

interface ElkNode {
  id: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  layoutOptions?: Record<string, string>;
  children?: ElkNode[];
  edges?: {
    id: string;
    sources: string[];
    targets: string[];
    labels?: { id: string; text?: string; width: number; height: number; x?: number; y?: number }[];
    sections?: {
      startPoint: { x: number; y: number };
      endPoint: { x: number; y: number };
      bendPoints?: { x: number; y: number }[];
    }[];
  }[];
}

const pad = ([t, l, b, r]: [number, number, number, number]) =>
  `[top=${t},left=${l},bottom=${b},right=${r}]`;

/**
 * Layered layout of a nested graph with elkjs (loaded on demand). Coordinates come back absolute
 * (ELK's ROOT coordinate mode), so nested boxes and edges between levels need no offsetting.
 */
export async function layoutNested(
  nodes: GraphNode[],
  edges: GraphEdge[],
  direction: 'RIGHT' | 'DOWN' = 'RIGHT',
): Promise<GraphLayout> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const elk = new ELK();
  const toElk = (n: GraphNode): ElkNode =>
    n.children?.length
      ? {
          id: n.id,
          layoutOptions: {
            'elk.padding': pad(n.padding ?? [40, 20, 20, 20]),
            'elk.nodeSize.constraints': 'MINIMUM_SIZE',
            'elk.nodeSize.minimum': `(${n.w},${n.h})`,
          },
          children: n.children.map(toElk),
        }
      : { id: n.id, width: n.w, height: n.h };
  const graph: ElkNode = {
    id: '__root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.spacing.nodeNode': '44',
      'elk.layered.spacing.nodeNodeBetweenLayers': '90',
      'elk.spacing.edgeNode': '24',
      'elk.spacing.edgeLabel': '4',
      'elk.layered.edgeLabels.sideSelection': 'ALWAYS_UP',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.padding': '[top=28,left=28,bottom=28,right=28]',
      'elk.json.edgeCoords': 'ROOT',
      'elk.json.shapeCoords': 'ROOT',
    },
    children: nodes.map(toElk),
    edges: edges.map((e) => ({
      id: e.id,
      sources: [e.from],
      targets: [e.to],
      ...(e.label
        ? {
            labels: [
              {
                id: `${e.id}#label`,
                // ELK ignores labels without text; the text itself is drawn by us.
                text: 'label',
                width: e.label.w,
                height: e.label.h,
                layoutOptions: { 'elk.edgeLabels.placement': 'CENTER' },
              },
            ],
          }
        : {}),
    })),
  };
  const res = (await elk.layout(graph as never)) as unknown as ElkNode;
  const out: GraphLayout = {
    width: Math.ceil(res.width ?? 0),
    height: Math.ceil(res.height ?? 0),
    nodes: new Map(),
    edges: new Map(),
    labels: new Map(),
  };
  const walk = (n: ElkNode) => {
    if (n.id !== '__root') {
      out.nodes.set(n.id, { x: n.x ?? 0, y: n.y ?? 0, w: n.width ?? 0, h: n.height ?? 0 });
    }
    for (const c of n.children ?? []) walk(c);
    for (const e of n.edges ?? []) {
      const s = e.sections?.[0];
      if (s) out.edges.set(e.id, [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]);
      const l = e.labels?.[0];
      if (l) out.labels.set(e.id, { x: l.x ?? 0, y: l.y ?? 0, w: l.width, h: l.height });
    }
  };
  walk(res);
  return out;
}

/** Run an async layout whenever `key` changes; null while it is being computed. */
export function useAsyncLayout<T>(key: string, run: () => Promise<T>): T | null {
  const [state, setState] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    let alive = true;
    run().then(
      (value) => alive && setState({ key, value }),
      () => alive && setState(null),
    );
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state?.key === key ? state.value : null;
}
