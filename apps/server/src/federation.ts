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
import {
  checkSigned,
  decodeInvite,
  encodeInvite,
  fingerprint,
  INVITE_TTL_MS,
  inviteMarker,
  isPublicKey,
  newToken,
  NonceCache,
  parseInviteMarker,
  sameText,
  sha256,
  signedHeaders,
  signText,
  verifyText,
  type Identity,
} from './federation-crypto';

/**
 * Connecting archlens instances ("federation").
 *
 * Every instance has an Ed25519 key pair (created on first use, kept in the instance settings).
 * An admin creates an invitation: it holds this instance's address, name and public key, and a
 * one-time token that expires after a week. The other instance's admin pastes it; their server
 * then does the rest on its own: it calls ours, signed with its private key and carrying the
 * token, and we answer with a signature of our own that it checks against the public key in the
 * invitation. From then on both sides know each other's public key and every call between them
 * is signed (method, path, time, nonce and body), so no shared secret ever travels or is stored.
 * Either side can close the connection at any time: it forgets the other's key (so their calls
 * are refused) and tells them.
 *
 * Connections made with version 1 keys (a shared secret each way) keep working.
 */

const CALL_TIMEOUT_MS = 5000;
const ED = 'ed25519:';

export interface FederationOptions {
  /** This instance's public address (PUBLIC_URL); otherwise taken from the request. */
  publicUrl?: string;
  /** The name other instances see. */
  instanceName: string;
  /** fetch used to call other instances (tests inject one). */
  fetch?: typeof fetch;
  /** What each landscape shares with which instance (absent: not shared). */
  sharingRules: () => Promise<Map<string, SharingRule>>;
  /** This instance's signing key (created and stored on first use). */
  identity: () => Promise<Identity>;
}

/** Version 1 key (kept to read old keys in tests and messages). */
export const LEGACY_KEY_PREFIX = 'archlens-key-1.';

/** A peer as the admin UI sees it: never any secret. */
export interface PeerView {
  id: string;
  name: string;
  url: string;
  status: Peer['status'];
  note: string;
  lastSeenAt: string;
  /** We know how to reach and recognise them. */
  hasTheirKey: boolean;
  /** Fingerprint of their public key, to compare with what they see ('' for v1 or unknown). */
  fingerprint: string;
  /** An invitation of ours is waiting to be used (until this time). */
  inviteExpiresAt: string;
  createdAt: string;
}

const theirPublicKey = (p: Peer) =>
  p.theirSecret.startsWith(ED) ? p.theirSecret.slice(ED.length) : '';

function view(p: Peer): PeerView {
  const invite = parseInviteMarker(p.ourSecretHash);
  const pub = theirPublicKey(p);
  return {
    id: p.id,
    name: p.name,
    url: p.url,
    status: p.status,
    note: p.note,
    lastSeenAt: p.lastSeenAt,
    hasTheirKey: !!p.theirSecret,
    fingerprint: pub ? fingerprint(pub) : '',
    inviteExpiresAt:
      invite && p.status === 'pending' ? new Date(invite.expires * 1000).toISOString() : '',
    createdAt: p.createdAt,
  };
}

