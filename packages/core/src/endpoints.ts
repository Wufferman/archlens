/**
 * Endpoints in code: the HTTP routes a back-end serves and the HTTP calls a front-end (or another service)
 * makes, read from source with patterns, never by running anything. A call and a route match when their
 * method and path agree (path parameters match anything; a call may carry a base path the route's mount
 * point adds, or the other way round). The data types on both sides, when named, back the match up.
 *
 * Covers the common styles: ASP.NET Core controllers and minimal APIs, Blazor's HttpClient, Express, Fastify,
 * Koa, Hono, NestJS, FastAPI, Flask, Spring, Go's net/http, Gin, Echo, chi and Fiber; fetch, axios, ky,
 * Angular's HttpClient, ofetch/$fetch and useFetch. Anything else is simply not found.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ANY';

export interface Endpoint {
  method: HttpMethod;
  /** As written, with the controller's or group's prefix added: "/api/orders/{id}". */
  path: string;
  file: string;
  line: number;
  /** The data type named at the call or route (request or response), if any: "OrderDto". */
  type?: string;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const upper = (m: string): HttpMethod => {
  const u = m.toUpperCase();
  return (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).find((x) => u.startsWith(x)) ?? 'ANY';
};
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
const joinPath = (a: string, b: string) => {
  if (!a) return b;
  if (!b) return a;
  return `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`;
};
/** The innermost type in Task<ActionResult<List<OrderDto>>>, Observable<Order[]>, Promise<Order>. */
export function coreType(t: string | undefined): string | undefined {
  if (!t) return undefined;
  let s = t.replace(/\s+/g, '');
  for (;;) {
    const m =
      /^(?:Task|ValueTask|ActionResult|IActionResult|Results|Ok|Observable|Promise|List|IList|IEnumerable|IReadOnlyList|ICollection|Array|ReadonlyArray|Response|ResponseEntity|Mono|Flux|Optional)<(.+)>$/.exec(
        s,
      );
    if (!m) break;
    s = m[1]!.split(',')[0]!;
  }
  s = s.replace(/\[\]$/, '').replace(/\?$/, '');
  if (!/^[A-Z][A-Za-z0-9_]*$/.test(s)) return undefined;
  if (
    /^(String|Object|Boolean|Number|Int32|Int64|Guid|Void|IActionResult|IResult|Any|Unit)$/.test(s)
  )
    return undefined;
  return s;
}

// ---------------------------------------------------------------------------------------------
// Routes a back-end serves

