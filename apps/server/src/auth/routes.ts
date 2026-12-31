import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '@archlens/model';
import { emailAllowed, type AuthConfig, type OAuthProviderConfig } from './config';
import { pkcePair, randomToken, safeEqual, sign, unsign, verifyPassword } from './crypto';
import { authorizeUrl, endpointsFor, exchangeCode, fetchProfile, OAuthError } from './oauth';

export interface SessionUser {
  /** `<provider>:<subject>` or `password:<email>`. */
  id: string;
  email?: string;
  name: string;
  picture?: string;
  /** "password" or the OAuth provider id. */
  method: string;
  /** Roles the sign-in provider gave (its role claim); they decide the person's role. */
  roles?: Role[];
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

interface SessionPayload extends SessionUser {
  exp: number;
}

interface FlowPayload {
  state: string;
  verifier: string;
  provider: string;
  returnTo: string;
  exp: number;
}

export const SESSION_COOKIE = 'archlens_session';
const FLOW_COOKIE = 'archlens_oauth';
const FLOW_TTL_SECONDS = 10 * 60;

/**
 * Routes reachable without signing in; everything else needs it. These are the patterns the router matched, never the
 * address as it was written: the router reads /%61pi/ as /api/, and so must this.
 */
const PUBLIC = [
  /^\/api\/health$/,
  /^\/api\/auth(\/|$)/,
  // Other archlens instances: they authenticate with the secret from our connection key.
  /^\/api\/federation\/peer\//,
  // Git push webhooks: they prove themselves with GIT_WEBHOOK_SECRET.
  /^\/api\/git\/webhook$/,
  // Atrium's capability calls (inventory, search): they carry Atrium's tokens, checked in atrium.ts.
  /^\/api\/atrium\//,
  // They check a bearer token (or say nothing secret) themselves: mcp.ts, observability, atrium.ts.
  /^\/mcp$/,
  /^\/metrics$/,
  /^\/\.well-known\//,
];

// --- cookies (tiny, to avoid a plugin for two cookies) -------------------------------------------

export function readCookie(req: FastifyRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name)
      return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

export function setCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  opts: { maxAge: number; path: string; secure: boolean },
) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${opts.path}`,
    `Max-Age=${opts.maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (opts.secure) parts.push('Secure');
  const prev = reply.getHeader('set-cookie');
  const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
  reply.header('set-cookie', [...list, parts.join('; ')]);
}

// --- helpers --------------------------------------------------------------------------------------

function origin(req: FastifyRequest, cfg: AuthConfig): string {
  if (cfg.publicUrl) return new URL(cfg.publicUrl).origin;
  return `${req.protocol}://${req.host}`;
}

export function baseUrl(req: FastifyRequest, cfg: AuthConfig): string {
  return cfg.publicUrl ?? origin(req, cfg);
}

export const isSecure = (req: FastifyRequest, cfg: AuthConfig) =>
  (cfg.publicUrl ?? `${req.protocol}:`).startsWith('https:');

/** Only same-site relative paths, never `//evil.test` or absolute URLs. */
export function safeReturnTo(v: unknown): string {
  return typeof v === 'string' && /^\/(?![/\\])/.test(v) && !/[\r\n]/.test(v) ? v : '/';
}

function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  return h && /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '') : undefined;
}

const unauthorized = (reply: FastifyReply, message = 'Sign in required') =>
  reply.status(401).send({ error: 'UNAUTHORIZED', message });

/** A tiny fixed-window limiter for password attempts (per client address and per account). */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return {
    hit(key: string, now = Date.now()): boolean {
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
      const h = hits.get(key);
      if (!h || h.reset < now) {
        hits.set(key, { n: 1, reset: now + windowMs });
        return true;
      }
      h.n += 1;
      return h.n <= max;
    },
    clear(key: string) {
      hits.delete(key);
    },
  };
}

// --- registration ---------------------------------------------------------------------------------

