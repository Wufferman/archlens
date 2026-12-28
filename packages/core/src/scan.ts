/**
 * The code scanner: reads a repository snapshot (a file list plus the contents of the few files
 * that matter) and finds **facts with evidence**: deployable apps, data stores, the connections
 * between them, CI pipelines, owners, and (inside one app) components and their imports.
 *
 * Deterministic and explainable: only parsing, never running anything. `proposeFromScan`
 * (scan-propose.ts) turns the facts into a sync spec for the existing preview/apply flow.
 */
import { parseAllDocuments, parse as parseYaml } from 'yaml';
import { callsIn, matchCalls, routesIn, typesIn, type Endpoint } from './endpoints';

export interface Evidence {
  file: string;
  line?: number;
  note: string;
}

export type UnitKind = 'app' | 'store' | 'library';

/** A deployable unit (app), a data store, or a shared library. */
export interface UnitFact {
  /** Unique within one scan. */
  key: string;
  /** As written in the code (package or service name). */
  name: string;
  /** Folder in the repository ('' for the root; '' for image-only services). */
  path: string;
  kind: UnitKind;
  technologies: string[];
  description: string;
  /** Host names, service names and package names that refer to this unit (lower case). */
  aliases: string[];
  packageName?: string;
  /** Package names this unit depends on (to find in-repo libraries). */
  dependsOn: string[];
  owners: string[];
  evidence: Evidence[];
  /** The name came only from a folder name (a service name is better). */
  weakName?: boolean;
  /** Runs in the browser or on a device (React, Blazor WebAssembly, MAUI…): it calls back-ends, nobody calls it. */
  frontend?: boolean;
}

/** A unit talks to another unit (`unit:<key>`) or to a host name (`host:<name>`). */
export interface LinkFact {
  from: string;
  to: string;
  technology: string;
  description: string;
  evidence: Evidence;
  /** HTTP endpoints this link calls, when it was found from calls in code. */
  endpoints?: { method: string; path: string }[];
}

/**
 * A path through the code: a front-end's calls to one resource (orders, customers…) and what the back-end that
 * serves them uses (its stores and services). Steps are links of this scan, from unit to unit or host.
 */
export interface FlowFact {
  /** The resource, as in the route ("orders"). */
  name: string;
  /** The unit the flow starts in. */
  start: string;
  steps: { from: string; to: string; description: string }[];
  evidence: Evidence;
}

export interface PipelineFact {
  name: string;
  provider: string;
  file: string;
  branches: string[];
  environments: string[];
  /** Folders the workflow is limited to (on.push.paths). */
  paths: string[];
  evidence: Evidence;
}

/** A folder of code inside one app. */
export interface ComponentFact {
  key: string;
  name: string;
  path: string;
  technologies: string[];
  files: number;
  evidence: Evidence;
}

export interface ComponentLinkFact {
  from: string;
  to: string;
  /** Imports pointing into the other component. */
  count: number;
  /** Types of the other component this one uses (injected, constructed, called), found by name. */
  uses?: string[];
  evidence: Evidence;
}

export interface ScanFacts {
  root: string;
  units: UnitFact[];
  links: LinkFact[];
  pipelines: PipelineFact[];
  components: ComponentFact[];
  componentLinks: ComponentLinkFact[];
  flows: FlowFact[];
  notes: string[];
}

export interface ScanInput {
  /** Folder to scan ('' for the whole repository). */
  root: string;
  /** Every file path in the repository (or at least under `root`). */
  paths: readonly string[];
  /** Contents of the files `filesToRead` asked for (undefined: not read). */
  read(path: string): string | undefined;
  /** Repository name, for a unit at the repository root without a better name. */
  repoName: string;
  /** Also find components and their imports (scanning an app). */
  components?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Paths

export const IGNORED =
  /(^|\/)(node_modules|vendor|dist|build|out|target|coverage|\.git|\.next|\.nuxt|\.svelte-kit|\.turbo|\.cache|__pycache__|\.venv|venv|env|bin|obj|third_party|external|\.idea|\.vscode)(\/|$)/;
export const TESTISH =
  /(^|\/)(tests?|__tests__|specs?|e2e|mocks?|__mocks__|fixtures|testdata|test-utils|stories|__snapshots__)(\/|$)|\.(test|spec|stories)\.\w+$|_test\.go$|Tests?\.(cs|java|kt)$/;

export const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const join = (a: string, b: string) => (a ? (b ? `${a}/${b}` : a) : b);
const under = (p: string, root: string) => !root || p === root || p.startsWith(`${root}/`);

/** Normalise `a/./b/../c` (no leading slash); null when it climbs above the root. */
function normalisePath(p: string): string | null {
  const out: string[] = [];
  for (const s of p.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(s);
  }
  return out.join('/');
}

const CODE_EXT: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  vue: 'Vue',
  svelte: 'Svelte',
  go: 'Go',
  py: 'Python',
  java: 'Java',
  kt: 'Kotlin',
  cs: 'C#',
  razor: 'Razor',
  rs: 'Rust',
  rb: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  scala: 'Scala',
  ex: 'Elixir',
  exs: 'Elixir',
};
const extOf = (p: string) => {
  const b = baseOf(p);
  return b.includes('.') ? b.slice(b.lastIndexOf('.') + 1).toLowerCase() : '';
};
const isCode = (p: string) => !!CODE_EXT[extOf(p)] && !p.endsWith('.d.ts');

// Files worth reading, by name.
const MANIFESTS =
  /^(package\.json|go\.mod|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|.+\.csproj|Cargo\.toml|pyproject\.toml|requirements\.txt|setup\.py|manage\.py|main\.py|app\.py|Dockerfile|.+\.Dockerfile|Dockerfile\..+|(docker-)?compose(\.[\w-]+)?\.ya?ml|CODEOWNERS|\.env\.(example|sample|template|dist)|example\.env|appsettings(\.\w+)?\.json|application(-\w+)?\.(properties|ya?ml)|(openapi|swagger)(\.[\w-]+)?\.(ya?ml|json)|.+\.openapi\.(ya?ml|json)|\.gitlab-ci\.yml|Jenkinsfile|azure-pipelines\.ya?ml|pnpm-workspace\.yaml)$/i;
const COMPOSE = /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/i;
const WORKFLOW = /^\.(github|gitea|forgejo)\/workflows\/[^/]+\.ya?ml$/;
export const K8S_DIR =
  /(^|\/)(k8s|kube|kubernetes|manifests|deploy|deployment|deployments|charts?|helm)(\/|$)/i;

export interface ScanLimits {
  maxManifests: number;
  maxCodeFiles: number;
  maxCodePerComponent: number;
  maxFileBytes: number;
  /** Code files read for HTTP routes and calls (front-end to back-end connections). */
  maxEndpointFiles: number;
}
export const SCAN_LIMITS: ScanLimits = {
  maxEndpointFiles: 160,
  maxManifests: 250,
  maxCodeFiles: 250,
  maxCodePerComponent: 12,
  maxFileBytes: 256 * 1024,
};

/** Which files the scanner needs, given the repository's file list (with sizes when known). */
export function filesToRead(
  files: readonly { path: string; size?: number }[],
  root: string,
  options: { components?: boolean; limits?: Partial<ScanLimits> } = {},
): string[] {
  const limits = { ...SCAN_LIMITS, ...options.limits };
  const small = (f: { size?: number }) => (f.size ?? 0) <= limits.maxFileBytes;
  const candidates = files.filter((f) => !IGNORED.test(f.path) && small(f));
  const wanted: string[] = [];
  for (const f of candidates) {
    const inRoot = under(f.path, root);
    const b = baseOf(f.path);
    // Workflows and CODEOWNERS live at the repository root whatever folder is scanned.
    // Workflows, CODEOWNERS and compose files describe the whole repository: read them
    // whatever folder is scanned (compose tells how an app in a sub-folder is wired).
    if (
      WORKFLOW.test(f.path) ||
      (/^CODEOWNERS$/.test(b) && dirOf(f.path).split('/').length <= 1) ||
      COMPOSE.test(b)
    )
      wanted.push(f.path);
    else if (inRoot && MANIFESTS.test(b)) wanted.push(f.path);
    else if (inRoot && /\.ya?ml$/i.test(b) && K8S_DIR.test(dirOf(f.path))) wanted.push(f.path);
  }
  const out = [...new Set(wanted)].slice(0, limits.maxManifests);
  // Code that likely serves routes or calls them, named so (controllers, routes, api clients, services, pages).
  const endpointFiles = candidates
    .filter((f) => under(f.path, root) && ENDPOINT_EXT.test(f.path) && !TESTISH.test(f.path))
    .map((f) => ({ f, rank: endpointRank(f.path) }))
    .filter((x) => x.rank < 3)
    .sort(
      (a, b) =>
        a.rank - b.rank || (a.f.size ?? 0) - (b.f.size ?? 0) || a.f.path.localeCompare(b.f.path),
    )
    .slice(0, limits.maxEndpointFiles)
    .map((x) => x.f.path);
  out.push(...endpointFiles.filter((p) => !out.includes(p)));
  if (options.components) {
    const plan = componentFolders(
      candidates.map((f) => f.path),
      root,
    );
    let total = 0;
    for (const c of plan.folders) {
      const code = candidates
        .filter((f) => under(f.path, c.path) && isCode(f.path) && !TESTISH.test(f.path))
        .sort((a, b) => (a.size ?? 0) - (b.size ?? 0) || a.path.localeCompare(b.path))
        .slice(0, limits.maxCodePerComponent);
      for (const f of code) {
        if (total >= limits.maxCodeFiles) break;
        out.push(f.path);
        total++;
      }
    }
  }
  return out;
}

