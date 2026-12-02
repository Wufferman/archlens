import { describe, expect, it } from 'vitest';
import {
  ancestorsOf,
  assertValidConnection,
  assertValidParent,
  canPlaceOnDiagram,
  childDiagramLevel,
  creatableTypes,
  defaultParentForNewObject,
  descendantsOf,
  diagramPath,
  diagramTitle,
  indexById,
  isValidParent,
  ModelError,
  placementProblem,
  SnapshotBuilder,
  uuidv7,
  ID_PATTERN,
  isModelError,
} from '../src';

function landscape() {
  const b = new SnapshotBuilder();
  const user = b.object('actor', 'User');
  const sysA = b.object('system', 'System A');
  const sysB = b.object('system', 'System B');
  const app1 = b.object('app', 'App 1', { parent: sysA });
  const store1 = b.object('store', 'Store 1', { parent: sysA });
  const app2 = b.object('app', 'App 2', { parent: sysB });
  const comp1 = b.object('component', 'Comp 1', { parent: app1 });
  const comp2 = b.object('component', 'Comp 2', { parent: app1 });
  return {
    b,
    user,
    sysA,
    sysB,
    app1,
    store1,
    app2,
    comp1,
    comp2,
    index: indexById(b.snapshot.objects),
  };
}

describe('ids', () => {
  it('generates valid, unique, time-ordered UUIDv7 ids', () => {
    const ids = Array.from({ length: 500 }, () => uuidv7());
    expect(new Set(ids).size).toBe(500);
    for (const id of ids) expect(id).toMatch(ID_PATTERN);
    expect(ids[0]![14]).toBe('7');
    expect([...ids].sort()).toEqual(ids);
  });

  it('encodes the timestamp in the first 48 bits', () => {
    const id = uuidv7(0x0123456789ab);
    expect(id.startsWith('01234567-89ab-7')).toBe(true);
  });
});

describe('parent rules', () => {
  const { sysA, app1, store1, comp1, user } = landscape();

  it('allows actors and systems only at the root', () => {
    expect(isValidParent('actor', null)).toBe(true);
    expect(isValidParent('system', null)).toBe(true);
    expect(isValidParent('system', sysA)).toBe(false);
    expect(isValidParent('actor', sysA)).toBe(false);
  });

  it('requires apps and stores to belong to a system', () => {
    expect(isValidParent('app', sysA)).toBe(true);
    expect(isValidParent('store', sysA)).toBe(true);
    expect(isValidParent('app', null)).toBe(false);
    expect(isValidParent('store', app1)).toBe(false);
    expect(isValidParent('app', user)).toBe(false);
  });

  it('requires components to belong to an app', () => {
    expect(isValidParent('component', app1)).toBe(true);
    expect(isValidParent('component', sysA)).toBe(false);
    expect(isValidParent('component', store1)).toBe(false);
    expect(isValidParent('component', comp1)).toBe(false);
    expect(isValidParent('component', null)).toBe(false);
  });

  it('throws a descriptive ModelError for invalid parents', () => {
    expect(() => assertValidParent('app', null)).toThrow(/App must belong to a System/);
    try {
      assertValidParent('component', sysA);
    } catch (e) {
      expect(isModelError(e)).toBe(true);
      expect((e as ModelError).code).toBe('INVALID_PARENT');
      expect((e as ModelError).message).toMatch(/not a System/);
    }
  });

  it('rejects an object being its own parent', () => {
    expect(() => assertValidParent('app', app1, app1.id)).toThrow(/own parent/);
  });
});

