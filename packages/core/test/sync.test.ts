import { describe, expect, it } from 'vitest';
import {
  computeDeliveryView,
  computeDiagramView,
  integrityProblems,
  isModelError,
  SYNC_SPEC_EXAMPLE,
  type SyncSpec,
} from '@archlens/model';
import { createServices } from '../src';
import { contractTargets } from '../../storage/test/targets';

const targets = contractTargets().filter((t) => t.name === 'memory' || t.name === 'sqlite');

for (const target of targets) {
  describe(`declarative sync on ${target.name}`, () => {
    async function setup() {
      const repo = await target.create();
      await repo.migrate();
      const svc = createServices(repo);
      const L = (await svc.landscapes.create({ name: 'Synced' })).data.landscape.id;
      return { svc, L };
    }

    it('creates flows along connections listed in the spec or already there, once', async () => {
      const { svc, L } = await setup();
      const spec: SyncSpec = {
        systems: [
          {
            name: 'Shop',
            apps: [{ name: 'Web' }, { name: 'API' }, { name: 'DB', type: 'store' }],
          },
        ],
        connections: [
          { from: 'Shop/Web', to: 'Shop/API', technology: 'HTTP/JSON' },
          { from: 'Shop/API', to: 'Shop/DB' },
        ],
        flows: [
          {
            name: 'Orders (Web)',
            diagram: 'Shop',
            steps: [
              { from: 'Shop/Web', to: 'Shop/API', description: 'GET /api/orders' },
              { from: 'Shop/API', to: 'Shop/DB' },
              { from: 'Shop/DB', to: 'Shop/Web' },
            ],
          },
        ],
      };
      const first = await svc.landscapes.sync(L, spec);
      expect(first.data.plan.summary).toContain('+ flow Orders (Web) (2 steps)');
      expect(first.data.plan.warnings).toEqual([
        'flow Orders (Web): no connection Shop/DB → Shop/Web; that step is left out',
      ]);
      const s = await svc.landscapes.snapshot(L);
      const shop = s.objects.find((o) => o.name === 'Shop')!;
      const flow = s.flows.find((f) => f.name === 'Orders (Web)')!;
      expect(s.diagrams.find((d) => d.id === flow.diagramId)!.scopeObjectId).toBe(shop.id);
      const ends = flow.steps.map((st) => {
        const c = s.connections.find((x) => x.id === st.connectionId)!;
        return `${s.objects.find((o) => o.id === c.originId)!.name}→${s.objects.find((o) => o.id === c.targetId)!.name} ${st.description}`.trim();
      });
      expect(ends).toEqual(['Web→API GET /api/orders', 'API→DB']);
      const again = await svc.landscapes.sync(L, spec);
      expect(again.data.plan.summary.filter((l) => l.includes('flow'))).toEqual([]);
      expect((await svc.landscapes.snapshot(L)).flows.length).toBe(1);
    });

    it('keeps zones: systems in several, synced once, emptied when a system is deleted', async () => {
      const { svc, L } = await setup();
      const spec: SyncSpec = {
        actors: [{ name: 'Clerk' }],
        systems: [{ name: 'Shop', apps: [{ name: 'Web' }] }, { name: 'Payments' }],
        zones: [
          { name: 'Internal', color: '#0EA5E9', systems: ['Shop', 'Clerk'] },
          { name: 'PCI', color: '#ef4444', systems: ['Shop', 'Payments', 'Shop/Web'] },
        ],
      };
      const first = await svc.landscapes.sync(L, spec);
      expect(first.data.plan.summary).toEqual(
        expect.arrayContaining(['+ zone Internal (2 systems)', '+ zone PCI (2 systems)']),
      );
      expect(first.data.plan.warnings).toEqual([
        'zone PCI: Shop/Web is not a system or person; it is left out',
      ]);
      let s = await svc.landscapes.snapshot(L);
      const id = (n: string) => s.objects.find((o) => o.name === n)!.id;
      const zone = (n: string) => s.zones.find((z) => z.name === n)!;
      expect(zone('Internal').color).toBe('#0ea5e9');
      expect(zone('Internal').objectIds.sort()).toEqual([id('Shop'), id('Clerk')].sort());
      expect(zone('PCI').objectIds.sort()).toEqual([id('Shop'), id('Payments')].sort());
      const again = await svc.landscapes.sync(L, spec);
      expect(again.data.plan.summary.filter((l) => l.includes('zone'))).toEqual([]);
      const specZones = (await svc.landscapes.spec(L)).zones!;
      expect(specZones.map((z) => [z.name, z.color, [...z.systems].sort()])).toEqual([
        ['Internal', '#0ea5e9', ['Clerk', 'Shop']],
        ['PCI', '#ef4444', ['Payments', 'Shop']],
      ]);

      // Through the service: only systems and people, and a deleted system leaves its zones.
      await expect(svc.zones.create(L, { name: 'Bad', objectIds: [id('Web')] })).rejects.toThrow(
        /systems and people/,
      );
      const made = (
        await svc.zones.create(L, { name: 'Ops', color: '#22c55e', objectIds: [id('Payments')] })
      ).data;
      expect(made.objectIds).toEqual([id('Payments')]);
      await svc.objects.delete(id('Payments'));
      s = await svc.landscapes.snapshot(L);
      expect(zone('PCI').objectIds).toEqual([id('Shop')]);
      expect(s.zones.find((z) => z.name === 'Ops')!.objectIds).toEqual([]);
      expect(integrityProblems(s)).toEqual([]);
    });

    it('builds a landscape from a spec, placed on diagrams, and is idempotent', async () => {
      const { svc, L } = await setup();
      const first = await svc.landscapes.sync(L, SYNC_SPEC_EXAMPLE);
      expect(first.data.applied).toBe(true);
      expect(first.data.plan.warnings).toEqual([]);
      const s = await svc.landscapes.snapshot(L);
      expect(integrityProblems(s)).toEqual([]);
      expect(s.objects.map((o) => o.name).sort()).toEqual(
        ['API', 'Customer', 'Order DB', 'Order Service', 'Payment Provider', 'Webshop'].sort(),
      );
      const ctx = s.diagrams.find((d) => d.level === 'context')!;
      expect(computeDiagramView(s, ctx.id)!.nodes).toHaveLength(3);
      const webshop = s.objects.find((o) => o.name === 'Webshop')!;
      const appDiagram = s.diagrams.find((d) => d.scopeObjectId === webshop.id)!;
      expect(
        computeDiagramView(s, appDiagram.id)!
          .nodes.map((n) => n.object.name)
          .sort(),
      ).toEqual(['API', 'Order DB']);
      // placements do not overlap
      const ps = s.diagramObjects.filter((p) => p.diagramId === ctx.id);
      expect(new Set(ps.map((p) => `${p.x},${p.y}`)).size).toBe(ps.length);
      const view = computeDeliveryView(s);
      expect(view.environments.map((e) => e.environment.name)).toEqual(['Staging', 'Production']);
      expect(view.environments[1]!.deployed[0]!.deployment!.url).toBe('https://api.example.com');
      const pay = view.environments[0]!.dependencies.find(
        (d) => d.object.name === 'Payment Provider',
      )!;
      expect(pay.deployment!.url).toBe('https://sandbox.pay.example');
      expect(s.pipelines[0]!.deployProvider).toBe('Argo CD');
      const docker = s.hosts.find((h) => h.name === 'NAS Docker')!;
      expect(s.hosts.find((h) => h.id === docker.parentId)?.name).toBe('Office NAS');
      expect(docker.objectIds.map((id) => s.objects.find((o) => o.id === id)!.name)).toEqual([
        'API',
        'Order DB',
      ]);
      expect(s.hosts.find((h) => h.name === 'Office NAS')!.environmentId).toBe(
        s.environments.find((e) => e.name === 'Staging')!.id,
      );
      const again = await svc.landscapes.sync(L, SYNC_SPEC_EXAMPLE);
      expect(again.data.plan.summary).toEqual([]);
      expect(again.data.applied).toBe(false);
    });

    it('updates only what changed, supports dry runs and prunes inside listed scopes', async () => {
      const { svc, L } = await setup();
      await svc.landscapes.sync(L, SYNC_SPEC_EXAMPLE);
      const next: SyncSpec = {
        systems: [
          {
            name: 'webshop', // matched case-insensitively
            apps: [
              { name: 'API', technologies: ['Node.js', 'Fastify', 'Zod'], components: [] },
              { name: 'Order DB', type: 'store' },
              { name: 'Worker', technologies: ['Go'] },
            ],
          },
        ],
        connections: [{ from: 'Worker', to: 'Order DB', technology: 'SQL' }],
        pipelines: [{ name: 'API CI/CD', ships: ['Webshop/API', 'Webshop/Worker'] }],
      };
      const dry = await svc.landscapes.sync(L, next, { dryRun: true, prune: true });
      expect(dry.data.applied).toBe(false);
      expect(dry.data.plan.summary).toEqual([
        '~ app Webshop/API: technologies',
        '- component Webshop/API/Order Service',
        '+ app Webshop/Worker',
        '+ connection Webshop/Worker → Webshop/Order DB',
        '~ pipeline API CI/CD: ships',
      ]);
      expect((await svc.landscapes.snapshot(L)).objects.some((o) => o.name === 'Worker')).toBe(
        false,
      );
      await svc.landscapes.sync(L, next, { prune: true });
      const s = await svc.landscapes.snapshot(L);
      expect(integrityProblems(s)).toEqual([]);
      expect(s.objects.some((o) => o.name === 'Order Service')).toBe(false);
      expect(s.objects.find((o) => o.name === 'API')!.technologies).toContain('Zod');
      expect(s.pipelines[0]!.objectIds).toHaveLength(2);
      expect(s.pipelines[0]!.stages).toHaveLength(3); // untouched
      // without prune nothing is deleted
      const keep = await svc.landscapes.sync(L, { systems: [{ name: 'Webshop', apps: [] }] });
      expect(keep.data.plan.summary).toEqual([]);
    });

    it('reports unknown references as warnings and rejects invalid specs', async () => {
      const { svc, L } = await setup();
      const r = await svc.landscapes.sync(L, {
        connections: [{ from: 'Nope', to: 'Also nope' }],
        pipelines: [{ name: 'P', stages: [{ name: 'x', environment: 'Mars' }] }],
      });
      expect(r.data.plan.warnings.join('\n')).toMatch(/"Nope" not found/);
      expect(r.data.plan.warnings.join('\n')).toMatch(/environment "Mars" not found/);
      try {
        await svc.landscapes.sync(L, { systems: [{ nmae: 'typo' }] });
        throw new Error('expected failure');
      } catch (e) {
        expect(isModelError(e) && e.code).toBe('VALIDATION');
      }
    });

    it('syncs onto an existing landscape by name (demo)', async () => {
      const { svc } = await setup();
      const demo = (await svc.landscapes.seedDemo()).data.id;
      const r = await svc.landscapes.sync(demo, {
        systems: [
          { name: 'Webshop', apps: [{ name: 'Web App', technologies: ['React', 'Vite'] }] },
        ],
        deployments: [{ environment: 'Staging', object: 'Webshop/API', version: '2026.12.0' }],
      });
      expect(r.data.plan.summary).toEqual([
        '~ app Webshop/Web App: technologies',
        '+ deployment Webshop/API in Staging',
      ]);
      expect(integrityProblems(await svc.landscapes.snapshot(demo))).toEqual([]);
    });

    it('round-trips infrastructure through the spec and moves hosts', async () => {
      const { svc } = await setup();
      const demo = (await svc.landscapes.seedDemo()).data.id;
      const spec = await svc.landscapes.spec(demo);
      expect(spec.hosts!.find((h) => h.name === 'NAS Docker')).toMatchObject({
        parent: 'Office NAS',
        kind: 'container-runtime',
      });
      const same = await svc.landscapes.sync(demo, spec);
      expect(same.data.plan.summary).toEqual([]);
      const r = await svc.landscapes.sync(demo, {
        hosts: [
          { name: 'Backup NAS', kind: 'nas', environment: 'Production' },
          { name: 'Broker container', parent: 'Backup NAS', runs: ['Webshop/Order Queue'] },
          { name: 'Dev cluster', parent: 'Nowhere' },
        ],
      });
      expect(r.data.plan.summary).toEqual(['+ host Backup NAS', '+ host Broker container']);
      expect(r.data.plan.warnings).toEqual([
        'host Dev cluster: parent host "Nowhere" not found (list it under "hosts")',
      ]);
      const s = await svc.landscapes.snapshot(demo);
      expect(integrityProblems(s)).toEqual([]);
      const broker = s.hosts.find((h) => h.name === 'Broker container')!;
      expect(s.hosts.find((h) => h.id === broker.parentId)!.name).toBe('Backup NAS');
      // the queue now has a second production host, so the broker VM is no longer a SPOF for it
      const vm = s.hosts.find((h) => h.name === 'Message broker VM')!;
      const impact = await svc.analysis.impact(demo, { target: { kind: 'host', id: vm.id } });
      expect(impact.services.find((x) => x.object.name === 'Order Queue')!.status).toBe(
        'reduced-capacity',
      );
    });
  });
}
