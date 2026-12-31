import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import {
  ConfigError,
  connectWithRetry,
  describeTarget,
  prepareDatabase,
  resolveAutoDriver,
  SchemaTooNewError,
} from '@archlens/storage/node';
import { buildApp } from './app';
import { copySqlite, nightlyBackups } from './backup';
import { loadServerConfig } from './config';
import { createLogger } from './observability/logging';

// Release images set ARCHLENS_VERSION (the git tag); `pnpm dev` has the package version.
const VERSION = process.env.ARCHLENS_VERSION || process.env.npm_package_version || '0.1.0';

async function main() {
  let config;
  try {
    config = loadServerConfig(process.env);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`archlens: ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  // JSON lines on stdout, and to Grafana Loki / OpenTelemetry when configured.
  const logging = createLogger(config.logLevel, config.logShipping);
  const log = (msg: string) => logging.logger.info(msg);
  for (const target of logging.targets) log(`Shipping logs to ${target}`);
  if (config.metrics)
    log(
      `Prometheus metrics at /metrics (${config.metrics.token ? 'Bearer token' : 'Basic auth'} required)`,
    );
  if (config.auth.enabled) {
    const how = [
      config.auth.passwordUsers.size ? `password (${config.auth.passwordUsers.size} user(s))` : '',
      ...config.auth.providers.map((p) => p.name),
    ].filter(Boolean);
    log(`Sign-in required: ${how.join(', ')}`);
    for (const w of config.auth.warnings) log(`WARNING: ${w}`);
  } else {
    log('Sign-in is off: anyone who can reach this server can edit (see docs/authentication.md)');
  }

  log(
    `Reading code from ${config.git.hosts.map((h) => `${h.name} (${h.token ? 'instance token' : 'public'}${h.oauth ? ', people can connect accounts' : ''})`).join(', ') || 'nowhere'}${config.git.webhookSecret ? '; push webhooks at /api/git/webhook' : ''}`,
  );
  for (const w of config.git.warnings) log(`WARNING: ${w}`);

  if (config.db.auto) {
    const picked = await resolveAutoDriver(config.db.auto);
    config.db = { ...config.db, driver: picked.driver, url: picked.url };
    log(`DB_DRIVER=auto selected ${picked.driver}`);
  }
  // Never log credentials: driver and host only.
  log(`Connecting to ${config.db.driver} (${describeTarget(config.db)})`);
  const repo = await connectWithRetry(config.db, { log });
  if (repo.driver === 'mongodb' && !repo.supportsTransactions) {
    log(
      'WARNING: MongoDB is not a replica set; multi-document transactions are unavailable, cascades run as ordered idempotent steps',
    );
  }
  // Every night, and before a migration: a copy of the SQLite file, or every row as JSON from the other databases.
  const sqlite = config.db.driver === 'sqlite' ? config.db.sqlitePath : undefined;
  const backups = nightlyBackups({
    ...config.backups,
    name: `archlens-${repo.driver}`,
    extension: sqlite ? 'db' : 'json',
    write: async (file) =>
      sqlite
        ? copySqlite(sqlite, file)
        : writeFile(
            file,
            JSON.stringify({
              kind: 'archlens.raw-backup',
              driver: repo.driver,
              createdAt: new Date().toISOString(),
              schema: await repo.schemaStatus(),
              tables: await repo.dumpRaw(),
            }),
          ),
    log,
  });
  try {
    const result = await prepareDatabase(repo, {
      autoMigrate: config.db.autoMigrate,
      backupDir: config.backupDir,
      backup: backups.save,
      log,
    });
    if (result.applied.length)
      log(`Schema up to date (${result.applied.length} migration(s) applied)`);
  } catch (e) {
    if (e instanceof SchemaTooNewError) {
      console.error(`archlens: ${e.message}`);
      process.exit(3);
    }
    throw e;
  }

  const { app, services } = buildApp(repo, {
    backupFailure: backups.failure,
    loggerInstance: logging.logger,
    metrics: config.metrics,
    bodyLimit: config.bodyLimit,
    version: VERSION,
    warmSboms: true,
    mcp: config.mcp,
    auth: config.auth,
    git: config.git,
    federation: { instanceName: config.instanceName, publicUrl: config.publicUrl },
    atrium: config.atrium.enabled
      ? { settings: config.atrium, publicUrl: config.publicUrl! }
      : undefined,
  });
  if (config.atrium.enabled)
    log(
      `Part of Atrium at ${config.atrium.origin}${config.atrium.clientSecret ? '' : ' (set ATRIUM_CONNECT_TOKEN for sign-in and events)'}`,
    );
  if (config.seedDemo) await services.landscapes.seedDemoIfEmpty();

  const stopBackups = backups.start();
  const shutdown = async (signal: string) => {
    log(`${signal} received, shutting down`);
    stopBackups();
    await app.close();
    await repo.close();
    await logging.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
}

main().catch(async (e) => {
  console.error('archlens: fatal startup error:', (e as Error).message);
  process.exit(1);
});
