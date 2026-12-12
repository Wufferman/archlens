// Lays out every diagram of the "Retail Group" demo landscape for readability and stores the
// positions in src/demo-enterprise-layout.ts. Run after changing the demo's objects or
// connections: `pnpm layout:demo`.
//
// The canvas draws a connection as a nearly straight line from box to box, so what makes a big
// diagram hard to read is lines crossing each other, lines running through boxes they don't
// connect, and long lines. Boxes sit on a grid; starting from the demo's simple layered layout,
// simulated annealing moves and swaps them to bring those down. On a system or app diagram the
// scope's own parts stay in a block in the middle (its frame) and what they talk to stays in
// columns either side, so the frame holds only its own parts.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildEnterpriseLandscape,
  computeDiagramView,
  descendantsOf,
  indexById,
  type DiagramView,
} from '../src';

const CELL_W = 380; // widest box 240 + room for a label between neighbours
const CELL_H = 250; // tallest box 140 + room for labels above and below
const FRAME_GAP = 1; // empty columns between the scope's frame and the boxes outside it

type Pt = { x: number; y: number };

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const side = (p: Pt, q: Pt, r: Pt) =>
  Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

/** Does the segment a-b pass through a box of half-size (hw, hh) centred on c? */
function through(a: Pt, b: Pt, c: Pt, hw: number, hh: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - (c.x - hw)],
    [dx, c.x + hw - a.x],
    [-dy, a.y - (c.y - hh)],
    [dy, c.y + hh - a.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  return t0 < t1;
}

interface Problem {
  n: number;
  edges: [number, number][];
  /** Slots each node may use (cell coordinates). */
  allowed: Pt[][];
  start: Pt[];
}

/** Lower is easier to read. Positions are cell centres in cell units. */
function cost(p: Problem, pos: Pt[]): number {
  let total = 0;
  const { edges } = p;
  for (let i = 0; i < edges.length; i++) {
    const [a, b] = edges[i]!;
    const pa = pos[a]!;
    const pb = pos[b]!;
    total += 0.08 * Math.hypot(pa.x - pb.x, pa.y - pb.y);
    for (let k = 0; k < p.n; k++)
      if (k !== a && k !== b && through(pa, pb, pos[k]!, 0.36, 0.33)) total += 3;
    for (let j = i + 1; j < edges.length; j++) {
      const [c, d] = edges[j]!;
      if (a === c || a === d || b === c || b === d) continue;
      if (crosses(pa, pb, pos[c]!, pos[d]!)) total += 1;
    }
  }
  return total;
}

function optimise(p: Problem, seed: number, steps: number): { pos: Pt[]; cost: number } {
  const random = rng(seed);
  let pos = p.start.map((q) => ({ ...q }));
  const key = (q: Pt) => `${q.x},${q.y}`;
  let current = cost(p, pos);
  let best = { pos: pos.map((q) => ({ ...q })), cost: current };
  for (let step = 0; step < steps; step++) {
    const temp = 2.5 * (1 - step / steps) + 0.02;
    const i = Math.floor(random() * p.n);
    const options = p.allowed[i]!;
    const target = options[Math.floor(random() * options.length)]!;
    const occupant = pos.findIndex((q) => key(q) === key(target));
    if (occupant === i) continue;
    // A swap must keep the other box in a slot it may use.
    if (occupant >= 0 && !p.allowed[occupant]!.some((q) => key(q) === key(pos[i]!))) continue;
    const next = pos.map((q) => ({ ...q }));
    if (occupant >= 0) next[occupant] = { ...pos[i]! };
    next[i] = { ...target };
    const c = cost(p, next);
    if (c <= current || random() < Math.exp((current - c) / temp)) {
      pos = next;
      current = c;
      if (c < best.cost) best = { pos: next.map((q) => ({ ...q })), cost: c };
    }
  }
  return best;
}

