import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryRepository } from '@archlens/storage/node';
import { buildApp } from '../src/app';
import { loadAuthConfig } from '../src/auth/config';
import { sign } from '../src/auth/crypto';
import { permissionFor } from '../src/access';

const SECRET = 'r'.repeat(40);
const TOKEN = 'agent-token-for-roles-0123';
const noFile = () => {
  throw new Error('no files in tests');
};

/** A signed session cookie, as the sign-in routes would set it. */
const cookieFor = (email: string) =>
  `archlens_session=${encodeURIComponent(
    sign(
      {
        id: `password:${email}`,
        email,
        name: email.split('@')[0],
        method: 'password',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      Buffer.from(SECRET),
    ),
  )}`;

describe('permission for each route', () => {
  it('maps methods and routes to the permission they need', () => {
    expect(permissionFor('GET', '/api/landscapes/:id/snapshot')).toBe('read');
    expect(permissionFor('POST', '/api/landscapes/:id/impact')).toBe('read');
    expect(permissionFor('POST', '/api/live/presence')).toBe('read');
    expect(permissionFor('PATCH', '/api/objects/:id')).toBe('edit');
    expect(permissionFor('POST', '/api/landscapes/:id/sync')).toBe('edit');
    expect(permissionFor('POST', '/api/landscapes/:id/restore')).toBe('edit');
    expect(permissionFor('POST', '/api/landscapes')).toBe('manageLandscapes');
    expect(permissionFor('DELETE', '/api/landscapes/:id')).toBe('manageLandscapes');
    expect(permissionFor('POST', '/api/landscapes/:id/links')).toBe('manageLandscapes');
    expect(permissionFor('GET', '/api/federation')).toBe('admin');
    expect(permissionFor('GET', '/api/admin/users')).toBe('admin');
    expect(permissionFor('GET', '/api/federation/peer/catalog')).toBeNull();
    expect(permissionFor('POST', '/api/auth/login')).toBeNull();
  });
});

