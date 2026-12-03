import { beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServices } from '@archlens/core';
import { MemoryRepository } from '@archlens/storage/node';
import { createArchlensMcpServer, createHttpBackend } from '../src';

type TextResult = { content: { type: string; text: string }[]; isError?: boolean };

async function connect() {
  const svc = createServices(new MemoryRepository());
  const server = createArchlensMcpServer(
    { ...svc, map: async () => ({ local: await svc.workspace() }) },
    { name: 'Acme Arch' },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as TextResult;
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
    expect(client.getServerVersion()?.name).toBe('Acme Arch');
    const tools = (await client.listTools()).tools.map((t) => t.name);
    for (const t of [
      'list_landscapes',
      'describe_landscape',
      'get_landscape_spec',
      'get_delivery',
      'get_infrastructure',
      'analyze_impact',
      'resilience_report',
      'search_model',
      'get_object',
      'sync_model',
      'create_object',
      'update_object',
      'delete_object',
      'create_connection',
      'export_landscape',
    ])
      expect(tools).toContain(t);
    const sync = (await client.listTools()).tools.find((t) => t.name === 'sync_model')!;
    expect(JSON.stringify(sync.inputSchema)).toContain('pipelines');
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual([
      'document_codebase',
      'update_delivery',
      'map_infrastructure',
      'review_architecture',
    ]);
    const guide = await client.readResource({ uri: 'archlens://docs/sync-format' });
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
    const delivery = (await call('get_delivery')).text;
    expect(delivery).toContain('Stripe [external] (https://api.stripe.com)');
    expect(delivery).toContain('Build › Release → Production');
    expect((await call('search_model', { query: 'postgres' })).text).toContain('Shop/DB');
    const obj = JSON.parse((await call('get_object', { object: 'Shop/Web' })).text);
    expect(obj.outgoing).toHaveLength(2);
    const specBack = JSON.parse((await call('get_landscape_spec')).text);
    expect(specBack.pipelines[0].ships).toEqual(['Shop/Web']);

    const L = JSON.parse(
      (
        (await client.readResource({ uri: 'archlens://landscapes' })).contents[0] as {
          text: string;
        }
      ).text,
    )[0].id;
    const res = await client.readResource({ uri: `archlens://landscapes/${L}/overview` });
    expect((res.contents[0] as { text: string }).text).toContain('# Shop');
    const listed = await client.listResources();
    expect(listed.resources.map((r) => r.uri)).toContain(`archlens://landscapes/${L}/delivery`);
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
    expect((await call('delete_object', { object: 'Core' })).text).toMatch(/2 object/);
    await call('create_landscape', { name: 'Two' });
    expect((await call('describe_landscape')).text).toMatch(/Several landscapes/);
    const prompt = await client.getPrompt({
      name: 'document_codebase',
      arguments: { landscape: 'Two' },
    });
    expect((prompt.messages[0]!.content as { text: string }).text).toContain('sync_model');
  });

  it('answers what-if questions about infrastructure', async () => {
    const { call, svc } = ctx;
    await svc.landscapes.seedDemo();
    // The demo has two landscapes: tools say which one they mean.
    expect((await call('get_infrastructure')).text).toMatch(/Several landscapes exist/);
    const infra = (await call('get_infrastructure', { landscape: 'Webshop' })).text;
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
    const rep = (await call('resilience_report', { landscape: 'Webshop' })).text;
    expect(rep).toContain('## Single points of failure (worst first)');
    expect(rep).toContain('Message broker VM');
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
