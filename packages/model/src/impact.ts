import { z } from 'zod';
import { hostSubtree } from './cascade';
import { ancestorsOf, descendantsOf, indexById } from './rules';
import type {
  Connection,
  Environment,
  Flow,
  Host,
  LandscapeSnapshot,
  ModelObject,
} from './schemas';

/**
 * "What if" analysis: what breaks when a service or a piece of infrastructure goes down or slows
 * down, and which parts of the landscape are single points of failure.
 *
 * The analysis works on *services*: apps, stores, and systems without apps (typically external
 * ones). Components roll up to their app. A connection "A → B" means A depends on B.
 *
 * - down: everything that depends on a failed service, directly or through a chain of calls, is
 *   affected. Direct dependents lose a dependency; indirect ones may be affected.
 * - slow: latency travels up synchronous call chains. Asynchronous links (queues, events, email)
 *   absorb it: their direct dependents get a backlog, and it stops there.
 *
 * Infrastructure is redundancy-aware: when a host goes down, a service that also runs on another
 * host for the same environment only loses capacity instead of going down.
 */

export const ImpactModeSchema = z.enum(['down', 'slow']);
export type ImpactMode = z.infer<typeof ImpactModeSchema>;
export const ImpactTargetSchema = z.object({
  kind: z.enum(['object', 'host']),
  id: z.string().min(1).max(64),
});
export type ImpactTarget = z.infer<typeof ImpactTargetSchema>;

export type ImpactStatus =
  /** The target itself (or what runs only on the target host). */
  | 'down'
  | 'slow'
  /** Runs on the failed host but also elsewhere in the same environment. */
  | 'reduced-capacity'
  /** Depends directly on something down. */
  | 'loses-dependency'
  /** Depends on it through other services. */
  | 'indirect'
  /** Slowed through a synchronous call chain. */
  | 'slowed'
  /** Async consumer/producer: work queues up instead of failing. */
  | 'backlog';

export interface ImpactedService {
  object: ModelObject;
  status: ImpactStatus;
  /** Hops from the failure (0 for the failed services themselves). */
  depth: number;
  /** Service names from this one down to the failure, e.g. ["Web App", "API", "Order DB"]. */
  path: string[];
}

export interface ImpactedFlow {
  flow: Flow;
  status: 'broken' | 'degraded';
  /** 1-based numbers of the steps that are hit. */
  steps: number[];
}

export interface ImpactResult {
  mode: ImpactMode;
  target: { kind: 'object' | 'host'; id: string; name: string };
  /** For host targets: the environment the host serves, if any. */
  environment: Environment | null;
  /** Hosts that go down with the target (the host and those nested in it). */
  hosts: Host[];
  /** Failed services, then dependents ordered by depth. */
  services: ImpactedService[];
  /** Actors (people, user groups) who use something affected. */
  actors: ModelObject[];
  flows: ImpactedFlow[];
  /** Severity score used for ranking (higher is worse). */
  score: number;
  /** One-line plain-language summary. */
  summary: string;
}

const ASYNC_RE =
  /\b(amqp|kafka|queue|mq|rabbit|pub\s*\/?\s*sub|event|events|sns|sqs|nats|async|smtp|email|e-mail|webhook|batch|cron)\b/i;

/** Asynchronous links (messaging, email, events) do not pass on slowness. */
export function isAsyncConnection(c: Connection): boolean {
  return ASYNC_RE.test(`${c.technology} ${c.description}`);
}

const isService = (o: ModelObject) => o.type === 'app' || o.type === 'store' || o.type === 'system';

interface Graph {
  objects: Map<string, ModelObject>;
  /** object id → its service (app/store, else system); actors map to themselves. */
  serviceOf: (id: string) => string | undefined;
  /** dependency edges at service level: from depends on to. */
  dependents: Map<string, { from: string; conn: Connection }[]>;
}

