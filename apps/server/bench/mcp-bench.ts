/**
 * Measures the MCP surface: how big tool definitions and answers are (≈ tokens) and how fast
 * calls are, in-process and over HTTP (/mcp). Run: pnpm --filter @archlens/server bench:mcp
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MemoryRepository } from '@archlens/storage/browser';
import { createArchlensMcpServer } from '@archlens/mcp';
import { buildApp } from '../src/app';

// ≈ tokens: ~4 chars/token for prose, ~3 for JSON-heavy text (Claude-family tokenizers).
const tok = (s: string) => Math.round(s.length / (/^[\s{["]/.test(s) ? 3 : 3.8));
const ms = (t: bigint) => Number(process.hrtime.bigint() - t) / 1e6;

function bigSpec(systems: number, apps: number, comps: number) {
  const sys = [];
  const connections = [];
  for (let s = 0; s < systems; s++) {
    const appsArr = [];
    for (let a = 0; a < apps; a++) {
      appsArr.push({
        name: `App ${a}`,
        type: a === apps - 1 ? 'store' : 'app',
        description: `App ${a} of system ${s}, handles part of the domain`,
        technologies: ['Node.js', 'PostgreSQL'],
        components:
          a === apps - 1
            ? []
            : Array.from({ length: comps }, (_, c) => ({
                name: `Component ${c}`,
                description: `Module ${c}`,
              })),
      });
      if (a > 0)
        connections.push({
          from: `System ${s}/App ${a - 1}`,
          to: `System ${s}/App ${a}`,
          description: 'Calls',
          technology: 'HTTPS',
        });
    }
    sys.push({ name: `System ${s}`, description: `System number ${s}`, apps: appsArr });
    if (s > 0)
      connections.push({
        from: `System ${s}/App 0`,
        to: `System ${s - 1}/App 0`,
        description: 'Uses',
        technology: 'gRPC',
      });
  }
  return { actors: [{ name: 'User' }], systems: sys, connections };
}

async function main() {
  const repo = new MemoryRepository({ driver: 'memory' });
  const { app, services: svc } = buildApp(repo);
  await app.ready();
  await svc.landscapes.seedDemo();
  const big = await svc.landscapes.create({ name: 'Big' });
  await svc.landscapes.sync(big.data.landscape.id, bigSpec(20, 6, 5), {});

  const server = createArchlensMcpServer({
    ...svc,
    map: async () => ({ local: await svc.workspace() }),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'bench', version: '1' });
  await client.connect(b);

  // 1. Fixed cost: instructions + tool definitions (sent with every model request).
  const instr = client.getInstructions() ?? '';
  const tools = (await client.listTools()).tools;
  const total = JSON.stringify(tools);
  console.log(`\n## Fixed context cost`);
  console.log(`instructions: ${instr.length} chars ≈ ${tok(instr)} tok`);
  console.log(`tools/list: ${tools.length} tools, ${total.length} chars ≈ ${tok(total)} tok`);
  // What a client typically puts in the model's context: name, description and input schema.
  const seen = JSON.stringify(
    tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
  );
  console.log(`seen by the model: ${seen.length} chars ≈ ${tok(seen)} tok`);
  for (const t of [...tools]
    .sort((x, y) => JSON.stringify(y).length - JSON.stringify(x).length)
    .slice(0, 6))
    console.log(
      `  ${t.name}: ${JSON.stringify(t).length} chars (description ${t.description?.length}, schema ${JSON.stringify(t.inputSchema).length})`,
    );

  // 2. Answer sizes and in-process latency.
  console.log(`\n## Answers (chars ≈ tokens, median ms of 20 in-process)`);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
    };
    return r.content.map((c) => c.text).join('\n');
  };
  const cases: [string, Record<string, unknown>][] = [
    ['list_landscapes', {}],
    ['describe_landscape', { landscape: 'Webshop' }],
    ['get_landscape_spec', { landscape: 'Webshop' }],
    ['get_object', { landscape: 'Webshop', object: 'Webshop' }],
    ['search_model', { landscape: 'Webshop', query: 'order' }],
    ['describe_landscape', { landscape: 'Webshop', view: 'delivery' }],
    ['describe_landscape', { landscape: 'Webshop', view: 'infrastructure' }],
    ['describe_landscape', { landscape: 'Webshop', view: 'resilience' }],
    ['describe_landscape', { landscape: 'Big' }],
    ['describe_landscape', { landscape: 'Big', depth: 1 }],
    ['describe_landscape', { landscape: 'Big', scope: 'System 3' }],
    ['get_landscape_spec', { landscape: 'Big' }],
    ['get_landscape_spec', { landscape: 'Big', scope: 'System 3' }],
    ['get_object', { landscape: 'Big', object: 'System 3/App 0' }],
    ['search_model', { landscape: 'Big', query: 'component 1' }],
  ];
  for (const [name, args] of cases) {
    const out = await call(name, args);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t = process.hrtime.bigint();
      await call(name, args);
      times.push(ms(t));
    }
    times.sort((x, y) => x - y);
    let compact = '';
    try {
      compact = ` (compact JSON: ${JSON.stringify(JSON.parse(out)).length})`;
    } catch {
      /* markdown */
    }
    const label = Object.entries(args)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(' ');
    console.log(
      `${name} ${label}: ${out.length} chars ≈ ${tok(out)} tok${compact}, ${times[10]!.toFixed(2)} ms`,
    );
  }

  // sync round trips
  const syncArgs = {
    landscape: 'Big',
    spec: { systems: [{ name: 'System 0', description: 'changed' }] },
  };
  for (const dry of [true, false]) {
    const t = process.hrtime.bigint();
    const out = await call('sync_model', { ...syncArgs, dry_run: dry });
    console.log(
      `sync_model Big dry_run=${dry}: ${ms(t).toFixed(1)} ms, answer ${out.length} chars`,
    );
  }
  {
    const t = process.hrtime.bigint();
    const out = await call('sync_model', { landscape: 'Big', spec: bigSpec(20, 6, 5) });
    console.log(
      `sync_model Big full no-op spec (${JSON.stringify(bigSpec(20, 6, 5)).length} chars in): ${ms(t).toFixed(1)} ms → ${out.slice(0, 60)}`,
    );
  }
  for (const n of [1, 10]) {
    const t = process.hrtime.bigint();
    for (let i = 0; i < n; i++)
      await call('create_object', { landscape: 'Big', type: 'system', name: `Extra ${n}-${i}` });
    console.log(`create_object Big x${n}: ${(ms(t) / n).toFixed(1)} ms each`);
  }

  // 3. HTTP /mcp: per-request server construction + JSON-RPC.
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/mcp`;
  const rpc = async (method: string, params: unknown) => {
    const t = process.hrtime.bigint();
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await res.text();
    return { ms: ms(t), bytes: body.length };
  };
  console.log(`\n## HTTP /mcp (median of 30)`);
  for (const [label, method, params] of [
    ['tools/list', 'tools/list', {}],
    ['list_landscapes', 'tools/call', { name: 'list_landscapes', arguments: {} }],
    [
      'get_object Big',
      'tools/call',
      { name: 'get_object', arguments: { landscape: 'Big', object: 'System 3/App 0' } },
    ],
    ['describe Big', 'tools/call', { name: 'describe_landscape', arguments: { landscape: 'Big' } }],
  ] as const) {
    const r = [];
    for (let i = 0; i < 30; i++) r.push(await rpc(method, params));
    r.sort((x, y) => x.ms - y.ms);
    console.log(`${label}: ${r[15]!.ms.toFixed(2)} ms, ${r[15]!.bytes} bytes on the wire`);
  }
  // Cost of building the MCP server (what every HTTP request pays).
  const t = process.hrtime.bigint();
  for (let i = 0; i < 100; i++) createArchlensMcpServer({ ...svc });
  console.log(`createArchlensMcpServer: ${(ms(t) / 100).toFixed(2)} ms each`);
  const snap = await svc.landscapes.snapshot(big.data.landscape.id);
  const t2 = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) await svc.landscapes.snapshot(big.data.landscape.id);
  console.log(
    `snapshot(Big): ${(ms(t2) / 20).toFixed(2)} ms, ${snap.objects.length} objects, ${snap.connections.length} connections, ${snap.diagrams.length} diagrams`,
  );
  await app.close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
