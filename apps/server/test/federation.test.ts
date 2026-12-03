import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryRepository } from '@archlens/storage/browser';
import { buildLandscapeMap } from '@archlens/model';
import { buildApp } from '../src/app';
import { decodeKey } from '../src/federation';

interface Instance {
  app: FastifyInstance;
  url: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  call: <T = any>(
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; body: T }>;
}

async function start(name: string): Promise<Instance> {
  const repo = new MemoryRepository({ driver: 'memory' });
  await repo.migrate();
  const { app, services } = buildApp(repo, { federation: { instanceName: name } });
  await services.landscapes.create({ name: `${name} landscape` });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  return {
    app,
    url,
    call: async (method, path, body) => {
      const r = await fetch(`${url}${path}`, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : undefined };
    },
  };
}

let a: Instance;
let b: Instance;
beforeAll(async () => {
  a = await start('Alpha');
  b = await start('Beta');
});
afterAll(async () => {
  await a.app.close();
  await b.app.close();
});

describe('connecting two archlens instances', () => {
  it('connects only when both added the other key, shares landscapes, and either side can close', async () => {
    // Alpha creates a key and sends it to Beta's admin.
    const fromA = await a.call('POST', '/api/federation/peers', { label: 'Beta' });
    expect(fromA.status).toBe(201);
    expect(fromA.body.key).toMatch(/^archlens-key-1\./);
    expect(decodeKey(fromA.body.key).url).toBe(a.url);
    const aPeerId = fromA.body.peer.id;

    // Beta adds it and creates its own key: not connected yet (Alpha does not have Beta's key).
    const fromB = await b.call('POST', '/api/federation/peers', { theirKey: fromA.body.key });
    expect(fromB.body.peer).toMatchObject({ name: 'Alpha', status: 'pending', hasTheirKey: true });
    const bPeerId = fromB.body.peer.id;
    // Not connected: Beta cannot read Alpha's landscapes yet.
    expect((await b.call('GET', `/api/federation/peers/${bPeerId}/catalog`)).status).toBe(409);

    // Alpha adds Beta's key: both sides are connected.
    const done = await a.call('POST', `/api/federation/peers/${aPeerId}/key`, {
      theirKey: fromB.body.key,
    });
    expect(done.body).toMatchObject({ name: 'Beta', status: 'connected' });
    const bSide = await b.call('GET', '/api/federation');
    expect(bSide.body.peers[0]).toMatchObject({ name: 'Alpha', status: 'connected' });
    // Secrets never leave the server.
    expect(JSON.stringify(bSide.body)).not.toMatch(/secret/i);

    // Nothing is shared until Beta's admin chooses.
    const empty = await a.call('GET', `/api/federation/peers/${aPeerId}/catalog`);
    expect(empty.body.landscapes).toEqual([]);
    const betaId = (await b.call('GET', '/api/landscapes')).body[0].id;
    const obj = async (type: string, name: string, parentId?: string) => {
      const r = await b.call('POST', `/api/landscapes/${betaId}/objects`, { type, name, parentId });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      return r.body.data.object.id as string;
    };
    await obj('system', 'Visible');
    const secret = await obj('system', 'Secret system');
    await obj('app', 'Secret app', secret);
    await b.call('POST', '/api/landscapes', { name: 'Beta private' });
    const shared = await b.call('PUT', `/api/admin/sharing/${betaId}`, {
      peers: [bPeerId],
      hiddenObjectIds: [secret],
    });
    expect(shared.status).toBe(200);

    // Alpha discovers what Beta shares (not the private landscape, nor the hidden system and
    // what is inside it), and links one of its own landscapes to it.
    const catalog = await a.call('GET', `/api/federation/peers/${aPeerId}/catalog`);
    expect(catalog.body.landscapes[0].objects.map((o: { name: string }) => o.name).sort()).toEqual([
      'Visible',
    ]);
    expect(catalog.body.landscapes.map((l: { name: string }) => l.name)).toEqual([
      'Beta landscape',
    ]);
    const [alphaLandscape] = (await a.call('GET', '/api/landscapes')).body;
    const link = await a.call('POST', `/api/landscapes/${alphaLandscape.id}/links`, {
      peerId: aPeerId,
      targetLandscapeId: catalog.body.landscapes[0].id,
      targetLandscapeName: 'Beta landscape',
      description: 'Sends invoices',
    });
    expect(link.status).toBe(201);

    // Alpha's map shows Beta's landscape; Beta's map shows Alpha's link coming in.
    const mapA = await a.call('GET', '/api/map');
    const builtA = buildLandscapeMap(mapA.body.local, mapA.body.remotes);
    expect(builtA.nodes.find((n) => n.peerId === aPeerId)).toMatchObject({
      name: 'Beta landscape',
      instanceName: 'Beta',
      missing: false,
    });
    // Beta does not see the link while Alpha's landscape is not shared with Beta...
    const hiddenMap = await b.call('GET', '/api/map');
    expect(buildLandscapeMap(hiddenMap.body.local, hiddenMap.body.remotes).edges).toHaveLength(0);
    // ...and does once it is.
    await a.call('PUT', `/api/admin/sharing/${alphaLandscape.id}`, {
      peers: 'all',
      hiddenObjectIds: [],
    });
    const mapB = await b.call('GET', '/api/map');
    const builtB = buildLandscapeMap(mapB.body.local, mapB.body.remotes);
    expect(builtB.edges).toHaveLength(1);
    expect(builtB.edges[0]!.links[0]).toMatchObject({ description: 'Sends invoices', link: null });

    // A stranger with a made-up secret is refused.
    const stranger = await fetch(`${a.url}/api/federation/peer/catalog`, {
      headers: { authorization: 'Bearer not-a-real-secret-not-a-real-secret' },
    });
    expect(stranger.status).toBe(401);

    // Beta closes the connection: Alpha is told, and can no longer read Beta.
    const closed = await b.call('POST', `/api/federation/peers/${bPeerId}/close`);
    expect(closed.body).toMatchObject({ status: 'closed', note: 'Closed by you' });
    const aAfter = (await a.call('GET', '/api/federation')).body.peers[0];
    expect(aAfter).toMatchObject({ status: 'closed', note: 'Closed by Beta', hasTheirKey: false });
    expect((await a.call('GET', `/api/federation/peers/${aPeerId}/catalog`)).status).toBe(409);
    // Alpha's link stays, its target marked missing (disconnected).
    const mapAfter = (await a.call('GET', '/api/map')).body;
    const builtAfter = buildLandscapeMap(mapAfter.local, mapAfter.remotes);
    expect(builtAfter.nodes.find((n) => n.peerId === aPeerId)).toMatchObject({ missing: true });
    // A closed connection can be removed.
    expect((await a.call('DELETE', `/api/federation/peers/${aPeerId}`)).status).toBe(200);
  });

  it('rejects a damaged key', async () => {
    const r = await a.call('POST', '/api/federation/peers', { theirKey: 'archlens-key-1.garbage' });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/damaged/);
  });
});
