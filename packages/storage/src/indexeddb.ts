import { openDB, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { emptyTables, MemoryRepository, type CommitSet, type Tables } from './memory';
import { ENTITY_NAMES, SchemaTooNewError, type EntityName, type Repository } from './types';

/**
 * IndexedDB schema upgrades, keyed by the version they upgrade TO. Same policy as the server
 * migrations: APPEND-ONLY, never delete an object store that holds data, convert records in
 * place inside the upgrade transaction instead.
 */
function createStores(database: IDBPDatabase, names: readonly string[]) {
  for (const n of names) {
    if (!database.objectStoreNames.contains(n)) {
      const store = database.createObjectStore(n, { keyPath: 'id' });
      if (n !== 'landscapes') store.createIndex('landscapeId', 'landscapeId');
    }
  }
}

/** APPEND-ONLY browser schema upgrades, keyed by the version they create. */
type UpgradeTx = IDBPTransaction<unknown, string[], 'versionchange'>;
const IDB_UPGRADES: Record<number, (db: IDBPDatabase, tx: UpgradeTx) => void> = {
  1: (database) =>
    createStores(database, [
      'landscapes',
      'objects',
      'connections',
      'diagrams',
      'diagramObjects',
      'diagramConnections',
      'flows',
    ]),
  2: (database) => createStores(database, ['environments', 'pipelines', 'deployments']),
  3: (database) => createStores(database, ['hosts']),
  // Pipelines can name a separate CD system: give existing ones an empty value, in place.
  4: (_database, tx) => {
    void (async () => {
      let cursor = await tx.objectStore('pipelines').openCursor();
      while (cursor) {
        if (cursor.value.deployProvider === undefined)
          await cursor.update({ ...cursor.value, deployProvider: '' });
        cursor = await cursor.continue();
      }
    })();
  },
};
export const IDB_VERSION = Math.max(...Object.keys(IDB_UPGRADES).map(Number));

/**
 * Browser repository backed by IndexedDB (one object store per entity). All data is also held in
 * memory; each committed transaction is written to IndexedDB in a single IDB transaction before the
 * call resolves, so a page reload right after an edit keeps it.
 */
export class IndexedDbRepository extends MemoryRepository {
  private constructor(
    private readonly db: IDBPDatabase,
    initial: Tables,
  ) {
    super({ driver: 'indexeddb', initial, onCommit: (c) => persist(db, c) });
  }

  static async open(name = 'archlens'): Promise<IndexedDbRepository> {
    let db: IDBPDatabase;
    try {
      db = await openDB(name, IDB_VERSION, {
        upgrade(database, oldVersion, _newVersion, tx) {
          for (let v = oldVersion + 1; v <= IDB_VERSION; v++)
            IDB_UPGRADES[v]?.(database, tx as unknown as UpgradeTx);
        },
        // Another tab (or "Reset demo") wants to upgrade or delete the database: let it.
        blocking() {
          db.close();
        },
      });
    } catch (err) {
      if ((err as Error).name === 'VersionError') {
        throw new SchemaTooNewError([`browser database version newer than ${IDB_VERSION}`]);
      }
      throw err;
    }
    const tables = emptyTables();
    for (const n of ENTITY_NAMES) {
      const rows = (await db.getAll(n)) as { id: string }[];
      const map = tables[n] as Map<string, unknown>;
      for (const r of rows) map.set(r.id, r);
    }
    return new IndexedDbRepository(db, tables);
  }

  override async close(): Promise<void> {
    this.db.close();
  }
}

async function persist(db: IDBPDatabase, changes: CommitSet): Promise<void> {
  const names = ENTITY_NAMES.filter((n) => changes.puts[n]?.length || changes.deletes[n]?.length);
  if (!names.length) return;
  const tx = db.transaction(names, 'readwrite');
  const ops: Promise<unknown>[] = [];
  for (const n of names as EntityName[]) {
    const store = tx.objectStore(n);
    for (const id of changes.deletes[n] ?? []) ops.push(store.delete(id));
    for (const row of changes.puts[n] ?? []) ops.push(store.put(row));
  }
  ops.push(tx.done);
  await Promise.all(ops);
}

/** Delete the whole demo database (used by "Reset demo"). */
export async function deleteIndexedDb(name = 'archlens'): Promise<void> {
  const { deleteDB } = await import('idb');
  await deleteDB(name);
}

/**
 * Open the IndexedDB repository, or fall back to a purely in-memory one when IndexedDB is not
 * available (e.g. some private-browsing modes).
 */
export async function openBrowserRepository(
  name = 'archlens',
): Promise<{ repo: Repository; persistent: boolean }> {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB unavailable');
    return { repo: await IndexedDbRepository.open(name), persistent: true };
  } catch (err) {
    // Never silently replace data written by a newer version with an empty in-memory store.
    if (err instanceof SchemaTooNewError) throw err;
    return { repo: new MemoryRepository({ driver: 'memory' }), persistent: false };
  }
}