const ENDPOINT_EXT = /\.(cs|razor|ts|tsx|js|jsx|mjs|vue|svelte|py|java|kt|go)$/i;
/** 0: named for routes or clients; 1: in such a folder; 2: an entry point or a page; 3: not read. */
function endpointRank(path: string): number {
  const b = baseOf(path).replace(/\.[^.]+$/, '');
  // The file's own folder only: a monorepo's top-level services/ says nothing about the files deep inside it.
  const d = baseOf(dirOf(path));
  if (
    /(controller|routes?|router|endpoints?|api|client|handlers?|resource|views|urls|gateway|proxy)$/i.test(
      b,
    ) ||
    /^(routes?|api|endpoints?)$/i.test(b)
  )
    return 0;
  if (
    /(^|\/)(controllers|routes|routers|endpoints|api|apis|handlers|services|clients|http|resources|features)(\/|$)/i.test(
      d,
    )
  )
    return 1;
  if (
    /^(program|startup|main|app|server|index)$/i.test(b) ||
    /\.razor$/i.test(path) ||
    /^(pages|views|store|stores|hooks|composables)$/i.test(d)
  )
    return 2;
  return 3;
}

// ---------------------------------------------------------------------------------------------
// Technologies

const NPM_TECH: Record<string, string> = {
  react: 'React',
  next: 'Next.js',
  vue: 'Vue',
  nuxt: 'Nuxt',
  '@angular/core': 'Angular',
  svelte: 'Svelte',
  '@sveltejs/kit': 'SvelteKit',
  'solid-js': 'Solid',
  express: 'Express',
  fastify: 'Fastify',
  '@nestjs/core': 'NestJS',
  koa: 'Koa',
  hono: 'Hono',
  'react-native': 'React Native',
  expo: 'Expo',
  electron: 'Electron',
  preact: 'Preact',
  lit: 'Lit',
  astro: 'Astro',
  gatsby: 'Gatsby',
  '@remix-run/react': 'Remix',
  '@builder.io/qwik': 'Qwik',
  'ember-source': 'Ember',
  alpinejs: 'Alpine.js',
  'htmx.org': 'htmx',
  '@ionic/core': 'Ionic',
  '@capacitor/core': 'Capacitor',
  vite: 'Vite',
  graphql: 'GraphQL',
  '@apollo/server': 'GraphQL',
  'socket.io': 'WebSocket',
  ws: 'WebSocket',
  '@grpc/grpc-js': 'gRPC',
  '@prisma/client': 'Prisma',
  typeorm: 'TypeORM',
  kysely: 'Kysely',
};
const NPM_FRONTEND = new Set([
  'react',
  'next',
  'vue',
  'nuxt',
  '@angular/core',
  'svelte',
  '@sveltejs/kit',
  'solid-js',
  'preact',
  'lit',
  'astro',
  'gatsby',
  '@remix-run/react',
  '@builder.io/qwik',
  'ember-source',
  'alpinejs',
  'htmx.org',
  'react-native',
  'expo',
  '@ionic/core',
  '@capacitor/core',
]);
/** Front-end build tools: a package with one of these and a dev or build script is a front-end. */
const NPM_BUNDLER = new Set(['vite', 'webpack', 'parcel', '@rsbuild/core', 'esbuild', 'rollup']);
const NPM_SERVER = new Set([
  'express',
  'fastify',
  '@nestjs/core',
  'koa',
  'hono',
  'next',
  'nuxt',
  '@sveltejs/kit',
]);

const GO_TECH: [RegExp, string][] = [
  [/github\.com\/gin-gonic\/gin/, 'Gin'],
  [/github\.com\/labstack\/echo/, 'Echo'],
  [/github\.com\/gofiber\/fiber/, 'Fiber'],
  [/github\.com\/go-chi\/chi/, 'chi'],
  [/google\.golang\.org\/grpc/, 'gRPC'],
  [/github\.com\/gorilla\/mux/, 'gorilla/mux'],
];
const PY_TECH: Record<string, string> = {
  fastapi: 'FastAPI',
  django: 'Django',
  flask: 'Flask',
  celery: 'Celery',
  starlette: 'Starlette',
  aiohttp: 'aiohttp',
};
const PY_WEB = new Set(['fastapi', 'django', 'flask', 'starlette', 'aiohttp']);
const RUST_TECH: Record<string, string> = {
  'actix-web': 'Actix',
  axum: 'Axum',
  rocket: 'Rocket',
  tonic: 'gRPC',
};

/** Data stores and brokers, by container image. */
const STORE_IMAGES: [RegExp, string][] = [
  [/(^|\/)postgres(ql)?(:|$)|postgis/, 'PostgreSQL'],
  [/(^|\/)mysql(:|$)/, 'MySQL'],
  [/(^|\/)mariadb(:|$)/, 'MariaDB'],
  [/(^|\/)mongo(db)?(:|$)/, 'MongoDB'],
  [/(^|\/)redis(-stack)?(:|$)/, 'Redis'],
  [/(^|\/)valkey(:|$)/, 'Valkey'],
  [/(^|\/)rabbitmq(:|$)/, 'RabbitMQ'],
  [/kafka/, 'Kafka'],
  [/(^|\/)(elasticsearch|elastic)(:|$)/, 'Elasticsearch'],
  [/(^|\/)opensearch(:|$)/, 'OpenSearch'],
  [/(^|\/)minio(:|$)/, 'MinIO'],
  [/(^|\/)memcached(:|$)/, 'Memcached'],
  [/(^|\/)nats(:|$)/, 'NATS'],
  [/(^|\/)cassandra(:|$)/, 'Cassandra'],
  [/clickhouse/, 'ClickHouse'],
  [/influxdb/, 'InfluxDB'],
  [/mssql|sql\/server/, 'SQL Server'],
  [/(^|\/)couchdb(:|$)/, 'CouchDB'],
  [/(^|\/)neo4j(:|$)/, 'Neo4j'],
];
/**
 * What a .csproj builds. The SDK says most of it (Microsoft.NET.Sdk.Web, .BlazorWebAssembly, .Razor, .Worker),
 * written as the Project's Sdk attribute (possibly with a version: "Microsoft.NET.Sdk.Web/8.0") or as <Sdk Name>.
 * Blazor WebAssembly and MAUI run on the person's device: front-ends. A web project with .razor files is a
 * Blazor (server or united) app; a Razor class library holds shared components.
 */
export function dotnetProject(
  text: string,
  hasRazorFiles: boolean,
): { sdk: string; app: boolean; frontend: boolean; technologies: string[] } {
  const sdk = (
    /<Project\s[^>]*\bSdk="([^"]+)"/.exec(text)?.[1] ??
    /<Sdk\s+Name="([^"]+)"/.exec(text)?.[1] ??
    ''
  ).replace(/\/.*$/, '');
  const ref = (name: string) =>
    new RegExp(`<PackageReference\\s+Include="${name.replace(/\./g, '\\.')}"`, 'i').test(text);
  const flag = (name: string) => new RegExp(`<${name}>\\s*true\\s*</${name}>`, 'i').test(text);
  const exe = /<OutputType>\s*(Win)?Exe\s*<\/OutputType>/i.test(text);
  const wasm =
    sdk.endsWith('.BlazorWebAssembly') || ref('Microsoft.AspNetCore.Components.WebAssembly');
  const maui = flag('UseMaui');
  const desktop = flag('UseWPF') || flag('UseWindowsForms');
  const web = sdk.endsWith('.Web');
  const blazorServer =
    web && !wasm && (hasRazorFiles || ref('Microsoft.AspNetCore.Components.Web'));
  const razorLib = sdk.endsWith('.Razor');
  const technologies = [
    web ? 'ASP.NET Core' : '',
    sdk.endsWith('.Worker') ? '.NET Worker' : '',
    wasm ? 'Blazor WebAssembly' : '',
    blazorServer ? 'Blazor' : '',
    razorLib ? 'Razor components' : '',
    maui ? '.NET MAUI' : '',
    maui && hasRazorFiles ? 'Blazor Hybrid' : '',
    flag('UseWPF') ? 'WPF' : '',
    flag('UseWindowsForms') ? 'Windows Forms' : '',
  ].filter(Boolean);
  return {
    sdk,
    app: web || wasm || maui || desktop || sdk.endsWith('.Worker') || exe,
    frontend: wasm || maui || desktop,
    technologies,
  };
}

