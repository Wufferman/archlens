import type {
  Connection,
  Deployment,
  Diagram,
  DiagramConnection,
  DiagramObject,
  Environment,
  Flow,
  Zone,
  Host,
  Commit,
  InstanceSetting,
  LandscapeLink,
  Peer,
  Pipeline,
  Landscape,
  ModelObject,
} from '@archlens/model';

export const DRIVERS = [
  'sqlite',
  'postgres',
  'mysql',
  'mariadb',
  'mongodb',
  'indexeddb',
  'memory',
] as const;
export type DriverName = (typeof DRIVERS)[number];

export interface EntityMap {
  landscapes: Landscape;
  objects: ModelObject;
  connections: Connection;
  diagrams: Diagram;
  diagramObjects: DiagramObject;
  diagramConnections: DiagramConnection;
  flows: Flow;
  zones: Zone;
  environments: Environment;
  pipelines: Pipeline;
  deployments: Deployment;
  hosts: Host;
  landscapeLinks: LandscapeLink;
  /** Connected archlens instances (server only, not part of any landscape). */
  peers: Peer;
  /** Instance-wide settings: roles, sharing (server only, not part of any landscape). */
  settings: InstanceSetting;
  /** History of each landscape (git-style commits); not part of a landscape's snapshot. */
  commits: Commit;
}
export type EntityName = keyof EntityMap;
/** Entities that do not belong to a landscape. */
export type GlobalEntityName = 'landscapes' | 'peers' | 'settings';
export type ScopedEntityName = Exclude<EntityName, GlobalEntityName>;
/** Entities that make up a landscape's snapshot (everything scoped except its history). */
export type SnapshotEntityName = Exclude<ScopedEntityName, 'commits'>;

export const ENTITY_NAMES: EntityName[] = [
  'landscapes',
  'objects',
  'connections',
  'diagrams',
  'diagramObjects',
  'diagramConnections',
  'flows',
  'zones',
  'environments',
  'pipelines',
  'deployments',
  'hosts',
  'landscapeLinks',
  'peers',
  'settings',
  'commits',
];
export const SCOPED_ENTITY_NAMES: ScopedEntityName[] = ENTITY_NAMES.filter(
  (n): n is ScopedEntityName => n !== 'landscapes' && n !== 'peers' && n !== 'settings',
);

/** A landscape's history: commits are only ever added, listed newest first, or pruned. */
export interface CommitStore extends ScopedStore<Commit> {
  /** Newest first, at most `limit`, older than the commit `before` when given. */
  page(landscapeId: string, limit: number, before?: string): Promise<Commit[]>;
}

/** CRUD over one entity type. Rows are always complete entities (no partial updates). */
export interface EntityStore<T extends { id: string }> {
  get(id: string): Promise<T | undefined>;
  getMany(ids: string[]): Promise<T[]>;
  insert(rows: T[]): Promise<void>;
  /** Replace an existing row (matched by id). Returns false when it does not exist. */
  update(row: T): Promise<boolean>;
  delete(ids: string[]): Promise<void>;
}

export interface ScopedStore<T extends { id: string; landscapeId: string }> extends EntityStore<T> {
  /** All rows belonging to one landscape. */
  list(landscapeId: string): Promise<T[]>;
  deleteByLandscape(landscapeId: string): Promise<void>;
}

/** A store of records that belong to no landscape: list() returns them all. */
export interface GlobalStore<T extends { id: string }> extends EntityStore<T> {
  list(): Promise<T[]>;
}
export type LandscapeStore = GlobalStore<Landscape>;

/** The operations available inside (and outside) a transaction. */
export interface RepositoryTx {
  landscapes: LandscapeStore;
  objects: ScopedStore<ModelObject>;
  connections: ScopedStore<Connection>;
  diagrams: ScopedStore<Diagram>;
  diagramObjects: ScopedStore<DiagramObject>;
  diagramConnections: ScopedStore<DiagramConnection>;
  flows: ScopedStore<Flow>;
  zones: ScopedStore<Zone>;
  environments: ScopedStore<Environment>;
  pipelines: ScopedStore<Pipeline>;
  deployments: ScopedStore<Deployment>;
  hosts: ScopedStore<Host>;
  landscapeLinks: ScopedStore<LandscapeLink>;
  peers: GlobalStore<Peer>;
  settings: GlobalStore<InstanceSetting>;
  commits: CommitStore;
}

/** Where the database schema stands relative to this version of archlens. */
export interface SchemaStatus {
  /** Migrations (or schema versions) already applied, oldest first. */
  applied: string[];
  /** Migrations this version will apply. */
  pending: string[];
  /** Applied migrations this version does not know: the database was upgraded by a newer archlens. */
  unknown: string[];
  /** Whether the database already holds archlens data (decides whether a backup is needed). */
  hasData: boolean;
}

/**
 * Storage abstraction used by `@archlens/core`. Every adapter (SQL via Kysely, MongoDB, IndexedDB,
 * memory) implements it and must pass the shared contract tests in `test/contract.ts`.
 */
export interface Repository extends RepositoryTx {
  readonly driver: DriverName;
  /**
   * Browser adapters only: take in rows another tab already committed to the shared database,
   * updating in-memory state without writing them again.
   */
  applyExternal?(changes: {
    upsert: Partial<Record<EntityName, { id: string }[]>>;
    remove: Partial<Record<EntityName, string[]>>;
  }): Promise<void>;
  /** False only for MongoDB without a replica set (cascades then run as ordered, idempotent steps). */
  readonly supportsTransactions: boolean;
  /**
   * Create/upgrade the schema by applying pending migrations in order (idempotent). Migrations are
   * append-only and never drop data. Throws SchemaTooNewError when the database was migrated by a
   * newer version of archlens.
   */
  migrate(): Promise<void>;
  schemaStatus(): Promise<SchemaStatus>;
  /** Every archlens row as stored (schema-agnostic), keyed by table/collection — for backups. */
  dumpRaw(): Promise<Record<string, unknown[]>>;
  /** Run `fn` atomically. Nested calls are not supported. */
  transaction<T>(fn: (tx: RepositoryTx) => Promise<T>): Promise<T>;
  /** Cheap connectivity check (used by /api/health and the startup retry loop). */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export class SchemaTooNewError extends Error {
  constructor(readonly unknownMigrations: string[]) {
    super(
      `The database was upgraded by a newer version of archlens (unknown migrations: ${unknownMigrations.join(', ')}). ` +
        'Refusing to start so no data is lost: run the newer version, or restore a backup made before the upgrade.',
    );
    this.name = 'SchemaTooNewError';
  }
}
