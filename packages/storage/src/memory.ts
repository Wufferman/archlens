import type {
  DriverName,
  EntityMap,
  EntityName,
  EntityStore,
  LandscapeStore,
  GlobalStore,
  Repository,
  RepositoryTx,
  ScopedStore,
  CommitStore,
  SchemaStatus,
} from './types';
import { ENTITY_NAMES } from './types';

type Row = { id: string; landscapeId?: string };
export type Tables = { [K in EntityName]: Map<string, EntityMap[K]> };

/** Changes made by one committed transaction, per entity. */
export interface CommitSet {
  puts: { [K in EntityName]?: EntityMap[K][] };
  deletes: { [K in EntityName]?: string[] };
}

export function emptyTables(): Tables {
  return Object.fromEntries(ENTITY_NAMES.map((n) => [n, new Map()])) as unknown as Tables;
}

const clone = <T>(v: T): T => structuredClone(v);

/** Simple FIFO async mutex so that transactions run one at a time. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** A transaction overlay: reads fall through to committed tables, writes stay local until commit. */
class Overlay {
  readonly puts = new Map<EntityName, Map<string, Row>>();
  readonly deletes = new Map<EntityName, Set<string>>();
  constructor(private readonly base: Tables) {}

  private putMap(n: EntityName) {
    let m = this.puts.get(n);
    if (!m) this.puts.set(n, (m = new Map()));
    return m;
  }
  private delSet(n: EntityName) {
    let s = this.deletes.get(n);
    if (!s) this.deletes.set(n, (s = new Set()));
    return s;
  }

  get(n: EntityName, id: string): Row | undefined {
    if (this.deletes.get(n)?.has(id)) return undefined;
    return this.puts.get(n)?.get(id) ?? (this.base[n] as Map<string, Row>).get(id);
  }
  all(n: EntityName): Row[] {
    const out = new Map<string, Row>(this.base[n] as Map<string, Row>);
    for (const id of this.deletes.get(n) ?? []) out.delete(id);
    for (const [id, row] of this.puts.get(n) ?? []) out.set(id, row);
    return [...out.values()];
  }
  put(n: EntityName, row: Row) {
    this.deletes.get(n)?.delete(row.id);
    this.putMap(n).set(row.id, clone(row));
  }
  delete(n: EntityName, id: string) {
    this.puts.get(n)?.delete(id);
    if ((this.base[n] as Map<string, Row>).has(id)) this.delSet(n).add(id);
  }
  commitTo(tables: Tables): CommitSet {
    const set: CommitSet = { puts: {}, deletes: {} };
    for (const [n, ids] of this.deletes) {
      for (const id of ids) (tables[n] as Map<string, Row>).delete(id);
      (set.deletes as Record<string, string[]>)[n] = [...ids];
    }
    for (const [n, rows] of this.puts) {
      for (const [id, row] of rows) (tables[n] as Map<string, Row>).set(id, row);
      (set.puts as Record<string, Row[]>)[n] = [...rows.values()];
    }
    return set;
  }
}