function buildGraph(s: LandscapeSnapshot): Graph {
  const objects = indexById(s.objects);
  const cache = new Map<string, string | undefined>();
  const serviceOf = (id: string): string | undefined => {
    if (cache.has(id)) return cache.get(id);
    const o = objects.get(id);
    let result: string | undefined;
    if (o) {
      if (o.type === 'actor' || o.type === 'app' || o.type === 'store') result = o.id;
      else if (o.type === 'component') {
        result = ancestorsOf(o.id, objects).find((a) => a.type === 'app' || a.type === 'store')?.id;
      } else result = o.id; // system
    }
    cache.set(id, result);
    return result;
  };
  const dependents = new Map<string, { from: string; conn: Connection }[]>();
  // People are where impact ends: nothing "depends on" an actor, so impact never travels
  // through one (Email Service → Customer must not make the email service depend on the shop).
  const isActor = (id: string) => objects.get(id)?.type === 'actor';
  const add = (from: string | undefined, to: string | undefined, conn: Connection) => {
    if (!from || !to || from === to || isActor(to)) return;
    const list = dependents.get(to) ?? [];
    list.push({ from, conn });
    dependents.set(to, list);
  };
  for (const c of s.connections) {
    const a = serviceOf(c.originId);
    const b = serviceOf(c.targetId);
    add(a, b, c);
    if (c.direction === 'bidirectional') add(b, a, c);
  }
  return { objects, serviceOf, dependents };
}

/** The environment a host serves: its own, else the nearest enclosing host's. */
export function hostEnvironmentId(host: Host, hosts: Map<string, Host>): string | null {
  const seen = new Set<string>();
  for (
    let h: Host | undefined = host;
    h && !seen.has(h.id);
    h = h.parentId ? hosts.get(h.parentId) : undefined
  ) {
    seen.add(h.id);
    if (h.environmentId) return h.environmentId;
  }
  return null;
}

/** Services that run on a host (directly, or because a system/app placed there contains them). */
function servicesOnHost(host: Host, g: Graph, s: LandscapeSnapshot): Set<string> {
  const out = new Set<string>();
  for (const oid of host.objectIds) {
    const o = g.objects.get(oid);
    if (!o) continue;
    for (const x of [o, ...descendantsOf(o.id, s.objects)]) {
      const svc = g.serviceOf(x.id);
      if (svc && g.objects.get(svc)?.type !== 'actor') out.add(svc);
    }
  }
  return out;
}

