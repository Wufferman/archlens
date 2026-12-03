import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SnapshotBuilder, uuidv7, type ModelObject } from '@archlens/model';
import type { Repository } from '../src/types';

export interface ContractTarget {
  name: string;
  /** Create a connected repository. Called once per suite. */
  create: () => Promise<Repository>;
  /** For persistent adapters: close and reopen the same storage. */
  reopen?: (repo: Repository) => Promise<Repository>;
}

/** Targets selected by environment: SQLite and memory always, the rest via TEST_*_URL. */
export function envUrl(name: string): string | undefined {
  const v = process.env[name];
  return v && v.length ? v : undefined;
}

function sampleLandscape(name = 'Contract') {
  const b = new SnapshotBuilder(name, 'desc ✓ ünïcode — 日本語');
  const user = b.object('actor', 'User', { description: 'x'.repeat(4000) });
  const sys = b.object('system', 'Shop', { tags: ['core', 'pci'], external: true });
  const api = b.object('app', 'API', {
    parent: sys,
    technologies: ['Node.js', 'Fastify'],
    links: [{ label: 'Repo', url: 'https://example.com/repo' }],
  });
  const db = b.object('store', 'DB', { parent: sys, technologies: ['PostgreSQL'] });
  const c1 = b.connect(user, api, 'uses', 'HTTPS', 'bidirectional');
  const c2 = b.connect(api, db, 'reads "orders"', 'SQL');
  b.place(b.rootDiagram, user, 10.5, -20.25);
  b.place(b.rootDiagram, sys, 300, 100);
  b.hide(b.diagramOf(sys), c2);
  b.flow(b.rootDiagram, 'Flow', [
    [c1, 'first'],
    [c2, 'second'],
  ]);
  const stg = b.environment('Staging', 'pre-prod');
  const prod = b.environment('Production');
  b.pipeline('CI', {
    repository: 'https://github.com/acme/shop.git',
    branch: 'main',
    provider: 'GitHub Actions',
    objects: [api, db],
    stages: [
      ['Build', null],
      ['Deploy staging', stg],
      ['Release "prod"', prod, true],
    ],
  });
  b.deployment(prod, api, { url: 'https://api.example.com', version: '1.2.3', notes: 'ünïcode' });
  b.link(
    { landscape: { id: uuidv7(), name: 'Back "office"' }, object: null },
    { from: api, description: 'sends orders ✓', technology: 'REST' },
  );
  b.link({ landscape: { id: uuidv7(), name: 'Partner' } }, { peerId: uuidv7(), description: '' });
  const nas = b.host('Office "NAS"', { kind: 'nas', provider: 'On-premises', environment: prod });
  b.host('Docker', {
    kind: 'container-runtime',
    technology: 'Docker Compose',
    location: 'Kælder — 日本',
    url: 'https://nas.local:5001',
    parent: nas,
    runs: [api, db],
  });
  return b.build();
}

async function insertSnapshot(repo: Repository, s: ReturnType<typeof sampleLandscape>) {
  await repo.transaction(async (tx) => {
    await tx.landscapes.insert([s.landscape]);
    await tx.objects.insert(s.objects);
    await tx.connections.insert(s.connections);
    await tx.diagrams.insert(s.diagrams);
    await tx.diagramObjects.insert(s.diagramObjects);
    await tx.diagramConnections.insert(s.diagramConnections);
    await tx.flows.insert(s.flows);
    await tx.environments.insert(s.environments);
    await tx.pipelines.insert(s.pipelines);
    await tx.deployments.insert(s.deployments);
    await tx.hosts.insert(s.hosts);
    await tx.landscapeLinks.insert(s.links);
  });
}

const byId = <T extends { id: string }>(a: T[]) => [...a].sort((x, y) => x.id.localeCompare(y.id));

