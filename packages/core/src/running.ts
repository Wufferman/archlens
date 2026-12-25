/**
 * The running services of a landscape, for uptime monitors (Atrium's inventory.services@1): every app, store and
 * system once per environment it is deployed to, where it answers (the deployment's URL), and what it needs (its
 * outgoing connections), so a monitor can open one incident when a database fails instead of one per app.
 */
import type { LandscapeSnapshot, ModelObject } from '@archlens/model';

export interface RunningService {
  /** `<object id>` or, for a deployment, `<object id>@<environment id>`: stable across calls. */
  id: string;
  name: string;
  kind: 'app' | 'store' | 'system' | 'external';
  group: string;
  environment?: string;
  url?: string;
  health?: string;
  dependsOn: string[];
  technologies: string[];
  link: string;
}

const KINDS = new Set(['app', 'store', 'system']);
const HEALTH_LABEL = /\b(health|status)\b/i;

const origin = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/**
 * One landscape's services. `link` is the URL of the landscape in archlens. Deployments without a URL still appear
 * (without `url`), so dependencies through them stay visible.
 */
export function runningServices(
  snap: LandscapeSnapshot,
  link: string,
  environment?: string,
): RunningService[] {
  const envName = new Map(snap.environments.map((e) => [e.id, e.name]));
  const byId = new Map(snap.objects.map((o) => [o.id, o]));
  const deployments = new Map<string, LandscapeSnapshot['deployments']>();
  for (const d of snap.deployments) {
    if (!envName.has(d.environmentId) || !byId.has(d.objectId)) continue;
    deployments.set(d.objectId, [...(deployments.get(d.objectId) ?? []), d]);
  }
  const needs = new Map<string, string[]>();
  for (const c of snap.connections)
    if (c.direction !== 'none')
      needs.set(c.originId, [...(needs.get(c.originId) ?? []), c.targetId]);

  const services = snap.objects.filter((o) => KINDS.has(o.type));
  const included = new Set(services.map((o) => o.id));
  /** The id a dependency on `target` has from an entry in `env` (undefined: the base entry), if any. */
  const entryOf = (target: string, env: string | undefined) => {
    if (!included.has(target)) return null;
    const ds = deployments.get(target);
    if (!ds?.length) return target;
    return env && ds.some((d) => d.environmentId === env) ? `${target}@${env}` : null;
  };
  const group = (o: ModelObject) => {
    const parent = o.parentId ? byId.get(o.parentId) : undefined;
    return parent?.type === 'system'
      ? `${snap.landscape.name} / ${parent.name}`
      : snap.landscape.name;
  };
  const healthLink = (o: ModelObject) => o.links.find((l) => HEALTH_LABEL.test(l.label))?.url;

  const out: RunningService[] = [];
  for (const o of services) {
    const base = {
      name: o.name,
      kind: o.external ? ('external' as const) : (o.type as 'app' | 'store' | 'system'),
      group: group(o),
      technologies: o.technologies,
      link,
    };
    const deps = (env?: string) => [
      ...new Set(
        (needs.get(o.id) ?? [])
          .map((t) => entryOf(t, env))
          .filter((x): x is string => !!x && x !== o.id),
      ),
    ];
    const health = healthLink(o);
    const ds = deployments.get(o.id);
    if (!ds?.length) {
      if (environment) continue;
      out.push({ ...base, id: o.id, ...(health ? { health } : {}), dependsOn: deps() });
      continue;
    }
    for (const d of ds) {
      const env = envName.get(d.environmentId)!;
      if (environment && env.toLowerCase() !== environment.toLowerCase()) continue;
      // An object's health link belongs to the deployment at the same address.
      const h = health && d.url && origin(health) === origin(d.url) ? health : undefined;
      out.push({
        ...base,
        id: `${o.id}@${d.environmentId}`,
        environment: env,
        ...(d.url ? { url: d.url } : {}),
        ...(h ? { health: h } : {}),
        dependsOn: deps(d.environmentId),
      });
    }
  }
  return out;
}