export function computeImpact(
  snapshot: LandscapeSnapshot,
  target: ImpactTarget,
  mode: ImpactMode = 'down',
): ImpactResult {
  const g = buildGraph(snapshot);
  const hostsById = indexById(snapshot.hosts);
  const statuses = new Map<string, ImpactedService>();
  const set = (id: string, status: ImpactStatus, depth: number, path: string[]) => {
    const o = g.objects.get(id);
    if (!o || statuses.has(id)) return false;
    statuses.set(id, { object: o, status, depth, path });
    return true;
  };

  let targetName = '?';
  let environment: Environment | null = null;
  let failedHosts: Host[] = [];
  const failed: string[] = [];

  if (target.kind === 'host') {
    const host = hostsById.get(target.id);
    if (host) {
      targetName = host.name;
      failedHosts = hostSubtree(host.id, snapshot.hosts);
      const envId = hostEnvironmentId(host, hostsById);
      environment = snapshot.environments.find((e) => e.id === envId) ?? null;
      const failedIds = new Set(failedHosts.map((h) => h.id));
      const onFailed = new Set<string>();
      for (const h of failedHosts)
        for (const svc of servicesOnHost(h, g, snapshot)) onFailed.add(svc);
      // Other hosts serving the same environment that keep running.
      const survivors = snapshot.hosts.filter(
        (h) => !failedIds.has(h.id) && hostEnvironmentId(h, hostsById) === envId,
      );
      const elsewhere = new Set<string>();
      for (const h of survivors)
        for (const svc of servicesOnHost(h, g, snapshot)) elsewhere.add(svc);
      for (const svc of onFailed) {
        if (elsewhere.has(svc)) set(svc, 'reduced-capacity', 0, [g.objects.get(svc)!.name]);
        else {
          set(svc, mode === 'down' ? 'down' : 'slow', 0, [g.objects.get(svc)!.name]);
          failed.push(svc);
        }
      }
    }
  } else {
    const o = g.objects.get(target.id);
    if (o) {
      targetName = o.name;
      // A system fails with all its services; a component takes its app down with it.
      const members =
        o.type === 'system'
          ? [o, ...descendantsOf(o.id, snapshot.objects).filter(isService)]
          : [g.objects.get(g.serviceOf(o.id) ?? o.id) ?? o];
      for (const m of members) {
        if (m.type === 'actor') continue;
        set(m.id, mode === 'down' ? 'down' : 'slow', 0, [m.name]);
        failed.push(m.id);
      }
    }
  }

  // Containers of failed services (a system whose app is down) are hit "partially": anyone who
  // talks to the system as a whole is affected too.
  const sources: { id: string; path: string[] }[] = failed.map((id) => ({
    id,
    path: [g.objects.get(id)!.name],
  }));
  for (const id of failed) {
    for (const anc of ancestorsOf(id, g.objects)) {
      if (anc.type === 'system' && !statuses.has(anc.id))
        sources.push({ id: anc.id, path: [anc.name, g.objects.get(id)!.name] });
    }
  }

  // Walk dependents breadth-first.
  const queue: { id: string; depth: number; path: string[]; propagate: boolean }[] = sources.map(
    (s) => ({
      ...s,
      depth: 0,
      propagate: true,
    }),
  );
  while (queue.length) {
    const cur = queue.shift()!;
    if (!cur.propagate) continue;
    for (const { from, conn } of g.dependents.get(cur.id) ?? []) {
      if (statuses.has(from)) continue;
      const depth = cur.depth + 1;
      const path = [g.objects.get(from)!.name, ...cur.path];
      let status: ImpactStatus;
      let propagate = true;
      if (mode === 'down') status = depth === 1 ? 'loses-dependency' : 'indirect';
      else if (isAsyncConnection(conn)) {
        status = 'backlog';
        propagate = false;
      } else status = 'slowed';
      set(from, status, depth, path);
      queue.push({ id: from, depth, path, propagate });
    }
  }

  // Actors who use (or are served by) anything affected, in either direction.
  const hit = (id: string | undefined) =>
    !!id && statuses.has(id) && statuses.get(id)!.status !== 'reduced-capacity';
  const actorIds = new Set<string>();
  for (const [id, st] of statuses) if (st.object.type === 'actor') actorIds.add(id);
  for (const c of snapshot.connections) {
    const a = g.serviceOf(c.originId);
    const b = g.serviceOf(c.targetId);
    if (a && g.objects.get(a)?.type === 'actor' && hit(b)) actorIds.add(a);
    if (b && g.objects.get(b)?.type === 'actor' && hit(a)) actorIds.add(b);
  }

  // Flows: a step is broken when it touches something down/slow, degraded when it touches
  // something affected further away.
  const connections = indexById(snapshot.connections);
  const flows: ImpactedFlow[] = [];
  for (const flow of snapshot.flows) {
    const broken: number[] = [];
    const degraded: number[] = [];
    flow.steps.forEach((step, i) => {
      const c = connections.get(step.connectionId);
      if (!c) return;
      const ends = [g.serviceOf(c.originId), g.serviceOf(c.targetId)]
        .filter((id) => id && g.objects.get(id)?.type !== 'actor')
        .map((id) => statuses.get(id!)?.status);
      if (ends.some((s) => s === 'down' || s === 'slow')) broken.push(i + 1);
      else if (ends.some((s) => s && s !== 'reduced-capacity')) degraded.push(i + 1);
    });
    if (broken.length) flows.push({ flow, status: 'broken', steps: broken });
    else if (degraded.length) flows.push({ flow, status: 'degraded', steps: degraded });
  }

  const services = [...statuses.values()]
    .filter((s) => s.object.type !== 'actor')
    .sort((a, b) => a.depth - b.depth || a.object.name.localeCompare(b.object.name));
  const actors = [...actorIds]
    .map((id) => g.objects.get(id)!)
    .sort((a, b) => a.name.localeCompare(b.name));
  const failedCount = services.filter(
    (s) => s.depth === 0 && s.status !== 'reduced-capacity',
  ).length;
  const dependents = services.filter((s) => s.depth > 0).length;
  const brokenFlows = flows.filter((f) => f.status === 'broken').length;
  const score =
    brokenFlows * 10 + flows.length * 3 + failedCount * 4 + dependents * 2 + actors.length * 3;

  const verb = mode === 'down' ? 'goes down' : 'slows down';
  const parts = [
    `${plural(failedCount, 'service')} ${mode === 'down' ? 'down' : 'slow'}`,
    `${plural(dependents, 'dependent service')} affected`,
    `${plural(flows.length, 'flow')} hit${brokenFlows ? ` (${brokenFlows} broken)` : ''}`,
    `${plural(actors.length, 'user group')} affected`,
  ];
  const reduced = services.filter((s) => s.status === 'reduced-capacity').length;
  if (reduced) parts.push(`${plural(reduced, 'service')} on reduced capacity`);
  return {
    mode,
    target: { ...target, name: targetName },
    environment,
    hosts: failedHosts,
    services,
    actors,
    flows,
    score,
    summary: `If ${targetName} ${verb}: ${parts.join(', ')}.`,
  };
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// -------------------------------------------------------------------------------------------------
// Resilience report: run the "down" analysis for every service and host and rank them.

export interface RiskItem {
  target: ImpactTarget & { name: string };
  /** "app", "data store", "external service" or "infrastructure". */
  label: string;
  /** For infrastructure: the environment it serves. */
  environment: Environment | null;
  /** Ranking weight: production-like environments count most. */
  weight: number;
  impact: ImpactResult;
  /** Breaks at least one flow or takes down/affects other services on its own. */
  singlePointOfFailure: boolean;
  /** Plain-language reasons. */
  reasons: string[];
}

export interface ResilienceReport {
  /** Services and hosts ranked by how much breaks when they go down. */
  risks: RiskItem[];
  /** Internal apps/stores that run on exactly one host in an environment (no failover). */
  singleHosted: { object: ModelObject; environment: Environment | null; host: Host }[];
  /** Internal apps/stores not placed on any infrastructure. */
  unplaced: ModelObject[];
  /** Services nobody depends on and that are in no flow (possibly unused, or missing links). */
  isolated: ModelObject[];
}

export function computeResilience(snapshot: LandscapeSnapshot): ResilienceReport {
  const objects = indexById(snapshot.objects);
  const hostsById = indexById(snapshot.hosts);
  const g = buildGraph(snapshot);
  const services = snapshot.objects.filter(
    (o) =>
      o.type === 'app' ||
      o.type === 'store' ||
      (o.type === 'system' && !snapshot.objects.some((c) => c.parentId === o.id)),
  );
  const internal = services.filter(
    (o) =>
      o.type !== 'system' && !ancestorsOf(o.id, objects).some((a) => a.external) && !o.external,
  );

  const risks: RiskItem[] = [];
  for (const o of services) {
    const impact = computeImpact(snapshot, { kind: 'object', id: o.id }, 'down');
    const brokenFlows = impact.flows.filter((f) => f.status === 'broken').length;
    const dependents = impact.services.filter((s) => s.depth > 0).length;
    const reasons: string[] = [];
    if (brokenFlows) reasons.push(`breaks ${plural(brokenFlows, 'flow')}`);
    if (dependents)
      reasons.push(
        dependents === 1 ? '1 service depends on it' : `${dependents} services depend on it`,
      );
    if (impact.actors.length)
      reasons.push(`${plural(impact.actors.length, 'user group')} affected`);
    risks.push({
      target: { kind: 'object', id: o.id, name: o.name },
      label:
        o.external || o.type === 'system'
          ? 'external service'
          : o.type === 'store'
            ? 'data store'
            : 'app',
      impact,
      environment: null,
      weight: 1,
      singlePointOfFailure: brokenFlows > 0 || dependents >= 2,
      reasons,
    });
  }
  // Production-like environments (by name) weigh 1. The others are ranked by promotion order:
  // the one closest to production 0.5, the one before 0.25, … Without a production-like name,
  // the last environment in promotion order counts as production.
  const isProd = (e: Environment) => /\b(prod|production|live)\b/i.test(e.name);
  const hasProd = snapshot.environments.some(isProd);
  const envRank = [...snapshot.environments]
    .filter((e) => !isProd(e))
    .sort((a, b) => b.position - a.position);
  const envWeight = (id: string | null) => {
    const env = snapshot.environments.find((e) => e.id === id);
    if (!env || isProd(env)) return 1;
    const i = envRank.indexOf(env);
    return 0.5 ** (hasProd ? i + 1 : i);
  };
  // A host nested in another one that takes down exactly the same services adds nothing
  // (the Docker runtime on a NAS): report the outermost one only.
  const downKey = new Map<string, string>();
  const hostImpacts = snapshot.hosts.map((h) => {
    const impact = computeImpact(snapshot, { kind: 'host', id: h.id }, 'down');
    const key = impact.services
      .filter((s) => s.depth === 0)
      .map((s) => `${s.object.id}:${s.status}`)
      .sort()
      .join(',');
    downKey.set(h.id, key);
    return { h, impact, key };
  });
  for (const { h, impact, key } of hostImpacts) {
    const down = impact.services.filter((s) => s.depth === 0 && s.status === 'down');
    if (!down.length) continue; // only reduces capacity: not a risk on its own
    let redundantChild = false;
    for (
      let p = h.parentId ? hostsById.get(h.parentId) : undefined;
      p;
      p = p.parentId ? hostsById.get(p.parentId) : undefined
    )
      if (downKey.get(p.id) === key) redundantChild = true;
    if (redundantChild) continue;
    const brokenFlows = impact.flows.filter((f) => f.status === 'broken').length;
    const reasons: string[] = [];
    if (down.length) reasons.push(`takes down ${down.map((s) => s.object.name).join(', ')}`);
    const reduced = impact.services.filter((s) => s.status === 'reduced-capacity');
    if (reduced.length)
      reasons.push(`${reduced.map((s) => s.object.name).join(', ')} keep running elsewhere`);
    if (brokenFlows) reasons.push(`breaks ${plural(brokenFlows, 'flow')}`);
    risks.push({
      target: { kind: 'host', id: h.id, name: h.name },
      label: 'infrastructure',
      impact,
      environment: impact.environment,
      weight: envWeight(impact.environment?.id ?? null),
      singlePointOfFailure: down.length > 0 && (brokenFlows > 0 || down.length >= 2),
      reasons,
    });
  }
  risks.sort(
    (a, b) =>
      b.impact.score * b.weight - a.impact.score * a.weight ||
      // On a tie the host comes first: it takes the service down with it.
      (a.target.kind === 'host' ? 0 : 1) - (b.target.kind === 'host' ? 0 : 1) ||
      a.target.name.localeCompare(b.target.name),
  );

  // Single-hosted services per environment.
  const singleHosted: ResilienceReport['singleHosted'] = [];
  const placements = new Map<string, Host[]>(); // `${envId}|${serviceId}` → hosts
  for (const h of snapshot.hosts) {
    const env = hostEnvironmentId(h, hostsById);
    for (const svc of servicesOnHost(h, g, snapshot)) {
      const key = `${env ?? ''}|${svc}`;
      placements.set(key, [...(placements.get(key) ?? []), h]);
    }
  }
  for (const [key, hosts] of placements) {
    if (hosts.length !== 1) continue;
    const [envId, svc] = key.split('|');
    const o = objects.get(svc!);
    if (!o || !internal.includes(o)) continue;
    singleHosted.push({
      object: o,
      environment: snapshot.environments.find((e) => e.id === envId) ?? null,
      host: hosts[0]!,
    });
  }
  const envOrder = new Map(snapshot.environments.map((e) => [e.id, e.position]));
  singleHosted.sort(
    (a, b) =>
      (envOrder.get(b.environment?.id ?? '') ?? -1) -
        (envOrder.get(a.environment?.id ?? '') ?? -1) || a.object.name.localeCompare(b.object.name),
  );

  const placed = new Set<string>();
  for (const h of snapshot.hosts) for (const svc of servicesOnHost(h, g, snapshot)) placed.add(svc);
  const unplaced = internal.filter((o) => !placed.has(o.id));

  const used = new Set<string>();
  for (const c of snapshot.connections) {
    const a = g.serviceOf(c.originId);
    const b = g.serviceOf(c.targetId);
    if (a) used.add(a);
    if (b) used.add(b);
  }
  const isolated = services.filter((o) => !used.has(o.id));

  return { risks, singleHosted, unplaced, isolated };
}

// -------------------------------------------------------------------------------------------------
// Plain-text renderings (for AI agents and MCP).

const STATUS_LABEL: Record<ImpactStatus, string> = {
  down: 'down',
  slow: 'slow',
  'reduced-capacity': 'reduced capacity (runs elsewhere too)',
  'loses-dependency': 'loses a dependency',
  indirect: 'affected indirectly',
  slowed: 'slowed down',
  backlog: 'work queues up (asynchronous)',
};

export const impactStatusLabel = (s: ImpactStatus) => STATUS_LABEL[s];

/** Markdown for one what-if analysis. */
export function impactMarkdown(r: ImpactResult): string {
  const lines = [`## ${r.summary}`];
  if (r.environment) lines.push('', `Environment: ${r.environment.name}`);
  if (r.hosts.length > 1)
    lines.push('', `Infrastructure going down: ${r.hosts.map((h) => h.name).join(', ')}`);
  lines.push('', '### Services');
  if (!r.services.length) lines.push('_none affected_');
  for (const s of r.services) {
    const via = s.path.length > 1 ? ` (via ${s.path.slice(1).join(' → ')})` : '';
    lines.push(`- **${s.object.name}**: ${STATUS_LABEL[s.status]}${via}`);
  }
  lines.push('', '### Flows');
  if (!r.flows.length) lines.push('_none affected_');
  for (const f of r.flows)
    lines.push(`- **${f.flow.name}**: ${f.status} at step ${f.steps.join(', ')}`);
  if (r.actors.length)
    lines.push('', `### People affected`, '', r.actors.map((a) => a.name).join(', '));
  return lines.join('\n');
}

/** Markdown for the resilience report. */
export function resilienceMarkdown(rep: ResilienceReport, limit = 15): string {
  const lines = ['## Single points of failure (worst first)'];
  const risks = rep.risks.filter((r) => r.singlePointOfFailure).slice(0, limit);
  if (!risks.length) lines.push('', '_none found_');
  for (const r of risks) {
    const env = r.environment ? ` [${r.environment.name}]` : '';
    lines.push(`- **${r.target.name}** (${r.label})${env}: ${r.impact.summary}`);
    for (const reason of r.reasons) lines.push(`  - ${reason}`);
  }
  if (rep.singleHosted.length) {
    lines.push('', '## Running on a single host (no failover)');
    for (const x of rep.singleHosted)
      lines.push(
        `- ${x.object.name}${x.environment ? ` in ${x.environment.name}` : ''}: only on ${x.host.name}`,
      );
  }
  if (rep.unplaced.length)
    lines.push(
      '',
      '## Not placed on any infrastructure',
      '',
      rep.unplaced.map((o) => o.name).join(', '),
    );
  if (rep.isolated.length)
    lines.push(
      '',
      '## Nothing depends on these, and they are in no flow',
      '',
      rep.isolated.map((o) => o.name).join(', '),
    );
  return lines.join('\n');
}
