import { describe, expect, it } from 'vitest';
import { SnapshotBuilder } from '@archlens/model';
import { runningServices } from '../src';

describe('running services', () => {
  const b = new SnapshotBuilder('Shop');
  const shop = b.object('system', 'Webshop');
  const web = b.object('app', 'Storefront', {
    parent: shop,
    technologies: ['Node.js'],
    links: [{ label: 'Health', url: 'https://shop.example.com/healthz' }],
  });
  const db = b.object('store', 'Orders DB', { parent: shop });
  const pay = b.object('system', 'Payments', { external: true });
  const user = b.object('actor', 'Customer');
  const lib = b.object('component', 'Cart', { parent: web });
  const prod = b.environment('Production');
  const stage = b.environment('Staging');
  b.deployment(prod, web, { url: 'https://shop.example.com' });
  b.deployment(stage, web, { url: 'https://staging.shop.example.com' });
  b.deployment(prod, db, { url: 'postgres://db.internal:5432/orders' });
  b.connect(web, db, 'reads and writes');
  b.connect(web, pay, 'charges cards');
  b.connect(user, web, 'shops');
  b.connect(web, lib);
  const snap = b.build();
  const all = runningServices(snap, 'https://archlens.example.com/l/1');
  const byId = new Map(all.map((s) => [s.id, s]));

  it('lists apps, stores and systems once per deployment, never actors or components', () => {
    expect(all.map((s) => s.name).sort()).toEqual([
      'Orders DB',
      'Payments',
      'Storefront',
      'Storefront',
      'Webshop',
    ]);
    expect(all.some((s) => s.id === user.id || s.id === lib.id)).toBe(false);
    expect(byId.get(`${web.id}@${prod.id}`)).toMatchObject({
      environment: 'Production',
      url: 'https://shop.example.com',
      health: 'https://shop.example.com/healthz',
      group: 'Shop / Webshop',
      kind: 'app',
      technologies: ['Node.js'],
    });
    expect(byId.get(pay.id)).toMatchObject({ kind: 'external', group: 'Shop' });
  });

  it('follows connections to the dependency in the same environment', () => {
    expect(byId.get(`${web.id}@${prod.id}`)!.dependsOn.sort()).toEqual(
      [`${db.id}@${prod.id}`, pay.id].sort(),
    );
    // No database in staging: only the external service.
    expect(byId.get(`${web.id}@${stage.id}`)).toMatchObject({ dependsOn: [pay.id] });
    expect(byId.get(`${web.id}@${stage.id}`)!.health).toBeUndefined();
  });

  it('filters by environment', () => {
    expect(runningServices(snap, '', 'staging').map((s) => s.id)).toEqual([
      `${web.id}@${stage.id}`,
    ]);
  });
});