function grid(x0: number, x1: number, y0: number, y1: number): Pt[] {
  const out: Pt[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push({ x, y });
  return out;
}

/** Turn the simple layout's pixel positions into grid cells, keeping their order. */
function cellsFrom(values: number[], cell: number): number[] {
  return values.map((v) => Math.round(v / cell));
}

function layout(view: DiagramView, objects: Parameters<typeof descendantsOf>[1]) {
  const nodes = view.nodes;
  const ix = new Map(nodes.map((n, i) => [n.object.id, i]));
  const edges = view.edges.map(
    (e) => [ix.get(e.originId)!, ix.get(e.targetId)!] as [number, number],
  );
  const inner = view.scope
    ? new Set(descendantsOf(view.scope.id, objects).map((o) => o.id))
    : new Set<string>();
  const isInside = nodes.map((n) => inner.has(n.object.id));
  const nIn = isInside.filter(Boolean).length;
  const nOut = nodes.length - nIn;
  // Start from the simple layout's arrangement, snapped to cells.
  const cx = cellsFrom(
    nodes.map((n) => n.placement.x + n.placement.w / 2),
    CELL_W,
  );
  const cy = cellsFrom(
    nodes.map((n) => n.placement.y + n.placement.h / 2),
    CELL_H,
  );
  let allowed: Pt[][];
  let start: Pt[];
  if (!view.scope) {
    const cols = Math.ceil(Math.sqrt(nodes.length * 1.5));
    const rows = Math.ceil(nodes.length / cols) + 1;
    const slots = grid(0, cols - 1, 0, rows - 1);
    allowed = nodes.map(() => slots);
    start = place(nodes.length, (i) => ({ x: cx[i]!, y: cy[i]! }), slots);
  } else {
    const inCols = Math.max(1, Math.ceil(Math.sqrt(nIn * 1.3)));
    const inRows = Math.max(1, Math.ceil(nIn / inCols));
    const outRows = Math.max(inRows + 2, Math.ceil(nOut / 2) + 1);
    const outCols = Math.max(1, Math.ceil(nOut / (2 * outRows)));
    const top = -Math.floor((outRows - inRows) / 2);
    const left = grid(-outCols - FRAME_GAP, -1 - FRAME_GAP, top, top + outRows - 1);
    const right = grid(
      inCols + FRAME_GAP,
      inCols + FRAME_GAP + outCols - 1,
      top,
      top + outRows - 1,
    );
    // A row above and below the frame too, so a box many parts talk to can sit next to them.
    const above = grid(0, inCols - 1, -1 - FRAME_GAP, -1 - FRAME_GAP);
    const below = grid(0, inCols - 1, inRows + FRAME_GAP, inRows + FRAME_GAP);
    const middle = grid(0, inCols - 1, 0, inRows - 1);
    const outside = [...left, ...right, ...above, ...below];
    allowed = nodes.map((_, i) => (isInside[i] ? middle : outside));
    start = new Array(nodes.length);
    const ins = nodes.map((_, i) => i).filter((i) => isInside[i]);
    const outs = nodes.map((_, i) => i).filter((i) => !isInside[i]);
    const minX = Math.min(...ins.map((i) => cx[i]!));
    const maxX = Math.max(...ins.map((i) => cx[i]!));
    place(ins.length, (k) => ({ x: cx[ins[k]!]! - minX, y: cy[ins[k]!]! }), middle).forEach(
      (q, k) => (start[ins[k]!] = q),
    );
    place(
      outs.length,
      (k) => {
        const i = outs[k]!;
        return { x: cx[i]! < minX ? -2 : cx[i]! > maxX ? inCols + 1 : -2, y: cy[i]! };
      },
      outside,
    ).forEach((q, k) => (start[outs[k]!] = q));
  }
  const problem: Problem = { n: nodes.length, edges, allowed, start };
  const steps = 1500 * nodes.length;
  let best = { pos: start, cost: cost(problem, start) };
  const startCost = best.cost;
  for (const seed of [1, 2, 3, 4]) {
    const r = optimise(problem, seed, steps);
    if (r.cost < best.cost) best = r;
  }
  // Drop empty rows and columns, but keep room for the frame between inside and outside.
  const insideXs = new Set(best.pos.filter((_, i) => isInside[i]).map((q) => q.x));
  const insideYs = new Set(best.pos.filter((_, i) => isInside[i]).map((q) => q.y));
  const compact = (values: number[], insideSet: Set<number>) => {
    const sorted = [...new Set(values)].sort((a, b) => a - b);
    const at = new Map<number, number>();
    let v = 0;
    sorted.forEach((c, k) => {
      if (k > 0) v += insideSet.has(c) !== insideSet.has(sorted[k - 1]!) ? 1.35 : 1;
      at.set(c, v);
    });
    return at;
  };
  const colX = compact(
    best.pos.map((q) => q.x),
    insideXs,
  );
  const rowY = compact(
    best.pos.map((q) => q.y),
    insideYs,
  );
  const positions = nodes.map((n, i) => {
    const q = best.pos[i]!;
    return {
      name: n.object.name,
      x: Math.round(colX.get(q.x)! * CELL_W + (CELL_W - 140 - n.placement.w) / 2),
      y: Math.round(rowY.get(q.y)! * CELL_H + (CELL_H - 110 - n.placement.h) / 2),
    };
  });
  return { positions, before: startCost, after: best.cost };
}

/** Assign each node the free slot nearest to where it wants to be. */
function place(count: number, want: (k: number) => Pt, slots: Pt[]): Pt[] {
  const free = [...slots];
  const out: Pt[] = [];
  for (let k = 0; k < count; k++) {
    const w = want(k);
    let bi = 0;
    for (let j = 1; j < free.length; j++)
      if (
        Math.hypot(free[j]!.x - w.x, free[j]!.y - w.y) <
        Math.hypot(free[bi]!.x - w.x, free[bi]!.y - w.y)
      )
        bi = j;
    out.push(free.splice(bi, 1)[0]!);
  }
  return out;
}

const snapshot = buildEnterpriseLandscape({ storedLayout: false });
const index = indexById(snapshot.objects);
const lines: string[] = [];
for (const diagram of snapshot.diagrams) {
  const view = computeDiagramView(snapshot, diagram.id);
  if (!view?.nodes.length) continue;
  const key = diagram.scopeObjectId ? index.get(diagram.scopeObjectId)!.name : '';
  const { positions, before, after } = layout(view, snapshot.objects);
  const entries = positions
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => `${JSON.stringify(p.name)}: [${p.x}, ${p.y}]`);
  lines.push(`  ${JSON.stringify(key)}: { ${entries.join(', ')} },`);
  console.log(`${key || 'Context'}: ${before.toFixed(1)} -> ${after.toFixed(1)}`);
}

const out = fileURLToPath(new URL('../src/demo-enterprise-layout.ts', import.meta.url));
writeFileSync(
  out,
  `// Generated by packages/model/scripts/layout-enterprise-demo.ts (\`pnpm layout:demo\`): do not
// edit. Where each object sits on each diagram of the Retail Group demo, keyed by the diagram's
// scope ("" is the context diagram) and the object's name.
// prettier-ignore
export const ENTERPRISE_LAYOUT: Record<string, Record<string, [number, number]>> = {
${lines.join('\n')}
};
`,
);
console.log(`Wrote ${lines.length} diagrams to ${out}`);
