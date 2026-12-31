import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { MemoryRepository } from '@archlens/storage/node';
import { ConfigError } from '@archlens/storage/node';
import { buildApp } from '../src/app';
import { loadAuthConfig, type AuthConfig } from '../src/auth/config';
import { hashPassword, sign, unsign, verifyPassword } from '../src/auth/crypto';
import { safeReturnTo } from '../src/auth/routes';

const noFile = () => {
  throw new Error('no files in tests');
};
const SECRET = 'x'.repeat(40);
const TOKEN = 'agent-token-0123456789';

describe('auth config', () => {
  it('is off unless a sign-in method is configured', () => {
    expect(loadAuthConfig({}, noFile).enabled).toBe(false);
    expect(() => loadAuthConfig({ AUTH_ENABLED: 'true' }, noFile)).toThrow(ConfigError);
  });

  it('validates password users, secrets and OAuth providers', () => {
    expect(() => loadAuthConfig({ AUTH_USERS: 'alice@example.com:plaintext' }, noFile)).toThrow(
      /scrypt/,
    );
    expect(() =>
      loadAuthConfig({ AUTH_USERS: 'a@b.c:scrypt$1', AUTH_SESSION_SECRET: 'short' }, noFile),
    ).toThrow(/32 characters/);
    // OAuth without an allowlist would let the whole internet in.
    expect(() =>
      loadAuthConfig({ OAUTH_GOOGLE_CLIENT_ID: 'id', OAUTH_GOOGLE_CLIENT_SECRET: 's' }, noFile),
    ).toThrow(/AUTH_ALLOWED_EMAILS/);
    expect(() =>
      loadAuthConfig(
        {
          OAUTH_ACME_CLIENT_ID: 'id',
          OAUTH_ACME_CLIENT_SECRET: 's',
          AUTH_ALLOW_ANY_ACCOUNT: 'true',
        },
        noFile,
      ),
    ).toThrow(/ISSUER/);
    expect(() =>
      loadAuthConfig({ OAUTH_GITHUB_CLIENT_ID: 'id', AUTH_ALLOWED_DOMAINS: 'acme.test' }, noFile),
    ).toThrow(/CLIENT_SECRET/);

    const cfg = loadAuthConfig(
      {
        OAUTH_GITHUB_CLIENT_ID: 'gh',
        OAUTH_GITHUB_CLIENT_SECRET: 'ghs',
        OAUTH_MICROSOFT_CLIENT_ID: 'ms',
        OAUTH_MICROSOFT_CLIENT_SECRET_FILE: '/run/secrets/ms',
        OAUTH_MICROSOFT_TENANT: 'acme-tenant',
        OAUTH_KEYCLOAK_CLIENT_ID: 'kc',
        OAUTH_KEYCLOAK_CLIENT_SECRET: 'kcs',
        OAUTH_KEYCLOAK_ISSUER: 'https://sso.acme.test/realms/main/',
        OAUTH_KEYCLOAK_NAME: 'Acme SSO',
        AUTH_ALLOWED_DOMAINS: '@Acme.test',
        AUTH_SESSION_SECRET: SECRET,
        PUBLIC_URL: 'https://arch.acme.test/',
      },
      (p) => (p === '/run/secrets/ms' ? 'ms-secret\n' : noFile()),
    );
    expect(cfg.enabled).toBe(true);
    expect(cfg.providers.map((p) => [p.id, p.name, p.kind])).toEqual([
      ['github', 'GitHub', 'github'],
      ['microsoft', 'Microsoft', 'oidc'],
      ['keycloak', 'Acme SSO', 'oidc'],
    ]);
    const ms = cfg.providers[1]!;
    expect(ms.clientSecret).toBe('ms-secret');
    expect(ms.issuer).toBe('https://login.microsoftonline.com/acme-tenant/v2.0');
    expect(cfg.providers[2]!.issuer).toBe('https://sso.acme.test/realms/main');
    expect([...cfg.allowedDomains]).toEqual(['acme.test']);
    expect(cfg.publicUrl).toBe('https://arch.acme.test');
    expect(() =>
      loadAuthConfig(
        {
          OAUTH_X_CLIENT_ID: 'a',
          OAUTH_X_CLIENT_SECRET: 'b',
          OAUTH_X_ISSUER: 'http://plain.test',
          AUTH_ALLOW_ANY_ACCOUNT: '1',
        },
        noFile,
      ),
    ).toThrow(/https/);
  });

  it('signs values and hashes passwords', async () => {
    const secret = Buffer.from(SECRET);
    const v = sign({ a: 1, exp: Date.now() / 1000 + 60 }, secret);
    expect(unsign<{ a: number; exp: number }>(v, secret)?.a).toBe(1);
    expect(
      unsign(
        v.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')),
        secret,
      ),
    ).toBeNull();
    expect(unsign(sign({ exp: Date.now() / 1000 - 1 }, secret), secret)).toBeNull();
    expect(unsign(v, Buffer.from('y'.repeat(40)))).toBeNull();
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await verifyPassword('anything', undefined)).toBe(false);
    expect(await verifyPassword('x', 'scrypt$2$1$1$$')).toBe(false);
  });

  it('only returns to same-site paths', () => {
    expect(safeReturnTo('/l/1/d/2')).toBe('/l/1/d/2');
    for (const bad of [
      '//evil.test',
      '/\\evil.test',
      'https://evil.test',
      'x',
      undefined,
      '/a\r\nSet-Cookie: x',
    ])
      expect(safeReturnTo(bad)).toBe('/');
  });
});

