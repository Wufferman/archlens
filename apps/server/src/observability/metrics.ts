import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createRequire } from 'node:module';
import type * as Prom from 'prom-client';
import type { Registry } from 'prom-client';
import type { Repository } from '@archlens/storage';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { MetricsConfig } from './config';

export interface Metrics {
  /** Count committed model changes (services' onChange). */
  changes(count: number): void;
  registry: Registry;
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
  // Loaded only when metrics are on: prom-client (with OpenTelemetry's API) is some 15 MB of memory.
  const { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } = createRequire(
    import.meta.url,
  )('prom-client') as typeof Prom;
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  new Gauge({
    name: 'archlens_info',
    help: 'archlens version and database driver (always 1)',
    labelNames: ['version', 'driver'],
    registers: [registry],
  }).set({ version: deps.version ?? 'unknown', driver: deps.repo.driver }, 1);

  const requests = new Counter({
    name: 'archlens_http_requests_total',
    help: 'HTTP requests by method, route template and status code',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  const duration = new Histogram({
    name: 'archlens_http_request_duration_seconds',
    help: 'HTTP request duration by method and route template (live streams excluded)',
    labelNames: ['method', 'route'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const changes = new Counter({
    name: 'archlens_model_changes_total',
    help: 'Model entities created, changed or removed',
    registers: [registry],
  });
  new Gauge({
    name: 'archlens_live_clients',
    help: 'Open live collaboration streams',
    registers: [registry],
    collect() {
      this.set(deps.liveClients());
    },
  });
  new Gauge({
    name: 'archlens_landscapes',
    help: 'Landscapes in the database',
    registers: [registry],
    async collect() {
      try {
        this.set((await deps.repo.landscapes.list()).length);
      } catch {
        // database_up says why
      }
    },
  });
  new Gauge({
    name: 'archlens_database_up',
    help: 'Whether the database answered a ping during this scrape (1) or not (0)',
    registers: [registry],
    async collect() {
      try {
        await deps.repo.ping();
        this.set(1);
      } catch {
        this.set(0);
      }
    },
  });

  app.addHook('onRequest', (req, _reply, done) => {
    (req as Timed)[STARTED] = process.hrtime.bigint();
    done();
  });
  app.addHook('onResponse', (req, reply, done) => {
    const route = req.routeOptions.url ?? 'unmatched';
    const method = req.method;
    requests.inc({ method, route, status: String(reply.statusCode) });
    const started = (req as Timed)[STARTED];
    if (started !== undefined && route !== '/api/live')
      duration.observe({ method, route }, Number(process.hrtime.bigint() - started) / 1e9);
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
    return registry.metrics();
  });

  return { changes: (n) => changes.inc(n), registry };
}

/** How many entities a change touched. */
export const changeCount = (c: {
  upsert: Record<string, unknown[] | undefined>;
  remove: Record<string, unknown[] | undefined>;
}) =>
  Object.values(c.upsert).reduce((n, v) => n + (v?.length ?? 0), 0) +
  Object.values(c.remove).reduce((n, v) => n + (v?.length ?? 0), 0);
