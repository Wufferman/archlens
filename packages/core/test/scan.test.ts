import { describe, expect, it } from 'vitest';
import { SnapshotBuilder, planSync } from '@archlens/model';
import {
  componentFolders,
  createGitService,
  filesToRead,
  GITHUB_COM,
  humanize,
  proposeFromScan,
  scanFacts,
  targetOf,
  TtlCache,
} from '../src';

/** A small polyglot monorepo. */
const REPO: Record<string, string> = {
  'package.json': JSON.stringify({
    name: 'webshop',
    private: true,
    workspaces: ['apps/*', 'packages/*'],
  }),
  'apps/storefront/package.json': JSON.stringify({
    name: '@acme/storefront',
    scripts: { dev: 'vite', build: 'vite build' },
    dependencies: { react: '^19', '@acme/ui-kit': 'workspace:*' },
    devDependencies: { typescript: '^5' },
  }),
  'apps/storefront/src/main.tsx': "import { Button } from '@acme/ui-kit';\n",
  'apps/storefront/.env.example': 'VITE_API_URL=http://orders-api:8080\n',
  'packages/ui-kit/package.json': JSON.stringify({ name: '@acme/ui-kit', description: 'Buttons' }),
  'packages/ui-kit/src/index.ts': 'export {}',
  'services/orders/package.json': JSON.stringify({
    name: 'orders-api',
    description: 'Takes orders',
    scripts: { start: 'node dist/main.js' },
    dependencies: { fastify: '^5', pg: '^8' },
  }),
  'services/orders/Dockerfile': 'FROM node:22 AS build\nRUN x\nFROM node:22-slim\nCMD ["node"]\n',
  'services/orders/openapi.yaml': 'openapi: 3.0.0\ninfo:\n  title: Orders\npaths:\n  /orders: {}\n',
  'services/orders/src/http/routes.ts':
    "import { place } from '../orders/place';\nimport { db } from '../db/client';\n",
  'services/orders/src/http/server.ts': "import './routes';\n",
  'services/orders/src/orders/place.ts': "import { db } from '../db/client';\n",
  'services/orders/src/orders/cancel.ts': "import { place } from './place';\n",
  'services/orders/src/db/client.ts': "import pg from 'pg';\n",
  'services/orders/src/db/schema.ts': '',
  'services/orders/src/orders/place.test.ts': "import { x } from '../http/routes';\n",
  'services/billing/go.mod':
    'module github.com/acme/billing\n\nrequire github.com/gin-gonic/gin v1.9.0\n',
  'services/billing/main.go': 'package main',
  'services/billing/Dockerfile': 'FROM golang:1.23\n',
  'docker-compose.yml': [
    'services:',
    '  orders-api:',
    '    build: ./services/orders',
    '    environment:',
    '      DATABASE_URL: postgres://app:secret@orders-db:5432/orders',
    '      BILLING_URL: http://billing:8080',
    '      STRIPE_URL: https://api.stripe.com',
    '    depends_on: [orders-db, cache]',
    '  billing:',
    '    build:',
    '      context: services/billing',
    '    environment:',
    '      - AMQP_URL=amqp://mq',
    '  orders-db:',
    '    image: postgres:16',
    '  cache:',
    '    image: redis:7-alpine',
    '  mq:',
    '    image: rabbitmq:3-management',
  ].join('\n'),
  '.github/workflows/deploy.yml': [
    'name: Deploy orders',
    'on:',
    '  push:',
    '    branches: [main]',
    '    paths: ["services/orders/**"]',
    'jobs:',
    '  prod:',
    '    environment: production',
    '    runs-on: ubuntu-latest',
  ].join('\n'),
  CODEOWNERS: '* @acme/platform\n/services/billing/ @acme/payments\n',
  'node_modules/x/package.json': '{"name":"x","scripts":{"start":"x"}}',
};
const PATHS = Object.keys(REPO);

