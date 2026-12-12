import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  computeDiagramView,
  isModelError,
  type LandscapeSnapshot,
  type ModelError,
} from '@archlens/model';
import type { Repository } from '@archlens/storage';
import {
  applyChanges,
  createServices,
  removedRecords,
  type MutationResult,
  type Services,
} from '../src';
import { contractTargets } from '../../storage/test/targets';

const sortById = <T extends { id: string }>(a: T[]) =>
  [...a].sort((x, y) => x.id.localeCompare(y.id));
function normalise(s: LandscapeSnapshot) {
  return {
    landscape: s.landscape,
    objects: sortById(s.objects),
    connections: sortById(s.connections),
    diagrams: sortById(s.diagrams),
    diagramObjects: sortById(s.diagramObjects),
    diagramConnections: sortById(s.diagramConnections),
    flows: sortById(s.flows),
    environments: sortById(s.environments),
    pipelines: sortById(s.pipelines),
    deployments: sortById(s.deployments),
    hosts: sortById(s.hosts),
  };
}

async function expectCode(p: Promise<unknown>, code: ModelError['code']) {
  try {
    await p;
  } catch (e) {
    expect(isModelError(e)).toBe(true);
    expect((e as ModelError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

for (const target of contractTargets().filter((t) => !t.reopen)) {
  describe(`core services on ${target.name}`, () => {
    let repo: Repository;
    let svc: Services;
    /** Client-side mirror kept in sync only through returned change sets. */
    let mirror: LandscapeSnapshot;

    async function track<T>(p: Promise<MutationResult<T>>): Promise<T> {
      const r = await p;
      mirror = applyChanges(mirror, r.changes);
      return r.data;
    }

    beforeAll(async () => {
      repo = await target.create();
      await repo.migrate();
      svc = createServices(repo);
    });
    afterAll(() => repo.close());

    async function fresh() {
      const { data } = await svc.landscapes.create({ name: 'Test' });
      mirror = await svc.landscapes.snapshot(data.landscape.id);
      return data;
    }

    it('creating a landscape creates its context diagram', async () => {
      const { landscape, rootDiagram } = await fresh();
      expect(rootDiagram.level).toBe('context');
      const s = await svc.landscapes.snapshot(landscape.id);
      expect(s.diagrams).toHaveLength(1);
      expect((await svc.landscapes.list()).map((l) => l.id)).toContain(landscape.id);
    });

    it('builds a system, zooms in, adds apps and stores and connects them', async () => {
      const { landscape, rootDiagram } = await fresh();
      const L = landscape.id;
      const sys = await track(
        svc.objects.create(L, {
          type: 'system',
          name: 'Shop',
          placement: { diagramId: rootDiagram.id, x: 0, y: 0 },
        }),
      );
      expect(sys.childDiagram?.level).toBe('app');
      expect(sys.placement?.w).toBeGreaterThan(0);
      const appD = sys.childDiagram!;
      const api = await track(
        svc.objects.create(L, {
          type: 'app',
          name: 'API',
          placement: { diagramId: appD.id, x: 10, y: 10 },
        }),
      );
      const db = await track(
        svc.objects.create(L, {
          type: 'store',
          name: 'DB',
          placement: { diagramId: appD.id, x: 300, y: 10 },
        }),
      );
      expect(api.object.parentId).toBe(sys.object.id);
      expect(db.object.parentId).toBe(sys.object.id);
      expect(api.childDiagram?.level).toBe('component');
      expect(db.childDiagram).toBeNull();
      const conn = await track(
        svc.connections.create(L, {
          originId: api.object.id,
          targetId: db.object.id,
          description: 'reads',
        }),
      );
      const s = await svc.landscapes.snapshot(L);
      expect(normalise(mirror)).toEqual(normalise(s));
      const view = computeDiagramView(s, appD.id)!;
      expect(view.edges.map((e) => e.connection?.id)).toEqual([conn.id]);
    });

    it('renaming an object updates it on every diagram and its child diagram name', async () => {
      const { landscape, rootDiagram } = await fresh();
      const L = landscape.id;
      const user = await track(
        svc.objects.create(L, {
          type: 'actor',
          name: 'User',
          placement: { diagramId: rootDiagram.id, x: 0, y: 0 },
        }),
      );
      const sys = await track(svc.objects.create(L, { type: 'system', name: 'Shop' }));
      await track(
        svc.placements.create(sys.childDiagram!.id, { objectId: user.object.id, x: 5, y: 5 }),
      );
      await track(svc.objects.update(user.object.id, { name: 'Customer' }));
      await track(svc.objects.update(sys.object.id, { name: 'Store' }));
      const s = await svc.landscapes.snapshot(L);
      for (const d of [rootDiagram.id, sys.childDiagram!.id]) {
        const names = computeDiagramView(s, d)!.nodes.map((n) => n.object.name);
        expect(names).toContain('Customer');
      }
      expect(s.diagrams.find((d) => d.scopeObjectId === sys.object.id)!.name).toBe('Store');
      expect(normalise(mirror)).toEqual(normalise(s));
    });

    it('enforces parent, placement and connection rules', async () => {
      const { landscape, rootDiagram } = await fresh();
      const L = landscape.id;
      await expectCode(
        svc.objects.create(L, {
          type: 'app',
          name: 'X',
          placement: { diagramId: rootDiagram.id, x: 0, y: 0 },
        }),
        'INVALID_PLACEMENT',
      );
      await expectCode(svc.objects.create(L, { type: 'app', name: 'Orphan' }), 'INVALID_PARENT');
      await expectCode(svc.objects.create(L, { type: 'bogus', name: 'X' }), 'VALIDATION');
      await expectCode(svc.objects.create(L, { type: 'actor', name: '' }), 'VALIDATION');
      const sys = (await svc.objects.create(L, { type: 'system', name: 'S' })).data;
      const app = (await svc.objects.create(L, { type: 'app', name: 'A', parentId: sys.object.id }))
        .data;
      await expectCode(
        svc.connections.create(L, { originId: app.object.id, targetId: sys.object.id }),
        'INVALID_CONNECTION',
      );
      await expectCode(
        svc.objects.update(sys.object.id, { parentId: app.object.id }),
        'INVALID_PARENT',
      );
      await expectCode(
        svc.placements.create(rootDiagram.id, { objectId: app.object.id, x: 0, y: 0 }),
        'INVALID_PLACEMENT',
      );
      await svc.placements.create(rootDiagram.id, { objectId: sys.object.id, x: 0, y: 0 });
      await expectCode(
        svc.placements.create(rootDiagram.id, { objectId: sys.object.id, x: 0, y: 0 }),
        'CONFLICT',
      );
      await expectCode(
        svc.objects.update('00000000-0000-7000-8000-000000000000', { name: 'x' }),
        'NOT_FOUND',
      );
    });

    it('deleting from the model cascades atomically; restore brings everything back', async () => {
      const seeded = (await svc.landscapes.seedDemo()).data;
      mirror = await svc.landscapes.snapshot(seeded.id);
      const before = mirror;
      const webshop = before.objects.find((o) => o.name === 'Webshop')!;
      const r = await svc.objects.delete(webshop.id);
      const removed = removedRecords(mirror, r.changes);
      mirror = applyChanges(mirror, r.changes);
      const after = await svc.landscapes.snapshot(seeded.id);
      expect(normalise(mirror)).toEqual(normalise(after));
      expect(after.objects.some((o) => o.parentId === webshop.id)).toBe(false);
      expect(after.objects.map((o) => o.name)).not.toContain('Order Service');
      expect(after.diagrams.some((d) => d.scopeObjectId === webshop.id)).toBe(false);
      expect(after.diagrams).toHaveLength(3); // context + the two external systems
      const conns = new Set(after.connections.map((c) => c.id));
      for (const f of after.flows)
        for (const st of f.steps) expect(conns.has(st.connectionId)).toBe(true);
      // the context diagram keeps the other systems
      expect(
        computeDiagramView(after, after.diagrams.find((d) => d.level === 'context')!.id)!.nodes,
      ).toHaveLength(4);

      // delivery data follows the model: apps leave their pipelines, their deployments go
      expect(after.pipelines.flatMap((p) => p.objectIds)).toEqual([]);
      expect(after.deployments.map((d) => d.objectId).sort()).toEqual(
        before.objects
          .filter((o) => o.name === 'Payment Provider' || o.name === 'Email Service')
          .flatMap((o) => before.deployments.filter((d) => d.objectId === o.id))
          .map((d) => d.objectId)
          .sort(),
      );

      const flowsBefore = before.flows.filter((f) => !r.changes.remove.flows?.includes(f.id));
      const updatedPipelines = new Set((r.changes.upsert.pipelines ?? []).map((p) => p.id));
      // infrastructure follows too: hosts no longer list the deleted apps
      const updatedHosts = new Set((r.changes.upsert.hosts ?? []).map((h) => h.id));
      expect(updatedHosts.size).toBeGreaterThan(0);
      for (const h of after.hosts)
        for (const id of h.objectIds) expect(after.objects.some((o) => o.id === id)).toBe(true);
      await track(
        svc.landscapes.restore(seeded.id, {
          ...removed,
          flows: [...(removed.flows ?? []), ...flowsBefore],
          pipelines: before.pipelines.filter((p) => updatedPipelines.has(p.id)),
          hosts: before.hosts.filter((h) => updatedHosts.has(h.id)),
        }),
      );
      expect(normalise(await svc.landscapes.snapshot(seeded.id))).toEqual(
        normalise({ ...before, landscape: after.landscape }),
      );
      await expectCode(svc.landscapes.restore(seeded.id, removed), 'CONFLICT');
    });

    it('manages environments, pipelines and deployment details', async () => {
      const { landscape } = await fresh();
      const L = landscape.id;
      const sys = await track(svc.objects.create(L, { type: 'system', name: 'Shop' }));
      const app = await track(
        svc.objects.create(L, { type: 'app', name: 'API', parentId: sys.object.id }),
      );
      const stg = await track(svc.environments.create(L, { name: 'Staging' }));
      const prod = await track(svc.environments.create(L, { name: 'Production' }));
      expect([stg.position, prod.position]).toEqual([0, 1]);
      const p = await track(
        svc.pipelines.create(L, {
          name: 'CI',
          repository: 'https://github.com/acme/shop',
          objectIds: [app.object.id, app.object.id],
          stages: [{ name: 'Build' }, { name: 'Deploy', environmentId: stg.id }],
        }),
      );
      expect(p.objectIds).toEqual([app.object.id]);
      expect(p.stages[1]!.environmentId).toBe(stg.id);
      expect(p.deployProvider).toBe(''); // the CI system deploys unless a CD system is named
      const split = await track(
        svc.pipelines.update(p.id, { provider: 'Jenkins', deployProvider: 'Octopus Deploy' }),
      );
      expect([split.provider, split.deployProvider]).toEqual(['Jenkins', 'Octopus Deploy']);
      await expectCode(
        svc.pipelines.create(L, {
          name: 'Bad',
          objectIds: ['00000000-0000-7000-8000-000000000000'],
        }),
        'NOT_FOUND',
      );
      await expectCode(
        svc.pipelines.update(p.id, {
          stages: [{ name: 'x', environmentId: '00000000-0000-7000-8000-000000000000' }],
        }),
        'NOT_FOUND',
      );
      await track(
        svc.pipelines.update(p.id, {
          stages: [...p.stages, { name: 'Release', environmentId: prod.id, manual: true }],
        }),
      );
      const d = await track(
        svc.deployments.create(L, {
          environmentId: prod.id,
          objectId: app.object.id,
          url: 'https://x',
        }),
      );
      await expectCode(
        svc.deployments.create(L, { environmentId: prod.id, objectId: app.object.id }),
        'CONFLICT',
      );
      await track(svc.deployments.update(d.id, { version: '1.0.0' }));
      let view = await svc.delivery.view(L);
      expect(view.environments.map((e) => [e.environment.name, e.deployed.length])).toEqual([
        ['Staging', 1],
        ['Production', 1],
      ]);
      expect(view.environments[1]!.deployed[0]!.deployment!.version).toBe('1.0.0');

      // deleting an environment unlinks stages and drops its deployment details
      await track(svc.environments.delete(prod.id));
      expect(normalise(mirror)).toEqual(normalise(await svc.landscapes.snapshot(L)));
      expect(mirror.deployments).toEqual([]);
      expect(mirror.pipelines[0]!.stages.map((st) => st.environmentId)).toEqual([
        null,
        stg.id,
        null,
      ]);
      view = await svc.delivery.view(L);
      expect(view.environments).toHaveLength(1);
      await track(svc.pipelines.delete(p.id));
      expect(mirror.pipelines).toEqual([]);
    });

    it('manages infrastructure hosts and analyses impact', async () => {
      const { landscape } = await fresh();
      const L = landscape.id;
      const sys = await track(svc.objects.create(L, { type: 'system', name: 'Shop' }));
      const api = await track(
        svc.objects.create(L, { type: 'app', name: 'API', parentId: sys.object.id }),
      );
      const db = await track(
        svc.objects.create(L, { type: 'store', name: 'DB', parentId: sys.object.id }),
      );
      await track(svc.connections.create(L, { originId: api.object.id, targetId: db.object.id }));
      const prod = await track(svc.environments.create(L, { name: 'Production' }));
      const nas = await track(
        svc.hosts.create(L, { name: 'NAS', kind: 'nas', environmentId: prod.id }),
      );
      const docker = await track(
        svc.hosts.create(L, {
          name: 'Docker',
          kind: 'container-runtime',
          parentId: nas.id,
          objectIds: [api.object.id, db.object.id, api.object.id],
        }),
      );
      expect(docker.objectIds).toEqual([api.object.id, db.object.id]);
      expect(docker.position).toBe(1);
      await expectCode(svc.hosts.update(nas.id, { parentId: docker.id }), 'VALIDATION');
      await expectCode(svc.hosts.update(nas.id, { parentId: nas.id }), 'VALIDATION');
      await expectCode(
        svc.hosts.create(L, { name: 'X', objectIds: ['00000000-0000-7000-8000-000000000000'] }),
        'NOT_FOUND',
      );
      await expectCode(
        svc.hosts.create(L, {
          name: 'X',
          environmentId: '00000000-0000-7000-8000-000000000000',
        }),
        'NOT_FOUND',
      );

      const impact = await svc.analysis.impact(L, { target: { kind: 'host', id: nas.id } });
      expect(
        impact.services
          .filter((s) => s.status === 'down')
          .map((s) => s.object.name)
          .sort(),
      ).toEqual(['API', 'DB']);
      const slow = await svc.analysis.impact(L, {
        target: { kind: 'object', id: db.object.id },
        mode: 'slow',
      });
      expect(slow.services.find((s) => s.object.name === 'API')!.status).toBe('slowed');
      await expectCode(
        svc.analysis.impact(L, { target: { kind: 'host', id: api.object.id } }),
        'NOT_FOUND',
      );
      const rep = await svc.analysis.resilience(L);
      expect(rep.risks[0]!.target.name).toBe('NAS');

      // deleting an object or environment unlinks it from hosts; deleting a host takes nested ones
      await track(svc.objects.delete(db.object.id));
      expect(mirror.hosts.find((h) => h.id === docker.id)!.objectIds).toEqual([api.object.id]);
      await track(svc.environments.delete(prod.id));
      expect(mirror.hosts.find((h) => h.id === nas.id)!.environmentId).toBeNull();
      await track(svc.hosts.delete(nas.id));
      expect(mirror.hosts).toEqual([]);
      expect(normalise(mirror)).toEqual(normalise(await svc.landscapes.snapshot(L)));
      expect(mirror.objects.some((o) => o.id === api.object.id)).toBe(true);
    });

    it('moves, hides and removes placements without touching the model', async () => {
      const seeded = (await svc.landscapes.seedDemo()).data;
      mirror = await svc.landscapes.snapshot(seeded.id);
      const ctx = mirror.diagrams.find((d) => d.level === 'context')!;
      const placement = mirror.diagramObjects.find((p) => p.diagramId === ctx.id)!;
      await track(svc.placements.move(ctx.id, { moves: [{ id: placement.id, x: 123.5, y: -4 }] }));
      const conn = mirror.connections.find((c) => c.description === 'Delivers emails')!;
      await track(
        svc.diagrams.setConnectionVisibility(ctx.id, { connectionId: conn.id, hidden: true }),
      );
      expect(
        computeDiagramView(mirror, ctx.id)!.edges.some((e) => e.connection?.id === conn.id),
      ).toBe(false);
      await track(
        svc.diagrams.setConnectionVisibility(ctx.id, { connectionId: conn.id, hidden: false }),
      );
      expect(
        computeDiagramView(mirror, ctx.id)!.edges.some((e) => e.connection?.id === conn.id),
      ).toBe(true);
      // Bending keeps visibility; showing again keeps the bend.
      await track(
        svc.diagrams.setConnectionVisibility(ctx.id, {
          connectionId: conn.id,
          bendX: 40,
          bendY: -25,
        }),
      );
      const dc = mirror.diagramConnections.find((d) => d.connectionId === conn.id)!;
      expect([dc.hidden, dc.bendX, dc.bendY]).toEqual([false, 40, -25]);
      expect(
        computeDiagramView(mirror, ctx.id)!.edges.find((e) => e.connection?.id === conn.id)!.bend,
      ).toEqual({ x: 40, y: -25 });
      const objectCount = mirror.objects.length;
      await track(svc.placements.delete(placement.id));
      expect(mirror.objects).toHaveLength(objectCount);
      expect(normalise(mirror)).toEqual(normalise(await svc.landscapes.snapshot(seeded.id)));
      await expectCode(
        svc.placements.move(ctx.id, { moves: [{ id: placement.id, x: 0, y: 0 }] }),
        'NOT_FOUND',
      );
    });

    it('manages flows and strips steps of deleted connections', async () => {
      const seeded = (await svc.landscapes.seedDemo()).data;
      mirror = await svc.landscapes.snapshot(seeded.id);
      const ctx = mirror.diagrams.find((d) => d.level === 'context')!;
      const [c1, c2] = mirror.connections;
      const flow = await track(
        svc.flows.create(seeded.id, {
          diagramId: ctx.id,
          name: 'New flow',
          steps: [{ connectionId: c1!.id, description: 'a' }, { connectionId: c2!.id }],
        }),
      );
      expect(flow.steps).toHaveLength(2);
      await track(
        svc.flows.update(flow.id, {
          name: 'Renamed',
          steps: [{ connectionId: c2!.id, description: 'b' }],
        }),
      );
      await track(svc.connections.delete(c2!.id));
      expect(mirror.flows.find((f) => f.id === flow.id)!.steps).toEqual([]);
      await expectCode(
        svc.flows.create(seeded.id, {
          diagramId: ctx.id,
          name: 'x',
          steps: [{ connectionId: c2!.id }],
        }),
        'NOT_FOUND',
      );
      await track(svc.flows.delete(flow.id));
      expect(normalise(mirror)).toEqual(normalise(await svc.landscapes.snapshot(seeded.id)));
    });

    it('exports and re-imports a landscape with fresh ids', async () => {
      const seeded = (await svc.landscapes.seedDemo()).data;
      const doc = await svc.landscapes.export(seeded.id);
      const imported = (
        await svc.landscapes.import(JSON.parse(JSON.stringify(doc)), { name: 'Copy' })
      ).data;
      expect(imported.id).not.toBe(seeded.id);
      expect(imported.name).toBe('Copy');
      const s = await svc.landscapes.snapshot(imported.id);
      expect(s.objects).toHaveLength(doc.objects.length);
      expect(s.flows.map((f) => f.steps.length)).toEqual(doc.flows.map((f) => f.steps.length));
      expect(s.pipelines).toHaveLength(doc.pipelines.length);
      expect(s.deployments).toHaveLength(doc.deployments.length);
      expect((await svc.delivery.view(imported.id)).environments).toHaveLength(3);
      await expectCode(svc.landscapes.import({ format: 'nope' }), 'IMPORT_INVALID');
    });

    it('deletes a whole landscape', async () => {
      const seeded = (await svc.landscapes.seedDemo()).data;
      await svc.landscapes.delete(seeded.id);
      await expectCode(svc.landscapes.get(seeded.id), 'NOT_FOUND');
      expect(await repo.objects.list(seeded.id)).toEqual([]);
    });
  });
}

describe('seedDemoIfEmpty', () => {
  it('seeds exactly once', async () => {
    const { MemoryRepository } = await import('../../storage/src/memory');
    const svc = createServices(new MemoryRepository());
    expect(await svc.landscapes.seedDemoIfEmpty()).not.toBeNull();
    expect(await svc.landscapes.seedDemoIfEmpty()).toBeNull();
    expect((await svc.landscapes.list()).map((l) => l.name)).toEqual([
      'Webshop',
      'Back office',
      'Retail Group',
    ]);
  });
});
