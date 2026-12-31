import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { sql, type Kysely } from 'kysely';
import { buildDemoLandscape, integrityProblems, type LandscapeSnapshot } from '@archlens/model';
import { connectWithRetry, prepareDatabase, SchemaTooNewError, type Repository } from '../src/node';
import { SQL_MIGRATIONS } from '../src/sql-migrations';
import { MONGO_MIGRATIONS } from '../src/mongo';
import { DatabaseBlockedError, IndexedDbRepository, openBrowserRepository } from '../src/indexeddb';

const tmp = () => mkdtempSync(join(tmpdir(), 'archlens-upgrade-'));
const kysely = (repo: Repository) => (repo as unknown as { db: Kysely<never> }).db;

async function snapshotOf(repo: Repository, index = 0): Promise<LandscapeSnapshot> {
  const landscape = (await repo.landscapes.list())[index];
  const id = landscape!.id;
  return {
    landscape: landscape!,
    objects: await repo.objects.list(id),
    connections: await repo.connections.list(id),
    diagrams: await repo.diagrams.list(id),
    diagramObjects: await repo.diagramObjects.list(id),
    diagramConnections: await repo.diagramConnections.list(id),
    flows: await repo.flows.list(id),
    zones: await repo.zones.list(id),
    environments: await repo.environments.list(id),
    pipelines: await repo.pipelines.list(id),
    deployments: await repo.deployments.list(id),
    hosts: await repo.hosts.list(id),
    links: await repo.landscapeLinks.list(id),
  };
}

const openSqlite = (path: string) =>
  connectWithRetry({
    driver: 'sqlite',
    sqlitePath: path,
    autoMigrate: true,
    connectTimeoutMs: 5000,
  });

