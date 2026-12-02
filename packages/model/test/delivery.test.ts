import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  computeDeliveryView,
  integrityProblems,
  planEnvironmentDeletion,
  planObjectDeletion,
  repositoryLabel,
  SnapshotBuilder,
} from '../src';

function setup() {
  const b = new SnapshotBuilder();
  const user = b.object('actor', 'User');
  const shop = b.object('system', 'Shop');
  const web = b.object('app', 'Web', { parent: shop });
  const api = b.object('app', 'API', { parent: shop });
  const db = b.object('store', 'DB', { parent: shop });
  const search = b.object('system', 'Search');
  const index = b.object('app', 'Indexer', { parent: search });
  const pay = b.object('system', 'Payments', { external: true });
  const comp = b.object('component', 'Checkout', { parent: api });
  b.connect(user, web, 'uses');
  b.connect(web, api, 'calls');
  b.connect(comp, db, 'writes');
  b.connect(comp, pay, 'charges');
  b.connect(api, index, 'queries');
  b.connect(shop, pay, 'system-level');
  const stg = b.environment('Staging');
  const prod = b.environment('Production');
  const p = b.pipeline('Shop', {
    repository: 'https://github.com/acme/shop.git',
    objects: [web, api],
    stages: [
      ['Build', null],
      ['Staging', stg],
      ['Prod', prod, true],
    ],
  });
  b.pipeline('Search', {
    repository: 'git@github.com:acme/search.git',
    objects: [index],
    stages: [['Prod', prod]],
  });
  b.deployment(prod, pay, { url: 'https://live.pay' });
  b.deployment(stg, db, { notes: 'container' });
  return { b, s: b.build(), web, api, db, index, pay, user, stg, prod, p, comp };
}

describe('delivery view', () => {
  it('derives deployments from pipelines and explicit records', () => {
    const { s } = setup();
    const v = computeDeliveryView(s);
    expect(v.environments.map((e) => e.environment.name)).toEqual(['Staging', 'Production']);
    const [stg, prod] = v.environments;
    expect(stg!.deployed.map((d) => d.object.name)).toEqual(['API', 'DB', 'Web']);
    expect(prod!.deployed.map((d) => d.object.name)).toEqual(['API', 'Indexer', 'Web']);
    expect(stg!.deployed.find((d) => d.object.name === 'DB')!.pipelines).toEqual([]);
  });

  it('derives what each environment talks to, including via components and systems', () => {
    const { s } = setup();
    const [stg, prod] = computeDeliveryView(s).environments;
    // staging: DB is internal; Indexer is not deployed there (only prod); Payments external.
    expect(stg!.dependencies.map((d) => [d.object.name, d.external])).toEqual([
      ['Indexer', false],
      ['Payments', true],
    ]);
    const indexer = stg!.dependencies[0]!;
    expect(indexer.deployedIn.map((e) => e.name)).toEqual(['Production']);
    const pay = stg!.dependencies[1]!;
    expect(pay.from.map((f) => f.name).sort()).toEqual(['API', 'Shop']);
    expect(pay.deployment).toBeNull();
    // production: DB is not deployed (no pipeline/record) -> dependency; Indexer internal.
    expect(prod!.dependencies.map((d) => d.object.name)).toEqual(['DB', 'Payments']);
    expect(prod!.dependencies[1]!.deployment!.url).toBe('https://live.pay');
    expect(stg!.users.map((u) => u.name)).toEqual(['User']);
  });

  it('groups pipelines by repository and lists undeployed internal apps/stores', () => {
    const { b, s } = setup();
    const v = computeDeliveryView(s);
    expect(v.repositories.map((r) => r.repository)).toEqual([
      'git@github.com:acme/search.git',
      'https://github.com/acme/shop.git',
    ]);
    expect(
      v.repositories[1]!.pipelines[0]!.stages.map((st) => st.environment?.name ?? null),
    ).toEqual([null, 'Staging', 'Production']);
    expect(v.undeployed).toEqual([]);
    const shop = s.objects.find((o) => o.name === 'Shop')!;
    b.object('app', 'Cron', { parent: shop });
    expect(computeDeliveryView(b.build()).undeployed.map((o) => o.name)).toEqual(['Cron']);
    expect(repositoryLabel('https://github.com/acme/shop.git')).toBe('github.com/acme/shop');
    expect(repositoryLabel('git@github.com:acme/search.git')).toBe('github.com/acme/search');
  });

  it('cascades object and environment deletion into delivery data', () => {
    const { s, api, prod, pay } = setup();
    const plan = planObjectDeletion(s, api.id);
    expect(plan.pipelineUpdates).toHaveLength(1);
    expect(plan.pipelineUpdates[0]!.objectIds).toHaveLength(1);
    const payPlan = planObjectDeletion(s, pay.id);
    expect(payPlan.deploymentIds).toHaveLength(1);
    const envPlan = planEnvironmentDeletion(s, prod.id);
    expect(envPlan.environmentIds).toEqual([prod.id]);
    expect(envPlan.deploymentIds).toHaveLength(1);
    expect(envPlan.pipelineUpdates).toHaveLength(2);
    expect(
      envPlan.pipelineUpdates.every((p) => p.stages.every((st) => st.environmentId !== prod.id)),
    ).toBe(true);
  });

  it('flags broken delivery references', () => {
    const { s } = setup();
    expect(integrityProblems(s)).toEqual([]);
    const broken = {
      ...s,
      pipelines: [{ ...s.pipelines[0]!, objectIds: ['00000000-0000-7000-8000-000000000000'] }],
      deployments: [
        ...s.deployments,
        { ...s.deployments[0]!, id: '00000000-0000-7000-8000-000000000001' },
      ],
    };
    const problems = integrityProblems(broken);
    expect(problems.some((p) => p.includes('object'))).toBe(true);
    expect(problems.some((p) => p.includes('duplicate for object/environment'))).toBe(true);
  });

  it('demo landscape has a consistent delivery setup', () => {
    const s = buildDemoLandscape();
    expect(integrityProblems(s)).toEqual([]);
    const v = computeDeliveryView(s);
    expect(v.environments.map((e) => e.environment.name)).toEqual([
      'Development',
      'Staging',
      'Production',
    ]);
    expect(v.undeployed).toEqual([]);
    const prod = v.environments[2]!;
    expect(prod.dependencies.map((d) => d.object.name)).toEqual([
      'Email Service',
      'Payment Provider',
    ]);
  });
});
