/** The browser's IndexedDB with promises instead of events. */

export const asPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** Resolves when everything asked for in the transaction is written. */
export const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('The browser stopped the write'));
  });

export interface OpenHandlers {
  /** Runs when the database is new (`from` is 0) or older, inside the upgrade's transaction. */
  upgrade?: (db: IDBDatabase, from: number, tx: IDBTransaction) => void;
  /** Another tab has the older database open, and has not closed it when asked. */
  blocked?: () => void;
}

export function openDatabase(
  name: string,
  version?: number,
  { upgrade, blocked }: OpenHandlers = {},
): Promise<IDBDatabase> {
  const request = indexedDB.open(name, version);
  request.onupgradeneeded = (e) => upgrade?.(request.result, e.oldVersion, request.transaction!);
  request.onblocked = () => blocked?.();
  return asPromise(request);
}

/** Changes every record of a store in an upgrade. `change` gives the new record, or null to leave it. */
export function changeEach(
  tx: IDBTransaction,
  store: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- records of older versions have no type
  change: (record: any) => object | null,
) {
  if (!tx.objectStoreNames.contains(store)) return;
  const request = tx.objectStore(store).openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const next = change(cursor.value);
    if (next) cursor.update(next);
    cursor.continue();
  };
}
