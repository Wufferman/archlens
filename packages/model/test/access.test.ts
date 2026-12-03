import { describe, expect, it } from 'vitest';
import {
  can,
  catalogFor,
  catalogOf,
  permissionsOf,
  SnapshotBuilder,
  type SharingRule,
} from '../src';

describe('roles', () => {
  it('each role can do what the ones below it can', () => {
    expect(permissionsOf('viewer')).toEqual(['read']);
    expect(permissionsOf('developer')).toEqual(['read', 'edit']);
    expect(permissionsOf('architect')).toEqual(['read', 'edit', 'manageLandscapes']);
    expect(permissionsOf('admin')).toEqual(['read', 'edit', 'manageLandscapes', 'admin']);
    expect(can(undefined, 'read')).toBe(false);
  });
});

describe('sharing with connected instances', () => {
  const b = new SnapshotBuilder('Shop');
  const open = b.object('system', 'Open');
  const secret = b.object('system', 'Secret');
  b.object('app', 'Secret app', { parent: secret });
  const store = b.object('store', 'Secret db', { parent: secret });
  const shop = catalogOf(b.build());
  const other = catalogOf(new SnapshotBuilder('Other').build());

  it('shares nothing by default, and only with the chosen instances', () => {
    expect(catalogFor('p1', [shop, other], new Map())).toEqual([]);
    const rules = new Map<string, SharingRule>([
      [shop.id, { peers: ['p1'], hiddenObjectIds: [] }],
      [other.id, { peers: 'all', hiddenObjectIds: [] }],
    ]);
    expect(catalogFor('p1', [shop, other], rules).map((l) => l.name)).toEqual(['Shop', 'Other']);
    expect(catalogFor('p2', [shop, other], rules).map((l) => l.name)).toEqual(['Other']);
  });

  it('hides hidden objects and everything inside them', () => {
    const rules = new Map<string, SharingRule>([
      [shop.id, { peers: 'all', hiddenObjectIds: [secret.id] }],
    ]);
    const [seen] = catalogFor('p1', [shop], rules);
    expect(seen!.objects.map((o) => o.name)).toEqual(['Open']);
    expect(seen!.objects.some((o) => o.id === store.id)).toBe(false);
    expect(open.name).toBe('Open');
  });
});