export function storeTechnology(image: string): string | null {
  const i = image.toLowerCase();
  for (const [re, t] of STORE_IMAGES) if (re.test(i)) return t;
  return null;
}

const BASE_IMAGE_TECH: [RegExp, string][] = [
  [/(^|\/)node(:|$)/, 'Node.js'],
  [/(^|\/)(python|pypy)(:|$)/, 'Python'],
  [/(^|\/)golang(:|$)/, 'Go'],
  [/(openjdk|eclipse-temurin|amazoncorretto|maven|gradle)/, 'Java'],
  [/dotnet/, '.NET'],
  [/(^|\/)nginx(:|$)/, 'nginx'],
  [/(^|\/)php(:|$)/, 'PHP'],
  [/(^|\/)ruby(:|$)/, 'Ruby'],
  [/(^|\/)rust(:|$)/, 'Rust'],
  [/(^|\/)(bun|oven\/bun)(:|$)/, 'Bun'],
  [/(^|\/)deno(:|$)/, 'Deno'],
];

/** Connection technology from a URL scheme (or a JDBC sub-protocol). */
const SCHEME_TECH: Record<string, string> = {
  postgres: 'PostgreSQL',
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  mongodb: 'MongoDB',
  'mongodb+srv': 'MongoDB',
  redis: 'Redis',
  rediss: 'Redis',
  amqp: 'AMQP',
  amqps: 'AMQP',
  kafka: 'Kafka',
  nats: 'NATS',
  http: 'HTTP',
  https: 'HTTPS',
  ws: 'WebSocket',
  wss: 'WebSocket',
  grpc: 'gRPC',
  sqlserver: 'SQL Server',
  mssql: 'SQL Server',
  ldap: 'LDAP',
  ldaps: 'LDAP',
  smtp: 'SMTP',
  ftp: 'FTP',
  sftp: 'SFTP',
  s3: 'S3',
};
const KEY_TECH: [RegExp, string][] = [
  [/POSTGRES|PG_?HOST|PGHOST/i, 'PostgreSQL'],
  [/MYSQL/i, 'MySQL'],
  [/MONGO/i, 'MongoDB'],
  [/REDIS/i, 'Redis'],
  [/RABBIT|AMQP/i, 'AMQP'],
  [/KAFKA/i, 'Kafka'],
  [/ELASTIC/i, 'HTTPS'],
  [/SMTP|MAIL/i, 'SMTP'],
  [/DB_|DATABASE/i, 'SQL'],
];

const LOCAL_HOSTS =
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|host\.docker\.internal|example\.(com|org)|.*\.example\.(com|org))$/i;

const uniq = <T>(xs: Iterable<T>) => [...new Set(xs)];
const lineOf = (text: string, needle: string | RegExp): number | undefined => {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++)
    if (typeof needle === 'string' ? lines[i]!.includes(needle) : needle.test(lines[i]!))
      return i + 1;
  return undefined;
};

// ---------------------------------------------------------------------------------------------
// The scan

