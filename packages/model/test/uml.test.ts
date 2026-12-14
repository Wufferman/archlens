import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  buildEnterpriseLandscape,
  componentDiagram,
  componentToPlantUml,
  defaultDeploymentEnvironment,
  deploymentDiagram,
  deploymentToPlantUml,
  inferSequence,
  representativeAt,
  sequenceFromFlow,
  sequenceToMermaid,
  sequenceToPlantUml,
  systemsByRelevance,
  computeUseCaseDiagram,
  umlUseCaseToPlantUml,
  indexById,
} from '../src';

const demo = buildDemoLandscape();
const byName = (n: string) => demo.objects.find((o) => o.name === n)!;
const names = (ids: { name: string }[]) => ids.map((p) => p.name);

describe('representativeAt', () => {
  it('climbs to the root unless the parents are expanded', () => {
    const index = indexById(demo.objects);
    const catalog = byName('Catalog');
    expect(representativeAt(catalog.id, new Set(), index)).toBe(byName('Webshop').id);
    expect(representativeAt(catalog.id, new Set([byName('Webshop').id]), index)).toBe(
      byName('API').id,
    );
    expect(
      representativeAt(catalog.id, new Set([byName('Webshop').id, byName('API').id]), index),
    ).toBe(catalog.id);
  });
});

describe('sequence diagrams', () => {
  const processing = demo.flows.find((f) => f.name === 'Order processing')!;
  it('turns a flow into a system sequence diagram that hides the inside of the system', () => {
    const d = sequenceFromFlow(demo, processing.id, { depth: 'system' })!;
    expect(names(d.participants)).toEqual([
      'Customer',
      'Webshop',
      'Payment Provider',
      'Email Service',
    ]);
    expect(d.messages.every((m) => !m.internal)).toBe(true);
    expect(d.messages.map((m) => m.step)).toEqual([0, 5, 7]);
  });
  it('shows the apps at the depth of the flow’s diagram and internal steps on request', () => {
    const d = sequenceFromFlow(demo, processing.id, { depth: 'diagram' })!;
    expect(names(d.participants)).toEqual(
      expect.arrayContaining([
        'Customer',
        'Web App',
        'API',
        'Order DB',
        'Order Queue',
        'Payment Worker',
      ]),
    );
    expect(d.messages).toHaveLength(8);
    const detail = sequenceFromFlow(demo, processing.id, { depth: 'detail' })!;
    expect(names(detail.participants)).toContain('Order Service');
    const sys = sequenceFromFlow(demo, processing.id, { depth: 'system', includeInternal: true })!;
    expect(sys.messages.filter((m) => m.internal).length).toBe(5);
  });
  it('marks messaging as asynchronous', () => {
    const d = sequenceFromFlow(demo, processing.id, { depth: 'diagram' })!;
    expect(d.messages.find((m) => m.technology === 'AMQP')?.async).toBe(true);
    expect(d.messages.find((m) => m.technology === 'SQL/TCP')?.async).toBe(false);
  });
  it('infers a sequence from the connections when there is no flow', () => {
    const d = inferSequence(demo, byName('Customer').id, { depth: 'diagram' })!;
    expect(d.source).toBe('inferred');
    expect(d.participants[0]!.name).toBe('Customer');
    expect(d.messages[0]).toMatchObject({ from: byName('Customer').id, to: byName('Web App').id });
    // Synchronous calls get replies, asynchronous ones do not.
    expect(d.messages.some((m) => m.reply)).toBe(true);
    const amqp = d.messages.filter((m) => m.technology.includes('AMQP') && !m.reply);
    expect(amqp.length).toBeGreaterThan(0);
    for (const m of d.messages.filter((x) => x.reply)) {
      expect(d.messages.some((c) => !c.reply && c.from === m.to && c.to === m.from)).toBe(true);
    }
  });
  it('merges calls that collapse onto the same pair of lifelines', () => {
    const d = inferSequence(demo, byName('Customer').id, { depth: 'system' })!;
    for (let i = 1; i < d.messages.length; i++) {
      const [a, b] = [d.messages[i - 1]!, d.messages[i]!];
      expect(a.from === b.from && a.to === b.to && a.reply === b.reply).toBe(false);
    }
  });
  it('exports PlantUML and Mermaid', () => {
    const d = sequenceFromFlow(demo, processing.id, { depth: 'diagram' })!;
    const puml = sequenceToPlantUml(d);
    expect(puml).toMatch(/^@startuml/);
    expect(puml).toContain('actor "Customer"');
    expect(puml).toContain('database "Order DB"');
    expect(puml).toContain('->>');
    const mmd = sequenceToMermaid(d);
    expect(mmd).toMatch(/^sequenceDiagram/);
    expect(mmd.split('\n').filter((l) => l.includes(':')).length).toBeGreaterThanOrEqual(8);
  });
});

