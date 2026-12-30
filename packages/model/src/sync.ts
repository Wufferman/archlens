/**
 * Declarative, idempotent model sync. An AI agent (via MCP), a script or a person describes the
 * architecture it sees in a codebase as a small JSON document; `planSync` compares it with the
 * landscape and returns the operations needed to make the model match. Applying the same spec
 * twice changes nothing.
 *
 * Matching is by name, case-insensitively: actors and systems at the root, apps/stores inside their
 * system, components inside their app. Fields that are omitted are left alone. Nothing is deleted
 * unless `prune` is set, and then only inside what the spec lists (children of listed systems/apps
 * that declare their children, and connections between listed objects).
 */
import { z } from 'zod';
import { ModelError } from './errors';
import { hostSubtree } from './cascade';
import { ancestorsOf, indexById, isValidParent } from './rules';
import {
  ConnectionDirectionSchema,
  HostKindSchema,
  LinkSchema,
  type HostKind,
  type Connection,
  type ConnectionDirection,
  type LandscapeSnapshot,
  type ModelObject,
  type ObjectType,
} from './schemas';

const SName = z.string().trim().min(1).max(200);
const STags = z.array(z.string().trim().min(1).max(60)).max(30);
const SDescription = z.string().max(5000);

const ObjectFields = {
  name: SName,
  description: SDescription.optional(),
  technologies: STags.optional(),
  tags: STags.optional(),
  links: z.array(LinkSchema).max(30).optional(),
  /** Where the code is: repository URL (or owner/name on GitHub), branch, folder. */
  source: z
    .object({
      repo: z.string().trim().max(2000),
      ref: z.string().trim().max(255).optional(),
      path: z.string().trim().max(1000).optional(),
    })
    .strict()
    .optional(),
};

export const SyncComponentSchema = z.object(ObjectFields).strict();
export const SyncAppSchema = z
  .object({
    ...ObjectFields,
    /** `app` (default) for running code, `store` for databases, queues, buckets, caches. */
    type: z.enum(['app', 'store']).optional(),
    components: z.array(SyncComponentSchema).max(200).optional(),
  })
  .strict();
export const SyncSystemSchema = z
  .object({
    ...ObjectFields,
    external: z.boolean().optional(),
    apps: z.array(SyncAppSchema).max(200).optional(),
  })
  .strict();
export const SyncActorSchema = z.object(ObjectFields).strict();

/** Object reference: "System", "System/App" or "System/App/Component" (or a unique name). */
const SPath = z.string().trim().min(1).max(620);

export const SyncConnectionSchema = z
  .object({
    from: SPath,
    to: SPath,
    description: z.string().max(500).optional(),
    technology: z.string().max(200).optional(),
    direction: ConnectionDirectionSchema.optional(),
  })
  .strict();

export const SyncEnvironmentSchema = z
  .object({ name: SName, description: SDescription.optional() })
  .strict();

