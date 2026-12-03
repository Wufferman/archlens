// Browser-safe entry point: no Node.js or database-driver imports allowed here.
export * from './types';
export { MemoryRepository, emptyTables, type CommitSet, type Tables } from './memory';
export {
  IndexedDbRepository,
  openBrowserRepository,
  deleteIndexedDb,
  DatabaseBlockedError,
  type BrowserOpenOptions,
} from './indexeddb';