const facts = (root = '', components = false) =>
  scanFacts({ root, paths: PATHS, read: (p) => REPO[p], repoName: 'webshop', components });

describe('scanFacts', () => {
  it('finds apps, stores, libraries and their technologies', () => {
    const f = facts();
    const by = Object.fromEntries(f.units.map((u) => [u.name, u]));
    expect(Object.keys(by).sort()).toEqual(
      ['billing', 'cache', 'mq', 'orders-api', 'orders-db', 'storefront', 'ui-kit'].sort(),
    );
    expect(by['storefront']).toMatchObject({ kind: 'app', path: 'apps/storefront' });
    expect(by['storefront']!.technologies).toEqual(expect.arrayContaining(['TypeScript', 'React']));
    expect(by['ui-kit']).toMatchObject({ kind: 'library', description: 'Buttons' });
    expect(by['orders-api']).toMatchObject({
      kind: 'app',
      path: 'services/orders',
      description: 'Takes orders',
    });
    expect(by['orders-api']!.technologies).toEqual(
      expect.arrayContaining(['Fastify', 'Node.js', 'Docker', 'REST']),
    );
    expect(by['billing']!.technologies).toEqual(expect.arrayContaining(['Go', 'Gin']));
    expect(by['billing']!.owners).toEqual(['@acme/payments']);
    expect(by['orders-api']!.owners).toEqual(['@acme/platform']);
    expect(by['orders-db']).toMatchObject({ kind: 'store', technologies: ['PostgreSQL'] });
    expect(by['cache']!.technologies).toEqual(['Redis']);
    expect(f.units.some((u) => u.name === 'x')).toBe(false); // node_modules
  });

  it('finds connections from compose, env and depends_on, with evidence', () => {
    const f = facts();
    const name = (k: string) =>
      k.startsWith('host:') ? k : f.units.find((u) => `unit:${u.key}` === k || u.key === k)?.name;
    const links = f.links.map((l) => `${name(l.from)} → ${name(l.to)} ${l.technology}`).sort();
    expect(links).toEqual(
      [
        'billing → mq AMQP',
        'orders-api → billing HTTP',
        'orders-api → cache Redis',
        'orders-api → host:api.stripe.com HTTPS',
        'orders-api → orders-db PostgreSQL',
        'storefront → orders-api HTTP',
      ].sort(),
    );
    const db = f.links.find((l) => l.technology === 'PostgreSQL')!;
    expect(db.evidence).toMatchObject({ file: 'docker-compose.yml', line: 5 });
  });

  it('finds CI pipelines', () => {
    expect(facts().pipelines).toEqual([
      expect.objectContaining({
        name: 'Deploy orders',
        provider: 'GitHub Actions',
        branches: ['main'],
        environments: ['production'],
        paths: ['services/orders'],
      }),
    ]);
  });

  it('finds components and imports inside one app', () => {
    const f = facts('services/orders', true);
    expect(f.components.map((c) => c.name)).toEqual(['db', 'http', 'orders']);
    const links = f.componentLinks.map((l) => `${l.from} → ${l.to} ×${l.count}`).sort();
    expect(links).toEqual([
      'services/orders/src/http → services/orders/src/db ×1',
      'services/orders/src/http → services/orders/src/orders ×1',
      'services/orders/src/orders → services/orders/src/db ×1',
    ]);
  });

  it('descends into Java package folders and resolves package imports', () => {
    const paths = [
      'pom.xml',
      'src/main/java/com/acme/shop/App.java',
      'src/main/java/com/acme/shop/orders/OrderService.java',
      'src/main/java/com/acme/shop/orders/Order.java',
      'src/main/java/com/acme/shop/billing/Invoice.java',
      'src/main/java/com/acme/shop/billing/Biller.java',
    ];
    expect(componentFolders(paths, '').roots).toEqual(['src/main/java/com/acme/shop']);
    const read = (p: string) =>
      p.endsWith('Biller.java')
        ? 'package com.acme.shop.billing;\nimport com.acme.shop.orders.Order;\n'
        : '';
    const f = scanFacts({ root: '', paths, read, repoName: 'shop', components: true });
    expect(
      f.componentLinks.map((l) => `${l.from.split('/').at(-1)} → ${l.to.split('/').at(-1)}`),
    ).toEqual(['billing → orders']);
  });

  it('links components by the types they use, without imports (C# DI, Blazor @inject)', () => {
    const files: Record<string, string> = {
      'Shop.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
      'Controllers/OrdersController.cs':
        'namespace Shop;\n// OrderRepository is not used here\npublic class OrdersController(IOrderService orders) : ControllerBase {}\n',
      'Controllers/HealthController.cs':
        'namespace Shop;\npublic class HealthController : ControllerBase {}\n',
      'Services/OrderService.cs':
        'namespace Shop;\npublic interface IOrderService {}\npublic class OrderService(OrderRepository repo, Program p) : IOrderService {}\n',
      'Services/Program.cs': 'namespace Shop;\npublic class Program {}\n',
      'Data/OrderRepository.cs': 'namespace Shop;\npublic class OrderRepository {}\n',
      'Data/ShopDbContext.cs': 'namespace Shop;\npublic class ShopDbContext {}\n',
      'Pages/Orders.razor': '@page "/orders"\n@inject IOrderService Orders\n<OrderRow />\n',
      'Pages/OrderRow.razor': '<tr></tr>\n',
    };
    const paths = Object.keys(files);
    const f = scanFacts({
      root: '',
      paths,
      read: (p) => files[p] ?? '',
      repoName: 'shop',
      components: true,
    });
    const links = f.componentLinks
      .map((l) => `${l.from} → ${l.to}: ${(l.uses ?? []).join(', ')}`)
      .sort();
    expect(links).toEqual([
      'Controllers → Services: IOrderService',
      'Pages → Services: IOrderService',
      'Services → Data: OrderRepository',
    ]);
    expect(f.componentLinks.find((l) => l.from === 'Controllers')!.evidence).toMatchObject({
      file: 'Controllers/OrdersController.cs',
      line: 3,
      note: 'uses IOrderService',
    });
  });
});