/** Raw request bodies of the peer routes (signatures cover the exact bytes). */
declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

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
  const nonces = new NonceCache();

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

  /** POST or GET to another instance's peer API, signed with our key (bearer for v1). */
  async function send(
    url: string,
    path: string,
    method: string,
    body: unknown,
    auth: { bearer: string } | 'sign',
  ): Promise<Response> {
    const fullPath = `/api/federation/peer/${path}`;
    const text = method === 'POST' ? JSON.stringify(body ?? {}) : '';
    const headers: Record<string, string> =
      auth === 'sign'
        ? signedHeaders(await options.identity(), method, fullPath, text)
        : { authorization: `Bearer ${auth.bearer}` };
    if (method === 'POST') headers['content-type'] = 'application/json';
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
    try {
      return await doFetch(`${url}${fullPath}`, {
        method,
        headers,
        body: method === 'POST' ? text : undefined,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(t);
    }
  }

  /** Call a connected instance. */
  async function call<T>(p: Peer, path: string, method = 'GET'): Promise<T> {
    if (!p.url || !p.theirSecret)
      throw new ModelError('CONFLICT', 'This connection is not complete yet');
    let res: Response;
    try {
      res = await send(
        p.url,
        path,
        method,
        { name: options.instanceName },
        theirPublicKey(p) ? 'sign' : { bearer: p.theirSecret },
      );
    } catch {
      throw new ModelError('CONFLICT', `${p.name} at ${p.url} cannot be reached`);
    }
    if (res.status === 401)
      throw new ModelError('CONFLICT', `${p.name} does not accept this connection (closed)`);
    if (!res.ok) throw new ModelError('CONFLICT', `${p.name} answered ${res.status}`);
    return (await res.json()) as T;
  }

  /** Check the connection: they answer while it is open on their side. */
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
      // Refused: they closed it. Unreachable: keep the status, note why.
      return save(p, { note: (e as Error).message });
    }
  }

  /** The connected instance calling us: a signed request from a key we know (or a v1 secret). */
  async function caller(req: FastifyRequest): Promise<Peer | null> {
    const peers = (await repo.peers.list()).filter((p) => p.status !== 'closed');
    if (req.headers['x-archlens-key']) {
      const signed = checkSigned(
        req.headers,
        req.method,
        req.url.split('?')[0]!,
        req.rawBody ?? '',
        nonces,
      );
      if (!signed.ok) return null;
      return peers.find((p) => sameText(p.theirSecret, ED + signed.publicKey)) ?? null;
    }
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) return null;
    const hash = sha256(m[1]!.trim());
    return peers.find((p) => !theirPublicKey(p) && sameText(p.ourSecretHash, hash)) ?? null;
  }

  // ---- admin API (people using this instance) -------------------------------------------------

  app.get('/api/federation', async (req) => {
    const id = await options.identity();
    return {
      instanceName: options.instanceName,
      url: ourUrl(req),
      fingerprint: fingerprint(id.publicKey),
      peers: (await repo.peers.list())
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(view),
    };
  });

  /** Invite another instance: a one-time invitation to paste there (shown once). */
  app.post<{ Body: { label?: string } }>('/api/federation/invites', async (req, reply) => {
    const id = await options.identity();
    const token = newToken();
    const expires = Math.floor((Date.now() + INVITE_TTL_MS) / 1000);
    const now = nowIso();
    const peer: Peer = {
      id: uuidv7(),
      name:
        String(req.body?.label ?? '')
          .trim()
          .slice(0, 200) || 'Invited instance',
      url: '',
      ourSecretHash: inviteMarker(token, expires),
      theirSecret: '',
      status: 'pending',
      note: 'Waiting for them to use the invitation',
      lastSeenAt: '',
      createdAt: now,
      updatedAt: now,
    };
    await repo.peers.insert([peer]);
    const invite = encodeInvite({
      url: ourUrl(req),
      name: options.instanceName,
      publicKey: id.publicKey,
      token,
      expires,
    });
    return reply.status(201).send({ peer: view(peer), invite });
  });

  /** Use an invitation from another instance: our server completes the handshake on its own. */
  app.post<{ Body: { invite?: string } }>('/api/federation/accept', async (req, reply) => {
    const inv = decodeInvite(String(req.body?.invite ?? ''));
    const id = await options.identity();
    if (inv.publicKey === id.publicKey)
      throw new ModelError('VALIDATION', 'That invitation is from this instance');
    if (inv.expires * 1000 < Date.now())
      throw new ModelError('VALIDATION', 'The invitation has expired: ask for a new one');
    const existing = (await repo.peers.list()).find(
      (p) => p.status !== 'closed' && theirPublicKey(p) === inv.publicKey,
    );
    if (existing) throw new ModelError('CONFLICT', `Already connected to ${existing.name}`);

    let res: Response;
    try {
      res = await send(
        inv.url,
        'handshake',
        'POST',
        { token: inv.token, url: ourUrl(req), name: options.instanceName },
        'sign',
      );
    } catch {
      throw new ModelError('CONFLICT', `${inv.name} at ${inv.url} cannot be reached`);
    }
    const answer = (await res.json().catch(() => ({}))) as {
      name?: string;
      signature?: string;
      message?: string;
    };
    if (!res.ok)
      throw new ModelError('CONFLICT', answer.message ?? `${inv.name} answered ${res.status}`);
    // The answer must be signed by the key in the invitation: we reached the right instance.
    if (
      !answer.signature ||
      !verifyText(inv.publicKey, handshakeProof(inv.token, id.publicKey), answer.signature)
    )
      throw new ModelError('CONFLICT', `${inv.name} could not prove it holds the invitation's key`);
    const now = nowIso();
    const peer: Peer = {
      id: uuidv7(),
      name: String(answer.name || inv.name).slice(0, 200),
      url: inv.url,
      ourSecretHash: '',
      theirSecret: ED + inv.publicKey,
      status: 'connected',
      note: '',
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await repo.peers.insert([peer]);
    req.log.info({ peer: peer.id }, 'connected to another instance');
    return reply.status(201).send(view(peer));
  });

  /** Check the connection now (refreshes the status). */
  app.post<{ Params: { id: string } }>('/api/federation/peers/:id/check', async (req) => {
    const p = await getPeer(req.params.id);
    if (p.status === 'closed' || !p.theirSecret) return view(p);
    return view(await hello(p));
  });

  /** Close: forget their key (and any unused invitation) and tell them. Links stay. */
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

  // ---- peer API (other instances; every request signed) -----------------------------------------

  const notConnected = { error: 'NOT_CONNECTED', message: 'Unknown or closed connection' };

  app.register(async (peerApi) => {
    // Keep the exact body: the signature covers its bytes.
    peerApi.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
      req.rawBody = String(body);
      try {
        done(null, body ? JSON.parse(String(body)) : {});
      } catch (e) {
        done(e as Error, undefined);
      }
    });

    /** Someone uses our invitation. Their request is signed with the key they will use. */
    peerApi.post<{ Body: { token?: unknown; url?: unknown; name?: unknown } }>(
      '/api/federation/peer/handshake',
      async (req, reply) => {
        const signed = checkSigned(
          req.headers,
          req.method,
          req.url.split('?')[0]!,
          req.rawBody ?? '',
          nonces,
        );
        if (!signed.ok || !isPublicKey(signed.publicKey))
          return reply.status(401).send({ error: 'NOT_SIGNED', message: 'Request not signed' });
        const token = typeof req.body?.token === 'string' ? req.body.token : '';
        let url: URL;
        try {
          url = new URL(String(req.body?.url));
          if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
        } catch {
          return reply.status(400).send({ error: 'VALIDATION', message: 'Address missing' });
        }
        const hash = sha256(token);
        const peer = (await repo.peers.list()).find((p) => {
          const m = p.status === 'pending' ? parseInviteMarker(p.ourSecretHash) : null;
          return m && sameText(m.hash, hash);
        });
        const marker = peer && parseInviteMarker(peer.ourSecretHash);
        if (!peer || !marker)
          return reply
            .status(401)
            .send({ error: 'NOT_INVITED', message: 'The invitation is unknown or already used' });
        if (marker.expires * 1000 < Date.now())
          return reply
            .status(401)
            .send({ error: 'NOT_INVITED', message: 'The invitation has expired' });
        const name =
          String(req.body?.name ?? '')
            .trim()
            .slice(0, 200) || peer.name;
        await save(peer, {
          name,
          url: url.toString().replace(/\/+$/, ''),
          ourSecretHash: '', // one time only
          theirSecret: ED + signed.publicKey,
          status: 'connected',
          note: '',
          lastSeenAt: nowIso(),
        });
        req.log.info({ peer: peer.id }, 'invitation used: connected');
        const id = await options.identity();
        return {
          name: options.instanceName,
          signature: signText(id, handshakeProof(token, signed.publicKey)),
        };
      },
    );

    peerApi.post('/api/federation/peer/hello', async (req, reply) => {
      const p = await caller(req);
      if (!p) return reply.status(401).send(notConnected);
      await save(p, {
        status: p.theirSecret ? 'connected' : 'pending',
        note: p.theirSecret ? '' : 'They added your key: add theirs to finish',
        lastSeenAt: nowIso(),
      });
      return { name: options.instanceName, haveYourKey: !!p.theirSecret };
    });

    peerApi.get('/api/federation/peer/catalog', async (req, reply) => {
      const p = await caller(req);
      if (!p || p.status !== 'connected') return reply.status(401).send(notConnected);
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
            !l.fromObjectId ||
            names.get(l.landscapeId)!.objects.some((o) => o.id === l.fromObjectId),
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

    peerApi.post('/api/federation/peer/bye', async (req, reply) => {
      const p = await caller(req);
      if (!p) return reply.status(401).send(notConnected);
      await save(p, {
        status: 'closed',
        ourSecretHash: '',
        theirSecret: '',
        note: `Closed by ${p.name}`,
      });
      return { closed: true };
    });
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

/** What the inviter signs in its answer: binds the invitation token to the accepting key. */
export const handshakeProof = (token: string, acceptingKey: string) =>
  `archlens-v2-handshake\n${sha256(token)}\n${acceptingKey}`;
