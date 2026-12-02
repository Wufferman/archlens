import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Position,
  useInternalNode,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from '@xyflow/react';
import type { ViewEdge } from '@archlens/model';

export type ConnectionEdgeData = {
  view: ViewEdge;
  dimmed: boolean;
  highlighted: boolean;
  stepNumber?: number;
};
export type ConnectionFlowEdge = Edge<ConnectionEdgeData, 'connection'>;

type Box = { x: number; y: number; w: number; h: number };
const box = (n: InternalNode): Box => ({
  x: n.internals.positionAbsolute.x,
  y: n.internals.positionAbsolute.y,
  w: n.measured.width ?? n.width ?? 0,
  h: n.measured.height ?? n.height ?? 0,
});

/** Point where the line from the centre of `a` to the centre of `b` leaves `a`'s rectangle. */
function borderPoint(a: Box, b: Box): { x: number; y: number; pos: Position } {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const dx = b.x + b.w / 2 - ax;
  const dy = b.y + b.h / 2 - ay;
  if (dx === 0 && dy === 0) return { x: ax, y: ay, pos: Position.Top };
  const sx = dx === 0 ? Infinity : a.w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : a.h / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  const pos =
    sx < sy ? (dx > 0 ? Position.Right : Position.Left) : dy > 0 ? Position.Bottom : Position.Top;
  return { x: ax + dx * s, y: ay + dy * s, pos };
}

/** Floating edge between node borders, with a readable label (background, no overlap with nodes). */
function ConnectionEdgeInner({
  id,
  source,
  target,
  data,
  selected,
  markerEnd,
  markerStart,
}: EdgeProps<ConnectionFlowEdge>) {
  const s = useInternalNode(source);
  const t = useInternalNode(target);
  if (!s || !t || !data) return null;
  const a = box(s);
  const b = box(t);
  const p1 = borderPoint(a, b);
  const p2 = borderPoint(b, a);
  const [path, lx, ly] = getBezierPath({
    sourceX: p1.x,
    sourceY: p1.y,
    sourcePosition: p1.pos,
    targetX: p2.x,
    targetY: p2.y,
    targetPosition: p2.pos,
    curvature: 0.15,
  });
  const lifted = data.view.kind === 'lifted';
  const stroke = data.highlighted
    ? 'var(--brand)'
    : selected
      ? 'color-mix(in oklab, var(--brand) 85%, white)'
      : 'var(--edge-color)';
  const width = data.highlighted ? 3 : selected ? 2.25 : 1.5;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        markerStart={markerStart}
        interactionWidth={18}
        style={{
          stroke,
          strokeWidth: width,
          strokeDasharray: lifted ? '6 5' : undefined,
          opacity: data.dimmed ? 0.18 : 1,
          transition: 'opacity 200ms, stroke 200ms',
        }}
      />
      {(data.view.label || data.view.technology || data.stepNumber) && (
        <EdgeLabelRenderer>
          <div
            className={`nodrag nopan absolute max-w-[180px] rounded-md border px-2 py-1 text-center text-[11px] leading-tight shadow-sm transition-opacity ${
              data.highlighted
                ? 'border-brand-400 bg-brand-50 text-brand-900 dark:bg-brand-950 dark:text-brand-100'
                : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            } ${lifted ? 'border-dashed' : ''}`}
            style={{
              transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`,
              opacity: data.dimmed ? 0.25 : 1,
              pointerEvents: 'all',
            }}
            data-testid={`edge-label-${data.view.label}`}
          >
            {data.stepNumber !== undefined && (
              <span className="mr-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white">
                {data.stepNumber}
              </span>
            )}
            <span className="font-medium">{data.view.label || (lifted ? 'implied' : '')}</span>
            {data.view.technology && (
              <div className="text-[10px] text-slate-400">[{data.view.technology}]</div>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const ConnectionEdge = memo(ConnectionEdgeInner);
