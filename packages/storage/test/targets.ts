import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'fake-indexeddb/auto';
import { IndexedDbRepository } from '../src/indexeddb';
import { MemoryRepository } from '../src/memory';
import { connectWithRetry } from '../src/node';
import type { Repository } from '../src/types';
import { envUrl, type ContractTarget } from './contract';

let dbCounter = 0;

/** Every adapter the current environment can test. SQLite, memory and IndexedDB always run. */
export function contractTargets(): ContractTarget[] {
  const targets: ContractTarget[] = [];
  const sqlitePath = () => join(mkdtempSync(join(tmpdir(), 'archlens-')), 'test.db');
  targets.push({
    name: 'sqlite',
    create: () =>
      connectWithRetry({
        driver: 'sqlite',
        sqlitePath: sqlitePath(),
        autoMigrate: true,
        connectTimeoutMs: 5000,
      }),
  });
  targets.push({ name: 'memory', create: async () => new MemoryRepository() });
  targets.push({
    name: 'indexeddb (fake-indexeddb)',
    create: async () => IndexedDbRepository.open(`contract-${process.pid}-${dbCounter++}`),
  });
  const idbName = `contract-reopen-${process.pid}`;
  targets.push({
    name: 'indexeddb reopen',
    create: async () => IndexedDbRepository.open(idbName),
    reopen: async (repo: Repository) => {
      await repo.close();
      return IndexedDbRepository.open(idbName);
    },
  });
  const net: [string, 'postgres' | 'mysql' | 'mariadb' | 'mongodb'][] = [
    ['TEST_POSTGRES_URL', 'postgres'],
    ['TEST_MYSQL_URL', 'mysql'],
    ['TEST_MARIADB_URL', 'mariadb'],
    ['TEST_MONGODB_URL', 'mongodb'],
  ];
  for (const [env, driver] of net) {
    const url = envUrl(env);
    if (!url) continue;
    targets.push({
      name: driver,
      create: () => connectWithRetry({ driver, url, autoMigrate: true, connectTimeoutMs: 60_000 }),
    });
  }
  return targets;
}