describe('hierarchy helpers', () => {
  it('lists ancestors nearest first', () => {
    const { comp1, app1, sysA, index } = landscape();
    expect(ancestorsOf(comp1.id, index).map((o) => o.id)).toEqual([app1.id, sysA.id]);
    expect(ancestorsOf(sysA.id, index)).toEqual([]);
  });

  it('lists all descendants', () => {
    const { b, sysA, app1, store1, comp1, comp2 } = landscape();
    const ids = descendantsOf(sysA.id, b.snapshot.objects).map((o) => o.id);
    expect(new Set(ids)).toEqual(new Set([app1.id, store1.id, comp1.id, comp2.id]));
  });

  it('survives cyclic parent data without looping forever', () => {
    const { b, app1, sysA, index } = landscape();
    index.set(sysA.id, { ...sysA, parentId: app1.id });
    expect(ancestorsOf(app1.id, index).length).toBeLessThanOrEqual(2);
    expect(descendantsOf(sysA.id, b.snapshot.objects).length).toBeGreaterThan(0);
  });
});

describe('child diagrams', () => {
  it('gives systems an app diagram and apps a component diagram', () => {
    expect(childDiagramLevel('system')).toBe('app');
    expect(childDiagramLevel('app')).toBe('component');
    expect(childDiagramLevel('actor')).toBeNull();
    expect(childDiagramLevel('store')).toBeNull();
    expect(childDiagramLevel('component')).toBeNull();
  });

  it('builder creates the child diagrams automatically', () => {
    const { b, sysA, app1 } = landscape();
    expect(b.diagramOf(sysA).level).toBe('app');
    expect(b.diagramOf(app1).level).toBe('component');
    expect(b.snapshot.diagrams.filter((d) => d.level === 'context')).toHaveLength(1);
  });

  it('diagram titles follow the renamed scope object', () => {
    const { b, sysA, index } = landscape();
    const d = b.diagramOf(sysA);
    index.set(sysA.id, { ...sysA, name: 'Renamed' });
    expect(diagramTitle(d, index)).toBe('Renamed');
    expect(diagramTitle(b.rootDiagram, index)).toBe('Context');
  });

  it('builds a breadcrumb path from the context diagram', () => {
    const { b, sysA, app1 } = landscape();
    const path = diagramPath(b.diagramOf(app1), b.snapshot);
    expect(path.map((d) => d.id)).toEqual([
      b.rootDiagram.id,
      b.diagramOf(sysA).id,
      b.diagramOf(app1).id,
    ]);
    expect(diagramPath(b.rootDiagram, b.snapshot)).toHaveLength(1);
  });
});

describe('placement rules', () => {
  const { b, user, sysA, sysB, app1, app2, store1, comp1, index } = landscape();
  const ctx = b.rootDiagram;
  const appDiagram = b.diagramOf(sysA);
  const compDiagram = b.diagramOf(app1);

  it('context diagrams hold only actors and systems', () => {
    expect(canPlaceOnDiagram(user, ctx, index)).toBe(true);
    expect(canPlaceOnDiagram(sysA, ctx, index)).toBe(true);
    expect(canPlaceOnDiagram(app1, ctx, index)).toBe(false);
    expect(canPlaceOnDiagram(comp1, ctx, index)).toBe(false);
  });

  it('app diagrams hold apps/stores (own or other systems), actors and other systems', () => {
    expect(canPlaceOnDiagram(app1, appDiagram, index)).toBe(true);
    expect(canPlaceOnDiagram(store1, appDiagram, index)).toBe(true);
    expect(canPlaceOnDiagram(app2, appDiagram, index)).toBe(true);
    expect(canPlaceOnDiagram(user, appDiagram, index)).toBe(true);
    expect(canPlaceOnDiagram(sysB, appDiagram, index)).toBe(true);
  });

  it('never places the scope object (or its ancestors) on its own diagram', () => {
    expect(placementProblem(sysA, appDiagram, index)).toMatch(/own diagram/);
    expect(placementProblem(app1, compDiagram, index)).toMatch(/own diagram/);
    expect(placementProblem(sysA, compDiagram, index)).toMatch(/contains this diagram/);
  });

  it('keeps components off app diagrams', () => {
    expect(canPlaceOnDiagram(comp1, appDiagram, index)).toBe(false);
    expect(canPlaceOnDiagram(comp1, compDiagram, index)).toBe(true);
  });

  it('rejects objects from another landscape', () => {
    const other = new SnapshotBuilder().object('actor', 'Stranger');
    expect(placementProblem(other, ctx, index)).toMatch(/different landscape/);
  });
});

