import { describe, expect, it } from 'vitest';
import {
  computeDiagramView,
  diagramsContaining,
  edgeForConnection,
  liftConnections,
  representativeOn,
  indexById,
  SnapshotBuilder,
  buildDemoLandscape,
  integrityProblems,
} from '../src';

function world() {
  const b = new SnapshotBuilder();
  const user = b.object('actor', 'User');
  const sysA = b.object('system', 'A');
  const sysB = b.object('system', 'B');
  const a1 = b.object('app', 'A1', { parent: sysA });
  const a2 = b.object('app', 'A2', { parent: sysA });
  const b1 = b.object('app', 'B1', { parent: sysB });
  const b2 = b.object('store', 'B2', { parent: sysB });
  const ac = b.object('component', 'A1c', { parent: a1 });
  return { b, user, sysA, sysB, a1, a2, b1, b2, ac };
}

describe('representativeOn', () => {
  it('returns the object itself, its nearest placed ancestor, or null', () => {
    const { b, ac, a1, sysA } = world();
    const index = indexById(b.snapshot.objects);
    expect(representativeOn(ac.id, new Set([ac.id, a1.id]), index)).toBe(ac.id);
    expect(representativeOn(ac.id, new Set([a1.id, sysA.id]), index)).toBe(a1.id);
    expect(representativeOn(ac.id, new Set([sysA.id]), index)).toBe(sysA.id);
    expect(representativeOn(ac.id, new Set(), index)).toBeNull();
  });
});

describe('connection lifting', () => {
  it('lifts app→app across systems to system→system on the context diagram', () => {
    const { b, sysA, sysB, a1, b1 } = world();
    const c = b.connect(a1, b1, 'calls', 'HTTPS');
    const edges = liftConnections(new Set([sysA.id, sysB.id]), [c], b.snapshot.objects);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      kind: 'lifted',
      originId: sysA.id,
      targetId: sysB.id,
      connectionIds: [c.id],
      label: 'calls',
      technology: 'HTTPS',
    });
  });

  it('draws a connection directly when both ends are placed', () => {
    const { b, a1, b1 } = world();
    const c = b.connect(a1, b1, 'calls');
    const edges = liftConnections(new Set([a1.id, b1.id]), [c], b.snapshot.objects);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.kind).toBe('direct');
    expect(edges[0]!.connection?.id).toBe(c.id);
  });

  it('lifts only the end that is not placed (app → external system)', () => {
    const { b, a1, sysB, b1 } = world();
    const c = b.connect(a1, b1, 'calls');
    const edges = liftConnections(new Set([a1.id, sysB.id]), [c], b.snapshot.objects);
    expect(edges[0]).toMatchObject({ kind: 'lifted', originId: a1.id, targetId: sysB.id });
  });

  it('lifts components two levels up', () => {
    const { b, ac, b2, sysA, sysB } = world();
    const c = b.connect(ac, b2, 'writes');
    const edges = liftConnections(new Set([sysA.id, sysB.id]), [c], b.snapshot.objects);
    expect(edges[0]).toMatchObject({ kind: 'lifted', originId: sysA.id, targetId: sysB.id });
  });

  it('aggregates several connections between the same pair into one lifted edge', () => {
    const { b, a1, a2, b1, b2, sysA, sysB } = world();
    const c1 = b.connect(a1, b1, 'calls', 'HTTPS');
    const c2 = b.connect(a2, b2, 'reads', 'SQL');
    const edges = liftConnections(new Set([sysA.id, sysB.id]), [c1, c2], b.snapshot.objects);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.connectionIds).toEqual([c1.id, c2.id]);
    expect(edges[0]!.label).toBe('2 connections');
    expect(edges[0]!.technology).toBe('HTTPS, SQL');
  });

  it('keeps opposite directions as separate lifted edges', () => {
    const { b, a1, b1, sysA, sysB } = world();
    const c1 = b.connect(a1, b1, 'calls');
    const c2 = b.connect(b1, a1, 'calls back');
    const edges = liftConnections(new Set([sysA.id, sysB.id]), [c1, c2], b.snapshot.objects);
    expect(edges.map((e) => `${e.originId}->${e.targetId}`).sort()).toEqual(
      [`${sysA.id}->${sysB.id}`, `${sysB.id}->${sysA.id}`].sort(),
    );
  });

  it('hides connections internal to one placed object', () => {
    const { b, a1, a2, sysA } = world();
    const c = b.connect(a1, a2, 'internal');
    expect(liftConnections(new Set([sysA.id]), [c], b.snapshot.objects)).toEqual([]);
  });

  it('ignores connections whose ends are not represented', () => {
    const { b, a1, b1, sysA } = world();
    const c = b.connect(a1, b1, 'calls');
    expect(liftConnections(new Set([sysA.id]), [c], b.snapshot.objects)).toEqual([]);
  });

  it('folds lifted connections into an existing direct connection for the same pair', () => {
    const { b, a1, b1, sysA, sysB } = world();
    const direct = b.connect(sysA, sysB, 'integrates');
    const low = b.connect(a1, b1, 'calls');
    const edges = liftConnections(new Set([sysA.id, sysB.id]), [direct, low], b.snapshot.objects);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.kind).toBe('direct');
    expect(edges[0]!.connectionIds).toEqual([direct.id, low.id]);
  });

  it('drops hidden direct connections but still lifts others', () => {
    const { b, a1, b1, sysA, sysB } = world();
    const direct = b.connect(sysA, sysB, 'integrates');
    const low = b.connect(a1, b1, 'calls');
    const edges = liftConnections(
      new Set([sysA.id, sysB.id]),
      [direct, low],
      b.snapshot.objects,
      new Set([direct.id]),
    );
    expect(edges).toHaveLength(1);
    expect(edges[0]!.kind).toBe('lifted');
  });

  it('marks a lifted edge bidirectional only if all its connections are', () => {
    const { b, a1, a2, b1, sysA, sysB } = world();
    const c1 = b.connect(a1, b1, 'sync', '', 'bidirectional');
    expect(
      liftConnections(new Set([sysA.id, sysB.id]), [c1], b.snapshot.objects)[0]!.direction,
    ).toBe('bidirectional');
    const c2 = b.connect(a2, b1, 'push');
    expect(
      liftConnections(new Set([sysA.id, sysB.id]), [c1, c2], b.snapshot.objects)[0]!.direction,
    ).toBe('outgoing');
  });
});

