import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { noteValueMoment } from '../src/components/Support';
import { applyBranding, DEFAULT_BRANDING } from '../src/lib/branding';
import { useStore } from '../src/store';

describe('support nudge', () => {
  beforeEach(() => {
    mem.clear();
    useStore.setState({ supportNudge: false });
    applyBranding({ ...DEFAULT_BRANDING });
  });

  it('appears after the second value moment, never after the first', () => {
    noteValueMoment();
    expect(useStore.getState().supportNudge).toBe(false);
    noteValueMoment();
    expect(useStore.getState().supportNudge).toBe(true);
  });

  it('stays away once answered, and while snoozed', () => {
    mem.set('archlens.support', JSON.stringify({ moments: 5, done: true }));
    noteValueMoment();
    expect(useStore.getState().supportNudge).toBe(false);
    mem.set('archlens.support', JSON.stringify({ moments: 5, snoozedUntil: Date.now() + 1000 }));
    noteValueMoment();
    expect(useStore.getState().supportNudge).toBe(false);
    noteValueMoment(Date.now() + 2000);
    expect(useStore.getState().supportNudge).toBe(true);
  });

  it('never appears when the deployment has no support link', () => {
    applyBranding({ ...DEFAULT_BRANDING, supportUrl: '' });
    noteValueMoment();
    noteValueMoment();
    expect(useStore.getState().supportNudge).toBe(false);
  });
});
