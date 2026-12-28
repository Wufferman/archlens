/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Kysely,
  Migrator,
  sql,
  type Dialect,
  type Migration,
  type MigrationProvider,
  type Transaction,
} from 'kysely';
import { chunk, ENTITY_SPECS, fromRow, toRow, type EntitySpec } from './spec';
import { SQL_MIGRATIONS } from './sql-migrations';
import {
  ENTITY_NAMES,
  type DriverName,
  type EntityMap,
  type EntityName,
  type LandscapeStore,
  type GlobalStore,
  type Repository,
  type RepositoryTx,
  type ScopedStore,
  type CommitStore,
  type SchemaStatus,
  SchemaTooNewError,
} from './types';

export type SqlDriver = Extract<DriverName, 'sqlite' | 'postgres' | 'mysql' | 'mariadb'>;
type Db = Kysely<any> | Transaction<any>;
export const MIGRATION_TABLE = 'archlens_migrations';

class StaticProvider implements MigrationProvider {
  constructor(private readonly migrations: Record<string, Migration>) {}
  async getMigrations() {
    return this.migrations;
  }
}

function store<K extends EntityName>(db: Db, name: K) {
  const spec: EntitySpec = ENTITY_SPECS[name];
  type T = EntityMap[K];
  const table = spec.table;
  const map = (rows: any[]) => rows.map((r) => fromRow<T>(spec, r));
  return {
    async get(id: string) {
      const row = await db.selectFrom(table).selectAll().where('id', '=', id).executeTakeFirst();
      return row ? fromRow<T>(spec, row) : undefined;
    },
    async getMany(ids: string[]) {
      const out: T[] = [];
      for (const part of chunk(ids, 500)) {
        out.push(...map(await db.selectFrom(table).selectAll().where('id', 'in', part).execute()));
      }
      return out;
    },
    async list(landscapeId?: string) {
      let q = db.selectFrom(table).selectAll();
      if (landscapeId !== undefined) q = q.where('landscape_id', '=', landscapeId);
      return map(await q.orderBy('id').execute());
    },
    async insert(rows: T[]) {
      for (const part of chunk(rows, 100)) {
        await db
          .insertInto(table)
          .values(part.map((r) => toRow(spec, r)))
          .execute();
      }
    },
    async update(row: T) {
      const { id, ...rest } = toRow(spec, row);
      const res = await db
        .updateTable(table)
        .set(rest)
        .where('id', '=', id as string)
        .executeTakeFirst();
      if (Number(res.numUpdatedRows) > 0) return true;
      // MySQL reports 0 "changed" rows when the values are identical; check existence instead.
      const exists = await db
        .selectFrom(table)
        .select('id')
        .where('id', '=', id as string)
        .executeTakeFirst();
      return !!exists;
    },
    async delete(ids: string[]) {
      for (const part of chunk(ids, 500)) {
        if (part.length) await db.deleteFrom(table).where('id', 'in', part).execute();
      }
    },
    async deleteByLandscape(landscapeId: string) {
      await db.deleteFrom(table).where('landscape_id', '=', landscapeId).execute();
    },
    /** Newest first (ids are time-ordered UUIDv7). */
    async page(landscapeId: string, limit: number, before?: string) {
      let q = db.selectFrom(table).selectAll().where('landscape_id', '=', landscapeId);
      if (before) q = q.where('id', '<', before);
      return map(await q.orderBy('id', 'desc').limit(limit).execute());
    },
  };
}

function makeTx(db: Db): RepositoryTx {
  return {
    landscapes: store(db, 'landscapes') as unknown as LandscapeStore,
    objects: store(db, 'objects') as ScopedStore<EntityMap['objects']>,
    connections: store(db, 'connections') as ScopedStore<EntityMap['connections']>,
    diagrams: store(db, 'diagrams') as ScopedStore<EntityMap['diagrams']>,
    diagramObjects: store(db, 'diagramObjects') as ScopedStore<EntityMap['diagramObjects']>,
    diagramConnections: store(db, 'diagramConnections') as ScopedStore<
      EntityMap['diagramConnections']
    >,
    flows: store(db, 'flows') as ScopedStore<EntityMap['flows']>,
    zones: store(db, 'zones') as ScopedStore<EntityMap['zones']>,
    environments: store(db, 'environments') as ScopedStore<EntityMap['environments']>,
    pipelines: store(db, 'pipelines') as ScopedStore<EntityMap['pipelines']>,
    deployments: store(db, 'deployments') as ScopedStore<EntityMap['deployments']>,
    hosts: store(db, 'hosts') as ScopedStore<EntityMap['hosts']>,
    landscapeLinks: store(db, 'landscapeLinks') as ScopedStore<EntityMap['landscapeLinks']>,
    peers: store(db, 'peers') as unknown as GlobalStore<EntityMap['peers']>,
    settings: store(db, 'settings') as unknown as GlobalStore<EntityMap['settings']>,
    commits: store(db, 'commits') as unknown as CommitStore,
  };
}

