import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  createGitService,
  ensurePushWebhook,
  fileContentCache,
  GitError,
  ScanJobs,
  type ScanEvent,
  type ScanFailure,
  type ScanJob,
  hostFor,
  mergeBase,
  pullChanges,
  pullComment,
  putPullComment,
  toCycloneDx,
  TtlCache,
  type CodeActivity,
  type PullChanges,
  type GitHostInfo,
  type WebhookResult,
  type Services,
} from '@archlens/core';
import { parseRepoUrl, repoUrl, resolveSource, type LandscapeSnapshot } from '@archlens/model';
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

/** The boxes of a landscape a drift check newly found out of date with their code. */
export interface DriftFound {
  landscapeId: string;
  landscape: string;
  boxes: string[];
}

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
  options: {
    fetch?: typeof fetch;
    version?: string;
    /** Build SBOMs at start and after every change, so they are ready when asked for (the running server). */
    warm?: boolean;
    /** Called after a drift check with the boxes it newly found out of date. */
    onDrift?: (found: DriftFound[]) => void;
  } = {},
) {
  const f = options.fetch ?? fetch;
  const cache = new TtlCache(60_000, 2000);
  // File contents by commit never change: kept for hours (at most 48 MB), shared by scans, SBOMs and the reads
  // after a push, so scanning again, or after a push, reads little or nothing from the Git host.
  const fileCache = fileContentCache();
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
      webhooks: !!cfg.webhookSecret && !!h.token,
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
  app.get<{ Querystring: { host?: string; q?: string; page?: string } }>(
    '/api/git/repositories',
    async (req, reply) => {
      try {
        const s = await serviceFor(req, reply, 'read');
        reply.header('cache-control', 'private, max-age=30');
        const page = Math.min(200, Math.max(1, Number(req.query.page) || 1));
        return await s.repositories(need(req.query.host, 'host'), req.query.q ?? '', page);
      } catch (e) {
        return fail(reply, e);
      }
    },
  );
  app.get<Q>(
    '/api/git/pulls',
    read((s, q) => s.pulls(need(q.repo, 'repo'))),
  );

  // --- code scans, as jobs ----------------------------------------------------------------------
  // A scan runs to the end whether or not anyone is watching, and its proposal is kept 30 minutes: closing the
  // dialog, moving elsewhere or reloading loses nothing, and many systems can be scanned in one go.
  const jobs = new ScanJobs({
    concurrency: 3,
    onError: (e) => app.log.error({ err: e }, 'scan failed'),
  });
  /** Whose scans these are: each person sees their own (read with their own Git token). */
  const ownerOf = (req: FastifyRequest) =>
    req.user ? (req.user.email ?? req.user.id).toLowerCase() : '*';
  async function scanJob(
    req: FastifyRequest,
    reply: FastifyReply,
    landscapeId: string,
    objectId: string,
    fresh = false,
  ) {
    need(objectId, 'objectId');
    const owner = ownerOf(req);
    const cur = jobs.get(owner, landscapeId, objectId);
    if (cur && cur.info.state !== 'error' && (!fresh || cur.info.state !== 'done')) return cur;
    const snapshot = await svc.landscapes.snapshot(landscapeId);
    if (!snapshot.objects.some((o) => o.id === objectId))
      throw new GitError(`There is no object ${objectId} in this landscape`, 404);
    const s = await serviceFor(req, reply, 'scan');
    return jobs.start(
      owner,
      landscapeId,
      objectId,
      async (onProgress) => {
        // The model as it is when the scan starts (it may have waited its turn).
        const proposal = await s.scan(
          await svc.landscapes.snapshot(landscapeId),
          objectId,
          onProgress,
        );
        app.log.info(
          { landscape: landscapeId, object: objectId, findings: proposal.findings.length },
          'code scanned',
        );
        return proposal;
      },
      { fresh },
    );
  }
  const failureStatus = (f: ScanFailure) =>
    f.status ?? (f.error === 'NOT_FOUND' ? 404 : f.error === 'INTERNAL' ? 500 : 400);

  app.post<{ Params: { id: string }; Body: { objectId?: unknown; fresh?: unknown } }>(
    '/api/landscapes/:id/scan',
    async (req, reply) => {
      const objectId = typeof req.body?.objectId === 'string' ? req.body.objectId : '';
      let job: ScanJob;
      try {
        job = await scanJob(req, reply, req.params.id, objectId, req.body?.fresh === true);
      } catch (e) {
        return fail(reply, e);
      }
      // A big repository on a slow host takes minutes. Asked for NDJSON, the scan streams how far it is, one line
      // at a time and at least every 15 seconds, so no proxy between here and the browser times out waiting.
      if (String(req.headers.accept ?? '').includes('application/x-ndjson')) {
        const out = new PassThrough();
        const line = (v: unknown) => out.write(`${JSON.stringify(v)}\n`);
        reply
          .header('content-type', 'application/x-ndjson; charset=utf-8')
          .header('cache-control', 'no-cache, no-transform')
          .header('x-accel-buffering', 'no'); // nginx (also Synology's reverse proxy): pass each line on at once
        void reply.send(out);
        let last = 0;
        let latest: ScanEvent = { type: 'progress', read: 0, total: 0 };
        const beat = setInterval(() => line(latest), 15_000);
        let stop = () => {};
        const close = () => {
          clearInterval(beat);
          stop();
          out.end();
        };
        // Someone leaving stops only their listening: the scan goes on.
        req.raw.once('close', close);
        stop = jobs.watch(job, (e) => {
          if (e.type === 'progress') {
            latest = e;
            // A line per step is plenty, but not more than four a second.
            if (Date.now() - last < 250 && e.read !== e.total) return;
            last = Date.now();
            line(e);
            return;
          }
          line(e);
          queueMicrotask(close);
        });
        return reply;
      }
      await job.finished;
      if (job.info.state === 'done') return job.proposal;
      const f = job.info.failure!;
      return reply
        .status(failureStatus(f))
        .send({ error: f.error, message: f.message, details: f.details });
    },
  );
  /** Start scans without waiting (they run a few at a time). */
  app.post<{ Params: { id: string }; Body: { objectIds?: unknown } }>(
    '/api/landscapes/:id/scans',
    async (req, reply) => {
      const ids = Array.isArray(req.body?.objectIds)
        ? req.body.objectIds.filter((x): x is string => typeof x === 'string')
        : [];
      if (!ids.length || ids.length > 200)
        return reply.status(400).send({
          error: 'VALIDATION',
          message: 'objectIds: give 1 to 200 ids of systems or apps to scan',
        });
      try {
        for (const id of ids) await scanJob(req, reply, req.params.id, id, true);
      } catch (e) {
        return fail(reply, e);
      }
      return reply.status(202).send(jobs.list(ownerOf(req), req.params.id));
    },
  );
  app.get<{ Params: { id: string } }>('/api/landscapes/:id/scans', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return jobs.list(ownerOf(req), req.params.id);
  });
  app.delete<{ Params: { id: string; objectId: string } }>(
    '/api/landscapes/:id/scans/:objectId',
    async (req, reply) => {
      jobs.dismiss(ownerOf(req), req.params.id, req.params.objectId);
      return reply.status(204).send();
    },
  );

  // --- nightly drift check ---------------------------------------------------------------------
  /**
   * Read the code of every box with its own link, with the instance token, and flag the ones whose model it no
   * longer matches (what a scan would change), or unflag those that match again. One box at a time, to stay light;
   * files read before come from the shared cache, so an unchanged repository costs a listing.
   */
  let checking: Promise<{ checked: number; outOfDate: number; failed: number }> | null = null;
  const SCANNABLE = new Set(['system', 'app', 'store']);
  function checkDrift() {
    checking ??= (async () => {
      const s = instanceService();
      let checked = 0;
      let outOfDate = 0;
      let failed = 0;
      const news: DriftFound[] = [];
      for (const l of await svc.landscapes.list()) {
        const found: Record<string, number> = {};
        const snapshot = await svc.landscapes.snapshot(l.id);
        for (const o of snapshot.objects) {
          if (!o.source?.repo || !SCANNABLE.has(o.type)) continue;
          try {
            const proposal = await s.scan(await svc.landscapes.snapshot(l.id), o.id);
            const r = await svc.landscapes.sync(l.id, proposal.spec, { dryRun: true });
            found[o.id] = r.data.plan.summary.length;
            checked++;
          } catch (e) {
            failed++;
            app.log.info({ object: o.id, err: (e as Error).message }, 'drift check failed');
          }
        }
        const cur =
          ((await access.getSetting(activityKey(l.id))) as CodeActivity | undefined) ?? {};
        const next: CodeActivity = { ...cur };
        const at = new Date().toISOString();
        const boxes = snapshot.objects.filter((o) => found[o.id] && !cur[o.id]?.drift);
        if (boxes.length)
          news.push({ landscapeId: l.id, landscape: l.name, boxes: boxes.map((o) => o.name) });
        for (const [id, n] of Object.entries(found)) {
          if (n) outOfDate++;
          const e = next[id];
          if (n)
            next[id] = e
              ? { ...e, drift: n }
              : {
                  sha: '',
                  message: '',
                  author: '',
                  at,
                  files: 0,
                  structural: false,
                  url: '',
                  drift: n,
                };
          else if (e?.drift !== undefined) {
            if (e.files) {
              const { drift: _d, ...rest } = e;
              next[id] = rest;
            } else delete next[id];
          }
        }
        if (JSON.stringify(next) !== JSON.stringify(cur))
          await access.putSetting(activityKey(l.id), next);
      }
      app.log.info({ checked, outOfDate, failed }, 'drift check done');
      if (news.length) options.onDrift?.(news);
      return { checked, outOfDate, failed };
    })().finally(() => {
      checking = null;
    });
    return checking;
  }
  /** Every night at the configured hour (server time). */
  function scheduleDriftCheck() {
    if (cfg.driftCheckHour === null) return;
    const next = new Date();
    next.setHours(cfg.driftCheckHour, 0, 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    later(next.getTime() - Date.now(), () => {
      void checkDrift()
        .catch((e) => app.log.warn({ err: (e as Error).message }, 'drift check failed'))
        .finally(scheduleDriftCheck);
    });
  }
  /** Run the drift check now (an admin; the nightly one runs by itself). */
  app.post('/api/admin/drift-check', async () => checkDrift());

  // --- adding push webhooks ---------------------------------------------------------------------
  /**
   * Point the repositories of a landscape's objects (or only the given ones) at this instance's push webhook, with
   * the instance token, so nobody has to add webhooks by hand. Each repository once, however many objects use it.
   */
  app.post<{ Params: { id: string }; Body: { objectIds?: unknown } }>(
    '/api/landscapes/:id/webhooks',
    async (req, reply) => {
      if (!cfg.webhookSecret)
        return reply.status(409).send({
          error: 'NOT_CONFIGURED',
          message: 'Set GIT_WEBHOOK_SECRET (16 characters or more) so archlens can receive pushes',
        });
      const only = Array.isArray(req.body?.objectIds)
        ? new Set(req.body.objectIds.filter((x): x is string => typeof x === 'string'))
        : null;
      let snapshot: LandscapeSnapshot;
      try {
        snapshot = await svc.landscapes.snapshot(req.params.id);
      } catch (e) {
        return fail(reply, e);
      }
      const repos = new Map<string, string>();
      for (const o of snapshot.objects) {
        if (only && !only.has(o.id)) continue;
        const src = resolveSource(snapshot, o.id);
        const r = src && parseRepoUrl(src.repo);
        if (r) repos.set(repoUrl(r).toLowerCase(), repoUrl(r));
      }
      const hookUrl = `${baseUrl(req, auth).replace(/\/+$/, '')}/api/git/webhook`;
      const results: WebhookResult[] = [];
      for (const repo of repos.values()) {
        const found = hostFor(cfg.hosts, repo);
        const token = (found?.host as GitHostConfig | undefined)?.token;
        if (!found || !token) {
          results.push({
            repo,
            status: 'failed',
            message: found
              ? `${found.host.name} has no instance token: set one so archlens can add webhooks`
              : 'Not on a Git host archlens is set up for',
          });
          continue;
        }
        try {
          const status = await ensurePushWebhook(
            found.host,
            token,
            found.ref,
            hookUrl,
            cfg.webhookSecret,
            f,
            cfg.pullComments,
          );
          results.push({ repo, status });
        } catch (e) {
          results.push({ repo, status: 'failed', message: (e as Error).message });
        }
      }
      return { hookUrl, results };
    },
  );

  // --- software inventory as a CycloneDX SBOM (for vulnerability watchers such as an ISMS) -----
  type Bom = ReturnType<typeof toCycloneDx>;
  /** The last SBOM built per landscape, what it was built from, and when. */
  const sboms = new Map<string, { key: string; at: number; bom: Bom }>();
  const building = new Map<string, Promise<Bom>>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    t.unref?.();
    timers.add(t);
    return t;
  };
  app.addHook('onClose', async () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  });
  if (options.warm) scheduleDriftCheck();
  /** The SBOM is read with the instance's own token: no person asks, so one answer fits every caller. */
  const instanceService = () =>
    createGitService({
      hosts: cfg.hosts,
      token: (h) => (h as GitHostConfig).token,
      fetch: f,
      cache,
      fileCache,
    });
  // What the inventory is read from (objects' technologies and code links): an edit to these shows at once, while
  // editing anything else (positions, descriptions) does not rebuild.
  const inputsKey = (snapshot: LandscapeSnapshot) =>
    createHash('sha256')
      .update(
        JSON.stringify(
          snapshot.objects.map((o) => [
            o.id,
            o.type,
            o.external,
            o.parentId,
            o.technologies,
            o.source,
          ]),
        ),
      )
      .digest('base64url');
  /** Build a landscape's SBOM now (one build at a time per landscape). */
  const buildSbom = (id: string): Promise<Bom> => {
    const cur = building.get(id);
    if (cur) return cur;
    const p = (async () => {
      const snapshot = await svc.landscapes.snapshot(id);
      const key = inputsKey(snapshot);
      const { inventories, notes } = await instanceService().inventory(snapshot);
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
      const bom = toCycloneDx(snapshot.landscape, inventories, { version: options.version, notes });
      sboms.set(id, { key, at: Date.now(), bom });
      return bom;
    })().finally(() => building.delete(id));
    building.set(id, p);
    return p;
  };
  const rebuild = (id: string) =>
    void buildSbom(id).catch((e) => {
      sboms.delete(id); // the landscape is gone, or the Git host fails: the next ask builds and says why
      app.log.info({ landscape: id, err: (e as Error).message }, 'sbom rebuild failed');
    });
  /**
   * A landscape's SBOM. Answers at once with the last one built from the same model; once that is 10 minutes old
   * (the code may have changed) it is rebuilt behind the scenes. So Fathom never waits on Git reads, however slow
   * the Git host, once archlens has built each landscape's SBOM (at start, and after each change or push).
   */
  const sbomOf = async (id: string): Promise<Bom> => {
    const snapshot = await svc.landscapes.snapshot(id);
    const have = sboms.get(id);
    if (have && have.key === inputsKey(snapshot)) {
      if (Date.now() - have.at > 10 * 60_000) rebuild(id);
      return have.bom;
    }
    return buildSbom(id);
  };
  const soon = new Map<string, ReturnType<typeof setTimeout>>();
  /** After a change to a landscape: rebuild its SBOM a few seconds later (once, however many changes). */
  const landscapeChanged = (ids: string[]) => {
    for (const id of ids) {
      if (!options.warm && !sboms.has(id)) continue; // nobody has asked for it yet
      if (soon.has(id)) continue;
      soon.set(
        id,
        later(5_000, () => {
          soon.delete(id);
          void svc.landscapes
            .snapshot(id)
            .then((snap) => {
              if (sboms.get(id)?.key !== inputsKey(snap)) rebuild(id);
            })
            .catch(() => sboms.delete(id));
        }),
      );
    }
  };
  // At start, build every landscape's SBOM, one after another, so the first ask finds it ready.
  if (options.warm)
    later(10_000, () => {
      void (async () => {
        for (const l of await svc.landscapes.list()) await buildSbom(l.id).catch(() => {});
        app.log.info('sboms built');
      })().catch(() => {});
    });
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
      const pull = event === 'pull_request' && cfg.pullComments;
      if (event !== 'push' && !pull) return { ok: true, ignored: event };
      let payload: PushPayload & PullPayload;
      try {
        const text = raw.toString('utf8');
        payload = JSON.parse(
          text.startsWith('payload=') ? (new URLSearchParams(text).get('payload') ?? '{}') : text,
        ) as PushPayload & PullPayload;
      } catch {
        return reply.status(400).send({ error: 'VALIDATION', message: 'Not JSON' });
      }
      // Reading the code takes longer than a Git host waits for an answer.
      if (pull) return { ok: true, reviewing: reviewPull(payload) };
      const touched = await recordPush(payload);
      req.log.info(
        { repo: payload.repository?.html_url, flagged: touched.length },
        'git push received',
      );
      readAfterPush(touched);
      return { ok: true, flagged: touched.length };
    });
  });

  interface PullPayload {
    action?: string;
    number?: number;
    pull_request?: {
      number?: number;
      /** Gitea: the commit the branch started from. */
      merge_base?: string;
      base?: { ref?: string; sha?: string };
      head?: { sha?: string };
    };
  }

  /** One review at a time; a newer push to a pull request replaces the review still waiting for it. */
  const waiting = new Map<string, () => Promise<void>>();
  let reviewing = false;
  function reviewPull(p: PullPayload & PushPayload): boolean {
    const pr = p.pull_request;
    const number = pr?.number ?? p.number;
    const found = p.repository?.html_url ? hostFor(cfg.hosts, p.repository.html_url) : null;
    const host = found?.host as GitHostConfig | undefined;
    if (
      !['opened', 'reopened', 'synchronize', 'synchronized'].includes(p.action ?? '') ||
      !number ||
      !pr?.base?.sha ||
      !pr.head?.sha ||
      !found ||
      !host?.token
    )
      return false;
    const token = host.token;
    const repo = repoUrl(found.ref).toLowerCase();
    const branch = pr.base.ref;
    const head = pr.head.sha;
    const base = pr.merge_base || pr.base.sha;
    waiting.set(`${repo}#${number}`, async () => {
      const from = await mergeBase(host, token, found.ref, base, head, f);
      const s = instanceService();
      const changes: PullChanges[] = [];
      for (const l of await svc.landscapes.list()) {
        const snapshot = await svc.landscapes.snapshot(l.id);
        const scans: Parameters<typeof pullChanges>[1] = [];
        for (const o of snapshot.objects) {
          const src = o.source?.repo && SCANNABLE.has(o.type) ? parseRepoUrl(o.source.repo) : null;
          if (!src || repoUrl(src).toLowerCase() !== repo) continue;
          if ((o.source!.ref || p.repository?.default_branch) !== branch) continue;
          scans.push({
            before: await s.scan(snapshot, o.id, undefined, from),
            after: await s.scan(snapshot, o.id, undefined, head),
          });
        }
        const url = auth.publicUrl ? `${auth.publicUrl}/l/${l.id}` : undefined;
        if (scans.length) changes.push(pullChanges(snapshot, scans, url));
      }
      if (!changes.length) return; // nothing is linked to this branch
      const comment = await putPullComment(host, token, found.ref, number, pullComment(changes), f);
      app.log.info({ repo, pull: number, comment }, 'pull request reviewed');
    });
    void reviewWaiting();
    return true;
  }
  async function reviewWaiting() {
    if (reviewing) return;
    reviewing = true;
    for (let next; (next = waiting.entries().next().value);) {
      const [pull, review] = next;
      waiting.delete(pull);
      await review().catch((e: Error) =>
        app.log.warn({ pull, err: e.message }, 'pull request review failed'),
      );
    }
    reviewing = false;
  }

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

  /**
   * After a push, read the touched code with the instance token (into the file cache everyone shares), so the
   * scan someone opens finds it read, and rebuild the SBOMs. A minute later: the Git host's listing of the branch
   * is cached that long, and should show the push by then.
   */
  function readAfterPush(touched: { landscapeId: string; objectId: string }[]) {
    if (!touched.length) return;
    later(65_000, () => {
      void (async () => {
        const s = instanceService();
        for (const t of touched) {
          try {
            await s.scan(await svc.landscapes.snapshot(t.landscapeId), t.objectId);
          } catch (e) {
            app.log.info(
              { object: t.objectId, err: (e as Error).message },
              'read after push failed',
            );
          }
        }
        for (const id of new Set(touched.map((t) => t.landscapeId))) rebuild(id);
      })();
    });
  }

  /** Flag every object whose code (own binding, at the pushed branch) a push touched. */
  async function recordPush(p: PushPayload): Promise<{ landscapeId: string; objectId: string }[]> {
    const r = p.repository?.html_url ? parseRepoUrl(p.repository.html_url) : null;
    if (!r || !p.ref?.startsWith('refs/heads/')) return [];
    const branch = p.ref.slice('refs/heads/'.length);
    const repo = repoUrl(r).toLowerCase();
    const files = uniq(
      (p.commits ?? []).flatMap((c) => [
        ...(c.added ?? []),
        ...(c.removed ?? []),
        ...(c.modified ?? []),
      ]),
    );
    if (!files.length) return [];
    const flagged: { landscapeId: string; objectId: string }[] = [];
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
      for (const objectId of Object.keys(updates)) flagged.push({ landscapeId: l.id, objectId });
    }
    return flagged;
  }
  /** What pushes and the drift check found in a landscape's code. */
  const activityOf = async (id: string) =>
    ((await access.getSetting(activityKey(id))) as CodeActivity | undefined) ?? {};
  return { sbomOf, landscapeChanged, activityOf };
}

const uniq = <T>(xs: Iterable<T>) => [...new Set(xs)];
