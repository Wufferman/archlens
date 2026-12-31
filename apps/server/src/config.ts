import { readFileSync } from 'node:fs';
import { atriumSettings, type AtriumSettings } from '@atrium/sdk';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  ConfigError,
  loadDatabaseConfig,
  type DatabaseConfig,
  type ServerDriver,
} from '@archlens/storage/node';
import { loadAuthConfig, type AuthConfig } from './auth/config';
import { loadGitConfig, type GitConfig } from './git/config';
import { backupSettings, type BackupSettings } from './backup';
import {
  loadLogShippingConfig,
  loadMetricsConfig,
  type LogShippingConfig,
  type MetricsConfig,
} from './observability/config';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const ServerEnv = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SEED_DEMO: bool.default(true),
  DB_BACKUP_DIR: z.string().optional(),
  BODY_LIMIT_MB: z.coerce.number().positive().default(20),
  TRUST_PROXY: z.string().optional(),
  MCP_ENABLED: bool.default(true),
  MCP_TOKEN: z.string().min(16, 'MCP_TOKEN must be at least 16 characters').optional(),
  BRAND_NAME: z.string().max(60).optional(),
  /** The name other archlens instances see when connected to this one. */
  INSTANCE_NAME: z.string().trim().min(1).max(100).optional(),
  /** Where people and connected instances reach this server (also used by sign-in). */
  PUBLIC_URL: z
    .string()
    .url('PUBLIC_URL must be a URL')
    .refine((u) => /^https?:\/\//.test(u), 'PUBLIC_URL must use http or https')
    .transform((u) => u.replace(/\/+$/, ''))
    .optional(),
});

export interface ServerConfig {
  port: number;
  host: string;
  logLevel: string;
  seedDemo: boolean;
  bodyLimit: number;
  backupDir: string;
  /** Nightly backups (DB_BACKUP_HOUR, DB_BACKUP_KEEP), to the same folder. */
  backups: BackupSettings;
  /** MCP endpoint at /mcp (Streamable HTTP); token optional (Bearer). */
  mcp: { enabled: boolean; token?: string; name?: string };
  db: DatabaseConfig & { auto?: { driver: ServerDriver; url: string }[] };
  auth: AuthConfig;
  /** Proxies believed about who is calling (TRUST_PROXY); see trustProxy. */
  trustProxy: boolean | string;
  /** Name shown to connected archlens instances. */
  instanceName: string;
  /** PUBLIC_URL, whether or not sign-in is on (connected instances call us there). */
  publicUrl?: string;
  /** GitHub and Gitea: reading code, connected accounts, webhooks. */
  git: GitConfig;
  /** Ship logs to Grafana Loki and/or an OpenTelemetry endpoint (besides stdout). */
  logShipping: LogShippingConfig;
  /** Prometheus metrics at /metrics, only with credentials (null: no endpoint). */
  metrics: MetricsConfig | null;
  /** Atrium, the parent application (ATRIUM_URL, ATRIUM_CONNECT_TOKEN, optionally ATRIUM_CLIENT_SECRET); off when unset. */
  atrium: AtriumSettings;
}

/**
 * Which proxies to believe about who is calling (TRUST_PROXY), for Fastify's `trustProxy`. By default those on a
 * private network: the client is then the last address in X-Forwarded-For that is not one of them. A caller from
 * the internet cannot forge that, because the proxy adds their real address after whatever they wrote themselves.
 * "true" believes the caller's own first entry, so it is only for a proxy that replaces the header.
 */
export function trustProxy(value: string | undefined): boolean | string {
  const v = value?.trim();
  if (!v) return 'loopback, linklocal, uniquelocal';
  if (v === 'true' || v === 'false') return v === 'true';
  // Fastify ignores a number of hops, and would then see every client as the proxy.
  if (/^\d+$/.test(v))
    throw new ConfigError(
      "TRUST_PROXY must be true, false or the proxies' addresses (10.0.0.0/8), not a number",
    );
  return v;
}

/** Load and validate all configuration (env vars, optionally from .env). Throws ConfigError. */
export function loadServerConfig(env: Record<string, string | undefined>): ServerConfig {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const parsed = ServerEnv.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  const readFile = (p: string) => readFileSync(p, 'utf8');
  const db = loadDatabaseConfig(env, { readFile });
  const auth = loadAuthConfig(cleaned, readFile);
  let atrium: AtriumSettings;
  try {
    atrium = atriumSettings(cleaned);
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
  if (atrium.enabled && !parsed.data.PUBLIC_URL)
    throw new ConfigError(
      'ATRIUM_URL needs PUBLIC_URL as well: the URL people reach archlens at, e.g. https://archlens.example.com',
    );
  const backupDir =
    parsed.data.DB_BACKUP_DIR ??
    (db.driver === 'sqlite' && db.sqlitePath && db.sqlitePath !== ':memory:'
      ? join(dirname(db.sqlitePath), 'backups')
      : '/data/backups');
  let backups: BackupSettings;
  try {
    backups = backupSettings(cleaned, 'DB_', backupDir);
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
  return {
    port: parsed.data.PORT,
    host: parsed.data.HOST,
    logLevel: parsed.data.LOG_LEVEL,
    seedDemo: parsed.data.SEED_DEMO,
    bodyLimit: parsed.data.BODY_LIMIT_MB * 1024 * 1024,
    trustProxy: trustProxy(parsed.data.TRUST_PROXY),
    backupDir,
    backups,
    mcp: {
      enabled: parsed.data.MCP_ENABLED,
      token: parsed.data.MCP_TOKEN,
      name: parsed.data.BRAND_NAME,
    },
    db,
    auth,
    instanceName: parsed.data.INSTANCE_NAME ?? parsed.data.BRAND_NAME ?? 'archlens',
    publicUrl: parsed.data.PUBLIC_URL,
    git: loadGitConfig(cleaned, { signInEnabled: auth.enabled }),
    logShipping: loadLogShippingConfig(cleaned, readFile),
    metrics: loadMetricsConfig(cleaned, readFile),
    atrium,
  };
}
