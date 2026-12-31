import type { Kysely } from 'kysely';
// Node.js entry point: database drivers live here, never in the browser bundle.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { lookup } from 'node:dns/promises';
import type { DatabaseConfig, ServerDriver } from './config';
import type { Repository } from './types';

export * from './types';
export * from './spec';
export * from './config';
export { MemoryRepository } from './memory';
export { SqlRepository } from './sql';
export { MongoRepository } from './mongo';

/** Create (but do not connect/migrate) a repository for the configured driver. */
export async function createRepository(config: DatabaseConfig): Promise<Repository> {
  const { SqlRepository } = await import('./sql');
  switch (config.driver) {
    case 'sqlite': {
      const { SqliteDialect } = await import('kysely');
      const { default: Database } = await import('better-sqlite3');
      const path = config.sqlitePath ?? ':memory:';
      if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
      const database = new Database(path);
      database.pragma('journal_mode = WAL');
      database.pragma('foreign_keys = ON');
      return new SqlRepository('sqlite', new SqliteDialect({ database }));
    }
    case 'postgres': {
      const { PostgresDialect } = await import('kysely');
      const pg = await import('pg');
      const Pool = pg.default?.Pool ?? pg.Pool;
      const pool = new Pool({ connectionString: config.url, max: 10 });
      pool.on('error', () => undefined); // reconnects are handled per query
      return new SqlRepository('postgres', new PostgresDialect({ pool }));
    }
    case 'mysql':
    case 'mariadb': {
      const { MysqlDialect } = await import('kysely');
      const mysql = await import('mysql2');
      const createPool = mysql.default?.createPool ?? mysql.createPool;
      // mysql2 understands mysql:// URLs; MariaDB speaks the same protocol.
      const uri = config.url!.replace(/^mariadb:/, 'mysql:');
      const pool = createPool({ uri, connectionLimit: 10, timezone: 'Z', supportBigNumbers: true });
      return new SqlRepository(config.driver, new MysqlDialect({ pool }));
    }
    case 'mongodb': {
      const { MongoClient } = await import('mongodb');
      const { MongoRepository } = await import('./mongo');
      const client = new MongoClient(config.url!, { serverSelectionTimeoutMS: 5000 });
      return new MongoRepository(client);
    }
  }
}

export interface ConnectOptions {
  timeoutMs?: number;
  log?: (msg: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Create the repository and wait until the database answers, retrying with exponential backoff
 * (database containers often start slower than the app). Throws after `timeoutMs`.
 */
export async function connectWithRetry(
  config: DatabaseConfig,
  options: ConnectOptions = {},
): Promise<Repository> {
  const timeoutMs = options.timeoutMs ?? config.connectTimeoutMs ?? 60_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const started = Date.now();
  let delay = 250;
  let attempt = 0;
  for (;;) {
    attempt++;
    let repo: Repository | undefined;
    try {
      repo = await createRepository(config);
      if (repo.driver === 'mongodb') {
        const { MongoRepository } = await import('./mongo');
        if (repo instanceof MongoRepository) await repo.detectCapabilities();
      }
      await repo.ping();
      return repo;
    } catch (err) {
      await repo?.close().catch(() => undefined);
      const elapsed = Date.now() - started;
      if (elapsed + delay > timeoutMs) {
        throw new Error(
          `Could not connect to ${config.driver} after ${attempt} attempts: ${(err as Error).message}`,
        );
      }
      options.log?.(
        `Database not ready (attempt ${attempt}): ${(err as Error).message}; retrying in ${delay} ms`,
      );
      await sleep(delay);
      delay = Math.min(delay * 2, 5000);
    }
  }
}

/**
 * DB_DRIVER=auto (docker compose): use the first candidate whose host resolves on the network,
 * i.e. whose database container was started by the active compose profile. Falls back to SQLite.
 */
export async function resolveAutoDriver(
  candidates: { driver: ServerDriver; url: string }[],
  resolve: (host: string) => Promise<unknown> = (h) => lookup(h),
): Promise<{ driver: ServerDriver; url?: string }> {
  for (const c of candidates) {
    let host: string;
    try {
      host = new URL(c.url.replace(/^mongodb\+srv:/, 'mongodb:')).hostname;
    } catch {
      continue;
    }
    try {
      await resolve(host);
      return c;
    } catch {
      // not running in this profile
    }
  }
  return { driver: 'sqlite' };
}

export interface PrepareOptions {
  autoMigrate: boolean;
  /** Directory for automatic pre-migration backups. */
  backupDir: string;
  /** Makes the pre-migration backup instead, under this label; returns where it is. */
  backup?: (label: string) => Promise<string>;
  log?: (msg: string) => void;
  now?: () => Date;
}

export interface PrepareResult {
  applied: string[];
  backupFile?: string;
}

/**
 * Bring an existing installation up to date without data loss:
 *  1. refuse to run against a database migrated by a newer archlens (SchemaTooNewError);
 *  2. if migrations are pending and the database holds data, write a full backup first
 *     (raw rows of every archlens table as JSON; for SQLite also a consistent copy of the file);
 *  3. apply pending migrations in order (each runs once; Kysely/Mongo record what was applied).
 * With autoMigrate=false and pending migrations, it stops with instructions instead of running an
 * app version against a schema it does not match.
 */
export async function prepareDatabase(
  repo: Repository,
  options: PrepareOptions,
): Promise<PrepareResult> {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const status = await repo.schemaStatus();
  if (status.unknown.length) {
    const { SchemaTooNewError } = await import('./types');
    throw new SchemaTooNewError(status.unknown);
  }
  if (!status.pending.length) return { applied: [] };
  if (!options.autoMigrate) {
    throw new Error(
      `Database schema needs upgrading (pending: ${status.pending.join(', ')}) but DB_AUTO_MIGRATE=false. ` +
        'Back up the database, then start once with DB_AUTO_MIGRATE=true.',
    );
  }
  let backupFile: string | undefined;
  if (status.hasData && options.backup) {
    const day = (options.now?.() ?? new Date()).toISOString().slice(0, 10);
    backupFile = await options.backup(`${day}-before-${status.pending[0]}`);
  } else if (status.hasData) {
    const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
    await mkdir(options.backupDir, { recursive: true });
    backupFile = join(
      options.backupDir,
      `archlens-${repo.driver}-${stamp}-before-${status.pending[0]}.json`,
    );
    const dump = await repo.dumpRaw();
    await writeFile(
      backupFile,
      JSON.stringify({
        kind: 'archlens.raw-backup',
        driver: repo.driver,
        createdAt: stamp,
        schema: status,
        tables: dump,
      }),
    );
    options.log?.(`Backed up all data to ${backupFile} before upgrading the schema`);
    if (repo.driver === 'sqlite' && 'db' in repo) {
      const { sql } = await import('kysely');
      const copy = backupFile.replace(/\.json$/, '.db');
      await sql`VACUUM INTO ${sql.lit(copy)}`.execute(
        (repo as unknown as { db: Kysely<unknown> }).db,
      );
      options.log?.(`SQLite file copy: ${copy}`);
    }
  }
  options.log?.(
    `Applying ${status.pending.length} schema migration(s): ${status.pending.join(', ')}`,
  );
  await repo.migrate();
  return { applied: status.pending, backupFile };
}
