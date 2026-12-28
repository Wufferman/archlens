import type { Kysely } from 'kysely';
/**
 * Creates a golden SQLite database for the CURRENT schema, filled with the demo landscape.
 * Run once per release that adds migrations and COMMIT the file; never regenerate old ones:
 *   pnpm --filter @archlens/storage exec tsx scripts/make-golden-sqlite.ts
 * `test/upgrade.test.ts` opens every golden file with the latest code to prove upgrades work.
 */
import { rmSync } from 'node:fs';
import { buildDemoWorkspace, uuidv7 } from '@archlens/model';
import { connectWithRetry } from '../src/node';
import { SQL_MIGRATIONS } from '../src/sql-migrations';

const latest = SQL_MIGRATIONS[SQL_MIGRATIONS.length - 1]!.name;
const path = new URL(`../test/fixtures/sqlite-${latest}.db`, import.meta.url).pathname;
rmSync(path, { force: true });
const repo = await connectWithRetry({
  driver: 'sqlite',
  sqlitePath: path,
  autoMigrate: true,
  connectTimeoutMs: 5000,
});
await repo.migrate();
for (const s of buildDemoWorkspace())
  await repo.transaction(async (tx) => {
    await tx.landscapes.insert([s.landscape]);
    await tx.objects.insert(s.objects);
    await tx.diagrams.insert(s.diagrams);
    await tx.connections.insert(s.connections);
    await tx.diagramObjects.insert(s.diagramObjects);
    await tx.diagramConnections.insert(s.diagramConnections);
    await tx.flows.insert(s.flows);
    await tx.zones.insert(s.zones);
    await tx.environments.insert(s.environments);
    await tx.pipelines.insert(s.pipelines);
    await tx.deployments.insert(s.deployments);
    await tx.hosts.insert(s.hosts);
    await tx.landscapeLinks.insert(s.links);
  });
const now = new Date().toISOString();
await repo.peers.insert([
  {
    id: uuidv7(),
    name: 'Partner',
    url: 'https://partner.example.com/',
    ourSecretHash: '0'.repeat(64),
    theirSecret: 'golden-file-not-a-real-secret',
    status: 'connected',
    note: '',
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  },
]);
await repo.settings.insert([
  {
    id: 'user:golden@example.com',
    value: { key: 'golden@example.com', name: 'Golden', role: 'architect', lastSeenAt: now },
    updatedAt: now,
  },
]);
const first = buildDemoWorkspace()[0]!;
const obj = first.objects[0]!;
await repo.commits.insert([
  {
    id: uuidv7(),
    landscapeId: first.landscape.id,
    parentId: null,
    authorKey: 'golden@example.com',
    authorName: 'Golden',
    message: `Rename ${obj.type} “${obj.name}”`,
    changes: [
      {
        entity: 'objects',
        id: obj.id,
        before: { ...obj, name: `${obj.name} (old)` },
        after: { ...obj },
      },
    ],
    truncated: false,
    sealed: true,
    createdAt: now,
  },
]);
const { sql } = await import('kysely');
await sql`PRAGMA wal_checkpoint(TRUNCATE)`.execute((repo as never as { db: Kysely<unknown> }).db);
await sql`PRAGMA journal_mode = DELETE`.execute((repo as never as { db: Kysely<unknown> }).db);
await repo.close();
console.log(`wrote ${path}`);
