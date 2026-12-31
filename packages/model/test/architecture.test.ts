import { describe, expect, it } from 'vitest';
import {
  buildDemoWorkspace,
  changesOnDiagram,
  checkRules,
  computeDiagramView,
  describeRule,
  diagramsChanged,
  LandscapeSchema,
  planSync,
  previewPlan,
  remapSnapshot,
  SyncSpecSchema,
  uuidv7,
  type ArchitectureRule,
  type CommitEntry,
  type LandscapeSnapshot,
} from '../src';

const shop = () => structuredClone(buildDemoWorkspace()[0]!);
const byName = (s: LandscapeSnapshot, name: string) => s.objects.find((o) => o.name === name)!;
const link = (s: LandscapeSnapshot, from: string, to: string, extra = {}) => {
  const c = {
    id: uuidv7(),
    landscapeId: s.landscape.id,
    originId: byName(s, from).id,
    targetId: byName(s, to).id,
    description: '',
    technology: '',
    direction: 'outgoing' as const,
    createdAt: 'x',
    updatedAt: 'x',
    ...extra,
  };
  s.connections.push(c);
  return c;
};
const rule = (r: Record<string, unknown>) => ({ id: uuidv7(), ...r }) as ArchitectureRule;
const names = (s: LandscapeSnapshot, ids: string[]) =>
  ids.map((id) => s.objects.find((o) => o.id === id)!.name).sort();

/** Two systems, each with an app and a database. */
function two(): LandscapeSnapshot {
  const s = shop();
  const [a, b] = [uuidv7(), uuidv7()];
  const make = (id: string, type: 'system' | 'app' | 'store', name: string, parentId?: string) => ({
    ...s.objects[0]!,
    id,
    type,
    name,
    parentId: parentId ?? null,
    external: false,
    tags: [],
    technologies: [],
    description: '',
    source: { repo: '', ref: '', path: '' },
  });
  return {
    ...s,
    connections: [],
    zones: [],
    objects: [
      make(a, 'system', 'Orders'),
      make(uuidv7(), 'app', 'Orders API', a),
      make(uuidv7(), 'store', 'Orders DB', a),
      make(b, 'system', 'Billing'),
      make(uuidv7(), 'app', 'Billing API', b),
      make(uuidv7(), 'store', 'Billing DB', b),
    ],
  };
}

