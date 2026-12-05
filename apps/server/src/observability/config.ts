import { ConfigError } from '@archlens/storage/node';

/** Where logs are shipped, besides stdout (which always gets them). */
export interface LogShippingConfig {
  /** Grafana Loki (self-hosted or Grafana Cloud), or anything with Loki's push API. */
  loki?: {
    /** Push endpoint, e.g. http://loki:3100/loki/api/v1/push. */
    url: string;
    /** Sent as Basic auth (Grafana Cloud: the user id and an access policy token). */
    username?: string;
    password?: string;
    /** Sent as Bearer auth (when no username is set). */
    token?: string;
    /** X-Scope-OrgID, for multi-tenant Loki. */
    tenant?: string;
    /** Extra labels on every stream, e.g. { env: "prod" }. */
    labels: Record<string, string>;
  };
  /** Any OpenTelemetry (OTLP/HTTP JSON) logs endpoint: Grafana Alloy, Datadog, New Relic, … */
  otlp?: {
    /** Full logs endpoint, e.g. http://alloy:4318/v1/logs. */
    url: string;
    headers: Record<string, string>;
    /** Resource attributes (service.name and OTEL_RESOURCE_ATTRIBUTES). */
    resource: Record<string, string>;
  };
}

/** Who may read /metrics. Unset: the endpoint does not exist. */
export interface MetricsConfig {
  token?: string;
  username?: string;
  password?: string;
}

type Env = Record<string, string | undefined>;

/** `KEY` or the contents of the file named by `KEY_FILE` (Docker secrets). */
function secret(env: Env, key: string, readFile: (p: string) => string): string | undefined {
  const file = env[`${key}_FILE`];
  if (file) {
    try {
      return readFile(file).trim() || undefined;
    } catch {
      // Never echo the contents; the path is not secret.
      throw new ConfigError(`${key}_FILE: cannot read ${file}`);
    }
  }
  return env[key] || undefined;
}

function url(value: string, name: string): string {
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
    if (u.username || u.password)
      throw new ConfigError(`${name} must not contain credentials: use the separate settings`);
    return u.toString().replace(/\/+$/, '');
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    throw new ConfigError(`${name} must be an http(s) URL`);
  }
}

/** "a=1,b=two" (values may be URL-encoded, as OpenTelemetry's env vars specify). */
export function parsePairs(value: string | undefined, name: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (value ?? '').split(',')) {
    if (!part.trim()) continue;
    const at = part.indexOf('=');
    if (at < 1) throw new ConfigError(`${name}: expected key=value pairs separated by commas`);
    try {
      out[decodeURIComponent(part.slice(0, at).trim())] = decodeURIComponent(
        part.slice(at + 1).trim(),
      );
    } catch {
      throw new ConfigError(`${name}: invalid URL encoding`);
    }
  }
  return out;
}

const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function loadLogShippingConfig(
  env: Env,
  readFile: (p: string) => string,
): LogShippingConfig {
  const out: LogShippingConfig = {};
  if (env.LOKI_URL) {
    let push = url(env.LOKI_URL, 'LOKI_URL');
    // The base address is enough: http://loki:3100 → …/loki/api/v1/push.
    if (!/\/loki\/api\/v1\/push$/.test(push)) push = `${push}/loki/api/v1/push`;
    const labels = parsePairs(env.LOKI_LABELS, 'LOKI_LABELS');
    for (const k of Object.keys(labels))
      if (!LABEL.test(k)) throw new ConfigError(`LOKI_LABELS: "${k}" is not a valid label name`);
    const username = env.LOKI_USERNAME || undefined;
    const password = secret(env, 'LOKI_PASSWORD', readFile);
    if (username && !password)
      throw new ConfigError('LOKI_USERNAME is set: also set LOKI_PASSWORD (or LOKI_PASSWORD_FILE)');
    out.loki = {
      url: push,
      username,
      password,
      token: secret(env, 'LOKI_TOKEN', readFile),
      tenant: env.LOKI_TENANT || undefined,
      labels,
    };
  }
  const logsEndpoint = env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (logsEndpoint || base) {
    const protocol = env.OTEL_EXPORTER_OTLP_LOGS_PROTOCOL ?? env.OTEL_EXPORTER_OTLP_PROTOCOL;
    if (protocol && protocol !== 'http/json')
      throw new ConfigError(
        `OTEL_EXPORTER_OTLP_PROTOCOL=${protocol} is not supported: archlens sends http/json`,
      );
    out.otlp = {
      // As the OpenTelemetry spec says: the signal endpoint is used as is, the base gets /v1/logs.
      url: logsEndpoint
        ? url(logsEndpoint, 'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT')
        : `${url(base!, 'OTEL_EXPORTER_OTLP_ENDPOINT')}/v1/logs`,
      headers: {
        ...parsePairs(
          secret(env, 'OTEL_EXPORTER_OTLP_HEADERS', readFile),
          'OTEL_EXPORTER_OTLP_HEADERS',
        ),
        ...parsePairs(
          secret(env, 'OTEL_EXPORTER_OTLP_LOGS_HEADERS', readFile),
          'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
        ),
      },
      resource: {
        ...parsePairs(env.OTEL_RESOURCE_ATTRIBUTES, 'OTEL_RESOURCE_ATTRIBUTES'),
        'service.name': env.OTEL_SERVICE_NAME || 'archlens',
      },
    };
  }
  return out;
}

export function loadMetricsConfig(env: Env, readFile: (p: string) => string): MetricsConfig | null {
  const token = secret(env, 'METRICS_TOKEN', readFile);
  const username = env.METRICS_USERNAME || undefined;
  const password = secret(env, 'METRICS_PASSWORD', readFile);
  if (!token && !username && !password) return null;
  if (token && token.length < 16)
    throw new ConfigError('METRICS_TOKEN must be at least 16 characters');
  if (!!username !== !!password)
    throw new ConfigError('METRICS_USERNAME and METRICS_PASSWORD go together: set both');
  if (password && password.length < 12)
    throw new ConfigError('METRICS_PASSWORD must be at least 12 characters');
  return { token, username, password };
}
