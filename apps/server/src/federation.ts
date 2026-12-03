import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Services } from '@archlens/core';
import {
  catalogFor,
  ModelError,
  nowIso,
  uuidv7,
  type CatalogLandscape,
  type IncomingLink,
  type Peer,
  type RemoteInstance,
  type SharingRule,
} from '@archlens/model';
import type { Repository } from '@archlens/storage';

/**
 * Connecting archlens instances ("federation").
 *
 * Each side creates a connection key and gives it to the other side's admin, who adds it. A key
 * holds the issuer's address, its name and a fresh random secret. Whoever holds our key can call
 * our peer endpoints (it proves itself with our secret); we keep only a hash of it. The
 * connection is open once both sides added the other's key: then each can see the other's
 * landscapes and the systems in them (names, types and descriptions only, read-only), and the
 * links pointing at its own landscapes. Either side can close it at any time: its secret is
 * forgotten (so the other side is refused from then on) and the other side is told.
 */

export const KEY_PREFIX = 'archlens-key-1.';
const SECRET_BYTES = 32;
const CALL_TIMEOUT_MS = 5000;

export interface FederationOptions {
  /** This instance's public address (PUBLIC_URL); otherwise taken from the request. */
  publicUrl?: string;
  /** The name other instances see. */
  instanceName: string;
  /** fetch used to call other instances (tests inject one). */
  fetch?: typeof fetch;
  /** What each landscape shares with which instance (absent: not shared). */
  sharingRules: () => Promise<Map<string, SharingRule>>;
}

interface KeyContent {
  url: string;
  name: string;
  secret: string;
}

export function encodeKey(k: KeyContent): string {
  return (
    KEY_PREFIX +
    Buffer.from(JSON.stringify({ v: 1, u: k.url, n: k.name, s: k.secret })).toString('base64url')
  );
}

