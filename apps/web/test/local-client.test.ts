import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalClient } from '../src/data/local';
import { HttpClient } from '../src/data/http';
import { buildApp } from '../../server/src/app';
import { connectWithRetry, prepareDatabase } from '@archlens/storage/node';

let n = 0;
const dbName = () => `test-demo-${process.pid}-${n++}`;

describe('LocalClient (demo mode)', () => {
  it('keeps two tabs on the same browser database in step', async () => {
    const name = dbName();
    const a = await LocalClient.open(name);
    const b = await LocalClient.open(name);
    const [l] = await a.landscapes.list();
    const s = await a.landscapes.snapshot(l!.id);
    const customer = s.objects.find((o) => o.name === 'Customer')!;
    const heard: string[] = [];
    b.live().connect(l!.id, 'Bob', (e) => heard.push(e.type));
    await a.objects.update(customer.id, { name: 'Shopper' });
    for (let i = 0; i < 50 && !heard.includes('changes'); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(heard).toContain('changes');
    // b's own copy of the data was updated, not only its screen.
    const seen = await b.landscapes.snapshot(l!.id);
    expect(seen.objects.find((o) => o.id === customer.id)!.name).toBe('Shopper');
  });

  it('seeds the webshop demo on first open', async () => {
    const c = await LocalClient.open(dbName());
    const list = await c.landscapes.list();
    expect(list.map((l) => l.name)).toEqual(['Webshop', 'Back office', 'Retail Group']);
    expect((await c.info()).driver).toBe('indexeddb');
  });

  it('adds the large demo landscape once to a demo saved before it existed', async () => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as Storage;
    try {
      const name = dbName();
      let c = await LocalClient.open(name);
      // An older demo: seeded without the retail group, and never offered it.
      const group = (await c.landscapes.list()).find((l) => l.name === 'Retail Group')!;
      await c.landscapes.delete(group.id);
      store.clear();
      c = await LocalClient.open(name);
      const names = (await c.landscapes.list()).map((l) => l.name);
      expect(names).toEqual(['Webshop', 'Back office', 'Retail Group']);
      // Deleted on purpose afterwards: it stays deleted.
      const again = (await c.landscapes.list()).find((l) => l.name === 'Retail Group')!;
      await c.landscapes.delete(again.id);
      c = await LocalClient.open(name);
      expect((await c.landscapes.list()).map((l) => l.name)).toEqual(['Webshop', 'Back office']);
    } finally {
      // @ts-expect-error test-only global
      delete globalThis.localStorage;
    }
  });

  it('renews an untouched Retail Group from an older release, and keeps an edited one', async () => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as Storage;
    const olderRelease = () =>
      store.set(`archlens-demo-extras:${name}`, JSON.stringify(['Retail Group']));
    const group = async () => (await c.landscapes.list()).find((l) => l.name === 'Retail Group')!;
    const name = dbName();
    let c = await LocalClient.open(name);
    try {
      const old = await group();
      olderRelease();
      c = await LocalClient.open(name);
      const renewed = await group();
      expect(renewed.id).not.toBe(old.id);
      // Still linked to this browser's back office.
      const office = (await c.landscapes.list()).find((l) => l.name === 'Back office')!;
      const links = (await c.landscapes.snapshot(renewed.id)).links;
      expect(links.map((l) => l.targetLandscapeId)).toEqual([office.id]);

      // Edited since: left alone.
      const s = await c.landscapes.snapshot(renewed.id);
      await c.objects.update(s.objects.find((o) => o.name === 'Bank')!.id, { name: 'My bank' });
      olderRelease();
      c = await LocalClient.open(name);
      expect((await group()).id).toBe(renewed.id);
    } finally {
      // @ts-expect-error test-only global
      delete globalThis.localStorage;
    }
  });

  it('keeps edits across a reload and resets to the seed', async () => {
    const name = dbName();
    let c = await LocalClient.open(name);
    const [l] = await c.landscapes.list();
    const s = await c.landscapes.snapshot(l!.id);
    const customer = s.objects.find((o) => o.name === 'Customer')!;
    await c.objects.update(customer.id, { name: 'Shopper' });
    c = await LocalClient.open(name); // simulates a page reload
    const again = await c.landscapes.snapshot(l!.id);
    expect(again.objects.find((o) => o.id === customer.id)!.name).toBe('Shopper');
    expect(await c.landscapes.list()).toHaveLength(3); // not seeded twice
    await c.resetDemo(name);
    const [fresh] = await c.landscapes.list();
    const reset = await c.landscapes.snapshot(fresh!.id);
    expect(reset.objects.some((o) => o.name === 'Customer')).toBe(true);
    expect(reset.objects.some((o) => o.name === 'Shopper')).toBe(false);
  });

  it('returns plain JSON values like the HTTP client (no shared references)', async () => {
    const c = await LocalClient.open(dbName());
    const [l] = await c.landscapes.list();
    const a = await c.landscapes.snapshot(l!.id);
    a.objects[0]!.name = 'mutated';
    const b = await c.landscapes.snapshot(l!.id);
    expect(b.objects[0]!.name).not.toBe('mutated');
  });

  it('exposes exactly the same API surface as HttpClient', async () => {
    const local = await LocalClient.open(dbName());
    const http = new HttpClient('/api');
    for (const group of [
      'landscapes',
      'objects',
      'connections',
      'diagrams',
      'placements',
      'flows',
    ] as const) {
      expect(Object.keys(local[group]).sort()).toEqual(Object.keys(http[group]).sort());
    }
  });
});

describe('demo ↔ self-hosted portability', () => {
  async function server() {
    const dir = mkdtempSync(join(tmpdir(), 'archlens-web-'));
    const repo = await connectWithRetry({
      driver: 'sqlite',
      sqlitePath: join(dir, 'a.db'),
      autoMigrate: true,
      connectTimeoutMs: 5000,
    });
    await prepareDatabase(repo, { autoMigrate: true, backupDir: dir });
    return buildApp(repo).app;
  }

  it('a demo-mode export imports into a self-hosted server', async () => {
    const c = await LocalClient.open(dbName());
    const [l] = await c.landscapes.list();
    const doc = await c.landscapes.export(l!.id);
    const app = await server();
    const r = await app.inject({ method: 'POST', url: '/api/landscapes/import', payload: doc });
    expect(r.statusCode).toBe(201);
    const snap = await app.inject({
      method: 'GET',
      url: `/api/landscapes/${r.json().data.id}/snapshot`,
    });
    expect(snap.json().objects).toHaveLength(doc.objects.length);
  });

  it('a self-hosted export imports into demo mode', async () => {
    const app = await server();
    const created = await app.inject({
      method: 'POST',
      url: '/api/landscapes',
      payload: { name: 'From server' },
    });
    const id = created.json().data.landscape.id;
    const ctx = created.json().data.rootDiagram.id;
    await app.inject({
      method: 'POST',
      url: `/api/landscapes/${id}/objects`,
      payload: { type: 'system', name: 'Billing', placement: { diagramId: ctx, x: 0, y: 0 } },
    });
    const doc = (await app.inject({ method: 'GET', url: `/api/landscapes/${id}/export` })).json();
    const c = await LocalClient.open(dbName());
    const imported = await c.landscapes.import(doc);
    const s = await c.landscapes.snapshot(imported.data.id);
    expect(s.objects.map((o) => o.name)).toEqual(['Billing']);
  });
});