export function scanFacts(input: ScanInput): ScanFacts {
  const root = input.root.replace(/^\/+|\/+$/g, '');
  const paths = input.paths.filter((p) => !IGNORED.test(p));
  const pathSet = new Set(paths);
  const notes: string[] = [];
  const units = new Map<string, UnitFact>(); // key -> unit
  const byDir = new Map<string, UnitFact>(); // folder -> unit built from it
  const links: LinkFact[] = [];
  const pipelines: PipelineFact[] = [];
  const owners: { pattern: string; owners: string[] }[] = [];
  const texts = new Map<string, string>();
  for (const p of paths) {
    const t = input.read(p);
    if (t !== undefined) texts.set(p, t);
  }
  const has = (p: string) => pathSet.has(p);
  const hasUnder = (dir: string, re: RegExp) => paths.some((p) => under(p, dir) && re.test(p));

  const unitAt = (dir: string, fallbackName?: string): UnitFact => {
    let u = byDir.get(dir);
    if (!u) {
      const name = fallbackName ?? (dir ? baseOf(dir) : input.repoName);
      u = {
        key: `dir:${dir}`,
        name,
        path: dir,
        kind: 'library',
        technologies: [],
        description: '',
        aliases: [],
        dependsOn: [],
        owners: [],
        evidence: [],
        weakName: !fallbackName,
      };
      byDir.set(dir, u);
      units.set(u.key, u);
    }
    return u;
  };
  const addTech = (u: UnitFact, ...t: string[]) => {
    u.technologies = uniq([...u.technologies, ...t.filter(Boolean)]);
  };
  const setName = (u: UnitFact, name: string) => {
    if (!name) return;
    u.aliases = uniq([...u.aliases, u.name.toLowerCase()]);
    u.name = name;
    u.weakName = false;
  };
  const sorted = [...texts.keys()].filter((p) => under(p, root)).sort();

  // --- build manifests ------------------------------------------------------------------------
  for (const file of sorted) {
    const text = texts.get(file)!;
    const dir = dirOf(file);
    const b = baseOf(file);
    try {
      if (b === 'package.json') {
        const pj = JSON.parse(text) as {
          name?: string;
          description?: string;
          private?: boolean;
          workspaces?: unknown;
          scripts?: Record<string, string>;
          bin?: unknown;
          main?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const deps = { ...pj.dependencies, ...pj.devDependencies };
        const depNames = Object.keys(deps);
        const isWorkspaceRoot = !!pj.workspaces || has(join(dir, 'pnpm-workspace.yaml'));
        const s = pj.scripts ?? {};
        const server = depNames.some((d) => NPM_SERVER.has(d));
        const frontend =
          depNames.some((d) => NPM_FRONTEND.has(d)) ||
          (!server && !pj.bin && depNames.some((d) => NPM_BUNDLER.has(d)) && !!(s.dev || s.build));
        const runnable = !!(s.start || s.serve || pj.bin || (frontend && (s.dev || s.build)));
        if (isWorkspaceRoot && !runnable && !server && !frontend) continue;
        const u = unitAt(dir);
        if (pj.name) setName(u, pj.name.replace(/^@[^/]+\//, ''));
        u.packageName = pj.name;
        if (pj.name) u.aliases = uniq([...u.aliases, pj.name.toLowerCase()]);
        u.description ||= pj.description ?? '';
        u.dependsOn = uniq([...u.dependsOn, ...depNames]);
        addTech(
          u,
          deps.typescript || has(join(dir, 'tsconfig.json')) ? 'TypeScript' : 'JavaScript',
          ...depNames.map((d) => NPM_TECH[d] ?? ''),
          server ? 'Node.js' : '',
        );
        if (runnable || server) u.kind = 'app';
        // Next.js, Nuxt and SvelteKit serve pages and an API: the server side wins.
        if (frontend && runnable && !server) u.frontend = true;
        u.evidence.push({
          file,
          line: lineOf(text, '"name"'),
          note: `package ${pj.name ?? dir}${runnable ? ' (runnable)' : ''}`,
        });
      } else if (b === 'go.mod') {
        const mod = /^module\s+(\S+)/m.exec(text)?.[1] ?? '';
        const u = unitAt(dir);
        if (mod) setName(u, baseOf(mod));
        u.packageName = mod;
        u.aliases = uniq([...u.aliases, mod.toLowerCase()]);
        addTech(u, 'Go', ...GO_TECH.filter(([re]) => re.test(text)).map(([, t]) => t));
        if (has(join(dir, 'main.go')) || hasUnder(join(dir, 'cmd'), /\.go$/)) u.kind = 'app';
        u.evidence.push({ file, line: 1, note: `Go module ${mod}` });
      } else if (b === 'pom.xml') {
        if (/<modules>/.test(text) && !/spring-boot-maven-plugin/.test(text)) continue;
        const own = text
          .replace(/<parent>[\s\S]*?<\/parent>/, '')
          .replace(/<dependencies>[\s\S]*?<\/dependencies>/g, '')
          .replace(/<build>[\s\S]*?<\/build>/, '');
        const artifact = /<artifactId>([^<]+)<\/artifactId>/.exec(own)?.[1]?.trim();
        const u = unitAt(dir);
        if (artifact) setName(u, artifact);
        u.description ||= /<description>([^<]+)<\/description>/.exec(own)?.[1]?.trim() ?? '';
        addTech(
          u,
          /kotlin/.test(text) ? 'Kotlin' : 'Java',
          /spring-boot/.test(text) ? 'Spring Boot' : '',
          /quarkus/.test(text) ? 'Quarkus' : '',
          /micronaut/.test(text) ? 'Micronaut' : '',
        );
        if (/spring-boot-maven-plugin|quarkus-maven-plugin|<packaging>war<\/packaging>/.test(text))
          u.kind = 'app';
        u.evidence.push({
          file,
          line: lineOf(text, '<artifactId>'),
          note: `Maven module ${artifact ?? dir}`,
        });
      } else if (/^build\.gradle(\.kts)?$/.test(b)) {
        const u = unitAt(dir);
        addTech(
          u,
          /kotlin/.test(text) || b.endsWith('.kts') ? 'Kotlin' : 'Java',
          /org\.springframework\.boot/.test(text) ? 'Spring Boot' : '',
        );
        if (/org\.springframework\.boot|\bapplication\b/.test(text)) u.kind = 'app';
        const settings =
          texts.get(join(dir, 'settings.gradle')) ?? texts.get(join(dir, 'settings.gradle.kts'));
        const rootName = settings && /rootProject\.name\s*=\s*['"]([^'"]+)['"]/.exec(settings)?.[1];
        if (rootName) setName(u, rootName);
        u.evidence.push({ file, note: 'Gradle project' });
      } else if (b.endsWith('.csproj')) {
        const p = dotnetProject(text, hasUnder(dir, /\.razor$/));
        const u = unitAt(dir);
        setName(u, b.replace(/\.csproj$/, ''));
        u.packageName = u.name;
        u.aliases = uniq([...u.aliases, u.name.toLowerCase()]);
        addTech(u, 'C#', '.NET', ...p.technologies);
        if (p.app) u.kind = 'app';
        if (p.frontend) u.frontend = true;
        const sdk = p.sdk;
        for (const m of text.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)) {
          const ref = baseOf(m[1]!.replace(/\\/g, '/')).replace(/\.csproj$/, '');
          u.dependsOn = uniq([...u.dependsOn, ref]);
        }
        u.evidence.push({ file, line: 1, note: `.NET project (${sdk || 'SDK'})` });
      } else if (b === 'Cargo.toml') {
        const pkg = /\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m.exec(text)?.[1];
        if (!pkg) continue;
        const u = unitAt(dir);
        setName(u, pkg);
        u.packageName = pkg;
        u.aliases = uniq([...u.aliases, pkg.toLowerCase()]);
        u.description ||= /^description\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? '';
        addTech(
          u,
          'Rust',
          ...Object.entries(RUST_TECH)
            .filter(([d]) => new RegExp(`^${d}\\s*=`, 'm').test(text))
            .map(([, t]) => t),
        );
        if (has(join(dir, 'src/main.rs')) || /\[\[bin\]\]/.test(text)) u.kind = 'app';
        u.evidence.push({ file, line: lineOf(text, 'name'), note: `Rust crate ${pkg}` });
      } else if (b === 'pyproject.toml' || b === 'requirements.txt' || b === 'setup.py') {
        const u = unitAt(dir);
        const name =
          b === 'pyproject.toml'
            ? /^\[(?:project|tool\.poetry)\][\s\S]*?^name\s*=\s*"([^"]+)"/m.exec(text)?.[1]
            : undefined;
        if (name) {
          setName(u, name);
          u.packageName = name;
          u.aliases = uniq([...u.aliases, name.toLowerCase()]);
        }
        if (b === 'pyproject.toml')
          u.description ||= /^description\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? '';
        const lower = text.toLowerCase();
        const found = Object.keys(PY_TECH).filter((d) =>
          new RegExp(`(^|["'\\s])${d}([\\s"'=<>~!\\[;,]|$)`, 'm').test(lower),
        );
        addTech(u, 'Python', ...found.map((d) => PY_TECH[d]!));
        if (
          found.some((d) => PY_WEB.has(d)) ||
          has(join(dir, 'manage.py')) ||
          has(join(dir, 'main.py')) ||
          has(join(dir, 'app.py'))
        )
          u.kind = 'app';
        u.evidence.push({ file, note: `Python project${name ? ` ${name}` : ''}` });
      }
    } catch {
      notes.push(`Could not read ${file}`);
    }
  }

  // --- containers -------------------------------------------------------------------------------
  for (const file of sorted) {
    const b = baseOf(file);
    if (!/^Dockerfile$|\.Dockerfile$|^Dockerfile\./.test(b)) continue;
    const text = texts.get(file)!;
    const dir = dirOf(file);
    const u = unitAt(dir);
    u.kind = 'app';
    const froms = [...text.matchAll(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/gim)].map((m) =>
      m[1]!.toLowerCase(),
    );
    // The last stage is what runs.
    const runtime = froms.at(-1) ?? '';
    addTech(u, ...BASE_IMAGE_TECH.filter(([re]) => re.test(runtime)).map(([, t]) => t));
    addTech(u, 'Docker');
    u.evidence.push({
      file,
      line: lineOf(text, /^\s*FROM/i),
      note: `Dockerfile (runs ${runtime || 'an image'})`,
    });
  }

  // Compose and Kubernetes: services, stores and who talks to whom.
  const serviceUnits = new Map<string, UnitFact>(); // service/host name -> unit
  const envLinks: { from: UnitFact; key: string; value: string; file: string; line?: number }[] =
    [];
  const dependsLinks: { from: UnitFact; to: string; file: string; line?: number }[] = [];

  const imageUnit = (
    name: string,
    image: string,
    file: string,
    line: number | undefined,
    source: string,
  ) => {
    const store = storeTechnology(image);
    const key = `${source}:${name}`;
    let u = units.get(key);
    if (!u) {
      u = {
        key,
        name,
        path: '',
        kind: store ? 'store' : 'app',
        technologies: [],
        description: '',
        aliases: [name.toLowerCase()],
        dependsOn: [],
        owners: [],
        evidence: [],
      };
      units.set(key, u);
    }
    addTech(u, store ?? imageLabel(image));
    u.evidence.push({
      file,
      line,
      note: `${source === 'compose' ? 'Compose service' : 'Kubernetes workload'} ${name} (image ${image})`,
    });
    return u;
  };

  for (const file of [...texts.keys()].sort()) {
    const b = baseOf(file);
    if (!COMPOSE.test(b)) continue;
    const text = texts.get(file)!;
    let doc: { services?: Record<string, Record<string, unknown>> };
    try {
      doc = (parseYaml(text) ?? {}) as typeof doc;
    } catch {
      notes.push(`Could not parse ${file}`);
      continue;
    }
    const dir = dirOf(file);
    for (const [name, svc] of Object.entries(doc.services ?? {})) {
      if (!svc || typeof svc !== 'object') continue;
      const line = lineOf(text, new RegExp(`^\\s{1,4}${escapeRe(name)}:`));
      let u: UnitFact;
      const build = svc.build as string | { context?: string } | undefined;
      const context = typeof build === 'string' ? build : build?.context;
      if (context !== undefined) {
        const target = normalisePath(join(dir, context)) ?? dir;
        u = unitAt(target, undefined);
        if (u.weakName || u.name === input.repoName) setName(u, name);
        u.kind = 'app';
        u.evidence.push({
          file,
          line,
          note: `Compose service ${name} (built from ${context || '.'})`,
        });
      } else if (typeof svc.image === 'string') {
        u = imageUnit(name, svc.image, file, line, 'compose');
      } else continue;
      for (const alias of [name, svc.container_name, svc.hostname])
        if (typeof alias === 'string') {
          u.aliases = uniq([...u.aliases, alias.toLowerCase()]);
          serviceUnits.set(alias.toLowerCase(), u);
        }
      const deps = Array.isArray(svc.depends_on)
        ? svc.depends_on
        : svc.depends_on && typeof svc.depends_on === 'object'
          ? Object.keys(svc.depends_on)
          : [];
      for (const d of deps)
        if (typeof d === 'string') dependsLinks.push({ from: u, to: d, file, line });
      for (const [k, v] of envEntries(svc.environment))
        envLinks.push({ from: u, key: k, value: v, file, line: lineOf(text, k) });
    }
  }

  for (const file of sorted) {
    if (!/\.ya?ml$/i.test(file) || !K8S_DIR.test(dirOf(file)) || /compose/i.test(baseOf(file)))
      continue;
    const text = texts.get(file)!;
    if (!/^kind:\s*\w+/m.test(text) || text.includes('{{')) continue;
    let docs: unknown[];
    try {
      docs = parseAllDocuments(text).map((d) => d.toJSON() as unknown);
    } catch {
      continue;
    }
    const services: { name: string; selector: Record<string, string> }[] = [];
    const workloads: { u: UnitFact; labels: Record<string, string> }[] = [];
    for (const d of docs) {
      const r = d as {
        kind?: string;
        metadata?: { name?: string; labels?: Record<string, string> };
        spec?: Record<string, unknown>;
      } | null;
      if (!r?.kind || !r.metadata?.name) continue;
      const name = r.metadata.name;
      if (r.kind === 'Service') {
        services.push({ name, selector: (r.spec?.selector as Record<string, string>) ?? {} });
        continue;
      }
      if (!['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job'].includes(r.kind)) continue;
      const tpl = (
        r.kind === 'CronJob'
          ? (r.spec?.jobTemplate as { spec?: { template?: unknown } })?.spec?.template
          : r.spec?.template
      ) as
        | {
            metadata?: { labels?: Record<string, string> };
            spec?: { containers?: { image?: string; env?: { name: string; value?: string }[] }[] };
          }
        | undefined;
      const container = tpl?.spec?.containers?.[0];
      if (!container?.image) continue;
      const line = lineOf(text, `name: ${name}`);
      const existing = findByName(units, name);
      const u = existing ?? imageUnit(name, container.image, file, line, 'k8s');
      if (existing) existing.evidence.push({ file, line, note: `Kubernetes ${r.kind} ${name}` });
      addTech(u, 'Kubernetes');
      u.aliases = uniq([...u.aliases, name.toLowerCase()]);
      serviceUnits.set(name.toLowerCase(), u);
      workloads.push({ u, labels: { ...r.metadata.labels, ...tpl?.metadata?.labels } });
      for (const e of container.env ?? [])
        if (typeof e.value === 'string')
          envLinks.push({ from: u, key: e.name, value: e.value, file, line: lineOf(text, e.name) });
    }
    for (const s of services) {
      const sel = Object.entries(s.selector);
      const w = workloads.find((x) => sel.length > 0 && sel.every(([k, v]) => x.labels[k] === v));
      if (!w) continue;
      w.u.aliases = uniq([...w.u.aliases, s.name.toLowerCase()]);
      serviceUnits.set(s.name.toLowerCase(), w.u);
    }
  }

  // --- configuration: connection strings and URLs --------------------------------------------
  const unitList = () => [...units.values()];
  const ownerOf = (file: string): UnitFact | undefined => {
    const dir = dirOf(file);
    let best: UnitFact | undefined;
    for (const u of unitList())
      if (
        u.key.startsWith('dir:') &&
        under(dir, u.path) &&
        (!best || u.path.length > best.path.length)
      )
        best = u;
    return best;
  };
  for (const file of sorted) {
    const b = baseOf(file);
    const text = texts.get(file)!;
    let entries: [string, string, number | undefined][] = [];
    if (/^\.env\.|^example\.env$/.test(b)) {
      text.split('\n').forEach((l, i) => {
        const m = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*['"]?([^'"#\s]*)/.exec(l);
        if (m) entries.push([m[1]!, m[2]!, i + 1]);
      });
    } else if (/^appsettings(\.\w+)?\.json$/i.test(b)) {
      try {
        const j = JSON.parse(text) as { ConnectionStrings?: Record<string, string> };
        for (const [k, v] of Object.entries(j.ConnectionStrings ?? {}))
          entries.push([`ConnectionStrings:${k}`, String(v), lineOf(text, `"${k}"`)]);
        for (const [k, v] of flatten(j))
          if (/^https?:\/\//.test(v) && !k.startsWith('ConnectionStrings'))
            entries.push([k, v, lineOf(text, v)]);
      } catch {
        notes.push(`Could not parse ${file}`);
      }
    } else if (/^application(-\w+)?\.properties$/.test(b)) {
      text.split('\n').forEach((l, i) => {
        const m = /^\s*([\w.-]+)\s*[=:]\s*(.+?)\s*$/.exec(l);
        if (m) entries.push([m[1]!, m[2]!, i + 1]);
      });
    } else if (/^application(-\w+)?\.ya?ml$/.test(b)) {
      try {
        entries = flatten(parseYaml(text)).map(([k, v]) => [k, v, lineOf(text, v)]);
      } catch {
        notes.push(`Could not parse ${file}`);
      }
    } else continue;
    const from = ownerOf(file);
    if (!from) continue;
    for (const [k, v, line] of entries) envLinks.push({ from, key: k, value: v, file, line });
  }

  // Turn env values into links: a URL's host, or a bare host name of a known service.
  for (const e of envLinks) {
    const target = targetOf(e.key, e.value);
    if (!target || LOCAL_HOSTS.test(target.host)) continue;
    const host = target.host.toLowerCase();
    const to = serviceUnits.get(host) ?? serviceUnits.get(host.split('.')[0]!);
    if (to === e.from) continue;
    if (!to && !target.url) continue; // a bare value that names no service: not a host
    links.push({
      from: e.from.key,
      to: to ? `unit:${to.key}` : `host:${host}`,
      technology: target.technology,
      description: e.key,
      evidence: { file: e.file, line: e.line, note: `${e.key} → ${host}` },
    });
  }
  for (const d of dependsLinks) {
    const to = serviceUnits.get(d.to.toLowerCase());
    if (!to || to === d.from) continue;
    if (links.some((l) => l.from === d.from.key && l.to === `unit:${to.key}`)) continue;
    links.push({
      from: d.from.key,
      to: `unit:${to.key}`,
      technology: to.kind === 'store' ? (to.technologies[0] ?? '') : '',
      description: '',
      evidence: { file: d.file, line: d.line, note: `depends_on: ${d.to}` },
    });
  }

  // --- API contracts ----------------------------------------------------------------------------
  for (const file of sorted) {
    const b = baseOf(file);
    if (!/^(openapi|swagger)(\.[\w-]+)?\.(ya?ml|json)$|\.openapi\.(ya?ml|json)$/i.test(b)) continue;
    try {
      const text = texts.get(file)!;
      const doc = (b.endsWith('.json') ? JSON.parse(text) : parseYaml(text)) as {
        openapi?: string;
        swagger?: string;
        info?: { title?: string };
        paths?: Record<string, unknown>;
      };
      if (!doc?.openapi && !doc?.swagger) continue;
      const u = ownerOf(file);
      if (!u) continue;
      addTech(u, 'REST');
      const n = Object.keys(doc.paths ?? {}).length;
      u.description ||= `${doc.info?.title ?? 'HTTP API'} (${n} endpoint path${n === 1 ? '' : 's'})`;
      u.evidence.push({ file, line: 1, note: `OpenAPI ${doc.info?.title ?? ''}`.trim() });
    } catch {
      notes.push(`Could not parse ${file}`);
    }
  }

  // --- CI pipelines -----------------------------------------------------------------------------
  for (const file of [...texts.keys()].sort()) {
    const text = texts.get(file)!;
    const wf = WORKFLOW.exec(file);
    if (wf) {
      let doc: {
        name?: string;
        on?: unknown;
        jobs?: Record<string, { environment?: string | { name?: string } }>;
      };
      try {
        doc = (parseYaml(text) ?? {}) as typeof doc;
      } catch {
        notes.push(`Could not parse ${file}`);
        continue;
      }
      const on = (doc.on ?? (doc as Record<string, unknown>)['true']) as
        { push?: { branches?: string[]; paths?: string[] } } | string | string[] | undefined;
      const push = typeof on === 'object' && !Array.isArray(on) ? on?.push : undefined;
      const envs = Object.values(doc.jobs ?? {})
        .map((j) => (typeof j?.environment === 'string' ? j.environment : j?.environment?.name))
        .filter((e): e is string => !!e && !e.includes('${{'));
      pipelines.push({
        name: doc.name ?? baseOf(file).replace(/\.ya?ml$/, ''),
        provider: { github: 'GitHub Actions', gitea: 'Gitea Actions', forgejo: 'Forgejo Actions' }[
          wf[1]!
        ]!,
        file,
        branches: (push?.branches ?? []).filter((x) => typeof x === 'string' && !x.includes('*')),
        environments: uniq(envs),
        paths: (push?.paths ?? [])
          .filter((x): x is string => typeof x === 'string' && !x.startsWith('!'))
          .map((x) => x.replace(/\/?\*.*$/, '')),
        evidence: { file, line: 1, note: `workflow ${doc.name ?? baseOf(file)}` },
      });
    } else if (baseOf(file) === '.gitlab-ci.yml') {
      try {
        const doc = (parseYaml(text) ?? {}) as Record<
          string,
          { environment?: string | { name?: string } }
        >;
        const envs = Object.values(doc)
          .map((j) =>
            j && typeof j === 'object'
              ? typeof j.environment === 'string'
                ? j.environment
                : j.environment?.name
              : undefined,
          )
          .filter((e): e is string => !!e && !e.includes('$'));
        pipelines.push({
          name: 'GitLab CI',
          provider: 'GitLab CI',
          file,
          branches: [],
          environments: uniq(envs),
          paths: [],
          evidence: { file, line: 1, note: 'GitLab CI configuration' },
        });
      } catch {
        notes.push(`Could not parse ${file}`);
      }
    } else if (baseOf(file) === 'Jenkinsfile' || /^azure-pipelines\.ya?ml$/.test(baseOf(file))) {
      const jenkins = baseOf(file) === 'Jenkinsfile';
      pipelines.push({
        name: jenkins ? 'Jenkins' : 'Azure Pipelines',
        provider: jenkins ? 'Jenkins' : 'Azure Pipelines',
        file,
        branches: [],
        environments: [],
        paths: [],
        evidence: { file, line: 1, note: jenkins ? 'Jenkinsfile' : 'Azure Pipelines' },
      });
    }
  }

  // --- owners -----------------------------------------------------------------------------------
  for (const file of texts.keys()) {
    if (baseOf(file) !== 'CODEOWNERS') continue;
    for (const l of texts.get(file)!.split('\n')) {
      const t = l.trim();
      if (!t || t.startsWith('#')) continue;
      const [pattern, ...who] = t.split(/\s+/);
      if (pattern && who.length)
        owners.push({ pattern, owners: who.filter((w) => w.startsWith('@')) });
    }
  }
  for (const u of units.values()) {
    if (!u.key.startsWith('dir:')) continue;
    let match: string[] | undefined;
    for (const o of owners) if (codeownersMatch(o.pattern, u.path)) match = o.owners; // last match wins
    if (match?.length) u.owners = match;
  }

  // --- HTTP calls to routes: who calls whom, from the code ---------------------------------------
  links.push(...endpointLinks(sorted, texts, [...units.values()], notes));

  // Keep units inside the scanned folder (compose may point elsewhere), and merge duplicates.
  const result = mergeUnits(
    [...units.values()].filter((u) => !u.key.startsWith('dir:') || under(u.path, root)),
  );
  const keep = new Set(result.map((u) => u.key));
  const remap = (k: string) =>
    keep.has(k) ? k : (result.find((u) => u.mergedKeys?.includes(k))?.key ?? k);
  const finalLinks = dedupeLinks(
    links
      .map((l) => ({
        ...l,
        from: remap(l.from),
        to: l.to.startsWith('unit:') ? `unit:${remap(l.to.slice(5))}` : l.to,
      }))
      .filter((l) => keep.has(l.from) && l.to !== `unit:${l.from}`),
  );

  const finalUnits = result.map(({ mergedKeys: _m, ...u }) => u);
  const facts: ScanFacts = {
    root,
    units: finalUnits,
    links: finalLinks,
    pipelines,
    components: [],
    componentLinks: [],
    flows: discoverFlows(finalUnits, finalLinks),
    notes,
  };
  if (input.components) Object.assign(facts, scanComponents(paths, texts, root));
  return facts;
}

// ---------------------------------------------------------------------------------------------
// Components inside one app: code folders and the imports between them

interface FolderPlan {
  /** Source roots (`src`, `src/main/java/com/acme/shop`, `internal`…). */
  roots: string[];
  folders: { path: string; name: string; root: string; files: number }[];
}

const NOT_COMPONENT =
  /^(tests?|__tests__|specs?|e2e|mocks?|__mocks__|fixtures|testdata|docs?|scripts?|assets|public|static|styles|css|generated|migrations|i18n|locales|images|img|fonts|types|typings|\..+)$/i;

/** The code folders of the app at `root` that would make good components. */
export function componentFolders(paths: readonly string[], root: string): FolderPlan {
  const code = paths.filter(
    (p) => under(p, root) && isCode(p) && !IGNORED.test(p) && !TESTISH.test(p),
  );
  const inDir = (d: string) => code.filter((p) => under(p, d));
  const subdirs = (d: string) =>
    uniq(
      inDir(d)
        .map((p) => p.slice(d ? d.length + 1 : 0))
        .filter((rest) => rest.includes('/'))
        .map((rest) => rest.slice(0, rest.indexOf('/'))),
    );
  const direct = (d: string) => inDir(d).filter((p) => dirOf(p) === d).length;
  const roots: string[] = [];
  const isGo = paths.some((p) => p === join(root, 'go.mod'));
  if (isGo) {
    for (const d of ['internal', 'pkg']) if (inDir(join(root, d)).length) roots.push(join(root, d));
  }
  if (!roots.length)
    for (const d of ['src/main/java', 'src/main/kotlin', 'src', 'app', 'lib', 'internal', 'pkg']) {
      if (inDir(join(root, d)).length >= 2) {
        roots.push(join(root, d));
        break;
      }
    }
  if (!roots.length) roots.push(root);
  // Descend through single-folder package paths (com/acme/shop) to where code branches out.
  for (let i = 0; i < roots.length; i++) {
    let d = roots[i]!;
    for (let guard = 0; guard < 8; guard++) {
      const subs = subdirs(d).filter((s) => !NOT_COMPONENT.test(s));
      if (subs.length === 1 && direct(d) === 0) d = join(d, subs[0]!);
      else break;
    }
    roots[i] = d;
  }
  const folders = roots
    .flatMap((r) =>
      subdirs(r)
        .filter((s) => !NOT_COMPONENT.test(s))
        .map((s) => ({ path: join(r, s), name: s, root: r, files: inDir(join(r, s)).length })),
    )
    .filter((f) => f.files >= 2)
    .sort((a, b) => b.files - a.files)
    .slice(0, 25)
    .sort((a, b) => a.path.localeCompare(b.path));
  return { roots, folders };
}

const segs = (s: string) =>
  s
    .toLowerCase()
    .replace(/\\/g, '/')
    .replace(/::/g, '/')
    .replace(/\./g, '/')
    .split('/')
    .filter(Boolean);

function importsOf(file: string, text: string): string[] {
  const ext = extOf(file);
  const out: string[] = [];
  const add = (re: RegExp) => {
    for (const m of text.matchAll(re)) out.push(m[1]!);
  };
  if (['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte'].includes(ext)) {
    add(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g);
    add(/import\s*['"]([^'"]+)['"]/g);
    add(/(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g);
  } else if (ext === 'py') {
    add(/^\s*from\s+([.\w]+)\s+import/gm);
    add(/^\s*import\s+([\w.]+)/gm);
  } else if (ext === 'go') {
    add(/^\s*import\s+(?:\w+\s+)?"([^"]+)"/gm);
    for (const block of text.matchAll(/import\s*\(([\s\S]*?)\)/g))
      for (const m of block[1]!.matchAll(/"([^"]+)"/g)) out.push(m[1]!);
  } else if (ext === 'java' || ext === 'kt' || ext === 'scala') {
    add(/^\s*import\s+(?:static\s+)?([\w.]+)/gm);
  } else if (ext === 'cs') {
    add(/^\s*using\s+(?:static\s+)?([\w.]+)\s*;/gm);
  } else if (ext === 'rs') {
    add(/^\s*(?:pub\s+)?use\s+crate::(\w+)/gm);
    for (const s of out.splice(0)) out.push(`crate/${s}`);
  } else if (ext === 'php') {
    add(/^\s*use\s+([\w\\]+)/gm);
  } else if (ext === 'rb') {
    add(/require_relative\s+['"]([^'"]+)['"]/g);
  }
  return out;
}

function scanComponents(
  paths: readonly string[],
  texts: Map<string, string>,
  root: string,
): Pick<ScanFacts, 'components' | 'componentLinks'> {
  const plan = componentFolders(paths, root);
  const components: ComponentFact[] = plan.folders.map((f) => {
    const langs = new Map<string, number>();
    for (const p of paths)
      if (under(p, f.path) && isCode(p))
        langs.set(CODE_EXT[extOf(p)]!, (langs.get(CODE_EXT[extOf(p)]!) ?? 0) + 1);
    const technologies = [...langs.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([l]) => l);
    return {
      key: f.path,
      name: f.name,
      path: f.path,
      technologies,
      files: f.files,
      evidence: {
        file: f.path,
        note: `${f.files} code file${f.files === 1 ? '' : 's'} in ${f.path || '/'}`,
      },
    };
  });
  // What an import has to look like to point into a component folder.
  const keys = components.map((c) => {
    const f = plan.folders.find((x) => x.path === c.path)!;
    const k = new Set<string>();
    const rel = c.path.slice(root ? root.length + 1 : 0);
    if (rel.includes('/')) k.add(segs(rel).join('/'));
    const relRoot = f.path.slice(f.root ? f.root.length + 1 : 0);
    const rootName = f.root ? baseOf(f.root) : '';
    if (rootName) k.add(segs(`${rootName}/${relRoot}`).join('/'));
    // Java/Kotlin: the package path under the source root.
    const java = /(^|\/)src\/main\/(java|kotlin)\//.exec(f.path);
    if (java) k.add(segs(f.path.slice(java.index + java[0].length)).join('/'));
    return { c, keys: [...k].filter((x) => x.includes('/')) };
  });
  const componentOf = (file: string) => components.find((c) => under(file, c.path));
  const counts = new Map<string, ComponentLinkFact>();
  for (const [file, text] of texts) {
    const from = componentOf(file);
    if (!from || !isCode(file) || TESTISH.test(file)) continue;
    for (const spec of importsOf(file, text)) {
      let target: ComponentFact | undefined;
      if (spec.startsWith('.')) {
        let resolved: string | null;
        if (extOf(file) === 'py') {
          const dots = /^\.+/.exec(spec)![0].length;
          let base = dirOf(file);
          for (let i = 1; i < dots; i++) base = dirOf(base);
          resolved = normalisePath(join(base, spec.slice(dots).replace(/\./g, '/')));
        } else resolved = normalisePath(join(dirOf(file), spec));
        if (resolved !== null) target = componentOf(`${resolved}/x`) ?? componentOf(resolved);
      } else {
        const s = `/${segs(spec.replace(/^[@~#]\//, 'src/').replace(/^#/, 'src/')).join('/')}/`;
        target = keys.find((k) => k.keys.some((key) => s.includes(`/${key}/`)))?.c;
      }
      if (!target || target === from) continue;
      const id = `${from.key}→${target.key}`;
      const cur = counts.get(id);
      if (cur) cur.count++;
      else
        counts.set(id, {
          from: from.key,
          to: target.key,
          count: 1,
          evidence: { file, line: lineOf(text, spec), note: `imports ${spec}` },
        });
    }
  }
  // Code also uses other components without an import that names their folder: C# global usings or one root
  // namespace, same-package Java/Kotlin/Go, Blazor's @inject, dependency injection. Link by the types each
  // component declares (classes, interfaces, records…) when another component's code names them.
  const declared = new Map<string, ComponentFact | null>(); // type name -> its component (null: in several)
  for (const [file, text] of texts) {
    const c = componentOf(file);
    if (!c || !isCode(file) || TESTISH.test(file)) continue;
    for (const name of declaredTypes(file, text)) {
      const cur = declared.get(name);
      declared.set(name, cur === undefined || cur === c ? c : null);
    }
  }
  for (const [file, text] of texts) {
    const from = componentOf(file);
    if (!from || !isCode(file) || TESTISH.test(file)) continue;
    const code = withoutComments(text);
    const seen = new Set<string>();
    for (const m of code.matchAll(/\b[A-Z][A-Za-z0-9_]{3,}\b/g)) {
      const name = m[0];
      if (seen.has(name)) continue;
      seen.add(name);
      const target = declared.get(name);
      if (!target || target === from) continue;
      const id = `${from.key}→${target.key}`;
      const cur = counts.get(id);
      if (cur) {
        cur.uses ??= [];
        if (!cur.uses.includes(name)) cur.uses.push(name);
      } else
        counts.set(id, {
          from: from.key,
          to: target.key,
          count: 0,
          uses: [name],
          evidence: { file, line: lineOf(text, name), note: `uses ${name}` },
        });
    }
  }
  return { components, componentLinks: [...counts.values()] };
}

/** Names too general to say which component is meant. */
const GENERIC_TYPES = new Set(
  'Program Startup Options Config Configuration Settings Module Service Services Controller Handler Request Response Result Error Exception Base Helper Helpers Utils Util Extensions Constants Mapper Model Models Entity Context Factory Provider Manager Client Item Items Data Info Type Types Index Main App Application Component Props State Store Page View Layout Default Value Values Event Events Message Messages Command Query Status Options Resources Strings'.split(
    ' ',
  ),
);

/** The types a file declares, by name (only distinctive ones: at least 5 characters, not GENERIC_TYPES). */
export function declaredTypes(file: string, text: string): string[] {
  const ext = extOf(file);
  const re =
    ext === 'py'
      ? /^\s*class\s+([A-Z]\w+)/gm
      : ext === 'go'
        ? /^type\s+([A-Z]\w+)\s+(?:struct|interface)\b/gm
        : ext === 'rs'
          ? /\b(?:struct|enum|trait)\s+([A-Z]\w+)/g
          : /\b(?:class|interface|record|struct|enum|trait|object|protocol|type)\s+([A-Z][A-Za-z0-9_]+)/g;
  const out = new Set<string>();
  for (const m of withoutComments(text).matchAll(re)) {
    const name = m[1]!;
    if (name.length >= 5 && !GENERIC_TYPES.has(name)) out.add(name);
  }
  // A Blazor/Razor component is a type named after its file.
  if (ext === 'razor') {
    const name = baseOf(file).replace(/\.razor$/, '');
    if (/^[A-Z]\w{4,}$/.test(name) && !GENERIC_TYPES.has(name)) out.add(name);
  }
  return [...out];
}

/** Code without line, block and hash comments (so a type named in a comment is not a use). */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
    .replace(
      /^\s*#(?!\s*(?:include|import|region|endregion|if|else|endif|define|pragma)).*$/gm,
      '',
    );
}

// ---------------------------------------------------------------------------------------------
// Helpers

const uniqBy = <T>(xs: T[], key: (x: T) => string) => {
  const seen = new Set<string>();
  return xs.filter((x) => !seen.has(key(x)) && !!seen.add(key(x)));
};

/** The resource a route is about: the first segment that is not api, a version or a parameter. */
export function resourceOf(path: string): string {
  return (
    path
      .split('/')
      .filter(Boolean)
      .find((s) => !/^(api|apis|rest|v\d+(\.\d+)?|\{.*\}|:.*|<.*>|\[.*\]|\*)$/i.test(s))
      ?.toLowerCase() ?? ''
  );
}

/**
 * Flows from code: for each front-end (or, without one, each caller), one flow per resource it calls on a
 * back-end, followed by what that back-end uses (its stores and the services it calls), one level deep.
 */
export function discoverFlows(units: UnitFact[], links: LinkFact[]): FlowFact[] {
  const byKey = new Map(units.map((u) => [u.key, u]));
  const called = links.filter((l) => l.endpoints?.length && l.to.startsWith('unit:'));
  const hasFrontend = called.some((l) => byKey.get(l.from)?.frontend);
  const flows: FlowFact[] = [];
  for (const l of called) {
    if (hasFrontend && !byKey.get(l.from)?.frontend) continue;
    const target = l.to.slice(5);
    const onward = links.filter((x) => x.from === target && x.to !== `unit:${l.from}`);
    const groups = new Map<string, { method: string; path: string }[]>();
    for (const e of l.endpoints!) {
      const r = resourceOf(e.path);
      if (r) groups.set(r, [...(groups.get(r) ?? []), e]);
    }
    for (const [name, eps] of groups) {
      const what = eps.map((e) => `${e.method} ${e.path}`);
      flows.push({
        name,
        start: l.from,
        steps: [
          {
            from: l.from,
            to: l.to,
            description: what.slice(0, 3).join(', ') + (what.length > 3 ? ', …' : ''),
          },
          ...onward
            .filter(
              (x) => !x.endpoints?.length || x.endpoints.some((e) => resourceOf(e.path) === name),
            )
            .slice(0, 4)
            .map((x) => ({ from: x.from, to: x.to, description: x.description || x.technology })),
        ],
        evidence: l.evidence,
      });
    }
  }
  return flows.slice(0, 30);
}

/** Connections from HTTP calls in one unit's code to routes in another's, grouped per pair of units. */
function endpointLinks(
  files: string[],
  texts: Map<string, string>,
  units: UnitFact[],
  notes: string[],
): LinkFact[] {
  const folders = units
    .filter((u) => u.key.startsWith('dir:'))
    .sort((a, b) => b.path.length - a.path.length);
  const ownerOf = (file: string) => folders.find((u) => under(file, u.path));
  const routes = new Map<string, Endpoint[]>();
  const calls = new Map<string, Endpoint[]>();
  const types = new Map<string, string[]>();
  for (const file of files) {
    if (!ENDPOINT_EXT.test(file) || TESTISH.test(file)) continue;
    const text = texts.get(file)!;
    for (const [k, v] of typesIn(text)) types.set(k, v);
    const owner = ownerOf(file);
    if (!owner) continue;
    const r = routesIn(file, text);
    const c = callsIn(file, text);
    if (r.length) routes.set(owner.key, [...(routes.get(owner.key) ?? []), ...r]);
    if (c.length) calls.set(owner.key, [...(calls.get(owner.key) ?? []), ...c]);
  }
  const out: LinkFact[] = [];
  let matched = 0;
  for (const [from, list] of calls) {
    const served = [...routes]
      .filter(([k]) => k !== from)
      .flatMap(([k, rs]) => rs.map((r) => ({ ...r, unit: k })));
    const byTarget = new Map<string, ReturnType<typeof matchCalls>>();
    for (const m of matchCalls(list, served, types)) {
      const to = (m.route as Endpoint & { unit: string }).unit;
      byTarget.set(to, [...(byTarget.get(to) ?? []), m]);
    }
    for (const [to, ms] of byTarget) {
      matched += ms.length;
      const names = uniq(
        ms.map((m) => `${m.call.method === 'ANY' ? '' : `${m.call.method} `}${m.route.path}`),
      );
      const first = ms.sort((a, b) => b.score - a.score)[0]!;
      const shapes = uniq(ms.map((m) => m.shape).filter(Boolean));
      out.push({
        from,
        to: `unit:${to}`,
        endpoints: uniqBy(
          ms.map((m) => ({
            method: m.call.method === 'ANY' ? m.route.method : m.call.method,
            path: m.route.path,
          })),
          (e) => `${e.method} ${e.path}`,
        ),
        technology: 'HTTP/JSON',
        description: `Calls ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}`,
        evidence: {
          file: first.call.file,
          line: first.call.line,
          note: `calls ${first.call.method} ${first.call.path}, served at ${first.route.file}:${first.route.line}${shapes.length ? `; ${shapes.slice(0, 2).join('; ')}` : ''}`,
        },
      });
    }
  }
  if (matched)
    notes.push(
      `Matched ${matched} HTTP call${matched === 1 ? '' : 's'} in the code to routes they reach.`,
    );
  return out;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function imageLabel(image: string): string {
  const name = image.split('@')[0]!.split(':')[0]!.split('/').at(-1) ?? image;
  return name;
}

function envEntries(env: unknown): [string, string][] {
  if (Array.isArray(env))
    return env
      .filter((x): x is string => typeof x === 'string' && x.includes('='))
      .map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]);
  if (env && typeof env === 'object')
    return Object.entries(env as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => [k, String(v)]);
  return [];
}