export const SyncPipelineSchema = z
  .object({
    name: SName,
    description: SDescription.optional(),
    repository: z.string().trim().max(2000).optional(),
    branch: z.string().trim().max(200).optional(),
    /** CI system: builds and tests (GitHub Actions, GitLab CI, Jenkins…). */
    provider: z.string().trim().max(200).optional(),
    /** CD system that deploys, when it is a different one (Argo CD, Octopus Deploy…). */
    deployProvider: z.string().trim().max(200).optional(),
    /** Objects this pipeline builds/deploys, as paths. */
    ships: z.array(SPath).max(200).optional(),
    stages: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(100),
            /** Name of the environment this stage deploys to. */
            environment: SName.optional(),
            manual: z.boolean().optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();

export const SyncDeploymentSchema = z
  .object({
    environment: SName,
    object: SPath,
    url: z.string().trim().max(2000).optional(),
    version: z.string().trim().max(200).optional(),
    notes: z.string().max(2000).optional(),
  })
  .strict();

export const SyncHostSchema = z
  .object({
    name: SName,
    description: SDescription.optional(),
    /** server, vm, nas, cluster, container-runtime, cloud-service, web-hosting, serverless, … */
    kind: HostKindSchema.optional(),
    /** How things run there: Docker Compose, Kubernetes, IIS, systemd, … */
    technology: z.string().trim().max(200).optional(),
    /** A hosting provider, Azure, Hetzner, on-premises, … */
    provider: z.string().trim().max(200).optional(),
    location: z.string().trim().max(200).optional(),
    url: z.string().trim().max(2000).optional(),
    /** Name of the environment this host serves. */
    environment: SName.optional(),
    /** Name of the enclosing host (Docker on a NAS, a namespace in a cluster). */
    parent: SName.optional(),
    /** Objects running directly on this host, as paths. */
    runs: z.array(SPath).max(500).optional(),
  })
  .strict();

/**
 * A flow: steps along connections, played on one diagram. `diagram` is the object whose diagram shows it
 * (a system for its apps); without it, the context diagram. Each step names a connection by its ends, one listed
 * in this spec or already in the model.
 */
export const SyncFlowSchema = z
  .object({
    name: SName,
    description: SDescription.optional(),
    diagram: SPath.optional(),
    steps: z
      .array(
        z.object({ from: SPath, to: SPath, description: z.string().max(500).optional() }).strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

/** A zone on the system landscape: a coloured group of systems (and people); a system may be in several zones. */
export const SyncZoneSchema = z
  .object({
    name: SName,
    description: SDescription.optional(),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    systems: z.array(SPath).max(1000),
  })
  .strict();

export const SyncSpecSchema = z
  .object({
    actors: z.array(SyncActorSchema).max(500).optional(),
    systems: z.array(SyncSystemSchema).max(500).optional(),
    connections: z.array(SyncConnectionSchema).max(2000).optional(),
    environments: z.array(SyncEnvironmentSchema).max(50).optional(),
    pipelines: z.array(SyncPipelineSchema).max(200).optional(),
    deployments: z.array(SyncDeploymentSchema).max(2000).optional(),
    hosts: z.array(SyncHostSchema).max(500).optional(),
    flows: z.array(SyncFlowSchema).max(200).optional(),
    zones: z.array(SyncZoneSchema).max(200).optional(),
  })
  .strict();
export type SyncSpec = z.infer<typeof SyncSpecSchema>;

export const SyncOptionsSchema = z
  .object({
    prune: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    /** Changes to leave out, as their plan summary lines (and with them what needs them). */
    skip: z.array(z.string().max(2000)).max(5000).optional(),
  })
  .strict();
export type SyncOptions = z.infer<typeof SyncOptionsSchema>;

/** A reference to an existing record (`id`) or one created earlier in the same plan (`key`). */
export type SyncRef = { id: string } | { key: string };

type ObjectPatch = Partial<
  Pick<ModelObject, 'description' | 'technologies' | 'tags' | 'links' | 'external' | 'source'>
>;

export type SyncOperation =
  | {
      op: 'createObject';
      key: string;
      type: ObjectType;
      name: string;
      parent: SyncRef | null;
      fields: ObjectPatch;
    }
  | { op: 'updateObject'; id: string; name: string; patch: ObjectPatch }
  | { op: 'deleteObject'; id: string; name: string }
  | {
      op: 'createConnection';
      /** Lets a flow in the same plan step along this connection. */
      key: string;
      from: SyncRef;
      to: SyncRef;
      label: string;
      fields: { description: string; technology: string; direction: ConnectionDirection };
    }
  | {
      op: 'updateConnection';
      id: string;
      label: string;
      patch: Partial<Pick<Connection, 'description' | 'technology' | 'direction'>>;
    }
  | { op: 'deleteConnection'; id: string; label: string }
  | {
      op: 'upsertFlow';
      id: string | null;
      name: string;
      /** The object whose diagram shows the flow; null: the context diagram. */
      diagram: SyncRef | null;
      description?: string;
      steps: { connection: SyncRef; description: string }[];
    }
  | {
      op: 'upsertZone';
      id: string | null;
      name: string;
      fields: { description?: string; color?: string; members?: SyncRef[] };
    }
  | { op: 'createEnvironment'; key: string; name: string; description: string }
  | { op: 'updateEnvironment'; id: string; name: string; patch: { description: string } }
  | {
      op: 'upsertPipeline';
      id: string | null;
      name: string;
      fields: {
        description?: string;
        repository?: string;
        branch?: string;
        provider?: string;
        deployProvider?: string;
        ships?: SyncRef[];
        stages?: { name: string; environment: SyncRef | null; manual: boolean }[];
      };
    }
  | {
      op: 'upsertDeployment';
      id: string | null;
      label: string;
      environment: SyncRef;
      object: SyncRef;
      fields: { url?: string; version?: string; notes?: string };
    }
  | {
      op: 'upsertHost';
      id: string | null;
      /** Lets later operations (nested hosts) refer to a host created in this plan. */
      key: string;
      name: string;
      fields: {
        description?: string;
        kind?: HostKind;
        technology?: string;
        provider?: string;
        location?: string;
        url?: string;
        environment?: SyncRef | null;
        parent?: SyncRef | null;
        runs?: SyncRef[];
      };
    };

export interface SyncPlan {
  operations: SyncOperation[];
  /** One human-readable line per operation (`+` create, `~` update, `-` delete). */
  summary: string[];
  /** Problems that do not stop the sync (e.g. an unknown connection end). */
  warnings: string[];
}

const norm = (s: string) => s.trim().toLowerCase();

const sameList = (a: readonly unknown[] | undefined, b: readonly unknown[]) =>
  JSON.stringify(a ?? []) === JSON.stringify(b);

function diffObject(
  current: ModelObject,
  wanted: {
    description?: string;
    technologies?: string[];
    tags?: string[];
    links?: { label: string; url: string }[];
    external?: boolean;
    source?: { repo: string; ref?: string; path?: string };
  },
): ObjectPatch {
  const patch: ObjectPatch = {};
  if (wanted.description !== undefined && wanted.description !== current.description)
    patch.description = wanted.description;
  if (wanted.technologies && !sameList(wanted.technologies, current.technologies))
    patch.technologies = wanted.technologies;
  if (wanted.tags && !sameList(wanted.tags, current.tags)) patch.tags = wanted.tags;
  if (
    wanted.links &&
    !sameList(
      wanted.links.map((l) => ({ label: l.label ?? '', url: l.url })),
      current.links,
    )
  )
    patch.links = wanted.links.map((l) => ({ label: l.label ?? '', url: l.url }));
  if (wanted.external !== undefined && wanted.external !== current.external)
    patch.external = wanted.external;
  if (wanted.source) {
    const next = normaliseSource(wanted.source);
    const cur = current.source ?? { repo: '', ref: '', path: '' };
    if (next.repo !== cur.repo || next.ref !== cur.ref || next.path !== cur.path)
      patch.source = next;
  }
  return patch;
}

const fieldNames = (p: object) => Object.keys(p).join(', ');

function normaliseSource(s: { repo: string; ref?: string; path?: string }) {
  return {
    repo: s.repo.trim(),
    ref: (s.ref ?? '').trim(),
    path: (s.path ?? '').trim().replace(/^\/+|\/+$/g, ''),
  };
}

/** Compute the operations that make `snapshot` match `spec`. Pure; throws ModelError on bad input. */
export function planSync(
  snapshot: LandscapeSnapshot,
  input: unknown,
  options: { prune?: boolean } = {},
): SyncPlan {
  const parsed = SyncSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 10)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ModelError('VALIDATION', `Invalid sync spec: ${issues.join('; ')}`, issues);
  }
  const spec = parsed.data;
  const ops: SyncOperation[] = [];
  const summary: string[] = [];
  const warnings: string[] = [];
  const index = indexById(snapshot.objects);

  // Virtual tree of objects after the plan: path -> ref (+ type), for resolving references.
  interface Node {
    ref: SyncRef;
    type: ObjectType;
    name: string;
    path: string;
    parentPath: string | null;
  }
  const nodes = new Map<string, Node>(); // normalised path -> node
  const pathOf = (o: ModelObject) =>
    [...ancestorsOf(o.id, index).reverse(), o].map((x) => x.name).join('/');
  for (const o of snapshot.objects) {
    const p = pathOf(o);
    const parent = o.parentId ? index.get(o.parentId) : null;
    if (!nodes.has(norm(p)))
      nodes.set(norm(p), {
        ref: { id: o.id },
        type: o.type,
        name: o.name,
        path: p,
        parentPath: parent ? pathOf(parent) : null,
      });
  }

  const childrenOf = (parentId: string | null) =>
    snapshot.objects.filter((o) => (o.parentId ?? null) === parentId);
  const findChild = (parentId: string | null, name: string, types: ObjectType[]) =>
    childrenOf(parentId).find((o) => norm(o.name) === norm(name) && types.includes(o.type));

  const touched = new Set<string>(); // ids of existing objects that the spec mentions

  const upsertObject = (
    type: ObjectType,
    wanted: {
      name: string;
      description?: string;
      technologies?: string[];
      tags?: string[];
      links?: { label: string; url: string }[];
      external?: boolean;
      source?: { repo: string; ref?: string; path?: string };
    },
    parent: { ref: SyncRef; path: string; existing: ModelObject | null } | null,
    sameKindTypes: ObjectType[],
  ): { ref: SyncRef; path: string; existing: ModelObject | null } => {
    const existing =
      parent && !parent.existing
        ? undefined
        : findChild(parent?.existing?.id ?? null, wanted.name, sameKindTypes);
    const ownName = existing?.name ?? wanted.name;
    const path = parent ? `${parent.path}/${ownName}` : ownName;
    if (existing) {
      touched.add(existing.id);
      const patch = diffObject(existing, wanted);
      if (existing.type !== type && sameKindTypes.includes(type))
        warnings.push(
          `${path} is a ${existing.type}; the spec says ${type} (kept ${existing.type})`,
        );
      if (Object.keys(patch).length) {
        ops.push({ op: 'updateObject', id: existing.id, name: path, patch });
        summary.push(`~ ${existing.type} ${path}: ${fieldNames(patch)}`);
      }
      return { ref: { id: existing.id }, path, existing };
    }
    const clash = nodes.get(norm(path));
    if (clash && 'key' in clash.ref) return { ref: clash.ref, path, existing: null }; // listed twice
    const key = `new:${norm(path)}`;
    const fields: ObjectPatch = {};
    if (wanted.description !== undefined) fields.description = wanted.description;
    if (wanted.technologies) fields.technologies = wanted.technologies;
    if (wanted.tags) fields.tags = wanted.tags;
    if (wanted.links)
      fields.links = wanted.links.map((l) => ({ label: l.label ?? '', url: l.url }));
    if (wanted.external !== undefined) fields.external = wanted.external;
    if (wanted.source) fields.source = normaliseSource(wanted.source);
    ops.push({
      op: 'createObject',
      key,
      type,
      name: wanted.name,
      parent: parent?.ref ?? null,
      fields,
    });
    summary.push(`+ ${type} ${path}`);
    nodes.set(norm(path), {
      ref: { key },
      type,
      name: wanted.name,
      path,
      parentPath: parent?.path ?? null,
    });
    return { ref: { key }, path, existing: null };
  };

  const pruneChildren = (parent: ModelObject | null, types: ObjectType[], keepIds: Set<string>) => {
    if (!options.prune || !parent) return;
    for (const c of childrenOf(parent.id)) {
      if (types.includes(c.type) && !keepIds.has(c.id)) {
        ops.push({ op: 'deleteObject', id: c.id, name: pathOf(c) });
        summary.push(`- ${c.type} ${pathOf(c)}`);
      }
    }
  };

  for (const a of spec.actors ?? []) upsertObject('actor', a, null, ['actor']);
  for (const sys of spec.systems ?? []) {
    const s = upsertObject('system', sys, null, ['system']);
    const keepApps = new Set<string>();
    for (const app of sys.apps ?? []) {
      const a = upsertObject(app.type ?? 'app', app, s, ['app', 'store']);
      if (a.existing) keepApps.add(a.existing.id);
      const keepComponents = new Set<string>();
      for (const comp of app.components ?? []) {
        if ((app.type ?? a.existing?.type) === 'store') {
          warnings.push(`${a.path}: stores cannot contain components (skipped ${comp.name})`);
          continue;
        }
        const c = upsertObject('component', comp, a, ['component']);
        if (c.existing) keepComponents.add(c.existing.id);
      }
      if (app.components) pruneChildren(a.existing, ['component'], keepComponents);
    }
    if (sys.apps) pruneChildren(s.existing, ['app', 'store'], keepApps);
  }

  /** Resolve "A/B/C" or a unique name to a node. */
  const resolve = (ref: string, what: string): Node | null => {
    const exact = nodes.get(norm(ref.replace(/\s*\/\s*/g, '/')));
    if (exact) return exact;
    const byName = [...nodes.values()].filter((n) => norm(n.name) === norm(ref));
    if (byName.length === 1) return byName[0]!;
    warnings.push(
      byName.length
        ? `${what}: "${ref}" is ambiguous (${byName.map((n) => n.path).join(', ')}); use a full path`
        : `${what}: "${ref}" not found in the model or the spec`,
    );
    return null;
  };
  const isAncestorPath = (a: string, b: string) => norm(b).startsWith(`${norm(a)}/`);

  // --- connections ---------------------------------------------------------
  const keepConnections = new Set<string>();
  const listedIds = new Set<string>();
  const refKey = (r: SyncRef) => ('id' in r ? `id:${r.id}` : `key:${r.key}`);
  /** "from→to" (by ref) → the connection, existing or created in this plan. */
  const connectionRefs = new Map<string, SyncRef>();
  for (const c of spec.connections ?? []) {
    const from = resolve(c.from, 'connection from');
    const to = resolve(c.to, 'connection to');
    if (!from || !to) continue;
    const label = `${from.path} → ${to.path}${c.description ? ` (${c.description})` : ''}`;
    if (
      from.path === to.path ||
      isAncestorPath(from.path, to.path) ||
      isAncestorPath(to.path, from.path)
    ) {
      warnings.push(`connection ${label}: an object cannot connect to itself or its parent/child`);
      continue;
    }
    if ('id' in from.ref) listedIds.add(from.ref.id);
    if ('id' in to.ref) listedIds.add(to.ref.id);
    // Same ends; prefer the one with the same description when there are several.
    const candidates =
      'id' in from.ref && 'id' in to.ref
        ? snapshot.connections.filter(
            (x) =>
              x.originId === (from.ref as { id: string }).id &&
              x.targetId === (to.ref as { id: string }).id &&
              !keepConnections.has(x.id),
          )
        : [];
    const existing =
      candidates.find(
        (x) => c.description !== undefined && norm(x.description) === norm(c.description),
      ) ?? candidates[0];
    if (existing) {
      keepConnections.add(existing.id);
      connectionRefs.set(`${refKey(from.ref)}→${refKey(to.ref)}`, { id: existing.id });
      const patch: Partial<Pick<Connection, 'description' | 'technology' | 'direction'>> = {};
      if (c.description !== undefined && c.description !== existing.description)
        patch.description = c.description;
      if (c.technology !== undefined && c.technology !== existing.technology)
        patch.technology = c.technology;
      if (c.direction !== undefined && c.direction !== existing.direction)
        patch.direction = c.direction;
      if (Object.keys(patch).length) {
        ops.push({ op: 'updateConnection', id: existing.id, label, patch });
        summary.push(`~ connection ${label}: ${fieldNames(patch)}`);
      }
      continue;
    }
    const key = `connection:${ops.length}`;
    connectionRefs.set(`${refKey(from.ref)}→${refKey(to.ref)}`, { key });
    ops.push({
      op: 'createConnection',
      key,
      from: from.ref,
      to: to.ref,
      label,
      fields: {
        description: c.description ?? '',
        technology: c.technology ?? '',
        direction: c.direction ?? 'outgoing',
      },
    });
    summary.push(`+ connection ${label}`);
  }
  if (options.prune && spec.connections) {
    const deletedObjects = new Set(
      ops.filter((o) => o.op === 'deleteObject').map((o) => (o as { id: string }).id),
    );
    for (const x of snapshot.connections) {
      if (keepConnections.has(x.id)) continue;
      if (deletedObjects.has(x.originId) || deletedObjects.has(x.targetId)) continue;
      if (listedIds.has(x.originId) && listedIds.has(x.targetId)) {
        const label = `${pathOf(index.get(x.originId)!)} → ${pathOf(index.get(x.targetId)!)}`;
        ops.push({ op: 'deleteConnection', id: x.id, label });
        summary.push(`- connection ${label}`);
      }
    }
  }

  // --- environments ----------------------------------------------------------
  const envRefs = new Map<string, SyncRef>();
  for (const e of snapshot.environments) envRefs.set(norm(e.name), { id: e.id });
  for (const e of spec.environments ?? []) {
    const existing = snapshot.environments.find((x) => norm(x.name) === norm(e.name));
    if (existing) {
      if (e.description !== undefined && e.description !== existing.description) {
        ops.push({
          op: 'updateEnvironment',
          id: existing.id,
          name: existing.name,
          patch: { description: e.description },
        });
        summary.push(`~ environment ${existing.name}: description`);
      }
      continue;
    }
    if (envRefs.has(norm(e.name))) continue;
    const key = `env:${norm(e.name)}`;
    ops.push({ op: 'createEnvironment', key, name: e.name, description: e.description ?? '' });
    summary.push(`+ environment ${e.name}`);
    envRefs.set(norm(e.name), { key });
  }
  const resolveEnv = (name: string, what: string): SyncRef | null => {
    const r = envRefs.get(norm(name));
    if (!r) warnings.push(`${what}: environment "${name}" not found (add it under "environments")`);
    return r ?? null;
  };

  // --- pipelines -------------------------------------------------------------
  for (const p of spec.pipelines ?? []) {
    const existing = snapshot.pipelines.find((x) => norm(x.name) === norm(p.name));
    const fields: Extract<SyncOperation, { op: 'upsertPipeline' }>['fields'] = {};
    const changed: string[] = [];
    for (const k of [
      'description',
      'repository',
      'branch',
      'provider',
      'deployProvider',
    ] as const) {
      if (p[k] !== undefined && (!existing || p[k] !== existing[k])) {
        fields[k] = p[k];
        changed.push(k);
      }
    }
    if (p.ships) {
      const refs = p.ships
        .map((s) => resolve(s, `pipeline ${p.name}`))
        .filter((n): n is Node => !!n)
        .map((n) => n.ref);
      const sameShips =
        existing &&
        refs.every((r) => 'id' in r) &&
        sameList([...existing.objectIds].sort(), refs.map((r) => (r as { id: string }).id).sort());
      if (!sameShips) {
        fields.ships = refs;
        changed.push('ships');
      }
    }
    if (p.stages) {
      const stages = p.stages.map((st) => ({
        name: st.name,
        environment: st.environment ? resolveEnv(st.environment, `pipeline ${p.name}`) : null,
        manual: st.manual ?? false,
      }));
      const sameStages =
        existing &&
        existing.stages.length === stages.length &&
        stages.every((st, i) => {
          const cur = existing.stages[i]!;
          const envId = st.environment && 'id' in st.environment ? st.environment.id : null;
          return (
            cur.name === st.name &&
            cur.manual === st.manual &&
            (cur.environmentId ?? null) === envId &&
            (st.environment === null || 'id' in st.environment)
          );
        });
      if (!sameStages) {
        fields.stages = stages;
        changed.push('stages');
      }
    }
    if (!existing) {
      ops.push({ op: 'upsertPipeline', id: null, name: p.name, fields });
      summary.push(`+ pipeline ${p.name}`);
    } else if (changed.length) {
      ops.push({ op: 'upsertPipeline', id: existing.id, name: existing.name, fields });
      summary.push(`~ pipeline ${existing.name}: ${changed.join(', ')}`);
    }
  }

  // --- deployments -----------------------------------------------------------
  for (const d of spec.deployments ?? []) {
    const env = resolveEnv(d.environment, `deployment of ${d.object}`);
    const obj = resolve(d.object, `deployment in ${d.environment}`);
    if (!env || !obj) continue;
    const label = `${obj.path} in ${d.environment}`;
    const existing =
      'id' in env && 'id' in obj.ref
        ? snapshot.deployments.find(
            (x) =>
              x.environmentId === (env as { id: string }).id &&
              x.objectId === (obj.ref as { id: string }).id,
          )
        : undefined;
    const fields: { url?: string; version?: string; notes?: string } = {};
    for (const k of ['url', 'version', 'notes'] as const) {
      if (d[k] !== undefined && (!existing || d[k] !== existing[k])) fields[k] = d[k];
    }
    if (existing && !Object.keys(fields).length) continue;
    ops.push({
      op: 'upsertDeployment',
      id: existing?.id ?? null,
      label,
      environment: env,
      object: obj.ref,
      fields,
    });
    summary.push(
      `${existing ? '~' : '+'} deployment ${label}${existing ? `: ${fieldNames(fields)}` : ''}`,
    );
  }

  // --- hosts (infrastructure) -------------------------------------------------
  const hostRefs = new Map<string, SyncRef>();
  for (const h of snapshot.hosts) hostRefs.set(norm(h.name), { id: h.id });
  // Parents before children, so a nested host can refer to one created in this plan.
  const specHosts = [...(spec.hosts ?? [])];
  const ordered: typeof specHosts = [];
  const pending = new Set(specHosts.map((h) => norm(h.name)));
  for (let guard = 0; specHosts.length && guard < 1000; guard++) {
    const i = specHosts.findIndex(
      (h) => !h.parent || !pending.has(norm(h.parent)) || norm(h.parent) === norm(h.name),
    );
    const next = specHosts.splice(i < 0 ? 0 : i, 1)[0]!;
    pending.delete(norm(next.name));
    ordered.push(next);
  }
  for (const h of ordered) {
    const existing = snapshot.hosts.find((x) => norm(x.name) === norm(h.name));
    const fields: Extract<SyncOperation, { op: 'upsertHost' }>['fields'] = {};
    const changed: string[] = [];
    for (const k of ['description', 'kind', 'technology', 'provider', 'location', 'url'] as const) {
      if (h[k] !== undefined && (!existing || h[k] !== existing[k])) {
        (fields as Record<string, unknown>)[k] = h[k];
        changed.push(k);
      }
    }
    if (h.environment !== undefined) {
      const env = resolveEnv(h.environment, `host ${h.name}`);
      if (env && !(existing && 'id' in env && existing.environmentId === env.id)) {
        fields.environment = env;
        changed.push('environment');
      }
    }
    if (h.parent !== undefined) {
      const parent = hostRefs.get(norm(h.parent));
      if (!parent || norm(h.parent) === norm(h.name))
        warnings.push(
          `host ${h.name}: parent host "${h.parent}" not found (list it under "hosts")`,
        );
      else if (!(existing && 'id' in parent && existing.parentId === parent.id)) {
        if (
          'id' in parent &&
          existing &&
          hostSubtree(existing.id, snapshot.hosts).some((x) => x.id === parent.id)
        )
          warnings.push(
            `host ${h.name}: cannot be placed inside its own nested host "${h.parent}"`,
          );
        else {
          fields.parent = parent;
          changed.push('parent');
        }
      }
    }
    if (h.runs) {
      const refs = h.runs
        .map((p) => resolve(p, `host ${h.name}`))
        .filter((n): n is Node => !!n)
        .map((n) => n.ref);
      const same =
        existing &&
        refs.every((r) => 'id' in r) &&
        sameList([...existing.objectIds].sort(), refs.map((r) => (r as { id: string }).id).sort());
      if (!same) {
        fields.runs = refs;
        changed.push('runs');
      }
    }
    const key = `host:${norm(h.name)}`;
    if (!existing) {
      ops.push({ op: 'upsertHost', id: null, key, name: h.name, fields });
      summary.push(`+ host ${h.name}`);
      hostRefs.set(norm(h.name), { key });
    } else if (changed.length) {
      ops.push({ op: 'upsertHost', id: existing.id, key, name: existing.name, fields });
      summary.push(`~ host ${existing.name}: ${changed.join(', ')}`);
    }
  }

  // Validate parent rules for new objects (cannot fail for well-formed specs, but be explicit).
  for (const op of ops) {
    if (op.op !== 'createObject' || !op.parent || !('id' in op.parent)) continue;
    const parent = index.get(op.parent.id);
    if (!isValidParent(op.type, parent)) {
      throw new ModelError('INVALID_PARENT', `${op.name} cannot be placed inside ${parent?.name}`);
    }
  }

  // --- flows -----------------------------------------------------------------
  for (const f of spec.flows ?? []) {
    const what = `flow ${f.name}`;
    const scope = f.diagram ? resolve(f.diagram, what) : null;
    if (f.diagram && !scope) continue;
    const steps: { connection: SyncRef; description: string }[] = [];
    for (const st of f.steps) {
      const from = resolve(st.from, what);
      const to = resolve(st.to, what);
      if (!from || !to) continue;
      let connection = connectionRefs.get(`${refKey(from.ref)}→${refKey(to.ref)}`);
      if (!connection && 'id' in from.ref && 'id' in to.ref) {
        const fromId = from.ref.id;
        const toId = to.ref.id;
        const c = snapshot.connections.find((x) => x.originId === fromId && x.targetId === toId);
        if (c) connection = { id: c.id };
      }
      if (!connection) {
        warnings.push(`${what}: no connection ${from.path} → ${to.path}; that step is left out`);
        continue;
      }
      steps.push({ connection, description: st.description ?? '' });
    }
    if (!steps.length) continue;
    const existing = snapshot.flows.find((x) => norm(x.name) === norm(f.name));
    if (
      existing &&
      existing.steps.length === steps.length &&
      steps.every((st, i) => {
        const cur = existing.steps[i]!;
        return (
          'id' in st.connection &&
          st.connection.id === cur.connectionId &&
          st.description === cur.description
        );
      })
    )
      continue;
    ops.push({
      op: 'upsertFlow',
      id: existing?.id ?? null,
      name: existing?.name ?? f.name,
      diagram: scope?.ref ?? null,
      ...(f.description !== undefined ? { description: f.description } : {}),
      steps,
    });
    summary.push(
      `${existing ? '~' : '+'} flow ${f.name} (${steps.length} step${steps.length === 1 ? '' : 's'})`,
    );
  }

  // --- zones -----------------------------------------------------------------
  for (const zn of spec.zones ?? []) {
    const what = `zone ${zn.name}`;
    const existing = snapshot.zones.find((x) => norm(x.name) === norm(zn.name));
    const fields: Extract<SyncOperation, { op: 'upsertZone' }>['fields'] = {};
    const changed: string[] = [];
    if (zn.description !== undefined && (!existing || existing.description !== zn.description)) {
      fields.description = zn.description;
      changed.push('description');
    }
    const color = zn.color?.toLowerCase();
    if (color !== undefined && (!existing || existing.color !== color)) {
      fields.color = color;
      changed.push('color');
    }
    const members = zn.systems
      .map((p) => resolve(p, what))
      .filter((n): n is Node => {
        if (!n) return false;
        if (n.type === 'system' || n.type === 'actor') return true;
        warnings.push(`${what}: ${n.path} is not a system or person; it is left out`);
        return false;
      })
      .map((n) => n.ref);
    const same =
      existing &&
      members.every((r) => 'id' in r) &&
      sameList([...existing.objectIds].sort(), members.map((r) => (r as { id: string }).id).sort());
    if (!same) {
      fields.members = members;
      changed.push('systems');
    }
    if (!existing) {
      ops.push({ op: 'upsertZone', id: null, name: zn.name, fields });
      summary.push(
        `+ zone ${zn.name} (${members.length} system${members.length === 1 ? '' : 's'})`,
      );
    } else if (changed.length) {
      ops.push({ op: 'upsertZone', id: existing.id, name: existing.name, fields });
      summary.push(`~ zone ${existing.name}: ${changed.join(', ')}`);
    }
  }

  return { operations: ops, summary, warnings };
}

/** A compact, AI-friendly description of the sync format (used by prompts and MCP). */
export const SYNC_SPEC_EXAMPLE: SyncSpec = {
  actors: [{ name: 'Customer', description: 'Buys products online' }],
  systems: [
    {
      name: 'Webshop',
      description: 'Online shop',
      apps: [
        {
          name: 'API',
          technologies: ['Node.js', 'Fastify'],
          components: [{ name: 'Order Service', description: 'Validates and stores orders' }],
        },
        { name: 'Order DB', type: 'store', technologies: ['PostgreSQL'] },
      ],
    },
    { name: 'Payment Provider', external: true, technologies: ['REST'] },
  ],
  connections: [
    { from: 'Customer', to: 'Webshop/API', description: 'Places orders', technology: 'HTTPS' },
    { from: 'Webshop/API/Order Service', to: 'Webshop/Order DB', technology: 'SQL' },
    {
      from: 'Webshop/API',
      to: 'Payment Provider',
      description: 'Charges cards',
      technology: 'HTTPS',
    },
  ],
  environments: [{ name: 'Staging' }, { name: 'Production' }],
  pipelines: [
    {
      name: 'API CI/CD',
      repository: 'https://github.com/acme/webshop-api',
      provider: 'GitHub Actions',
      deployProvider: 'Argo CD',
      branch: 'main',
      ships: ['Webshop/API'],
      stages: [
        { name: 'Build & test' },
        { name: 'Deploy staging', environment: 'Staging' },
        { name: 'Release', environment: 'Production', manual: true },
      ],
    },
  ],
  deployments: [
    { environment: 'Production', object: 'Webshop/API', url: 'https://api.example.com' },
    { environment: 'Staging', object: 'Payment Provider', url: 'https://sandbox.pay.example' },
  ],
  hosts: [
    {
      name: 'Production cluster',
      kind: 'cluster',
      technology: 'Kubernetes',
      provider: 'Azure',
      location: 'West Europe',
      environment: 'Production',
      runs: ['Webshop/API'],
    },
    { name: 'Office NAS', kind: 'nas', provider: 'On-premises', environment: 'Staging' },
    {
      name: 'NAS Docker',
      kind: 'container-runtime',
      technology: 'Docker Compose',
      parent: 'Office NAS',
      runs: ['Webshop/API', 'Webshop/Order DB'],
    },
  ],
};

/**
 * The current landscape expressed as a sync spec: the same format an agent writes back, so it can
 * read the model, edit the JSON and sync it. Paths are used for every reference.
 */
export function toSyncSpec(s: LandscapeSnapshot): SyncSpec {
  const index = indexById(s.objects);
  const pathOf = (o: ModelObject) =>
    [...ancestorsOf(o.id, index).reverse(), o].map((x) => x.name).join('/');
  const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
  const children = (id: string) => s.objects.filter((o) => o.parentId === id).sort(byName);
  const base = (o: ModelObject) => ({
    name: o.name,
    ...(o.description ? { description: o.description } : {}),
    ...(o.technologies.length ? { technologies: o.technologies } : {}),
    ...(o.tags.length ? { tags: o.tags } : {}),
    ...(o.links.length ? { links: o.links } : {}),
    ...(o.source?.repo
      ? {
          source: {
            repo: o.source.repo,
            ...(o.source.ref ? { ref: o.source.ref } : {}),
            ...(o.source.path ? { path: o.source.path } : {}),
          },
        }
      : {}),
  });
  const envName = new Map(s.environments.map((e) => [e.id, e.name]));
  const spec: SyncSpec = {
    actors: s.objects
      .filter((o) => o.type === 'actor')
      .sort(byName)
      .map(base),
    systems: s.objects
      .filter((o) => o.type === 'system')
      .sort(byName)
      .map((sys) => ({
        ...base(sys),
        ...(sys.external ? { external: true } : {}),
        apps: children(sys.id)
          .filter((a) => a.type === 'app' || a.type === 'store')
          .map((a) => ({
            ...base(a),
            ...(a.type === 'store' ? { type: 'store' as const } : {}),
            ...(a.type === 'app' ? { components: children(a.id).map(base) } : {}),
          })),
      })),
    connections: s.connections
      .filter((c) => index.has(c.originId) && index.has(c.targetId))
      .map((c) => ({
        from: pathOf(index.get(c.originId)!),
        to: pathOf(index.get(c.targetId)!),
        ...(c.description ? { description: c.description } : {}),
        ...(c.technology ? { technology: c.technology } : {}),
        ...(c.direction !== 'outgoing' ? { direction: c.direction } : {}),
      }))
      .sort((a, b) => `${a.from}>${a.to}`.localeCompare(`${b.from}>${b.to}`)),
    environments: [...s.environments]
      .sort((a, b) => a.position - b.position)
      .map((e) => ({ name: e.name, ...(e.description ? { description: e.description } : {}) })),
    pipelines: [...s.pipelines].sort(byName).map((p) => ({
      name: p.name,
      ...(p.description ? { description: p.description } : {}),
      ...(p.repository ? { repository: p.repository } : {}),
      ...(p.branch ? { branch: p.branch } : {}),
      ...(p.provider ? { provider: p.provider } : {}),
      ...(p.deployProvider ? { deployProvider: p.deployProvider } : {}),
      ships: p.objectIds.filter((id) => index.has(id)).map((id) => pathOf(index.get(id)!)),
      stages: p.stages.map((st) => ({
        name: st.name,
        ...(st.environmentId && envName.has(st.environmentId)
          ? { environment: envName.get(st.environmentId)! }
          : {}),
        ...(st.manual ? { manual: true } : {}),
      })),
    })),
    deployments: s.deployments
      .filter((d) => index.has(d.objectId) && envName.has(d.environmentId))
      .map((d) => ({
        environment: envName.get(d.environmentId)!,
        object: pathOf(index.get(d.objectId)!),
        ...(d.url ? { url: d.url } : {}),
        ...(d.version ? { version: d.version } : {}),
        ...(d.notes ? { notes: d.notes } : {}),
      })),
    hosts: (() => {
      const hostName = new Map(s.hosts.map((h) => [h.id, h.name]));
      const depth = (h: (typeof s.hosts)[number]) => {
        let d = 0;
        for (let p = h.parentId; p && d < 50; p = s.hosts.find((x) => x.id === p)?.parentId ?? null)
          d++;
        return d;
      };
      return [...s.hosts]
        .sort(
          (a, b) => depth(a) - depth(b) || a.position - b.position || a.name.localeCompare(b.name),
        )
        .map((h) => ({
          name: h.name,
          ...(h.description ? { description: h.description } : {}),
          kind: h.kind,
          ...(h.technology ? { technology: h.technology } : {}),
          ...(h.provider ? { provider: h.provider } : {}),
          ...(h.location ? { location: h.location } : {}),
          ...(h.url ? { url: h.url } : {}),
          ...(h.environmentId && envName.has(h.environmentId)
            ? { environment: envName.get(h.environmentId)! }
            : {}),
          ...(h.parentId && hostName.has(h.parentId) ? { parent: hostName.get(h.parentId)! } : {}),
          runs: h.objectIds.filter((id) => index.has(id)).map((id) => pathOf(index.get(id)!)),
        }));
    })(),
    zones: [...s.zones].sort(byName).map((z) => ({
      name: z.name,
      ...(z.description ? { description: z.description } : {}),
      color: z.color,
      systems: z.objectIds.filter((id) => index.has(id)).map((id) => pathOf(index.get(id)!)),
    })),
  };
  return spec;
}

/**
 * The plan without the changes whose summary lines are in `skip`, and without what needs one of them: the
 * components of an app that is not created, a connection to it, a flow along such a connection. Lists of
 * references (a zone's members, what a pipeline ships or a host runs) only lose the missing ones. `dropped` holds
 * the indexes of every operation left out, asked for or not.
 */
export function withoutOperations(
  plan: SyncPlan,
  skip: ReadonlySet<string>,
): { plan: SyncPlan; dropped: Set<number> } {
  const dropped = new Set<number>();
  if (!skip.size) return { plan, dropped };
  const gone = new Set<string>();
  const missing = (r: SyncRef | null | undefined) => !!r && 'key' in r && gone.has(r.key);
  const keep = (rs: SyncRef[] | undefined) => rs?.filter((r) => !missing(r));
  const ops: SyncOperation[] = [];
  const summary: string[] = [];
  plan.operations.forEach((op, i) => {
    let out: SyncOperation | null = op;
    if (skip.has(plan.summary[i] ?? '')) out = null;
    else
      switch (op.op) {
        case 'createObject':
          if (missing(op.parent)) out = null;
          break;
        case 'createConnection':
          if (missing(op.from) || missing(op.to)) out = null;
          break;
        case 'upsertFlow':
          if (missing(op.diagram) || op.steps.some((x) => missing(x.connection))) out = null;
          break;
        case 'upsertDeployment':
          if (missing(op.environment) || missing(op.object)) out = null;
          break;
        case 'upsertZone':
          if (op.fields.members)
            out = { ...op, fields: { ...op.fields, members: keep(op.fields.members) } };
          break;
        case 'upsertPipeline':
          out = {
            ...op,
            fields: {
              ...op.fields,
              ...(op.fields.ships && { ships: keep(op.fields.ships) }),
              ...(op.fields.stages && {
                stages: op.fields.stages.map((st) =>
                  missing(st.environment) ? { ...st, environment: null } : st,
                ),
              }),
            },
          };
          break;
        case 'upsertHost':
          out = {
            ...op,
            fields: {
              ...op.fields,
              ...(missing(op.fields.environment) && { environment: null }),
              ...(missing(op.fields.parent) && { parent: null }),
              ...(op.fields.runs && { runs: keep(op.fields.runs) }),
            },
          };
          break;
      }
    if (out) {
      ops.push(out);
      summary.push(plan.summary[i]!);
    } else {
      dropped.add(i);
      if ('key' in op && typeof op.key === 'string') gone.add(op.key);
    }
  });
  return { plan: { ...plan, operations: ops, summary }, dropped };
}