describe('creating objects on diagrams', () => {
  const { b, sysA, app1, index } = landscape();

  it('picks the scope as parent for apps/stores on an app diagram', () => {
    expect(defaultParentForNewObject('app', b.diagramOf(sysA), index)).toBe(sysA.id);
    expect(defaultParentForNewObject('store', b.diagramOf(sysA), index)).toBe(sysA.id);
  });

  it('picks the app as parent for components and the system for sibling apps', () => {
    expect(defaultParentForNewObject('component', b.diagramOf(app1), index)).toBe(app1.id);
    expect(defaultParentForNewObject('app', b.diagramOf(app1), index)).toBe(sysA.id);
  });

  it('creates actors and systems at the root anywhere', () => {
    expect(defaultParentForNewObject('system', b.diagramOf(app1), index)).toBeNull();
    expect(defaultParentForNewObject('actor', b.rootDiagram, index)).toBeNull();
  });

  it('refuses types that cannot live on the diagram', () => {
    expect(() => defaultParentForNewObject('app', b.rootDiagram, index)).toThrow(ModelError);
    expect(() => defaultParentForNewObject('component', b.diagramOf(sysA), index)).toThrow(
      /cannot be created/,
    );
  });

  it('offers matching types in the toolbar', () => {
    expect(creatableTypes('context')).toEqual(['actor', 'system']);
    expect(creatableTypes('app')).toContain('store');
    expect(creatableTypes('app')).not.toContain('component');
    expect(creatableTypes('component')).toContain('component');
  });
});

describe('connection rules', () => {
  const { user, sysA, app1, app2, comp1, comp2, index } = landscape();

  it('accepts connections across levels and systems', () => {
    expect(() => assertValidConnection(user.id, app2.id, index)).not.toThrow();
    expect(() => assertValidConnection(comp1.id, app2.id, index)).not.toThrow();
    expect(() => assertValidConnection(comp1.id, comp2.id, index)).not.toThrow();
  });

  it('rejects self connections and missing endpoints', () => {
    expect(() => assertValidConnection(app1.id, app1.id, index)).toThrow(/itself/);
    expect(() => assertValidConnection(app1.id, uuidv7(), index)).toThrow(/not found/);
  });

  it('rejects connections between an object and its ancestor', () => {
    expect(() => assertValidConnection(comp1.id, sysA.id, index)).toThrow(/parent or child/);
    expect(() => assertValidConnection(sysA.id, app1.id, index)).toThrow(/parent or child/);
  });

  it('rejects connections across landscapes', () => {
    const stranger = new SnapshotBuilder().object('actor', 'Stranger');
    const idx = new Map(index);
    idx.set(stranger.id, stranger);
    expect(() => assertValidConnection(stranger.id, app1.id, idx)).toThrow(/same landscape/);
  });
});

describe('freeSpotNear', () => {
  it('keeps the spot when it is free and moves to the nearest free one otherwise', async () => {
    const { freeSpotNear } = await import('../src');
    const size = { w: 200, h: 100 };
    expect(freeSpotNear({ x: 0, y: 0 }, size, [])).toEqual({ x: 0, y: 0 });
    const taken = [{ x: 0, y: 0, w: 240, h: 140 }];
    const spot = freeSpotNear({ x: 10, y: 10 }, size, taken);
    const overlaps = (r: { x: number; y: number; w: number; h: number }) =>
      spot.x < r.x + r.w && spot.x + size.w > r.x && spot.y < r.y + r.h && spot.y + size.h > r.y;
    expect(taken.some(overlaps)).toBe(false);
    expect(Math.hypot(spot.x - 10, spot.y - 10)).toBeLessThan(400);
  });
});
