import { describe, expect, it } from 'vitest';
import { planSync, SnapshotBuilder } from '@archlens/model';
import {
  callPath,
  callsIn,
  filesToRead,
  pathScore,
  proposeFromScan,
  routesIn,
  scanFacts,
  typesIn,
} from '../src';

/** A Blazor WebAssembly front-end, an ASP.NET Core API, a React admin and an Express service. */
const REPO: Record<string, string> = {
  'Shop.sln': '',
  'src/Shop.Client/Shop.Client.csproj':
    '<Project Sdk="Microsoft.NET.Sdk.BlazorWebAssembly">\n  <ItemGroup><ProjectReference Include="..\\Shop.Shared\\Shop.Shared.csproj" /></ItemGroup>\n</Project>',
  'src/Shop.Client/Pages/Orders.razor': [
    '@page "/orders"',
    '@inject HttpClient Http',
    '@code {',
    '  private OrderDto[]? orders;',
    '  protected override async Task OnInitializedAsync() =>',
    '    orders = await Http.GetFromJsonAsync<OrderDto[]>("api/orders");',
    '  async Task Place(NewOrder o) => await Http.PostAsJsonAsync("api/orders", o);',
    '  async Task Cancel(int id) => await Http.DeleteAsync($"api/orders/{id}");',
    '}',
  ].join('\n'),
  'src/Shop.Client/Program.cs': 'var builder = WebAssemblyHostBuilder.CreateDefault(args);',
  'src/Shop.Shared/Shop.Shared.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>',
  'src/Shop.Shared/OrderDto.cs': 'public record OrderDto(int Id, string Customer, decimal Total);',
  'src/Shop.Api/Shop.Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
  'src/Shop.Api/appsettings.json': JSON.stringify({
    ConnectionStrings: { Orders: 'Host=orders-db;Database=orders' },
  }),
  'src/Shop.Api/Controllers/OrdersController.cs': [
    '[ApiController]',
    '[Route("api/[controller]")]',
    'public class OrdersController : ControllerBase',
    '{',
    '    [HttpGet]',
    '    public async Task<ActionResult<List<OrderDto>>> List() => Ok();',
    '',
    '    [HttpPost]',
    '    public IActionResult Create([FromBody] NewOrder order) => Ok();',
    '',
    '    [HttpDelete("{id:int}")]',
    '    public IActionResult Cancel(int id) => Ok();',
    '}',
  ].join('\n'),
  'src/Shop.Api/Program.cs': [
    'var app = builder.Build();',
    'var stock = app.MapGroup("/api/stock");',
    'stock.MapGet("/{sku}", (string sku) => Results.Ok());',
    'app.Run();',
  ].join('\n'),
  'admin/package.json': JSON.stringify({
    name: 'admin',
    scripts: { dev: 'vite', build: 'vite build' },
    dependencies: { react: '^19' },
  }),
  'admin/src/api.ts': [
    'export interface Order { id: number; customer: string; total: number }',
    "export const orders = () => fetch('/api/orders').then((r) => r.json() as Promise<Order[]>);",
    'export const stock = (sku: string) => axios.get<Stock>(`${BASE}/api/stock/${sku}`);',
    "export const send = (m: Mail) => fetch(`${MAIL}/send`, { method: 'POST', body: '' });",
  ].join('\n'),
  'mailer/package.json': JSON.stringify({
    name: 'mailer',
    scripts: { start: 'node index.js' },
    dependencies: { express: '^5' },
  }),
  'mailer/routes.js': "router.post('/send', (req, res) => res.end());\nrouter.get('/health', ok);",
  'tools/static/package.json': JSON.stringify({
    name: 'landing',
    scripts: { build: 'vite build', dev: 'vite' },
    devDependencies: { vite: '^6' },
  }),
};

const scan = () => {
  const paths = Object.keys(REPO);
  const wanted = new Set(
    filesToRead(
      paths.map((p) => ({ path: p })),
      '',
    ),
  );
  return scanFacts({
    root: '',
    paths,
    read: (p) => (wanted.has(p) ? REPO[p] : undefined),
    repoName: 'shop',
  });
};

describe('front-ends', () => {
  it('finds Blazor WebAssembly, React and plain Vite front-ends, and ASP.NET Core and Express back-ends', () => {
    const units = scan().units;
    const by = (n: string) => units.find((u) => u.name === n)!;
    expect(by('Shop.Client')).toMatchObject({ kind: 'app', frontend: true });
    expect(by('Shop.Client').technologies).toContain('Blazor WebAssembly');
    expect(by('Shop.Api')).toMatchObject({ kind: 'app' });
    expect(by('Shop.Api').frontend).toBeFalsy();
    expect(by('Shop.Shared').kind).toBe('library');
    expect(by('admin')).toMatchObject({ kind: 'app', frontend: true });
    expect(by('landing')).toMatchObject({ kind: 'app', frontend: true });
    expect(by('mailer').frontend).toBeFalsy();
  });
});

