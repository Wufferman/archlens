import type {
  Connection,
  Diagram,
  DiagramConnection,
  DiagramObject,
  Flow,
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
}
export type EntityName = keyof EntityMap;
export type ScopedEntityName = Exclude<EntityName, 'landscapes'>;

export const ENTITY_NAMES: EntityName[] = [
  'landscapes',
  'objects',
  'connections',
  'diagrams',
  'diagramObjects',
  'diagramConnections',
  'flows',
];
export const SCOPED_ENTITY_NAMES: ScopedEntityName[] = ENTITY_NAMES.filter(
  (n): n is ScopedEntityName => n !== 'landscapes',
);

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

export interface LandscapeStore extends EntityStore<Landscape> {
  list(): Promise<Landscape[]>;
}

/** The operations available inside (and outside) a transaction. */
export interface RepositoryTx {
  landscapes: LandscapeStore;
  objects: ScopedStore<ModelObject>;
  connections: ScopedStore<Connection>;
  diagrams: ScopedStore<Diagram>;
  diagramObjects: ScopedStore<DiagramObject>;
  diagramConnections: ScopedStore<DiagramConnection>;
  flows: ScopedStore<Flow>;
}

/**
 * Storage abstraction used by `@archlens/core`. Every adapter (SQL via Kysely, MongoDB, IndexedDB,
 * memory) implements it and must pass the shared contract tests in `test/contract.ts`.
 */
export interface Repository extends RepositoryTx {
  readonly driver: DriverName;
  /** False only for MongoDB without a replica set (cascades then run as ordered, idempotent steps). */
  readonly supportsTransactions: boolean;
  /** Create/upgrade the schema (idempotent). */
  migrate(): Promise<void>;
  /** Run `fn` atomically. Nested calls are not supported. */
  transaction<T>(fn: (tx: RepositoryTx) => Promise<T>): Promise<T>;
  /** Cheap connectivity check (used by /api/health and the startup retry loop). */
  ping(): Promise<void>;
  close(): Promise<void>;
}
