import { AsyncLocalStorage } from 'node:async_hooks';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { createServices, uptimeOf, type LandscapeUptime, type Services } from '@archlens/core';
import {
  AGENT_AUTHOR,
  computeDiagramView,
  isModelError,
  ModelError,
  type Author,
  type ModelErrorCode,
} from '@archlens/model';
import type { Repository } from '@archlens/storage';
import { registerMcpRoute } from './mcp';
import { DISABLED_AUTH, type AuthConfig } from './auth/config';
import { registerAuth } from './auth/routes';
import { LiveHub } from './live';
import type { MetricsConfig } from './observability/config';
import { changeCount, registerMetrics } from './observability/metrics';
import { registerFederation } from './federation';
import { loadIdentity, newIdentity, type Identity, type StoredIdentity } from './federation-crypto';
import { registerAccess, type Access } from './access';
import { registerBranding } from './branding';
import { DEFAULT_GIT, type GitConfig } from './git/config';
import { registerGit, type DriftFound } from './git/routes';
import { driftNotice, landscapeEvents, registerAtrium, type AtriumOptions } from './atrium';
import { trustProxy } from './config';

const STATUS: Record<ModelErrorCode, number> = {
  NOT_FOUND: 404,
  VALIDATION: 400,
  INVALID_PARENT: 422,
  INVALID_PLACEMENT: 422,
  INVALID_CONNECTION: 422,
  CONFLICT: 409,
  IMPORT_INVALID: 400,
};

export interface AppOptions {
  /** Told of the boxes a drift check newly found out of date (default: a notification in Atrium). */
  onDrift?: (found: DriftFound[]) => void;
  /** Why the last nightly backup failed (null when it worked), for Atrium's home page. */
  backupFailure?: () => string | null;
  logger?: FastifyServerOptions['logger'];
  /** Build SBOMs at start and after changes, so they are ready when asked for (the running server; not tests). */
  warmSboms?: boolean;
  /** A ready-made logger (with log shipping); takes precedence over `logger`. */
  loggerInstance?: FastifyBaseLogger;
  /** Prometheus metrics at /metrics for these credentials (absent: no endpoint). */
  metrics?: MetricsConfig | null;
  bodyLimit?: number;
  version?: string;
  /** Serve the MCP endpoint at /mcp (default on). */
  mcp?: { enabled?: boolean; token?: string; name?: string };
  /** Sign-in (off unless configured). */
  auth?: AuthConfig;
  /** fetch used for OAuth provider calls (tests inject a fake). */
  fetch?: typeof fetch;
  /** Reading code from GitHub and Gitea (default: public GitHub.com repositories). */
  git?: GitConfig;
  /** Connecting to other archlens instances. */
  federation?: { instanceName?: string; publicUrl?: string; fetch?: typeof fetch };
  /** Atrium, the parent application (off unless ATRIUM_URL is set). */
  atrium?: Omit<AtriumOptions, 'sbomOf' | 'activityOf' | 'backupFailure' | 'version'>;
  /** Proxies believed about who is calling (default: those on a private network, as the bundled nginx is). */
  trustProxy?: boolean | string;
}

type Params = { id: string; connectionId?: string };

/**
 * The REST API. Route handlers only parse the request and call `@archlens/core`; all rules live
 * there, so the browser demo (which runs core directly) behaves identically.
 */