describe('architecture rules', () => {
  it('finds an app that uses another system’s database, and lets one be allowed', () => {
    const s = two();
    link(s, 'Orders API', 'Orders DB');
    const bad = link(s, 'Orders API', 'Billing DB');
    s.landscape.rules = [rule({ kind: 'foreign-store', allowed: [] })];
    const found = checkRules(s);
    expect(found.map((v) => v.message)).toEqual([
      'Orders API uses Billing DB, which belongs to Billing',
    ]);
    expect(found[0]!.connectionIds).toEqual([bad.id]);
    s.landscape.rules = [rule({ kind: 'foreign-store', allowed: [bad.id] })];
    expect(checkRules(s)).toEqual([]);
    // A message broker is there to be shared.
    s.landscape.rules = [rule({ kind: 'foreign-store', allowed: [] })];
    byName(s, 'Billing DB').technologies = ['Apache Kafka'];
    expect(checkRules(s)).toEqual([]);
  });

  it('finds circular dependencies between systems, but not in one two-way connection', () => {
    const s = two();
    s.landscape.rules = [rule({ kind: 'cycles', allowed: [] })];
    link(s, 'Orders API', 'Billing API', { direction: 'bidirectional' });
    expect(checkRules(s)).toEqual([]);
    link(s, 'Billing API', 'Orders DB');
    const found = checkRules(s);
    expect(found.map((v) => v.message)).toEqual(['Billing and Orders depend on each other']);
    expect(names(s, found[0]!.objectIds)).toEqual(['Billing', 'Orders']);
    expect(found[0]!.connectionIds).toHaveLength(2);
  });

  it('finds a longer circle between the apps of one system', () => {
    const s = two();
    const orders = byName(s, 'Orders').id;
    for (const name of ['A', 'B', 'C'])
      s.objects.push({ ...byName(s, 'Orders API'), id: uuidv7(), name, parentId: orders });
    s.landscape.rules = [rule({ kind: 'cycles', allowed: [] })];
    link(s, 'A', 'B');
    link(s, 'B', 'C');
    expect(checkRules(s)).toEqual([]);
    link(s, 'C', 'A');
    expect(checkRules(s).map((v) => v.message)).toEqual([
      'A, B, C depend on each other in a circle',
    ]);
  });

  it('forbids by tag, zone, type and box, meaning what is inside too', () => {
    const s = two();
    link(s, 'Orders API', 'Billing API');
    byName(s, 'Orders').tags = ['Public'];
    s.zones = [
      {
        id: uuidv7(),
        landscapeId: s.landscape.id,
        name: 'Internal',
        description: '',
        color: '#0ea5e9',
        objectIds: [byName(s, 'Billing').id],
        createdAt: '',
        updatedAt: '',
      },
    ];
    const forbid = (from: object, to: object) => {
      s.landscape.rules = [rule({ kind: 'forbid', from, to, allowed: [] })];
      return checkRules(s).map((v) => v.message);
    };
    const hit = ['Orders API uses Billing API'];
    expect(forbid({ by: 'tag', value: 'public' }, { by: 'zone', value: s.zones[0]!.id })).toEqual(
      hit,
    );
    expect(describeRule(s.landscape.rules[0]!, s)).toBe(
      'Anything tagged “public” must not use the zone Internal',
    );
    expect(
      forbid({ by: 'type', value: 'app' }, { by: 'object', value: byName(s, 'Billing').id }),
    ).toEqual(hit);
    expect(forbid({ by: 'any', value: '' }, { by: 'external', value: '' })).toEqual([]);
    expect(forbid({ by: 'tag', value: 'other' }, { by: 'any', value: '' })).toEqual([]);
  });

  it('asks for descriptions and linked code; code of the system counts for its apps', () => {
    const s = two();
    s.landscape.rules = [rule({ kind: 'require', field: 'code', types: ['app'] })];
    expect(checkRules(s).map((v) => v.message)).toEqual([
      'Orders API has no code linked',
      'Billing API has no code linked',
    ]);
    byName(s, 'Orders').source = { repo: 'acme/orders', ref: '', path: '' };
    expect(checkRules(s).map((v) => v.message)).toEqual(['Billing API has no code linked']);
  });

  it('rejects a rule about nothing, and copies rules with their references', () => {
    const s = two();
    const bad = LandscapeSchema.safeParse({
      ...s.landscape,
      rules: [rule({ kind: 'forbid', from: { by: 'tag', value: '' }, to: { by: 'any' } })],
    });
    expect(bad.success).toBe(false);
    const c = link(s, 'Orders API', 'Billing DB');
    s.landscape.rules = [
      rule({ kind: 'foreign-store', allowed: [c.id] }),
      rule({
        kind: 'forbid',
        from: { by: 'object', value: byName(s, 'Orders').id },
        to: { by: 'object', value: byName(s, 'Billing').id },
        allowed: [],
      }),
    ];
    const before = checkRules(s).map((v) => v.message);
    expect(before).toEqual(['Orders API uses Billing DB']);
    expect(
      checkRules(
        remapSnapshot({
          ...s,
          diagrams: [],
          diagramObjects: [],
          diagramConnections: [],
          flows: [],
          pipelines: [],
          deployments: [],
          hosts: [],
          links: [],
        }),
      ).map((v) => v.message),
    ).toEqual(before);
  });

  it('checks a proposed change before it is applied', () => {
    const s = two();
    s.landscape.rules = [rule({ kind: 'foreign-store', allowed: [] })];
    const spec = SyncSpecSchema.parse({
      systems: [{ name: 'Orders', apps: [{ name: 'Reports' }] }],
      connections: [{ from: 'Orders/Reports', to: 'Billing/Billing DB' }],
    });
    const after = previewPlan(s, planSync(s, spec));
    expect(checkRules(s)).toEqual([]);
    expect(checkRules(after).map((v) => v.message)).toEqual([
      'Reports uses Billing DB, which belongs to Billing',
    ]);
  });
});

describe('changes on a diagram', () => {
  it('marks added, changed and removed boxes, and boxes with changes inside', () => {
    const s = shop();
    const context = s.diagrams.find((d) => d.level === 'context')!;
    const view = computeDiagramView(s, context.id)!;
    const [a, b] = view.nodes.map((n) => n.object);
    const app = s.objects.find((o) => o.type === 'app')!;
    const gone = { ...a!, id: uuidv7(), name: 'Old CRM' };
    const placement = { ...view.nodes[0]!.placement, id: uuidv7(), objectId: gone.id };
    const line = { ...s.connections[0]!, id: uuidv7(), originId: gone.id, targetId: b!.id };
    const changes = [
      { entity: 'objects', id: a!.id, before: null, after: a },
      { entity: 'objects', id: b!.id, before: { ...b, name: 'Before' }, after: b },
      { entity: 'objects', id: app.id, before: { ...app, name: 'Before' }, after: app },
      { entity: 'objects', id: gone.id, before: gone, after: null },
      { entity: 'diagramObjects', id: placement.id, before: placement, after: null },
      { entity: 'connections', id: line.id, before: line, after: null },
    ] as unknown as CommitEntry[];
    const c = changesOnDiagram(view, s, changes);
    expect([...c.objects]).toEqual([
      [a!.id, 'added'],
      [b!.id, 'changed'],
    ]);
    expect([...c.inside]).toEqual([[app.parentId, 1]]);
    expect(c.removed.map((r) => r.object.name)).toEqual(['Old CRM']);
    expect(c.removedConnections.map((x) => x.id)).toEqual([line.id]);
    const on = diagramsChanged(s, changes);
    expect(on[0]!.diagramId).toBe(context.id);
    expect(on.length).toBeGreaterThan(1);
  });
});
