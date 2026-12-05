import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { connectWithRetry, prepareDatabase, type Repository } from '@archlens/storage/node';
import { buildApp } from '../src/app';
import { loadServerConfig } from '../src/config';
import { loadLogShippingConfig, loadMetricsConfig } from '../src/observability/config';
import { createLogger, LogShipper, scrubUrl } from '../src/observability/logging';
import { metricsAllowed } from '../src/observability/metrics';

const noFile = () => {
  throw new Error('no files');
};
const TOKEN = 'metrics-token-0123456789';
const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;

describe('observability configuration', () => {
  it('is off unless configured', () => {
    const c = loadServerConfig({});
    expect(c.metrics).toBeNull();
    expect(c.logShipping).toEqual({});
  });

  it('accepts a Loki base address, Grafana Cloud credentials and labels', () => {
    const c = loadLogShippingConfig(
      {
        LOKI_URL: 'https://logs-prod.grafana.net/',
        LOKI_USERNAME: '123456',
        LOKI_PASSWORD: 'glc_secret',
        LOKI_LABELS: 'env=prod,team=architecture',
      },
      noFile,
    );
    expect(c.loki).toMatchObject({
      url: 'https://logs-prod.grafana.net/loki/api/v1/push',
      username: '123456',
      labels: { env: 'prod', team: 'architecture' },
    });
  });

  it('reads OpenTelemetry endpoints and headers the standard way', () => {
    const base = loadLogShippingConfig(
      {
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318',
        OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=abc%3D,x-team=arch',
        OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=prod',
      },
      noFile,
    );
    expect(base.otlp).toEqual({
      url: 'http://alloy:4318/v1/logs',
      headers: { 'x-api-key': 'abc=', 'x-team': 'arch' },
      resource: { 'deployment.environment': 'prod', 'service.name': 'archlens' },
    });
    const own = loadLogShippingConfig(
      { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'https://otlp.example.com/custom/logs' },
      noFile,
    );
    expect(own.otlp!.url).toBe('https://otlp.example.com/custom/logs');
  });

  it('refuses unsafe or incomplete settings with a clear message', () => {
    const bad: [Record<string, string>, RegExp][] = [
      [{ LOKI_URL: 'https://user:pw@loki.example.com' }, /must not contain credentials/],
      [{ LOKI_URL: 'ftp://loki' }, /http\(s\) URL/],
      [{ LOKI_URL: 'http://loki:3100', LOKI_USERNAME: 'u' }, /LOKI_PASSWORD/],
      [{ LOKI_URL: 'http://loki:3100', LOKI_LABELS: 'bad-name=x' }, /not a valid label/],
      [
        { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://a', OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' },
        /http\/json/,
      ],
    ];
    for (const [env, msg] of bad) expect(() => loadLogShippingConfig(env, noFile)).toThrow(msg);
    expect(() => loadMetricsConfig({ METRICS_TOKEN: 'short' }, noFile)).toThrow(/16 characters/);
    expect(() => loadMetricsConfig({ METRICS_USERNAME: 'prom' }, noFile)).toThrow(/go together/);
    expect(() =>
      loadMetricsConfig({ METRICS_USERNAME: 'p', METRICS_PASSWORD: 'short' }, noFile),
    ).toThrow(/12 characters/);
  });

  it('reads secrets from files (Docker secrets) without echoing them', () => {
    const files: Record<string, string> = { '/run/secrets/metrics': `${TOKEN}\n` };
    const read = (p: string) => {
      if (!(p in files)) throw new Error('missing');
      return files[p]!;
    };
    expect(loadMetricsConfig({ METRICS_TOKEN_FILE: '/run/secrets/metrics' }, read)).toEqual({
      token: TOKEN,
      username: undefined,
      password: undefined,
    });
    expect(() => loadMetricsConfig({ METRICS_TOKEN_FILE: '/nope' }, read)).toThrow(
      'METRICS_TOKEN_FILE: cannot read /nope',
    );
  });
});

describe('metrics credentials', () => {
  it('accepts the bearer token or the basic auth pair, nothing else', () => {
    const token = { token: TOKEN };
    expect(metricsAllowed(`Bearer ${TOKEN}`, token)).toBe(true);
    expect(metricsAllowed(`bearer ${TOKEN}`, token)).toBe(true);
    expect(metricsAllowed(`Bearer ${TOKEN}x`, token)).toBe(false);
    expect(metricsAllowed(undefined, token)).toBe(false);
    expect(metricsAllowed(basic('prom', TOKEN), token)).toBe(false);
    const pair = { username: 'prom', password: 'a-long-password' };
    expect(metricsAllowed(basic('prom', 'a-long-password'), pair)).toBe(true);
    expect(metricsAllowed(basic('prom', 'wrong-password!'), pair)).toBe(false);
    expect(metricsAllowed(basic('other', 'a-long-password'), pair)).toBe(false);
    expect(metricsAllowed(`Bearer ${TOKEN}`, pair)).toBe(false);
  });
});

describe('GET /metrics', () => {
  let repo: Repository;
  let app: FastifyInstance;
  let plain: FastifyInstance;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'archlens-metrics-'));
    repo = await connectWithRetry({
      driver: 'sqlite',
      sqlitePath: join(dir, 'm.db'),
      autoMigrate: true,
      connectTimeoutMs: 5000,
    });
    await prepareDatabase(repo, { autoMigrate: true, backupDir: dir });
    app = buildApp(repo, { metrics: { token: TOKEN }, version: '9.9.9' }).app;
    plain = buildApp(repo).app;
    await Promise.all([app.ready(), plain.ready()]);
  });
  afterAll(async () => {
    await app.close();
    await plain.close();
    await repo.close();
  });

  it('does not exist unless credentials are configured', async () => {
    expect((await plain.inject({ url: '/metrics' })).statusCode).toBe(404);
  });

  it('is locked: no credentials or wrong credentials get nothing', async () => {
    const none = await app.inject({ url: '/metrics' });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toBe('Bearer');
    expect(none.body).not.toContain('archlens_');
    const wrong = await app.inject({ url: '/metrics', headers: { authorization: 'Bearer nope' } });
    expect(wrong.statusCode).toBe(401);
  });

  it('reports requests by route template, the database and the version', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/landscapes',
      payload: { name: 'Metrics test' },
    });
    const id = created.json().data.landscape.id as string;
    expect(id).toBeTruthy();
    await app.inject({ url: `/api/landscapes/${id}` });
    await app.inject({ url: '/api/landscapes/does-not-exist' });
    const r = await app.inject({ url: '/metrics', headers: { authorization: `Bearer ${TOKEN}` } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/plain');
    const text = r.body;
    expect(text).toContain('archlens_info{version="9.9.9",driver="sqlite"} 1');
    expect(text).toMatch(
      /archlens_http_requests_total\{method="GET",route="\/api\/landscapes\/:id",status="200"\} 1/,
    );
    expect(text).toMatch(/route="\/api\/landscapes\/:id",status="404"\} 1/);
    expect(text).toContain('archlens_database_up 1');
    expect(text).toMatch(/archlens_landscapes [1-9]/);
    expect(text).toMatch(/archlens_model_changes_total [1-9]/);
    expect(text).toContain('archlens_live_clients 0');
    expect(text).toContain('process_resident_memory_bytes');
    // Ids and names never become labels.
    expect(text).not.toContain(id);
    expect(text).not.toContain('Metrics test');
  });
});

