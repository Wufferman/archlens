import { describe, expect, it } from 'vitest';
import { bundleEdges, type BundleBox } from '../src/lib/bundles';

const box = (x: number, y: number): BundleBox => ({ x, y, w: 200, h: 100 });

describe('bundleEdges', () => {
  // A hub at the bottom, three callers above it side by side, one caller far to the left.
  const boxes = new Map<string, BundleBox>([
    ['hub', box(500, 800)],
    ['a', box(300, 200)],
    ['b', box(550, 200)],
    ['c', box(800, 200)],
    ['left', box(-600, 800)],
  ]);
  const e = (id: string, from: string, to: string, kind = 'direct') => ({ id, from, to, kind });

  it('lets lines arriving at a box from about the same direction share one trunk', () => {
    const joints = bundleEdges(boxes, [e('1', 'a', 'hub'), e('2', 'b', 'hub'), e('3', 'c', 'hub')]);
    const ends = ['1', '2', '3'].map((id) => joints.get(id)?.end);
    expect(ends.every(Boolean)).toBe(true);
    expect(ends[1]).toEqual(ends[0]);
    expect(ends[2]).toEqual(ends[0]);
    // The trunk sits above the hub, outside it.
    expect(ends[0]!.y).toBeLessThan(800);
    // Each line still leaves its own box on its own.
    expect(joints.get('1')?.start).toBeUndefined();
  });

  it('keeps lines from other sides, other kinds and lone lines apart', () => {
    const joints = bundleEdges(boxes, [
      e('1', 'a', 'hub'),
      e('2', 'b', 'hub', 'lifted'),
      e('3', 'left', 'hub'),
    ]);
    expect(joints.size).toBe(0);
  });

  it('puts arriving and leaving lines, and both lines of a pair, on the same trunk', () => {
    const joints = bundleEdges(boxes, [e('1', 'a', 'hub'), e('2', 'hub', 'b'), e('3', 'b', 'hub')]);
    expect(joints.get('2')?.start).toEqual(joints.get('1')?.end);
    expect(joints.get('3')?.end).toEqual(joints.get('1')?.end);
  });

  it('never puts a joint inside another box', () => {
    const crowded = new Map(boxes);
    // A box right above the hub, where the trunk would end.
    crowded.set('blocker', { x: 560, y: 660, w: 80, h: 60 });
    const joints = bundleEdges(crowded, [
      e('1', 'a', 'hub'),
      e('2', 'b', 'hub'),
      e('3', 'c', 'hub'),
    ]);
    for (const j of joints.values()) {
      const p = j.end!;
      expect(p.x > 554 && p.x < 646 && p.y > 654 && p.y < 726).toBe(false);
    }
  });
});