function flatten(v: unknown, prefix = ''): [string, string][] {
  if (v === null || v === undefined) return [];
  if (typeof v === 'string') return [[prefix, v]];
  if (typeof v !== 'object') return [];
  return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) =>
    flatten(x, prefix ? `${prefix}.${k}` : k),
  );
}

/** The host a configuration value points at, with the technology to reach it. */
export function targetOf(
  key: string,
  value: string,
): { host: string; technology: string; url: boolean } | null {
  const v = value.trim();
  if (!v || v.includes('${')) {
    // `${DB_HOST:postgres}` style defaults
    const def = /\$\{[^}:]+:-?([^}]+)\}/.exec(v)?.[1];
    if (!def) return null;
    return targetOf(key, v.replace(/\$\{[^}]+\}/, def));
  }
  const jdbc = /^jdbc:(\w+):(?:\/\/)?(?:[^@/\s]*@)?([\w.-]+)/.exec(v);
  if (jdbc)
    return { host: jdbc[2]!, technology: SCHEME_TECH[jdbc[1]!.toLowerCase()] ?? 'SQL', url: true };
  const url = /^([a-z][\w+.-]*):\/\/(?:[^@/\s]*@)?([\w.-]+)/i.exec(v);
  if (url) {
    const scheme = url[1]!.toLowerCase();
    return { host: url[2]!, technology: SCHEME_TECH[scheme] ?? '', url: true };
  }
  // .NET connection strings: Host=db;… Server=db,1433;… Data Source=db
  const cs = /(?:^|;)\s*(?:host|server|data source|address|addr)\s*=\s*(?:tcp:)?([\w.-]+)/i.exec(v);
  if (cs) {
    const tech =
      /host=/i.test(v) && /username|user id/i.test(v)
        ? 'PostgreSQL'
        : /server=/i.test(v)
          ? 'SQL Server'
          : 'SQL';
    return { host: cs[1]!, technology: tech, url: true };
  }
  // Bare host values: only for keys that name hosts (REDIS_HOST=redis, ORDERS_SERVICE=orders).
  if (
    /(_HOST|_HOSTNAME|_SERVER|_SERVICE|_ADDR|_ADDRESS|\.host|bootstrap-servers)$/i.test(key) &&
    /^[a-z][\w.-]*(:\d+)?$/i.test(v)
  ) {
    const host = v.replace(/:\d+$/, '');
    return { host, technology: KEY_TECH.find(([re]) => re.test(key))?.[1] ?? '', url: false };
  }
  return null;
}

