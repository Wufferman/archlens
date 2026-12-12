import { describe, expect, it } from 'vitest';
import { MemoryRepository } from '@archlens/storage/browser';
import { createServices, type ChangeEvent } from '../src';

describe('live change events', () => {
  it('reports each committed mutation with the landscapes it touched', async () => {
    const events: ChangeEvent[] = [];
    const repo = new MemoryRepository({ driver: 'memory' });
    await repo.migrate();
    const svc = createServices(repo, { onChange: (e) => events.push(e) });

    const l = await svc.landscapes.seedDemo();
    const landscapeId = l.data.id;
    // The demo seeds three linked landscapes in one go: all are reported.
    expect(events.at(-1)!.landscapeIds).toContain(landscapeId);
    expect(events.at(-1)!.landscapeIds).toHaveLength(3);

    const snapshot = await svc.landscapes.snapshot(landscapeId);
    const app = snapshot.objects.find((o) => o.name === 'API')!;
    events.length = 0;
    await svc.objects.update(app.id, { name: 'API gateway' });
    expect(events).toHaveLength(1);
    expect(events[0]!.landscapeIds).toEqual([landscapeId]);
    expect(events[0]!.changes.upsert.objects?.[0]?.name).toBe('API gateway');

    // A delete only removes ids, yet listeners still learn which landscape it was.
    events.length = 0;
    await svc.objects.delete(app.id);
    expect(events[0]!.landscapeIds).toEqual([landscapeId]);
    expect(events[0]!.changes.remove.objects).toContain(app.id);
  });

  it('says nothing when a mutation fails and rolls back', async () => {
    const events: ChangeEvent[] = [];
    const repo = new MemoryRepository({ driver: 'memory' });
    await repo.migrate();
    const svc = createServices(repo, { onChange: (e) => events.push(e) });
    await expect(svc.objects.update('missing', { name: 'x' })).rejects.toThrow();
    expect(events).toHaveLength(0);
  });
});
