import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createServices } from '@archlens/core';
import { AGENT_AUTHOR, SyncSpecSchema } from '@archlens/model';
import { MemoryRepository } from '@archlens/storage/node';
import { createArchlensMcpServer, createHttpBackend } from '../src';
import { clientOf } from './client';

type Named = { name: string; uri: string; description: string };
type TextResult = { content: { type: string; text: string }[]; isError?: boolean };

async function connect() {
  const svc = createServices(new MemoryRepository());
  const server = createArchlensMcpServer(
    { ...svc, map: async () => ({ local: await svc.workspace() }) },
    { name: 'Acme Arch' },
  );
  const client = clientOf(server);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client('tools/call', { name, arguments: args })) as TextResult;
    return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
  };
  return { svc, client, call };
}

describe('archlens MCP server', () => {
  let ctx: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    ctx = await connect();
  });

  it('advertises tools, resources and prompts', async () => {
    const { client } = ctx;
    expect((await client('initialize', { protocolVersion: '2025-11-25' })).serverInfo.name).toBe(
      'Acme Arch',
    );
    const tools = (await client('tools/list')).tools.map((t: Named) => t.name);
    for (const t of [
      'list_landscapes',
      'describe_landscape',
      'get_landscape_spec',
      'analyze_impact',
      'search_model',
      'get_object',
      'sync_model',
      'create_object',
      'update_object',
      'delete',
      'create_connection',
    ])
      expect(tools).toContain(t);
    const sync = (await client('tools/list')).tools.find((t: Named) => t.name === 'sync_model')!;
    expect(JSON.stringify(sync.inputSchema)).toContain('pipelines');
    expect((await client('prompts/list')).prompts.map((p: Named) => p.name)).toEqual([
      'document_codebase',
      'update_delivery',
      'map_infrastructure',
      'review_architecture',
    ]);
    const guide = await client('resources/read', { uri: 'archlens://docs/sync-format' });
    expect((guide.contents[0] as { text: string }).text).toContain('# archlens sync format');
  });

  it('lets an agent sync a model from codebase context, idempotently', async () => {
    const { call, client } = ctx;
    expect((await call('describe_landscape')).text).toMatch(/no landscapes/i);
    await call('create_landscape', { name: 'Shop' });
    const spec = {
      actors: [{ name: 'Shopper' }],
      systems: [
        {
          name: 'Shop',
          apps: [
            { name: 'Web', technologies: ['Next.js'] },
            { name: 'DB', type: 'store', technologies: ['PostgreSQL'] },
          ],
        },
        { name: 'Stripe', external: true },
      ],
      connections: [
        { from: 'Shopper', to: 'Shop/Web', description: 'Buys things', technology: 'HTTPS' },
        { from: 'Shop/Web', to: 'Shop/DB', technology: 'SQL' },
        { from: 'Shop/Web', to: 'Stripe', description: 'Charges cards', technology: 'HTTPS' },
      ],
      environments: [{ name: 'Production' }],
      pipelines: [
        {
          name: 'Deploy',
          repository: 'https://github.com/acme/shop',
          provider: 'GitHub Actions',
          ships: ['Shop/Web'],
          stages: [{ name: 'Build' }, { name: 'Release', environment: 'Production' }],
        },
      ],
      deployments: [{ environment: 'Production', object: 'Stripe', url: 'https://api.stripe.com' }],
    };
    const dry = await call('sync_model', { spec, dry_run: true });
    expect(dry.text).toContain('Dry run');
    expect(dry.text).toContain('+ app Shop/Web');
    const applied = await call('sync_model', { spec });
    expect(applied.isError).toBe(false);
    expect(applied.text).toMatch(/^Applied \d+ change/);
    expect((await call('sync_model', { spec })).text).toContain('nothing to change');

    const overview = (await call('describe_landscape', { landscape: 'shop' })).text;
    expect(overview).toContain('Shop/Web → Stripe: Charges cards [HTTPS]');
    const delivery = (await call('describe_landscape', { view: 'delivery' })).text;
    expect(delivery).toContain('Stripe [external] (https://api.stripe.com)');
    expect(delivery).toContain('Build › Release → Production');
    expect((await call('search_model', { query: 'postgres' })).text).toContain('Shop/DB');
    const obj = JSON.parse((await call('get_object', { object: 'Shop/Web' })).text);
    expect(obj.outgoing).toHaveLength(2);
    const specBack = JSON.parse((await call('get_landscape_spec')).text);
    expect(specBack.pipelines[0].ships).toEqual(['Shop/Web']);

    const L = JSON.parse(
      (
        (await client('resources/read', { uri: 'archlens://landscapes' })).contents[0] as {
          text: string;
        }
      ).text,
    )[0].id;
    const res = await client('resources/read', { uri: `archlens://landscapes/${L}/overview` });
    expect((res.contents[0] as { text: string }).text).toContain('# Shop');
    const listed = await client('resources/list');
    expect(listed.resources.map((r: Named) => r.uri)).toContain(
      `archlens://landscapes/${L}/delivery`,
    );
  });

  it('edits single objects and reports errors as tool errors', async () => {
    const { call, client } = ctx;
    await call('create_landscape', { name: 'One' });
    await call('create_object', { type: 'system', name: 'Core' });
    expect(
      (await call('create_object', { type: 'app', name: 'Api', parent: 'Core' })).isError,
    ).toBe(false);
    const orphan = await call('create_object', { type: 'app', name: 'Orphan' });
    expect(orphan.isError).toBe(true);
    expect(orphan.text).toMatch(/system/i);
    await call('create_object', { type: 'system', name: 'Other' });
    expect(
      (await call('create_connection', { from: 'Core/Api', to: 'Other', technology: 'gRPC' }))
        .isError,
    ).toBe(false);
    expect(
      (await call('update_object', { object: 'Api', name: 'API', technologies: ['Go'] })).text,
    ).toContain('API');
    expect((await call('get_object', { object: 'nope' })).isError).toBe(true);
    expect((await call('delete', { kind: 'object', ref: 'Core' })).text).toMatch(/2 object/);
    await call('create_landscape', { name: 'Two' });
    expect((await call('describe_landscape')).text).toMatch(/Several landscapes/);
    const prompt = await client('prompts/get', {
      name: 'document_codebase',
      arguments: { landscape: 'Two' },
    });
    expect((prompt.messages[0]!.content as { text: string }).text).toContain('sync_model');
  });

  it('answers what-if questions about infrastructure', async () => {
    const { call, svc } = ctx;
    await svc.landscapes.seedDemo();
    // The demo has two landscapes: tools say which one they mean.
    expect((await call('describe_landscape', { view: 'infrastructure' })).text).toMatch(
      /Several landscapes exist/,
    );
    const infra = (
      await call('describe_landscape', { landscape: 'Webshop', view: 'infrastructure' })
    ).text;
    expect(infra).toContain('**NAS Docker** (container-runtime, Docker Compose)');
    const map = (await call('get_landscape_map')).text;
    expect(map).toContain('- Webshop / API → Back office / ERP: Sends paid orders [REST]');
    const vm = await call('analyze_impact', { landscape: 'Webshop', target: 'message broker vm' });
    expect(vm.isError).toBe(false);
    expect(vm.text).toMatch(/^## If Message broker VM goes down/);
    expect(vm.text).toContain('**Order Queue**: down');
    const slow = await call('analyze_impact', {
      landscape: 'Webshop',
      target: 'Webshop/Order DB',
      mode: 'slow',
    });
    expect(slow.text).toContain('**API**: slowed down');
    expect(
      (await call('analyze_impact', { landscape: 'Webshop', target: 'nothing' })).isError,
    ).toBe(true);
    const rep = (await call('describe_landscape', { landscape: 'Webshop', view: 'resilience' }))
      .text;
    expect(rep).toContain('## Single points of failure (worst first)');
    expect(rep).toContain('Message broker VM');
  });

  it('says every field of the sync format in the description, as the schema no longer does', async () => {
    const sync = (await ctx.client('tools/list')).tools.find(
      (t: Named) => t.name === 'sync_model',
    )!;
    const fields = new Set<string>();
    const walk = (x: unknown) => {
      if (!x || typeof x !== 'object') return;
      const o = x as Record<string, unknown>;
      if (o.properties) Object.keys(o.properties).forEach((k) => fields.add(k));
      Object.values(o).forEach(walk);
    };
    walk(z.toJSONSchema(SyncSpecSchema, { io: 'input' }));
    expect(fields.size).toBeGreaterThan(30);
    expect([...fields].filter((f) => !new RegExp(`\\b${f}\\b`).test(sync.description))).toEqual([]);
  });

  it('finds the landscape itself when what a call names is in only one', async () => {
    const { call } = ctx;
    for (const [landscape, app] of [
      ['Shop', 'Web'],
      ['Office', 'Payroll'],
    ]) {
      await call('create_landscape', { name: landscape });
      await call('sync_model', {
        landscape,
        spec: { systems: [{ name: 'Core', apps: [{ name: app, technologies: ['Go'] }] }] },
      });
    }
    const all = (await call('search_model', { query: 'go' })).text;
    expect(all).toContain('In Shop:\n- Core/Web (app)');
    expect(all).toContain('In Office:\n- Core/Payroll (app)');
    expect((await call('get_object', { object: 'Payroll' })).text).toContain('Core/Payroll');
    expect(
      (await call('update_object', { object: 'Payroll', description: 'Pays' })).text,
    ).toContain('landscape "Office"');
    // In both, or in none: it asks instead of guessing.
    const both = await call('update_object', { object: 'Core', description: 'x' });
    expect(both.isError).toBe(true);
    expect(both.text).toContain('pass "landscape": "Shop", "Office"');
    const none = await call('get_object', { object: 'Nope' });
    expect(none.text).toContain('No object "Nope" in any landscape (Shop, Office)');
    expect((await call('create_object', { type: 'system', name: 'X' })).isError).toBe(true);
    // Deleting always names it.
    expect((await call('delete', { kind: 'object', ref: 'Payroll' })).isError).toBe(true);
  });

  it('keeps definitions and answers small', async () => {
    const { client, call, svc } = ctx;
    const tools = (await client('tools/list')).tools;
    expect(tools).toHaveLength(15);
    const sync = tools.find((t: Named) => t.name === 'sync_model')!;
    const schema = JSON.stringify(sync.inputSchema);
    // Lean schemas: structure without validation-only keywords (the server still validates).
    expect(schema).toContain('deployments');
    expect(sync.description).toContain('deployProvider');
    expect(schema).not.toMatch(/maxLength|additionalProperties|"\$schema"/);
    // Was 24,900 characters (22 tools, the format guide inlined, full validation schemas).
    // 12,900 before `source` (where an object's code is) joined the sync spec (+450).
    // 13,700 once sync specs could carry flows; 14,200 with zones; 13,990 on zod 4 without the
    // default `execution` the SDK adds to each tool. 10,600 with sync_model's fields in words only.
    expect(JSON.stringify(tools).length).toBeLessThan(11_000);
    expect(JSON.stringify(tools)).not.toContain('taskSupport');
    await svc.landscapes.seedDemo();
    const L = { landscape: 'Webshop' };
    // Paths, not ids, unless asked for.
    const overview = (await call('describe_landscape', L)).text;
    expect(overview).not.toMatch(/`[0-9a-f-]{36}`/);
    expect((await call('describe_landscape', { ...L, ids: true })).text).toMatch(/`[0-9a-f-]{36}`/);
    // depth 1: the top level with counts, connections lifted to it.
    const top = (await call('describe_landscape', { ...L, depth: 1 })).text;
    expect(top).toContain('**Webshop** (system)');
    expect(top).toMatch(/\(\+\d+ inside\)/);
    expect(top).not.toContain('Order Service');
    expect(top).toContain('Webshop → Payment Provider');
    // scope: one object and what is inside it.
    const api = (await call('describe_landscape', { ...L, scope: 'Webshop/API' })).text;
    expect(api).toContain('# Webshop › Webshop/API');
    expect(api).toContain('Order Service');
    expect(api).not.toContain('**Customer**');
    // Compact JSON without empty fields.
    const obj = (await call('get_object', { ...L, object: 'Webshop/API' })).text;
    expect(obj).not.toContain('\n');
    expect(obj).not.toMatch(/createdAt|landscapeId|"tags":\[\]/);
    expect(JSON.parse(obj).path).toBe('Webshop/API');
    const spec = JSON.parse((await call('get_landscape_spec', { ...L, scope: 'Webshop' })).text);
    expect(spec.systems.map((x: { name: string }) => x.name)).toEqual(['Webshop']);
    expect(spec.connections.length).toBeGreaterThan(0);
    expect((await call('get_landscape_spec', { ...L, scope: 'Nope' })).isError).toBe(true);
  });

  it('addresses connections by path, deletes anything with one tool', async () => {
    const { call } = ctx;
    await call('create_landscape', { name: 'C' });
    await call('sync_model', {
      spec: {
        systems: [{ name: 'A' }, { name: 'B' }],
        connections: [{ from: 'A', to: 'B', description: 'Uses' }],
        environments: [{ name: 'Test' }],
      },
    });
    expect(
      (await call('update_connection', { connection: 'A -> B', technology: 'gRPC' })).text,
    ).toBe('Connection updated in landscape "C".');
    expect(JSON.parse((await call('get_object', { object: 'A' })).text).outgoing[0]).toEqual({
      to: 'B',
      description: 'Uses',
      technology: 'gRPC',
    });
    expect((await call('delete', { kind: 'connection', ref: 'B -> A' })).isError).toBe(true);
    expect((await call('delete', { kind: 'connection', ref: 'A → B' })).text).toBe(
      'Connection deleted.',
    );
    expect((await call('delete', { kind: 'environment', ref: 'test' })).text).toContain('Test');
    expect((await call('delete', { kind: 'pipeline', ref: 'x' })).text).toMatch(/No pipeline/);
  });

  it('applies and commits in one call; a default landscape saves naming it', async () => {
    // As inside the archlens server: MCP calls are the AI agent's.
    const svc = createServices(new MemoryRepository(), { author: () => AGENT_AUTHOR });
    await svc.landscapes.seedDemo();
    const server = createArchlensMcpServer({ ...svc }, { defaultLandscape: 'Webshop' });
    const client = clientOf(server);
    const r = (await client('tools/call', {
      name: 'sync_model',
      arguments: {
        spec: { systems: [{ name: 'Reviews', description: 'Customer reviews' }] },
        commit_message: 'Add reviews',
      },
    })) as TextResult;
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toMatch(/Applied 1 change/);
    expect(r.content[0]!.text).toMatch(/Committed \w+ to Webshop: Add reviews/);
    const landscape = (await svc.landscapes.list()).find((l) => l.name === 'Webshop')!;
    const { commits } = await svc.history.list(landscape.id);
    expect(commits[0]).toMatchObject({ message: 'Add reviews', authorName: 'AI agent' });
  });

  it('works against the REST API through the HTTP backend', async () => {
    const svc = createServices(new MemoryRepository());
    // A tiny fake of the REST API, routed onto the services (the real server is tested in apps/server).
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const m = init?.method ?? 'GET';
      let data: unknown;
      if (m === 'GET' && url.pathname === '/api/landscapes') data = await svc.landscapes.list();
      else if (m === 'POST' && url.pathname === '/api/landscapes')
        data = await svc.landscapes.create(body);
      else
        return new Response(JSON.stringify({ error: 'NOT_FOUND', message: 'nope' }), {
          status: 404,
        });
      return new Response(JSON.stringify(data), { status: 200 });
    };
    const backend = createHttpBackend({ baseUrl: 'http://archlens.test/api/', fetch: fakeFetch });
    await backend.landscapes.create({ name: 'Via HTTP' });
    expect((await backend.landscapes.list()).map((l) => l.name)).toEqual(['Via HTTP']);
    await expect(backend.landscapes.get('x')).rejects.toThrow('nope');
  });
});
