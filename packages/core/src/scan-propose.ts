/**
 * Facts from the code scanner → a sync spec for one system or app of the model. Matching keeps
 * what people already have: an object bound to the same folder is that object, then names match
 * however they are written (`orders-api`, `OrdersApi`, "Orders API"). New things get readable
 * names. Nothing is deleted: the spec only adds and fills in, and it goes through the usual
 * preview before anything changes.
 */
import {
  ancestorsOf,
  indexById,
  parseRepoUrl,
  repoUrl,
  resolveSource,
  type LandscapeSnapshot,
  type ModelObject,
  type SyncSpec,
} from '@archlens/model';
import { nameKey, type Evidence, type ScanFacts, type UnitFact } from './scan';

export interface ScanFinding {
  /** What it is about, e.g. "app Orders API" or "Orders API → Orders DB". */
  label: string;
  evidence: Evidence[];
}

export interface ScanProposal {
  /** The system or app that was scanned. */
  objectId: string;
  source: { repo: string; ref: string; path: string };
  /** The commit that was read. */
  sha: string;
  spec: SyncSpec;
  findings: ScanFinding[];
  notes: string[];
}

const ACRONYMS = new Set([
  'api',
  'mq',
  'ui',
  'db',
  'sql',
  'http',
  'grpc',
  'id',
  'ci',
  'cd',
  'bff',
  'cms',
  'crm',
  'erp',
  'iot',
  'ml',
  'ai',
  'sdk',
  'cli',
  'io',
  'url',
  'dns',
  'smtp',
  'jwt',
  'sso',
  'pdf',
  'csv',
  'etl',
  'oauth',
]);