export function repositoryContract(target: ContractTarget): void {
  describe(`Repository contract: ${target.name}`, () => {
    let repo: Repository;

    beforeAll(async () => {
      repo = await target.create();
      await repo.migrate();
    }, 60_000);

    afterAll(async () => {
      await repo?.close();
    });

    it('migrations are idempotent', async () => {
      await repo.migrate();
      await repo.migrate();
      await repo.ping();
    });

    it('reports an up-to-date schema after migrating and can dump all data for backups', async () => {
      const status = await repo.schemaStatus();
      expect(status.pending).toEqual([]);
      expect(status.unknown).toEqual([]);
      const s = sampleLandscape('Dumped');
      await insertSnapshot(repo, s);
      expect((await repo.schemaStatus()).hasData).toBe(true);
      const dump = await repo.dumpRaw();
      const rows = Object.values(dump).flat() as Record<string, unknown>[];
      expect(rows.some((r) => r.id === s.landscape.id || r._id === s.landscape.id)).toBe(true);
    });

    it('round-trips every entity type with all field types intact', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      expect(await repo.landscapes.get(s.landscape.id)).toEqual(s.landscape);
      expect(byId(await repo.objects.list(s.landscape.id))).toEqual(byId(s.objects));
      expect(byId(await repo.connections.list(s.landscape.id))).toEqual(byId(s.connections));
      expect(byId(await repo.diagrams.list(s.landscape.id))).toEqual(byId(s.diagrams));
      expect(byId(await repo.diagramObjects.list(s.landscape.id))).toEqual(byId(s.diagramObjects));
      expect(byId(await repo.diagramConnections.list(s.landscape.id))).toEqual(
        byId(s.diagramConnections),
      );
      expect(byId(await repo.flows.list(s.landscape.id))).toEqual(byId(s.flows));
      expect(byId(await repo.environments.list(s.landscape.id))).toEqual(byId(s.environments));
      expect(byId(await repo.pipelines.list(s.landscape.id))).toEqual(byId(s.pipelines));
      expect(byId(await repo.deployments.list(s.landscape.id))).toEqual(byId(s.deployments));
      expect(s.hosts.length).toBeGreaterThan(0);
      expect(byId(await repo.hosts.list(s.landscape.id))).toEqual(byId(s.hosts));
      expect(s.links.length).toBe(2);
      expect(byId(await repo.landscapeLinks.list(s.landscape.id))).toEqual(byId(s.links));
    });

    it('stores connected instances (not part of any landscape)', async () => {
      const now = new Date().toISOString();
      const peer = {
        id: uuidv7(),
        name: 'Partner "archlens"',
        url: 'https://partner.example.com/',
        ourSecretHash: 'a'.repeat(64),
        theirSecret: 'b'.repeat(43),
        status: 'connected' as const,
        note: '',
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      };
      await repo.peers.insert([peer]);
      expect(await repo.peers.get(peer.id)).toEqual(peer);
      expect((await repo.peers.list()).some((p) => p.id === peer.id)).toBe(true);
      expect(await repo.peers.update({ ...peer, status: 'closed', note: 'closed by them' })).toBe(
        true,
      );
      expect((await repo.peers.get(peer.id))!.status).toBe('closed');
      await repo.peers.delete([peer.id]);
      expect(await repo.peers.get(peer.id)).toBeUndefined();
    });

    it('stores instance settings with long keys and JSON values', async () => {
      const now = new Date().toISOString();
      const key = `user:${'a'.repeat(300)}@example.com`;
      const setting = { id: key, value: { role: 'architect', name: 'Ä "quoted"' }, updatedAt: now };
      const sharing = {
        id: 'sharing:x',
        value: { peers: ['p1'], hiddenObjectIds: ['o1', 'o2'] },
        updatedAt: now,
      };
      await repo.settings.insert([setting, sharing]);
      expect(await repo.settings.get(key)).toEqual(setting);
      expect((await repo.settings.list()).map((r) => r.id)).toEqual(
        expect.arrayContaining([key, 'sharing:x']),
      );
      expect(await repo.settings.update({ ...setting, value: { role: 'viewer' } })).toBe(true);
      expect((await repo.settings.get(key))!.value).toEqual({ role: 'viewer' });
      await repo.settings.delete([key, 'sharing:x']);
      expect(await repo.settings.get(key)).toBeUndefined();
    });

    it('keeps a landscape history: large commits, newest first, paged, removed with it', async () => {
      const s = sampleLandscape('History');
      await insertSnapshot(repo, s);
      const big = 'x'.repeat(100_000); // more than a MySQL TEXT column holds
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const id = uuidv7();
        ids.push(id);
        await repo.commits.insert([
          {
            id,
            landscapeId: s.landscape.id,
            parentId: ids[i - 1] ?? null,
            authorKey: 'ada@example.com',
            authorName: 'Ada',
            message: `Commit ${i}`,
            changes: [
              {
                entity: 'objects',
                id: s.objects[0]!.id,
                before: null,
                after: { id: s.objects[0]!.id, description: i === 0 ? big : 'small' },
              },
            ],
            truncated: i === 2,
            sealed: i !== 1,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      const page1 = await repo.commits.page(s.landscape.id, 2);
      expect(page1.map((c) => c.message)).toEqual(['Commit 2', 'Commit 1']);
      expect(page1[0]!.truncated).toBe(true);
      expect(page1[1]!.parentId).toBe(ids[0]);
      expect(page1[1]!.sealed).toBe(false);
      const page2 = await repo.commits.page(s.landscape.id, 2, page1[1]!.id);
      expect(page2.map((c) => c.message)).toEqual(['Commit 0']);
      expect(page2[0]!.changes[0]!.after!.description).toBe(big);
      await repo.commits.deleteByLandscape(s.landscape.id);
      expect(await repo.commits.page(s.landscape.id, 10)).toEqual([]);
    });

    it('lists landscapes', async () => {
      const s = sampleLandscape('Listed');
      await insertSnapshot(repo, s);
      const all = await repo.landscapes.list();
      expect(all.map((l) => l.id)).toContain(s.landscape.id);
    });

    it('get returns undefined for unknown ids, getMany skips them', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      expect(await repo.objects.get(uuidv7())).toBeUndefined();
      const many = await repo.objects.getMany([s.objects[0]!.id, uuidv7(), s.objects[1]!.id]);
      expect(many.map((o) => o.id).sort()).toEqual([s.objects[0]!.id, s.objects[1]!.id].sort());
      expect(await repo.objects.getMany([])).toEqual([]);
    });

    it('update replaces a row and reports missing rows', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      const o = s.objects[1]!;
      const changed: ModelObject = {
        ...o,
        name: 'Renamed',
        parentId: null,
        tags: [],
        external: false,
      };
      expect(await repo.objects.update(changed)).toBe(true);
      expect(await repo.objects.get(o.id)).toEqual(changed);
      expect(await repo.objects.update(changed)).toBe(true); // identical values still "exist"
      expect(await repo.objects.update({ ...changed, id: uuidv7() })).toBe(false);
      const p = s.diagramObjects[0]!;
      expect(await repo.diagramObjects.update({ ...p, x: 1.25, y: -3 })).toBe(true);
      expect((await repo.diagramObjects.get(p.id))?.x).toBe(1.25);
    });

    it('rejects duplicate ids on insert', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      await expect(repo.objects.insert([s.objects[0]!])).rejects.toThrow();
    });

    it('deletes by id and by landscape, isolated per landscape', async () => {
      const a = sampleLandscape('A');
      const b = sampleLandscape('B');
      await insertSnapshot(repo, a);
      await insertSnapshot(repo, b);
      await repo.connections.delete([a.connections[0]!.id]);
      expect(await repo.connections.list(a.landscape.id)).toHaveLength(a.connections.length - 1);
      await repo.connections.delete([]);
      await repo.transaction(async (tx) => {
        for (const n of [
          'landscapeLinks',
          'hosts',
          'deployments',
          'pipelines',
          'environments',
          'flows',
          'diagramConnections',
          'diagramObjects',
          'connections',
          'diagrams',
          'objects',
        ] as const) {
          await tx[n].deleteByLandscape(a.landscape.id);
        }
        await tx.landscapes.delete([a.landscape.id]);
      });
      expect(await repo.objects.list(a.landscape.id)).toEqual([]);
      expect(await repo.landscapeLinks.list(a.landscape.id)).toEqual([]);
      expect(await repo.landscapeLinks.list(b.landscape.id)).toHaveLength(b.links.length);
      expect(await repo.landscapes.get(a.landscape.id)).toBeUndefined();
      expect(await repo.objects.list(b.landscape.id)).toHaveLength(b.objects.length);
    });

    it('commits transactions', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      const id = await repo.transaction(async (tx) => {
        const o = { ...s.objects[0]!, id: uuidv7(), name: 'In tx' };
        await tx.objects.insert([o]);
        expect((await tx.objects.get(o.id))?.name).toBe('In tx');
        return o.id;
      });
      expect((await repo.objects.get(id))?.name).toBe('In tx');
    });

    it('rolls back failed transactions (when supported)', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      const doomed = { ...s.objects[0]!, id: uuidv7() };
      await expect(
        repo.transaction(async (tx) => {
          await tx.objects.insert([doomed]);
          await tx.objects.delete([s.objects[1]!.id]);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      if (repo.supportsTransactions) {
        expect(await repo.objects.get(doomed.id)).toBeUndefined();
        expect(await repo.objects.get(s.objects[1]!.id)).toBeDefined();
      }
    });

    it('handles bulk inserts larger than one statement', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      const many = Array.from({ length: 450 }, (_, i) => ({
        ...s.objects[0]!,
        id: uuidv7(),
        name: `Actor ${i}`,
      }));
      await repo.objects.insert(many);
      expect(await repo.objects.list(s.landscape.id)).toHaveLength(s.objects.length + 450);
      expect(await repo.objects.getMany(many.map((m) => m.id))).toHaveLength(450);
      await repo.objects.delete(many.map((m) => m.id));
      expect(await repo.objects.list(s.landscape.id)).toHaveLength(s.objects.length);
    });

    it('serialises concurrent transactions without losing writes', async () => {
      const s = sampleLandscape();
      await insertSnapshot(repo, s);
      const base = s.objects[0]!;
      await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          repo.transaction(async (tx) => {
            await tx.objects.insert([{ ...base, id: uuidv7(), name: `c${i}` }]);
          }),
        ),
      );
      expect(await repo.objects.list(s.landscape.id)).toHaveLength(s.objects.length + 8);
    });

    if (target.reopen) {
      it('persists data across reopen', async () => {
        const s = sampleLandscape('Persisted');
        await insertSnapshot(repo, s);
        repo = await target.reopen!(repo);
        expect(await repo.landscapes.get(s.landscape.id)).toEqual(s.landscape);
        expect(byId(await repo.flows.list(s.landscape.id))).toEqual(byId(s.flows));
        expect(byId(await repo.pipelines.list(s.landscape.id))).toEqual(byId(s.pipelines));
      });
    }
  });
}
