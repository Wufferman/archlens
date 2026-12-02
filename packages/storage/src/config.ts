import { z } from 'zod';
import type { DriverName } from './types';

export const SERVER_DRIVERS = ['sqlite', 'postgres', 'mysql', 'mariadb', 'mongodb'] as const;
export type ServerDriver = (typeof SERVER_DRIVERS)[number];

export interface DatabaseConfig {
  driver: ServerDriver;
  /** Connection URL for network databases (contains credentials — never log it). */
  url?: string;
  sqlitePath?: string;
  autoMigrate: boolean;
  connectTimeoutMs: number;
}

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const EnvSchema = z.object({
  DB_DRIVER: z.enum([...SERVER_DRIVERS, 'auto']).optional(),
  DATABASE_URL: z.string().optional(),
  DB_HOST: z.string().optional(),
  DB_PORT: z.coerce.number().int().positive().optional(),
  DB_NAME: z.string().optional(),
  DB_USER: z.string().optional(),
  DB_PASSWORD: z.string().optional(),
  DB_PASSWORD_FILE: z.string().optional(),
  DB_SQLITE_PATH: z.string().default('/data/archlens.db'),
  DB_AUTO_MIGRATE: bool.default('true'),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  DB_AUTO_CANDIDATES: z.string().optional(),
});

const SCHEMES: Record<string, ServerDriver> = {
  postgres: 'postgres',
  postgresql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  mongodb: 'mongodb',
  'mongodb+srv': 'mongodb',
  sqlite: 'sqlite',
  file: 'sqlite',
};

const DEFAULT_PORTS: Record<ServerDriver, number> = {
  sqlite: 0,
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  mongodb: 27017,
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function driverFromUrl(url: string): ServerDriver {
  const scheme = url.split(':')[0]!.toLowerCase();
  const driver = SCHEMES[scheme];
  if (!driver) {
    throw new ConfigError(
      `Cannot infer DB_DRIVER from DATABASE_URL scheme "${scheme}:". Use postgres://, mysql://, mariadb://, mongodb:// or set DB_DRIVER.`,
    );
  }
  return driver;
}

export interface ConfigDeps {
  readFile?: (path: string) => string;
}

/** Parse `DB_AUTO_CANDIDATES` ("driver=url,driver=url"). */
export function parseAutoCandidates(
  value: string | undefined,
): { driver: ServerDriver; url: string }[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const eq = entry.indexOf('=');
      if (eq < 0)
        throw new ConfigError(`Invalid DB_AUTO_CANDIDATES entry "${entry.split(':')[0]}"`);
      const driver = entry.slice(0, eq).trim() as ServerDriver;
      if (!SERVER_DRIVERS.includes(driver))
        throw new ConfigError(`Unknown driver "${driver}" in DB_AUTO_CANDIDATES`);
      return { driver, url: entry.slice(eq + 1).trim() };
    });
}

/**
 * Resolve database configuration from environment variables. `DB_DRIVER=auto` is resolved later
 * (it needs DNS) by `resolveAutoDriver`; here it is returned as `auto` via the `auto` field.
 */
export function loadDatabaseConfig(
  env: Record<string, string | undefined>,
  deps: ConfigDeps = {},
): DatabaseConfig & { auto?: { driver: ServerDriver; url: string }[] } {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([k, v]) =>
      k.startsWith('DB_') || k === 'DATABASE_URL' ? v !== '' : false,
    ),
  );
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid database configuration: ${msg}`);
  }
  const e = parsed.data;
  const base = {
    sqlitePath: e.DB_SQLITE_PATH,
    autoMigrate: e.DB_AUTO_MIGRATE,
    connectTimeoutMs: e.DB_CONNECT_TIMEOUT_MS,
  };

  if (e.DB_DRIVER === 'auto') {
    if (e.DATABASE_URL)
      return { ...base, driver: driverFromUrl(e.DATABASE_URL), url: e.DATABASE_URL };
    return { ...base, driver: 'sqlite', auto: parseAutoCandidates(e.DB_AUTO_CANDIDATES) };
  }

  let driver: ServerDriver;
  if (e.DB_DRIVER) driver = e.DB_DRIVER;
  else if (e.DATABASE_URL) driver = driverFromUrl(e.DATABASE_URL);
  else if (e.DB_HOST) {
    throw new ConfigError(
      'DB_HOST is set but DB_DRIVER is not; set DB_DRIVER to choose the database',
    );
  } else driver = 'sqlite';

  if (driver === 'sqlite') {
    let path = e.DB_SQLITE_PATH;
    if (e.DATABASE_URL && driverFromUrl(e.DATABASE_URL) === 'sqlite') {
      path = e.DATABASE_URL.replace(/^(sqlite|file):(\/\/)?/, '');
    }
    return { ...base, driver, sqlitePath: path };
  }

  if (e.DATABASE_URL) {
    const fromUrl = driverFromUrl(e.DATABASE_URL);
    const compatible =
      fromUrl === driver ||
      (driver === 'mariadb' && fromUrl === 'mysql') ||
      (driver === 'mysql' && fromUrl === 'mariadb');
    if (!compatible) {
      throw new ConfigError(
        `DB_DRIVER=${driver} does not match the DATABASE_URL scheme (${fromUrl})`,
      );
    }
    return { ...base, driver, url: e.DATABASE_URL };
  }

  if (!e.DB_HOST) {
    throw new ConfigError(
      `DB_DRIVER=${driver} needs DATABASE_URL or DB_HOST/DB_NAME/DB_USER/DB_PASSWORD`,
    );
  }
  let password = e.DB_PASSWORD;
  if (e.DB_PASSWORD_FILE) {
    if (!deps.readFile) throw new ConfigError('DB_PASSWORD_FILE is not supported here');
    try {
      password = deps.readFile(e.DB_PASSWORD_FILE).trim();
    } catch {
      throw new ConfigError(`Cannot read DB_PASSWORD_FILE (${e.DB_PASSWORD_FILE})`);
    }
  }
  const scheme = driver === 'postgres' ? 'postgres' : driver;
  const auth = e.DB_USER
    ? `${encodeURIComponent(e.DB_USER)}${password ? `:${encodeURIComponent(password)}` : ''}@`
    : '';
  const port = e.DB_PORT ?? DEFAULT_PORTS[driver];
  const url = `${scheme}://${auth}${e.DB_HOST}:${port}/${encodeURIComponent(e.DB_NAME ?? 'archlens')}`;
  return { ...base, driver, url };
}

/** Host part of a URL with credentials removed — safe to log. */
export function describeTarget(
  config: Pick<DatabaseConfig, 'driver' | 'url' | 'sqlitePath'>,
): string {
  if (config.driver === 'sqlite') return config.sqlitePath ?? '';
  try {
    const u = new URL(config.url!.replace(/^mongodb\+srv:/, 'mongodb:'));
    return `${u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch {
    return '(unparseable url)';
  }
}

export type { DriverName };
