import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { FORBIDDEN_IN_BROWSER } from '../vite.config';

describe('browser bundle stays free of Node database drivers', () => {
  it('forbids every server driver', () => {
    for (const m of ['pg', 'mysql2', 'better-sqlite3', 'mongodb', '@archlens/storage/node']) {
      expect(FORBIDDEN_IN_BROWSER).toContain(m);
    }
  });

  it('browser entry point of @archlens/storage imports no drivers', () => {
    const files = ['browser.ts', 'memory.ts', 'indexeddb.ts', 'types.ts'];
    for (const f of files) {
      const src = readFileSync(
        new URL(`../../../packages/storage/src/${f}`, import.meta.url),
        'utf8',
      );
      for (const m of ['pg', 'mysql2', 'better-sqlite3', 'mongodb', 'kysely', 'node:']) {
        expect(src).not.toMatch(new RegExp(`from '${m}`));
      }
    }
  });

  it('a built bundle (if present) contains no driver code', () => {
    const dir = new URL('../dist/assets/', import.meta.url);
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const src = readFileSync(new URL(f, dir), 'utf8');
      expect(src).not.toMatch(/better-sqlite3|pg-protocol|mysql2\/promise|MongoClient/);
    }
  });
});
