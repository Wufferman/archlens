/**
 * Edge bundling for the canvas. Lines that arrive at the same box from roughly the same direction
 * (or leave it towards roughly the same direction) share one short trunk next to that box and
 * fan out further away. Each line is still drawn whole, so it can be followed, hovered and
 * selected on its own; only the stretch next to the busy box is shared.
 *
 * Only lines of the same kind (direct or lifted) leaving the same side of a box share a trunk,
 * so a trunk is all solid or all dashed. Arriving and leaving lines can share one: each keeps
 * its own arrowhead, and the two lines of a pair (one each way) share their trunks and only
 * split in the middle, where their labels are.
 */

export type Pt = { x: number; y: number };
export type BundleBox = { x: number; y: number; w: number; h: number };
export type BundleEdge = {
  id: string;
  from: string;
  to: string;
  /** Lines of different kinds never share a trunk (e.g. 'direct' and 'lifted'). */
  kind: string;
};
/** Where a line joins its trunks: next to its origin (`start`) and/or its target (`end`). */
export type BundleJoints = { start?: Pt; end?: Pt };

/** Lines whose directions differ by less than this (radians) can share a trunk. */
const MAX_SPREAD = (60 * Math.PI) / 180;
/** Length of a trunk beyond the box's border, at most. */
const TRUNK = 130;
/** A trunk takes at most this share of the free distance between two boxes. */
const TRUNK_SHARE = 0.4;
/** Shorter than this, a trunk isn't worth it. */
const MIN_TRUNK = 26;

const centre = (b: BundleBox): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Distance from the centre of `b` to its border along the unit direction `(ux, uy)`. */
function toBorder(b: BundleBox, ux: number, uy: number): number {
  const sx = ux === 0 ? Infinity : b.w / 2 / Math.abs(ux);
  const sy = uy === 0 ? Infinity : b.h / 2 / Math.abs(uy);
  return Math.min(sx, sy);
}

/** The side of `b` a line from its centre along `(ux, uy)` crosses. */
function sideOf(b: BundleBox, ux: number, uy: number): string {
  const sx = ux === 0 ? Infinity : b.w / 2 / Math.abs(ux);
  const sy = uy === 0 ? Infinity : b.h / 2 / Math.abs(uy);
  return sx < sy ? (ux > 0 ? 'right' : 'left') : uy > 0 ? 'bottom' : 'top';
}

const inside = (p: Pt, b: BundleBox, pad = 6) =>
  p.x > b.x - pad && p.x < b.x + b.w + pad && p.y > b.y - pad && p.y < b.y + b.h + pad;

type End = { edge: BundleEdge; angle: number; free: number; role: 'start' | 'end' };

/**
 * Joint points for every line that shares a trunk. Lines that don't share one are left out.
 * `edges` should hold only lines drawn with the default shape (not bent, not in a lane).
 */
export function bundleEdges(
  boxes: ReadonlyMap<string, BundleBox>,
  edges: readonly BundleEdge[],
): Map<string, BundleJoints> {
  // Per box, side and kind: the ends of the lines there, with the direction they go.
  const groups = new Map<string, { at: string; ends: End[] }>();
  for (const e of edges) {
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    if (!a || !b || e.from === e.to) continue;
    const ca = centre(a);
    const cb = centre(b);
    const dx = cb.x - ca.x;
    const dy = cb.y - ca.y;
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    const ux = dx / len;
    const uy = dy / len;
    // Room between the two borders along the line.
    const free = len - toBorder(a, ux, uy) - toBorder(b, -ux, -uy);
    const add = (at: string, role: 'start' | 'end', angle: number) => {
      const box = role === 'start' ? a : b;
      const side = sideOf(box, Math.cos(angle), Math.sin(angle));
      // Only lines leaving the same side of the box share a trunk.
      const key = `${at}|${e.kind}|${side}`;
      const g = groups.get(key) ?? { at, ends: [] };
      g.ends.push({ edge: e, angle, free, role });
      groups.set(key, g);
    };
    add(e.from, 'start', Math.atan2(dy, dx));
    add(e.to, 'end', Math.atan2(-dy, -dx));
  }

  const joints = new Map<string, BundleJoints>();
  const others = [...boxes.entries()];
  for (const { at, ends } of groups.values()) {
    if (ends.length < 2) continue;
    const b = boxes.get(at)!;
    for (const cluster of clusters(ends)) {
      if (cluster.length < 2) continue;
      // The trunk points along the cluster's mean direction.
      let sx = 0;
      let sy = 0;
      for (const c of cluster) {
        sx += Math.cos(c.angle);
        sy += Math.sin(c.angle);
      }
      const m = Math.hypot(sx, sy) || 1;
      const ux = sx / m;
      const uy = sy / m;
      const length = Math.min(TRUNK, ...cluster.map((c) => c.free * TRUNK_SHARE));
      if (length < MIN_TRUNK) continue;
      const c0 = centre(b);
      const r = toBorder(b, ux, uy) + length;
      const joint = { x: c0.x + ux * r, y: c0.y + uy * r };
      // A trunk never runs into another box.
      if (others.some(([id, o]) => id !== at && inside(joint, o))) continue;
      for (const c of cluster) {
        const j = joints.get(c.edge.id) ?? {};
        j[c.role] = joint;
        joints.set(c.edge.id, j);
      }
    }
  }
  return joints;
}

/** Ends sorted by direction and cut wherever the next one would make a group too wide. */
function clusters(ends: End[]): End[][] {
  const sorted = [...ends].sort((p, q) => p.angle - q.angle);
  // Start after the widest gap, so a group never straddles the -π/π seam needlessly.
  let cut = 0;
  let widest = -1;
  for (let i = 0; i < sorted.length; i++) {
    const next = sorted[(i + 1) % sorted.length]!;
    let gap = next.angle - sorted[i]!.angle;
    // Only the step from the last back round to the first wraps (equal angles are a gap of 0).
    if (i === sorted.length - 1) gap += 2 * Math.PI;
    if (gap > widest) {
      widest = gap;
      cut = (i + 1) % sorted.length;
    }
  }
  const ring = [...sorted.slice(cut), ...sorted.slice(0, cut)];
  const out: End[][] = [];
  let current: End[] = [];
  let first = 0;
  for (const e of ring) {
    let spread = e.angle - first;
    if (spread < 0) spread += 2 * Math.PI;
    if (current.length && spread > MAX_SPREAD) {
      out.push(current);
      current = [];
    }
    if (!current.length) first = e.angle;
    current.push(e);
  }
  if (current.length) out.push(current);
  return out;
}
