/**
 * Software inventory: what each app and store actually runs, read from the code it is linked to
 * (lockfiles, manifests, Dockerfiles, compose and Kubernetes files) and from the model's own
 * technology tags ("PostgreSQL 16.4"). Published as a CycloneDX SBOM so a vulnerability watcher
 * (an ISMS, Dependency-Track, …) can follow it without knowing archlens.
 *
 * Deterministic: only parsing, never running anything. Names and versions only, never code.
 */
import { parseAllDocuments } from 'yaml';
import type { LandscapeSnapshot, ModelObject } from '@archlens/model';
import { IGNORED, K8S_DIR, TESTISH, baseOf, dirOf } from './scan';

export type InventoryKind = 'library' | 'container' | 'application';

/** One thing an app runs or ships, with where it was found. */
export interface InventoryItem {
  kind: InventoryKind;
  name: string;
  /** Maven group, npm scope (@acme), Go module path or image namespace; '' when none. */
  group: string;
  /** Exact version or image tag; '' when unknown (an unpinned image or a version range). */
  version: string;
  /** Package URL (https://github.com/package-url/purl-spec); '' when there is none. */
  purl: string;
  /** CPE 2.3 for well-known server products (databases, web servers, runtimes); '' otherwise. */
  cpe: string;
  /** Where it was found: a file (and line), or "model" for a technology tag. */
  evidence: { file: string; line?: number };
}

/** Lockfiles, manifests and image files the inventory reads. */
const INVENTORY_FILE =
  /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|requirements[\w.-]*\.txt|poetry\.lock|uv\.lock|Pipfile\.lock|go\.mod|.+\.csproj|packages\.lock\.json|pom\.xml|Cargo\.lock|composer\.lock|Gemfile\.lock|Dockerfile|.+\.Dockerfile|Dockerfile\..+|Containerfile|(docker-)?compose(\.[\w-]+)?\.ya?ml)$/i;

export interface InventoryLimits {
  /** Files read per linked folder. */
  maxFiles: number;
}
export const INVENTORY_LIMITS: InventoryLimits = { maxFiles: 80 };

const under = (p: string, root: string) => !root || p === root || p.startsWith(`${root}/`);

/** The files under `root` the inventory needs (lockfiles first, so a limit drops manifests). */
export function inventoryFilesToRead(
  paths: readonly string[],
  root: string,
  limits: Partial<InventoryLimits> = {},
): string[] {
  const max = limits.maxFiles ?? INVENTORY_LIMITS.maxFiles;
  const r = root.replace(/^\/+|\/+$/g, '');
  const wanted = paths.filter((p) => {
    if (!under(p, r) || IGNORED.test(p) || TESTISH.test(p)) return false;
    const b = baseOf(p);
    return INVENTORY_FILE.test(b) || (/\.ya?ml$/i.test(b) && K8S_DIR.test(dirOf(p)));
  });
  const rank = (p: string) => (/lock|\.mod$/i.test(baseOf(p)) ? 0 : 1);
  return wanted.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, max);
}

// ---------------------------------------------------------------------------------------------
// Well-known server products: image names and technology tags → CPE vendor:product.

