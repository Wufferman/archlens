import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  computeImpact,
  computeResilience,
  hostSubtree,
  parseExportDocument,
  remapSnapshot,
  toExportDocument,
  integrityProblems,
  isAsyncConnection,
  planEnvironmentDeletion,
  planHostDeletion,
  planObjectDeletion,
  SnapshotBuilder,
  upgradeExportDocument,
  EXPORT_VERSION,
} from '../src';

/**
 * user → web → api(checkout component) → db
 *                  api → queue (AMQP) ← worker → payments (external)
 */
function setup() {
  const b = new SnapshotBuilder();
  const user = b.object('actor', 'User');
  const shop = b.object('system', 'Shop');
  const web = b.object('app', 'Web', { parent: shop });
  const api = b.object('app', 'API', { parent: shop });
  const checkout = b.object('component', 'Checkout', { parent: api });
  const db = b.object('store', 'DB', { parent: shop });
  const queue = b.object('store', 'Queue', { parent: shop });
  const worker = b.object('app', 'Worker', { parent: shop });
  const pay = b.object('system', 'Payments', { external: true });
  const cUse = b.connect(user, web, 'uses', 'HTTPS');
  const cCall = b.connect(web, checkout, 'calls', 'HTTPS');
  const cWrite = b.connect(checkout, db, 'writes', 'SQL');
  const cPub = b.connect(api, queue, 'publishes', 'AMQP');
  b.connect(worker, queue, 'consumes', 'AMQP');
  const cCharge = b.connect(worker, pay, 'charges', 'HTTPS');
  const cMail = b.connect(pay, user, 'sends receipts', 'Email');
  b.flow(b.rootDiagram, 'Checkout', [
    [cUse, 'open'],
    [cCall, 'buy'],
    [cWrite, 'store'],
  ]);
  b.flow(b.rootDiagram, 'Payment', [
    [cPub, 'enqueue'],
    [cCharge, 'charge'],
    [cMail, 'receipt'],
  ]);
  const prod = b.environment('Production');
  const stg = b.environment('Staging');
  prod.position = 2;
  stg.position = 1;
  const nas = b.host('NAS', { kind: 'nas', environment: stg });
  const docker = b.host('Docker', { kind: 'container-runtime', parent: nas, runs: [web, api, db] });
  const k8s = b.host('Cluster', { kind: 'cluster', environment: prod, runs: [web, api, worker] });
  const web2 = b.host('Web failover', { environment: prod, runs: [web] });
  const dbHost = b.host('DB server', { environment: prod, runs: [db, queue] });
  return {
    b,
    s: b.build(),
    user,
    web,
    api,
    checkout,
    db,
    queue,
    worker,
    pay,
    nas,
    docker,
    k8s,
    web2,
    dbHost,
  };
}

const statusOf = (r: ReturnType<typeof computeImpact>, name: string) =>
  r.services.find((s) => s.object.name === name)?.status;