function makeTx(ov: Overlay): RepositoryTx {
  const store = <K extends EntityName>(
    n: K,
  ): EntityStore<EntityMap[K]> & {
    list(landscapeId?: string): Promise<EntityMap[K][]>;
    deleteByLandscape(landscapeId: string): Promise<void>;
    page(landscapeId: string, limit: number, before?: string): Promise<EntityMap[K][]>;
  } => ({
    async get(id) {
      const r = ov.get(n, id);
      return r ? (clone(r) as EntityMap[K]) : undefined;
    },
    async getMany(ids) {
      return ids
        .map((id) => ov.get(n, id))
        .filter((r): r is Row => !!r)
        .map((r) => clone(r) as EntityMap[K]);
    },
    async list(landscapeId?: string) {
      const rows = ov.all(n);
      const filtered =
        landscapeId === undefined ? rows : rows.filter((r) => r.landscapeId === landscapeId);
      return filtered.map((r) => clone(r) as EntityMap[K]);
    },
    async insert(rows) {
      for (const r of rows) {
        if (ov.get(n, r.id)) throw new Error(`Duplicate id ${r.id} in ${n}`);
        ov.put(n, r);
      }
    },
    async update(row) {
      if (!ov.get(n, row.id)) return false;
      ov.put(n, row);
      return true;
    },
    async delete(ids) {
      for (const id of ids) ov.delete(n, id);
    },
    async deleteByLandscape(landscapeId) {
      for (const r of ov.all(n)) if (r.landscapeId === landscapeId) ov.delete(n, r.id);
    },
    async page(landscapeId: string, limit: number, before?: string) {
      return ov
        .all(n)
        .filter((r) => r.landscapeId === landscapeId && (!before || r.id < before))
        .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .slice(0, limit)
        .map((r) => clone(r) as EntityMap[K]);
    },
  });
  return {
    landscapes: store('landscapes') as unknown as LandscapeStore,
    objects: store('objects') as ScopedStore<EntityMap['objects']>,
    connections: store('connections') as ScopedStore<EntityMap['connections']>,
    diagrams: store('diagrams') as ScopedStore<EntityMap['diagrams']>,
    diagramObjects: store('diagramObjects') as ScopedStore<EntityMap['diagramObjects']>,
    diagramConnections: store('diagramConnections') as ScopedStore<EntityMap['diagramConnections']>,
    flows: store('flows') as ScopedStore<EntityMap['flows']>,
    zones: store('zones') as ScopedStore<EntityMap['zones']>,
    environments: store('environments') as ScopedStore<EntityMap['environments']>,
    pipelines: store('pipelines') as ScopedStore<EntityMap['pipelines']>,
    deployments: store('deployments') as ScopedStore<EntityMap['deployments']>,
    hosts: store('hosts') as ScopedStore<EntityMap['hosts']>,
    landscapeLinks: store('landscapeLinks') as ScopedStore<EntityMap['landscapeLinks']>,
    peers: store('peers') as unknown as GlobalStore<EntityMap['peers']>,
    settings: store('settings') as unknown as GlobalStore<EntityMap['settings']>,
    commits: store('commits') as unknown as CommitStore,
  };
}

export interface MemoryRepositoryOptions {
  driver?: DriverName;
  initial?: Tables;
  /** Called (and awaited) after a transaction's changes are applied; used for persistence. */
  onCommit?: (changes: CommitSet) => Promise<void>;
}

/**
 * In-memory repository. Transactions are serialized and applied atomically via an overlay.
 * Used directly in tests and as the fallback when IndexedDB is unavailable, and as the engine of
 * the IndexedDB adapter.
 */
export class MemoryRepository implements Repository {
  readonly driver: DriverName;
  readonly supportsTransactions = true;
  protected tables: Tables;
  private readonly mutex = new Mutex();
  private readonly onCommit?: (changes: CommitSet) => Promise<void>;
  private readonly direct: RepositoryTx;

  landscapes: LandscapeStore;
  objects: RepositoryTx['objects'];
  connections: RepositoryTx['connections'];
  diagrams: RepositoryTx['diagrams'];
  diagramObjects: RepositoryTx['diagramObjects'];
  diagramConnections: RepositoryTx['diagramConnections'];
  flows: RepositoryTx['flows'];
  zones: RepositoryTx['zones'];
  environments: RepositoryTx['environments'];
  pipelines: RepositoryTx['pipelines'];
  deployments: RepositoryTx['deployments'];
  hosts: RepositoryTx['hosts'];
  landscapeLinks: RepositoryTx['landscapeLinks'];
  peers: RepositoryTx['peers'];
  settings: RepositoryTx['settings'];
  commits: RepositoryTx['commits'];

