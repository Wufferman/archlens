import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  ConfigError,
  loadDatabaseConfig,
  type DatabaseConfig,
  type ServerDriver,
} from '@archlens/storage/node';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const ServerEnv = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SEED_DEMO: bool.default('true'),
  DB_BACKUP_DIR: z.string().optional(),
  BODY_LIMIT_MB: z.coerce.number().positive().default(20),
});

export interface ServerConfig {
  port: number;
  host: string;
  logLevel: string;
  seedDemo: boolean;
  bodyLimit: number;
  backupDir: string;
  db: DatabaseConfig & { auto?: { driver: ServerDriver; url: string }[] };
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
  const db = loadDatabaseConfig(env, { readFile: (p) => readFileSync(p, 'utf8') });
  const backupDir =
    parsed.data.DB_BACKUP_DIR ??
    (db.driver === 'sqlite' && db.sqlitePath && db.sqlitePath !== ':memory:'
      ? join(dirname(db.sqlitePath), 'backups')
      : '/data/backups');
  return {
    port: parsed.data.PORT,
    host: parsed.data.HOST,
    logLevel: parsed.data.LOG_LEVEL,
    seedDemo: parsed.data.SEED_DEMO,
    bodyLimit: parsed.data.BODY_LIMIT_MB * 1024 * 1024,
    backupDir,
    db,
  };
}