describe('filesToRead', () => {
  it('asks for manifests, workflows and a sample of code, never .env or vendored files', () => {
    const files = [...PATHS, '.env', 'apps/storefront/.env.local'].map((path) => ({
      path,
      size: 10,
    }));
    const sys = filesToRead(files, '');
    expect(sys).toContain('docker-compose.yml');
    expect(sys).toContain('.github/workflows/deploy.yml');
    expect(sys).toContain('apps/storefront/.env.example');
    expect(sys).not.toContain('.env');
    expect(sys).not.toContain('apps/storefront/.env.local');
    expect(sys).not.toContain('node_modules/x/package.json');
    // Only code that likely holds HTTP routes or calls (to connect front-ends to back-ends), never the rest.
    expect(sys).toContain('services/orders/src/http/routes.ts');
    expect(sys).not.toContain('services/orders/src/orders/place.ts');
    expect(sys).not.toContain('services/orders/src/db/schema.ts');
    const app = filesToRead(files, 'services/orders', { components: true });
    expect(app).toContain('services/orders/src/http/routes.ts');
    expect(app).not.toContain('services/orders/src/orders/place.test.ts');
    expect(app).not.toContain('apps/storefront/package.json');
  });
});

describe('targetOf', () => {
  it('reads hosts from URLs, JDBC, connection strings and host keys', () => {
    expect(targetOf('X', 'jdbc:postgresql://db:5432/x')).toMatchObject({
      host: 'db',
      technology: 'PostgreSQL',
    });
    expect(targetOf('X', 'Host=pg;Username=a;Password=b')).toMatchObject({
      host: 'pg',
      technology: 'PostgreSQL',
    });
    expect(targetOf('REDIS_HOST', 'cache:6379')).toMatchObject({
      host: 'cache',
      technology: 'Redis',
    });
    expect(targetOf('GREETING', 'hello')).toBeNull();
    expect(targetOf('DB', '${DB_URL:-postgres://db/x}')).toMatchObject({ host: 'db' });
  });
});

