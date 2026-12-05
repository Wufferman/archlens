import { describe, expect, it, vi } from 'vitest';

// The store and branding touch browser globals at import time: provide minimal stand-ins first.
const mem = vi.hoisted(() => {
  const m = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
  g.window ??= { matchMedia: () => ({ matches: false }) };
  g.document ??= {
    title: '',
    documentElement: { style: { setProperty() {} }, classList: { toggle() {} } },
    querySelector: () => ({ removeAttribute() {} }),
    head: { appendChild() {} },
  };
  return m;
});

import { buildDemoLandscape } from '@archlens/model';
import { connectProblem } from '../src/lib/connect';

const snap = buildDemoLandscape();
const child = snap.objects.find((o) => o.parentId)!;
const parent = snap.objects.find((o) => o.id === child.parentId)!;
const sibling = snap.objects.find((o) => o.parentId === child.parentId && o.id !== child.id)!;

describe('connectProblem', () => {
  it('refuses a box to itself', () => {
    expect(connectProblem(snap, child.id, child.id)).toMatch(/itself/);
  });
  it('refuses a box to its parent or child, both ways', () => {
    expect(connectProblem(snap, child.id, parent.id)).toMatch(/inside/);
    expect(connectProblem(snap, parent.id, child.id)).toMatch(/inside/);
  });
  it('refuses unknown boxes', () => {
    expect(connectProblem(snap, child.id, 'nope')).toMatch(/Pick two/);
  });
  it('allows siblings', () => {
    expect(mem).toBeDefined();
    expect(connectProblem(snap, child.id, sibling.id)).toBeNull();
  });
});
