import type { ClientSession, Db, MongoClient } from 'mongodb';
import { ENTITY_SPECS } from './spec';
import {
  ENTITY_NAMES,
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

type Doc = Record<string, unknown> & { _id: string };

const toDoc = (row: { id: string }): Doc => {
  const { id, ...rest } = row as Record<string, unknown> & { id: string };
  return { _id: id, ...rest };
};
const fromDoc = <T>(doc: Doc): T => {
  const { _id, ...rest } = doc;
  return { id: _id, ...rest } as T;
};

function store<K extends EntityName>(db: Db, name: K, session?: ClientSession) {
  type T = EntityMap[K];
  const col = db.collection<Doc>(ENTITY_SPECS[name].table);
  const opts = session ? { session } : {};
  return {
    async get(id: string) {
      const d = await col.findOne({ _id: id }, opts);
      return d ? fromDoc<T>(d) : undefined;
    },
    async getMany(ids: string[]) {
      return (await col.find({ _id: { $in: ids } }, opts).toArray()).map((d) => fromDoc<T>(d));
    },
    async list(landscapeId?: string) {
      const filter = landscapeId === undefined ? {} : { landscapeId };
      return (await col.find(filter, opts).sort({ _id: 1 }).toArray()).map((d) => fromDoc<T>(d));
    },
    async insert(rows: T[]) {
      if (rows.length) await col.insertMany(rows.map(toDoc), { ...opts, ordered: true });
    },
    async update(row: T) {
      const doc = toDoc(row);
      const res = await col.replaceOne({ _id: doc._id }, doc, opts);
      return res.matchedCount > 0;
    },
    async delete(ids: string[]) {
      if (ids.length) await col.deleteMany({ _id: { $in: ids } }, opts);
    },
    async deleteByLandscape(landscapeId: string) {
      await col.deleteMany({ landscapeId }, opts);
    },
    async page(landscapeId: string, limit: number, before?: string) {
      const filter = before ? { landscapeId, _id: { $lt: before } } : { landscapeId };
      return (await col.find(filter, opts).sort({ _id: -1 }).limit(limit).toArray()).map((d) =>
        fromDoc<T>(d),
      );
    },
  };
}

function makeTx(db: Db, session?: ClientSession): RepositoryTx {
  return {
    landscapes: store(db, 'landscapes', session) as unknown as LandscapeStore,
    objects: store(db, 'objects', session) as ScopedStore<EntityMap['objects']>,
    connections: store(db, 'connections', session) as ScopedStore<EntityMap['connections']>,
    diagrams: store(db, 'diagrams', session) as ScopedStore<EntityMap['diagrams']>,
    diagramObjects: store(db, 'diagramObjects', session) as ScopedStore<
      EntityMap['diagramObjects']
    >,
    diagramConnections: store(db, 'diagramConnections', session) as ScopedStore<
      EntityMap['diagramConnections']
    >,
    flows: store(db, 'flows', session) as ScopedStore<EntityMap['flows']>,
    zones: store(db, 'zones', session) as ScopedStore<EntityMap['zones']>,
    environments: store(db, 'environments', session) as ScopedStore<EntityMap['environments']>,
    pipelines: store(db, 'pipelines', session) as ScopedStore<EntityMap['pipelines']>,
    deployments: store(db, 'deployments', session) as ScopedStore<EntityMap['deployments']>,
    hosts: store(db, 'hosts', session) as ScopedStore<EntityMap['hosts']>,
    landscapeLinks: store(db, 'landscapeLinks', session) as ScopedStore<
      EntityMap['landscapeLinks']
    >,
    peers: store(db, 'peers', session) as unknown as GlobalStore<EntityMap['peers']>,
    settings: store(db, 'settings', session) as unknown as GlobalStore<EntityMap['settings']>,
    commits: store(db, 'commits', session) as unknown as CommitStore,
  };
}

/** Field names (camelCase, as stored in documents) that get an index. */
const MONGO_INDEXES: Record<EntityName, string[]> = {
  landscapes: [],
  objects: ['landscapeId', 'parentId'],
  connections: ['landscapeId', 'originId', 'targetId'],
  diagrams: ['landscapeId', 'scopeObjectId'],
  diagramObjects: ['landscapeId', 'diagramId', 'objectId'],
  diagramConnections: ['landscapeId', 'diagramId', 'connectionId'],
  flows: ['landscapeId', 'diagramId'],
  zones: ['landscapeId'],
  environments: ['landscapeId'],
  pipelines: ['landscapeId'],
  deployments: ['landscapeId', 'environmentId', 'objectId'],
  hosts: ['landscapeId', 'parentId'],
  landscapeLinks: ['landscapeId', 'targetLandscapeId'],
  peers: [],
  settings: [],
  commits: ['landscapeId'],
};

/** Collections that existed in schema version 1 (frozen). */
const V1_ENTITIES: EntityName[] = [
  'landscapes',
  'objects',
  'connections',
  'diagrams',
  'diagramObjects',
  'diagramConnections',
  'flows',
];

/**
 * MongoDB schema migrations. Same policy as the SQL list: APPEND-ONLY, never edit a released
 * entry, never lose data. The applied version is stored in `archlens_meta` ({_id: 'schema'}).
 */
export const MONGO_MIGRATIONS: { version: number; name: string; up(db: Db): Promise<void> }[] = [
  {
    version: 1,
    name: '0001_indexes',
    async up(db) {
      for (const name of V1_ENTITIES) {
        const col = db.collection(ENTITY_SPECS[name].table);
        for (const field of MONGO_INDEXES[name]) await col.createIndex({ [field]: 1 });
      }
    },
  },
  {
    version: 2,
    name: '0002_delivery',
    async up(db) {
      // Collections are created on first insert; only the indexes need creating.
      for (const name of ['environments', 'pipelines', 'deployments'] as const) {
        const col = db.collection(ENTITY_SPECS[name].table);
        for (const field of MONGO_INDEXES[name]) await col.createIndex({ [field]: 1 });
      }
    },
  },
  {
    version: 3,
    name: '0003_infrastructure',
    async up(db) {
      const col = db.collection(ENTITY_SPECS.hosts.table);
      for (const field of MONGO_INDEXES.hosts) await col.createIndex({ [field]: 1 });
    },
  },
  {
    version: 4,
    name: '0004_pipeline_deploy_provider',
    async up(db) {
      await db
        .collection(ENTITY_SPECS.pipelines.table)
        .updateMany({ deployProvider: { $exists: false } }, { $set: { deployProvider: '' } });
    },
  },
  {
    version: 5,
    name: '0005_landscape_links',
    async up(db) {
      const col = db.collection(ENTITY_SPECS.landscapeLinks.table);
      for (const field of MONGO_INDEXES.landscapeLinks) await col.createIndex({ [field]: 1 });
    },
  },
  {
    // Instance settings (roles, sharing): a new collection, created on first write.
    version: 6,
    name: '0006_instance_settings',
    async up() {},
  },
  {
    // History of each landscape.
    version: 7,
    name: '0007_landscape_history',
    async up(db) {
      const col = db.collection(ENTITY_SPECS.commits.table);
      for (const field of MONGO_INDEXES.commits) await col.createIndex({ [field]: 1 });
    },
  },
  {
    // Connection lines can be bent per diagram: existing ones are drawn automatically.
    version: 8,
    name: '0008_connection_bends',
    async up(db) {
      await db
        .collection(ENTITY_SPECS.diagramConnections.table)
        .updateMany({ bendX: { $exists: false } }, { $set: { bendX: 0, bendY: 0 } });
    },
  },
  {
    // Objects can point at their code: existing ones are not bound.
    version: 9,
    name: '0009_object_sources',
    async up(db) {
      await db
        .collection(ENTITY_SPECS.objects.table)
        .updateMany(
          { source: { $exists: false } },
          { $set: { source: { repo: '', ref: '', path: '' } } },
        );
    },
  },
  {
    // Zones on the system landscape.
    version: 10,
    name: '0010_zones',
    async up(db) {
      const col = db.collection(ENTITY_SPECS.zones.table);
      for (const field of MONGO_INDEXES.zones) await col.createIndex({ [field]: 1 });
    },
  },
  {
    // Architecture rules on a landscape: existing ones have none.
    version: 11,
    name: '0011_architecture_rules',
    async up(db) {
      await db
        .collection(ENTITY_SPECS.landscapes.table)
        .updateMany({ rules: { $exists: false } }, { $set: { rules: [] } });
    },
  },
];
export const MONGO_SCHEMA_VERSION = MONGO_MIGRATIONS[MONGO_MIGRATIONS.length - 1]!.version;
type Meta = { _id: string; version: number };

/**
 * MongoDB repository: one collection per entity. Uses multi-document transactions when the server
 * is a replica set or sharded cluster; on a standalone server, `transaction()` runs the callback
 * without a session, and core applies cascades in an ordered, idempotent way.
 */
export class MongoRepository implements Repository {
  readonly driver = 'mongodb' as const;
  supportsTransactions = false;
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
  private readonly db: Db;

  constructor(
    private readonly client: MongoClient,
    dbName?: string,
  ) {
    this.db = client.db(dbName);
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

  /** Detect transaction support (replica set or mongos). Call after connecting. */
  async detectCapabilities(): Promise<void> {
    const hello = (await this.db.admin().command({ hello: 1 })) as {
      setName?: string;
      msg?: string;
    };
    this.supportsTransactions = !!hello.setName || hello.msg === 'isdbgrid';
  }

  private async storedVersion(): Promise<number> {
    const meta = await this.db.collection<Meta>('archlens_meta').findOne({ _id: 'schema' });
    return meta?.version ?? 0;
  }

  async schemaStatus(): Promise<SchemaStatus> {
    const version = await this.storedVersion();
    const unknown: string[] = [];
    for (let v = MONGO_SCHEMA_VERSION + 1; v <= version; v++) unknown.push(`mongo schema v${v}`);
    const hasData = !!(await this.db.collection(ENTITY_SPECS.landscapes.table).findOne({}));
    return {
      applied: MONGO_MIGRATIONS.filter((m) => m.version <= version).map((m) => m.name),
      pending: MONGO_MIGRATIONS.filter((m) => m.version > version).map((m) => m.name),
      unknown,
      hasData,
    };
  }

  async migrate(): Promise<void> {
    const version = await this.storedVersion();
    if (version > MONGO_SCHEMA_VERSION) {
      throw new SchemaTooNewError([
        `mongo schema v${version} (this version knows v${MONGO_SCHEMA_VERSION})`,
      ]);
    }
    for (const m of MONGO_MIGRATIONS) {
      if (m.version <= version) continue;
      await m.up(this.db); // each step is idempotent (createIndex etc.)
      await this.db
        .collection<Meta>('archlens_meta')
        .updateOne({ _id: 'schema' }, { $max: { version: m.version } }, { upsert: true });
    }
  }

  async dumpRaw(): Promise<Record<string, unknown[]>> {
    const out: Record<string, unknown[]> = {};
    for (const name of [...ENTITY_NAMES.map((n) => ENTITY_SPECS[n].table), 'archlens_meta']) {
      out[name] = await this.db.collection(name).find({}).toArray();
    }
    return out;
  }

  async transaction<T>(fn: (tx: RepositoryTx) => Promise<T>): Promise<T> {
    if (!this.supportsTransactions) return fn(makeTx(this.db));
    const session = this.client.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await fn(makeTx(this.db, session));
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  async ping(): Promise<void> {
    await this.db.command({ ping: 1 });
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
