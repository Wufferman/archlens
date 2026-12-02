import { describe, expect, it } from 'vitest';
import {
  planConnectionDeletion,
  planIsEmpty,
  planObjectDeletion,
  SnapshotBuilder,
  uuidv7,
} from '../src';

function world() {
  const b = new SnapshotBuilder();
  const user = b.object('actor', 'User');
  const sys = b.object('system', 'Shop');
  const other = b.object('system', 'Other');
  const api = b.object('app', 'API', { parent: sys });
  const db = b.object('store', 'DB', { parent: sys });
  const comp = b.object('component', 'Orders', { parent: api });
  const cUserApi = b.connect(user, api, 'uses');
  const cCompDb = b.connect(comp, db, 'writes');
  const cOther = b.connect(user, other, 'uses');
  b.place(b.rootDiagram, user);
  b.place(b.rootDiagram, sys);
  b.place(b.rootDiagram, other);
  const appD = b.diagramOf(sys);
  b.place(appD, api);
  b.place(appD, db);
  b.place(appD, user);
  const compD = b.diagramOf(api);
  b.place(compD, comp);
  b.place(compD, db);
  b.hide(appD, cUserApi);
  const flowCtx = b.flow(b.rootDiagram, 'ctx flow', [
    [cUserApi, 'one'],
    [cOther, 'two'],
  ]);
  const flowApp = b.flow(appD, 'app flow', [[cCompDb, 'x']]);
  return {
    b,
    s: b.build(),
    user,
    sys,
    other,
    api,
    db,
    comp,
    cUserApi,
    cCompDb,
    cOther,
    appD,
    compD,
    flowCtx,
    flowApp,
  };
}

describe('planObjectDeletion', () => {
  it('deletes the object and all descendants', () => {
    const { s, sys, api, db, comp } = world();
    const plan = planObjectDeletion(s, sys.id);
    expect(new Set(plan.objectIds)).toEqual(new Set([sys.id, api.id, db.id, comp.id]));
  });

  it('deletes every connection touching a deleted object', () => {
    const { s, sys, cUserApi, cCompDb, cOther } = world();
    const plan = planObjectDeletion(s, sys.id);
    expect(new Set(plan.connectionIds)).toEqual(new Set([cUserApi.id, cCompDb.id]));
    expect(plan.connectionIds).not.toContain(cOther.id);
  });

  it('deletes the child diagrams of deleted objects and everything on them', () => {
    const { s, sys, appD, compD, flowApp } = world();
    const plan = planObjectDeletion(s, sys.id);
    expect(new Set(plan.diagramIds)).toEqual(new Set([appD.id, compD.id]));
    const onDeleted = s.diagramObjects.filter(
      (p) => p.diagramId === appD.id || p.diagramId === compD.id,
    );
    for (const p of onDeleted) expect(plan.diagramObjectIds).toContain(p.id);
    expect(plan.flowIds).toEqual([flowApp.id]);
    expect(plan.diagramConnectionIds).toHaveLength(1);
  });

  it('removes placements of deleted objects on surviving diagrams', () => {
    const { s, b, sys } = world();
    const plan = planObjectDeletion(s, sys.id);
    const ctxPlacement = s.diagramObjects.find(
      (p) => p.diagramId === b.rootDiagram.id && p.objectId === sys.id,
    )!;
    expect(plan.diagramObjectIds).toContain(ctxPlacement.id);
    const userPlacement = s.diagramObjects.find(
      (p) => p.diagramId === b.rootDiagram.id && p.objectId !== sys.id,
    )!;
    expect(plan.diagramObjectIds).not.toContain(userPlacement.id);
  });

  it('strips flow steps that used deleted connections from surviving flows', () => {
    const { s, api, flowCtx, flowApp, cOther } = world();
    const plan = planObjectDeletion(s, api.id);
    expect(plan.flowUpdates.map((f) => f.id).sort()).toEqual([flowCtx.id, flowApp.id].sort());
    const ctx = plan.flowUpdates.find((f) => f.id === flowCtx.id)!;
    expect(ctx.steps.map((st) => st.connectionId)).toEqual([cOther.id]);
    expect(plan.flowUpdates.find((f) => f.id === flowApp.id)!.steps).toEqual([]);
    expect(plan.flowIds).toEqual([]);
  });

  it('deleting a leaf leaves its parent and siblings alone', () => {
    const { s, comp, api, db } = world();
    const plan = planObjectDeletion(s, comp.id);
    expect(plan.objectIds).toEqual([comp.id]);
    expect(plan.objectIds).not.toContain(api.id);
    expect(plan.objectIds).not.toContain(db.id);
    expect(plan.diagramIds).toEqual([]);
  });

  it('is empty for unknown objects', () => {
    const { s } = world();
    expect(planIsEmpty(planObjectDeletion(s, uuidv7()))).toBe(true);
  });
});

describe('planConnectionDeletion', () => {
  it('removes diagram overrides and flow steps for the connection', () => {
    const { s, cUserApi, flowCtx } = world();
    const plan = planConnectionDeletion(s, cUserApi.id);
    expect(plan.connectionIds).toEqual([cUserApi.id]);
    expect(plan.objectIds).toEqual([]);
    expect(plan.diagramConnectionIds).toHaveLength(1);
    expect(plan.flowUpdates.map((f) => f.id)).toEqual([flowCtx.id]);
  });
});
