import { describe, expect, it } from 'vitest';
import { MemoryRepository } from '@archlens/storage/browser';
import { AGENT_AUTHOR, isModelError, type Author } from '@archlens/model';
import { applyChanges, createServices, stageChanges } from '../src';

async function setup() {
  const repo = new MemoryRepository({ driver: 'memory' });
  await repo.migrate();
  let author: Author = { key: 'ada@example.com', name: 'Ada' };
  const svc = createServices(repo, { author: () => author });
  const { data } = await svc.landscapes.create({ name: 'Shop' });
  return {
    svc,
    repo,
    id: data.landscape.id,
    rootDiagram: data.rootDiagram.id,
    as: (a: Author) => (author = a),
  };
}

const messages = async (svc: Awaited<ReturnType<typeof setup>>['svc'], id: string) =>
  (await svc.history.list(id)).commits.map((c) => c.message);

async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return isModelError(e) ? `${e.code}: ${e.message}` : String(e);
  }
  return 'OK';
}

describe('git-style history', () => {
  it('records every change as a commit with author, message and before/after', async () => {
    const { svc, id, as } = await setup();
    const sys = (await svc.objects.create(id, { type: 'system', name: 'Payments' })).data.object;
    as({ key: 'bob@example.com', name: 'Bob' });
    await svc.objects.update(sys.id, { name: 'Billing' });
    await svc.objects.update(sys.id, { description: 'Takes the money' });
    expect(await messages(svc, id)).toEqual([
      'Change system “Billing” (description)',
      'Rename system “Payments” to “Billing”',
      'Add system “Payments”',
      'Create landscape “Shop”',
    ]);
    const { commits } = await svc.history.list(id);
    expect(commits[0]).toMatchObject({ authorKey: 'bob@example.com', authorName: 'Bob' });
    expect(commits[2]).toMatchObject({ authorName: 'Ada' });
    expect(commits[0]!.parentId).toBe(commits[1]!.id);
    expect(commits[0]!.shortId).toHaveLength(7);
    const full = await svc.history.get(commits[1]!.id);
    // The system and its own diagram (renamed with it).
    expect(full.changes.map((e) => e.entity).sort()).toEqual(['diagrams', 'objects']);
    const obj = full.changes.find((e) => e.entity === 'objects')!;
    expect(obj.before).toMatchObject({ name: 'Payments' });
    expect(obj.after).toMatchObject({ name: 'Billing' });
    // Paging.
    const page = await svc.history.list(id, { limit: 2 });
    expect(page.more).toBe(true);
    const rest = await svc.history.list(id, { before: page.commits[1]!.id });
    expect(rest.commits.map((c) => c.message)).toEqual([
      'Add system “Payments”',
      'Create landscape “Shop”',
    ]);
  });

  it('reverts one commit, refusing when later commits changed the same thing', async () => {
    const { svc, id } = await setup();
    const sys = (await svc.objects.create(id, { type: 'system', name: 'Payments' })).data.object;
    await svc.objects.update(sys.id, { name: 'Billing' });
    await svc.objects.update(sys.id, { name: 'Invoicing' });
    const [, renamedToBilling] = (await svc.history.list(id)).commits;
    expect(await errorOf(svc.history.revert(renamedToBilling!.id))).toMatch(
      /^CONFLICT: Changed again/,
    );

    const [latest] = (await svc.history.list(id)).commits;
    await svc.history.revert(latest!.id);
    expect((await svc.objects.get(sys.id)).name).toBe('Billing');
    expect((await messages(svc, id))[0]).toBe('Revert “Rename system “Billing” to “Invoicing””');
    // A revert is a commit too: reverting it redoes the change.
    const [revert] = (await svc.history.list(id)).commits;
    await svc.history.revert(revert!.id);
    expect((await svc.objects.get(sys.id)).name).toBe('Invoicing');
  });

  it('reverting a delete brings back everything that went with it', async () => {
    const { svc, id, rootDiagram } = await setup();
    const at = (x: number) => ({ placement: { diagramId: rootDiagram, x, y: 0 } });
    const a = (await svc.objects.create(id, { type: 'system', name: 'A', ...at(0) })).data.object;
    const b = (await svc.objects.create(id, { type: 'system', name: 'B', ...at(300) })).data.object;
    const app = (await svc.objects.create(id, { type: 'app', name: 'API', parentId: a.id })).data
      .object;
    await svc.connections.create(id, { originId: app.id, targetId: b.id, description: 'Calls' });
    await svc.objects.delete(a.id);
    const before = await svc.landscapes.snapshot(id);
    expect(before.objects.map((o) => o.name)).toEqual(['B']);
    const [del] = (await svc.history.list(id)).commits;
    expect(del!.message).toMatch(/^Delete/);
    await svc.history.revert(del!.id);
    const after = await svc.landscapes.snapshot(id);
    expect(after.objects.map((o) => o.name).sort()).toEqual(['A', 'API', 'B']);
    expect(after.connections).toHaveLength(1);
    expect(after.diagramObjects.filter((p) => p.diagramId === rootDiagram)).toHaveLength(2);
  });

  it('restores the landscape to how it was at any commit', async () => {
    const { svc, id } = await setup();
    const sys = (await svc.objects.create(id, { type: 'system', name: 'Payments' })).data.object;
    const [point] = (await svc.history.list(id)).commits;
    await svc.objects.update(sys.id, { name: 'Billing' });
    await svc.objects.create(id, { type: 'system', name: 'Shipping' });
    await svc.landscapes.update(id, { name: 'Webshop' });
    await svc.history.restore(id, point!.id);
    const s = await svc.landscapes.snapshot(id);
    expect(s.objects.map((o) => o.name)).toEqual(['Payments']);
    expect(s.landscape.name).toBe('Shop');
    expect((await messages(svc, id))[0]).toBe(
      `Restore to ${point!.shortId} “Add system “Payments””`,
    );
    // Restoring to the commit before the restore undoes it.
    const [, beforeRestore] = (await svc.history.list(id)).commits;
    await svc.history.restore(id, beforeRestore!.id);
    expect((await svc.landscapes.snapshot(id)).objects.map((o) => o.name).sort()).toEqual([
      'Billing',
      'Shipping',
    ]);
    expect(
      await errorOf(svc.history.restore(id, (await svc.history.list(id)).commits[0]!.id)),
    ).toMatch(/already the latest/);
  });

  it('folds a drag (many moves by one person) into one commit', async () => {
    const { svc, id, rootDiagram, as } = await setup();
    await svc.objects.create(id, {
      type: 'system',
      name: 'A',
      placement: { diagramId: rootDiagram, x: 0, y: 0 },
    });
    const s = await svc.landscapes.snapshot(id);
    const p = s.diagramObjects.find((d) => d.diagramId === rootDiagram)!;
    for (let x = 10; x <= 50; x += 10)
      await svc.placements.move(rootDiagram, { moves: [{ id: p.id, x, y: 0 }] });
    expect(await messages(svc, id)).toEqual([
      'Move a diagram element',
      'Add system “A”',
      'Create landscape “Shop”',
    ]);
    const [move] = (await svc.history.list(id)).commits;
    const full = await svc.history.get(move!.id);
    expect(full.changes[0]!.before).toMatchObject({ x: p.x });
    expect(full.changes[0]!.after).toMatchObject({ x: 50 });
    // Someone else moving it is a commit of their own.
    as({ key: 'bob@example.com', name: 'Bob' });
    await svc.placements.move(rootDiagram, { moves: [{ id: p.id, x: 99, y: 0 }] });
    expect((await svc.history.list(id)).commits).toHaveLength(4);
  });

  it('keeps imports as one commit and deletes the history with the landscape', async () => {
    const { svc, repo, id } = await setup();
    const doc = await svc.landscapes.export(id);
    const imported = (await svc.landscapes.import(doc, { name: 'Copy' })).data;
    expect(await messages(svc, imported.id)).toEqual(['Import landscape “Copy”']);
    await svc.landscapes.delete(id);
    expect(await repo.commits.page(id, 10)).toEqual([]);
  });
});

