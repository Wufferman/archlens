import { ancestorsOf, descendantsOf, indexById } from './rules';
import type {
  Connection,
  Deployment,
  Environment,
  LandscapeSnapshot,
  ModelObject,
  Pipeline,
  PipelineStage,
} from './schemas';

/**
 * The delivery view is derived, so the stored data stays minimal:
 *  - an object is *deployed* to an environment when a pipeline that builds it has a stage targeting
 *    that environment, or when it has an explicit deployment record there;
 *  - what an environment *talks to* comes from the model's connections, starting at everything
 *    deployed there (and the parts/containers of those objects);
 *  - deployment records on external systems say which instance (sandbox, live) the environment uses.
 */
export interface DeliveryDeployed {
  object: ModelObject;
  pipelines: Pipeline[];
  deployment: Deployment | null;
}

export interface DeliveryDependency {
  /** The service talked to: an app/store of another system, or an (external) system. */
  object: ModelObject;
  external: boolean;
  /** Names of the deployed objects (or their systems) that talk to it. */
  from: ModelObject[];
  connections: Connection[];
  /** Which instance this environment uses, when recorded. */
  deployment: Deployment | null;
  /** For internal services not deployed in this environment: where they are deployed instead. */
  deployedIn: Environment[];
}

export interface DeliveryEnvironment {
  environment: Environment;
  deployed: DeliveryDeployed[];
  dependencies: DeliveryDependency[];
  users: ModelObject[];
}

export interface DeliveryPipeline {
  pipeline: Pipeline;
  objects: ModelObject[];
  stages: { stage: PipelineStage; environment: Environment | null }[];
}

export interface DeliveryRepository {
  /** Repository URL or name; '' groups pipelines without one. */
  repository: string;
  pipelines: DeliveryPipeline[];
}

