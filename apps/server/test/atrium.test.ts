import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { confirmProof, connectTokenHash, atriumSettings } from '@atrium/sdk';
import { MemoryRepository, ConfigError } from '@archlens/storage/node';
import { buildApp } from '../src/app';
import { loadAuthConfig } from '../src/auth/config';
import { loadServerConfig } from '../src/config';
import { driftNotice, landscapeEvents } from '../src/atrium';

const ATRIUM = 'https://atrium.test';
const CONNECT = 'atr_con_archlens-test-token';
const SECRET = 'x'.repeat(40);
const noFile = () => {
  throw new Error('no files in tests');
};

describe('config', () => {
  it('stays off without ATRIUM_URL and needs PUBLIC_URL with it', () => {
    expect(loadServerConfig({}).atrium.enabled).toBe(false);
    expect(loadAuthConfig({}, noFile).enabled).toBe(false);
    expect(() => loadServerConfig({ ATRIUM_URL: ATRIUM })).toThrow(/PUBLIC_URL/);
    expect(() => loadServerConfig({ ATRIUM_URL: 'http://atrium.test' })).toThrow(ConfigError);
  });

  it('adds sign-in through Atrium with the client secret, without an e-mail allowlist', () => {
    const auth = loadAuthConfig(
      { ATRIUM_URL: ATRIUM, ATRIUM_CLIENT_SECRET: 'cs', AUTH_SESSION_SECRET: SECRET },
      noFile,
    );
    expect(auth.enabled).toBe(true);
    expect(auth.providers).toEqual([
      expect.objectContaining({
        id: 'atrium',
        clientId: 'archlens',
        issuer: `${ATRIUM}/oidc`,
        tokenAuth: 'basic',
        roleClaim: 'roles',
        decidesAccess: true,
      }),
    ]);
    // With only the connect token, the client secret follows from it.
    const fromToken = loadAuthConfig(
      { ATRIUM_URL: ATRIUM, ATRIUM_CONNECT_TOKEN: CONNECT, AUTH_SESSION_SECRET: SECRET },
      noFile,
    );
    expect(fromToken.providers[0]).toMatchObject({
      id: 'atrium',
      clientSecret: atriumSettings({ ATRIUM_URL: ATRIUM, ATRIUM_CONNECT_TOKEN: CONNECT })
        .clientSecret,
    });
    expect(fromToken.providers[0]!.clientSecret).toMatch(/^atr_cs_/);
    // Other providers still need an allowlist.
    expect(() =>
      loadAuthConfig(
        {
          ATRIUM_URL: ATRIUM,
          ATRIUM_CLIENT_SECRET: 'cs',
          OAUTH_GOOGLE_CLIENT_ID: 'id',
          OAUTH_GOOGLE_CLIENT_SECRET: 's',
        },
        noFile,
      ),
    ).toThrow(/AUTH_ALLOWED_EMAILS/);
  });
});