describe('AI agents', () => {
  it('their calls join one open commit until finished; others break it', async () => {
    const { svc, id, as } = await setup();
    as(AGENT_AUTHOR);
    await svc.objects.create(id, { type: 'system', name: 'A' });
    await svc.objects.create(id, { type: 'system', name: 'B' });
    expect((await svc.history.list(id)).commits).toHaveLength(2);
    const finished = await svc.history.finishAgentChange(id, 'Add A and B');
    expect(finished).toMatchObject({ message: 'Add A and B', sealed: true, changeCount: 4 });
    expect(await svc.history.finishAgentChange(id)).toBeNull();
    await svc.objects.create(id, { type: 'system', name: 'C' });
    as({ key: 'ada@example.com', name: 'Ada' });
    await svc.objects.create(id, { type: 'system', name: 'D' });
    as(AGENT_AUTHOR);
    await svc.objects.create(id, { type: 'system', name: 'E' });
    expect(await messages(svc, id)).toEqual([
      'Add system “E”',
      'Add system “D”',
      'Add system “C”',
      'Add A and B',
      'Create landscape “Shop”',
    ]);
    // The whole agent commit reverts as one.
    const ab = (await svc.history.list(id)).commits[3]!;
    await svc.history.revert(ab.id);
    expect((await svc.landscapes.snapshot(id)).objects.map((o) => o.name).sort()).toEqual([
      'C',
      'D',
      'E',
    ]);
  });
});

describe('step-by-step playback', () => {
  it('splits a change into steps that add up to it, parents first', async () => {
    const repo = new MemoryRepository({ driver: 'memory' });
    await repo.migrate();
    const svc = createServices(repo);
    const { data } = await svc.landscapes.create({ name: 'S' });
    const before = await svc.landscapes.snapshot(data.landscape.id);
    const r = await svc.landscapes.sync(data.landscape.id, {
      systems: [{ name: 'Shop', apps: [{ name: 'Web' }, { name: 'API' }] }, { name: 'Pay' }],
      connections: [{ from: 'Web', to: 'API', description: 'Calls' }],
    });
    const steps = stageChanges(r.changes);
    expect(steps.length).toBeGreaterThan(3);
    const all = applyChanges(before, r.changes);
    const stepwise = steps.reduce((s, c) => applyChanges(s, c), before);
    const norm = (s: typeof all) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(s).map(([k, v]) => [
            k,
            Array.isArray(v) ? [...v].sort((a, b) => (a.id < b.id ? -1 : 1)) : v,
          ]),
        ),
      );
    expect(norm(stepwise)).toBe(norm(all));
    const idx = (name: string) =>
      steps.findIndex((s) => (s.upsert.objects ?? []).some((o) => o.name === name));
    expect(idx('Shop')).toBeLessThan(idx('Web'));
    expect(stageChanges(r.changes, 2)).toHaveLength(2);
  });
});