describe('HTTP calls to routes', () => {
  it('reads ASP.NET controllers with [controller] and minimal APIs with groups', () => {
    const r = routesIn(
      'OrdersController.cs',
      REPO['src/Shop.Api/Controllers/OrdersController.cs']!,
    );
    expect(r.map((x) => `${x.method} ${x.path} ${x.type ?? ''}`.trim())).toEqual([
      'GET /api/Orders OrderDto',
      'POST /api/Orders NewOrder',
      'DELETE /api/Orders/{id:int}',
    ]);
    expect(routesIn('Program.cs', REPO['src/Shop.Api/Program.cs']!).map((x) => x.path)).toEqual([
      '/api/stock/{sku}',
    ]);
  });

  it('reads Blazor HttpClient calls with their data types, and fetch and axios calls', () => {
    const c = callsIn('Orders.razor', REPO['src/Shop.Client/Pages/Orders.razor']!);
    expect(c.map((x) => `${x.method} ${x.path} ${x.type ?? ''}`.trim())).toEqual([
      'GET /api/orders OrderDto',
      'POST /api/orders',
      'DELETE /api/orders/{x}',
    ]);
    expect(
      callsIn('api.ts', REPO['admin/src/api.ts']!).map((x) => `${x.method} ${x.path}`),
    ).toEqual(['GET /api/orders', 'POST /send', 'GET /api/stock/{x}']);
    expect(callPath('"https://api.example.com/v1/orders?x=1"')).toBe('/v1/orders');
    expect(callPath("'/logo.svg'")).toBeNull();
  });

  it('matches paths with parameters and mount points', () => {
    expect(pathScore('/api/orders/{x}', '/api/Orders/{id:int}')).toBe(3);
    expect(pathScore('/api/orders', '/orders')).toBe(2);
    expect(pathScore('/api/health', '/health')).toBe(0);
    expect(pathScore('/api/orders', '/api/customers')).toBe(0);
  });

  it('reads the fields of records, classes and interfaces', () => {
    expect(typesIn(REPO['src/Shop.Shared/OrderDto.cs']!).get('OrderDto')).toEqual([
      'id',
      'customer',
      'total',
    ]);
    expect(typesIn(REPO['admin/src/api.ts']!).get('Order')).toEqual(['id', 'customer', 'total']);
  });

  it('connects each front-end to the back-ends it calls, with the endpoints and evidence', () => {
    const f = scan();
    const key = (n: string) => f.units.find((u) => u.name === n)!.key;
    const link = (a: string, b: string) =>
      f.links.find((l) => l.from === key(a) && l.to === `unit:${key(b)}`);
    expect(link('Shop.Client', 'Shop.Api')).toMatchObject({
      technology: 'HTTP/JSON',
      description: 'Calls GET /api/Orders, POST /api/Orders, DELETE /api/Orders/{id:int}',
      evidence: { file: 'src/Shop.Client/Pages/Orders.razor', line: 6 },
    });
    expect(link('Shop.Client', 'Shop.Api')!.evidence.note).toContain('both use OrderDto');
    expect(link('admin', 'Shop.Api')!.description).toBe(
      'Calls GET /api/Orders, GET /api/stock/{sku}',
    );
    expect(link('admin', 'mailer')!.description).toBe('Calls POST /send');
    expect(f.notes.join(' ')).toContain('Matched 6 HTTP calls');
  });

  it('discovers flows per resource from each front-end, onward to what the back-end uses, and proposes them', () => {
    const f = scan();
    const name = (k: string) => f.units.find((u) => u.key === k.replace(/^unit:/, ''))?.name ?? k;
    expect(
      f.flows.map(
        (x) =>
          `${name(x.start)}: ${x.name}: ${x.steps.map((s) => `${name(s.from)}→${name(s.to)} ${s.description}`).join(' | ')}`,
      ),
    ).toEqual([
      'admin: orders: admin→Shop.Api GET /api/Orders | Shop.Api→host:orders-db ConnectionStrings:Orders',
      'admin: stock: admin→Shop.Api GET /api/stock/{sku} | Shop.Api→host:orders-db ConnectionStrings:Orders',
      'admin: send: admin→mailer POST /send',
      'Shop.Client: orders: Shop.Client→Shop.Api GET /api/Orders, POST /api/Orders, DELETE /api/Orders/{id:int} | Shop.Api→host:orders-db ConnectionStrings:Orders',
    ]);
    const b = new SnapshotBuilder('Shop');
    const shop = b.object('system', 'Shop', {
      source: { repo: 'https://github.com/acme/shop', ref: '', path: '' },
    });
    const p = proposeFromScan(
      b.snapshot,
      shop.id,
      f,
      { repo: 'https://github.com/acme/shop', ref: '', path: '' },
      'sha',
    );
    expect(p.spec.flows?.find((x) => x.name === 'Orders (Shop Client)')).toEqual({
      name: 'Orders (Shop Client)',
      diagram: 'Shop',
      steps: [
        {
          from: 'Shop/Shop Client',
          to: 'Shop/Shop API',
          description: 'GET /api/Orders, POST /api/Orders, DELETE /api/Orders/{id:int}',
        },
      ],
    });
    const plan = planSync(b.snapshot, p.spec);
    expect(plan.warnings).toEqual([]);
    expect(plan.summary).toContain('+ flow Orders (Shop Client) (1 step)');
  });
});
