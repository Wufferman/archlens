import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Repository } from '@archlens/storage';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { MetricsConfig } from './config';
import { processMetrics, Registry } from './prometheus';

export interface Metrics {
  /** Count committed model changes (services' onChange). */
  changes(count: number): void;
}

const STARTED = Symbol('archlensStarted');
type Timed = FastifyRequest & { [STARTED]?: bigint };

/** Constant-time comparison that doesn't reveal the expected length either. */
const sha = (s: string) => createHash('sha256').update(s).digest();
const safeEqual = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

/** Does the request carry the metrics credentials (Bearer token or Basic auth)? */
export function metricsAllowed(header: string | undefined, cfg: MetricsConfig): boolean {
  if (!header) return false;
  const [scheme, value = ''] = header.split(' ', 2);
  if (cfg.token && scheme?.toLowerCase() === 'bearer') return safeEqual(value.trim(), cfg.token);
  if (cfg.username && cfg.password && scheme?.toLowerCase() === 'basic') {
    const decoded = Buffer.from(value.trim(), 'base64').toString('utf8');
    const at = decoded.indexOf(':');
    if (at < 0) return false;
    // Both compared, always, so the time taken says nothing about which part was wrong.
    const userOk = safeEqual(decoded.slice(0, at), cfg.username);
    const passOk = safeEqual(decoded.slice(at + 1), cfg.password);
    return userOk && passOk;
  }
  return false;
}

/**
 * Prometheus metrics at GET /metrics, for scrapers with the configured credentials only. Request
 * counts and latencies are labelled by route template (`/api/objects/:id`), never by raw URL, so
 * the number of series stays small and no ids or names end up in the metrics.
 */
export function registerMetrics(
  app: FastifyInstance,
  cfg: MetricsConfig,
  deps: { repo: Repository; liveClients: () => number; version?: string },
): Metrics {
  const registry = new Registry();
  const stop = processMetrics(registry);
  app.addHook('onClose', async () => stop());

  registry
    .gauge('archlens_info', 'archlens version and database driver (always 1)')
    .set(1, { version: deps.version ?? 'unknown', driver: deps.repo.driver });
  const requests = registry.counter(
    'archlens_http_requests_total',
    'HTTP requests by method, route template and status code',
  );
  const duration = registry.histogram(
    'archlens_http_request_duration_seconds',
    'HTTP request duration by method and route template (live streams excluded)',
    [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  );
  const changes = registry.counter(
    'archlens_model_changes_total',
    'Model entities created, changed or removed',
  );
  registry.gauge('archlens_live_clients', 'Open live collaboration streams', (m) =>
    m.set(deps.liveClients()),
  );
  registry.gauge('archlens_landscapes', 'Landscapes in the database', async (m) => {
    try {
      m.set((await deps.repo.landscapes.list()).length);
    } catch {
      // database_up says why
    }
  });
  registry.gauge(
    'archlens_database_up',
    'Whether the database answered a ping during this scrape (1) or not (0)',
    (m) =>
      deps.repo.ping().then(
        () => m.set(1),
        () => m.set(0),
      ),
  );

  app.addHook('onRequest', (req, _reply, done) => {
    (req as Timed)[STARTED] = process.hrtime.bigint();
    done();
  });
  app.addHook('onResponse', (req, reply, done) => {
    const route = req.routeOptions.url ?? 'unmatched';
    const method = req.method;
    requests.add(1, { method, route, status: String(reply.statusCode) });
    const started = (req as Timed)[STARTED];
    if (started !== undefined && route !== '/api/live')
      duration.observe(Number(process.hrtime.bigint() - started) / 1e9, { method, route });
    done();
  });

  const deny = (reply: FastifyReply) =>
    reply
      .status(401)
      .header('www-authenticate', cfg.username ? 'Basic realm="archlens metrics"' : 'Bearer')
      .send({ error: 'UNAUTHORIZED', message: 'Metrics require credentials' });
  app.get('/metrics', async (req, reply) => {
    if (!metricsAllowed(req.headers.authorization, cfg)) return deny(reply);
    reply.header('content-type', registry.contentType).header('cache-control', 'no-store');
    return registry.text();
  });

  return { changes: (n) => changes.add(n) };
}

/** How many entities a change touched. */
export const changeCount = (c: {
  upsert: Record<string, unknown[] | undefined>;
  remove: Record<string, unknown[] | undefined>;
}) =>
  Object.values(c.upsert).reduce((n, v) => n + (v?.length ?? 0), 0) +
  Object.values(c.remove).reduce((n, v) => n + (v?.length ?? 0), 0);