describe('impact analysis', () => {
  it('follows dependencies up the call chain when a service goes down', () => {
    const { s, db } = setup();
    const r = computeImpact(s, { kind: 'object', id: db.id }, 'down');
    expect(statusOf(r, 'DB')).toBe('down');
    expect(statusOf(r, 'API')).toBe('loses-dependency'); // via its Checkout component
    expect(statusOf(r, 'Web')).toBe('indirect');
    expect(r.services.find((x) => x.object.name === 'Web')!.path).toEqual(['Web', 'API', 'DB']);
    expect(statusOf(r, 'Worker')).toBeUndefined(); // the worker does not use the DB
    expect(r.actors.map((a) => a.name)).toEqual(['User']);
    expect(r.flows.map((f) => [f.flow.name, f.status, f.steps])).toEqual([
      ['Checkout', 'broken', [3]],
      ['Payment', 'degraded', [1]],
    ]);
    expect(r.summary).toBe(
      'If DB goes down: 1 service down, 2 dependent services affected, 2 flows hit (1 broken), 1 user group affected.',
    );
  });

  it('lets asynchronous links absorb slowness', () => {
    const { s, queue } = setup();
    const slow = computeImpact(s, { kind: 'object', id: queue.id }, 'slow');
    expect(statusOf(slow, 'Queue')).toBe('slow');
    expect(statusOf(slow, 'API')).toBe('backlog');
    expect(statusOf(slow, 'Worker')).toBe('backlog');
    expect(statusOf(slow, 'Web')).toBeUndefined(); // the backlog does not slow the web shop
    const down = computeImpact(s, { kind: 'object', id: queue.id }, 'down');
    expect(statusOf(down, 'Web')).toBe('indirect');
  });

  it('passes slowness through synchronous chains', () => {
    const { s, db } = setup();
    const r = computeImpact(s, { kind: 'object', id: db.id }, 'slow');
    expect(statusOf(r, 'API')).toBe('slowed');
    expect(statusOf(r, 'Web')).toBe('slowed');
  });

  it('never travels through people', () => {
    const { s, pay } = setup();
    const r = computeImpact(s, { kind: 'object', id: pay.id }, 'down');
    // Payments emails the user, and the user uses Web: Web must not depend on Payments.
    expect(statusOf(r, 'Web')).toBeUndefined();
    expect(statusOf(r, 'Worker')).toBe('loses-dependency');
    expect(r.actors.map((a) => a.name)).toEqual(['User']); // receives the receipts
  });

  it('takes a whole system down with its services, and a component with its app', () => {
    const { s, checkout, b } = setup();
    const shop = s.objects.find((o) => o.name === 'Shop')!;
    const r = computeImpact(s, { kind: 'object', id: shop.id }, 'down');
    expect(
      r.services
        .filter((x) => x.status === 'down')
        .map((x) => x.object.name)
        .sort(),
    ).toEqual(['API', 'DB', 'Queue', 'Shop', 'Web', 'Worker']);
    expect(statusOf(computeImpact(s, { kind: 'object', id: checkout.id }), 'API')).toBe('down');
    expect(b).toBeTruthy();
  });

  it('knows about redundancy and nesting in infrastructure', () => {
    const { s, k8s, nas, dbHost } = setup();
    // The cluster runs Web, API and Worker; Web also runs on the failover host.
    const cluster = computeImpact(s, { kind: 'host', id: k8s.id });
    expect(cluster.environment?.name).toBe('Production');
    expect(statusOf(cluster, 'Web')).toBe('reduced-capacity');
    expect(statusOf(cluster, 'API')).toBe('down');
    expect(statusOf(cluster, 'Worker')).toBe('down');
    // Staging is a separate environment: its hosts do not count as failover for production.
    const nasDown = computeImpact(s, { kind: 'host', id: nas.id });
    expect(nasDown.hosts.map((h) => h.name)).toEqual(['NAS', 'Docker']);
    expect(statusOf(nasDown, 'Web')).toBe('down');
    expect(statusOf(computeImpact(s, { kind: 'host', id: dbHost.id }), 'Queue')).toBe('down');
  });

  it('classifies asynchronous connections', () => {
    const { s } = setup();
    const byDesc = (d: string) => s.connections.find((c) => c.description === d)!;
    expect(isAsyncConnection(byDesc('publishes'))).toBe(true);
    expect(isAsyncConnection(byDesc('sends receipts'))).toBe(true);
    expect(isAsyncConnection(byDesc('writes'))).toBe(false);
  });
});