interface Product {
  label: string;
  cpe: string;
  image: RegExp;
  tech: RegExp;
}
const PRODUCTS: Product[] = [
  {
    label: 'PostgreSQL',
    cpe: 'postgresql:postgresql',
    image: /^(library\/)?postgres$/,
    tech: /^postgres(ql)?$/,
  },
  { label: 'MySQL', cpe: 'oracle:mysql', image: /^(library\/)?mysql$/, tech: /^mysql$/ },
  { label: 'MariaDB', cpe: 'mariadb:mariadb', image: /^(library\/)?mariadb$/, tech: /^mariadb$/ },
  { label: 'MongoDB', cpe: 'mongodb:mongodb', image: /^(library\/)?mongo$/, tech: /^mongo(db)?$/ },
  { label: 'Redis', cpe: 'redis:redis', image: /^(library\/)?redis$/, tech: /^redis$/ },
  {
    label: 'Memcached',
    cpe: 'memcached:memcached',
    image: /^(library\/)?memcached$/,
    tech: /^memcached$/,
  },
  {
    label: 'RabbitMQ',
    cpe: 'vmware:rabbitmq',
    image: /^(library\/)?rabbitmq$/,
    tech: /^rabbitmq$/,
  },
  {
    label: 'Elasticsearch',
    cpe: 'elastic:elasticsearch',
    image: /^(library\/)?elasticsearch$/,
    tech: /^elasticsearch$/,
  },
  {
    label: 'Kafka',
    cpe: 'apache:kafka',
    image: /^(apache|bitnami)\/kafka$/,
    tech: /^(apache )?kafka$/,
  },
  { label: 'nginx', cpe: 'f5:nginx', image: /^(library\/)?nginx$/, tech: /^nginx$/ },
  {
    label: 'Apache HTTP Server',
    cpe: 'apache:http_server',
    image: /^(library\/)?httpd$/,
    tech: /^(apache( http server| httpd)?|httpd)$/,
  },
  {
    label: 'Tomcat',
    cpe: 'apache:tomcat',
    image: /^(library\/)?tomcat$/,
    tech: /^(apache )?tomcat$/,
  },
  { label: 'HAProxy', cpe: 'haproxy:haproxy', image: /^(library\/)?haproxy$/, tech: /^haproxy$/ },
  { label: 'Traefik', cpe: 'traefik:traefik', image: /^(library\/)?traefik$/, tech: /^traefik$/ },
  { label: 'Caddy', cpe: 'caddyserver:caddy', image: /^(library\/)?caddy$/, tech: /^caddy$/ },
  { label: 'Node.js', cpe: 'nodejs:node.js', image: /^(library\/)?node$/, tech: /^node(\.?js)?$/ },
  { label: 'PHP', cpe: 'php:php', image: /^(library\/)?php$/, tech: /^php$/ },
  { label: 'Python', cpe: 'python:python', image: /^(library\/)?python$/, tech: /^python$/ },
  { label: 'Ruby', cpe: 'ruby-lang:ruby', image: /^(library\/)?ruby$/, tech: /^ruby$/ },
  { label: 'Go', cpe: 'golang:go', image: /^(library\/)?golang$/, tech: /^(go|golang)$/ },
  {
    label: 'Keycloak',
    cpe: 'redhat:keycloak',
    image: /^(keycloak|jboss)\/keycloak$|^keycloak\/keycloak$/,
    tech: /^keycloak$/,
  },
  {
    label: 'Grafana',
    cpe: 'grafana:grafana',
    image: /^grafana\/grafana(-oss)?$/,
    tech: /^grafana$/,
  },
  { label: 'Gitea', cpe: 'gitea:gitea', image: /^gitea\/gitea$/, tech: /^gitea$/ },
  { label: 'MinIO', cpe: 'minio:minio', image: /^minio\/minio$/, tech: /^minio$/ },
  {
    label: 'Vault',
    cpe: 'hashicorp:vault',
    image: /^(hashicorp\/vault|library\/vault|vault)$/,
    tech: /^(hashicorp )?vault$/,
  },
  { label: 'Jenkins', cpe: 'jenkins:jenkins', image: /^jenkins\/jenkins$/, tech: /^jenkins$/ },
  {
    label: 'WordPress',
    cpe: 'wordpress:wordpress',
    image: /^(library\/)?wordpress$/,
    tech: /^wordpress$/,
  },
  {
    label: 'IIS',
    cpe: 'microsoft:internet_information_services',
    image: /^mcr\.microsoft\.com\/windows\/servercore\/iis$/,
    tech: /^(microsoft )?iis$/,
  },
];

/** A full x.y or x.y.z version at the start of a tag ("16.4-alpine" → "16.4"), else ''. */
export function versionOfTag(tag: string): string {
  return /^v?(\d+\.\d+(?:\.\d+)*)(?:$|[-_+])/.exec(tag)?.[1] ?? '';
}

const cpeOf = (product: Product | undefined, version: string) =>
  product && version ? `cpe:2.3:a:${product.cpe}:${version}:*:*:*:*:*:*:*` : '';