/** Repository for SQLite, PostgreSQL, MySQL and MariaDB, using one Kysely schema. */
export class SqlRepository implements Repository {
  readonly supportsTransactions = true;
  readonly landscapes: LandscapeStore;
  readonly objects: RepositoryTx['objects'];
  readonly connections: RepositoryTx['connections'];
  readonly diagrams: RepositoryTx['diagrams'];
  readonly diagramObjects: RepositoryTx['diagramObjects'];
  readonly diagramConnections: RepositoryTx['diagramConnections'];
  readonly flows: RepositoryTx['flows'];
  readonly zones: RepositoryTx['zones'];
  readonly environments: RepositoryTx['environments'];
  readonly pipelines: RepositoryTx['pipelines'];
  readonly deployments: RepositoryTx['deployments'];
  readonly hosts: RepositoryTx['hosts'];
  readonly landscapeLinks: RepositoryTx['landscapeLinks'];
  readonly peers: RepositoryTx['peers'];
  readonly settings: RepositoryTx['settings'];
  readonly commits: RepositoryTx['commits'];
  readonly db: Kysely<any>;

  constructor(
    readonly driver: SqlDriver,
    dialect: Dialect,
  ) {
    this.db = new Kysely<any>({ dialect });
    const tx = makeTx(this.db);
    this.landscapes = tx.landscapes;
    this.objects = tx.objects;
    this.connections = tx.connections;
    this.diagrams = tx.diagrams;
    this.diagramObjects = tx.diagramObjects;
    this.diagramConnections = tx.diagramConnections;
    this.flows = tx.flows;
    this.zones = tx.zones;
    this.environments = tx.environments;
    this.pipelines = tx.pipelines;
    this.deployments = tx.deployments;
    this.hosts = tx.hosts;
    this.landscapeLinks = tx.landscapeLinks;
    this.peers = tx.peers;
    this.settings = tx.settings;
    this.commits = tx.commits;
  }

  private migrator(): Migrator {
    const migrations: Record<string, Migration> = {};
    for (const m of SQL_MIGRATIONS) migrations[m.name] = { up: (db) => m.up(db, this.driver) };
    return new Migrator({
      db: this.db,
      provider: new StaticProvider(migrations),
      migrationTableName: MIGRATION_TABLE,
      migrationLockTableName: 'archlens_migrations_lock',
    });
  }

  private async tableExists(name: string): Promise<boolean> {
    const tables = await this.db.introspection.getTables({ withInternalKyselyTables: true });
    return tables.some((t) => t.name === name);
  }

  async schemaStatus(): Promise<SchemaStatus> {
    const known = SQL_MIGRATIONS.map((m) => m.name);
    let applied: string[] = [];
    if (await this.tableExists(MIGRATION_TABLE)) {
      const rows = await this.db
        .selectFrom(MIGRATION_TABLE)
        .select('name')
        .orderBy('name')
        .execute();
      applied = rows.map((r) => r.name as string);
    }
    let hasData = false;
    if (await this.tableExists(ENTITY_SPECS.landscapes.table)) {
      hasData = !!(await this.db
        .selectFrom(ENTITY_SPECS.landscapes.table)
        .select('id')
        .limit(1)
        .executeTakeFirst());
    }
    return {
      applied,
      pending: known.filter((n) => !applied.includes(n)),
      unknown: applied.filter((n) => !known.includes(n)),
      hasData,
    };
  }

  async migrate(): Promise<void> {
    const status = await this.schemaStatus();
    if (status.unknown.length) throw new SchemaTooNewError(status.unknown);
    if (!status.pending.length) return;
    const { error } = await this.migrator().migrateToLatest();
    if (error) throw error;
  }

  /** Apply migrations up to and including `name` (used by upgrade tests). */
  async migrateTo(name: string): Promise<void> {
    const { error } = await this.migrator().migrateTo(name);
    if (error) throw error;
  }

  async dumpRaw(): Promise<Record<string, unknown[]>> {
    const out: Record<string, unknown[]> = {};
    const tables = await this.db.introspection.getTables({ withInternalKyselyTables: true });
    for (const t of tables) {
      if (t.name === 'archlens_migrations_lock') continue;
      const isOurs =
        t.name === MIGRATION_TABLE || ENTITY_NAMES.some((n) => ENTITY_SPECS[n].table === t.name);
      if (isOurs) out[t.name] = await this.db.selectFrom(t.name).selectAll().execute();
    }
    return out;
  }

  transaction<T>(fn: (tx: RepositoryTx) => Promise<T>): Promise<T> {
    return this.db.transaction().execute((trx) => fn(makeTx(trx)));
  }

  async ping(): Promise<void> {
    await sql`select 1`.execute(this.db);
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }
}