// A fake OpenID Connect provider (and GitHub), answering the server's back-channel calls.
const codes = new Map<string, { challenge: string; email: string; verified?: boolean }>();
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (url.pathname === '/.well-known/openid-configuration')
    return json({
      authorization_endpoint: 'https://idp.test/authorize',
      token_endpoint: 'https://idp.test/token',
      userinfo_endpoint: 'https://idp.test/userinfo',
    });
  if (
    url.href === 'https://idp.test/token' ||
    url.href === 'https://github.com/login/oauth/access_token'
  ) {
    const form = new URLSearchParams(String(init?.body));
    const entry = codes.get(form.get('code') ?? '');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (!entry || entry.challenge !== challenge || form.get('client_secret') !== 'secret')
      return json({ error: 'invalid_grant' }, 400);
    return json({ access_token: `at-${form.get('code')}`, token_type: 'bearer' });
  }
  const code = String(new Headers(init?.headers).get('authorization')).replace('Bearer at-', '');
  const who = codes.get(code);
  if (!who) return json({ message: 'bad token' }, 401);
  if (url.href === 'https://idp.test/userinfo')
    return json({
      sub: `sub-${who.email}`,
      email: who.email,
      email_verified: who.verified ?? true,
      name: 'Ada Lovelace',
      picture: 'https://idp.test/a.png',
    });
  if (url.href === 'https://api.github.com/user')
    return json({
      id: 42,
      login: 'ada',
      name: null,
      email: null,
      avatar_url: 'https://avatars.test/42',
    });
  if (url.href === 'https://api.github.com/user/emails')
    return json([
      { email: 'old@elsewhere.test', primary: false, verified: true },
      { email: who.email, primary: true, verified: who.verified ?? true },
    ]);
  return json({ error: 'not found' }, 404);
};

