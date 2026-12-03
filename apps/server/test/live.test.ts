import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryRepository } from '@archlens/storage/browser';
import type { LiveEvent } from '@archlens/core';
import { buildApp } from '../src/app';

let app: FastifyInstance;
let base: string;

beforeAll(async () => {
  const repo = new MemoryRepository({ driver: 'memory' });
  await repo.migrate();
  app = buildApp(repo).app;
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => {
  await app.close();
});

/** Opens GET /api/live and collects the events it receives. */
async function connect(landscapeId: string, clientId: string, name: string) {
  const ctrl = new AbortController();
  const res = await fetch(
    `${base}/api/live?landscapeId=${landscapeId}&clientId=${clientId}&name=${encodeURIComponent(name)}`,
    { signal: ctrl.signal },
  );
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const events: LiveEvent[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let i;
        while ((i = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          const data = block.split('\n').find((l) => l.startsWith('data: '));
          if (data) events.push(JSON.parse(data.slice(6)));
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const waitFor = async (pred: (e: LiveEvent) => boolean) => {
    for (let t = 0; t < 100; t++) {
      const hit = events.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no matching event; got ${JSON.stringify(events.map((e) => e.type))}`);
  };
  return { events, waitFor, close: () => ctrl.abort() };
}

describe('live collaboration', () => {
  it('pushes changes to everyone else on the landscape and shares presence', async () => {
    const l = await (
      await fetch(`${base}/api/landscapes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Live' }),
      })
    ).json();
    const other = await (
      await fetch(`${base}/api/landscapes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Elsewhere' }),
      })
    ).json();

    const ada = await connect(l.data.landscape.id, 'tab-ada', 'Ada');
    const bob = await connect(l.data.landscape.id, 'tab-bob', 'Bob');
    const eve = await connect(other.data.landscape.id, 'tab-eve', 'Eve');

    // Presence: both people on the landscape see each other, with a colour.
    const seen = (await ada.waitFor(
      (e) => e.type === 'presence' && e.peers.length === 2,
    )) as Extract<LiveEvent, { type: 'presence' }>;
    expect(seen.peers.map((p) => p.name).sort()).toEqual(['Ada', 'Bob']);
    expect(seen.peers[0]!.color).toMatch(/^#/);

    // Ada adds a system: Bob is told, marked as coming from Ada's tab. Eve is not.
    const created = await fetch(`${base}/api/landscapes/${l.data.landscape.id}/objects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-archlens-client': 'tab-ada' },
      body: JSON.stringify({ type: 'system', name: 'Billing', parentId: null }),
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const change = (await bob.waitFor((e) => e.type === 'changes')) as Extract<
      LiveEvent,
      { type: 'changes' }
    >;
    expect(change.origin).toBe('tab-ada');
    expect(change.changes.upsert.objects?.[0]?.name).toBe('Billing');
    await new Promise((r) => setTimeout(r, 100));
    expect(eve.events.some((e) => e.type === 'changes')).toBe(false);

    // Bob selects something: Ada sees where he is.
    const r = await fetch(`${base}/api/live/presence`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'tab-bob',
        view: 'diagrams',
        diagramId: 'd1',
        selectedId: change.changes.upsert.objects![0]!.id,
        cursor: { x: 10.4, y: 20 },
      }),
    });
    expect(r.status).toBe(204);
    await ada.waitFor(
      (e) =>
        e.type === 'presence' &&
        e.peers.some((p) => p.name === 'Bob' && p.diagramId === 'd1' && p.cursor?.x === 10),
    );

    // Bob leaves: Ada sees only herself.
    bob.close();
    await ada.waitFor(
      (e) => e.type === 'presence' && e.peers.length === 1 && e.peers[0]!.name === 'Ada',
    );
    ada.close();
    eve.close();
  });
});
