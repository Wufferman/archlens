import { asPromise, changeEach, finished, openDatabase } from './idb';
import { emptyTables, MemoryRepository, type CommitSet, type Tables } from './memory';
import { ENTITY_NAMES, SchemaTooNewError, type EntityName, type Repository } from './types';

/**
 * IndexedDB schema upgrades, keyed by the version they upgrade TO. Same policy as the server
 * migrations: APPEND-ONLY, never delete an object store that holds data, convert records in
 * place inside the upgrade transaction instead.
 */
function createStores(database: IDBDatabase, names: readonly string[]) {
  for (const n of names) {
    if (!database.objectStoreNames.contains(n)) {
      const store = database.createObjectStore(n, { keyPath: 'id' });
      if (n !== 'landscapes' && n !== 'peers' && n !== 'settings')
        store.createIndex('landscapeId', 'landscapeId');
    }
  }
}

/** APPEND-ONLY browser schema upgrades, keyed by the version they create. */
const IDB_UPGRADES: Record<number, (db: IDBDatabase, tx: IDBTransaction) => void> = {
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
  4: (_database, tx) =>
    changeEach(tx, 'pipelines', (r) =>
      r.deployProvider === undefined ? { ...r, deployProvider: '' } : null,
    ),
  // Links between landscapes (and the peers store, unused in the browser, kept for symmetry).
  5: (database) => createStores(database, ['landscapeLinks', 'peers']),
  // Instance settings (roles, sharing; used by the server only, kept for symmetry).
  6: (database) => createStores(database, ['settings']),
  // History of each landscape (indexed by landscapeId).
  7: (database) => createStores(database, ['commits']),
  // Connection lines can be bent per diagram: existing ones are drawn automatically.
  8: (_database, tx) =>
    changeEach(tx, 'diagramConnections', (r) =>
      r.bendX === undefined ? { ...r, bendX: 0, bendY: 0 } : null,
    ),
  // Objects can point at their code: existing ones are not bound.
  9: (_database, tx) =>
    changeEach(tx, 'objects', (r) =>
      r.source === undefined ? { ...r, source: { repo: '', ref: '', path: '' } } : null,
    ),
  // Zones on the system landscape.
  10: (database) => createStores(database, ['zones']),
  // Architecture rules on a landscape: existing ones have none.
  11: (_database, tx) =>
    changeEach(tx, 'landscapes', (r) => (r.rules === undefined ? { ...r, rules: [] } : null)),
};
export const IDB_VERSION = Math.max(...Object.keys(IDB_UPGRADES).map(Number));

export interface BrowserOpenOptions {
  /** How long to wait for other tabs to release the database before giving up (ms). */
  blockedTimeoutMs?: number;
  /** Upper bound for the whole open, upgrade included (ms). */
  openTimeoutMs?: number;
  /** Called when another tab upgrades or deletes the database: this tab is now out of date. */
  onVersionChange?: () => void;
}

/** Another tab running an older version keeps the browser database open, so it cannot upgrade. */
export class DatabaseBlockedError extends Error {
  constructor() {
    super(
      'Another tab or window is still running an older version of archlens and keeps its ' +
        'browser database open. Close the other archlens tabs (on a phone: close the old tab in ' +
        'the tab switcher), then reload this page.',
    );
    this.name = 'DatabaseBlockedError';
  }
}

/**
 * Browser repository backed by IndexedDB (one object store per entity). All data is also held in
 * memory; each committed transaction is written to IndexedDB in a single IDB transaction before the
 * call resolves, so a page reload right after an edit keeps it.
 */
export class IndexedDbRepository extends MemoryRepository {
  private constructor(
    private readonly db: IDBDatabase,
    initial: Tables,
  ) {
    super({ driver: 'indexeddb', initial, onCommit: (c) => persist(db, c) });
  }

  static async open(
    name = 'archlens',
    options: BrowserOpenOptions = {},
  ): Promise<IndexedDbRepository> {
    let db: IDBDatabase;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Rejects only when an upgrade stays blocked (an old tab keeps the database open): without
    // this the open request waits forever and the app never gets past its loading screen.
    let onBlocked: () => void = () => {};
    const blocked = new Promise<never>((_, reject) => {
      const fail = () => reject(new DatabaseBlockedError());
      // Requests queued behind a still-pending one never see "blocked": cap the whole open too.
      timer = setTimeout(fail, options.openTimeoutMs ?? 20_000);
      let seen = false;
      onBlocked = () => {
        if (seen) return;
        seen = true;
        clearTimeout(timer);
        timer = setTimeout(fail, options.blockedTimeoutMs ?? 4000);
      };
    });
    try {
      const opening = openDatabase(name, IDB_VERSION, {
        upgrade(database, from, tx) {
          for (let v = from + 1; v <= IDB_VERSION; v++) IDB_UPGRADES[v]?.(database, tx);
        },
        blocked: () => onBlocked(),
      });
      db = await Promise.race([opening, blocked]).catch((err: unknown) => {
        // Given up: when the browser opens it after all, do not keep it from other tabs.
        void opening.then(
          (late) => late.close(),
          () => undefined,
        );
        throw err;
      });
    } catch (err) {
      if ((err as Error).name === 'VersionError') {
        throw new SchemaTooNewError([`browser database version newer than ${IDB_VERSION}`]);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    // A newer version (in another tab) or "Reset demo" wants to upgrade or delete the database: let it, and
    // tell this tab it is out of date.
    db.onversionchange = () => {
      db.close();
      options.onVersionChange?.();
    };
    const tables = emptyTables();
    for (const n of ENTITY_NAMES) {
      const rows = (await asPromise(db.transaction(n).objectStore(n).getAll())) as { id: string }[];
      const map = tables[n] as Map<string, unknown>;
      for (const r of rows) map.set(r.id, r);
    }
    return new IndexedDbRepository(db, tables);
  }

  override async close(): Promise<void> {
    this.db.close();
  }
}

async function persist(db: IDBDatabase, changes: CommitSet): Promise<void> {
  const names = ENTITY_NAMES.filter((n) => changes.puts[n]?.length || changes.deletes[n]?.length);
  if (!names.length) return;
  const tx = db.transaction(names, 'readwrite');
  for (const n of names as EntityName[]) {
    const store = tx.objectStore(n);
    for (const id of changes.deletes[n] ?? []) store.delete(id);
    for (const row of changes.puts[n] ?? []) store.put(row);
  }
  await finished(tx);
}

/** Delete the whole demo database (used by "Reset demo"). */
export async function deleteIndexedDb(name = 'archlens'): Promise<void> {
  await asPromise(indexedDB.deleteDatabase(name));
}

/**
 * Open the IndexedDB repository, or fall back to a purely in-memory one when IndexedDB is not
 * available (e.g. some private-browsing modes).
 */
export async function openBrowserRepository(
  name = 'archlens',
  options: BrowserOpenOptions = {},
): Promise<{ repo: Repository; persistent: boolean }> {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB unavailable');
    return { repo: await IndexedDbRepository.open(name, options), persistent: true };
  } catch (err) {
    // Never silently replace data written by a newer version with an empty in-memory store,
    // and never hide data an old tab holds open behind an empty one.
    if (err instanceof SchemaTooNewError || err instanceof DatabaseBlockedError) throw err;
    return { repo: new MemoryRepository({ driver: 'memory' }), persistent: false };
  }
}