export function buildApp(
  repo: Repository,
  options: AppOptions = {},
): { app: FastifyInstance; services: Services; live: LiveHub } {
  const app = Fastify({
    ...(options.loggerInstance
      ? { loggerInstance: options.loggerInstance }
      : { logger: options.logger ?? false }),
    bodyLimit: options.bodyLimit ?? 20 * 1024 * 1024,
    // Behind the bundled nginx and perhaps another proxy: the client's address, and the host of redirect URIs.
    trustProxy: options.trustProxy ?? trustProxy(undefined),
  });
  const auth = options.auth ?? DISABLED_AUTH;
  registerAuth(app, auth, { fetch: options.fetch });
  const live = new LiveHub();
  live.register(app);
  // Who is making the current request, for the history ("author" of each commit).
  const authors = new AsyncLocalStorage<Author>();
  app.addHook('onRequest', (req, _reply, done) => {
    authors.run(authorOf(req, auth.enabled), done);
  });
  const metrics = options.metrics
    ? registerMetrics(app, options.metrics, {
        repo,
        liveClients: () => live.size,
        version: options.version,
      })
    : null;
  const toAtrium = options.atrium?.settings.enabled
    ? landscapeEvents(options.atrium.settings, {
        fetch: options.atrium.fetch,
        log: (m) => app.log.warn(`[atrium] ${m}`),
      })
    : () => {};
  // Set once the Git routes are registered (they keep SBOMs up to date).
  let afterChange: (landscapeIds: string[]) => void = () => {};
  const svc = createServices(repo, {
    log: (m) => app.log.info(m),
    onChange: (e) => {
      live.publish(e);
      afterChange(e.landscapeIds);
      toAtrium(e);
      metrics?.changes(changeCount(e.changes));
    },
    author: () => authors.getStore(),
  });
  // Roles: who may do what (after sign-in has identified the caller), and sharing settings.
  const access = registerAccess(app, repo, svc, auth);
  registerBranding(app, access);

  app.setErrorHandler((err, req, reply) => {
    if (isModelError(err)) {
      const e = err as ModelError;
      return reply
        .status(STATUS[e.code] ?? 400)
        .send({ error: e.code, message: e.message, details: e.details });
    }
    const fe = err as { statusCode?: number; message: string; code?: string };
    if (fe.statusCode && fe.statusCode < 500) {
      return reply
        .status(fe.statusCode)
        .send({ error: fe.code ?? 'BAD_REQUEST', message: fe.message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'INTERNAL', message: 'Internal server error' });
  });
  app.setNotFoundHandler((req, reply) =>
    reply.status(404).send({ error: 'NOT_FOUND', message: `No route ${req.method} ${req.url}` }),
  );

  app.get('/api/health', async (_req, reply) => {
    try {
      await repo.ping();
      return {
        status: 'ok',
        driver: repo.driver,
        version: options.version,
      };
    } catch {
      return reply
        .status(503)
        .send({ status: 'unavailable', driver: repo.driver, version: options.version });
    }
  });

  // Landscapes
  app.get('/api/landscapes', () => svc.landscapes.list());
  app.post('/api/landscapes', async (req, reply) =>
    reply.status(201).send(await svc.landscapes.create(req.body)),
  );
  app.post<{ Querystring: { name?: string } }>('/api/landscapes/import', async (req, reply) =>
    reply.status(201).send(await svc.landscapes.import(req.body, { name: req.query.name })),
  );
  app.get<{ Params: Params }>('/api/landscapes/:id', (req) => svc.landscapes.get(req.params.id));
  app.patch<{ Params: Params }>('/api/landscapes/:id', (req) =>
    svc.landscapes.update(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/landscapes/:id', (req) =>
    svc.landscapes.delete(req.params.id),
  );
  app.get<{ Params: Params }>('/api/landscapes/:id/snapshot', (req) =>
    svc.landscapes.snapshot(req.params.id),
  );
  app.get<{ Params: Params }>('/api/landscapes/:id/export', async (req, reply) => {
    const doc = await svc.landscapes.export(req.params.id);
    const file = `${doc.landscape.name.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'landscape'}.archlens.json`;
    return reply.header('content-disposition', `attachment; filename="${file}"`).send(doc);
  });
  // History: git-style commits of every change, with diffs, revert and restore.
  app.get<{ Params: Params; Querystring: { before?: string; limit?: string } }>(
    '/api/landscapes/:id/history',
    (req) =>
      svc.history.list(req.params.id, {
        before: req.query.before || undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      }),
  );
  app.get<{ Params: Params }>('/api/commits/:id', (req) => svc.history.get(req.params.id));
  app.post<{ Params: Params; Body: { message?: unknown } }>(
    '/api/landscapes/:id/history/finish',
    (req) =>
      svc.history.finishAgentChange(
        req.params.id,
        typeof req.body?.message === 'string' ? req.body.message : undefined,
      ),
  );
  app.post<{ Params: Params }>('/api/commits/:id/revert', (req) =>
    svc.history.revert(req.params.id),
  );
  app.post<{ Params: Params & { commitId: string } }>(
    '/api/landscapes/:id/history/:commitId/restore',
    (req) => svc.history.restore(req.params.id, req.params.commitId),
  );

  app.post<{ Params: Params }>('/api/landscapes/:id/restore', (req) =>
    svc.landscapes.restore(req.params.id, req.body),
  );

  // Objects
  app.post<{ Params: Params }>('/api/landscapes/:id/objects', async (req, reply) =>
    reply.status(201).send(await svc.objects.create(req.params.id, req.body)),
  );
  app.get<{ Params: Params }>('/api/objects/:id', (req) => svc.objects.get(req.params.id));
  app.patch<{ Params: Params }>('/api/objects/:id', (req) =>
    svc.objects.update(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/objects/:id', (req) => svc.objects.delete(req.params.id));

  // Connections
  app.post<{ Params: Params }>('/api/landscapes/:id/connections', async (req, reply) =>
    reply.status(201).send(await svc.connections.create(req.params.id, req.body)),
  );
  app.get<{ Params: Params }>('/api/connections/:id', (req) => svc.connections.get(req.params.id));
  app.patch<{ Params: Params }>('/api/connections/:id', (req) =>
    svc.connections.update(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/connections/:id', (req) =>
    svc.connections.delete(req.params.id),
  );

  // Diagrams and placements
  app.get<{ Params: Params }>('/api/diagrams/:id', (req) => svc.diagrams.get(req.params.id));
  app.get<{ Params: Params }>('/api/diagrams/:id/view', async (req) => {
    const d = await svc.diagrams.get(req.params.id);
    const view = computeDiagramView(await svc.landscapes.snapshot(d.landscapeId), d.id);
    if (!view) throw new ModelError('NOT_FOUND', `Diagram ${req.params.id} not found`);
    return view;
  });
  app.patch<{ Params: Params }>('/api/diagrams/:id', (req) =>
    svc.diagrams.update(req.params.id, req.body),
  );
  app.post<{ Params: Params }>('/api/diagrams/:id/placements', async (req, reply) =>
    reply.status(201).send(await svc.placements.create(req.params.id, req.body)),
  );
  app.patch<{ Params: Params }>('/api/diagrams/:id/placements', (req) =>
    svc.placements.move(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/placements/:id', (req) =>
    svc.placements.delete(req.params.id),
  );
  app.put<{ Params: Params; Body: Record<string, unknown> }>(
    '/api/diagrams/:id/connections/:connectionId',
    (req) =>
      svc.diagrams.setConnectionVisibility(req.params.id, {
        ...(req.body ?? {}),
        connectionId: req.params.connectionId,
      }),
  );

  // Flows
  app.post<{ Params: Params }>('/api/landscapes/:id/flows', async (req, reply) =>
    reply.status(201).send(await svc.flows.create(req.params.id, req.body)),
  );
  app.patch<{ Params: Params }>('/api/flows/:id', (req) =>
    svc.flows.update(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/flows/:id', (req) => svc.flows.delete(req.params.id));
  app.post<{ Params: Params }>('/api/landscapes/:id/zones', async (req, reply) =>
    reply.status(201).send(await svc.zones.create(req.params.id, req.body)),
  );
  app.patch<{ Params: Params }>('/api/zones/:id', (req) =>
    svc.zones.update(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/zones/:id', (req) => svc.zones.delete(req.params.id));

  // Declarative sync (used by the MCP server and the AI prompt helper)
  app.get<{ Params: Params }>('/api/landscapes/:id/spec', (req) =>
    svc.landscapes.spec(req.params.id),
  );
  app.post<{ Params: Params; Body: { spec?: unknown; prune?: unknown; dryRun?: unknown } }>(
    '/api/landscapes/:id/sync',
    (req) => {
      const { spec, ...options } = req.body ?? {};
      return svc.landscapes.sync(req.params.id, spec, options);
    },
  );

  // Delivery: environments, pipelines, deployment details and the derived view
  app.get<{ Params: Params }>('/api/landscapes/:id/delivery', (req) =>
    svc.delivery.view(req.params.id),
  );
  for (const [kind, service] of [
    ['environments', svc.environments],
    ['pipelines', svc.pipelines],
    ['deployments', svc.deployments],
    ['hosts', svc.hosts],
  ] as const) {
    app.get<{ Params: Params }>(`/api/landscapes/:id/${kind}`, (req) =>
      service.list(req.params.id),
    );
    app.post<{ Params: Params }>(`/api/landscapes/:id/${kind}`, async (req, reply) =>
      reply.status(201).send(await service.create(req.params.id, req.body)),
    );
    app.patch<{ Params: Params }>(`/api/${kind}/:id`, (req) =>
      service.update(req.params.id, req.body),
    );
    app.delete<{ Params: Params }>(`/api/${kind}/:id`, (req) => service.delete(req.params.id));
  }

  // Links between landscapes, and the landscape map (with connected instances)
  app.get<{ Params: Params }>('/api/landscapes/:id/links', (req) => svc.links.list(req.params.id));
  app.post<{ Params: Params }>('/api/landscapes/:id/links', async (req, reply) =>
    reply.status(201).send(await svc.links.create(req.params.id, req.body)),
  );
  app.patch<{ Params: Params }>('/api/links/:id', (req) =>
    svc.links.update(req.params.id, req.body),
  );
  app.delete<{ Params: Params }>('/api/links/:id', (req) => svc.links.delete(req.params.id));
  const federation = registerFederation(app, repo, svc, {
    instanceName: options.federation?.instanceName ?? options.mcp?.name ?? 'archlens',
    publicUrl: options.federation?.publicUrl ?? auth.publicUrl,
    fetch: options.federation?.fetch,
    sharingRules: () => access.sharingRules(),
    identity: instanceIdentity(access),
  });
  const git = registerGit(app, svc, options.git ?? DEFAULT_GIT, auth, access, {
    fetch: options.fetch,
    version: options.version,
    warm: options.warmSboms,
    onDrift: options.onDrift
      ? options.onDrift
      : options.atrium?.settings.enabled
        ? driftNotice(options.atrium.settings, {
            fetch: options.atrium.fetch,
            log: (m) => app.log.warn(`[atrium] ${m}`),
          })
        : undefined,
  });
  afterChange = git.landscapeChanged;

  app.get('/api/map', async () => ({
    local: await svc.workspace(),
    remotes: await federation.remotes(),
  }));

  // Infrastructure analysis: what-if failures and single points of failure
  app.post<{ Params: Params }>('/api/landscapes/:id/impact', (req) =>
    svc.analysis.impact(req.params.id, req.body),
  );
  app.get<{ Params: Params }>('/api/landscapes/:id/resilience', (req) =>
    svc.analysis.resilience(req.params.id),
  );

  const atrium = options.atrium?.settings.enabled
    ? registerAtrium(app, svc, {
        ...options.atrium,
        fetch: options.atrium.fetch ?? options.fetch,
        version: options.version,
        sbomOf: git.sbomOf,
        activityOf: git.activityOf,
        backupFailure: options.backupFailure,
      })
    : null;

  // Which services are up, from an uptime monitor through Atrium (uptime.status@1); says why when there is none.
  app.get<{ Params: Params }>(
    '/api/landscapes/:id/uptime',
    async (req): Promise<LandscapeUptime> => {
      const snap = await svc.landscapes.snapshot(req.params.id);
      if (!atrium)
        return {
          available: false,
          reason: 'off',
          message:
            'Connect archlens to Atrium, with Watchkeeper there, to see which services are up',
        };
      const r = await atrium.uptime();
      if (!r.ok) return { available: false, reason: r.reason, message: r.message };
      return uptimeOf(snap, r.answer, 'archlens', r.provider);
    },
  );

  if (options.mcp?.enabled !== false)
    registerMcpRoute(app, svc, {
      ...options.mcp,
      atriumRole: atrium?.mcpRole,
      requireToken: auth.enabled,
      map: async () => ({ local: await svc.workspace(), remotes: await federation.remotes() }),
    });

  return { app, services: svc, live };
}

/** This instance's Ed25519 key pair: created on first use, then kept in the settings. */
function instanceIdentity(access: Access): () => Promise<Identity> {
  let loading: Promise<Identity> | null = null;
  return () =>
    (loading ??= (async () => {
      const stored = (await access.getSetting('instance:identity')) as StoredIdentity | undefined;
      if (stored?.privateKey && stored.publicKey) return loadIdentity(stored);
      const created = newIdentity();
      await access.putSetting('instance:identity', created);
      return loadIdentity(created);
    })().catch((e) => {
      loading = null;
      throw e;
    }));
}

/** The author of changes made by a request: the signed-in person, the agent token, or a guest. */
function authorOf(req: FastifyRequest, signInEnabled: boolean): Author {
  const u = req.user;
  // AI agents (MCP, or the API with the agent token): their edits for one task become one commit.
  if (u?.method === 'token' || req.url.startsWith('/mcp')) return AGENT_AUTHOR;
  // The stand-alone MCP server (stdio) says so; only believed when nobody is signed in.
  if (!u && req.headers['x-archlens-agent'] === '1') return AGENT_AUTHOR;
  if (u) return { key: (u.email ?? u.id).toLowerCase(), name: u.name };
  if (signInEnabled) return { key: '', name: '' };
  // Sign-in off: the name the person picked in this browser (unverified, a label only).
  let name = '';
  try {
    name = decodeURIComponent(String(req.headers['x-archlens-author'] ?? ''));
  } catch {
    /* ignore a malformed header */
  }
  name = [...name]
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join('')
    .trim()
    .slice(0, 60);
  return { key: '', name };
}