describe('use case diagrams', () => {
  it('uses flows and actor connections as use cases', () => {
    const d = computeUseCaseDiagram(demo, byName('Webshop').id)!;
    expect(names(d.useCases)).toEqual(
      expect.arrayContaining([
        'Customer places an order',
        'Order processing',
        'Manages orders and refunds',
      ]),
    );
    const roles = Object.fromEntries(d.actors.map((a) => [a.name, a.role]));
    expect(roles).toMatchObject({
      Customer: 'primary',
      'Support Agent': 'primary',
      'Payment Provider': 'secondary',
      'Email Service': 'secondary',
    });
    for (const a of d.actors) expect(d.links.some((l) => l.actorId === a.id)).toBe(true);
    expect(umlUseCaseToPlantUml(d)).toContain('usecase "Order processing"');
  });
  it('orders systems with internal, busy ones first', () => {
    expect(systemsByRelevance(demo)[0]!.name).toBe('Webshop');
  });
});

describe('component diagrams', () => {
  it('derives provided interfaces per technology and dependencies on them', () => {
    const d = componentDiagram(demo, byName('Webshop').id)!;
    const inside = d.components.filter((c) => c.inside).map((c) => c.name);
    expect(inside.sort()).toEqual(['API', 'Order DB', 'Order Queue', 'Payment Worker', 'Web App']);
    const ifaces = d.interfaces.map((i) => i.name);
    expect(ifaces).toEqual(expect.arrayContaining(['JSON/HTTPS', 'SQL/TCP', 'AMQP']));
    const db = byName('Order DB');
    const sql = d.interfaces.find((i) => i.ownerId === db.id)!;
    const users = d.dependencies.filter((x) => x.to === sql.id).map((x) => x.from);
    expect(users).toEqual(expect.arrayContaining([byName('API').id, byName('Payment Worker').id]));
    expect(d.components.find((c) => c.name === 'Order DB')?.stereotype).toBe('database');
    expect(d.components.some((c) => c.name === 'Payment Provider' && !c.inside)).toBe(true);
    expect(componentToPlantUml(d)).toContain('package "Webshop"');
  });
  it('shows systems when there is no scope', () => {
    const d = componentDiagram(demo, null)!;
    expect(d.components.some((c) => c.name === 'Webshop')).toBe(true);
    expect(d.components.some((c) => c.name === 'API')).toBe(false);
  });
});

describe('deployment diagrams', () => {
  it('nests hosts of one environment with what runs on them', () => {
    const env = defaultDeploymentEnvironment(demo)!;
    expect(demo.environments.find((e) => e.id === env)?.name).toMatch(/prod/i);
    const d = deploymentDiagram(demo, env);
    expect(d.nodes.length).toBeGreaterThan(0);
    expect(d.artifacts.length).toBeGreaterThan(0);
    for (const a of d.artifacts) expect(d.nodes.some((n) => n.id === a.nodeId)).toBe(true);
    for (const n of d.nodes) {
      if (n.parentId) expect(d.nodes.some((p) => p.id === n.parentId)).toBe(true);
    }
    expect(deploymentToPlantUml(d)).toMatch(/artifact "/);
  });
});

describe('large landscapes', () => {
  it('stays bounded and consistent on the Retail Group demo', () => {
    const big = buildEnterpriseLandscape();
    for (const f of big.flows) {
      for (const depth of ['system', 'diagram', 'detail'] as const) {
        const d = sequenceFromFlow(big, f.id, { depth })!;
        const ids = new Set(d.participants.map((p) => p.id));
        for (const m of d.messages) expect(ids.has(m.from) && ids.has(m.to)).toBe(true);
      }
    }
    for (const a of big.objects.filter((o) => o.type === 'actor')) {
      const d = inferSequence(big, a.id, { depth: 'detail' })!;
      expect(d.messages.filter((m) => !m.reply).length).toBeLessThanOrEqual(60);
    }
    for (const s of systemsByRelevance(big)) {
      expect(computeUseCaseDiagram(big, s.id)).not.toBeNull();
      expect(componentDiagram(big, s.id)).not.toBeNull();
    }
    for (const e of big.environments) deploymentDiagram(big, e.id);
  });
});

describe('inferred sequences through queues', () => {
  it('follows a message from the queue to its consumer', () => {
    const d = inferSequence(demo, byName('Customer').id, { depth: 'diagram' })!;
    const queue = byName('Order Queue').id;
    const worker = byName('Payment Worker').id;
    const i = d.messages.findIndex((m) => m.from === queue && m.to === worker);
    expect(i).toBeGreaterThan(0);
    expect(
      d.messages.slice(i).some((m) => m.from === worker && m.to === byName('Payment Provider').id),
    ).toBe(true);
    const ssd = inferSequence(demo, byName('Customer').id, { depth: 'system' })!;
    expect(names(ssd.participants)).toContain('Payment Provider');
  });
  it('gives every element a distinct PlantUML alias', () => {
    const d = deploymentDiagram(demo, defaultDeploymentEnvironment(demo));
    const aliases = deploymentToPlantUml(d).match(/ as [a-z]_[a-z0-9]+/g)!;
    expect(new Set(aliases).size).toBe(aliases.length);
  });
});