/** Split an image reference into registry/namespace/name and tag (digests are dropped). */
export function parseImage(ref: string): { registry: string; path: string; tag: string } | null {
  const s = ref.trim().replace(/@sha256:[a-f0-9]+$/i, '');
  if (!s || s.includes('$') || /^scratch$/i.test(s)) return null;
  const slash = s.lastIndexOf('/');
  const colon = s.lastIndexOf(':');
  const tag = colon > slash ? s.slice(colon + 1) : '';
  let path = colon > slash ? s.slice(0, colon) : s;
  let registry = '';
  const first = path.split('/')[0]!;
  if (path.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    registry = first;
    path = path.slice(first.length + 1);
  }
  if (!path.includes('/') && (!registry || registry === 'docker.io')) path = `library/${path}`;
  return { registry: registry === 'docker.io' ? '' : registry, path: path.toLowerCase(), tag };
}

/** An image reference as an inventory item (purl type docker; CPE for known products). */
export function imageItem(ref: string, evidence: InventoryItem['evidence']): InventoryItem | null {
  const img = parseImage(ref);
  if (!img) return null;
  const full = img.registry ? `${img.registry}/${img.path}` : img.path;
  const product = PRODUCTS.find((p) => p.image.test(full) || p.image.test(img.path));
  const name = img.path.slice(img.path.lastIndexOf('/') + 1);
  const group = img.path.includes('/') ? img.path.slice(0, img.path.lastIndexOf('/')) : '';
  const qualifiers = img.registry ? `?repository_url=${encodeURIComponent(img.registry)}` : '';
  return {
    kind: 'container',
    name,
    group,
    version: img.tag,
    purl: `pkg:docker/${img.path.split('/').map(encodeURIComponent).join('/')}${img.tag ? `@${encodeURIComponent(img.tag)}` : ''}${qualifiers}`,
    cpe: cpeOf(product, versionOfTag(img.tag)),
    evidence,
  };
}

/** A technology tag with a version ("PostgreSQL 16.4", "nginx 1.27") as an inventory item. */
export function technologyItem(tag: string): InventoryItem | null {
  const m = /^(.+?)[\s@:/-]+v?(\d+(?:\.\d+)+)\s*$/.exec(tag.trim());
  if (!m) return null;
  const label = m[1]!.trim();
  const product = PRODUCTS.find((p) => p.tech.test(label.toLowerCase()));
  return {
    kind: 'application',
    name: product?.label ?? label,
    group: '',
    version: m[2]!,
    purl: '',
    cpe: cpeOf(product, m[2]!),
    evidence: { file: 'model' },
  };
}

// ---------------------------------------------------------------------------------------------
// Parsers, one per file kind. Each takes the file's text and returns items.

const lib = (
  type: string,
  name: string,
  version: string,
  file: string,
  opts: { group?: string; line?: number } = {},
): InventoryItem => {
  const group = opts.group ?? '';
  const ns = group ? `${group.split('/').map(encodeURIComponent).join('/')}/` : '';
  return {
    kind: 'library',
    name,
    group,
    version,
    purl: `pkg:${type}/${ns}${encodeURIComponent(name)}${version ? `@${encodeURIComponent(version)}` : ''}`,
    cpe: '',
    evidence: { file, ...(opts.line ? { line: opts.line } : {}) },
  };
};

const npm = (spec: string, version: string, file: string) => {
  const slash = spec.startsWith('@') ? spec.indexOf('/') : -1;
  // A scope is the purl namespace, "@acme" (written %40acme in the purl).
  return slash > 0
    ? lib('npm', spec.slice(slash + 1), version, file, { group: spec.slice(0, slash) })
    : lib('npm', spec, version, file);
};

const exact = (v: string) => /^\d+(\.\d+)*([-+.][\w.-]+)?$/.test(v);
const lineAt = (text: string, needle: string) => {
  const i = text.indexOf(needle);
  return i < 0 ? undefined : text.slice(0, i).split('\n').length;
};