export interface DeliveryView {
  environments: DeliveryEnvironment[];
  repositories: DeliveryRepository[];
  /** Internal apps and stores not deployed anywhere (hints at missing pipelines). */
  undeployed: ModelObject[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export function sortEnvironments(envs: readonly Environment[]): Environment[] {
  return [...envs].sort((a, b) => a.position - b.position || byName(a, b));
}

/** True when the object or one of its ancestors is marked external. */
export function isExternalObject(o: ModelObject, index: Map<string, ModelObject>): boolean {
  return o.external || ancestorsOf(o.id, index).some((a) => a.external);
}

/** Short display label for a repository URL (drops the protocol, `git@` prefix and `.git`). */
export function repositoryLabel(repository: string): string {
  return repository
    .replace(/^https?:\/\//, '')
    .replace(/^git@([^:]+):/, '$1/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
}

export function computeDeliveryView(s: LandscapeSnapshot): DeliveryView {
  const index = indexById(s.objects);
  const envs = sortEnvironments(s.environments);
  const envIndex = indexById(envs);

  // environment id -> object id -> deployed entry
  const deployed = new Map<string, Map<string, DeliveryDeployed>>(
    envs.map((e) => [e.id, new Map()]),
  );
  const bindings = new Map<string, Deployment>(); // `${env}:${object}` -> deployment
  const ensure = (envId: string, o: ModelObject) => {
    const m = deployed.get(envId);
    if (!m) return null;
    let entry = m.get(o.id);
    if (!entry) {
      entry = { object: o, pipelines: [], deployment: null };
      m.set(o.id, entry);
    }
    return entry;
  };

  for (const p of s.pipelines) {
    const targets = new Set(p.stages.map((st) => st.environmentId).filter(Boolean) as string[]);
    for (const oid of p.objectIds) {
      const o = index.get(oid);
      if (!o) continue;
      for (const envId of targets) ensure(envId, o)?.pipelines.push(p);
    }
  }
  for (const d of s.deployments) {
    bindings.set(`${d.environmentId}:${d.objectId}`, d);
    const o = index.get(d.objectId);
    if (!o || isExternalObject(o, index)) continue;
    const entry = ensure(d.environmentId, o);
    if (entry) entry.deployment = d;
  }

  const ancestorIds = (id: string) => ancestorsOf(id, index).map((a) => a.id);

  /** The service a connection target is shown as. */
  const representative = (o: ModelObject): ModelObject => {
    const chain = [o, ...ancestorsOf(o.id, index)];
    if (isExternalObject(o, index)) return chain[chain.length - 1]!;
    return chain.find((x) => x.type === 'app' || x.type === 'store') ?? chain[chain.length - 1]!;
  };

  const environments: DeliveryEnvironment[] = envs.map((environment) => {
    const here = deployed.get(environment.id)!;
    // object id -> the deployed object (or container system) that represents it in this env
    const owner = new Map<string, ModelObject>();
    for (const { object } of here.values()) {
      owner.set(object.id, object);
      for (const d of descendantsOf(object.id, s.objects)) owner.set(d.id, object);
    }
    for (const { object } of here.values()) {
      for (const aid of ancestorIds(object.id)) {
        if (!owner.has(aid)) owner.set(aid, index.get(aid)!);
      }
    }

    const deps = new Map<string, DeliveryDependency>();
    const users = new Map<string, ModelObject>();
    const consider = (c: Connection, fromId: string, toId: string) => {
      const from = owner.get(fromId);
      const to = index.get(toId);
      if (!from || !to) return;
      if (to.type === 'actor') {
        users.set(to.id, to);
        return;
      }
      if (owner.has(toId)) return; // internal to this environment
      const rep = representative(to);
      if (owner.has(rep.id)) return;
      let dep = deps.get(rep.id);
      if (!dep) {
        dep = {
          object: rep,
          external: isExternalObject(rep, index),
          from: [],
          connections: [],
          deployment:
            bindings.get(`${environment.id}:${rep.id}`) ??
            bindings.get(`${environment.id}:${to.id}`) ??
            null,
          deployedIn: envs.filter((e) => deployed.get(e.id)!.has(rep.id)),
        };
        deps.set(rep.id, dep);
      }
      if (!dep.from.some((f) => f.id === from.id)) dep.from.push(from);
      if (!dep.connections.some((x) => x.id === c.id)) dep.connections.push(c);
    };
    for (const c of s.connections) {
      const origin = index.get(c.originId);
      const target = index.get(c.targetId);
      if (!origin || !target) continue;
      if (origin.type === 'actor' && owner.has(target.id)) users.set(origin.id, origin);
      consider(c, c.originId, c.targetId);
      if (c.direction !== 'outgoing') consider(c, c.targetId, c.originId);
    }

    return {
      environment,
      deployed: [...here.values()].sort((a, b) => byName(a.object, b.object)),
      dependencies: [...deps.values()].sort(
        (a, b) => Number(a.external) - Number(b.external) || byName(a.object, b.object),
      ),
      users: [...users.values()].sort(byName),
    };
  });

  const groups = new Map<string, DeliveryPipeline[]>();
  for (const p of [...s.pipelines].sort(byName)) {
    const key = p.repository.trim();
    const list = groups.get(key) ?? [];
    list.push({
      pipeline: p,
      objects: p.objectIds.map((id) => index.get(id)).filter((o): o is ModelObject => !!o),
      stages: p.stages.map((stage) => ({
        stage,
        environment: stage.environmentId ? (envIndex.get(stage.environmentId) ?? null) : null,
      })),
    });
    groups.set(key, list);
  }
  const repositories = [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([repository, pipelines]) => ({ repository, pipelines }));

  const everywhere = new Set(envs.flatMap((e) => [...deployed.get(e.id)!.keys()]));
  const undeployed = s.objects
    .filter(
      (o) =>
        (o.type === 'app' || o.type === 'store') &&
        !isExternalObject(o, index) &&
        !everywhere.has(o.id) &&
        !ancestorIds(o.id).some((a) => everywhere.has(a)),
    )
    .sort(byName);

  return { environments, repositories, undeployed };
}