export function registerAuth(
  app: FastifyInstance,
  cfg: AuthConfig,
  options: { fetch?: typeof fetch } = {},
) {
  const f = options.fetch ?? fetch;
  const attempts = limiter(10, 15 * 60 * 1000);

  const startSession = (req: FastifyRequest, reply: FastifyReply, user: SessionUser) => {
    const exp = Math.floor(Date.now() / 1000) + cfg.sessionTtlSeconds;
    setCookie(
      reply,
      SESSION_COOKIE,
      sign({ ...user, exp } satisfies SessionPayload, cfg.sessionSecret),
      {
        maxAge: cfg.sessionTtlSeconds,
        path: '/',
        secure: isSecure(req, cfg),
      },
    );
  };

  const methods = {
    password: cfg.passwordUsers.size > 0,
    providers: cfg.providers.map((p) => ({ id: p.id, name: p.name })),
  };

  // Who is calling? Session cookie, or the API token (agents, scripts, the stdio MCP server).
  app.addHook('onRequest', async (req, reply) => {
    if (!cfg.enabled) return;
    const session = unsign<SessionPayload>(readCookie(req, SESSION_COOKIE), cfg.sessionSecret);
    const token = bearer(req);
    if (session) {
      const { exp: _exp, ...user } = session;
      req.user = user;
    } else if (token && cfg.apiToken && safeEqual(token, cfg.apiToken)) {
      req.user = { id: 'token', name: 'API token', method: 'token' };
    }

    const route = req.routeOptions.url;
    if (route === '/mcp') return; // no cookies there: the MCP route checks its own bearer token

    // Cookie-authenticated writes must come from our own pages (CSRF). Browsers always send
    // Origin on cross-site POST/PUT/PATCH/DELETE; SameSite=Lax is the second line of defence.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.user?.method !== 'token') {
      const o = req.headers.origin;
      if (o && o !== origin(req, cfg))
        return reply
          .status(403)
          .send({ error: 'FORBIDDEN', message: 'Cross-site request refused' });
    }
    // No route: the answer is "not found", but only people who signed in learn which API routes there are.
    if (route ? PUBLIC.some((re) => re.test(route)) : !req.url.startsWith('/api/')) return;
    if (!req.user) return unauthorized(reply);
  });

  app.get('/api/auth/me', async (req) => ({
    enabled: cfg.enabled,
    user: req.user && req.user.method !== 'token' ? req.user : null,
    methods: cfg.enabled ? methods : { password: false, providers: [] },
  }));

  if (!cfg.enabled) return;

  app.post<{ Body: { email?: unknown; password?: unknown } }>(
    '/api/auth/login',
    async (req, reply) => {
      if (!methods.password)
        return reply
          .status(404)
          .send({ error: 'NOT_FOUND', message: 'Password sign-in is not enabled' });
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!email || !password || password.length > 1024)
        return reply
          .status(400)
          .send({ error: 'VALIDATION', message: 'Email and password are required' });
      if (!attempts.hit(`ip:${req.ip}`) || !attempts.hit(`user:${email}`))
        return reply
          .status(429)
          .header('retry-after', '900')
          .send({ error: 'RATE_LIMITED', message: 'Too many attempts. Try again in 15 minutes.' });
      const user = cfg.passwordUsers.get(email);
      if (!(await verifyPassword(password, user?.hash)) || !user)
        return unauthorized(reply, 'Wrong email or password');
      attempts.clear(`user:${email}`);
      const sessionUser: SessionUser = {
        id: `password:${email}`,
        email,
        name: email.split('@')[0]!,
        method: 'password',
      };
      startSession(req, reply, sessionUser);
      req.log.info({ user: sessionUser.id }, 'signed in');
      return { user: sessionUser };
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    setCookie(reply, SESSION_COOKIE, '', { maxAge: 0, path: '/', secure: isSecure(req, cfg) });
    return { ok: true };
  });

  const provider = (id: string): OAuthProviderConfig | undefined =>
    cfg.providers.find((p) => p.id === id);
  const redirectUri = (req: FastifyRequest, p: OAuthProviderConfig) =>
    `${baseUrl(req, cfg)}/api/auth/callback/${p.id}`;
  // Where the app lives (PUBLIC_URL may include a path prefix such as /archlens).
  const appRoot = cfg.publicUrl ? `${new URL(cfg.publicUrl).pathname.replace(/\/$/, '')}/` : '/';
  const backToApp = (reply: FastifyReply, returnTo: string, error?: string) =>
    reply.redirect(error ? `${appRoot}?auth_error=${encodeURIComponent(error)}` : returnTo, 302);

  app.get<{ Params: { provider: string }; Querystring: { returnTo?: string } }>(
    '/api/auth/login/:provider',
    async (req, reply) => {
      const p = provider(req.params.provider);
      if (!p)
        return reply.status(404).send({ error: 'NOT_FOUND', message: 'Unknown sign-in provider' });
      try {
        const ep = await endpointsFor(p, f);
        const { verifier, challenge } = pkcePair();
        const state = randomToken();
        const flow: FlowPayload = {
          state,
          verifier,
          provider: p.id,
          returnTo: safeReturnTo(req.query.returnTo),
          exp: Math.floor(Date.now() / 1000) + FLOW_TTL_SECONDS,
        };
        setCookie(reply, FLOW_COOKIE, sign(flow, cfg.sessionSecret), {
          maxAge: FLOW_TTL_SECONDS,
          path: '/api/auth',
          secure: isSecure(req, cfg),
        });
        return reply.redirect(
          authorizeUrl(p, ep, { redirectUri: redirectUri(req, p), state, challenge }),
          302,
        );
      } catch (e) {
        req.log.warn({ provider: p.id, err: (e as Error).message }, 'OAuth start failed');
        return backToApp(reply, '/', `${p.name} sign-in is unavailable right now`);
      }
    },
  );

  app.get<{
    Params: { provider: string };
    Querystring: { code?: string; state?: string; error?: string; error_description?: string };
  }>('/api/auth/callback/:provider', async (req, reply) => {
    const p = provider(req.params.provider);
    const flow = unsign<FlowPayload>(readCookie(req, FLOW_COOKIE), cfg.sessionSecret);
    setCookie(reply, FLOW_COOKIE, '', { maxAge: 0, path: '/api/auth', secure: isSecure(req, cfg) });
    if (!p)
      return reply.status(404).send({ error: 'NOT_FOUND', message: 'Unknown sign-in provider' });
    if (req.query.error)
      return backToApp(
        reply,
        '/',
        req.query.error === 'access_denied' ? 'Sign-in was cancelled' : 'Sign-in failed',
      );
    if (
      !flow ||
      flow.provider !== p.id ||
      !req.query.state ||
      !safeEqual(flow.state, req.query.state)
    )
      return backToApp(reply, '/', 'Sign-in expired or was started elsewhere. Please try again.');
    if (!req.query.code) return backToApp(reply, '/', 'Sign-in failed');
    try {
      const ep = await endpointsFor(p, f);
      const redirect = redirectUri(req, p);
      const token = await exchangeCode(
        p,
        ep,
        { code: req.query.code, redirectUri: redirect, verifier: flow.verifier },
        f,
      );
      const profile = await fetchProfile(p, ep, token, f);
      if (!profile.subject) throw new OAuthError('The provider returned no user id');
      const email = profile.emailVerified ? profile.email?.toLowerCase() : undefined;
      if (!p.decidesAccess && !emailAllowed(cfg, email)) {
        req.log.warn(
          { provider: p.id, email: email ?? '(unverified)' },
          'sign-in refused: not on the allowlist',
        );
        return backToApp(
          reply,
          '/',
          email
            ? `${email} is not allowed to sign in here`
            : `Your ${p.name} account has no verified email address`,
        );
      }
      const user: SessionUser = {
        id: `${p.id}:${profile.subject}`,
        email,
        name: profile.name ?? email ?? `${p.name} user`,
        picture: profile.picture?.startsWith('https://') ? profile.picture : undefined,
        method: p.id,
        ...(p.roleClaim ? { roles: profile.roles ?? [] } : {}),
      };
      if (p.roleClaim && !user.roles?.length)
        return backToApp(
          reply,
          '/',
          `${p.name} gave you no role in this app. Ask an administrator for one.`,
        );
      startSession(req, reply, user);
      req.log.info({ user: user.id }, 'signed in');
      return backToApp(reply, flow.returnTo);
    } catch (e) {
      req.log.warn({ provider: p.id, err: (e as Error).message }, 'OAuth callback failed');
      return backToApp(reply, '/', `${p.name} sign-in failed. Please try again.`);
    }
  });
}
