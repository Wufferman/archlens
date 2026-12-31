import { memo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Position,
  useInternalNode,
  useStore as useFlowStore,
  useStoreApi,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from '@xyflow/react';
import type { ViewEdge } from '@archlens/model';
import { useStore } from '../store';
import { setConnectionBend } from '../actions';
import type { BundleJoints } from '../lib/bundles';

export type ConnectionEdgeData = {
  view: ViewEdge;
  dimmed: boolean;
  highlighted: boolean;
  stepNumber?: number;
  /** Side-by-side position among the lines between the same two boxes (0: the only one). */
  lane?: number;
  diagramId?: string;
  /** The line can be dragged into a new shape (direct connections, when editing is allowed). */
  editable?: boolean;
  /** The connection is selected in the app. */
  active?: boolean;
  /** The line belongs to the box that is selected or under the pointer: drawn stronger. */
  focused?: boolean;
  /** Where the line joins the trunk it shares with lines going the same way (see bundles.ts). */
  joints?: BundleJoints;
  /** What the commit being shown did to it. */
  change?: 'added' | 'changed' | 'removed';
  /** It breaks an architecture rule. */
  broken?: boolean;
};
export type ConnectionFlowEdge = Edge<ConnectionEdgeData, 'connection'>;

/** Distance between lines that connect the same two boxes. */
const LANE_GAP = 46;
/** A drag that ends this close to the straight line straightens it. */
const SNAP = 10;
/**
 * Below this zoom a label's text is too small to read, so labels are left out (they only cover
 * other lines), except on lines that are selected, focused or part of a playing flow.
 */
const LABEL_MIN_ZOOM = 0.45;

/** The line's colour when it is marked; its arrowhead takes the same one (see Canvas). */
export const CHANGE_COLORS = { added: '#10b981', changed: '#f59e0b', removed: '#f43f5e' };
export const BROKEN_COLOR = '#e11d48';

type Pt = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
const box = (n: InternalNode): Box => ({
  x: n.internals.positionAbsolute.x,
  y: n.internals.positionAbsolute.y,
  w: n.measured.width ?? n.width ?? 0,
  h: n.measured.height ?? n.height ?? 0,
});
const centre = (a: Box): Pt => ({ x: a.x + a.w / 2, y: a.y + a.h / 2 });

/** Point where the line from the centre of `a` towards `p` leaves `a`'s rectangle. */
function borderPoint(a: Box, p: Pt): Pt & { pos: Position } {
  const { x: ax, y: ay } = centre(a);
  const dx = p.x - ax;
  const dy = p.y - ay;
  if (dx === 0 && dy === 0) return { x: ax, y: ay, pos: Position.Top };
  const sx = dx === 0 ? Infinity : a.w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : a.h / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  const pos =
    sx < sy ? (dx > 0 ? Position.Right : Position.Left) : dy > 0 ? Position.Bottom : Position.Top;
  return { x: ax + dx * s, y: ay + dy * s, pos };
}

/**
 * The line's shape: the default gentle curve between the box borders, or, when it is bent (by
 * the user, or to keep it apart from other lines between the same boxes), a curve through
 * `mid + offset`, which is where the label sits.
 */
function geometry(a: Box, b: Box, offset: Pt | null, joints?: BundleJoints, lane = 0) {
  const ca = centre(a);
  const cb = centre(b);
  const mid = { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 };
  if (!offset && joints && (joints.start || joints.end)) return bundled(a, b, joints, mid, lane);
  if (!offset) {
    const p1 = borderPoint(a, cb);
    const p2 = borderPoint(b, ca);
    const [path, x, y] = getBezierPath({
      sourceX: p1.x,
      sourceY: p1.y,
      sourcePosition: p1.pos,
      targetX: p2.x,
      targetY: p2.y,
      targetPosition: p2.pos,
      curvature: 0.15,
    });
    return { path, label: { x, y }, mid };
  }
  const through = { x: mid.x + offset.x, y: mid.y + offset.y };
  const p1 = borderPoint(a, through);
  const p2 = borderPoint(b, through);
  // Quadratic curve whose halfway point is `through`.
  const c = { x: 2 * through.x - (p1.x + p2.x) / 2, y: 2 * through.y - (p1.y + p2.y) / 2 };
  return { path: `M ${p1.x},${p1.y} Q ${c.x},${c.y} ${p2.x},${p2.y}`, label: through, mid };
}

const unit = (p: Pt, q: Pt): Pt => {
  const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  return { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
};

/**
 * A line that shares a trunk at one or both ends: straight along each trunk, and a smooth curve
 * in between that leaves and enters the trunks in their own direction. The label sits halfway
 * along the curve, the part that is the line's own.
 */
function bundled(a: Box, b: Box, j: BundleJoints, mid: Pt, lane: number) {
  const p1 = borderPoint(a, j.start ?? j.end ?? centre(b));
  const p2 = borderPoint(b, j.end ?? j.start ?? centre(a));
  const s = j.start ?? p1;
  const e = j.end ?? p2;
  const k = Math.hypot(e.x - s.x, e.y - s.y) * 0.35;
  const ds = j.start ? unit(p1, s) : unit(s, e);
  const de = j.end ? unit(e, p2) : unit(s, e);
  // Lines between the same two boxes share the trunks and part in the middle, each in its lane.
  const across = unit(centre(a), centre(b));
  // Close boxes get a narrower parting, so the curve never loops back on itself.
  const push = lane * Math.min(LANE_GAP * (4 / 3), k * 0.8);
  const c1 = { x: s.x + ds.x * k - across.y * push, y: s.y + ds.y * k + across.x * push };
  const c2 = { x: e.x - de.x * k - across.y * push, y: e.y - de.y * k + across.x * push };
  const path =
    `M ${p1.x},${p1.y}` +
    (j.start ? ` L ${s.x},${s.y}` : '') +
    ` C ${c1.x},${c1.y} ${c2.x},${c2.y} ${e.x},${e.y}` +
    (j.end ? ` L ${p2.x},${p2.y}` : '');
  const label = {
    x: (s.x + 3 * c1.x + 3 * c2.x + e.x) / 8,
    y: (s.y + 3 * c1.y + 3 * c2.y + e.y) / 8,
  };
  return { path, label, mid };
}

/** Offset that puts a line in its lane, across the direction from `a` to `b`. */
function laneOffset(a: Box, b: Box, lane: number): Pt | null {
  if (!lane) return null;
  const ca = centre(a);
  const cb = centre(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: (-dy / len) * lane * LANE_GAP, y: (dx / len) * lane * LANE_GAP };
}

/** Floating edge between node borders, with a readable label; drag its middle to reshape it. */
function ConnectionEdgeInner({
  id,
  source,
  target,
  data,
  selected: flowSelected,
  markerEnd,
  markerStart,
}: EdgeProps<ConnectionFlowEdge>) {
  const s = useInternalNode(source);
  const t = useInternalNode(target);
  const zoom = useFlowStore((st) => st.transform[2]);
  const flow = useStoreApi();
  const [dragged, setDragged] = useState<Pt | null>(null);
  const drag = useRef<{ x: number; y: number; from: Pt; moved: boolean } | null>(null);
  if (!s || !t || !data) return null;
  const a = box(s);
  const b = box(t);
  // A line on a trunk takes its lane in the middle of the curve instead (see `bundled`).
  const offset =
    dragged ?? data.view.bend ?? (data.joints ? null : laneOffset(a, b, data.lane ?? 0));
  const { path, label, mid } = geometry(a, b, offset, data.joints, data.lane ?? 0);
  const selected = flowSelected || !!data.active;
  const emphasised = selected || !!data.focused;
  const lifted = data.view.kind === 'lifted';
  const editable = !!data.editable && !!data.diagramId;

  const grip = editable
    ? {
        onPointerDown: (ev: ReactPointerEvent<HTMLElement>) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          ev.currentTarget.setPointerCapture(ev.pointerId);
          drag.current = {
            x: ev.clientX,
            y: ev.clientY,
            from: { x: label.x - mid.x, y: label.y - mid.y },
            moved: false,
          };
        },
        onPointerMove: (ev: ReactPointerEvent<HTMLElement>) => {
          const d = drag.current;
          if (!d) return;
          const dx = (ev.clientX - d.x) / zoom;
          const dy = (ev.clientY - d.y) / zoom;
          if (!d.moved && Math.hypot(dx, dy) * zoom < 4) return;
          d.moved = true;
          setDragged({ x: d.from.x + dx, y: d.from.y + dy });
        },
        onPointerUp: (ev: ReactPointerEvent<HTMLElement>) => {
          const d = drag.current;
          drag.current = null;
          if (!d) return;
          // Select the connection the way clicking its line does, so React Flow agrees.
          const select = () => {
            flow.getState().resetSelectedElements();
            useStore.setState({ selection: { kind: 'connection', id } });
          };
          if (!d.moved) return select();
          let x = d.from.x + (ev.clientX - d.x) / zoom;
          let y = d.from.y + (ev.clientY - d.y) / zoom;
          if (Math.hypot(x, y) < SNAP) x = y = 0;
          select();
          void setConnectionBend(data.diagramId!, id, x, y).finally(() => setDragged(null));
        },
        // The click that ends a press or drag would reach the canvas behind and clear the
        // selection just made.
        onClick: (ev: React.MouseEvent<HTMLElement>) => ev.stopPropagation(),
        onPointerCancel: () => {
          drag.current = null;
          setDragged(null);
        },
        onDoubleClick: (ev: ReactPointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
          // Back to the automatic shape.
          ev.stopPropagation();
          if (data.view.bend) void setConnectionBend(data.diagramId!, id, 0, 0);
        },
      }
    : {};

  const marked = data.change ? CHANGE_COLORS[data.change] : data.broken ? BROKEN_COLOR : null;
  const stroke = data.highlighted
    ? 'var(--brand)'
    : marked && !selected
      ? marked
      : emphasised
        ? 'color-mix(in oklab, var(--brand) 85%, white)'
        : 'var(--edge-color)';
  const width = data.highlighted ? 3 : emphasised || marked ? 2.25 : 1.5;
  const readable =
    zoom >= LABEL_MIN_ZOOM ||
    emphasised ||
    data.highlighted ||
    data.stepNumber !== undefined ||
    !!dragged;
  const hasLabel = readable && !!(data.view.label || data.view.technology || data.stepNumber);
  // A line without a label gets a grip in its middle while it is selected.
  const hasGrip = editable && !hasLabel && (selected || !!dragged);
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
          strokeDasharray: data.change === 'removed' ? '3 5' : lifted ? '6 5' : undefined,
          opacity: data.dimmed ? 0.18 : 1,
          transition: dragged ? undefined : 'opacity 200ms, stroke 200ms',
        }}
      />
      {/* Left out when empty: the renderer looks itself up in the page for every line on every move. */}
      {(hasLabel || hasGrip) && (
        <EdgeLabelRenderer>
          {hasLabel && (
            <div
              className={`nodrag nopan absolute max-w-[180px] touch-none rounded-md border px-2 py-1 text-center text-[11px] leading-tight shadow-sm transition-opacity select-none ${
                data.highlighted
                  ? 'border-brand-400 bg-brand-50 text-brand-900 dark:bg-brand-950 dark:text-brand-100'
                  : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
              } ${lifted ? 'border-dashed' : ''} ${editable ? 'cursor-move' : ''}`}
              style={{
                transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)`,
                opacity: data.dimmed ? 0.25 : 1,
                pointerEvents: 'all',
                // The selected or focused line's label stays on top of labels it overlaps.
                zIndex: emphasised || dragged ? 1 : undefined,
              }}
              title={editable ? 'Drag to move the line, double-click to reset it' : undefined}
              data-testid={`edge-label-${data.view.label}`}
              data-open={emphasised || undefined}
              {...grip}
            >
              {data.stepNumber !== undefined && (
                <span className="mr-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white">
                  {data.stepNumber}
                </span>
              )}
              <span className="font-medium">{data.view.label || (lifted ? 'implied' : '')}</span>
              {data.view.technology && (
                <div className="detail text-[10px] text-slate-400">[{data.view.technology}]</div>
              )}
            </div>
          )}
          {hasGrip && (
            <div
              className="nodrag nopan absolute h-[calc(14px/var(--zoom,1))] w-[calc(14px/var(--zoom,1))] cursor-move touch-none rounded-full border-2 border-white bg-brand-500 shadow pointer-coarse:h-[calc(22px/var(--zoom,1))] pointer-coarse:w-[calc(22px/var(--zoom,1))]"
              style={{
                transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)`,
                pointerEvents: 'all',
              }}
              title="Drag to move the line, double-click to reset it"
              data-testid={`edge-grip-${id}`}
              {...grip}
            />
          )}
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const ConnectionEdge = memo(ConnectionEdgeInner);