describe('upgrading installed databases', () => {
  it('migration names are unique and sorted (append-only list)', () => {
    const names = SQL_MIGRATIONS.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(names);
    for (const n of names) expect(n).toMatch(/^\d{4}_[a-z0-9_]+$/);
    const versions = MONGO_MIGRATIONS.map((m) => m.version);
    expect(versions).toEqual(versions.map((_, i) => i + 1));
  });

  it('there is a golden database for the latest schema', () => {
    const latest = SQL_MIGRATIONS[SQL_MIGRATIONS.length - 1]!.name;
    expect(existsSync(new URL(`./fixtures/sqlite-${latest}.db`, import.meta.url))).toBe(true);
  });

  const goldens = readdirSync(new URL('./fixtures/', import.meta.url)).filter((f) =>
    /^sqlite-.*\.db$/.test(f),
  );
  for (const golden of goldens) {
    it(`opens a database created by an older release (${golden}) and keeps all data`, async () => {
      const dir = tmp();
      const path = join(dir, 'archlens.db');
      copyFileSync(new URL(`./fixtures/${golden}`, import.meta.url), path);
      const repo = await openSqlite(path);
      const before = await repo.dumpRaw();
      const result = await prepareDatabase(repo, {
        autoMigrate: true,
        backupDir: join(dir, 'backups'),
      });
      expect((await repo.schemaStatus()).pending).toEqual([]);
      // Golden files may hold several landscapes: every one must survive intact.
      const count = (await repo.landscapes.list()).length;
      const all = await Promise.all([...Array(count).keys()].map((i) => snapshotOf(repo, i)));
      for (const s of all) expect(integrityProblems(s)).toEqual([]);
      expect(all.flatMap((s) => s.objects).length).toBe(before.model_objects!.length);
      expect(all.flatMap((s) => s.flows).length).toBe(before.flows!.length);
      if (result.applied.length)
        expect(result.backupFile && existsSync(result.backupFile)).toBe(true);
      await repo.close();
    });
  }

  it('backs up all data before applying pending migrations', async () => {
    const dir = tmp();
    const path = join(dir, 'archlens.db');
    // The golden file of the latest schema, so exactly one migration is pending below.
    copyFileSync(new URL(`./fixtures/${goldens[goldens.length - 1]}`, import.meta.url), path);
    let repo = await openSqlite(path);
    // Simulate an installation that has not applied the latest migration yet.
    const latest = SQL_MIGRATIONS[SQL_MIGRATIONS.length - 1]!.name;
    await sql`delete from archlens_migrations where name = ${latest}`.execute(kysely(repo));
    expect((await repo.schemaStatus()).pending).toEqual([latest]);
    const backups = join(dir, 'backups');
    const result = await prepareDatabase(repo, {
      autoMigrate: true,
      backupDir: backups,
      now: () => new Date('2030-01-01T00:00:00Z'),
    });
    expect(result.applied).toEqual([latest]);
    expect(result.backupFile).toBeDefined();
    const backup = JSON.parse(readFileSync(result.backupFile!, 'utf8'));
    expect(backup.kind).toBe('archlens.raw-backup');
    expect(backup.tables.model_objects.length).toBeGreaterThan(0);
    // the SQLite file copy is a working database with the same data
    const copy = result.backupFile!.replace(/\.json$/, '.db');
    expect(existsSync(copy)).toBe(true);
    await repo.close();
    repo = await openSqlite(copy);
    let copied = 0;
    for (const l of await repo.landscapes.list()) copied += (await repo.objects.list(l.id)).length;
    expect(copied).toBe(backup.tables.model_objects.length);
    await repo.close();
  });

  it('lets the server make that backup, before anything is migrated', async () => {
    const path = join(tmp(), 'archlens.db');
    copyFileSync(new URL(`./fixtures/${goldens[goldens.length - 1]}`, import.meta.url), path);
    const repo = await openSqlite(path);
    const latest = SQL_MIGRATIONS[SQL_MIGRATIONS.length - 1]!.name;
    await sql`delete from archlens_migrations where name = ${latest}`.execute(kysely(repo));
    let pending: string[] = [];
    const result = await prepareDatabase(repo, {
      autoMigrate: true,
      backupDir: join(tmp(), 'unused'),
      backup: async (label) => {
        pending = (await repo.schemaStatus()).pending;
        return label;
      },
      now: () => new Date('2030-01-01T00:00:00Z'),
    });
    expect(pending).toEqual([latest]);
    expect(result.backupFile).toBe(`2030-01-01-before-${latest}`);
    await repo.close();
  });

  it('does not back up or migrate when the schema is current', async () => {
    const dir = tmp();
    const repo = await openSqlite(join(dir, 'a.db'));
    const first = await prepareDatabase(repo, { autoMigrate: true, backupDir: join(dir, 'b') });
    expect(first.applied.length).toBe(SQL_MIGRATIONS.length);
    expect(first.backupFile).toBeUndefined(); // empty database: nothing to back up
    const second = await prepareDatabase(repo, { autoMigrate: true, backupDir: join(dir, 'b') });
    expect(second).toEqual({ applied: [] });
    await repo.close();
  });

  it('refuses to run when auto-migration is disabled and migrations are pending', async () => {
    const dir = tmp();
    const repo = await openSqlite(join(dir, 'a.db'));
    await expect(prepareDatabase(repo, { autoMigrate: false, backupDir: dir })).rejects.toThrow(
      /DB_AUTO_MIGRATE=false/,
    );
    await repo.close();
  });

  it('refuses to start on a database upgraded by a newer version (no downgrade damage)', async () => {
    const dir = tmp();
    const path = join(dir, 'archlens.db');
    copyFileSync(new URL(`./fixtures/${goldens[0]}`, import.meta.url), path);
    const repo = await openSqlite(path);
    await sql`insert into archlens_migrations (name, timestamp) values ('9999_from_the_future', '2099-01-01')`.execute(
      kysely(repo),
    );
    const before = await repo.dumpRaw();
    await expect(
      prepareDatabase(repo, { autoMigrate: true, backupDir: dir }),
    ).rejects.toBeInstanceOf(SchemaTooNewError);
    await expect(repo.migrate()).rejects.toThrow(/newer version of archlens/);
    expect(await repo.dumpRaw()).toEqual(before);
    await repo.close();
  });

  it('upgrades a version-1 browser database (before delivery data) without losing data', async () => {
    const name = `v1-${Date.now()}`;
    const v1Stores = [
      'landscapes',
      'objects',
      'connections',
      'diagrams',
      'diagramObjects',
      'diagramConnections',
      'flows',
    ];
    const old = await openDB(name, 1, {
      upgrade(d) {
        for (const n of v1Stores) {
          const st = d.createObjectStore(n, { keyPath: 'id' });
          if (n !== 'landscapes') st.createIndex('landscapeId', 'landscapeId');
        }
      },
    });
    const s = buildDemoLandscape();
    const tx = old.transaction(v1Stores, 'readwrite');
    for (const n of v1Stores) {
      const rows =
        n === 'landscapes' ? [s.landscape] : (s as never as Record<string, unknown[]>)[n]!;
      for (const r of rows) await tx.objectStore(n).put(r);
    }
    await tx.done;
    old.close();
    const repo = await IndexedDbRepository.open(name);
    const after = await snapshotOf(repo);
    expect(after.objects).toHaveLength(s.objects.length);
    expect(after.flows).toHaveLength(s.flows.length);
    expect(after.environments).toEqual([]);
    await repo.environments.insert(s.environments);
    expect(await repo.environments.list(s.landscape.id)).toHaveLength(s.environments.length);
    await repo.close();
  });

  it('upgrades a version-3 browser database: pipelines get an empty CD system', async () => {
    const name = `v3-${Date.now()}`;
    const stores = [
      'landscapes',
      'objects',
      'connections',
      'diagrams',
      'diagramObjects',
      'diagramConnections',
      'flows',
      'environments',
      'pipelines',
      'deployments',
      'hosts',
    ];
    const old = await openDB(name, 3, {
      upgrade(d) {
        for (const n of stores) {
          const st = d.createObjectStore(n, { keyPath: 'id' });
          if (n !== 'landscapes') st.createIndex('landscapeId', 'landscapeId');
        }
      },
    });
    const s = buildDemoLandscape();
    const tx = old.transaction(['landscapes', 'pipelines'], 'readwrite');
    await tx.objectStore('landscapes').put(s.landscape);
    for (const p of s.pipelines) {
      const legacy: Record<string, unknown> = { ...p };
      delete legacy.deployProvider;
      await tx.objectStore('pipelines').put(legacy);
    }
    await tx.done;
    old.close();
    const repo = await IndexedDbRepository.open(name);
    const pipelines = await repo.pipelines.list(s.landscape.id);
    expect(pipelines).toHaveLength(s.pipelines.length);
    for (const p of pipelines) expect(p.deployProvider).toBe('');
    await repo.close();
  });

  it('upgrades a version-7 browser database: connection lines start unbent', async () => {
    const name = `v7-${Date.now()}`;
    const stores = [
      'landscapes',
      'objects',
      'connections',
      'diagrams',
      'diagramObjects',
      'diagramConnections',
      'flows',
      'environments',
      'pipelines',
      'deployments',
      'hosts',
      'landscapeLinks',
      'peers',
      'settings',
      'commits',
    ];
    const old = await openDB(name, 7, {
      upgrade(d) {
        for (const n of stores) {
          const st = d.createObjectStore(n, { keyPath: 'id' });
          if (!['landscapes', 'peers', 'settings'].includes(n))
            st.createIndex('landscapeId', 'landscapeId');
        }
      },
    });
    const s = buildDemoLandscape();
    const legacy = {
      id: 'dc-legacy',
      landscapeId: s.landscape.id,
      diagramId: s.diagrams[0]!.id,
      connectionId: s.connections[0]!.id,
      hidden: true,
    };
    const tx = old.transaction(['landscapes', 'diagramConnections'], 'readwrite');
    await tx.objectStore('landscapes').put(s.landscape);
    await tx.objectStore('diagramConnections').put(legacy);
    await tx.done;
    old.close();
    const repo = await IndexedDbRepository.open(name);
    expect(await repo.diagramConnections.list(s.landscape.id)).toEqual([
      { ...legacy, bendX: 0, bendY: 0 },
    ]);
    await repo.close();
  });

  it('objects from before 0009 are not bound to code, and a binding round-trips', async () => {
    const dir = tmp();
    const path = join(dir, 'archlens.db');
    copyFileSync(new URL('./fixtures/sqlite-0008_connection_bends.db', import.meta.url), path);
    const repo = await openSqlite(path);
    await prepareDatabase(repo, { autoMigrate: true, backupDir: join(dir, 'backups') });
    const id = (await repo.landscapes.list())[0]!.id;
    const objects = await repo.objects.list(id);
    expect(
      objects.every((o) => JSON.stringify(o.source) === '{"repo":"","ref":"","path":""}'),
    ).toBe(true);
    const bound = {
      ...objects[0]!,
      source: { repo: 'https://github.com/acme/shop', ref: 'main', path: 'api' },
    };
    await repo.objects.update(bound);
    expect((await repo.objects.get(bound.id))?.source).toEqual(bound.source);
    await repo.close();
  });

  it('upgrades a version-8 browser database: objects are not bound to code', async () => {
    const name = `v8-${Date.now()}`;
    const stores = [
      'landscapes',
      'objects',
      'connections',
      'diagrams',
      'diagramObjects',
      'diagramConnections',
      'flows',
      'environments',
      'pipelines',
      'deployments',
      'hosts',
      'landscapeLinks',
      'peers',
      'settings',
      'commits',
    ];
    const old = await openDB(name, 8, {
      upgrade(d) {
        for (const n of stores) {
          const st = d.createObjectStore(n, { keyPath: 'id' });
          if (!['landscapes', 'peers', 'settings'].includes(n))
            st.createIndex('landscapeId', 'landscapeId');
        }
      },
    });
    const s = buildDemoLandscape();
    const { source: _, ...legacy } = s.objects[0]!;
    const tx = old.transaction(['landscapes', 'objects'], 'readwrite');
    await tx.objectStore('landscapes').put(s.landscape);
    await tx.objectStore('objects').put(legacy);
    await tx.done;
    old.close();
    const repo = await IndexedDbRepository.open(name);
    expect(await repo.objects.list(s.landscape.id)).toEqual([
      { ...legacy, source: { repo: '', ref: '', path: '' } },
    ]);
    await repo.close();
  });

  it('browser storage refuses a database written by a newer version instead of wiping it', async () => {
    const name = `future-${Date.now()}`;
    const db = await openDB(name, 99, {
      upgrade: (d) => void d.createObjectStore('landscapes', { keyPath: 'id' }),
    });
    db.close();
    await expect(IndexedDbRepository.open(name)).rejects.toBeInstanceOf(SchemaTooNewError);
    await expect(openBrowserRepository(name)).rejects.toBeInstanceOf(SchemaTooNewError);
  });

  it('an old tab that ignores the upgrade request gives a clear error instead of loading forever', async () => {
    const name = `blocked-${Date.now()}`;
    // An old version holds the database open and never closes it (a frozen background tab).
    const old = await openDB(name, 1, {
      upgrade: (d) => void d.createObjectStore('landscapes', { keyPath: 'id' }),
    });
    await expect(IndexedDbRepository.open(name, { blockedTimeoutMs: 50 })).rejects.toBeInstanceOf(
      DatabaseBlockedError,
    );
    await expect(
      openBrowserRepository(name, { blockedTimeoutMs: 50, openTimeoutMs: 100 }),
    ).rejects.toBeInstanceOf(DatabaseBlockedError);
    old.close();
  });

  it('a tab running the current version steps aside when a newer one upgrades', async () => {
    const name = `versionchange-${Date.now()}`;
    let told = 0;
    const repo = await IndexedDbRepository.open(name, { onVersionChange: () => told++ });
    const newer = await openDB(name, 999);
    expect(told).toBe(1);
    newer.close();
    await repo.close();
  });
});