export function decodeKey(key: string): KeyContent {
  const trimmed = key.trim();
  if (!trimmed.startsWith(KEY_PREFIX))
    throw new ModelError('VALIDATION', 'That is not an archlens connection key');
  try {
    const j = JSON.parse(
      Buffer.from(trimmed.slice(KEY_PREFIX.length), 'base64url').toString('utf8'),
    );
    const url = new URL(String(j.u));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    if (typeof j.s !== 'string' || j.s.length < 32) throw new Error('secret');
    return {
      url: url.toString().replace(/\/+$/, ''),
      name: String(j.n ?? 'archlens').slice(0, 200),
      secret: j.s,
    };
  } catch {
    throw new ModelError('VALIDATION', 'The connection key is damaged (copy all of it)');
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function sameHash(a: string, b: string) {
  if (!a || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** A peer as the admin UI sees it: never any secret. */
export interface PeerView {
  id: string;
  name: string;
  url: string;
  status: Peer['status'];
  note: string;
  lastSeenAt: string;
  /** We added their key. */
  hasTheirKey: boolean;
  createdAt: string;
}

const view = (p: Peer): PeerView => ({
  id: p.id,
  name: p.name,
  url: p.url,
  status: p.status,
  note: p.note,
  lastSeenAt: p.lastSeenAt,
  hasTheirKey: !!p.theirSecret,
  createdAt: p.createdAt,
});

export interface Federation {
  /** Remote instances for the landscape map (their catalogs fetched now, in parallel). */
  remotes(): Promise<RemoteInstance[]>;
}

export function registerFederation(
  app: FastifyInstance,
  repo: Repository,
  svc: Services,
  options: FederationOptions,
): Federation {
  const doFetch = options.fetch ?? fetch;

  const ourUrl = (req: FastifyRequest) =>
    (options.publicUrl ?? `${req.protocol}://${req.host}`).replace(/\/+$/, '');

  async function save(p: Peer, patch: Partial<Peer>): Promise<Peer> {
    const next = { ...p, ...patch, updatedAt: nowIso() };
    await repo.peers.update(next);
    return next;
  }

  async function getPeer(id: string): Promise<Peer> {
    const p = await repo.peers.get(id);
    if (!p) throw new ModelError('NOT_FOUND', `Connection ${id} not found`);
    return p;
  }

  /** Call the other instance with the secret from their key. */
  async function call<T>(p: Peer, path: string, method = 'GET'): Promise<T> {
    if (!p.url || !p.theirSecret)
      throw new ModelError('CONFLICT', 'Their key has not been added yet');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
    let res: Response;
    try {
      res = await doFetch(`${p.url}/api/federation/peer/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${p.theirSecret}`,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        body: method === 'POST' ? JSON.stringify({ name: options.instanceName }) : undefined,
        signal: ctrl.signal,
      });
    } catch {
      throw new ModelError('CONFLICT', `${p.name} at ${p.url} cannot be reached`);
    } finally {
      clearTimeout(t);
    }
    if (res.status === 401)
      throw new ModelError(
        'CONFLICT',
        `${p.name} does not accept this connection (closed or key replaced)`,
      );
    if (!res.ok) throw new ModelError('CONFLICT', `${p.name} answered ${res.status}`);
    return (await res.json()) as T;
  }

  /** Ask them whether they have our key too; the connection opens when both have both. */
  async function hello(p: Peer): Promise<Peer> {
    try {
      const r = await call<{ name: string; haveYourKey: boolean }>(p, 'hello', 'POST');
      return save(p, {
        name: r.name || p.name,
        status: r.haveYourKey ? 'connected' : 'pending',
        note: r.haveYourKey ? '' : `Waiting for ${r.name || p.name} to add your key`,
        lastSeenAt: nowIso(),
      });
    } catch (e) {
      // Refused: they closed it (or replaced the key). Unreachable: keep the status, note why.
      return save(p, { note: (e as Error).message });
    }
  }

  /** The peer calling us, identified by the secret we put in our key. */
  async function caller(req: FastifyRequest): Promise<Peer | null> {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) return null;
    const hash = sha256(m[1]!.trim());
    for (const p of await repo.peers.list())
      if (p.status !== 'closed' && sameHash(p.ourSecretHash, hash)) return p;
    return null;
  }

  // ---- admin API (people using this instance) -------------------------------------------------

  app.get('/api/federation', async (req) => ({
    instanceName: options.instanceName,
    url: ourUrl(req),
    peers: (await repo.peers.list())
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(view),
  }));

  /** New connection: creates our key; with their key, adds it too and says hello. */
  app.post<{ Body: { theirKey?: string; label?: string } }>(
    '/api/federation/peers',
    async (req, reply) => {
      const theirs = req.body?.theirKey ? decodeKey(req.body.theirKey) : null;
      const secret = randomBytes(SECRET_BYTES).toString('base64url');
      const now = nowIso();
      let peer: Peer = {
        id: uuidv7(),
        name:
          theirs?.name ??
          (String(req.body?.label ?? '')
            .trim()
            .slice(0, 200) ||
            'New connection'),
        url: theirs?.url ?? '',
        ourSecretHash: sha256(secret),
        theirSecret: theirs?.secret ?? '',
        status: 'pending',
        note: theirs ? '' : 'Waiting for their key',
        lastSeenAt: '',
        createdAt: now,
        updatedAt: now,
      };
      await repo.peers.insert([peer]);
      if (theirs) peer = await hello(peer);
      const key = encodeKey({ url: ourUrl(req), name: options.instanceName, secret });
      return reply.status(201).send({ peer: view(peer), key });
    },
  );

  /** Add their key to a connection we started. */
  app.post<{ Params: { id: string }; Body: { theirKey?: string } }>(
    '/api/federation/peers/:id/key',
    async (req) => {
      const p = await getPeer(req.params.id);
      if (p.status === 'closed') throw new ModelError('CONFLICT', 'This connection was closed');
      const theirs = decodeKey(String(req.body?.theirKey ?? ''));
      const updated = await save(p, {
        url: theirs.url,
        name: theirs.name,
        theirSecret: theirs.secret,
      });
      return view(await hello(updated));
    },
  );

  /** Check the connection now (refreshes the status). */
  app.post<{ Params: { id: string } }>('/api/federation/peers/:id/check', async (req) => {
    const p = await getPeer(req.params.id);
    if (p.status === 'closed' || !p.theirSecret) return view(p);
    return view(await hello(p));
  });

  /** Close: forget both secrets and tell them. Links to them stay, marked disconnected. */
  app.post<{ Params: { id: string } }>('/api/federation/peers/:id/close', async (req) => {
    const p = await getPeer(req.params.id);
    if (p.theirSecret) await call(p, 'bye', 'POST').catch(() => undefined);
    return view(
      await save(p, {
        status: 'closed',
        ourSecretHash: '',
        theirSecret: '',
        note: 'Closed by you',
      }),
    );
  });

  /** Remove a closed (or never completed) connection entirely. */
  app.delete<{ Params: { id: string } }>('/api/federation/peers/:id', async (req) => {
    const p = await getPeer(req.params.id);
    if (p.status === 'connected')
      throw new ModelError('CONFLICT', 'Close the connection before removing it');
    await repo.peers.delete([p.id]);
    return { removed: p.id };
  });

  /** What they share (for picking a link target). */
  app.get<{ Params: { id: string } }>('/api/federation/peers/:id/catalog', async (req) => {
    const p = await getPeer(req.params.id);
    if (p.status !== 'connected') throw new ModelError('CONFLICT', `Not connected to ${p.name}`);
    const r = await call<{ name: string; landscapes: CatalogLandscape[] }>(p, 'catalog');
    await save(p, { lastSeenAt: nowIso(), note: '' });
    return { peer: view(p), landscapes: r.landscapes };
  });

  // ---- peer API (other instances; authenticated by the secret in our key) ----------------------

  app.post('/api/federation/peer/hello', async (req, reply) => {
    const p = await caller(req);
    if (!p)
      return reply
        .status(401)
        .send({ error: 'NOT_CONNECTED', message: 'Unknown or closed connection' });
    // They proved they hold our key. If we hold theirs too, the connection is open on our side.
    await save(p, {
      status: p.theirSecret ? 'connected' : 'pending',
      note: p.theirSecret ? '' : 'They added your key: add theirs to finish',
      lastSeenAt: nowIso(),
    });
    return { name: options.instanceName, haveYourKey: !!p.theirSecret };
  });

  app.get('/api/federation/peer/catalog', async (req, reply) => {
    const p = await caller(req);
    if (!p || p.status !== 'connected')
      return reply.status(401).send({ error: 'NOT_CONNECTED', message: 'Not connected' });
    await save(p, { lastSeenAt: nowIso() });
    const ws = await svc.workspace();
    // Only what the admins chose to share with this instance, without hidden objects.
    const shared = catalogFor(p.id, ws.landscapes, await options.sharingRules());
    const names = new Map(shared.map((l) => [l.id, l]));
    // Our links to them: they show up on their map as links coming in (only from what they
    // may see: a shared landscape, and an object in it that is not hidden).
    const incoming: IncomingLink[] = ws.links
      .filter((l) => l.peerId === p.id && names.has(l.landscapeId))
      .filter(
        (l) =>
          !l.fromObjectId || names.get(l.landscapeId)!.objects.some((o) => o.id === l.fromObjectId),
      )
      .map((l) => {
        const from = names.get(l.landscapeId);
        return {
          id: l.id,
          fromLandscapeId: l.landscapeId,
          fromLandscapeName: from?.name ?? '',
          fromObjectName: l.fromObjectId
            ? (from?.objects.find((o) => o.id === l.fromObjectId)?.name ?? '')
            : '',
          targetLandscapeId: l.targetLandscapeId,
          targetObjectId: l.targetObjectId,
          description: l.description,
          technology: l.technology,
        };
      });
    return { name: options.instanceName, landscapes: shared, incoming };
  });

  app.post('/api/federation/peer/bye', async (req, reply) => {
    const p = await caller(req);
    if (!p) return reply.status(401).send({ error: 'NOT_CONNECTED', message: 'Not connected' });
    await save(p, {
      status: 'closed',
      ourSecretHash: '',
      theirSecret: '',
      note: `Closed by ${p.name}`,
    });
    return { closed: true };
  });

  return {
    async remotes() {
      const peers = await repo.peers.list();
      return Promise.all(
        peers.map(async (p): Promise<RemoteInstance> => {
          const base = { peerId: p.id, name: p.name, status: p.status };
          if (p.status !== 'connected') return base;
          try {
            const r = await call<{ landscapes: CatalogLandscape[]; incoming: IncomingLink[] }>(
              p,
              'catalog',
            );
            return { ...base, landscapes: r.landscapes, incoming: r.incoming };
          } catch (e) {
            return { ...base, error: (e as Error).message };
          }
        }),
      );
    },
  };
}