describe('sign-in', () => {
  let app: FastifyInstance;
  let cfg: AuthConfig;

  beforeAll(async () => {
    const hash = await hashPassword('correct horse battery');
    cfg = loadAuthConfig(
      {
        AUTH_USERS: `Alice@Example.com:${hash}`,
        AUTH_SESSION_SECRET: SECRET,
        MCP_TOKEN: TOKEN,
        OAUTH_IDP_CLIENT_ID: 'client',
        OAUTH_IDP_CLIENT_SECRET: 'secret',
        OAUTH_IDP_ISSUER: 'https://idp.test',
        OAUTH_IDP_NAME: 'Test IdP',
        OAUTH_GITHUB_CLIENT_ID: 'client',
        OAUTH_GITHUB_CLIENT_SECRET: 'secret',
        AUTH_ALLOWED_DOMAINS: 'acme.test',
        AUTH_ALLOWED_EMAILS: 'guest@partner.test',
        PUBLIC_URL: 'http://archlens.test',
      },
      noFile,
    );
    app = buildApp(new MemoryRepository(), {
      auth: cfg,
      fetch: fakeFetch,
      mcp: { token: TOKEN },
    }).app;
    await app.ready();
  });
  afterAll(() => app.close());

  const cookieFrom = (res: { headers: Record<string, unknown> }, name: string) => {
    const raw = res.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : [String(raw ?? '')];
    const c = list.find((x: string) => x.startsWith(`${name}=`));
    return c ? (c.split(';')[0] as string) : undefined;
  };

  it('protects the API but not health and sign-in info', async () => {
    expect((await app.inject('/api/health')).statusCode).toBe(200);
    expect((await app.inject('/api/landscapes')).statusCode).toBe(401);
    // Percent-encoding the path must not slip past the sign-in gate: the gate reads the matched route, not the
    // raw address, so /%61pi/ (which the router reads as /api/) is still refused.
    expect((await app.inject('/%61pi/landscapes')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/%61pi/admin/users/x@y.test',
          payload: { role: 'admin' },
        })
      ).statusCode,
    ).toBe(401);
    const me = (await app.inject('/api/auth/me')).json();
    expect(me).toEqual({
      enabled: true,
      user: null,
      methods: {
        password: true,
        providers: [
          { id: 'idp', name: 'Test IdP' },
          { id: 'github', name: 'GitHub' },
        ],
      },
    });
  });

  it('signs in with a password, keeps the session, signs out', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'nope' },
    });
    expect(bad.statusCode).toBe(401);
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'eve@example.com', password: 'correct horse battery' },
    });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json().message).toBe(bad.json().message); // no account enumeration
    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: ' ALICE@example.com ', password: 'correct horse battery' },
    });
    expect(ok.statusCode).toBe(200);
    const raw = String(([] as string[]).concat(ok.headers['set-cookie'] as string)[0]);
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Lax/);
    expect(raw).not.toMatch(/Secure/); // PUBLIC_URL is http in this test
    const cookie = cookieFrom(ok, 'archlens_session')!;
    expect((await app.inject({ url: '/api/landscapes', headers: { cookie } })).statusCode).toBe(
      200,
    );
    const me = (await app.inject({ url: '/api/auth/me', headers: { cookie } })).json();
    expect(me.user).toMatchObject({
      email: 'alice@example.com',
      name: 'alice',
      method: 'password',
    });
    // Tampering with the cookie signs you out.
    const forged = cookie.replace(/=(.)/, (_m, c: string) => `=${c === 'e' ? 'f' : 'e'}`);
    expect(
      (await app.inject({ url: '/api/landscapes', headers: { cookie: forged } })).statusCode,
    ).toBe(401);
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(String(out.headers['set-cookie'])).toMatch(/archlens_session=; .*Max-Age=0/);
  });

  it('refuses cross-site writes and accepts the API token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'correct horse battery' },
    });
    const cookie = cookieFrom(login, 'archlens_session')!;
    const evil = await app.inject({
      method: 'POST',
      url: '/api/landscapes',
      headers: { cookie, origin: 'https://evil.test' },
      payload: { name: 'x' },
    });
    expect(evil.statusCode).toBe(403);
    const same = await app.inject({
      method: 'POST',
      url: '/api/landscapes',
      headers: { cookie, origin: 'http://archlens.test' },
      payload: { name: 'Mine' },
    });
    expect(same.statusCode).toBe(201);
    const agent = await app.inject({
      url: '/api/landscapes',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(agent.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          url: '/api/landscapes',
          headers: { authorization: 'Bearer wrong-token-xxxxxxxx' },
        })
      ).statusCode,
    ).toBe(401);
    const mcp = (auth?: string) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          accept: 'application/json, text/event-stream',
          ...(auth ? { authorization: auth } : {}),
        },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
    expect((await mcp()).statusCode).toBe(401);
    expect((await mcp(`Bearer ${TOKEN}`)).statusCode).toBe(200);
  });

  async function oauthRoundTrip(
    provider: string,
    email: string,
    verified = true,
    returnTo = '/l/abc',
  ) {
    const start = await app.inject(
      `/api/auth/login/${provider}?returnTo=${encodeURIComponent(returnTo)}`,
    );
    expect(start.statusCode).toBe(302);
    const to = new URL(String(start.headers.location));
    expect(to.searchParams.get('client_id')).toBe('client');
    expect(to.searchParams.get('redirect_uri')).toBe(
      `http://archlens.test/api/auth/callback/${provider}`,
    );
    expect(to.searchParams.get('code_challenge_method')).toBe('S256');
    const flow = cookieFrom(start, 'archlens_oauth')!;
    const code = `code-${codes.size}`;
    codes.set(code, { challenge: to.searchParams.get('code_challenge')!, email, verified });
    const back = await app.inject({
      url: `/api/auth/callback/${provider}?code=${code}&state=${to.searchParams.get('state')}`,
      headers: { cookie: flow },
    });
    return { back, session: cookieFrom(back, 'archlens_session'), to, flow };
  }

  it('signs in through an OpenID Connect provider (PKCE + state)', async () => {
    const { back, session } = await oauthRoundTrip('idp', 'ada@acme.test');
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe('/l/abc');
    const me = (await app.inject({ url: '/api/auth/me', headers: { cookie: session! } })).json();
    expect(me.user).toEqual({
      id: 'idp:sub-ada@acme.test',
      email: 'ada@acme.test',
      name: 'Ada Lovelace',
      picture: 'https://idp.test/a.png',
      method: 'idp',
    });
    expect((await oauthRoundTrip('idp', 'guest@partner.test')).session).toBeTruthy();
  });

  it('signs in through GitHub using the primary verified email', async () => {
    const { session } = await oauthRoundTrip('github', 'ada@acme.test', true, '//evil.test');
    const me = (await app.inject({ url: '/api/auth/me', headers: { cookie: session! } })).json();
    expect(me.user).toMatchObject({ id: 'github:42', email: 'ada@acme.test', name: 'ada' });
  });

  it('refuses accounts outside the allowlist, unverified emails and forged state', async () => {
    const outsider = await oauthRoundTrip('idp', 'mallory@other.test');
    expect(outsider.session).toBeUndefined();
    expect(decodeURIComponent(String(outsider.back.headers.location))).toContain(
      'mallory@other.test is not allowed',
    );
    const unverified = await oauthRoundTrip('idp', 'ada@acme.test', false);
    expect(unverified.session).toBeUndefined();
    expect(decodeURIComponent(String(unverified.back.headers.location))).toContain(
      'no verified email',
    );

    const start = await app.inject('/api/auth/login/idp');
    const flow = cookieFrom(start, 'archlens_oauth')!;
    const forged = await app.inject({
      url: '/api/auth/callback/idp?code=x&state=forged',
      headers: { cookie: flow },
    });
    expect(cookieFrom(forged, 'archlens_session')).toBeUndefined();
    expect(decodeURIComponent(String(forged.headers.location))).toContain('expired');
    const noCookie = await app.inject('/api/auth/callback/idp?code=x&state=y');
    expect(decodeURIComponent(String(noCookie.headers.location))).toContain('auth_error');
    expect((await app.inject('/api/auth/login/nope')).statusCode).toBe(404);
  });

  it('rate-limits password guessing', async () => {
    const attempt = () =>
      app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '203.0.113.9',
        payload: { email: 'bob@example.com', password: 'guess-guess' },
      });
    const codesSeen: number[] = [];
    for (let i = 0; i < 11; i++) codesSeen.push((await attempt()).statusCode);
    expect(codesSeen.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codesSeen[10]).toBe(429);
  });
});

describe('without sign-in', () => {
  it('keeps everything open and reports auth as disabled', async () => {
    const { app } = buildApp(new MemoryRepository());
    await app.ready();
    expect((await app.inject('/api/landscapes')).statusCode).toBe(200);
    expect((await app.inject('/api/auth/me')).json()).toEqual({
      enabled: false,
      user: null,
      methods: { password: false, providers: [] },
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode,
    ).toBe(404);
    await app.close();
  });
});
