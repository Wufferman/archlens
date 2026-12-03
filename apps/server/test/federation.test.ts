import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryRepository } from '@archlens/storage/browser';
import { buildLandscapeMap } from '@archlens/model';
import { buildApp } from '../src/app';
import { createHash } from 'node:crypto';
import { decodeInvite, fingerprint } from '../src/federation-crypto';

interface Instance {
  app: FastifyInstance;
  repo: MemoryRepository;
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
    repo,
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

/** An instance's public key, as it shows in its invitations. */
async function keyOf(i: Instance): Promise<string> {
  const inv = await i.call('POST', '/api/federation/invites', { label: 'probe' });
  await i.call('DELETE', `/api/federation/peers/${inv.body.peer.id}`);
  return decodeInvite(inv.body.invite).publicKey;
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
  it('connects with one invitation, shares what admins choose, and either side can close', async () => {
    // Alpha's admin invites Beta: the invitation carries Alpha's public key and a one-time token.
    const inv = await a.call('POST', '/api/federation/invites', { label: 'Beta team' });
    expect(inv.status).toBe(201);
    expect(inv.body.invite).toMatch(/^archlens-invite-2\./);
    const decoded = decodeInvite(inv.body.invite);
    expect(decoded.url).toBe(a.url);
    const aPeerId = inv.body.peer.id;
    expect(inv.body.peer).toMatchObject({ status: 'pending', hasTheirKey: false });
    expect(inv.body.peer.inviteExpiresAt).not.toBe('');

    // Beta's admin pastes it; Beta's server completes the signed handshake on its own.
    const accepted = await b.call('POST', '/api/federation/accept', { invite: inv.body.invite });
    expect(accepted.status).toBe(201);
    expect(accepted.body).toMatchObject({ name: 'Alpha', status: 'connected' });
    const bPeerId = accepted.body.id;
    const aOverview = (await a.call('GET', '/api/federation')).body;
    expect(aOverview.peers[0]).toMatchObject({
      name: 'Beta',
      status: 'connected',
      inviteExpiresAt: '',
    });
    // Both sides can compare fingerprints of the other's key.
    const bOverview = (await b.call('GET', '/api/federation')).body;
    expect(aOverview.peers[0].fingerprint).toBe(bOverview.fingerprint);
    expect(bOverview.peers[0].fingerprint).toBe(aOverview.fingerprint);
    expect(fingerprint(decoded.publicKey)).toBe(aOverview.fingerprint);
    // No secret or private key ever reaches the browser.
    expect(JSON.stringify(aOverview) + JSON.stringify(bOverview)).not.toMatch(/secret|private/i);

    // The invitation works once.
    const again = await b.call('POST', '/api/federation/accept', { invite: inv.body.invite });
    expect(again.status).toBe(409);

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

    // A stranger with a made-up secret, or an unsigned or tampered request, is refused.
    const stranger = await fetch(`${a.url}/api/federation/peer/catalog`, {
      headers: { authorization: 'Bearer not-a-real-secret-not-a-real-secret' },
    });
    expect(stranger.status).toBe(401);
    const forged = await fetch(`${a.url}/api/federation/peer/catalog`, {
      headers: {
        'x-archlens-key': bOverview.peers[0] ? await keyOf(b) : '',
        'x-archlens-date': new Date().toISOString(),
        'x-archlens-nonce': 'n0nce',
        'x-archlens-signature': 'AAAA',
      },
    });
    expect(forged.status).toBe(401);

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

  it('rejects damaged, foreign and own invitations', async () => {
    const r = await a.call('POST', '/api/federation/accept', {
      invite: 'archlens-invite-2.garbage',
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/damaged/);
    const v1 = await a.call('POST', '/api/federation/accept', { invite: 'archlens-key-1.abc' });
    expect(v1.body.message).toMatch(/not an archlens invitation/);
    const own = await a.call('POST', '/api/federation/invites', {});
    const self = await a.call('POST', '/api/federation/accept', { invite: own.body.invite });
    expect(self.body.message).toMatch(/from this instance/);
  });

  it('keeps connections made with version 1 keys working', async () => {
    // Before key pairs, each side held the other's shared secret and a hash of its own.
    const secretA = 'a'.repeat(43);
    const secretB = 'b'.repeat(43);
    const hash = (s: string) => createHash('sha256').update(s).digest('hex');
    const now = new Date().toISOString();
    const row = (id: string, name: string, url: string, ours: string, theirs: string) => ({
      id,
      name,
      url,
      ourSecretHash: hash(ours),
      theirSecret: theirs,
      status: 'connected' as const,
      note: '',
      lastSeenAt: '',
      createdAt: now,
      updatedAt: now,
    });
    await a.repo.peers.insert([
      row('01900000-0000-7000-8000-00000000000a', 'Beta v1', b.url, secretA, secretB),
    ]);
    await b.repo.peers.insert([
      row('01900000-0000-7000-8000-00000000000b', 'Alpha v1', a.url, secretB, secretA),
    ]);
    const check = await a.call(
      'POST',
      '/api/federation/peers/01900000-0000-7000-8000-00000000000a/check',
    );
    expect(check.body).toMatchObject({ status: 'connected', note: '' });
  });
});