describe('roles', () => {
  let app: FastifyInstance;
  let landscapeId: string;
  let objectId: string;

  beforeAll(async () => {
    const cfg = loadAuthConfig(
      {
        // A password account is needed to turn sign-in on; sessions are forged with the secret.
        AUTH_USERS: 'admin@acme.test:scrypt$16384$8$1$c2FsdA$aGFzaA',
        AUTH_SESSION_SECRET: SECRET,
        AUTH_ADMINS: 'admin@acme.test',
        MCP_TOKEN: TOKEN,
        MCP_TOKEN_ROLE: 'viewer',
      },
      noFile,
    );
    const repo = new MemoryRepository({ driver: 'memory' });
    await repo.migrate();
    const built = buildApp(repo, { auth: cfg, mcp: { token: TOKEN } });
    app = built.app;
    await built.services.landscapes.seedDemoIfEmpty();
    await app.ready();
    const list = (
      await app.inject({
        url: '/api/landscapes',
        headers: { cookie: cookieFor('admin@acme.test') },
      })
    ).json();
    landscapeId = list[0].id;
    const s = await built.services.landscapes.snapshot(landscapeId);
    objectId = s.objects.find((o) => o.type === 'system')!.id;
  });
  afterAll(() => app.close());

  const as = (email: string) => ({ cookie: cookieFor(email), origin: 'http://localhost:80' });
  const call = (email: string, method: string, url: string, payload?: unknown) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { ...as(email), host: 'localhost:80' },
      payload: payload as object,
    });

  it('the admin assigns roles; people without one get the default (viewer)', async () => {
    for (const [email, role] of [
      ['ada@acme.test', 'architect'],
      ['dev@acme.test', 'developer'],
      ['vic@acme.test', 'viewer'],
    ] as const) {
      const r = await call(
        'admin@acme.test',
        'PUT',
        `/api/admin/users/${encodeURIComponent(email)}`,
        {
          role,
        },
      );
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ key: email, effectiveRole: role, source: 'assigned' });
    }
    const me = (await call('new@acme.test', 'GET', '/api/access/me')).json();
    expect(me).toMatchObject({ role: 'viewer', source: 'default', permissions: ['read'] });
    const users = (await call('admin@acme.test', 'GET', '/api/admin/users')).json();
    expect(users.noAdminYet).toBe(false);
    expect(users.users.find((u: { key: string }) => u.key === 'admin@acme.test')).toMatchObject({
      effectiveRole: 'admin',
      fixed: true,
    });
    // Seen signing in, so the admin can find them.
    expect(users.users.some((u: { key: string }) => u.key === 'new@acme.test')).toBe(true);
  });

  it('viewers read, developers edit, architects manage landscapes, admins the rest', async () => {
    const rename = (email: string) =>
      call(email, 'PATCH', `/api/objects/${objectId}`, { description: `by ${email}` });
    const newLandscape = (email: string) =>
      call(email, 'POST', '/api/landscapes', { name: `By ${email}` });

    expect(
      (await call('vic@acme.test', 'GET', `/api/landscapes/${landscapeId}/snapshot`)).statusCode,
    ).toBe(200);
    expect(
      (
        await call('vic@acme.test', 'POST', `/api/landscapes/${landscapeId}/impact`, {
          targets: [],
        })
      ).statusCode,
    ).not.toBe(403);
    const refused = await rename('vic@acme.test');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toBe('Your role (Viewer) cannot make changes');

    expect((await rename('dev@acme.test')).statusCode).toBe(200);
    expect((await newLandscape('dev@acme.test')).statusCode).toBe(403);

    expect((await newLandscape('ada@acme.test')).statusCode).toBe(201);
    expect((await call('ada@acme.test', 'GET', '/api/federation')).statusCode).toBe(403);
    expect((await call('ada@acme.test', 'GET', '/api/admin/users')).statusCode).toBe(403);

    expect((await call('admin@acme.test', 'GET', '/api/federation')).statusCode).toBe(200);
  });

  it('history: everyone reads it, authors are the signed-in people, viewers cannot revert', async () => {
    await call('dev@acme.test', 'PATCH', `/api/objects/${objectId}`, { name: 'Renamed by dev' });
    const h = await call('vic@acme.test', 'GET', `/api/landscapes/${landscapeId}/history`);
    expect(h.statusCode).toBe(200);
    const [latest] = h.json().commits;
    expect(latest).toMatchObject({ authorKey: 'dev@acme.test', authorName: 'dev' });
    expect(latest.message).toMatch(/^Rename/);
    expect((await call('vic@acme.test', 'GET', `/api/commits/${latest.id}`)).statusCode).toBe(200);
    expect(
      (await call('vic@acme.test', 'POST', `/api/commits/${latest.id}/revert`, {})).statusCode,
    ).toBe(403);
    const reverted = await call('dev@acme.test', 'POST', `/api/commits/${latest.id}/revert`, {});
    expect(reverted.statusCode).toBe(200);
    expect(reverted.json().data.reverted).toBe(latest.id);
  });

  it('keeps at least one admin and never lets admins lock themselves out', async () => {
    const r = await call(
      'admin@acme.test',
      'PUT',
      `/api/admin/users/${encodeURIComponent('admin@acme.test')}`,
      { role: 'viewer' },
    );
    expect(r.statusCode).toBe(409); // set through AUTH_ADMINS
    await call('admin@acme.test', 'PUT', '/api/admin/users/boss%40acme.test', { role: 'admin' });
    const self = await call('boss@acme.test', 'PUT', '/api/admin/users/boss%40acme.test', {
      role: 'viewer',
    });
    expect(self.statusCode).toBe(409);
    expect(self.json().message).toMatch(/your own admin role/);
  });

  it('MCP offers only the tools of the token role', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    const names = (res.json().result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain('describe_landscape');
    expect(names).not.toContain('sync_model');
    expect(names).not.toContain('create_landscape');
    // And the REST API refuses writes with that token.
    const write = await app.inject({
      method: 'POST',
      url: '/api/landscapes',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { name: 'Nope' },
    });
    expect(write.statusCode).toBe(403);
  });
});

describe('before anyone is an admin', () => {
  it('everyone who signs in is an admin (so upgrading locks nobody out)', async () => {
    const cfg = loadAuthConfig(
      {
        AUTH_USERS: 'a@acme.test:scrypt$16384$8$1$c2FsdA$aGFzaA',
        AUTH_SESSION_SECRET: SECRET,
      },
      noFile,
    );
    expect(cfg.warnings.join(' ')).toMatch(/AUTH_ADMINS is not set/);
    const repo = new MemoryRepository({ driver: 'memory' });
    await repo.migrate();
    const { app } = buildApp(repo, { auth: cfg });
    await app.ready();
    const h = (email: string) => ({ cookie: cookieFor(email), host: 'localhost' });
    const me = (await app.inject({ url: '/api/access/me', headers: h('x@acme.test') })).json();
    expect(me).toMatchObject({ role: 'admin', source: 'no-admin-yet' });
    // Once someone is made admin, the others get the default role.
    await app.inject({
      method: 'PUT',
      url: '/api/admin/users/x%40acme.test',
      headers: h('x@acme.test'),
      payload: { role: 'admin' },
    });
    const other = (await app.inject({ url: '/api/access/me', headers: h('y@acme.test') })).json();
    expect(other).toMatchObject({ role: 'viewer', source: 'default' });
    await app.close();
  });
});
