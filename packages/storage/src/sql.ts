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
import { chunk, ENTITY_SPECS, fromRow, toRow, type ColumnKind, type EntitySpec } from './spec';
import {
  ENTITY_NAMES,
  type DriverName,
  type EntityMap,
  type EntityName,
  type LandscapeStore,
  type Repository,
  type RepositoryTx,
  type ScopedStore,
} from './types';

export type SqlDriver = Extract<DriverName, 'sqlite' | 'postgres' | 'mysql' | 'mariadb'>;
type Db = Kysely<any> | Transaction<any>;

/** Portable column types: identical schema on SQLite, PostgreSQL, MySQL and MariaDB. */
function columnType(kind: ColumnKind): string {
  switch (kind) {
    case 'id':
    case 'ref':
    case 'nullableRef':
      return 'varchar(64)';
    case 'short':
      return 'varchar(32)';
    case 'time':
      return 'varchar(40)';
    case 'name':
      return 'varchar(255)';
    case 'text':
    case 'json':
      return 'text';
    case 'number':
      return 'double precision';
    case 'bool':
      return 'integer';
  }
}

function initialMigration(driver: SqlDriver): Migration {
  const mysqlLike = driver === 'mysql' || driver === 'mariadb';
  return {
    async up(db: Kysely<any>) {
      for (const name of ENTITY_NAMES) {
        const spec = ENTITY_SPECS[name];
        let t = db.schema.createTable(spec.table).ifNotExists();
        for (const col of spec.columns) {
          t = t.addColumn(col.column, sql.raw(columnType(col.kind)) as any, (c) => {
            let b = c;
            if (col.kind === 'id') b = b.primaryKey();
            if (col.kind !== 'nullableRef') b = b.notNull();
            return b;
          });
        }
        if (mysqlLike) t = t.modifyEnd(sql`default character set utf8mb4 collate utf8mb4_bin`);
        await t.execute();
        for (const column of spec.indexes) {
          // MySQL has no CREATE INDEX IF NOT EXISTS; the migrator guarantees this runs once.
          let idx = db.schema
            .createIndex(`idx_${spec.table}_${column}`)
            .on(spec.table)
            .column(column);
          if (!mysqlLike) idx = idx.ifNotExists();
          await idx.execute();
        }
      }
    },
  };
}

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
  }

  async migrate(): Promise<void> {
    const migrator = new Migrator({
      db: this.db,
      provider: new StaticProvider({ '0001_initial_schema': initialMigration(this.driver) }),
      migrationTableName: 'archlens_migrations',
      migrationLockTableName: 'archlens_migrations_lock',
    });
    const { error } = await migrator.migrateToLatest();
    if (error) throw error;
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