function packageLock(text: string, file: string): InventoryItem[] {
  const j = JSON.parse(text) as {
    packages?: Record<string, { version?: string; dev?: boolean; link?: boolean; name?: string }>;
    dependencies?: Record<string, { version?: string; dev?: boolean; dependencies?: unknown }>;
  };
  const out: InventoryItem[] = [];
  if (j.packages) {
    for (const [key, p] of Object.entries(j.packages)) {
      if (!key || p.dev || p.link || !p.version) continue;
      const name = p.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      if (key.includes('node_modules/')) out.push(npm(name, p.version, file));
    }
  } else {
    const walk = (deps: typeof j.dependencies) => {
      for (const [name, d] of Object.entries(deps ?? {})) {
        if (d.dev || !d.version) continue;
        out.push(npm(name, d.version, file));
        walk(d.dependencies as typeof j.dependencies);
      }
    };
    walk(j.dependencies);
  }
  return out;
}

function pnpmLock(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  // v6: "/name@1.2.3:" or "/@scope/name@1.2.3(peer)"; v9: "name@1.2.3:" under packages/snapshots.
  const re =
    /^ {2}['"]?\/?((?:@[^/@\s'"]+\/)?[^@\s'"/(][^@\s'"(]*)@(\d[^\s'"():]*)(?:\([^\n]*\))?['"]?:/gm;
  for (const m of text.matchAll(re)) out.push(npm(m[1]!, m[2]!, file));
  return out;
}

function yarnLock(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  const re =
    /^"?((?:@[^/@\s"]+\/)?[^@\s",]+)@[^\n]*:\n(?: {2}[^\n]*\n)*? {2}version:? "?([^"\s]+)"?/gm;
  for (const m of text.matchAll(re)) out.push(npm(m[1]!, m[2]!, file));
  return out;
}

function requirements(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  text.split('\n').forEach((raw, i) => {
    const m = /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*===?\s*([\w.!+-]+)/.exec(
      raw.replace(/#.*/, ''),
    );
    if (m)
      out.push(lib('pypi', m[1]!.toLowerCase().replace(/_/g, '-'), m[2]!, file, { line: i + 1 }));
  });
  return out;
}

/** TOML lockfiles with [[package]] tables (poetry.lock, uv.lock, Cargo.lock). */
function tomlPackages(text: string, file: string, type: 'pypi' | 'cargo'): InventoryItem[] {
  const out: InventoryItem[] = [];
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    if (!name || !version) continue;
    // uv.lock and Cargo.lock list the project itself without a registry source: skip it.
    if (
      (type === 'cargo' || /uv\.lock$/.test(file)) &&
      !/^source\s*=.*(registry|https?:)/m.test(block)
    )
      continue;
    out.push(
      lib(type, type === 'pypi' ? name.toLowerCase().replace(/_/g, '-') : name, version, file),
    );
  }
  return out;
}

function pipfileLock(text: string, file: string): InventoryItem[] {
  const j = JSON.parse(text) as { default?: Record<string, { version?: string }> };
  return Object.entries(j.default ?? {})
    .filter(([, d]) => d.version?.startsWith('=='))
    .map(([n, d]) => lib('pypi', n.toLowerCase().replace(/_/g, '-'), d.version!.slice(2), file));
}

function goMod(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\/\/.*/, '').trim();
    const m = /^(?:require\s+)?([a-z0-9.-]+\.[a-z]{2,}\/\S+)\s+(v\d\S*)$/i.exec(line);
    if (!m || /^module\s/.test(line)) return;
    const path = m[1]!;
    const at = path.lastIndexOf('/');
    out.push(
      lib('golang', path.slice(at + 1), m[2]!, file, { group: path.slice(0, at), line: i + 1 }),
    );
  });
  return out;
}

