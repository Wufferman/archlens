import { openDB, type IDBPDatabase } from 'idb';
import { emptyTables, MemoryRepository, type CommitSet, type Tables } from './memory';
import { ENTITY_NAMES, type EntityName, type Repository } from './types';

const DB_VERSION = 1;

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
    const db = await openDB(name, DB_VERSION, {
      upgrade(database) {
        for (const n of ENTITY_NAMES) {
          if (!database.objectStoreNames.contains(n)) {
            const store = database.createObjectStore(n, { keyPath: 'id' });
            if (n !== 'landscapes') store.createIndex('landscapeId', 'landscapeId');
          }
        }
      },
    });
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
  } catch {
    return { repo: new MemoryRepository({ driver: 'memory' }), persistent: false };
  }
}
