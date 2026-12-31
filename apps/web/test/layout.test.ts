import { describe, expect, it } from 'vitest';
import { layoutGraph, type LayoutNode } from '../src/lib/layout';

const boxes = (n: number): LayoutNode[] =>
  Array.from({ length: n }, (_, i) => ({ id: `n${i}`, w: 240, h: 140, inside: false }));
const shape = (nodes: LayoutNode[], at: Map<string, { x: number; y: number }>) => {
  const w = Math.max(...nodes.map((n) => at.get(n.id)!.x + n.w));
  const h = Math.max(...nodes.map((n) => at.get(n.id)!.y + n.h));
  return w / h;
};
const overlaps = (nodes: LayoutNode[], at: Map<string, { x: number; y: number }>) =>
  nodes.some((a, i) =>
    nodes.slice(i + 1).some((b) => {
      const p = at.get(a.id)!;
      const q = at.get(b.id)!;
      return p.x < q.x + b.w && q.x < p.x + a.w && p.y < q.y + b.h && q.y < p.y + a.h;
    }),
  );

describe('auto-layout', () => {
  const cases: [string, number, (n: number) => { id: string; from: string; to: string }[]][] = [
    [
      'a hub with many spokes (one tall column)',
      40,
      (n) =>
        Array.from({ length: n - 1 }, (_, i) => ({ id: `e${i}`, from: 'n0', to: `n${i + 1}` })),
    ],
    [
      'a long chain (one wide row)',
      24,
      (n) =>
        Array.from({ length: n - 1 }, (_, i) => ({ id: `e${i}`, from: `n${i}`, to: `n${i + 1}` })),
    ],
    [
      'a dense web',
      60,
      (n) =>
        Array.from({ length: n * 8 }, (_, i) => ({
          id: `e${i}`,
          from: `n${i % n}`,
          to: `n${(i * 7 + 3 + Math.floor(i / n)) % n}`,
        })).filter((e) => e.from !== e.to),
    ],
    ['boxes without lines', 30, () => []],
  ];
  for (const [name, n, edges] of cases)
    it(`fits the screen: ${name}`, async () => {
      const nodes = boxes(n);
      const at = await layoutGraph(nodes, edges(n));
      expect(at.size).toBe(n);
      expect(overlaps(nodes, at)).toBe(false);
      const s = shape(nodes, at);
      expect(s).toBeGreaterThan(0.45);
      expect(s).toBeLessThan(5);
    });
});