describe('resilience report', () => {
  it('ranks single points of failure, production first', () => {
    const { s } = setup();
    const rep = computeResilience(s);
    const names = rep.risks.map((r) => r.target.name);
    expect(names.indexOf('DB server')).toBeLessThan(names.indexOf('NAS'));
    expect(names).not.toContain('Docker'); // same outage as its NAS, reported once
    expect(names).not.toContain('Web failover'); // Web keeps running on the cluster
    const dbServer = rep.risks.find((r) => r.target.name === 'DB server')!;
    expect(dbServer.singlePointOfFailure).toBe(true);
    expect(dbServer.reasons[0]).toBe('takes down DB, Queue');
    expect(
      rep.singleHosted.find((x) => x.object.name === 'API' && x.environment?.name === 'Production')
        ?.host.name,
    ).toBe('Cluster');
    expect(
      rep.singleHosted.some((x) => x.object.name === 'Web' && x.environment?.name === 'Production'),
    ).toBe(false);
    expect(rep.unplaced).toEqual([]);
  });

  it('recognises production by name even when another environment comes later', () => {
    const { b } = setup();
    const qa = b.environment('QA');
    qa.position = 3; // after Production in promotion order
    const rep = computeResilience(b.build());
    expect(rep.risks[0]!.environment?.name).toBe('Production');
    const qaWeight = rep.risks.find((r) => r.environment?.name === 'Staging')?.weight;
    expect(qaWeight).toBe(0.25); // QA 0.5, Staging 0.25
  });

  it('reports what is not placed anywhere and what nothing uses', () => {
    const b = new SnapshotBuilder();
    const sys = b.object('system', 'Tools');
    b.object('app', 'Lonely', { parent: sys });
    const rep = computeResilience(b.build());
    expect(rep.unplaced.map((o) => o.name)).toEqual(['Lonely']);
    expect(rep.isolated.map((o) => o.name)).toEqual(['Lonely']);
  });

  it('works on the demo: production storefront has failover, the broker VM does not', () => {
    const s = buildDemoLandscape();
    const host = (n: string) => s.hosts.find((h) => h.name === n)!;
    const hotel = computeImpact(s, { kind: 'host', id: host('Hosting provider').id });
    expect(statusOf(hotel, 'Web App')).toBe('reduced-capacity');
    expect(hotel.flows).toEqual([]);
    const broker = computeImpact(s, { kind: 'host', id: host('Message broker VM').id });
    expect(statusOf(broker, 'Order Queue')).toBe('down');
    expect(broker.flows.some((f) => f.status === 'broken')).toBe(true);
    const rep = computeResilience(s);
    expect(rep.risks[0]!.environment?.name).toBe('Production');
  });
});

describe('infrastructure data', () => {
  it('cascades object, environment and host deletions', () => {
    const { s, web, nas, docker, k8s } = setup();
    const plan = planObjectDeletion(s, web.id);
    expect(plan.hostUpdates.map((h) => h.name).sort()).toEqual([
      'Cluster',
      'Docker',
      'Web failover',
    ]);
    expect(plan.hostUpdates.every((h) => !h.objectIds.includes(web.id))).toBe(true);
    const prod = s.environments.find((e) => e.name === 'Production')!;
    const envPlan = planEnvironmentDeletion(s, prod.id);
    expect(envPlan.hostUpdates.every((h) => h.environmentId === null)).toBe(true);
    expect(envPlan.hostUpdates).toHaveLength(3);
    expect(planHostDeletion(s, nas.id).hostIds).toEqual([nas.id, docker.id]);
    expect(hostSubtree(k8s.id, s.hosts)).toHaveLength(1);
  });

  it('round-trips through export/import and catches broken references', () => {
    const { s, nas } = setup();
    expect(integrityProblems(s)).toEqual([]);
    const doc = toExportDocument(s);
    expect(doc.version).toBe(EXPORT_VERSION);
    const back = remapSnapshot(parseExportDocument(JSON.parse(JSON.stringify(doc))));
    expect(back.hosts).toHaveLength(s.hosts.length);
    const docker = back.hosts.find((h) => h.name === 'Docker')!;
    expect(back.hosts.find((h) => h.id === docker.parentId)?.name).toBe('NAS');
    expect(docker.id).not.toBe(s.hosts.find((h) => h.name === 'Docker')!.id);

    const cyclic = structuredClone(s);
    cyclic.hosts.find((h) => h.id === nas.id)!.parentId = cyclic.hosts.find(
      (h) => h.name === 'Docker',
    )!.id;
    expect(integrityProblems(cyclic).some((p) => p.includes('cycle'))).toBe(true);
  });

  it('upgrades a v3 export by giving pipelines an empty CD system', () => {
    const v3 = JSON.parse(JSON.stringify({ ...toExportDocument(setup().s), version: 3 }));
    v3.pipelines = [{ name: 'CI', provider: 'GitHub Actions' }];
    const up = upgradeExportDocument(v3) as { version: number; pipelines: unknown[] };
    expect(up.version).toBe(EXPORT_VERSION);
    expect(up.pipelines).toEqual([{ deployProvider: '', name: 'CI', provider: 'GitHub Actions' }]);
  });

  it('upgrades a v2 export by adding an empty infrastructure list', () => {
    const v2 = { ...toExportDocument(setup().s), version: 2 } as Record<string, unknown>;
    delete v2.hosts;
    expect((upgradeExportDocument(v2) as { hosts: unknown[]; version: number }).hosts).toEqual([]);
  });
});
