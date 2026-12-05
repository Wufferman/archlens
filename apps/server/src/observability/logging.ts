import pino, { type Logger } from 'pino';
import type { LogShippingConfig } from './config';

/** One JSON log line as pino writes it. */
type Line = { level: number; time: number; msg?: string; [key: string]: unknown };

/**
 * Fields that may carry secrets never leave the process: pino replaces them before the line
 * is written to stdout or shipped anywhere.
 */
export const REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.secret',
  '*.clientSecret',
  '*.accessToken',
  '*.refreshToken',
  '*.apiKey',
];

/** Query parameters whose values are secrets (OAuth codes, tokens); the URL keeps the name. */
const SECRET_QUERY = /([?&](?:code|state|token|access_token|id_token|key|password)=)[^&#]*/gi;
export const scrubUrl = (u: string) => u.replace(SECRET_QUERY, '$1[Redacted]');

export const LEVELS: Record<number, string> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

/** Sends batches somewhere. Throws on failure (the shipper retries, then drops the batch). */
export interface Sink {
  name: string;
  send(lines: Line[]): Promise<void>;
}

export interface ShipperOptions {
  fetch?: typeof fetch;
  /** Send when this many lines are waiting… */
  batchSize?: number;
  /** …or this often (ms). */
  intervalMs?: number;
  /** Lines kept while the service is unreachable; older ones are dropped first. */
  maxBuffer?: number;
  /** Problems are reported here (never through the logger itself: no loops). */
  warn?: (msg: string) => void;
}

/**
 * A pino destination that batches lines and ships them in the background. Logging never waits
 * for the network and never fails: if the service is down, lines are kept up to `maxBuffer`,
 * retried, and then dropped (with a warning on stderr, at most once a minute).
 */
export class LogShipper {
  private buffer: Line[] = [];
  private sending: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval>;
  private dropped = 0;
  private lastWarn = 0;
  private readonly batchSize: number;
  private readonly maxBuffer: number;
  private readonly warnFn: (msg: string) => void;

  constructor(
    private readonly sink: Sink,
    options: ShipperOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 500;
    this.maxBuffer = options.maxBuffer ?? 10_000;
    this.warnFn = options.warn ?? ((m) => process.stderr.write(`[archlens] ${m}\n`));
    this.timer = setInterval(() => void this.flush(), options.intervalMs ?? 2000);
    this.timer.unref?.();
  }

  /** pino calls this with one serialized line (it already went through redaction). */
  write(chunk: string) {
    for (const raw of chunk.split('\n')) {
      if (!raw) continue;
      try {
        this.buffer.push(JSON.parse(raw) as Line);
      } catch {
        this.buffer.push({ level: 30, time: Date.now(), msg: raw });
      }
    }
    if (this.buffer.length > this.maxBuffer) {
      this.dropped += this.buffer.length - this.maxBuffer;
      this.buffer.splice(0, this.buffer.length - this.maxBuffer);
    }
    if (this.buffer.length >= this.batchSize) void this.flush();
  }

  /** Send what is waiting (one request at a time). */
  flush(): Promise<void> {
    if (this.sending) return this.sending;
    if (!this.buffer.length) return Promise.resolve();
    const batch = this.buffer.splice(0, this.batchSize);
    this.sending = this.sendWithRetry(batch).finally(() => {
      this.sending = null;
      if (this.buffer.length >= this.batchSize) void this.flush();
    });
    return this.sending;
  }

  private async sendWithRetry(batch: Line[]) {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.sink.send(batch);
        if (this.dropped) {
          this.warn(`log shipping to ${this.sink.name} recovered (${this.dropped} lines dropped)`);
          this.dropped = 0;
        }
        return;
      } catch (e) {
        if (attempt >= 2) {
          this.dropped += batch.length;
          this.warn(`cannot ship logs to ${this.sink.name}: ${(e as Error).message}`);
          return;
        }
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt).unref?.());
      }
    }
  }

  private warn(msg: string) {
    const now = Date.now();
    if (now - this.lastWarn < 60_000) return;
    this.lastWarn = now;
    this.warnFn(msg);
  }

  /** Stop the timer and send everything left (on shutdown), giving up after `timeoutMs`. */
  async close(timeoutMs = 5000) {
    clearInterval(this.timer);
    const drain = (async () => {
      while (this.buffer.length || this.sending) await this.flush();
    })();
    await Promise.race([drain, new Promise((r) => setTimeout(r, timeoutMs).unref?.())]);
  }
}

async function post(
  doFetch: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: string,
) {
  const res = await doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  // Only the status: a response body could echo what we sent.
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return 'the log service';
  }
};