export function routesIn(file: string, text: string): Endpoint[] {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
  const out: Endpoint[] = [];
  const add = (method: string, path: string, index: number, type?: string) => {
    if (!/^\/?[\w{}[\]:<>.*/-]*$/.test(path)) return;
    out.push({
      method: upper(method),
      path: path.startsWith('/') ? path : `/${path}`,
      file,
      line: lineAt(text, index),
      type: coreType(type),
    });
  };

  if (ext === 'cs') {
    // Minimal APIs: app.MapGet("/x", (OrderDto o) => …), with MapGroup prefixes held in variables.
    const groups = new Map<string, string>();
    for (const m of text.matchAll(/(\w+)\s*=\s*(\w+)\.MapGroup\(\s*"([^"]*)"/g))
      groups.set(m[1]!, joinPath(groups.get(m[2]!) ?? '', m[3]!));
    for (const m of text.matchAll(
      /(\w+)\.Map(Get|Post|Put|Patch|Delete|Methods)\(\s*"([^"]*)"\s*,([^\n]*)/g,
    )) {
      const typed = /\(\s*(?:\[\w+\]\s*)?([A-Z]\w*(?:<[\w<>,\s]+>)?)\s+\w+\s*[,)]/.exec(m[4]!)?.[1];
      add(m[2]!, joinPath(groups.get(m[1]!) ?? '', m[3]!), m.index!, typed);
    }
    // Controllers: [Route("api/[controller]")] on the class, [HttpGet("{id}")] on actions.
    for (const cls of text.matchAll(
      /((?:\[(?:[^[\]]|\[[^\]]*\])*\]\s*)*)(?:public\s+)?(?:sealed\s+|abstract\s+|partial\s+)*class\s+(\w+)[^{]*\{/g,
    )) {
      const attrs = cls[1] ?? '';
      const name = cls[2]!;
      if (!/Controller\b|\[ApiController\]/.test(`${name}${attrs}`)) continue;
      const controller = name.replace(/Controller$/, '');
      const prefix = (/\[Route\(\s*"([^"]*)"/.exec(attrs)?.[1] ?? '').replace(
        /\[controller\]/gi,
        controller,
      );
      const start = cls.index! + cls[0].length;
      const body = text.slice(start, findClassEnd(text, start));
      for (const a of body.matchAll(
        /\[(Http(Get|Post|Put|Patch|Delete))(?:\(\s*"([^"]*)"[^)]*\))?\]([\s\S]{0,400}?)\b(?:public|private|protected|internal)\s+(?:async\s+|static\s+|virtual\s+|override\s+)*([\w<>[\],.?\s]+?)\s+(\w+)\s*\(([^)]*)\)/g,
      )) {
        const own = a[3] ?? /\[Route\(\s*"([^"]*)"/.exec(a[4] ?? '')?.[1] ?? '';
        const path = (
          own.startsWith('/') || own.startsWith('~/')
            ? own.replace(/^~/, '')
            : joinPath(prefix, own)
        ).replace(/\[action\]/gi, a[6]!);
        const body = /\[FromBody\]\s*([A-Z][\w<>[\]]*)/.exec(a[7] ?? '')?.[1];
        add(a[2]!, path, start + a.index!, coreType(a[5]) ?? body);
      }
    }
    return out;
  }

  if (/^(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(ext)) {
    // NestJS: @Controller('orders') and @Get(':id').
    const nest = /@Controller\(\s*['"`]([^'"`]*)['"`]/.exec(text);
    if (nest || /@Controller\(\s*\)/.test(text)) {
      for (const m of text.matchAll(
        /@(Get|Post|Put|Patch|Delete|All)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)([\s\S]{0,300}?)\)\s*(?::\s*([^{]+))?\{/g,
      )) {
        const body = /@Body\(\)\s*\w+\s*:\s*([A-Z]\w*)/.exec(m[3] ?? '')?.[1];
        add(m[1]!, joinPath(nest?.[1] ?? '', m[2] ?? ''), m.index!, coreType(m[4]?.trim()) ?? body);
      }
    }
    // Express, Fastify, Koa, Hono: app.get('/x', …), router.post("/x", …), fastify.route({ method, url }).
    for (const m of text.matchAll(
      new RegExp(
        `\\b(?:app|router|server|api|routes|fastify|instance|r|hono)\\.(${METHODS.join('|')}|all)(?:<[^>]*>)?\\(\\s*['"\`]([^'"\`]+)['"\`]`,
        'gi',
      ),
    ))
      add(m[1]!, m[2]!, m.index!);
    for (const m of text.matchAll(
      /\.route\(\s*\{[^}]*?method:\s*['"](\w+)['"][^}]*?url:\s*['"]([^'"]+)['"]/g,
    ))
      add(m[1]!, m[2]!, m.index!);
    return out;
  }

  if (ext === 'py') {
    // FastAPI / Flask: @app.get("/x"), @router.post("/x", response_model=Order), @app.route("/x", methods=["POST"]).
    const prefix = /APIRouter\([^)]*prefix\s*=\s*['"]([^'"]+)['"]/.exec(text)?.[1] ?? '';
    for (const m of text.matchAll(
      /@\w+\.(get|post|put|patch|delete)\(\s*['"]([^'"]*)['"]([^)]*)\)/g,
    ))
      add(
        m[1]!,
        joinPath(prefix, m[2]!),
        m.index!,
        /response_model\s*=\s*(?:list\[)?([A-Z]\w*)/.exec(m[3]!)?.[1],
      );
    for (const m of text.matchAll(
      /@\w+\.route\(\s*['"]([^'"]*)['"](?:[^)]*methods\s*=\s*\[\s*['"](\w+)['"])?/g,
    ))
      add(m[2] ?? 'GET', joinPath(prefix, m[1]!), m.index!);
    return out;
  }

  if (ext === 'java' || ext === 'kt') {
    const prefix =
      /@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)"/.exec(text)?.[1] ?? '';
    for (const m of text.matchAll(
      /@(Get|Post|Put|Patch|Delete)Mapping(?:\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)"[^)]*\))?([\s\S]{0,200}?)(?:public\s+)?([\w<>[\],?\s]+?)\s+\w+\s*\(/g,
    ))
      add(m[1]!, joinPath(prefix, m[2] ?? ''), m.index!, coreType(m[4]?.trim()));
    return out;
  }

  if (ext === 'go') {
    for (const m of text.matchAll(
      /\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"/g,
    ))
      add(m[1]!, m[2]!, m.index!);
    for (const m of text.matchAll(
      /(?:HandleFunc|Handle)\(\s*"(?:(GET|POST|PUT|PATCH|DELETE)\s+)?([^"]+)"/g,
    ))
      add(m[1] ?? 'ANY', m[2]!, m.index!);
  }
  return out;
}

function findClassEnd(text: string, start: number): number {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length;
}

// ---------------------------------------------------------------------------------------------
// Calls a front-end makes

/** The path in a call's URL argument: a literal, a template or an interpolated C# string, base URL dropped. */
export function callPath(arg: string): string | null {
  let s = arg.trim();
  const q = s[0];
  if (q === '$' && s[1] === '"') s = s.slice(1);
  const quote = s[0];
  if (!quote || !`'"\``.includes(quote)) return null;
  const end = s.indexOf(quote, 1);
  if (end < 0) return null;
  let body = s.slice(1, end);
  const rest = s.slice(end + 1).trim();
  // "api/orders/" + id
  if (rest.startsWith('+')) body += '{x}';
  body = body.replace(/\$\{[^}]*\}|\{[^}]*\}/g, '{x}');
  // A leading placeholder is the base URL.
  body = body.replace(/^\{x\}/, '');
  if (/^https?:\/\//i.test(body)) body = body.replace(/^https?:\/\/[^/]*/i, '');
  body = body.split(/[?#]/)[0]!;
  if (
    !body ||
    body === '/' ||
    !/[a-z]/i.test(body) ||
    /\s/.test(body) ||
    /\.(js|css|png|svg|json|html|ico|woff2?)$/i.test(body)
  )
    return null;
  return body.startsWith('/') ? body : `/${body}`;
}

export function callsIn(file: string, text: string): Endpoint[] {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
  const out: Endpoint[] = [];
  const add = (method: string, arg: string, index: number, type?: string) => {
    const path = callPath(arg);
    if (path)
      out.push({
        method: upper(method),
        path,
        file,
        line: lineAt(text, index),
        type: coreType(type),
      });
  };
  if (ext === 'cs' || ext === 'razor' || ext === 'cshtml') {
    // HttpClient: GetFromJsonAsync<OrderDto[]>("api/orders"), PostAsJsonAsync("api/orders", order), GetAsync($"…").
    for (const m of text.matchAll(
      /\.(Get|Post|Put|Patch|Delete)(?:FromJson|AsJson|Json|String|Stream|ByteArray)?Async(?:<([^>(]+(?:<[^>]*>)?[^>(]*)>)?\(\s*((?:\$?"[^"\n]*"|[\w.]+)(?:\s*\+\s*[\w.]+)?)([^;\n]*)/g,
    )) {
      if (!m[3]!.includes('"')) continue;
      const sent =
        m[1] !== 'Get' && m[1] !== 'Delete'
          ? /^\s*,\s*(?:new\s+([A-Z]\w*))?/.exec(m[4] ?? '')?.[1]
          : undefined;
      add(m[1]!, m[3]!, m.index!, m[2] ?? sent);
    }
    return out;
  }
  if (!/^(ts|tsx|js|jsx|mjs|cjs|mts|cts|vue|svelte)$/.test(ext)) return out;
  const arg = String.raw`(\$?['"\`][^'"\`\n]*['"\`](?:\s*\+\s*[\w.]+)?)`;
  // fetch(url, { method: 'POST' }), $fetch, ofetch, useFetch, ky(url)
  for (const m of text.matchAll(
    new RegExp(
      String.raw`\b(?:fetch|\$fetch|ofetch|useFetch|useLazyFetch|ky)(?:<([\w[\]<>]+)>)?\(\s*${arg}([^)]{0,200})`,
      'g',
    ),
  )) {
    const method = /method:\s*['"](\w+)['"]/i.exec(m[3] ?? '')?.[1] ?? 'GET';
    add(method, m[2]!, m.index!, m[1]);
  }
  // axios.get<Order[]>(url), http.post<Order>(url, body) (Angular), api.delete(url), ky.post(url)
  for (const m of text.matchAll(
    new RegExp(
      String.raw`\b(?:axios|http|this\.http|httpClient|this\.httpClient|api|client|instance|ky|\$http|request)\.(get|post|put|patch|delete)(?:<([\w[\]<>,\s]+)>)?\(\s*${arg}`,
      'g',
    ),
  ))
    add(m[1]!, m[3]!, m.index!, m[2]);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Data types: the field names of classes, records and interfaces, to tell whether two names are one shape.

export function typesIn(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const norm = (f: string) => f.replace(/^_/, '').toLowerCase();
  // C# records: record OrderDto(int Id, string Name);
  for (const m of text.matchAll(/\brecord\s+(?:class\s+|struct\s+)?(\w+)\s*\(([^)]*)\)/g))
    out.set(
      m[1]!,
      [...m[2]!.matchAll(/([A-Za-z_]\w*)\s*(?:=[^,]*)?(?:,|$)/g)].map((f) => norm(f[1]!)),
    );
  // C# classes: public string Name { get; set; }
  for (const m of text.matchAll(/\b(?:class|record)\s+(\w+)[^{(;]*\{([\s\S]*?)\n\s*\}/g)) {
    const fields = [...m[2]!.matchAll(/public\s+[\w<>[\]?,\s]+?\s+(\w+)\s*\{\s*get/g)].map((f) =>
      norm(f[1]!),
    );
    if (fields.length) out.set(m[1]!, fields);
  }
  // TypeScript: interface Order { id: number; total?: number } and type Order = { … }
  for (const m of text.matchAll(
    /\b(?:interface\s+(\w+)(?:<[^>]*>)?(?:\s+extends\s+[^{]+)?|type\s+(\w+)(?:<[^>]*>)?\s*=)\s*\{([^{}]*)\}/g,
  )) {
    const fields = [
      ...m[3]!.matchAll(/(?:^|[;,\n])\s*(?:readonly\s+)?['"]?([A-Za-z_$][\w$]*)['"]?\??\s*:/g),
    ].map((f) => norm(f[1]!));
    if (fields.length) out.set((m[1] ?? m[2])!, fields);
  }
  // Python: class Order(BaseModel): id: int
  for (const m of text.matchAll(
    /^class\s+(\w+)\((?:BaseModel|Schema|TypedDict)\):\n((?:[ \t]+\w+\s*:[^\n]*\n?)+)/gm,
  ))
    out.set(
      m[1]!,
      [...m[2]!.matchAll(/^[ \t]+(\w+)\s*:/gm)].map((f) => norm(f[1]!)),
    );
  return out;
}

// ---------------------------------------------------------------------------------------------
// Matching

const segments = (p: string) =>
  p
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
    .map((s) => (/^(\{.*\}|:\w+\??|<[^>]*>|\[[^\]]*\]|\*\w*)$/.test(s) ? '*' : s));

/** How well a call's path fits a route's: 3 exact, 2 one side has an extra leading prefix, 0 no match. */
export function pathScore(call: string, route: string): number {
  const a = segments(call);
  const b = segments(route);
  const eq = (x: string[], y: string[]) =>
    x.length === y.length && x.every((s, i) => s === y[i] || s === '*' || y[i] === '*');
  const literal = (x: string[]) => x.filter((s) => s !== '*').length;
  if (!a.length || !b.length) return 0;
  if (eq(a, b)) return literal(a) ? 3 : 0;
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  // A mount point or base path the other side does not show: /api/orders ~ /orders. The shorter side must still
  // say something specific (two segments, or one that is not a common word).
  if (
    eq(long.slice(long.length - short.length), short) &&
    (short.length >= 2 ||
      (literal(short) === 1 && !/^(api|v\d+|health|status|index|login|logout|me)$/.test(short[0]!)))
  )
    return 2;
  return 0;
}

const shapeName = (t: string) =>
  t.toLowerCase().replace(/(dto|model|response|request|resource|vm|viewmodel|entity|data)$/, '');

/** Do two type names (and their fields, if known) describe the same data? Returns a note, or ''. */
export function sameShape(
  a: string | undefined,
  b: string | undefined,
  types: Map<string, string[]>,
): string {
  if (!a || !b) return '';
  if (a === b || shapeName(a) === shapeName(b)) return a === b ? `both use ${a}` : `${a} ~ ${b}`;
  const fa = types.get(a);
  const fb = types.get(b);
  if (!fa?.length || !fb?.length) return '';
  const common = fa.filter((f) => fb.includes(f));
  return common.length >= 2 && common.length / new Set([...fa, ...fb]).size >= 0.6
    ? `${a} and ${b} share ${common.slice(0, 4).join(', ')}`
    : '';
}

export interface EndpointMatch {
  call: Endpoint;
  route: Endpoint;
  score: number;
  shape: string;
}

/** The best route for each call (among `routes`), when there is a clear one. */
export function matchCalls(
  calls: Endpoint[],
  routes: Endpoint[],
  types: Map<string, string[]>,
): EndpointMatch[] {
  const out: EndpointMatch[] = [];
  for (const call of calls) {
    let best: EndpointMatch | undefined;
    let tie = false;
    for (const route of routes) {
      if (call.method !== route.method && route.method !== 'ANY' && call.method !== 'ANY') continue;
      const p = pathScore(call.path, route.path);
      if (!p) continue;
      const shape = sameShape(call.type, route.type, types);
      const score = p + (shape ? 1 : 0);
      if (!best || score > best.score) {
        best = { call, route, score, shape };
        tie = false;
      } else if (score === best.score && route.file !== best.route.file) tie = true;
    }
    if (best && !tie) out.push(best);
  }
  return out;
}