/** `orders-api` → "Orders API", `paymentService` → "Payment Service". */
export function humanize(raw: string): string {
  const words = raw
    .replace(/^@[^/]+\//, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_\-./]+/)
    .filter(Boolean);
  return (
    words
      .map((w) =>
        ACRONYMS.has(w.toLowerCase())
          ? w.toUpperCase()
          : w === w.toLowerCase()
            ? w[0]!.toUpperCase() + w.slice(1)
            : w,
      )
      .join(' ') || raw
  );
}

const uniq = <T>(xs: Iterable<T>) => [...new Set(xs)];
const sameRepo = (a: string, b: string) => {
  const x = parseRepoUrl(a);
  const y = parseRepoUrl(b);
  return !!x && !!y && repoUrl(x).toLowerCase() === repoUrl(y).toLowerCase();
};
// Host name parts that say nothing about what the host is.
const NOISE = new Set([
  'api',
  'www',
  'com',
  'net',
  'org',
  'io',
  'dev',
  'app',
  'svc',
  'cluster',
  'local',
  'internal',
  'default',
  'cloud',
  'prod',
  'staging',
  'test',
  'eu',
  'us',
  'de',
  'dk',
  'uk',
  'co',
]);

/**
 * Propose the model for `objectId` (a system or an app) from scanner facts. `sha` and `source`
 * are recorded in the proposal; `source` is where the scan read the code.
 */
export function proposeFromScan(
  snapshot: LandscapeSnapshot,
  objectId: string,
  facts: ScanFacts,
  source: { repo: string; ref: string; path: string },
  sha = '',
): ScanProposal {
  const index = indexById(snapshot.objects);
  const target = index.get(objectId);
  if (!target) throw new Error(`Object ${objectId} not found`);
  const findings: ScanFinding[] = [];
  const notes = [...facts.notes];
  const pathOf = (o: ModelObject) =>
    [...ancestorsOf(o.id, index).reverse(), o].map((x) => x.name).join('/');
  const children = (id: string) => snapshot.objects.filter((o) => o.parentId === id);
  const ownPath = (o: ModelObject) => {
    const s = resolveSource(snapshot, o.id, index);
    return s && sameRepo(s.repo, source.repo) ? s.path : null;
  };
  const bind = (path: string, current?: ModelObject) => {
    const want = { repo: source.repo, ref: source.ref, path };
    if (current) {
      const s = resolveSource(snapshot, current.id, index);
      if (s && s.from !== 'pipeline' && sameRepo(s.repo, want.repo) && s.path === path)
        return undefined;
    }
    return want;
  };
  const mergeTech = (current: ModelObject | undefined, found: string[]) =>
    uniq([...(current?.technologies ?? []), ...found]).slice(0, 30);

  /** Match a found thing to an existing child of `parentId`: same folder, then same name. */
  const matcher = (parentId: string) => {
    const pool = children(parentId);
    const taken = new Set<string>();
    return (names: string[], path: string | null): ModelObject | undefined => {
      const free = pool.filter((o) => !taken.has(o.id));
      const byPath = path ? free.find((o) => o.source?.repo && ownPath(o) === path) : undefined;
      const keys = names.map(nameKey).filter(Boolean);
      const hit = byPath ?? free.find((o) => keys.includes(nameKey(o.name)));
      if (hit) taken.add(hit.id);
      return hit;
    };
  };

  // Anything else in the landscape, by host name (orders-api.internal → "Orders API").
  const byHost = (host: string): ModelObject | undefined => {
    const full = nameKey(host);
    const labels = host.split('.').filter((l) => !NOISE.has(l) && !/^\d+$/.test(l));
    const candidates = [full, ...labels.map(nameKey)].filter((k) => k.length >= 3);
    for (const k of candidates) {
      const o = snapshot.objects.find((x) => x.type !== 'actor' && nameKey(x.name) === k);
      if (o) return o;
    }
    return undefined;
  };

  const spec: SyncSpec = {};
  const connections: NonNullable<SyncSpec['connections']> = [];
  const unresolved = new Set<string>();

  if (target.type === 'system') {
    const match = matcher(target.id);
    const apps: NonNullable<NonNullable<SyncSpec['systems']>[number]['apps']> = [];
    const unitPath = new Map<string, string>(); // unit key -> model path
    const runnable = facts.units.filter((u) => u.kind !== 'library');
    const libraries = facts.units.filter((u) => u.kind === 'library');
    const nameOf = (u: UnitFact, existing?: ModelObject) => existing?.name ?? humanize(u.name);
    const usedNames = new Set<string>();
    for (const u of runnable) {
      const existing = match([u.name, ...u.aliases], u.path || null);
      let name = nameOf(u, existing);
      if (!existing && usedNames.has(nameKey(name))) name = `${name} (${u.path || u.key})`;
      usedNames.add(nameKey(name));
      const libs = libraries.filter(
        (l) => l.packageName && u.dependsOn.includes(l.packageName) && l.path !== u.path,
      );
      const compMatch = existing ? matcher(existing.id) : () => undefined;
      const components = libs.map((l) => {
        const c = compMatch([l.name, ...l.aliases], l.path);
        const cname = c?.name ?? humanize(l.name);
        const technologies = mergeTech(c, l.technologies);
        findings.push({
          label: `component ${name}/${cname} (shared library)`,
          evidence: l.evidence,
        });
        return {
          name: cname,
          ...(technologies.length ? { technologies } : {}),
          ...(!c?.description && l.description ? { description: l.description } : {}),
          ...(bind(l.path, c) ? { source: bind(l.path, c) } : {}),
        };
      });
      const technologies = mergeTech(existing, u.technologies);
      const tags = uniq([...(existing?.tags ?? []), ...u.owners]);
      apps.push({
        name,
        ...((existing?.type ?? u.kind) === 'store' ? { type: 'store' as const } : {}),
        ...(technologies.length ? { technologies } : {}),
        ...(!existing?.description && u.description ? { description: u.description } : {}),
        ...(u.owners.length && tags.length !== (existing?.tags.length ?? 0) ? { tags } : {}),
        ...(u.path && bind(u.path, existing) ? { source: bind(u.path, existing) } : {}),
        ...(components.length ? { components } : {}),
      });
      unitPath.set(u.key, `${target.name}/${name}`);
      findings.push({ label: `${u.kind} ${name}`, evidence: u.evidence });
    }
    if (libraries.length && !apps.some((a) => a.components?.length))
      notes.push(
        `${libraries.length} shared librar${libraries.length === 1 ? 'y' : 'ies'} found; scan an app to see its components.`,
      );
    spec.systems = [{ name: target.name, apps }];
    const endOf = (ref: string, note = true): string | undefined => {
      if (ref.startsWith('unit:')) return unitPath.get(ref.slice(5));
      const host = ref.slice(5);
      const o = byHost(host);
      if (o && o.id !== target.id) return pathOf(o);
      if (!o && note) unresolved.add(host);
      return undefined;
    };
    for (const l of facts.links) {
      const from = unitPath.get(l.from);
      if (!from) continue;
      const to = endOf(l.to);
      if (!to || to === from) continue;
      connections.push({
        from,
        to,
        ...(l.technology ? { technology: l.technology } : {}),
        ...(l.description ? { description: l.description } : {}),
      });
      findings.push({ label: `${from} → ${to}`, evidence: [l.evidence] });
    }

    // Flows found in the code: a front-end's calls to one resource and what serves them, on this system's diagram.
    const flows: NonNullable<SyncSpec['flows']> = [];
    for (const f of facts.flows) {
      const steps = f.steps
        .map((st) => ({
          from: unitPath.get(st.from),
          to: endOf(st.to, false),
          description: st.description,
        }))
        .filter(
          (st): st is { from: string; to: string; description: string } =>
            !!st.from && !!st.to && st.from !== st.to,
        );
      if (!steps.length) continue;
      const start = steps[0]!.from.slice(steps[0]!.from.lastIndexOf('/') + 1);
      const name = `${humanize(f.name)} (${start})`;
      flows.push({ name, diagram: target.name, steps });
      findings.push({
        label: `flow ${name}: ${[steps[0]!.from, ...steps.map((x) => x.to)].join(' → ')}`,
        evidence: [f.evidence],
      });
    }
    if (flows.length) spec.flows = flows;

    // CI workflows → pipelines shipping the apps they build.
    const repoName = parseRepoUrl(source.repo)?.name ?? 'repo';
    const environments = new Set<string>();
    const pipelines: NonNullable<SyncSpec['pipelines']> = [];
    const repoPipelines = snapshot.pipelines.filter(
      (p) => p.repository && sameRepo(p.repository, source.repo),
    );
    for (const p of facts.pipelines.slice(0, 10)) {
      const ships = runnable
        .filter((u) =>
          p.paths.length
            ? p.paths.some(
                (x) =>
                  u.path &&
                  (u.path === x || u.path.startsWith(`${x}/`) || x.startsWith(`${u.path}/`)),
              )
            : runnable.filter((x) => x.kind === 'app').length === 1 && u.kind === 'app',
        )
        .map((u) => unitPath.get(u.key)!)
        .filter(Boolean);
      const existing =
        repoPipelines.find((x) => nameKey(x.name).includes(nameKey(p.name))) ??
        (repoPipelines.length === 1 && facts.pipelines.length === 1 ? repoPipelines[0] : undefined);
      const name = existing?.name ?? `${p.name} (${repoName})`;
      for (const e of p.environments) environments.add(e);
      pipelines.push({
        name,
        repository: source.repo,
        ...(p.branches[0] ? { branch: p.branches[0] } : {}),
        provider: p.provider,
        ...(ships.length ? { ships } : {}),
        ...(p.environments.length
          ? { stages: p.environments.map((e) => ({ name: e, environment: e })) }
          : {}),
      });
      findings.push({ label: `pipeline ${name}`, evidence: [p.evidence] });
    }
    if (environments.size) {
      spec.environments = [...environments].map((name) => ({
        name:
          snapshot.environments.find((e) => e.name.toLowerCase() === name.toLowerCase())?.name ??
          name,
      }));
    }
    if (pipelines.length) spec.pipelines = pipelines;
  } else if (target.type === 'app' || target.type === 'store') {
    const system = target.parentId ? index.get(target.parentId) : undefined;
    if (!system) throw new Error('The app has no system');
    const root = facts.root;
    const unit =
      facts.units.find((u) => u.path === root && u.kind !== 'store') ??
      (facts.units.filter((u) => u.kind === 'app').length === 1
        ? facts.units.find((u) => u.kind === 'app')
        : undefined);
    const match = matcher(target.id);
    const compPath = new Map<string, string>(); // component key -> model path
    const components: NonNullable<
      NonNullable<NonNullable<SyncSpec['systems']>[number]['apps']>[number]['components']
    > = [];
    const usedNames = new Set<string>();
    for (const c of facts.components) {
      const existing = match([c.name], c.path);
      let name = existing?.name ?? humanize(c.name);
      if (!existing && usedNames.has(nameKey(name))) name = `${name} (${c.path})`;
      usedNames.add(nameKey(name));
      const technologies = mergeTech(existing, c.technologies);
      components.push({
        name,
        ...(technologies.length ? { technologies } : {}),
        ...(bind(c.path, existing) ? { source: bind(c.path, existing) } : {}),
      });
      compPath.set(c.key, `${system.name}/${target.name}/${name}`);
      findings.push({ label: `component ${name}`, evidence: [c.evidence] });
    }
    // In-repo libraries this app uses (monorepos) are components too.
    if (unit)
      for (const l of facts.units.filter(
        (x) => x.kind === 'library' && x.packageName && unit.dependsOn.includes(x.packageName),
      )) {
        const existing = match([l.name, ...l.aliases], l.path);
        const name = existing?.name ?? humanize(l.name);
        if (usedNames.has(nameKey(name))) continue;
        usedNames.add(nameKey(name));
        components.push({
          name,
          ...(bind(l.path, existing) ? { source: bind(l.path, existing) } : {}),
        });
        findings.push({ label: `component ${name} (shared library)`, evidence: l.evidence });
      }
    const technologies = mergeTech(target, unit?.technologies ?? []);
    const tags = uniq([...target.tags, ...(unit?.owners ?? [])]);
    spec.systems = [
      {
        name: system.name,
        apps: [
          {
            name: target.name,
            ...(target.type === 'store' ? { type: 'store' as const } : {}),
            ...(technologies.length ? { technologies } : {}),
            ...(!target.description && unit?.description ? { description: unit.description } : {}),
            ...(tags.length !== target.tags.length ? { tags } : {}),
            ...(components.length ? { components } : {}),
          },
        ],
      },
    ];
    if (unit) findings.unshift({ label: `${target.type} ${target.name}`, evidence: unit.evidence });
    for (const l of facts.componentLinks) {
      const from = compPath.get(l.from);
      const to = compPath.get(l.to);
      if (!from || !to) continue;
      const uses = l.uses ?? [];
      const description = uses.length
        ? `Uses ${uses.slice(0, 3).join(', ')}${uses.length > 3 ? ` and ${uses.length - 3} more` : ''}`
        : `imports (${l.count})`;
      connections.push({ from, to, description });
      findings.push({ label: `${from} → ${to}`, evidence: [l.evidence] });
    }
    // What the app talks to, from its configuration.
    const self = `${system.name}/${target.name}`;
    for (const l of facts.links) {
      if (unit && l.from !== unit.key) continue;
      let to: string | undefined;
      if (l.to.startsWith('unit:')) {
        const u = facts.units.find((x) => x.key === l.to.slice(5));
        const o = u && [u.name, ...u.aliases].map(byHost).find(Boolean);
        if (o) to = pathOf(o);
        else if (u) unresolved.add(u.name);
      } else {
        const host = l.to.slice(5);
        const o = byHost(host);
        if (o) to = pathOf(o);
        else unresolved.add(host);
      }
      if (!to || to === self || to.startsWith(`${self}/`)) continue;
      connections.push({
        from: self,
        to,
        ...(l.technology ? { technology: l.technology } : {}),
        ...(l.description ? { description: l.description } : {}),
      });
      findings.push({ label: `${self} → ${to}`, evidence: [l.evidence] });
    }
  } else {
    throw new Error('Scan a system or an app: components and actors have nothing inside to find.');
  }

  if (connections.length) spec.connections = dedupe(connections);
  if (unresolved.size)
    notes.push(
      `Talks to ${[...unresolved].slice(0, 8).join(', ')}${unresolved.size > 8 ? '…' : ''}, which ${unresolved.size === 1 ? 'is' : 'are'} not in the model yet.`,
    );
  return { objectId, source, sha, spec, findings, notes };
}

function dedupe<T extends { from: string; to: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = `${c.from.toLowerCase()}→${c.to.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