  constructor(options: MemoryRepositoryOptions = {}) {
    this.driver = options.driver ?? 'memory';
    this.tables = options.initial ?? emptyTables();
    this.onCommit = options.onCommit;
    // Outside a transaction, reads hit committed state and each write is its own transaction.
    const reads = makeTx(new Overlay(this.tables));
    const wrap = <K extends keyof RepositoryTx>(k: K): RepositoryTx[K] => {
      const r = reads[k] as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const writes = new Set(['insert', 'update', 'delete', 'deleteByLandscape']);
      return new Proxy(r, {
        get: (target, prop: string) => {
          if (!writes.has(prop)) return target[prop];
          return (...args: unknown[]) =>
            this.transaction((tx) =>
              (tx[k] as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[prop]!(
                ...args,
              ),
            );
        },
      }) as unknown as RepositoryTx[K];
    };
    this.direct = {
      landscapes: wrap('landscapes'),
      objects: wrap('objects'),
      connections: wrap('connections'),
      diagrams: wrap('diagrams'),
      diagramObjects: wrap('diagramObjects'),
      diagramConnections: wrap('diagramConnections'),
      flows: wrap('flows'),
      zones: wrap('zones'),
      environments: wrap('environments'),
      pipelines: wrap('pipelines'),
      deployments: wrap('deployments'),
      hosts: wrap('hosts'),
      landscapeLinks: wrap('landscapeLinks'),
      peers: wrap('peers'),
      settings: wrap('settings'),
      commits: wrap('commits'),
    };
    this.landscapes = this.direct.landscapes;
    this.objects = this.direct.objects;
    this.connections = this.direct.connections;
    this.diagrams = this.direct.diagrams;
    this.diagramObjects = this.direct.diagramObjects;
    this.diagramConnections = this.direct.diagramConnections;
    this.flows = this.direct.flows;
    this.zones = this.direct.zones;
    this.environments = this.direct.environments;
    this.pipelines = this.direct.pipelines;
    this.deployments = this.direct.deployments;
    this.hosts = this.direct.hosts;
    this.landscapeLinks = this.direct.landscapeLinks;
    this.peers = this.direct.peers;
    this.settings = this.direct.settings;
    this.commits = this.direct.commits;
  }

  async migrate(): Promise<void> {}
  async schemaStatus(): Promise<SchemaStatus> {
    return { applied: [], pending: [], unknown: [], hasData: this.tables.landscapes.size > 0 };
  }
  async dumpRaw(): Promise<Record<string, unknown[]>> {
    return Object.fromEntries(
      ENTITY_NAMES.map((n) => [n, [...(this.tables[n] as Map<string, Row>).values()].map(clone)]),
    );
  }
  async ping(): Promise<void> {}
  async close(): Promise<void> {}

  /**
   * Take in rows another writer already committed (another browser tab sharing the same
   * IndexedDB database): update the in-memory state only, without persisting them again.
   */
  applyExternal(changes: {
    upsert: Partial<Record<EntityName, { id: string }[]>>;
    remove: Partial<Record<EntityName, string[]>>;
  }): Promise<void> {
    return this.mutex.run(async () => {
      for (const n of ENTITY_NAMES) {
        const table = this.tables[n] as Map<string, Row>;
        for (const id of changes.remove[n] ?? []) table.delete(id);
        for (const row of changes.upsert[n] ?? []) table.set(row.id, clone(row as Row));
      }
    });
  }

  transaction<T>(fn: (tx: RepositoryTx) => Promise<T>): Promise<T> {
    return this.mutex.run(async () => {
      const ov = new Overlay(this.tables);
      const result = await fn(makeTx(ov));
      // Apply to a copy first so a failing persistence hook leaves committed state untouched.
      const next = Object.fromEntries(
        ENTITY_NAMES.map((n) => [n, new Map(this.tables[n] as Map<string, Row>)]),
      ) as unknown as Tables;
      const changes = ov.commitTo(next);
      if (this.onCommit) await this.onCommit(changes);
      for (const n of ENTITY_NAMES) {
        (this.tables[n] as Map<string, Row>).clear();
        for (const [id, row] of next[n] as Map<string, Row>)
          (this.tables[n] as Map<string, Row>).set(id, row);
      }
      return result;
    });
  }
}