function csproj(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  const re = /<PackageReference\s+[^>]*?Include="([^"]+)"[^>]*?Version="([^"]+)"/gi;
  for (const m of text.matchAll(re))
    if (exact(m[2]!)) out.push(lib('nuget', m[1]!, m[2]!, file, { line: lineAt(text, m[0]) }));
  return out;
}

function nugetLock(text: string, file: string): InventoryItem[] {
  const j = JSON.parse(text) as {
    dependencies?: Record<string, Record<string, { type?: string; resolved?: string }>>;
  };
  const seen = new Set<string>();
  const out: InventoryItem[] = [];
  for (const deps of Object.values(j.dependencies ?? {}))
    for (const [name, d] of Object.entries(deps))
      if (d.resolved && d.type !== 'Project' && !seen.has(`${name}@${d.resolved}`)) {
        seen.add(`${name}@${d.resolved}`);
        out.push(lib('nuget', name, d.resolved, file));
      }
  return out;
}

function pom(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  const body = text.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '');
  for (const m of body.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const tag = (t: string) => new RegExp(`<${t}>\\s*([^<\\s]+)\\s*</${t}>`).exec(m[1]!)?.[1];
    const g = tag('groupId');
    const a = tag('artifactId');
    const v = tag('version');
    if (!g || !a || !v || v.includes('${') || tag('scope') === 'test') continue;
    out.push(lib('maven', a, v, file, { group: g, line: lineAt(text, m[0]) }));
  }
  return out;
}

function composerLock(text: string, file: string): InventoryItem[] {
  const j = JSON.parse(text) as { packages?: { name?: string; version?: string }[] };
  return (j.packages ?? [])
    .filter((p) => p.name?.includes('/') && p.version)
    .map((p) => {
      const [vendor, name] = p.name!.split('/') as [string, string];
      return lib('composer', name, p.version!.replace(/^v/, ''), file, { group: vendor });
    });
}

function gemfileLock(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  const specs = /^GEM\n(?:[^\n]*\n)*? {2}specs:\n((?: {4}[^\n]*\n)*)/m.exec(text)?.[1] ?? '';
  for (const m of specs.matchAll(/^ {4}([\w.-]+) \(([^)\s]+)\)$/gm))
    out.push(lib('gem', m[1]!, m[2]!, file));
  return out;
}

function dockerfile(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  const stages = new Set<string>();
  const args = new Map<string, string>();
  text.split('\n').forEach((raw, i) => {
    const arg = /^\s*ARG\s+(\w+)=["']?([^"'\s]+)/i.exec(raw);
    if (arg) args.set(arg[1]!, arg[2]!);
    const m = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(raw);
    if (!m) return;
    const ref = m[1]!.replace(/\$\{?(\w+)\}?/g, (s, k: string) => args.get(k) ?? s);
    if (m[2]) stages.add(m[2].toLowerCase());
    if (stages.has(ref.toLowerCase()) && ref.toLowerCase() !== m[2]?.toLowerCase()) return;
    const item = imageItem(ref, { file, line: i + 1 });
    if (item) out.push(item);
  });
  // Build stages are kept too: a vulnerable build image still matters for the supply chain.
  return out;
}

function yamlImages(text: string, file: string): InventoryItem[] {
  const out: InventoryItem[] = [];
  const visit = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if (k === 'image' && typeof x === 'string') {
          const item = imageItem(x, { file, line: lineAt(text, x) });
          if (item) out.push(item);
        } else visit(x);
      }
  };
  for (const doc of parseAllDocuments(text)) visit(doc.toJS());
  return out;
}

/** The inventory of one file, by its name; [] for files it does not understand or cannot parse. */
export function inventoryOfFile(path: string, text: string): InventoryItem[] {
  const b = baseOf(path);
  try {
    if (/^(package-lock|npm-shrinkwrap)\.json$/i.test(b)) return packageLock(text, path);
    if (/^pnpm-lock\.yaml$/i.test(b)) return pnpmLock(text, path);
    if (/^yarn\.lock$/i.test(b)) return yarnLock(text, path);
    if (/^requirements[\w.-]*\.txt$/i.test(b)) return requirements(text, path);
    if (/^(poetry|uv)\.lock$/i.test(b)) return tomlPackages(text, path, 'pypi');
    if (/^Pipfile\.lock$/i.test(b)) return pipfileLock(text, path);
    if (/^Cargo\.lock$/i.test(b)) return tomlPackages(text, path, 'cargo');
    if (/^go\.mod$/i.test(b)) return goMod(text, path);
    if (/\.csproj$/i.test(b)) return csproj(text, path);
    if (/^packages\.lock\.json$/i.test(b)) return nugetLock(text, path);
    if (/^pom\.xml$/i.test(b)) return pom(text, path);
    if (/^composer\.lock$/i.test(b)) return composerLock(text, path);
    if (/^Gemfile\.lock$/i.test(b)) return gemfileLock(text, path);
    if (/^(Dockerfile|Containerfile)(\..+)?$|\.Dockerfile$/i.test(b)) return dockerfile(text, path);
    if (/\.ya?ml$/i.test(b)) return yamlImages(text, path);
  } catch {
    // A broken lockfile does not stop the inventory.
  }
  return [];
}

