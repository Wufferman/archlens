/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SQL schema migrations — shared by SQLite, PostgreSQL, MySQL and MariaDB.
 *
 * UPGRADE POLICY (read before changing anything here):
 *  - This list is APPEND-ONLY. Never edit, rename, reorder or remove a migration that has been
 *    released; installed databases have already applied it. Add a new entry instead.
 *  - Names sort lexicographically in application order: `NNNN_description`.
 *  - Migrations must never lose data: add columns/tables (with defaults for existing rows), copy
 *    data before dropping anything, and keep every step portable across all four dialects.
 *  - Every new migration needs an upgrade test in `packages/storage/test/upgrade.test.ts` that
 *    opens a database created by the previous release (golden fixture) and checks the data.
 *  - The server backs up all data before applying pending migrations (see `prepareDatabase`).
 */
import { sql, type Kysely } from 'kysely';
import { ENTITY_SPECS, type ColumnKind } from './spec';
import { ENTITY_NAMES } from './types';
import type { SqlDriver } from './sql';

export interface SqlMigration {
  name: string;
  up(db: Kysely<any>, driver: SqlDriver): Promise<void>;
}

/** Portable column types: identical schema on SQLite, PostgreSQL, MySQL and MariaDB. */
export function columnType(kind: ColumnKind, driver?: SqlDriver): string {
  switch (kind) {
    case 'longJson':
      return driver === 'mysql' || driver === 'mariadb' ? 'longtext' : 'text';
    case 'longId':
      return 'varchar(400)';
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

const isMysqlLike = (d: SqlDriver) => d === 'mysql' || d === 'mariadb';

/**
 * Schema version 1. Frozen: it uses the column list as of release 0.1.0 (copied here rather than
 * derived from ENTITY_SPECS, so that later spec changes cannot alter what this migration does).
 */
const V1_TABLES: Record<string, [string, ColumnKind][]> = {
  landscapes: [
    ['id', 'id'],
    ['name', 'name'],
    ['description', 'text'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  model_objects: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['type', 'short'],
    ['name', 'name'],
    ['description', 'text'],
    ['technologies', 'json'],
    ['parent_id', 'nullableRef'],
    ['is_external', 'bool'],
    ['links', 'json'],
    ['tags', 'json'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  connections: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['origin_id', 'ref'],
    ['target_id', 'ref'],
    ['description', 'text'],
    ['technology', 'name'],
    ['direction', 'short'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  diagrams: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['level', 'short'],
    ['scope_object_id', 'nullableRef'],
    ['name', 'name'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  diagram_objects: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['diagram_id', 'ref'],
    ['object_id', 'ref'],
    ['x', 'number'],
    ['y', 'number'],
    ['w', 'number'],
    ['h', 'number'],
  ],
  diagram_connections: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['diagram_id', 'ref'],
    ['connection_id', 'ref'],
    ['is_hidden', 'bool'],
  ],
  flows: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['diagram_id', 'ref'],
    ['name', 'name'],
    ['description', 'text'],
    ['steps', 'json'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
};
const V1_INDEXES: Record<string, string[]> = {
  landscapes: [],
  model_objects: ['landscape_id', 'parent_id'],
  connections: ['landscape_id', 'origin_id', 'target_id'],
  diagrams: ['landscape_id', 'scope_object_id'],
  diagram_objects: ['landscape_id', 'diagram_id', 'object_id'],
  diagram_connections: ['landscape_id', 'diagram_id', 'connection_id'],
  flows: ['landscape_id', 'diagram_id'],
};

/** Schema version 2 additions (frozen, like V1). */
const V2_TABLES: Record<string, [string, ColumnKind][]> = {
  environments: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['name', 'name'],
    ['description', 'text'],
    ['sort_position', 'number'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  pipelines: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['name', 'name'],
    ['description', 'text'],
    ['repository_url', 'text'],
    ['branch', 'name'],
    ['provider', 'name'],
    ['object_ids', 'json'],
    ['stages', 'json'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  deployments: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['environment_id', 'ref'],
    ['object_id', 'ref'],
    ['endpoint_url', 'text'],
    ['version_label', 'name'],
    ['notes', 'text'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
};
const V2_INDEXES: Record<string, string[]> = {
  environments: ['landscape_id'],
  pipelines: ['landscape_id'],
  deployments: ['landscape_id', 'environment_id', 'object_id'],
};

/** Schema version 3 additions (frozen): infrastructure hosts. */
const V3_TABLES: Record<string, [string, ColumnKind][]> = {
  hosts: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['name', 'name'],
    ['description', 'text'],
    ['host_kind', 'short'],
    ['technology', 'name'],
    ['provider', 'name'],
    ['host_location', 'name'],
    ['host_url', 'text'],
    ['parent_id', 'nullableRef'],
    ['environment_id', 'nullableRef'],
    ['object_ids', 'json'],
    ['sort_position', 'number'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
};
const V3_INDEXES: Record<string, string[]> = { hosts: ['landscape_id', 'parent_id'] };

/** Schema version 5 additions (frozen): landscape links and connected instances. */
const V5_TABLES: Record<string, [string, ColumnKind][]> = {
  landscape_links: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['from_object_id', 'nullableRef'],
    ['peer_id', 'nullableRef'],
    ['target_landscape_id', 'ref'],
    ['target_object_id', 'nullableRef'],
    ['target_landscape_name', 'name'],
    ['target_object_name', 'name'],
    ['description', 'text'],
    ['technology', 'name'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
  instance_peers: [
    ['id', 'id'],
    ['name', 'name'],
    ['peer_url', 'text'],
    ['our_secret_hash', 'name'],
    ['their_secret', 'name'],
    ['peer_status', 'short'],
    ['note', 'text'],
    ['last_seen_at', 'time'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
};
const V5_INDEXES: Record<string, string[]> = {
  landscape_links: ['landscape_id', 'target_landscape_id'],
  instance_peers: [],
};

/** Schema version 6 additions (frozen): instance settings (roles, sharing). */
const V6_TABLES: Record<string, [string, ColumnKind][]> = {
  instance_settings: [
    ['id', 'longId'],
    ['setting_value', 'json'],
    ['updated_at', 'time'],
  ],
};
const V6_INDEXES: Record<string, string[]> = { instance_settings: [] };

/** Schema version 7 additions (frozen): the history of each landscape. */
const V7_TABLES: Record<string, [string, ColumnKind][]> = {
  landscape_commits: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['parent_id', 'nullableRef'],
    ['author_key', 'name'],
    ['author_name', 'name'],
    ['commit_message', 'text'],
    ['changes', 'longJson'],
    ['is_truncated', 'bool'],
    ['is_sealed', 'bool'],
    ['created_at', 'time'],
  ],
};
const V7_INDEXES: Record<string, string[]> = { landscape_commits: ['landscape_id'] };

/** Schema version 10 additions (frozen): zones on the system landscape. */
const V10_TABLES: Record<string, [string, ColumnKind][]> = {
  zones: [
    ['id', 'id'],
    ['landscape_id', 'ref'],
    ['name', 'name'],
    ['description', 'text'],
    ['zone_color', 'short'],
    ['object_ids', 'json'],
    ['created_at', 'time'],
    ['updated_at', 'time'],
  ],
};
const V10_INDEXES: Record<string, string[]> = { zones: ['landscape_id'] };

async function createTables(
  db: Kysely<any>,
  driver: SqlDriver,
  tables: Record<string, [string, ColumnKind][]>,
  indexes: Record<string, string[]>,
) {
  for (const [table, columns] of Object.entries(tables)) {
    let t = db.schema.createTable(table).ifNotExists();
    for (const [column, kind] of columns) {
      t = t.addColumn(column, sql.raw(columnType(kind, driver)) as any, (c) => {
        let b = c;
        if (kind === 'id' || kind === 'longId') b = b.primaryKey();
        if (kind !== 'nullableRef') b = b.notNull();
        return b;
      });
    }
    if (isMysqlLike(driver))
      t = t.modifyEnd(sql`default character set utf8mb4 collate utf8mb4_bin`);
    await t.execute();
    for (const column of indexes[table]!) {
      // MySQL has no CREATE INDEX IF NOT EXISTS; the migrator guarantees this runs once.
      let idx = db.schema.createIndex(`idx_${table}_${column}`).on(table).column(column);
      if (!isMysqlLike(driver)) idx = idx.ifNotExists();
      await idx.execute();
    }
  }
}

export const SQL_MIGRATIONS: SqlMigration[] = [
  {
    name: '0001_initial_schema',
    async up(db, driver) {
      await createTables(db, driver, V1_TABLES, V1_INDEXES);
    },
  },
  {
    // archlens 0.2: delivery view (environments, pipelines, deployments). New tables only.
    name: '0002_delivery',
    async up(db, driver) {
      await createTables(db, driver, V2_TABLES, V2_INDEXES);
    },
  },
  {
    // archlens 0.3: infrastructure (where things run). New table only.
    name: '0003_infrastructure',
    async up(db, driver) {
      await createTables(db, driver, V3_TABLES, V3_INDEXES);
    },
  },
  {
    // archlens 0.4: a pipeline can name a separate CD system. New column with a default, so
    // existing rows keep working unchanged.
    name: '0004_pipeline_deploy_provider',
    async up(db) {
      // Idempotent: MySQL/MariaDB cannot roll back DDL, so a re-run after an interrupted
      // upgrade must not fail on the column it already added.
      const tables = await db.introspection.getTables();
      const pipelines = tables.find((t) => t.name === 'pipelines');
      if (pipelines?.columns.some((c) => c.name === 'deploy_provider')) return;
      await db.schema
        .alterTable('pipelines')
        .addColumn('deploy_provider', sql.raw(columnType('name')) as any, (c) =>
          c.notNull().defaultTo(''),
        )
        .execute();
    },
  },
  {
    // archlens 0.5: links between landscapes, and connections to other archlens instances.
    // New tables only.
    name: '0005_landscape_links',
    async up(db, driver) {
      await createTables(db, driver, V5_TABLES, V5_INDEXES);
    },
  },
  {
    // archlens 0.6: roles and sharing settings. New table only.
    name: '0006_instance_settings',
    async up(db, driver) {
      await createTables(db, driver, V6_TABLES, V6_INDEXES);
    },
  },
  {
    // archlens 0.7: git-style history of every landscape. New table only.
    name: '0007_landscape_history',
    async up(db, driver) {
      await createTables(db, driver, V7_TABLES, V7_INDEXES);
    },
  },
  {
    // archlens 0.8: a connection line can be bent per diagram. New columns with a default
    // (0, 0: drawn automatically), so existing rows are unchanged. Idempotent, as 0004.
    name: '0008_connection_bends',
    async up(db) {
      const tables = await db.introspection.getTables();
      const table = tables.find((t) => t.name === 'diagram_connections');
      for (const column of ['bend_x', 'bend_y']) {
        if (table?.columns.some((c) => c.name === column)) continue;
        await db.schema
          .alterTable('diagram_connections')
          .addColumn(column, sql.raw(columnType('number')) as any, (c) => c.notNull().defaultTo(0))
          .execute();
      }
    },
  },
  {
    // archlens 0.9: an object can point at its code (repository, branch, folder). A nullable
    // text column (MySQL cannot give TEXT a default); NULL reads as "not bound". Idempotent.
    name: '0009_object_sources',
    async up(db) {
      const tables = await db.introspection.getTables();
      const table = tables.find((t) => t.name === 'model_objects');
      if (table?.columns.some((c) => c.name === 'code_source')) return;
      await db.schema
        .alterTable('model_objects')
        .addColumn('code_source', sql.raw(columnType('json')) as any)
        .execute();
    },
  },
  {
    // archlens 0.10: coloured zones that group systems (a system may be in several). New table only.
    name: '0010_zones',
    async up(db, driver) {
      await createTables(db, driver, V10_TABLES, V10_INDEXES);
    },
  },
  {
    // archlens 0.11: architecture rules on a landscape. A nullable text column (MySQL cannot give TEXT a
    // default); NULL reads as no rules. Idempotent.
    name: '0011_architecture_rules',
    async up(db) {
      const tables = await db.introspection.getTables();
      const table = tables.find((t) => t.name === 'landscapes');
      if (table?.columns.some((c) => c.name === 'rules')) return;
      await db.schema
        .alterTable('landscapes')
        .addColumn('rules', sql.raw(columnType('json')) as any)
        .execute();
    },
  },
  // Append new migrations here.
];

/** Sanity check used by tests: the current entity specs match the tables the migrations create. */
export const CURRENT_TABLES = ENTITY_NAMES.map((n) => ENTITY_SPECS[n].table);
