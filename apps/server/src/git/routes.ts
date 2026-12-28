import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  createGitService,
  GitError,
  hostFor,
  toCycloneDx,
  TtlCache,
  type CodeActivity,
  type GitHostInfo,
  type Services,
} from '@archlens/core';
import { parseRepoUrl, repoUrl, resolveSource } from '@archlens/model';
import type { AuthConfig } from '../auth/config';
import { pkcePair, randomToken, safeEqual, sign, unsign } from '../auth/crypto';
import { baseUrl, isSecure, readCookie, safeReturnTo, setCookie } from '../auth/routes';
import type { Access } from '../access';
import type { GitConfig, GitHostConfig } from './config';

const COOKIE = (hostId: string) => `archlens_git_${hostId}`;
const FLOW_COOKIE = 'archlens_git_flow';
const FLOW_TTL_SECONDS = 10 * 60;
/** How long a connected account is remembered when the host does not say. */
const DEFAULT_TOKEN_SECONDS = 30 * 24 * 3600;
const activityKey = (landscapeId: string) => `git:activity:${landscapeId}`;
const STRUCTURAL =
  /(^|\/)(package\.json|go\.mod|pom\.xml|build\.gradle(\.kts)?|[^/]+\.csproj|Cargo\.toml|pyproject\.toml|requirements\.txt|Dockerfile[^/]*|(docker-)?compose[^/]*\.ya?ml|\.github\/workflows\/[^/]+|\.gitea\/workflows\/[^/]+|openapi[^/]*|swagger[^/]*)$/;

interface StoredToken {
  token: string;
  refresh?: string;
  /** Access token expiry (seconds); the cookie lives longer when there is a refresh token. */
  tokenExp?: number;
  login?: string;
  exp: number;
}

interface FlowPayload {
  state: string;
  verifier: string;
  host: string;
  returnTo: string;
  exp: number;
}

// --- token cookies: AES-256-GCM, so tokens never reach the browser in readable form -----------

