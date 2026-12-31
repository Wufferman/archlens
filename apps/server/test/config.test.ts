import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { describeTarget, resolveAutoDriver } from '@archlens/storage/node';
import { loadServerConfig } from '../src/config';

describe('configuration', () => {
  it('finds the client behind proxies, which a caller from the internet cannot forge', async () => {
    const seen = async (setting: string | undefined, forwarded: string) => {
      const app = Fastify({ trustProxy: loadServerConfig({ TRUST_PROXY: setting }).trustProxy });
      app.get('/', async (req) => req.ip);
      return (await app.inject({ url: '/', headers: { 'x-forwarded-for': forwarded } })).body;
    };
    // Through the bundled nginx alone, and with another proxy in front of it.
    expect(await seen(undefined, '1.1.1.1, 203.0.113.7')).toBe('203.0.113.7');
    expect(await seen(undefined, '1.1.1.1, 203.0.113.7, 192.168.1.10')).toBe('203.0.113.7');
    expect(await seen('false', '203.0.113.7')).toBe('127.0.0.1');
    expect(await seen('true', '1.1.1.1, 203.0.113.7')).toBe('1.1.1.1');
    expect(() => loadServerConfig({ TRUST_PROXY: '1' })).toThrow(/not a number/);
  });

  it('defaults to SQLite with no configuration', () => {
    const c = loadServerConfig({});
    // Booleans, not the strings they are written as (a default on a transform is the parsed value in zod 4).
    expect(c.seedDemo).toBe(true);
    expect(c.mcp.enabled).toBe(true);
    expect(c.db.autoMigrate).toBe(true);
    expect(loadServerConfig({ SEED_DEMO: 'no', MCP_ENABLED: '0' })).toMatchObject({
      seedDemo: false,
      mcp: { enabled: false },
    });
    expect(c.db.driver).toBe('sqlite');
    expect(c.db.sqlitePath).toBe('/data/archlens.db');
    expect(c.port).toBe(3000);
    expect(c.backupDir).toBe('/data/backups');
    expect(c.db.autoMigrate).toBe(true);
  });

  it('infers the driver from DATABASE_URL', () => {
    expect(loadServerConfig({ DATABASE_URL: 'postgres://u:p@h:5432/db' }).db.driver).toBe(
      'postgres',
    );
    expect(loadServerConfig({ DATABASE_URL: 'postgresql://u:p@h/db' }).db.driver).toBe('postgres');
    expect(loadServerConfig({ DATABASE_URL: 'mysql://u:p@h/db' }).db.driver).toBe('mysql');
    expect(loadServerConfig({ DATABASE_URL: 'mariadb://u:p@h/db' }).db.driver).toBe('mariadb');
    expect(loadServerConfig({ DATABASE_URL: 'sqlite:///tmp/x.db' }).db.sqlitePath).toBe(
      '/tmp/x.db',
    );
  });

  it('builds a URL from split variables and reads DB_PASSWORD_FILE', () => {
    const c = loadServerConfig({
      DB_DRIVER: 'postgres',
      DB_HOST: 'db',
      DB_NAME: 'arch',
      DB_USER: 'me',
      DB_PASSWORD_FILE: new URL('./fixtures/password.txt', import.meta.url).pathname,
    });
    expect(c.db.url).toBe('postgres://me:s%40cret@db:5432/arch');
    expect(describeTarget(c.db)).toBe('db:5432');
  });

  it('rejects invalid configuration with clear messages', () => {
    expect(() => loadServerConfig({ DB_DRIVER: 'oracle' })).toThrow(/DB_DRIVER/);
    expect(() => loadServerConfig({ DATABASE_URL: 'redis://x' })).toThrow(/Cannot infer DB_DRIVER/);
    expect(() => loadServerConfig({ DB_DRIVER: 'postgres' })).toThrow(/needs DATABASE_URL/);
    expect(() => loadServerConfig({ DB_DRIVER: 'mysql', DATABASE_URL: 'postgres://x/y' })).toThrow(
      /does not match/,
    );
    expect(() => loadServerConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadServerConfig({ DB_AUTO_MIGRATE: 'maybe' })).toThrow(/DB_AUTO_MIGRATE/);
  });

  it('never exposes the password when describing the target', () => {
    const c = loadServerConfig({ DATABASE_URL: 'mysql://root:topsecret@db.example:3306/x' });
    expect(describeTarget(c.db)).not.toContain('topsecret');
  });

  it('DB_DRIVER=auto picks the reachable compose database or falls back to SQLite', async () => {
    const c = loadServerConfig({
      DB_DRIVER: 'auto',
      DB_AUTO_CANDIDATES:
        'postgres=postgres://a:b@postgres:5432/x, mariadb=mariadb://a:b@mariadb:3306/x',
    });
    expect(c.db.auto).toHaveLength(2);
    const onlyMariadb = (h: string) =>
      h === 'mariadb' ? Promise.resolve() : Promise.reject(new Error('nx'));
    expect((await resolveAutoDriver(c.db.auto!, onlyMariadb)).driver).toBe('mariadb');
    const none = () => Promise.reject(new Error('nx'));
    expect((await resolveAutoDriver(c.db.auto!, none)).driver).toBe('sqlite');
  });

  it('reads INSTANCE_NAME and PUBLIC_URL for connected instances, also with sign-in off', () => {
    const c = loadServerConfig({ INSTANCE_NAME: 'Team A', PUBLIC_URL: 'http://archlens-a/' });
    expect(c.instanceName).toBe('Team A');
    expect(c.publicUrl).toBe('http://archlens-a');
    expect(loadServerConfig({ BRAND_NAME: 'Acme' }).instanceName).toBe('Acme');
    expect(() => loadServerConfig({ PUBLIC_URL: 'ftp://x' })).toThrow(/PUBLIC_URL/);
  });
});