describe('computeDiagramView', () => {
  it('builds nodes and lifted edges for the context diagram', () => {
    const { b, user, sysA, sysB, a1, b1 } = world();
    b.place(b.rootDiagram, user);
    b.place(b.rootDiagram, sysA);
    b.place(b.rootDiagram, sysB);
    const c1 = b.connect(user, a1, 'uses');
    b.connect(a1, b1, 'calls');
    const view = computeDiagramView(b.build(), b.rootDiagram.id)!;
    expect(view.nodes.map((n) => n.object.name).sort()).toEqual(['A', 'B', 'User']);
    expect(view.edges).toHaveLength(2);
    expect(view.edges.every((e) => e.kind === 'lifted')).toBe(true);
    expect(edgeForConnection(view, c1.id)?.targetId).toBe(sysA.id);
    expect(view.scope).toBeNull();
  });

  it('applies diagram-level hidden connections only to that diagram', () => {
    const { b, a1, a2, sysA } = world();
    const c = b.connect(a1, a2, 'x');
    const d = b.diagramOf(sysA);
    b.place(d, a1);
    b.place(d, a2);
    const d2 = b.diagramOf(a1);
    b.place(d2, a2);
    b.hide(d, c);
    const s = b.build();
    expect(computeDiagramView(s, d.id)!.edges).toHaveLength(0);
    expect(computeDiagramView(s, d.id)!.scope?.id).toBe(sysA.id);
    expect(computeDiagramView(s, 'nope')).toBeNull();
  });

  it('lists the diagrams an object appears on', () => {
    const { b, user, sysA } = world();
    b.place(b.rootDiagram, user);
    b.place(b.diagramOf(sysA), user);
    expect(diagramsContaining(user.id, b.snapshot)).toHaveLength(2);
  });
});

describe('demo landscape', () => {
  it('is internally consistent', () => {
    expect(integrityProblems(buildDemoLandscape())).toEqual([]);
  });

  it('shows lifted connections on its context diagram and has a flow ready to play', () => {
    const s = buildDemoLandscape();
    const ctx = s.diagrams.find((d) => d.level === 'context')!;
    const view = computeDiagramView(s, ctx.id)!;
    expect(view.nodes).toHaveLength(5);
    expect(view.edges.some((e) => e.kind === 'lifted')).toBe(true);
    const flow = s.flows.find((f) => f.diagramId === ctx.id)!;
    for (const step of flow.steps) expect(edgeForConnection(view, step.connectionId)).toBeDefined();
  });
});