describe('with ATRIUM_URL', () => {
  let app: FastifyInstance;
  let key: CryptoKey;
  let landscapeId: string;
  let services: ReturnType<typeof buildApp>['services'];
  const kid = 'k1';
  const codes = new Map<string, { challenge: string; roles: string[] }>();
  const tokenAuth: string[] = [];

  const token = (claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'ML-DSA-65', typ: 'at+jwt', kid })
      .setIssuer(`${ATRIUM}/oidc`)
      .setAudience('archlens')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
  const systemToken = (scope: string) =>
    token({ sub: 'fathom', client_id: 'fathom', scope, cap: scope });

  // Atrium's OIDC endpoints, as archlens's sign-in sees them.
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/oidc/.well-known/openid-configuration')
      return json({
        authorization_endpoint: `${ATRIUM}/oidc/auth`,
        token_endpoint: `${ATRIUM}/oidc/token`,
        userinfo_endpoint: `${ATRIUM}/oidc/me`,
      });
    if (url.href === `${ATRIUM}/oidc/token`) {
      const form = new URLSearchParams(String(init?.body));
      tokenAuth.push(String(new Headers(init?.headers).get('authorization')));
      const entry = codes.get(form.get('code') ?? '');
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (!entry || entry.challenge !== challenge || form.get('client_secret'))
        return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: `at-${form.get('code')}`, token_type: 'bearer' });
    }
    if (url.href === `${ATRIUM}/oidc/me`) {
      const code = String(new Headers(init?.headers).get('authorization')).replace(
        'Bearer at-',
        '',
      );
      return json({
        sub: 'u1',
        email: 'ada@example.com',
        email_verified: true,
        name: 'Ada',
        roles: codes.get(code)!.roles,
      });
    }
    // Atrium's broker and Watchkeeper, for uptime.status@1.
    if (url.pathname === '/api/broker/providers')
      return json({
        providers: [
          {
            id: 'watchkeeper',
            name: 'Watchkeeper',
            baseUrl: 'https://wk.test',
            href: '/api/atrium/uptime',
            scope: 'uptime:read',
          },
        ],
      });
    if (url.href === `${ATRIUM}/api/broker/token`)
      return json({
        access_token: 'wk-token',
        expires_in: 300,
        provider: {
          id: 'watchkeeper',
          name: 'Watchkeeper',
          baseUrl: 'https://wk.test',
          href: '/api/atrium/uptime',
          scope: 'uptime:read',
        },
      });
    if (url.origin === 'https://wk.test' && url.pathname === '/api/atrium/uptime') {
      uptimeCalls.push(url.search);
      return json({
        status: 'outage',
        monitors: [
          {
            id: 'm1',
            name: 'Checkout',
            status: 'down',
            since: '2026-12-28T10:00:00Z',
            uptime30d: 99.5,
            source: { system: 'archlens', ref: checkoutId },
            link: 'https://wk.test/monitors/m1',
          },
          // Another landscape's service, and a monitor made by hand: not this landscape's.
          { id: 'm2', name: 'Other', status: 'up', source: { system: 'archlens', ref: 'nope' } },
          { id: 'm3', name: 'By hand', status: 'up' },
        ],
        incidents: [
          {
            id: 'i1',
            title: 'Checkout is down',
            status: 'open',
            openedAt: '2026-12-28T10:00:00Z',
            monitors: ['m1'],
          },
        ],
      });
    }
    return json({ error: 'not found' }, 404);
  }) as unknown as typeof fetch;
  const uptimeCalls: string[] = [];
  let checkoutId = '';
  const signIn = async (roles: string[]) => {
    const start = await app.inject('/api/auth/login/atrium?returnTo=%2F');
    const to = new URL(String(start.headers.location));
    expect(to.origin + to.pathname).toBe(`${ATRIUM}/oidc/auth`);
    expect(to.searchParams.get('scope')).toBe('openid email profile roles');
    expect(to.searchParams.has('prompt')).toBe(false); // Atrium rejects select_account
    const code = `c${codes.size}`;
    codes.set(code, { challenge: to.searchParams.get('code_challenge')!, roles });
    const flow = String(start.headers['set-cookie']).split(';')[0]!;
    const back = await app.inject({
      url: `/api/auth/callback/atrium?code=${code}&state=${to.searchParams.get('state')}`,
      headers: { cookie: flow },
    });
    const raw = back.headers['set-cookie'];
    const session = (Array.isArray(raw) ? raw : [String(raw ?? '')])
      .find((c) => c.startsWith('archlens_session='))
      ?.split(';')[0];
    return { back, session };
  };

  beforeAll(async () => {
    const pair = await generateKeyPair('ML-DSA-65'); // what Atrium signs with for archlens
    key = pair.privateKey as CryptoKey;
    const jwks = createLocalJWKSet({
      keys: [{ ...(await exportJWK(pair.publicKey)), kid, alg: 'ML-DSA-65', use: 'sig' }],
    });
    const env = {
      ATRIUM_URL: ATRIUM,
      ATRIUM_CONNECT_TOKEN: CONNECT,
      ATRIUM_CLIENT_SECRET: 'client-secret',
      AUTH_SESSION_SECRET: SECRET,
      PUBLIC_URL: 'http://archlens.test',
    };
    const repo = new MemoryRepository();
    const built = buildApp(repo, {
      backupFailure: () => 'The disk is full',
      auth: loadAuthConfig(env, noFile),
      fetch: fakeFetch,
      atrium: { settings: atriumSettings(env), publicUrl: env.PUBLIC_URL, jwks },
    });
    app = built.app;
    services = built.services;
    await app.ready();
    landscapeId = (await built.services.landscapes.create({ name: 'Shop' })).data.landscape.id;
    await built.services.objects.create(landscapeId, {
      type: 'system',
      name: 'Checkout',
      description: 'Takes payments',
      technologies: ['Node.js'],
    });
    checkoutId = (await built.services.landscapes.snapshot(landscapeId)).objects.find(
      (o) => o.name === 'Checkout',
    )!.id;
  });
  afterAll(() => app.close());

  it("asks Watchkeeper through Atrium which of the landscape's services are up", async () => {
    const m = (await app.inject('/.well-known/atrium.json')).json();
    expect(m.requires).toEqual([
      expect.objectContaining({ capability: 'uptime.status@1', optional: true }),
      expect.objectContaining({ capability: 'notify@1', optional: true }),
    ]);
    const { session } = await signIn(['viewer']);
    const cookie = { cookie: session! };
    const res = await app.inject({ url: `/api/landscapes/${landscapeId}/uptime`, headers: cookie });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      available: true,
      provider: 'Watchkeeper',
      services: [
        {
          ref: checkoutId,
          objectId: checkoutId,
          environmentId: null,
          status: 'down',
          uptime30d: 99.5,
        },
      ],
      incidents: [{ id: 'i1', objectIds: [checkoutId] }],
    });
    expect(res.json().services).toHaveLength(1);
    expect(uptimeCalls).toEqual(['?system=archlens']);
    // Shared for 30 seconds.
    await app.inject({ url: `/api/landscapes/${landscapeId}/uptime`, headers: cookie });
    expect(uptimeCalls).toHaveLength(1);
    // Not without signing in.
    expect((await app.inject(`/api/landscapes/${landscapeId}/uptime`)).statusCode).toBe(401);
  });

  it('serves a valid manifest and answers the connect challenge for its own Atrium only', async () => {
    const m = (await app.inject('/.well-known/atrium.json')).json();
    expect(m).toMatchObject({
      id: 'archlens',
      baseUrl: 'http://archlens.test',
      health: '/api/health',
    });
    expect(m.provides.map((p: { capability: string }) => p.capability)).toEqual([
      'inventory.sbom@1',
      'inventory.services@1',
      'search@1',
      'attention@1',
    ]);
    const challenge = { atrium: ATRIUM, system: 'archlens', nonce: '0123456789abcdef0123' };
    const ok = await app.inject({
      method: 'POST',
      url: '/.well-known/atrium-confirm',
      payload: challenge,
    });
    expect(ok.json().proof).toBe(await confirmProof(await connectTokenHash(CONNECT), challenge));
    const other = await app.inject({
      method: 'POST',
      url: '/.well-known/atrium-confirm',
      payload: { ...challenge, atrium: 'https://evil.test' },
    });
    expect(other.statusCode).toBe(403);
  });

  it('serves the inventory and search to Atrium tokens of the right scope only', async () => {
    expect((await app.inject('/api/atrium/sbom')).statusCode).toBe(401);
    const wrong = await app.inject({
      url: '/api/atrium/sbom',
      headers: { authorization: `Bearer ${await systemToken('search')}` },
    });
    expect(wrong.statusCode).toBe(401);
    const sbom = await app.inject({
      url: '/api/atrium/sbom',
      headers: { authorization: `Bearer ${await systemToken('inventory:read')}` },
    });
    expect(sbom.statusCode).toBe(200);
    expect(sbom.headers['content-type']).toContain('application/vnd.cyclonedx+json');
    expect(sbom.json()).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.6' });
    const missing = await app.inject({
      url: '/api/atrium/sbom?scope=nope',
      headers: { authorization: `Bearer ${await systemToken('inventory:read')}` },
    });
    expect(missing.statusCode).toBe(404);

    const services = await app.inject({
      url: '/api/atrium/services',
      headers: { authorization: `Bearer ${await systemToken('inventory:read')}` },
    });
    expect(services.statusCode).toBe(200);
    expect(services.json().services).toEqual([
      expect.objectContaining({
        name: 'Checkout',
        kind: 'system',
        group: 'Shop',
        dependsOn: [],
        link: `http://archlens.test/l/${landscapeId}`,
      }),
    ]);

    const found = await app.inject({
      url: '/api/atrium/search?q=payments',
      headers: { authorization: `Bearer ${await systemToken('search')}` },
    });
    expect(found.json().results).toEqual([
      expect.objectContaining({ title: 'Checkout', url: `/l/${landscapeId}`, type: 'system' }),
    ]);
  });

  it('says what needs attention: broken rules, and a failed backup to administrators', async () => {
    const attention = async (role: string) =>
      (
        await app.inject({
          url: '/api/atrium/attention',
          headers: {
            authorization: `Bearer ${await token({
              sub: 'u1',
              client_id: 'atrium',
              act: { sub: 'atrium' },
              scope: 'attention',
              cap: 'attention@1',
              email: 'ada@example.com',
              roles: [role],
            })}`,
          },
        })
      ).json().items;
    expect(await attention('viewer')).toEqual([]);
    await services.landscapes.update(landscapeId, {
      rules: [
        {
          id: '01890000-0000-7000-8000-000000000001',
          kind: 'require',
          field: 'code',
          types: ['system'],
        },
      ],
    });
    expect(await attention('viewer')).toEqual([
      expect.objectContaining({
        title: 'Shop: architecture rules broken in 1 place',
        url: `/l/${landscapeId}/checks`,
        severity: 'medium',
      }),
    ]);
    expect((await attention('admin'))[0]).toMatchObject({
      title: 'The nightly backup failed',
      detail: 'The disk is full',
    });
    await services.landscapes.update(landscapeId, { rules: [] });
    expect((await app.inject('/api/atrium/attention')).statusCode).toBe(401);
  });

  it('lets Atrium call /mcp on behalf of a person, with their archlens role', async () => {
    const mcp = async (auth: string, method = 'tools/list') =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { accept: 'application/json, text/event-stream', authorization: auth },
        payload: { jsonrpc: '2.0', id: 1, method },
      });
    const person = (roles: string[]) =>
      token({
        sub: 'u1',
        client_id: 'atrium-mcp',
        act: { sub: 'atrium-mcp' },
        scope: 'mcp',
        cap: 'mcp',
        email: 'ada@example.com',
        roles,
      });
    expect((await mcp('Bearer nope')).statusCode).toBe(401);
    expect((await mcp(`Bearer ${await person([])}`)).statusCode).toBe(401);
    const names = async (roles: string[]) =>
      ((await mcp(`Bearer ${await person(roles)}`)).json().result.tools as { name: string }[]).map(
        (t) => t.name,
      );
    const viewer = await names(['viewer']);
    const architect = await names(['architect']);
    expect(viewer.length).toBeGreaterThan(0);
    expect(architect.length).toBeGreaterThan(viewer.length);

    // Calling a tool by name that the role is not offered changes nothing either.
    const made = async () => (await landscapes()).filter((n) => n.startsWith('Made by'));
    const landscapes = async () =>
      (
        (
          await app.inject({
            method: 'POST',
            url: '/mcp',
            headers: {
              accept: 'application/json, text/event-stream',
              authorization: `Bearer ${await person(['viewer'])}`,
            },
            payload: {
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'list_landscapes', arguments: {} },
            },
          })
        ).json().result.content[0].text as string
      )
        .split('\n')
        .map((l) => l.replace(/^- /, ''));
    const callAs = async (role: string, name: string, args: unknown) => {
      const r = (
        await app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${await person([role])}`,
          },
          payload: {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          },
        })
      ).json();
      return !r.error && !r.result.isError;
    };
    for (const [role, edits, makes] of [
      ['viewer', false, false],
      ['developer', true, false],
      ['architect', true, true],
    ] as const) {
      expect(await callAs(role, 'create_landscape', { name: `Made by ${role}` })).toBe(makes);
      expect((await names([role])).includes('sync_model')).toBe(edits);
      expect((await names([role])).includes('delete')).toBe(edits);
    }
    expect((await made()).map((n) => n.split(' (')[0])).toEqual(['Made by architect']);
    const landscape = 'Made by architect';
    const spec = { systems: [{ name: 'Shop' }] };
    expect(await callAs('viewer', 'sync_model', { landscape, spec })).toBe(false);
    expect(await callAs('developer', 'sync_model', { landscape, spec })).toBe(true);
    const gone = { landscape, kind: 'object', ref: 'Shop' };
    expect(await callAs('viewer', 'delete', gone)).toBe(false);
    expect(await callAs('viewer', 'get_object', { landscape, object: 'Shop' })).toBe(true);
    expect(await callAs('developer', 'delete', gone)).toBe(true);
  });

  it('signs people in through Atrium with HTTP Basic client auth, taking their role from Atrium', async () => {
    const { session } = await signIn(['architect']);
    expect(tokenAuth.at(-1)).toBe(
      `Basic ${Buffer.from('archlens:client-secret').toString('base64')}`,
    );
    const me = (await app.inject({ url: '/api/access/me', headers: { cookie: session! } })).json();
    expect(me).toMatchObject({ role: 'architect', source: 'provider' });

    const none = await signIn([]);
    expect(none.session).toBeUndefined();
    expect(decodeURIComponent(String(none.back.headers.location))).toContain('no role');
  });
});

describe('drift notice', () => {
  it('sends one notification for everything a check newly found', async () => {
    const sent: { url: string; body: unknown }[] = [];
    const fake = (async (u: URL, init: RequestInit) => {
      sent.push({ url: String(u), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ accepted: true }), { status: 202 });
    }) as unknown as typeof fetch;
    driftNotice(atriumSettings({ ATRIUM_URL: ATRIUM, ATRIUM_CLIENT_SECRET: 'cs' }), {
      fetch: fake,
    })([
      { landscapeId: 'a', landscape: 'Shop', boxes: ['Api', 'Web'] },
      { landscapeId: 'b', landscape: 'Office', boxes: ['Payroll'] },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([
      {
        url: `${ATRIUM}/api/capabilities/notify`,
        body: {
          title: '3 boxes are out of date with the code',
          body: 'Shop: Api, Web\nOffice: Payroll',
          severity: 'low',
          link: '/landscapes',
          audience: { roles: ['developer', 'architect', 'admin'] },
        },
      },
    ]);
  });
});

describe('landscape events', () => {
  it('sends one event per changed landscape within the delay', async () => {
    const sent: unknown[] = [];
    const fake = (async (_u: URL, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: 'e1' }), { status: 200 });
    }) as unknown as typeof fetch;
    const emit = landscapeEvents(
      atriumSettings({ ATRIUM_URL: ATRIUM, ATRIUM_CLIENT_SECRET: 'cs' }),
      { fetch: fake, delayMs: 10 },
    );
    const changes = { created: [], updated: [], deleted: [] } as never;
    emit({ landscapeIds: ['a'], changes });
    emit({ landscapeIds: ['a', 'b'], changes });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([
      {
        type: 'archlens.landscape.changed@1',
        data: { landscapeId: 'a', link: '/l/a' },
        subject: 'a',
      },
      {
        type: 'archlens.landscape.changed@1',
        data: { landscapeId: 'b', link: '/l/b' },
        subject: 'b',
      },
    ]);
    // Without a client secret nothing is sent.
    expect(() =>
      landscapeEvents(atriumSettings({ ATRIUM_URL: ATRIUM }))({ landscapeIds: ['a'], changes }),
    ).not.toThrow();
  });
});

describe('without Atrium', () => {
  it('says there is no uptime, and why', async () => {
    const built = buildApp(new MemoryRepository(), {});
    const id = (await built.services.landscapes.create({ name: 'Shop' })).data.landscape.id;
    const res = await built.app.inject(`/api/landscapes/${id}/uptime`);
    expect(res.json()).toMatchObject({ available: false, reason: 'off' });
    await built.app.close();
  });
});