/**
 * Inventory of one linked folder: every file read, merged. When a folder has a lockfile for an
 * ecosystem, versions from it win over the same packages found in manifests.
 */
export function inventoryOf(files: ReadonlyMap<string, string>): InventoryItem[] {
  const seen = new Map<string, InventoryItem>();
  for (const [path, text] of [...files].sort(([a], [b]) => a.localeCompare(b)))
    for (const item of inventoryOfFile(path, text)) {
      const key = item.purl || item.cpe || `${item.name}@${item.version}`;
      if (!seen.has(key)) seen.set(key, item);
    }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------------------------
// CycloneDX

export interface ObjectInventory {
  object: Pick<ModelObject, 'id' | 'name' | 'type'>;
  /** Repository the items came from ('' for model technology tags only). */
  repo: string;
  items: InventoryItem[];
}

export interface CycloneDxBom {
  bomFormat: 'CycloneDX';
  specVersion: '1.6';
  serialNumber: string;
  version: 1;
  metadata: Record<string, unknown>;
  components: Record<string, unknown>[];
}

/** Model technology tags with a version, per app and store (used when no code is linked too). */
export function technologyInventory(snapshot: LandscapeSnapshot): ObjectInventory[] {
  const out: ObjectInventory[] = [];
  for (const o of snapshot.objects) {
    if (o.external || (o.type !== 'app' && o.type !== 'store' && o.type !== 'system')) continue;
    const items = o.technologies.map(technologyItem).filter((x): x is InventoryItem => !!x);
    if (items.length) out.push({ object: o, repo: '', items });
  }
  return out;
}

/**
 * One SBOM for a landscape. Each component carries the archlens object it belongs to as
 * properties (`archlens:object-id`, `archlens:object-name`, `archlens:object-type`), so a reader
 * can attach it to the right asset.
 */
export function toCycloneDx(
  landscape: { id: string; name: string },
  inventories: ObjectInventory[],
  opts: { version?: string; notes?: string[]; now?: Date; serial?: string } = {},
): CycloneDxBom {
  const components: Record<string, unknown>[] = [];
  const refs = new Set<string>();
  for (const inv of inventories)
    for (const i of inv.items) {
      const ref = `${inv.object.id}:${i.purl || i.cpe || `${i.name}@${i.version}`}`;
      if (refs.has(ref)) continue;
      refs.add(ref);
      const props = [
        { name: 'archlens:object-id', value: inv.object.id },
        { name: 'archlens:object-name', value: inv.object.name },
        { name: 'archlens:object-type', value: inv.object.type },
        {
          name: 'archlens:evidence',
          value:
            i.evidence.file === 'model'
              ? 'model'
              : `${inv.repo}${inv.repo ? ' ' : ''}${i.evidence.file}${i.evidence.line ? `:${i.evidence.line}` : ''}`,
        },
      ];
      components.push({
        type: i.kind,
        'bom-ref': ref,
        ...(i.group ? { group: i.group } : {}),
        name: i.name,
        ...(i.version ? { version: i.version } : {}),
        ...(i.purl ? { purl: i.purl } : {}),
        ...(i.cpe ? { cpe: i.cpe } : {}),
        properties: props,
      });
    }
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: opts.serial ?? `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: (opts.now ?? new Date()).toISOString(),
      tools: {
        components: [
          {
            type: 'application',
            name: 'archlens',
            ...(opts.version ? { version: opts.version } : {}),
          },
        ],
      },
      component: {
        type: 'application',
        'bom-ref': `landscape:${landscape.id}`,
        name: landscape.name,
      },
      ...(opts.notes?.length
        ? { properties: opts.notes.map((value) => ({ name: 'archlens:note', value })) }
        : {}),
    },
    components,
  };
}