function codeownersMatch(pattern: string, path: string): boolean {
  if (pattern === '*') return true;
  if (pattern.includes('*') && !pattern.endsWith('/*') && !pattern.endsWith('/**')) return false;
  const p = pattern.replace(/\/\*\*?$/, '/').replace(/^\//, '');
  const dir = p.replace(/\/$/, '');
  if (!dir) return true;
  if (pattern.startsWith('/')) return path === dir || path.startsWith(`${dir}/`);
  return (
    path === dir ||
    path.startsWith(`${dir}/`) ||
    path.includes(`/${dir}/`) ||
    path.endsWith(`/${dir}`)
  );
}

/** Lower-case letters and digits only: `orders-api`, `OrdersApi` and "Orders API" match. */
export const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function findByName(units: Map<string, UnitFact>, name: string): UnitFact | undefined {
  const k = nameKey(name);
  return [...units.values()].find(
    (u) => nameKey(u.name) === k || u.aliases.some((a) => nameKey(a) === k),
  );
}

function mergeUnits(list: UnitFact[]): (UnitFact & { mergedKeys?: string[] })[] {
  const out: (UnitFact & { mergedKeys?: string[] })[] = [];
  for (const u of list) {
    // An image-only service with the name of a built unit is the same thing (k8s + Dockerfile).
    const same = out.find(
      (o) =>
        nameKey(o.name) === nameKey(u.name) &&
        (o.path === '' || u.path === '' || o.path === u.path) &&
        o.kind !== 'store' &&
        u.kind !== 'store',
    );
    if (!same) {
      out.push({ ...u });
      continue;
    }
    const keepU = same.path ? same : u.path ? u : same;
    const other = keepU === same ? u : same;
    const merged = {
      ...keepU,
      kind: keepU.kind === 'app' || other.kind === 'app' ? ('app' as const) : keepU.kind,
      technologies: uniq([...keepU.technologies, ...other.technologies]),
      aliases: uniq([...keepU.aliases, ...other.aliases]),
      evidence: [...keepU.evidence, ...other.evidence],
      description: keepU.description || other.description,
      frontend: keepU.frontend || other.frontend,
      owners: keepU.owners.length ? keepU.owners : other.owners,
      mergedKeys: [...(same.mergedKeys ?? []), other.key, same.key].filter((k) => k !== keepU.key),
    };
    out[out.indexOf(same)] = merged;
  }
  return out;
}

function dedupeLinks(links: LinkFact[]): LinkFact[] {
  const out = new Map<string, LinkFact>();
  for (const l of links) {
    const id = `${l.from}→${l.to}`;
    const cur = out.get(id);
    // Calls found in code say more than an address in configuration: keep them, with the other's technology.
    if (l.endpoints?.length && !cur?.endpoints?.length)
      out.set(id, cur ? { ...l, description: l.description || cur.description } : l);
    else if (!cur || (!cur.technology && l.technology && !cur.endpoints?.length)) out.set(id, l);
  }
  return [...out.values()];
}
