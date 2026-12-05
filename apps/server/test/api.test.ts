import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { connectWithRetry, prepareDatabase, type Repository } from '@archlens/storage/node';
import { buildApp } from '../src/app';

let app: FastifyInstance;
let repo: Repository;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'archlens-api-'));
  repo = await connectWithRetry({
    driver: 'sqlite',
    sqlitePath: join(dir, 'a.db'),
    autoMigrate: true,
    connectTimeoutMs: 5000,
  });
  await prepareDatabase(repo, { autoMigrate: true, backupDir: dir });
  app = buildApp(repo).app;
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await repo.close();
});

const call = async (method: string, url: string, payload?: unknown) => {
  const r = await app.inject({ method: method as 'GET', url, payload: payload as object });
  return { status: r.statusCode, body: r.body ? r.json() : undefined };
};

describe('REST API', () => {
  it('reports health and the active driver', async () => {
    const r = await call('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', driver: 'sqlite', transactions: true });
  });

  it('runs a full modelling workflow', async () => {
    const created = await call('POST', '/api/landscapes', { name: 'API test' });
    expect(created.status).toBe(201);
    const L = created.body.data.landscape.id;
    const ctx = created.body.data.rootDiagram.id;
    const sys = await call('POST', `/api/landscapes/${L}/objects`, {
      type: 'system',
      name: 'Shop',
      placement: { diagramId: ctx, x: 0, y: 0 },
    });
    expect(sys.status).toBe(201);
    expect(sys.body.changes.upsert.objects).toHaveLength(1);
    const appDiagram = sys.body.data.childDiagram.id;
    const a = await call('POST', `/api/landscapes/${L}/objects`, {
      type: 'app',
      name: 'A',
      placement: { diagramId: appDiagram, x: 0, y: 0 },
    });
    const b = await call('POST', `/api/landscapes/${L}/objects`, {
      type: 'store',
      name: 'B',
      placement: { diagramId: appDiagram, x: 300, y: 0 },
    });
    const conn = await call('POST', `/api/landscapes/${L}/connections`, {
      originId: a.body.data.object.id,
      targetId: b.body.data.object.id,
      description: 'reads',
    });
    expect(conn.status).toBe(201);
    const view = await call('GET', `/api/diagrams/${appDiagram}/view`);
    expect(view.body.edges).toHaveLength(1);
    const renamed = await call('PATCH', `/api/objects/${a.body.data.object.id}`, {
      name: 'Renamed',
    });
    expect(renamed.body.data.name).toBe('Renamed');
    const moved = await call('PATCH', `/api/diagrams/${appDiagram}/placements`, {
      moves: [{ id: a.body.data.placement.id, x: 50, y: 60 }],
    });
    expect(moved.body.data[0].x).toBe(50);
    const hidden = await call(
      'PUT',
      `/api/diagrams/${appDiagram}/connections/${conn.body.data.id}`,
      { hidden: true },
    );
    expect(hidden.body.data.hidden).toBe(true);
    const bent = await call('PUT', `/api/diagrams/${appDiagram}/connections/${conn.body.data.id}`, {
      bendX: 30,
      bendY: 12,
    });
    expect([bent.body.data.hidden, bent.body.data.bendX, bent.body.data.bendY]).toEqual([
      true,
      30,
      12,
    ]);
    const flow = await call('POST', `/api/landscapes/${L}/flows`, {
      diagramId: appDiagram,
      name: 'F',
      steps: [{ connectionId: conn.body.data.id }],
    });
    expect(flow.status).toBe(201);
    const del = await call('DELETE', `/api/objects/${sys.body.data.object.id}`);
    expect(del.body.changes.remove.objects).toHaveLength(3);
    const snap = await call('GET', `/api/landscapes/${L}/snapshot`);
    expect(snap.body.objects).toEqual([]);
    expect(snap.body.diagrams).toHaveLength(1);
  });

  it('serves delivery CRUD and the derived delivery view', async () => {
    const created = await call('POST', '/api/landscapes', { name: 'Delivery' });
    const L = created.body.data.landscape.id;
    const sys = await call('POST', `/api/landscapes/${L}/objects`, { type: 'system', name: 'S' });
    const appObj = await call('POST', `/api/landscapes/${L}/objects`, {
      type: 'app',
      name: 'A',
      parentId: sys.body.data.object.id,
    });
    const env = await call('POST', `/api/landscapes/${L}/environments`, { name: 'Prod' });
    expect(env.status).toBe(201);
    const pipe = await call('POST', `/api/landscapes/${L}/pipelines`, {
      name: 'CI',
      repository: 'acme/s',
      objectIds: [appObj.body.data.object.id],
      stages: [{ name: 'Deploy', environmentId: env.body.data.id }],
    });
    expect(pipe.status).toBe(201);
    const dep = await call('POST', `/api/landscapes/${L}/deployments`, {
      environmentId: env.body.data.id,
      objectId: appObj.body.data.object.id,
      url: 'https://a.example',
    });
    expect(dep.status).toBe(201);
    expect(
      (await call('PATCH', `/api/deployments/${dep.body.data.id}`, { version: 'v2' })).body.data
        .version,
    ).toBe('v2');
    expect((await call('GET', `/api/landscapes/${L}/pipelines`)).body).toHaveLength(1);
    const view = await call('GET', `/api/landscapes/${L}/delivery`);
    expect(view.body.environments[0].deployed[0].object.name).toBe('A');
    expect(view.body.repositories[0].repository).toBe('acme/s');
    const del = await call('DELETE', `/api/environments/${env.body.data.id}`);
    expect(del.body.changes.remove.deployments).toHaveLength(1);
    expect((await call('DELETE', `/api/pipelines/${pipe.body.data.id}`)).status).toBe(200);
  });

  it('serves infrastructure hosts and what-if analysis', async () => {
    const created = await call('POST', '/api/landscapes', { name: 'Infra' });
    const L = created.body.data.landscape.id;
    const sys = await call('POST', `/api/landscapes/${L}/objects`, { type: 'system', name: 'S' });
    const a = await call('POST', `/api/landscapes/${L}/objects`, {
      type: 'app',
      name: 'A',
      parentId: sys.body.data.object.id,
    });
    const host = await call('POST', `/api/landscapes/${L}/hosts`, {
      name: 'Office NAS',
      kind: 'nas',
      objectIds: [a.body.data.object.id],
    });
    expect(host.status).toBe(201);
    const nested = await call('POST', `/api/landscapes/${L}/hosts`, {
      name: 'Docker',
      parentId: host.body.data.id,
    });
    expect(
      (await call('PATCH', `/api/hosts/${host.body.data.id}`, { parentId: nested.body.data.id }))
        .status,
    ).toBe(400);
    expect(
      (await call('PATCH', `/api/hosts/${host.body.data.id}`, { technology: 'DSM 7' })).body.data
        .technology,
    ).toBe('DSM 7');
    expect((await call('GET', `/api/landscapes/${L}/hosts`)).body).toHaveLength(2);
    const impact = await call('POST', `/api/landscapes/${L}/impact`, {
      target: { kind: 'host', id: host.body.data.id },
    });
    expect(impact.body.services[0].object.name).toBe('A');
    expect(impact.body.services[0].status).toBe('down');
    expect(
      (await call('POST', `/api/landscapes/${L}/impact`, { target: { kind: 'nope' } })).status,
    ).toBe(400);
    const rep = await call('GET', `/api/landscapes/${L}/resilience`);
    expect(rep.body.risks[0].target.name).toBe('Office NAS');
    const del = await call('DELETE', `/api/hosts/${host.body.data.id}`);
    expect(del.body.changes.remove.hosts).toHaveLength(2);
  });

  it('syncs a declarative spec and returns the model as a spec', async () => {
    const created = await call('POST', '/api/landscapes', { name: 'Synced' });
    const L = created.body.data.landscape.id;
    const spec = {
      systems: [{ name: 'Shop', apps: [{ name: 'API' }, { name: 'DB', type: 'store' }] }],
      connections: [{ from: 'Shop/API', to: 'Shop/DB', technology: 'SQL' }],
    };
    const dry = await call('POST', `/api/landscapes/${L}/sync`, { spec, dryRun: true });
    expect(dry.body.data.applied).toBe(false);
    expect(dry.body.data.plan.summary).toHaveLength(4);
    const real = await call('POST', `/api/landscapes/${L}/sync`, { spec });
    expect(real.body.data.applied).toBe(true);
    expect(real.body.changes.upsert.objects).toHaveLength(3);
    const back = await call('GET', `/api/landscapes/${L}/spec`);
    expect(back.body.systems[0].apps.map((a: { name: string }) => a.name)).toEqual(['API', 'DB']);
    const bad = await call('POST', `/api/landscapes/${L}/sync`, { spec: { nope: 1 } });
    expect(bad.status).toBe(400);
  });

  it('serves MCP over Streamable HTTP at /mcp', async () => {
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        payload: body as object,
      });
    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    });
    expect(init.statusCode).toBe(200);
    expect(init.json().result.serverInfo.name).toBe('archlens');
    const tools = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(tools.json().result.tools.map((t: { name: string }) => t.name)).toContain('sync_model');
    const call = await post({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_landscapes', arguments: {} },
    });
    expect(call.json().result.content[0].text).toContain('id:');
    // A default landscape for the connection: header or ?landscape=.
    await app.inject({ method: 'POST', url: '/api/landscapes', payload: { name: 'Second' } });
    const describe = { name: 'describe_landscape', arguments: { depth: 1 } };
    const bare = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: describe });
    expect(bare.json().result.content[0].text).toMatch(/Several landscapes/);
    const viaQuery = await app.inject({
      method: 'POST',
      url: '/mcp?landscape=Second',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: describe },
    });
    expect(viaQuery.json().result.content[0].text).toMatch(/^# Second/);
    expect((await app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(405);
  });

  it('can protect /mcp with a token or disable it', async () => {
    const { buildApp } = await import('../src/app');
    const { MemoryRepository } = await import('@archlens/storage/node');
    const secured = buildApp(new MemoryRepository(), {
      mcp: { token: 'a-long-enough-test-token' },
    }).app;
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    const denied = await secured.inject({ method: 'POST', url: '/mcp', headers, payload: body });
    expect(denied.statusCode).toBe(401);
    const allowed = await secured.inject({
      method: 'POST',
      url: '/mcp',
      headers: { ...headers, authorization: 'Bearer a-long-enough-test-token' },
      payload: body,
    });
    expect(allowed.statusCode).toBe(200);
    const off = buildApp(new MemoryRepository(), { mcp: { enabled: false } }).app;
    expect(
      (await off.inject({ method: 'POST', url: '/mcp', headers, payload: body })).statusCode,
    ).toBe(404);
  });

  it('maps domain errors to HTTP status codes', async () => {
    const created = await call('POST', '/api/landscapes', { name: 'Errors' });
    const L = created.body.data.landscape.id;
    expect((await call('POST', '/api/landscapes', { name: '' })).status).toBe(400);
    const bad = await call('POST', `/api/landscapes/${L}/objects`, { type: 'app', name: 'Orphan' });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe('INVALID_PARENT');
    expect((await call('GET', '/api/objects/00000000-0000-7000-8000-000000000000')).status).toBe(
      404,
    );
    expect((await call('GET', '/api/nope')).status).toBe(404);
    expect((await call('POST', '/api/landscapes/import', { format: 'x' })).status).toBe(400);
  });

  it('exports and imports landscapes', async () => {
    const created = await call('POST', '/api/landscapes', { name: 'Exported' });
    const L = created.body.data.landscape.id;
    const r = await app.inject({ method: 'GET', url: `/api/landscapes/${L}/export` });
    expect(r.headers['content-disposition']).toMatch(/exported\.archlens\.json/);
    const imported = await call('POST', '/api/landscapes/import?name=Again', r.json());
    expect(imported.status).toBe(201);
    expect(imported.body.data.name).toBe('Again');
    expect(imported.body.data.id).not.toBe(L);
  });

  it('imports the golden export file from older releases', async () => {
    const { readFileSync } = await import('node:fs');
    const doc = JSON.parse(
      readFileSync(
        new URL('../../../packages/model/test/fixtures/export-v1.json', import.meta.url),
        'utf8',
      ),
    );
    const r = await call('POST', '/api/landscapes/import', doc);
    expect(r.status).toBe(201);
  });
});