describe('log shipping', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed JSON under test
  type Json = any;
  type Sent = { url: string; headers: Record<string, string>; body: Json };
  const fakeFetch = (sent: Sent[], status = 204) =>
    (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(init.body as string),
      });
      return new Response(null, { status });
    }) as unknown as typeof fetch;

  it('sends JSON lines to Loki, one stream per level, with secrets redacted', async () => {
    const sent: Sent[] = [];
    const out: string[] = [];
    const logging = createLogger(
      'info',
      {
        loki: {
          url: 'http://loki:3100/loki/api/v1/push',
          username: '42',
          password: 'cloud-token',
          tenant: 'team-a',
          labels: { env: 'test' },
        },
      },
      { fetch: fakeFetch(sent), stdout: { write: (s) => void out.push(s) }, intervalMs: 60_000 },
    );
    logging.logger.info({ req: { url: '/api/auth/callback?code=abc123&state=xyz' } }, 'signed in');
    logging.logger.warn({ user: { password: 'hunter2' }, auth: { token: 'tok' } }, 'careful');
    logging.logger.debug('not at this level');
    await logging.close();
    expect(sent).toHaveLength(1);
    const [req] = sent;
    expect(req!.url).toBe('http://loki:3100/loki/api/v1/push');
    expect(req!.headers.authorization).toBe(basic('42', 'cloud-token'));
    expect(req!.headers['x-scope-orgid']).toBe('team-a');
    const streams = req!.body.streams as { stream: Record<string, string>; values: string[][] }[];
    expect(streams.map((s) => s.stream)).toEqual([
      { service_name: 'archlens', env: 'test', level: 'info' },
      { service_name: 'archlens', env: 'test', level: 'warn' },
    ]);
    const everything = JSON.stringify(sent) + out.join('');
    for (const secret of ['abc123', 'xyz', 'hunter2', '"tok"'])
      expect(everything).not.toContain(secret);
    expect(everything).toContain('[Redacted]');
    expect(streams[0]!.values[0]![0]).toMatch(/^\d{19}$/); // nanoseconds
    expect(out.join('')).toContain('"msg":"signed in"'); // stdout keeps getting every line
  });

  it('sends OpenTelemetry log records with severity and flattened attributes', async () => {
    const sent: Sent[] = [];
    const logging = createLogger(
      'info',
      {
        otlp: {
          url: 'http://alloy:4318/v1/logs',
          headers: { 'x-api-key': 'k' },
          resource: { 'service.name': 'archlens' },
        },
      },
      { fetch: fakeFetch(sent), stdout: { write() {} }, intervalMs: 60_000 },
    );
    logging.logger.error({ res: { statusCode: 500 }, responseTime: 1.5 }, 'boom');
    await logging.close();
    const rl = sent[0]!.body.resourceLogs[0];
    expect(sent[0]!.headers['x-api-key']).toBe('k');
    expect(rl.resource.attributes).toEqual([
      { key: 'service.name', value: { stringValue: 'archlens' } },
    ]);
    const rec = rl.scopeLogs[0].logRecords[0];
    expect(rec).toMatchObject({
      severityNumber: 17,
      severityText: 'ERROR',
      body: { stringValue: 'boom' },
    });
    expect(rec.attributes).toEqual(
      expect.arrayContaining([
        { key: 'res.statusCode', value: { intValue: '500' } },
        { key: 'responseTime', value: { doubleValue: 1.5 } },
      ]),
    );
  });

  it('never blocks or throws when the service is down: retries, then drops with one warning', async () => {
    const warnings: string[] = [];
    let calls = 0;
    const shipper = new LogShipper(
      {
        name: 'Loki at loki:3100',
        send: async () => {
          calls++;
          throw new Error('HTTP 503');
        },
      },
      { warn: (m) => void warnings.push(m), intervalMs: 60_000, maxBuffer: 3 },
    );
    for (let i = 0; i < 5; i++) shipper.write(`{"level":30,"time":1,"msg":"line ${i}"}\n`);
    await shipper.close(10_000);
    expect(calls).toBe(3); // first try and two retries
    expect(warnings).toEqual(['cannot ship logs to Loki at loki:3100: HTTP 503']);
  });

  it('scrubs secret query parameters from URLs', () => {
    expect(scrubUrl('/api/auth/callback/github?code=s3cret&state=abc&x=1')).toBe(
      '/api/auth/callback/github?code=[Redacted]&state=[Redacted]&x=1',
    );
    expect(scrubUrl('/mcp?landscape=Webshop')).toBe('/mcp?landscape=Webshop');
  });
});