describe('proposeFromScan', () => {
  const SOURCE = { repo: 'https://github.com/acme/webshop', ref: 'main', path: '' };
  function model() {
    const b = new SnapshotBuilder('Shop');
    const stripe = b.object('system', 'Stripe', { external: true });
    const shop = b.object('system', 'Webshop', { source: SOURCE });
    const orders = b.object('app', 'Orders API', { parent: shop, technologies: ['TypeScript'] });
    b.object('store', 'Orders DB', { parent: shop });
    return { snapshot: b.snapshot, shop: shop.id, orders: orders.id, stripe };
  }

  it('matches existing objects by name, adds the rest, and plans cleanly', () => {
    const { snapshot, shop } = model();
    const p = proposeFromScan(snapshot, shop, facts(), SOURCE, 'abc');
    const apps = p.spec.systems![0]!.apps!;
    expect(apps.map((a) => a.name).sort()).toEqual(
      ['Billing', 'Cache', 'MQ', 'Orders API', 'Orders DB', 'Storefront'].sort(),
    );
    const orders = apps.find((a) => a.name === 'Orders API')!;
    expect(orders.type).toBeUndefined(); // existing: its type is kept
    expect(orders.technologies![0]).toBe('TypeScript'); // existing technologies come first
    expect(orders.source).toEqual({ ...SOURCE, path: 'services/orders' });
    expect(apps.find((a) => a.name === 'Cache')!.type).toBe('store');
    // The library used by the storefront becomes its component.
    expect(apps.find((a) => a.name === 'Storefront')!.components).toEqual([
      expect.objectContaining({ name: 'UI Kit', description: 'Buttons' }),
    ]);
    expect(p.spec.connections).toContainEqual(
      expect.objectContaining({ from: 'Webshop/Orders API', to: 'Stripe', technology: 'HTTPS' }),
    );
    expect(p.spec.pipelines).toEqual([
      expect.objectContaining({
        name: 'Deploy orders (webshop)',
        ships: ['Webshop/Orders API'],
        stages: [{ name: 'production', environment: 'production' }],
      }),
    ]);
    expect(
      p.findings.find((f) => f.label === 'Webshop/Orders API → Webshop/Orders DB')?.evidence[0],
    ).toMatchObject({
      file: 'docker-compose.yml',
    });

    const plan = planSync(snapshot, p.spec);
    expect(plan.warnings).toEqual([]);
    expect(
      plan.summary.filter((l) => l.startsWith('+ app') || l.startsWith('+ store')).length,
    ).toBe(4);
    expect(plan.summary.some((l) => l.startsWith('-'))).toBe(false);
  });

  it('proposes components and their imports for an app', () => {
    const { snapshot, orders } = model();
    const p = proposeFromScan(snapshot, orders, facts('services/orders', true), {
      ...SOURCE,
      path: 'services/orders',
    });
    const app = p.spec.systems![0]!.apps![0]!;
    expect(app.name).toBe('Orders API');
    expect(app.components!.map((c) => c.name)).toEqual(['DB', 'HTTP', 'Orders']);
    expect(p.spec.connections).toContainEqual({
      from: 'Webshop/Orders API/HTTP',
      to: 'Webshop/Orders API/DB',
      description: 'imports (1)',
    });
    expect(p.spec.connections).toContainEqual(
      expect.objectContaining({
        from: 'Webshop/Orders API',
        to: 'Webshop/Orders DB',
        technology: 'PostgreSQL',
      }),
    );
    expect(planSync(snapshot, p.spec).warnings).toEqual([]);
  });

  it('humanizes names', () => {
    expect(humanize('orders-api')).toBe('Orders API');
    expect(humanize('@acme/ui-kit')).toBe('UI Kit');
    expect(humanize('paymentService')).toBe('Payment Service');
  });
});