export function sealToken(t: StoredToken, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(t), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

export function openToken(
  value: string | undefined,
  key: Buffer,
  now = Date.now(),
): StoredToken | null {
  if (!value) return null;
  try {
    const raw = Buffer.from(value, 'base64url');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    const t = JSON.parse(
      Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'),
    ) as StoredToken;
    return typeof t.token === 'string' && t.exp * 1000 > now ? t : null;
  } catch {
    return null;
  }
}

type Q = { Querystring: { repo?: string; ref?: string; path?: string } };

/**
 * Code for the side panel (README, files, commits, pull requests), "connect your account",
 * scanning code into a model proposal, and push webhooks that flag changed code.
 */
export function registerGit(
  app: FastifyInstance,
  svc: Services,
  cfg: GitConfig,
  auth: AuthConfig,
  access: Pick<Access, 'getSetting' | 'putSetting'>,
  options: { fetch?: typeof fetch; version?: string } = {},
) {
  const f = options.fetch ?? fetch;
  const cache = new TtlCache(60_000, 2000);
  // File contents by commit never change: kept 15 minutes, so a scan that ran out of time carries on the next time.
  const fileCache = new TtlCache(15 * 60_000, 3000);
  /** SBOMs read with the instance token only, so one answer fits every caller. */
  const sbomCache = new TtlCache(10 * 60_000, 200);
  const hostById = (id: string) => cfg.hosts.find((h) => h.id === id);
  const secure = (req: FastifyRequest) => isSecure(req, auth);

  const writeToken = (
    req: FastifyRequest,
    reply: FastifyReply,
    host: GitHostConfig,
    t: StoredToken,
  ) =>
    setCookie(reply, COOKIE(host.id), sealToken(t, cfg.tokenKey), {
      maxAge: Math.max(0, t.exp - Math.floor(Date.now() / 1000)),
      path: '/api',
      secure: secure(req),
    });
  const clearToken = (req: FastifyRequest, reply: FastifyReply, host: GitHostConfig) =>
    setCookie(reply, COOKIE(host.id), '', { maxAge: 0, path: '/api', secure: secure(req) });

  async function tokenEndpoint(host: GitHostConfig, params: Record<string, string>) {
    const res = await f(`${host.baseUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        client_id: host.oauth!.clientId,
        client_secret: host.oauth!.clientSecret,
        ...params,
      }),
    });
    const text = await res.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = Object.fromEntries(new URLSearchParams(text));
    }
    if (!res.ok || body.error || typeof body.access_token !== 'string')
      throw new Error(String(body.error_description ?? body.error ?? res.status));
    const now = Math.floor(Date.now() / 1000);
    const expiresIn = Number(body.expires_in) || 0;
    const refreshIn = Number(body.refresh_token_expires_in) || 0;
    const refresh = typeof body.refresh_token === 'string' ? body.refresh_token : undefined;
    return {
      token: body.access_token,
      refresh,
      tokenExp: expiresIn ? now + expiresIn : undefined,
      exp:
        now + (refresh ? refreshIn || DEFAULT_TOKEN_SECONDS : expiresIn || DEFAULT_TOKEN_SECONDS),
    } satisfies StoredToken;
  }

  /** The person's own token on a host, refreshed when it has expired. */
  async function personalToken(req: FastifyRequest, reply: FastifyReply, host: GitHostConfig) {
    const t = openToken(readCookie(req, COOKIE(host.id)), cfg.tokenKey);
    if (!t) return undefined;
    const now = Math.floor(Date.now() / 1000);
    if (!t.tokenExp || t.tokenExp - 60 > now) return t.token;
    if (!t.refresh || !host.oauth) return undefined;
    try {
      const next = await tokenEndpoint(host, {
        grant_type: 'refresh_token',
        refresh_token: t.refresh,
      });
      writeToken(req, reply, host, { ...next, login: t.login });
      return next.token;
    } catch (e) {
      req.log.info({ host: host.id, err: (e as Error).message }, 'git token refresh failed');
      clearToken(req, reply, host);
      return undefined;
    }
  }

  /** A git service for this request: the person's token, else (when allowed) the instance's. */
  async function serviceFor(req: FastifyRequest, reply: FastifyReply, purpose: 'read' | 'scan') {
    const tokens = new Map<string, string | undefined>();
    for (const h of cfg.hosts)
      tokens.set(
        h.id,
        (await personalToken(req, reply, h)) ??
          (purpose === 'scan' || cfg.shareInstanceToken ? h.token : undefined),
      );
    return createGitService({
      hosts: cfg.hosts,
      token: (h) => tokens.get(h.id),
      fetch: f,
      cache,
      fileCache,
    });
  }

  const fail = (reply: FastifyReply, e: unknown) => {
    if (!(e instanceof GitError)) throw e;
    const status = e.status === 0 ? 502 : e.status >= 500 ? 502 : e.status === 401 ? 403 : e.status;
    return reply
      .status(status)
      .send({ error: 'GIT', message: e.message, details: { needsAuth: e.needsAuth } });
  };
  const need = (v: string | undefined, what: string) => {
    if (!v) throw new GitError(`${what} is required`, 400);
    return v;
  };
  const read =
    <T>(fn: (s: Awaited<ReturnType<typeof serviceFor>>, q: Q['Querystring']) => Promise<T>) =>
    async (req: FastifyRequest<Q>, reply: FastifyReply) => {
      try {
        const s = await serviceFor(req, reply, 'read');
        reply.header('cache-control', 'private, max-age=30');
        return await fn(s, req.query);
      } catch (e) {
        return fail(reply, e);
      }
    };

  app.get('/api/git/hosts', async (req): Promise<GitHostInfo[]> =>
    cfg.hosts.map((h) => ({
      id: h.id,
      kind: h.kind,
      name: h.name,
      baseUrl: h.baseUrl,
      connected: !!openToken(readCookie(req, COOKIE(h.id)), cfg.tokenKey),
      canConnect: !!h.oauth,
    })),
  );
  app.get<Q>(
    '/api/git/repo',
    read((s, q) => s.repo(need(q.repo, 'repo'))),
  );
  app.get<Q>(
    '/api/git/list',
    read((s, q) => s.list(need(q.repo, 'repo'), q.ref ?? '', q.path ?? '')),
  );
  app.get<Q>(
    '/api/git/file',
    read((s, q) => s.file(need(q.repo, 'repo'), q.ref ?? '', need(q.path, 'path'))),
  );
  app.get<Q>(
    '/api/git/readme',
    read((s, q) => s.readme(need(q.repo, 'repo'), q.ref ?? '', q.path ?? '')),
  );
  app.get<Q>(
    '/api/git/commits',
    read((s, q) => s.commits(need(q.repo, 'repo'), q.ref ?? '', q.path ?? '')),
  );
  app.get<{ Querystring: { host?: string; q?: string } }>(
    '/api/git/repositories',
    async (req, reply) => {
      try {
        const s = await serviceFor(req, reply, 'read');
        reply.header('cache-control', 'private, max-age=30');
        return await s.repositories(need(req.query.host, 'host'), req.query.q ?? '');
      } catch (e) {
        return fail(reply, e);
      }
    },
  );
  app.get<Q>(
    '/api/git/pulls',
    read((s, q) => s.pulls(need(q.repo, 'repo'))),
  );

  app.post<{ Params: { id: string }; Body: { objectId?: unknown } }>(
    '/api/landscapes/:id/scan',
    async (req, reply) => {
      const objectId = typeof req.body?.objectId === 'string' ? req.body.objectId : '';
      const snapshot = await svc.landscapes.snapshot(req.params.id);
      // A big repository on a slow host takes minutes. Asked for NDJSON, the scan streams how far it is, one line
      // at a time and at least every 15 seconds, so no proxy between here and the browser times out waiting.
      if (String(req.headers.accept ?? '').includes('application/x-ndjson')) {
        const out = new PassThrough();
        const line = (v: unknown) => out.write(`${JSON.stringify(v)}\n`);
        reply
          .header('content-type', 'application/x-ndjson; charset=utf-8')
          .header('cache-control', 'no-cache, no-transform')
          .header('x-accel-buffering', 'no'); // nginx (also Synology's reverse proxy): pass each line on at once
        let s: Awaited<ReturnType<typeof serviceFor>>;
        try {
          s = await serviceFor(req, reply, 'scan');
          need(objectId, 'objectId');
        } catch (e) {
          return fail(reply, e);
        }
        void reply.send(out);
        let last = 0;
        let latest = { read: 0, total: 0 };
        const beat = setInterval(() => line({ type: 'progress', ...latest }), 15_000);
        try {
          const proposal = await s.scan(snapshot, objectId, (p) => {
            latest = p;
            // A line per step is plenty, but not more than four a second.
            if (Date.now() - last >= 250 || p.read === p.total) {
              last = Date.now();
              line({ type: 'progress', ...p });
            }
          });
          req.log.info(
            { landscape: req.params.id, object: objectId, findings: proposal.findings.length },
            'code scanned',
          );
          line({ type: 'done', proposal });
        } catch (e) {
          if (!(e instanceof GitError)) req.log.error({ err: e }, 'scan failed');
          line({
            type: 'error',
            error: e instanceof GitError ? 'GIT' : 'INTERNAL',
            message: e instanceof GitError ? e.message : 'The scan failed',
            details: e instanceof GitError ? { needsAuth: e.needsAuth } : undefined,
          });
        } finally {
          clearInterval(beat);
          out.end();
        }
        return reply;
      }
      try {
        const s = await serviceFor(req, reply, 'scan');
        const proposal = await s.scan(snapshot, need(objectId, 'objectId'));
        req.log.info(
          { landscape: req.params.id, object: objectId, findings: proposal.findings.length },
          'code scanned',
        );
        return proposal;
      } catch (e) {
        return fail(reply, e);
      }
    },
  );

  // --- software inventory as a CycloneDX SBOM (for vulnerability watchers such as an ISMS) -----
  /** A landscape's SBOM, read with the instance token only (cached until the landscape changes). */
  const sbomOf = async (id: string) => {
    const snapshot = await svc.landscapes.snapshot(id);
    // Keyed on what the inventory is read from (objects' technologies and code links), so an edit shows at once:
    // editing an object does not change the landscape's updatedAt.
    const inputs = snapshot.objects.map((o) => [
      o.id,
      o.type,
      o.external,
      o.parentId,
      o.technologies,
      o.source,
    ]);
    const key = `${snapshot.landscape.id}|${createHash('sha256').update(JSON.stringify(inputs)).digest('base64url')}`;
    return sbomCache.get(key, async () => {
      const s = createGitService({
        hosts: cfg.hosts,
        token: (h) => (h as GitHostConfig).token,
        fetch: f,
        cache,
        fileCache,
      });
      const { inventories, notes } = await s.inventory(snapshot);
      // The SBOM is read with the instance's own token (no person asks): without one, only public code is read.
      const used = new Set(
        snapshot.objects.flatMap((o) =>
          o.source?.repo ? [hostFor(cfg.hosts, o.source.repo)?.host.id] : [],
        ),
      );
      const tokenless = cfg.hosts.filter((h) => !h.token && used.has(h.id));
      if (notes.some((n) => n.includes('could not read')) && tokenless.length)
        notes.push(
          `${tokenless.map((h) => h.name).join(', ')} has no instance token (${tokenless.map((h) => `${h.id.toUpperCase()}_TOKEN`).join(', ')}): archlens reads code for SBOMs with its own token, so private repositories cannot be read.`,
        );
      return toCycloneDx(snapshot.landscape, inventories, { version: options.version, notes });
    });
  };
  app.get<{ Params: { id: string } }>('/api/landscapes/:id/sbom', async (req, reply) => {
    await svc.landscapes.get(req.params.id);
    try {
      const bom = await sbomOf(req.params.id);
      req.log.info({ landscape: req.params.id, components: bom.components.length }, 'sbom served');
      reply.header('content-type', 'application/vnd.cyclonedx+json; version=1.6');
      reply.header('cache-control', 'private, max-age=60');
      return bom;
    } catch (e) {
      return fail(reply, e);
    }
  });

  // --- what changed in the code (from push webhooks) -------------------------------------------
  app.get<{ Params: { id: string } }>('/api/landscapes/:id/code-activity', async (req) => {
    await svc.landscapes.get(req.params.id);
    return (
      ((await access.getSetting(activityKey(req.params.id))) as CodeActivity | undefined) ?? {}
    );
  });
  app.delete<{ Params: { id: string; objectId: string } }>(
    '/api/landscapes/:id/code-activity/:objectId',
    async (req) => {
      const cur =
        ((await access.getSetting(activityKey(req.params.id))) as CodeActivity | undefined) ?? {};
      if (cur[req.params.objectId]) {
        const { [req.params.objectId]: _gone, ...rest } = cur;
        await access.putSetting(activityKey(req.params.id), rest);
      }
      return { ok: true };
    },
  );

  // --- connect an account (OAuth, read access to repositories) ---------------------------------
  app.get<{ Params: { host: string }; Querystring: { returnTo?: string } }>(
    '/api/git/connect/:host',
    async (req, reply) => {
      const host = hostById(req.params.host);
      if (!host?.oauth)
        return reply
          .status(404)
          .send({ error: 'NOT_FOUND', message: 'Connecting this host is not set up' });
      const { verifier, challenge } = pkcePair();
      const state = randomToken();
      const flow: FlowPayload = {
        state,
        verifier,
        host: host.id,
        returnTo: safeReturnTo(req.query.returnTo),
        exp: Math.floor(Date.now() / 1000) + FLOW_TTL_SECONDS,
      };
      setCookie(reply, FLOW_COOKIE, sign(flow, cfg.tokenKey), {
        maxAge: FLOW_TTL_SECONDS,
        path: '/api/git',
        secure: secure(req),
      });
      const u = new URL(`${host.baseUrl}/login/oauth/authorize`);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', host.oauth.clientId);
      u.searchParams.set('redirect_uri', `${baseUrl(req, auth)}/api/git/callback/${host.id}`);
      if (host.oauth.scopes) u.searchParams.set('scope', host.oauth.scopes);
      u.searchParams.set('state', state);
      u.searchParams.set('code_challenge', challenge);
      u.searchParams.set('code_challenge_method', 'S256');
      return reply.redirect(u.toString(), 302);
    },
  );

  app.get<{
    Params: { host: string };
    Querystring: { code?: string; state?: string; error?: string };
  }>('/api/git/callback/:host', async (req, reply) => {
    const host = hostById(req.params.host);
    const flow = unsign<FlowPayload>(readCookie(req, FLOW_COOKIE), cfg.tokenKey);
    setCookie(reply, FLOW_COOKIE, '', { maxAge: 0, path: '/api/git', secure: secure(req) });
    const back = (returnTo: string, param: string) => {
      const sep = returnTo.includes('?') ? '&' : '?';
      return reply.redirect(`${returnTo}${sep}${param}`, 302);
    };
    if (!host?.oauth)
      return reply.status(404).send({ error: 'NOT_FOUND', message: 'Unknown Git host' });
    const returnTo = flow?.returnTo ?? '/';
    if (req.query.error)
      return back(returnTo, `git_error=${encodeURIComponent('Connecting was cancelled')}`);
    if (
      !flow ||
      flow.host !== host.id ||
      !req.query.state ||
      !safeEqual(flow.state, req.query.state) ||
      !req.query.code
    )
      return back('/', `git_error=${encodeURIComponent('Connecting expired. Please try again.')}`);
    try {
      const t = await tokenEndpoint(host, {
        grant_type: 'authorization_code',
        code: req.query.code,
        redirect_uri: `${baseUrl(req, auth)}/api/git/callback/${host.id}`,
        code_verifier: flow.verifier,
      });
      writeToken(req, reply, host, t);
      req.log.info({ host: host.id }, 'git account connected');
      return back(returnTo, `git_connected=${host.id}`);
    } catch (e) {
      req.log.warn({ host: host.id, err: (e as Error).message }, 'git connect failed');
      return back(returnTo, `git_error=${encodeURIComponent(`Could not connect ${host.name}`)}`);
    }
  });

  app.post<{ Params: { host: string } }>('/api/git/disconnect/:host', async (req, reply) => {
    const host = hostById(req.params.host);
    if (host) clearToken(req, reply, host);
    return { ok: true };
  });

  // --- push webhooks ---------------------------------------------------------------------------
  // Raw bytes are needed to check the signature, so this route parses its own body.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: 5 * 1024 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post('/api/git/webhook', async (req, reply) => {
      if (!cfg.webhookSecret)
        return reply
          .status(404)
          .send({ error: 'NOT_FOUND', message: 'Webhooks are not set up (GIT_WEBHOOK_SECRET)' });
      const raw = req.body as Buffer;
      const mac = createHmac('sha256', cfg.webhookSecret).update(raw).digest('hex');
      const given =
        String(req.headers['x-hub-signature-256'] ?? '').replace(/^sha256=/, '') ||
        String(req.headers['x-gitea-signature'] ?? req.headers['x-forgejo-signature'] ?? '');
      if (!given || !safeEqual(given.toLowerCase(), mac))
        return reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Bad signature' });
      const event = String(
        req.headers['x-github-event'] ??
          req.headers['x-gitea-event'] ??
          req.headers['x-forgejo-event'] ??
          '',
      );
      if (event === 'ping') return { ok: true };
      if (event !== 'push') return { ok: true, ignored: event };
      let payload: PushPayload;
      try {
        const text = raw.toString('utf8');
        payload = JSON.parse(
          text.startsWith('payload=') ? (new URLSearchParams(text).get('payload') ?? '{}') : text,
        ) as PushPayload;
      } catch {
        return reply.status(400).send({ error: 'VALIDATION', message: 'Not JSON' });
      }
      const flagged = await recordPush(payload);
      req.log.info({ repo: payload.repository?.html_url, flagged }, 'git push received');
      return { ok: true, flagged };
    });
  });

  interface PushPayload {
    ref?: string;
    after?: string;
    compare?: string;
    repository?: { html_url?: string; default_branch?: string };
    head_commit?: {
      id?: string;
      message?: string;
      timestamp?: string;
      url?: string;
      author?: { name?: string };
    };
    commits?: { added?: string[]; removed?: string[]; modified?: string[] }[];
  }

  /** Flag every object whose code (own binding, at the pushed branch) a push touched. */
  async function recordPush(p: PushPayload): Promise<number> {
    const r = p.repository?.html_url ? parseRepoUrl(p.repository.html_url) : null;
    if (!r || !p.ref?.startsWith('refs/heads/')) return 0;
    const branch = p.ref.slice('refs/heads/'.length);
    const repo = repoUrl(r).toLowerCase();
    const files = uniq(
      (p.commits ?? []).flatMap((c) => [
        ...(c.added ?? []),
        ...(c.removed ?? []),
        ...(c.modified ?? []),
      ]),
    );
    if (!files.length) return 0;
    let flagged = 0;
    for (const l of await svc.landscapes.list()) {
      const snapshot = await svc.landscapes.snapshot(l.id);
      const updates: CodeActivity = {};
      for (const o of snapshot.objects) {
        if (!o.source?.repo) continue;
        const s = resolveSource(snapshot, o.id);
        const sr = s && parseRepoUrl(s.repo);
        if (!s || !sr || repoUrl(sr).toLowerCase() !== repo) continue;
        if ((s.ref || p.repository?.default_branch) !== branch) continue;
        const touched = files.filter((x) => !s.path || x === s.path || x.startsWith(`${s.path}/`));
        if (!touched.length) continue;
        updates[o.id] = {
          sha: p.after ?? p.head_commit?.id ?? '',
          message: (p.head_commit?.message ?? '').split('\n')[0]!.slice(0, 200),
          author: p.head_commit?.author?.name ?? '',
          at: p.head_commit?.timestamp ?? new Date().toISOString(),
          files: touched.length,
          structural: touched.some((x) => STRUCTURAL.test(x)),
          url: p.compare ?? p.head_commit?.url ?? '',
        };
      }
      if (!Object.keys(updates).length) continue;
      const cur = ((await access.getSetting(activityKey(l.id))) as CodeActivity | undefined) ?? {};
      // A structural change stays flagged until someone looks, even if later pushes are small.
      for (const [id, u] of Object.entries(updates))
        updates[id] = {
          ...u,
          structural: u.structural || !!cur[id]?.structural,
          files: u.files + (cur[id]?.files ?? 0),
        };
      await access.putSetting(activityKey(l.id), { ...cur, ...updates });
      flagged += Object.keys(updates).length;
    }
    return flagged;
  }
  return { sbomOf };
}

const uniq = <T>(xs: Iterable<T>) => [...new Set(xs)];
