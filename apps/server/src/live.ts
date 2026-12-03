import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  presenceColor,
  sanitizeLocation,
  sanitizeName,
  type ChangeEvent,
  type LiveEvent,
  type PresenceLocation,
  type PresencePeer,
} from '@archlens/core';

/** The browser tab a request came from (header x-archlens-client), so it is not echoed back. */
const requestOrigin = new AsyncLocalStorage<{ clientId?: string; by?: string }>();

interface Peer extends PresencePeer {
  landscapeId: string;
  userId?: string;
  reply: FastifyReply;
}

const MAX_PEERS = 1000;
const KEEPALIVE_MS = 25_000;

/**
 * Real-time collaboration for one server process: everyone who has a landscape open keeps a
 * Server-Sent Events stream (GET /api/live). Every committed change is pushed to the others
 * looking at the same landscape, and presence (who is here, where, what they selected, their
 * pointer) is shared. Several server replicas would each only see their own clients (see
 * IDEAS.md); archlens runs as one instance.
 */
export class LiveHub {
  private peers = new Map<string, Peer>();
  private timer?: ReturnType<typeof setInterval>;

  /** Call from services' onChange. */
  publish(event: ChangeEvent) {
    const from = requestOrigin.getStore();
    const message: LiveEvent = {
      type: 'changes',
      landscapeIds: event.landscapeIds,
      changes: event.changes,
      origin: from?.clientId,
      by: from?.by,
    };
    const all = event.landscapeIds.length === 0;
    for (const p of this.peers.values())
      if (all || event.landscapeIds.includes(p.landscapeId)) send(p.reply, message);
  }

  register(app: FastifyInstance) {
    // Remember which tab and person made each request (for the duration of the request).
    app.addHook('onRequest', (req, _reply, done) => {
      const clientId = req.headers['x-archlens-client'];
      const by = req.user && req.user.method !== 'token' ? req.user.name : undefined;
      requestOrigin.run(
        { clientId: typeof clientId === 'string' ? clientId.slice(0, 64) : undefined, by },
        done,
      );
    });

    app.get<{ Querystring: { landscapeId?: string; clientId?: string; name?: string } }>(
      '/api/live',
      async (req, reply) => {
        const landscapeId = String(req.query.landscapeId ?? '').slice(0, 64);
        if (!landscapeId)
          return reply.status(400).send({ error: 'VALIDATION', message: 'landscapeId required' });
        if (this.peers.size >= MAX_PEERS)
          return reply.status(503).send({ error: 'BUSY', message: 'Too many live connections' });
        const clientId = String(req.query.clientId || randomUUID()).slice(0, 64);
        // Signed-in people are who they signed in as; guests pick their own display name.
        const user = req.user && req.user.method !== 'token' ? req.user : undefined;
        const name = user ? user.name : sanitizeName(req.query.name);
        const previous = this.peers.get(clientId);
        if (previous) this.drop(clientId, previous.reply); // the same tab reconnected

        reply.hijack();
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no', // nginx: stream, do not buffer
        });
        const peer: Peer = {
          clientId,
          landscapeId,
          name,
          userId: user?.id,
          color: presenceColor(user?.id ?? name),
          picture: user?.picture,
          view: 'other',
          reply,
        };
        this.peers.set(clientId, peer);
        send(reply, { type: 'hello', clientId });
        this.broadcastPresence(landscapeId);
        this.startKeepAlive();
        req.raw.on('close', () => this.drop(clientId, reply));
      },
    );

    app.post<{ Body: { clientId?: string } & PresenceLocation }>(
      '/api/live/presence',
      async (req, reply) => {
        const peer = this.peers.get(String(req.body?.clientId ?? ''));
        if (!peer) return reply.status(404).send({ error: 'NOT_FOUND', message: 'Not connected' });
        // With sign-in on, only the person who opened the stream may move its presence.
        const user = req.user && req.user.method !== 'token' ? req.user : undefined;
        if (peer.userId && peer.userId !== user?.id)
          return reply.status(403).send({ error: 'FORBIDDEN', message: 'Not your connection' });
        Object.assign(peer, sanitizeLocation(req.body));
        this.broadcastPresence(peer.landscapeId);
        return reply.status(204).send();
      },
    );

    app.addHook('preClose', async () => {
      clearInterval(this.timer);
      for (const p of this.peers.values()) p.reply.raw.end();
      this.peers.clear();
    });
  }

  private drop(clientId: string, reply: FastifyReply) {
    const peer = this.peers.get(clientId);
    if (!peer || peer.reply !== reply) return;
    this.peers.delete(clientId);
    reply.raw.end();
    this.broadcastPresence(peer.landscapeId);
  }

  private broadcastPresence(landscapeId: string) {
    const here = [...this.peers.values()].filter((p) => p.landscapeId === landscapeId);
    const message: LiveEvent = {
      type: 'presence',
      landscapeId,
      peers: here.map(
        ({ clientId, name, color, picture, view, diagramId, selectedId, cursor }) => ({
          clientId,
          name,
          color,
          picture,
          view,
          diagramId,
          selectedId,
          cursor,
        }),
      ),
    };
    for (const p of here) send(p.reply, message);
  }

  private startKeepAlive() {
    this.timer ??= setInterval(() => {
      for (const p of this.peers.values()) p.reply.raw.write(': ping\n\n');
    }, KEEPALIVE_MS);
    this.timer.unref?.();
  }

  get size() {
    return this.peers.size;
  }
}

function send(reply: FastifyReply, event: LiveEvent) {
  if (reply.raw.writableEnded) return;
  reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}