/** Grafana Loki push API (JSON): one stream per level, the whole line as the log message. */
export function lokiSink(cfg: NonNullable<LogShippingConfig['loki']>, doFetch = fetch): Sink {
  const headers: Record<string, string> = {};
  if (cfg.username)
    headers.authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64')}`;
  else if (cfg.token) headers.authorization = `Bearer ${cfg.token}`;
  if (cfg.tenant) headers['x-scope-orgid'] = cfg.tenant;
  return {
    name: `Loki at ${host(cfg.url)}`,
    async send(lines) {
      const streams = new Map<string, [string, string][]>();
      for (const l of lines) {
        const level = LEVELS[l.level] ?? 'info';
        const values = streams.get(level) ?? [];
        // Nanoseconds as a string; the line stays JSON so Grafana's `| json` can parse it.
        values.push([`${l.time}000000`, JSON.stringify(l)]);
        streams.set(level, values);
      }
      const body = {
        streams: [...streams].map(([level, values]) => ({
          stream: { service_name: 'archlens', ...cfg.labels, level },
          values,
        })),
      };
      await post(doFetch, cfg.url, headers, JSON.stringify(body));
    },
  };
}

const SEVERITY: Record<number, number> = { 10: 1, 20: 5, 30: 9, 40: 13, 50: 17, 60: 21 };

type AnyValue =
  { stringValue: string } | { boolValue: boolean } | { intValue: string } | { doubleValue: number };
const anyValue = (v: unknown): AnyValue =>
  typeof v === 'boolean'
    ? { boolValue: v }
    : typeof v === 'number'
      ? Number.isInteger(v)
        ? { intValue: String(v) }
        : { doubleValue: v }
      : { stringValue: typeof v === 'string' ? v : JSON.stringify(v) };

/** Flatten nested fields to dotted attribute names (req.method, res.statusCode, err.message). */
function attributes(line: Line) {
  const out: { key: string; value: AnyValue }[] = [];
  const walk = (prefix: string, v: unknown, depth: number) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 3) {
      for (const [k, x] of Object.entries(v)) walk(prefix ? `${prefix}.${k}` : k, x, depth + 1);
    } else if (v !== undefined && v !== null) out.push({ key: prefix, value: anyValue(v) });
  };
  const { level: _l, time: _t, msg: _m, pid: _p, hostname: _h, ...rest } = line;
  walk('', rest, 0);
  return out;
}

/** OpenTelemetry logs over OTLP/HTTP with JSON encoding. */
export function otlpSink(cfg: NonNullable<LogShippingConfig['otlp']>, doFetch = fetch): Sink {
  const resource = {
    attributes: Object.entries(cfg.resource).map(([key, v]) => ({ key, value: anyValue(v) })),
  };
  return {
    name: `OpenTelemetry endpoint at ${host(cfg.url)}`,
    async send(lines) {
      const body = {
        resourceLogs: [
          {
            resource,
            scopeLogs: [
              {
                scope: { name: 'archlens' },
                logRecords: lines.map((l) => ({
                  timeUnixNano: `${l.time}000000`,
                  severityNumber: SEVERITY[l.level] ?? 9,
                  severityText: (LEVELS[l.level] ?? 'info').toUpperCase(),
                  body: { stringValue: l.msg ?? '' },
                  attributes: attributes(l),
                })),
              },
            ],
          },
        ],
      };
      await post(doFetch, cfg.url, cfg.headers, JSON.stringify(body));
    },
  };
}

export interface AppLogger {
  logger: Logger;
  /** Where logs are being shipped (for the startup message). */
  targets: string[];
  /** Send what is still buffered (call on shutdown). */
  close(): Promise<void>;
}

/**
 * The server's logger: JSON lines on stdout, as before, plus every configured log service.
 * Secrets are redacted before a line goes anywhere.
 */
export function createLogger(
  level: string,
  shipping: LogShippingConfig,
  options: ShipperOptions & { stdout?: { write(s: string): void } } = {},
): AppLogger {
  const sinks: Sink[] = [];
  if (shipping.loki) sinks.push(lokiSink(shipping.loki, options.fetch));
  if (shipping.otlp) sinks.push(otlpSink(shipping.otlp, options.fetch));
  const shippers = sinks.map((s) => new LogShipper(s, options));
  const streams: pino.StreamEntry[] = [
    { level: 'trace', stream: options.stdout ?? pino.destination({ dest: 1, sync: false }) },
    ...shippers.map((s) => ({ level: 'trace' as const, stream: s })),
  ];
  const logger = pino(
    {
      level,
      redact: { paths: REDACT, censor: '[Redacted]' },
      serializers: {
        req: (req: {
          method?: string;
          url?: string;
          hostname?: string;
          ip?: string;
          id?: string;
        }) => ({
          method: req.method,
          url: req.url ? scrubUrl(req.url) : req.url,
          host: req.hostname,
          remoteAddress: req.ip,
        }),
        err: pino.stdSerializers.err,
      },
    },
    pino.multistream(streams),
  );
  return {
    logger,
    targets: sinks.map((s) => s.name),
    close: async () => {
      await Promise.all(shippers.map((s) => s.close()));
    },
  };
}
