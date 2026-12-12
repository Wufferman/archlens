import { describe, expect, it } from 'vitest';
import {
  buildEnterpriseLandscape,
  computeDiagramView,
  descendantsOf,
  edgeForConnection,
  ENTERPRISE_LAYOUT,
  indexById,
  integrityProblems,
  outsideEdgeIds,
} from '../src';

const snapshot = buildEnterpriseLandscape();
const index = indexById(snapshot.objects);
const name = (id: string) => index.get(id)!.name;
const scopeName = (diagramId: string) => {
  const d = snapshot.diagrams.find((x) => x.id === diagramId)!;
  return d.scopeObjectId ? name(d.scopeObjectId) : '';
};

describe('Retail Group demo landscape', () => {
  it('is a consistent model', () => {
    expect(integrityProblems(snapshot)).toEqual([]);
  });

  it('plays every flow as one path: each step is drawn and starts where the flow already is', () => {
    expect(snapshot.flows.length).toBeGreaterThan(4);
    for (const flow of snapshot.flows) {
      const view = computeDiagramView(snapshot, flow.diagramId)!;
      const reached = new Set<string>();
      flow.steps.forEach((step, i) => {
        const edge = edgeForConnection(view, step.connectionId);
        const where = `${flow.name}, step ${i + 1}`;
        expect(edge, `${where} is not drawn on its diagram`).toBeDefined();
        if (i > 0)
          expect(
            reached.has(edge!.originId),
            `${where} starts at ${name(edge!.originId)}, which the flow has not reached`,
          ).toBe(true);
        reached.add(edge!.originId);
        reached.add(edge!.targetId);
      });
    }
  });

  it('uses the stored layout on every diagram (else run `pnpm layout:demo`)', () => {
    for (const d of snapshot.diagrams) {
      const view = computeDiagramView(snapshot, d.id)!;
      if (!view.nodes.length) continue;
      const stored = ENTERPRISE_LAYOUT[scopeName(d.id)];
      expect(stored, `no stored layout for ${scopeName(d.id) || 'Context'}`).toBeDefined();
      for (const n of view.nodes)
        expect([n.placement.x, n.placement.y], `${n.object.name} on ${d.name}`).toEqual(
          stored![n.object.name],
        );
    }
  });

  it('keeps boxes from other systems out of a scope frame, and boxes apart', () => {
    for (const d of snapshot.diagrams) {
      const view = computeDiagramView(snapshot, d.id)!;
      const boxes = view.nodes.map((n) => ({ ...n.placement, id: n.object.id }));
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i]!, boxes[j]!];
          const apart =
            a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
          expect(apart, `${name(a.id)} and ${name(b.id)} overlap on ${d.name}`).toBe(true);
        }
      if (!view.scope) continue;
      const inner = new Set(descendantsOf(view.scope.id, snapshot.objects).map((o) => o.id));
      const inside = boxes.filter((b) => inner.has(b.id));
      if (!inside.length) continue;
      // The canvas draws the frame 40px around the scope's own boxes.
      const frame = {
        x0: Math.min(...inside.map((b) => b.x)) - 40,
        y0: Math.min(...inside.map((b) => b.y)) - 40,
        x1: Math.max(...inside.map((b) => b.x + b.w)) + 40,
        y1: Math.max(...inside.map((b) => b.y + b.h)) + 40,
      };
      for (const b of boxes.filter((x) => !inner.has(x.id))) {
        const out =
          b.x + b.w <= frame.x0 || b.x >= frame.x1 || b.y + b.h <= frame.y0 || b.y >= frame.y1;
        expect(out, `${name(b.id)} sits inside the ${view.scope.name} frame`).toBe(true);
      }
    }
  });

  it('tells the lines between two outside boxes from the lines that touch the scope', () => {
    const d = snapshot.diagrams.find(
      (x) => x.scopeObjectId && name(x.scopeObjectId) === 'E-commerce Platform',
    )!;
    const view = computeDiagramView(snapshot, d.id)!;
    const outside = outsideEdgeIds(view, snapshot.objects);
    const inside = new Set([
      d.scopeObjectId!,
      ...descendantsOf(d.scopeObjectId!, snapshot.objects).map((o) => o.id),
    ]);
    expect(outside.size).toBeGreaterThan(0);
    expect(outside.size).toBeLessThan(view.edges.length);
    for (const e of view.edges)
      expect(outside.has(e.id)).toBe(!inside.has(e.originId) && !inside.has(e.targetId));
    // The context diagram has no scope, so nothing is outside it.
    const context = snapshot.diagrams.find((x) => !x.scopeObjectId)!;
    expect(outsideEdgeIds(computeDiagramView(snapshot, context.id)!, snapshot.objects).size).toBe(
      0,
    );
  });
});