describe('createGitService.scan', () => {
  it('lists the tree, reads only what it needs and proposes', async () => {
    const requested: string[] = [];
    const fetchFn = (async (input: string | URL) => {
      const url = new URL(String(input));
      const p = url.pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (p.endsWith('/commits'))
        return json([{ sha: 'sha1', html_url: '', commit: { message: '' } }]);
      if (p.endsWith('/git/trees/sha1'))
        return json({
          sha: 'sha1',
          truncated: false,
          tree: PATHS.map((path) => ({ path, type: 'blob', size: 10 })),
        });
      const m = /\/contents\/(.+)$/.exec(p);
      if (m) {
        const path = decodeURIComponent(m[1]!);
        requested.push(path);
        return json({
          path,
          size: 10,
          sha: 'x',
          content: Buffer.from(REPO[path] ?? '').toString('base64'),
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const b = new SnapshotBuilder('Shop');
    const shop = b.object('system', 'Webshop', {
      source: { repo: 'https://github.com/acme/webshop', ref: 'main', path: '' },
    });
    const svc = createGitService({ hosts: [GITHUB_COM], token: () => undefined, fetch: fetchFn });
    const p = await svc.scan(b.snapshot, shop.id);
    expect(p.sha).toBe('sha1');
    expect(p.spec.systems![0]!.apps!.length).toBe(6);
    expect(requested).not.toContain('services/orders/src/orders/place.ts');
    expect(requested).toContain('docker-compose.yml');
  });

  it('answers in time on a slow host, and a second scan carries on from what was read', async () => {
    const requested: string[] = [];
    const fetchFn = (async (input: string | URL) => {
      const p = new URL(String(input)).pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (p.endsWith('/commits'))
        return json([{ sha: 'sha1', html_url: '', commit: { message: '' } }]);
      if (p.endsWith('/git/trees/sha1'))
        return json({
          sha: 'sha1',
          truncated: false,
          tree: PATHS.map((path) => ({ path, type: 'blob', size: 10 })),
        });
      const m = /\/contents\/(.+)$/.exec(p);
      if (m) {
        const path = decodeURIComponent(m[1]!);
        requested.push(path);
        await new Promise((r) => setTimeout(r, 30)); // a slow Git host
        return json({
          path,
          size: 10,
          sha: 'x',
          content: Buffer.from(REPO[path] ?? '').toString('base64'),
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const b = new SnapshotBuilder('Shop');
    const shop = b.object('system', 'Webshop', {
      source: { repo: 'https://github.com/acme/webshop', ref: 'main', path: '' },
    });
    const fileCache = new TtlCache(60_000, 1000);
    const svc = createGitService({
      hosts: [GITHUB_COM],
      token: () => undefined,
      fetch: fetchFn,
      fileCache,
      scanBudgetMs: 40,
    });
    const first = await svc.scan(b.snapshot, shop.id);
    const partial = first.notes.find((n) => n.includes('files were read in time'));
    expect(partial).toMatch(/^GitHub is slow: \d+ of \d+ files were read in time\. Scan again/);
    const readFirst = requested.length;
    // Again (with time enough): only files not read before are fetched, and the scan is complete.
    const again = createGitService({
      hosts: [GITHUB_COM],
      token: () => undefined,
      fetch: fetchFn,
      fileCache,
    });
    const second = await again.scan(b.snapshot, shop.id);
    expect(second.notes.some((n) => n.includes('files were read in time'))).toBe(false);
    expect(new Set(requested).size).toBe(requested.length);
    expect(requested.length).toBeGreaterThan(readFirst);
    expect(second.spec.systems![0]!.apps!.length).toBe(6);
  });
});
