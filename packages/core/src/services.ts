import {
  assertValidConnection,
  assertValidParent,
  childDiagramLevel,
  ConnectionSchema,
  CreateConnectionInputSchema,
  CreateFlowInputSchema,
  CreateLandscapeInputSchema,
  CreateObjectInputSchema,
  CreatePlacementInputSchema,
  DEFAULT_NODE_SIZE,
  defaultParentForNewObject,
  descendantsOf,
  DiagramConnectionSchema,
  DiagramObjectSchema,
  DiagramSchema,
  FlowSchema,
  indexById,
  integrityProblems,
  ModelError,
  ModelObjectSchema,
  MovePlacementsInputSchema,
  nowIso,
  parseExportDocument,
  placementProblem,
  planConnectionDeletion,
  planObjectDeletion,
  remapSnapshot,
  SetConnectionVisibilityInputSchema,
  toExportDocument,
  UpdateConnectionInputSchema,
  UpdateDiagramInputSchema,
  UpdateFlowInputSchema,
  UpdateLandscapeInputSchema,
  UpdateObjectInputSchema,
  uuidv7,
  computeDeliveryView,
  CreateDeploymentInputSchema,
  CreateEnvironmentInputSchema,
  CreatePipelineInputSchema,
  DeploymentSchema,
  EnvironmentSchema,
  PipelineSchema,
  planEnvironmentDeletion,
  UpdateDeploymentInputSchema,
  UpdateEnvironmentInputSchema,
  UpdatePipelineInputSchema,
  type DeliveryView,
  type Deployment,
  type Environment,
  type Pipeline,
  type PipelineStageInput,
  planSync,
  toSyncSpec,
  type SyncSpec,
  SyncOptionsSchema,
  type SyncPlan,
  type SyncRef,
  computeImpact,
  computeResilience,
  CreateHostInputSchema,
  hostSubtree,
  HostSchema,
  ImpactModeSchema,
  ImpactTargetSchema,
  planHostDeletion,
  UpdateHostInputSchema,
  type Host,
  type ImpactResult,
  type ResilienceReport,
  type Connection,
  type DeletionPlan,
  type Diagram,
  type DiagramConnection,
  type DiagramObject,
  type ExportDocument,
  type Flow,
  type Landscape,
  type LandscapeSnapshot,
  type ModelObject,
  buildDemoWorkspace,
  catalogOf,
  CreateLandscapeLinkInputSchema,
  LandscapeLinkSchema,
  UpdateLandscapeLinkInputSchema,
  type CatalogLandscape,
  type LandscapeLink,
} from '@archlens/model';
import type { EntityMap, EntityName, Repository, RepositoryTx } from '@archlens/storage';
import { z, type ZodType, type ZodTypeDef } from 'zod';
import { emptyChanges, type ChangeSet, type MutationResult } from './changes';

/** Validate untrusted input with a shared Zod schema, throwing a ModelError on failure. */
export function validate<T>(schema: ZodType<T, ZodTypeDef, unknown>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) {
    const issues = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const msg = issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
    throw new ModelError('VALIDATION', `Invalid input: ${msg}`, issues);
  }
  return r.data;
}

const notFound = (what: string, id: string) =>
  new ModelError('NOT_FOUND', `${what} ${id} not found`);

export type RestoreRecords = Partial<Omit<LandscapeSnapshot, 'landscape'>>;

const RestoreRecordsSchema = z
  .object({
    objects: z.array(ModelObjectSchema),
    connections: z.array(ConnectionSchema),
    diagrams: z.array(DiagramSchema),
    diagramObjects: z.array(DiagramObjectSchema),
    diagramConnections: z.array(DiagramConnectionSchema),
    flows: z.array(FlowSchema),
    environments: z.array(EnvironmentSchema),
    pipelines: z.array(PipelineSchema),
    deployments: z.array(DeploymentSchema),
    hosts: z.array(HostSchema),
    links: z.array(LandscapeLinkSchema),
  })
  .partial();

/** Collects writes during a mutation so they can be returned as a ChangeSet. */
class Ctx {
  readonly changes: ChangeSet = emptyChanges();
  /** Landscapes this mutation touched (who must hear about it, see ServiceOptions.onChange). */
  readonly landscapeIds = new Set<string>();
  private cached?: LandscapeSnapshot;
  constructor(readonly tx: RepositoryTx) {}

  async snapshot(landscapeId: string): Promise<LandscapeSnapshot> {
    this.landscapeIds.add(landscapeId);
    if (!this.cached) this.cached = await loadSnapshot(this.tx, landscapeId);
    return this.cached;
  }

  /** Forget the cached snapshot (after writes that later steps must see). */
  invalidate() {
    this.cached = undefined;
  }

  private record<K extends EntityName>(name: K, rows: EntityMap[K][]) {
    const list = (this.changes.upsert[name] ??= []) as EntityMap[K][];
    for (const r of rows) {
      const owner =
        (r as { landscapeId?: string }).landscapeId ?? (name === 'landscapes' ? r.id : '');
      if (owner) this.landscapeIds.add(owner);
      const i = list.findIndex((x) => x.id === r.id);
      if (i >= 0) list[i] = r;
      else list.push(r);
    }
  }

  async insert<K extends EntityName>(name: K, rows: EntityMap[K][]) {
    if (!rows.length) return;
    await (this.tx[name] as unknown as { insert(r: EntityMap[K][]): Promise<void> }).insert(rows);
    this.record(name, rows);
  }

  async update<K extends EntityName>(name: K, row: EntityMap[K]) {
    const ok = await (
      this.tx[name] as unknown as { update(r: EntityMap[K]): Promise<boolean> }
    ).update(row);
    if (!ok) throw notFound(name, row.id);
    this.record(name, [row]);
  }

  async remove(name: EntityName, ids: string[]) {
    if (!ids.length) return;
    await this.tx[name].delete(ids);
    (this.changes.remove[name] ??= []).push(...ids);
    if (name === 'landscapes') for (const id of ids) this.landscapeIds.add(id);
  }

  /** Apply a deletion plan in reference order (safe to re-run if interrupted). */
  async applyPlan(plan: DeletionPlan) {
    await this.remove('landscapeLinks', plan.linkIds);
    await this.remove('deployments', plan.deploymentIds);
    for (const h of plan.hostUpdates) await this.update('hosts', { ...h, updatedAt: nowIso() });
    // Nested hosts first, so a parent is never removed while a child still points at it.
    await this.remove('hosts', [...plan.hostIds].reverse());
    for (const p of plan.pipelineUpdates)
      await this.update('pipelines', { ...p, updatedAt: nowIso() });
    await this.remove('flows', plan.flowIds);
    for (const f of plan.flowUpdates) await this.update('flows', { ...f, updatedAt: nowIso() });
    await this.remove('diagramConnections', plan.diagramConnectionIds);
    await this.remove('diagramObjects', plan.diagramObjectIds);
    await this.remove('connections', plan.connectionIds);
    await this.remove('diagrams', plan.diagramIds);
    await this.remove('objects', plan.objectIds);
    await this.remove('environments', plan.environmentIds);
  }
}

export async function loadSnapshot(
  tx: RepositoryTx,
  landscapeId: string,
): Promise<LandscapeSnapshot> {
  const landscape = await tx.landscapes.get(landscapeId);
  if (!landscape) throw notFound('Landscape', landscapeId);
  const [
    objects,
    connections,
    diagrams,
    diagramObjects,
    diagramConnections,
    flows,
    environments,
    pipelines,
    deployments,
    hosts,
    links,
  ] = await Promise.all([
    tx.objects.list(landscapeId),
    tx.connections.list(landscapeId),
    tx.diagrams.list(landscapeId),
    tx.diagramObjects.list(landscapeId),
    tx.diagramConnections.list(landscapeId),
    tx.flows.list(landscapeId),
    tx.environments.list(landscapeId),
    tx.pipelines.list(landscapeId),
    tx.deployments.list(landscapeId),
    tx.hosts.list(landscapeId),
    tx.landscapeLinks.list(landscapeId),
  ]);
  return {
    landscape,
    objects,
    connections,
    diagrams,
    diagramObjects,
    diagramConnections,
    flows,
    environments,
    pipelines,
    deployments,
    hosts,
    links,
  };
}

/** Parents before children, so inserts never reference a host that is not there yet. */
function hostsParentFirst(hosts: Host[]): Host[] {
  const ids = new Set(hosts.map((h) => h.id));
  const out: Host[] = [];
  const done = new Set<string>();
  const visit = (h: Host, depth: number) => {
    if (done.has(h.id) || depth > 100) return;
    const parent =
      h.parentId && ids.has(h.parentId) ? hosts.find((x) => x.id === h.parentId) : null;
    if (parent) visit(parent, depth + 1);
    done.add(h.id);
    out.push(h);
  };
  for (const h of hosts) visit(h, 0);
  return out;
}

/** Insert a full snapshot (already consistent) in dependency order. */
async function insertSnapshot(ctx: Ctx, s: LandscapeSnapshot) {
  await ctx.insert('landscapes', [s.landscape]);
  await ctx.insert('objects', s.objects);
  await ctx.insert('diagrams', s.diagrams);
  await ctx.insert('connections', s.connections);
  await ctx.insert('diagramObjects', s.diagramObjects);
  await ctx.insert('diagramConnections', s.diagramConnections);
  await ctx.insert('flows', s.flows);
  await ctx.insert('environments', s.environments);
  await ctx.insert('pipelines', s.pipelines);
  await ctx.insert('deployments', s.deployments);
  await ctx.insert('hosts', hostsParentFirst(s.hosts));
  await ctx.insert('landscapeLinks', s.links);
}

function newChildDiagram(o: ModelObject): Diagram | null {
  const level = childDiagramLevel(o.type);
  if (!level) return null;
  return {
    id: uuidv7(),
    landscapeId: o.landscapeId,
    level,
    scopeObjectId: o.id,
    name: o.name,
    createdAt: o.createdAt,
    updatedAt: o.createdAt,
  };
}

const AUTO_GAP = 80;
const AUTO_PER_ROW = 4;

/** Place a newly created object on a diagram below what is already there. */
function autoPlacement(
  s: LandscapeSnapshot,
  added: DiagramObject[],
  diagram: Diagram,
  object: ModelObject,
): DiagramObject {
  const size = DEFAULT_NODE_SIZE[object.type];
  const existing = s.diagramObjects.filter((p) => p.diagramId === diagram.id);
  const fresh = added.filter((p) => p.diagramId === diagram.id);
  const left = existing.length ? Math.min(...existing.map((p) => p.x)) : 0;
  const top = existing.length ? Math.max(...existing.map((p) => p.y + p.h)) + 140 : 0;
  const col = fresh.length % AUTO_PER_ROW;
  const row = Math.floor(fresh.length / AUTO_PER_ROW);
  return {
    id: uuidv7(),
    landscapeId: object.landscapeId,
    diagramId: diagram.id,
    objectId: object.id,
    x: left + col * (size.w + AUTO_GAP),
    y: top + row * (size.h + AUTO_GAP),
    w: size.w,
    h: size.h,
  };
}

async function applySyncPlan(ctx: Ctx, landscapeId: string, plan: SyncPlan) {
  const keys = new Map<string, string>();
  const idOf = (ref: SyncRef) => {
    const id = 'id' in ref ? ref.id : keys.get(ref.key);
    if (!id) throw new ModelError('VALIDATION', `Sync reference ${JSON.stringify(ref)} unresolved`);
    return id;
  };
  const now = nowIso();
  const base = await ctx.snapshot(landscapeId);
  const diagrams = [...base.diagrams];
  const placed: DiagramObject[] = [];
  const objects = indexById(base.objects);
  let hostCount = base.hosts.reduce((m, h) => Math.max(m, h.position + 1), 0);

  for (const op of plan.operations) {
    switch (op.op) {
      case 'createObject': {
        const parentId = op.parent ? idOf(op.parent) : null;
        const parent = parentId ? objects.get(parentId) : null;
        assertValidParent(op.type, parent);
        const object: ModelObject = {
          id: uuidv7(),
          landscapeId,
          type: op.type,
          name: op.name,
          description: op.fields.description ?? '',
          technologies: op.fields.technologies ?? [],
          parentId,
          external: op.fields.external ?? false,
          links: op.fields.links ?? [],
          tags: op.fields.tags ?? [],
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('objects', [object]);
        objects.set(object.id, object);
        keys.set(op.key, object.id);
        const child = newChildDiagram(object);
        if (child) {
          await ctx.insert('diagrams', [child]);
          diagrams.push(child);
        }
        const host = diagrams.find((d) =>
          parentId ? d.scopeObjectId === parentId : d.level === 'context',
        );
        if (host) {
          const placement = autoPlacement(base, placed, host, object);
          await ctx.insert('diagramObjects', [placement]);
          placed.push(placement);
        }
        break;
      }
      case 'updateObject': {
        const current = objects.get(op.id);
        if (!current) throw notFound('Object', op.id);
        const next = { ...current, ...op.patch, updatedAt: now };
        await ctx.update('objects', next);
        objects.set(next.id, next);
        break;
      }
      case 'deleteObject': {
        ctx.invalidate();
        const plan = planObjectDeletion(await ctx.snapshot(landscapeId), op.id);
        await ctx.applyPlan(plan);
        for (const id of plan.objectIds) objects.delete(id);
        ctx.invalidate();
        break;
      }
      case 'createConnection': {
        const originId = idOf(op.from);
        const targetId = idOf(op.to);
        assertValidConnection(originId, targetId, objects, landscapeId);
        await ctx.insert('connections', [
          {
            id: uuidv7(),
            landscapeId,
            originId,
            targetId,
            ...op.fields,
            createdAt: now,
            updatedAt: now,
          },
        ]);
        break;
      }
      case 'updateConnection': {
        const current = await ctx.tx.connections.get(op.id);
        if (!current) throw notFound('Connection', op.id);
        await ctx.update('connections', { ...current, ...op.patch, updatedAt: now });
        break;
      }
      case 'deleteConnection': {
        ctx.invalidate();
        await ctx.applyPlan(planConnectionDeletion(await ctx.snapshot(landscapeId), op.id));
        ctx.invalidate();
        break;
      }
      case 'createEnvironment': {
        const envs = await ctx.tx.environments.list(landscapeId);
        const env: Environment = {
          id: uuidv7(),
          landscapeId,
          name: op.name,
          description: op.description,
          position: envs.reduce((m, e) => Math.max(m, e.position + 1), 0),
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('environments', [env]);
        keys.set(op.key, env.id);
        break;
      }
      case 'updateEnvironment': {
        const current = await ctx.tx.environments.get(op.id);
        if (!current) throw notFound('Environment', op.id);
        await ctx.update('environments', { ...current, ...op.patch, updatedAt: now });
        break;
      }
      case 'upsertPipeline': {
        const current = op.id ? await ctx.tx.pipelines.get(op.id) : undefined;
        const f = op.fields;
        const stages = f.stages?.map((st) => ({
          id: uuidv7(),
          name: st.name,
          environmentId: st.environment ? idOf(st.environment) : null,
          manual: st.manual,
        }));
        const objectIds = f.ships ? [...new Set(f.ships.map(idOf))] : undefined;
        if (current) {
          await ctx.update('pipelines', {
            ...current,
            ...(f.description !== undefined ? { description: f.description } : {}),
            ...(f.repository !== undefined ? { repository: f.repository } : {}),
            ...(f.branch !== undefined ? { branch: f.branch } : {}),
            ...(f.provider !== undefined ? { provider: f.provider } : {}),
            ...(f.deployProvider !== undefined ? { deployProvider: f.deployProvider } : {}),
            ...(objectIds ? { objectIds } : {}),
            ...(stages ? { stages } : {}),
            updatedAt: now,
          });
        } else {
          await ctx.insert('pipelines', [
            {
              id: uuidv7(),
              landscapeId,
              name: op.name,
              description: f.description ?? '',
              repository: f.repository ?? '',
              branch: f.branch ?? '',
              provider: f.provider ?? '',
              deployProvider: f.deployProvider ?? '',
              objectIds: objectIds ?? [],
              stages: stages ?? [],
              createdAt: now,
              updatedAt: now,
            },
          ]);
        }
        break;
      }
      case 'upsertDeployment': {
        const current = op.id ? await ctx.tx.deployments.get(op.id) : undefined;
        if (current) {
          await ctx.update('deployments', { ...current, ...op.fields, updatedAt: now });
        } else {
          await ctx.insert('deployments', [
            {
              id: uuidv7(),
              landscapeId,
              environmentId: idOf(op.environment),
              objectId: idOf(op.object),
              url: op.fields.url ?? '',
              version: op.fields.version ?? '',
              notes: op.fields.notes ?? '',
              createdAt: now,
              updatedAt: now,
            },
          ]);
        }
        break;
      }
      case 'upsertHost': {
        const current = op.id ? await ctx.tx.hosts.get(op.id) : undefined;
        const f = op.fields;
        const patch = {
          ...(f.description !== undefined ? { description: f.description } : {}),
          ...(f.kind !== undefined ? { kind: f.kind } : {}),
          ...(f.technology !== undefined ? { technology: f.technology } : {}),
          ...(f.provider !== undefined ? { provider: f.provider } : {}),
          ...(f.location !== undefined ? { location: f.location } : {}),
          ...(f.url !== undefined ? { url: f.url } : {}),
          ...(f.environment !== undefined
            ? { environmentId: f.environment ? idOf(f.environment) : null }
            : {}),
          ...(f.parent !== undefined ? { parentId: f.parent ? idOf(f.parent) : null } : {}),
          ...(f.runs ? { objectIds: [...new Set(f.runs.map(idOf))] } : {}),
        };
        if (current) {
          await ctx.update('hosts', { ...current, ...patch, updatedAt: now });
          keys.set(op.key, current.id);
        } else {
          const host: Host = {
            id: uuidv7(),
            landscapeId,
            name: op.name,
            description: '',
            kind: 'server',
            technology: '',
            provider: '',
            location: '',
            url: '',
            parentId: null,
            environmentId: null,
            objectIds: [],
            position: hostCount++,
            ...patch,
            createdAt: now,
            updatedAt: now,
          };
          await ctx.insert('hosts', [host]);
          keys.set(op.key, host.id);
        }
        break;
      }
    }
  }
}

/** A committed mutation, for live updates (other people looking at the same landscape). */
export interface ChangeEvent {
  /** Landscapes the change belongs to. Empty means "unknown": tell everyone. */
  landscapeIds: string[];
  changes: ChangeSet;
}

export interface ServiceOptions {
  log?: (msg: string) => void;
  /** Called after every committed mutation that changed something. Must not throw. */
  onChange?: (event: ChangeEvent) => void;
}

function isEmptyChangeSet(c: ChangeSet): boolean {
  return (
    !Object.values(c.upsert).some((r) => r?.length) &&
    !Object.values(c.remove).some((r) => r?.length)
  );
}

/**
 * Application services: every create/update/delete/import/export operation. Runs unchanged on the
 * server (any database) and in the browser (IndexedDB demo mode).
 */
export function createServices(repo: Repository, options: ServiceOptions = {}) {
  async function mutate<T>(fn: (ctx: Ctx) => Promise<T>): Promise<MutationResult<T>> {
    let ctx: Ctx | undefined;
    const result = await repo.transaction(async (tx) => {
      ctx = new Ctx(tx);
      const data = await fn(ctx);
      return { data, changes: ctx.changes };
    });
    // After commit only: a rolled-back transaction must never reach other people's screens.
    if (options.onChange && ctx && !isEmptyChangeSet(result.changes)) {
      try {
        options.onChange({ landscapeIds: [...ctx.landscapeIds], changes: result.changes });
      } catch (e) {
        options.log?.(`live update listener failed: ${(e as Error).message}`);
      }
    }
    return result;
  }

  async function landscapeOf<K extends Exclude<EntityName, 'landscapes'>>(
    tx: RepositoryTx,
    name: K,
    id: string,
    label: string,
  ): Promise<EntityMap[K]> {
    const row = (await tx[name].get(id)) as EntityMap[K] | undefined;
    if (!row) throw notFound(label, id);
    return row;
  }

  const landscapes = {
    list: (): Promise<Landscape[]> =>
      repo.landscapes.list().then((l) => l.sort((a, b) => a.createdAt.localeCompare(b.createdAt))),

    async get(id: string): Promise<Landscape> {
      const l = await repo.landscapes.get(id);
      if (!l) throw notFound('Landscape', id);
      return l;
    },

    snapshot: (id: string): Promise<LandscapeSnapshot> =>
      repo.transaction((tx) => loadSnapshot(tx, id)),

    create: (input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateLandscapeInputSchema, input);
        const now = nowIso();
        const landscape: Landscape = {
          id: v.id ?? uuidv7(),
          name: v.name,
          description: v.description ?? '',
          createdAt: now,
          updatedAt: now,
        };
        const rootDiagram: Diagram = {
          id: uuidv7(),
          landscapeId: landscape.id,
          level: 'context',
          scopeObjectId: null,
          name: 'Context',
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('landscapes', [landscape]);
        await ctx.insert('diagrams', [rootDiagram]);
        return { landscape, rootDiagram };
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateLandscapeInputSchema, input);
        const l = await ctx.tx.landscapes.get(id);
        if (!l) throw notFound('Landscape', id);
        const next = { ...l, ...v, updatedAt: nowIso() };
        await ctx.update('landscapes', next);
        return next;
      }),

    delete: (id: string) =>
      mutate(async (ctx) => {
        const l = await ctx.tx.landscapes.get(id);
        if (!l) throw notFound('Landscape', id);
        const order = [
          'landscapeLinks',
          'hosts',
          'deployments',
          'pipelines',
          'environments',
          'flows',
          'diagramConnections',
          'diagramObjects',
          'connections',
          'diagrams',
          'objects',
        ] as const;
        for (const n of order) await ctx.tx[n].deleteByLandscape(id);
        await ctx.remove('landscapes', [id]);
        return { id };
      }),

    /** The landscape in the declarative sync format (what an AI agent reads and writes back). */
    async spec(id: string): Promise<SyncSpec> {
      return toSyncSpec(await landscapes.snapshot(id));
    },

    async export(id: string): Promise<ExportDocument> {
      return toExportDocument(await landscapes.snapshot(id));
    },

    /** Import an export document as a new landscape (all ids are remapped). */
    import: (doc: unknown, opts: { name?: string } = {}) =>
      mutate(async (ctx) => {
        const parsed = parseExportDocument(doc);
        const s = remapSnapshot(parsed, { name: opts.name });
        await insertSnapshot(ctx, s);
        return s.landscape;
      }),

    /** Re-insert previously deleted records (used by undo). */
    restore: (landscapeId: string, records: unknown) =>
      mutate(async (ctx) => {
        const r = validate(RestoreRecordsSchema, records);
        const s = await ctx.snapshot(landscapeId);
        const all = Object.values(r).flat() as { landscapeId: string }[];
        if (all.some((x) => x.landscapeId !== landscapeId)) {
          throw new ModelError('VALIDATION', 'Restored records must belong to this landscape');
        }
        // Flows and pipelines may come back as updates (a cascade stripped references from them).
        const existingFlows = new Set(s.flows.map((f) => f.id));
        const newFlows = (r.flows ?? []).filter((f) => !existingFlows.has(f.id));
        const updatedFlows = (r.flows ?? []).filter((f) => existingFlows.has(f.id));
        const existingPipelines = new Set(s.pipelines.map((p) => p.id));
        const newPipelines = (r.pipelines ?? []).filter((p) => !existingPipelines.has(p.id));
        const updatedPipelines = (r.pipelines ?? []).filter((p) => existingPipelines.has(p.id));
        const existingHosts = new Set(s.hosts.map((h) => h.id));
        const newHosts = (r.hosts ?? []).filter((h) => !existingHosts.has(h.id));
        const updatedHosts = (r.hosts ?? []).filter((h) => existingHosts.has(h.id));
        const merged: LandscapeSnapshot = {
          landscape: s.landscape,
          objects: [...s.objects, ...(r.objects ?? [])],
          connections: [...s.connections, ...(r.connections ?? [])],
          diagrams: [...s.diagrams, ...(r.diagrams ?? [])],
          diagramObjects: [...s.diagramObjects, ...(r.diagramObjects ?? [])],
          diagramConnections: [...s.diagramConnections, ...(r.diagramConnections ?? [])],
          flows: [...s.flows.map((f) => updatedFlows.find((u) => u.id === f.id) ?? f), ...newFlows],
          environments: [...s.environments, ...(r.environments ?? [])],
          pipelines: [
            ...s.pipelines.map((p) => updatedPipelines.find((u) => u.id === p.id) ?? p),
            ...newPipelines,
          ],
          deployments: [...s.deployments, ...(r.deployments ?? [])],
          hosts: [...s.hosts.map((h) => updatedHosts.find((u) => u.id === h.id) ?? h), ...newHosts],
          links: [...s.links, ...(r.links ?? [])],
        };
        const problems = integrityProblems(merged);
        if (problems.length) {
          throw new ModelError('CONFLICT', `Cannot restore: ${problems.slice(0, 5).join('; ')}`);
        }
        await ctx.insert('objects', r.objects ?? []);
        await ctx.insert('diagrams', r.diagrams ?? []);
        await ctx.insert('connections', r.connections ?? []);
        await ctx.insert('diagramObjects', r.diagramObjects ?? []);
        await ctx.insert('diagramConnections', r.diagramConnections ?? []);
        await ctx.insert('flows', newFlows);
        for (const f of updatedFlows) await ctx.update('flows', f);
        await ctx.insert('environments', r.environments ?? []);
        await ctx.insert('pipelines', newPipelines);
        for (const p of updatedPipelines) await ctx.update('pipelines', p);
        await ctx.insert('deployments', r.deployments ?? []);
        await ctx.insert('hosts', hostsParentFirst(newHosts));
        for (const h of updatedHosts) await ctx.update('hosts', h);
        await ctx.insert('landscapeLinks', r.links ?? []);
        return { restored: all.length };
      }),

    /**
     * Declarative, idempotent sync (see `planSync` in @archlens/model): make the landscape match
     * a spec describing actors, systems/apps/components, connections and delivery. With `dryRun`,
     * only returns the plan. New objects are placed on the diagram of their parent.
     */
    sync: (landscapeId: string, spec: unknown, options: unknown = {}) =>
      mutate(async (ctx): Promise<{ plan: SyncPlan; applied: boolean }> => {
        const opts = validate(SyncOptionsSchema, options ?? {});
        const plan = planSync(await ctx.snapshot(landscapeId), spec, { prune: opts.prune });
        if (opts.dryRun || !plan.operations.length) return { plan, applied: false };
        await applySyncPlan(ctx, landscapeId, plan);
        return { plan, applied: true };
      }),

    /** Create the demo landscape (used for first start and demo mode). */
    /** Seeds the demo: the webshop and the back office it is linked to. Returns the webshop. */
    seedDemo: () =>
      mutate(async (ctx) => {
        const [shop, ...others] = buildDemoWorkspace();
        for (const s of [shop!, ...others]) await insertSnapshot(ctx, s);
        return shop!.landscape;
      }),

    /** Seed the demo landscape only when there are no landscapes yet. */
    async seedDemoIfEmpty(): Promise<Landscape | null> {
      if ((await repo.landscapes.list()).length) return null;
      const r = await landscapes.seedDemo();
      options.log?.(`Seeded demo landscape "${r.data.name}"`);
      return r.data;
    },
  };

  const objects = {
    get: (id: string) => landscapeOf(repo, 'objects', id, 'Object'),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateObjectInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        const index = indexById(s.objects);
        if (v.id && index.has(v.id))
          throw new ModelError('CONFLICT', `Object ${v.id} already exists`);
        let diagram: Diagram | undefined;
        if (v.placement) {
          diagram = s.diagrams.find((d) => d.id === v.placement!.diagramId);
          if (!diagram) throw notFound('Diagram', v.placement.diagramId);
        }
        let parentId: string | null;
        if (v.parentId !== undefined) parentId = v.parentId;
        else if (diagram) parentId = defaultParentForNewObject(v.type, diagram, index);
        else parentId = null;
        const parent = parentId ? index.get(parentId) : null;
        if (parentId && !parent) throw notFound('Parent object', parentId);
        assertValidParent(v.type, parent);

        const now = nowIso();
        const object: ModelObject = {
          id: v.id ?? uuidv7(),
          landscapeId,
          type: v.type,
          name: v.name,
          description: v.description ?? '',
          technologies: v.technologies ?? [],
          parentId,
          external: v.external ?? false,
          links: v.links ?? [],
          tags: v.tags ?? [],
          createdAt: now,
          updatedAt: now,
        };
        let placement: DiagramObject | null = null;
        if (diagram && v.placement) {
          index.set(object.id, object);
          const problem = placementProblem(object, diagram, index);
          if (problem) throw new ModelError('INVALID_PLACEMENT', problem);
          const size = DEFAULT_NODE_SIZE[object.type];
          placement = {
            id: v.placement.id ?? uuidv7(),
            landscapeId,
            diagramId: diagram.id,
            objectId: object.id,
            x: v.placement.x,
            y: v.placement.y,
            w: v.placement.w ?? size.w,
            h: v.placement.h ?? size.h,
          };
        }
        await ctx.insert('objects', [object]);
        const child = newChildDiagram(object);
        if (child) await ctx.insert('diagrams', [child]);
        if (placement) await ctx.insert('diagramObjects', [placement]);
        return { object, childDiagram: child, placement };
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateObjectInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'objects', id, 'Object');
        const s = await ctx.snapshot(current.landscapeId);
        const index = indexById(s.objects);
        if (v.parentId !== undefined && v.parentId !== current.parentId) {
          const parent = v.parentId ? index.get(v.parentId) : null;
          if (v.parentId && !parent) throw notFound('Parent object', v.parentId);
          assertValidParent(current.type, parent, id);
          if (parent && descendantsOf(id, s.objects).some((d) => d.id === parent.id)) {
            throw new ModelError(
              'INVALID_PARENT',
              'An object cannot move inside its own descendant',
            );
          }
        }
        const next: ModelObject = { ...current, ...v, updatedAt: nowIso() };
        await ctx.update('objects', next);
        // Keep the child diagram's stored name in sync with the object.
        if (v.name && v.name !== current.name) {
          const child = s.diagrams.find((d) => d.scopeObjectId === id);
          if (child && child.name === current.name) {
            await ctx.update('diagrams', { ...child, name: v.name, updatedAt: next.updatedAt });
          }
        }
        return next;
      }),

    /** Delete from the model: cascades to children, connections, placements and child diagrams. */
    delete: (id: string) =>
      mutate(async (ctx) => {
        const current = await landscapeOf(ctx.tx, 'objects', id, 'Object');
        const s = await ctx.snapshot(current.landscapeId);
        const plan = planObjectDeletion(s, id);
        await ctx.applyPlan(plan);
        return plan;
      }),
  };

  const connections = {
    get: (id: string) => landscapeOf(repo, 'connections', id, 'Connection'),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateConnectionInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        assertValidConnection(v.originId, v.targetId, indexById(s.objects), landscapeId);
        if (v.id && s.connections.some((c) => c.id === v.id)) {
          throw new ModelError('CONFLICT', `Connection ${v.id} already exists`);
        }
        const now = nowIso();
        const connection: Connection = {
          id: v.id ?? uuidv7(),
          landscapeId,
          originId: v.originId,
          targetId: v.targetId,
          description: v.description ?? '',
          technology: v.technology ?? '',
          direction: v.direction ?? 'outgoing',
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('connections', [connection]);
        return connection;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateConnectionInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'connections', id, 'Connection');
        const next: Connection = { ...current, ...v, updatedAt: nowIso() };
        if (next.originId !== current.originId || next.targetId !== current.targetId) {
          const s = await ctx.snapshot(current.landscapeId);
          assertValidConnection(
            next.originId,
            next.targetId,
            indexById(s.objects),
            current.landscapeId,
          );
        }
        await ctx.update('connections', next);
        return next;
      }),

    delete: (id: string) =>
      mutate(async (ctx) => {
        const current = await landscapeOf(ctx.tx, 'connections', id, 'Connection');
        const plan = planConnectionDeletion(await ctx.snapshot(current.landscapeId), id);
        await ctx.applyPlan(plan);
        return plan;
      }),
  };

  const diagrams = {
    get: (id: string) => landscapeOf(repo, 'diagrams', id, 'Diagram'),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateDiagramInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'diagrams', id, 'Diagram');
        const next = { ...current, ...v, updatedAt: nowIso() };
        await ctx.update('diagrams', next);
        return next;
      }),

    /** Show or hide a model connection on one diagram. */
    setConnectionVisibility: (diagramId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(SetConnectionVisibilityInputSchema, input);
        const diagram = await landscapeOf(ctx.tx, 'diagrams', diagramId, 'Diagram');
        const s = await ctx.snapshot(diagram.landscapeId);
        if (!s.connections.some((c) => c.id === v.connectionId))
          throw notFound('Connection', v.connectionId);
        const existing = s.diagramConnections.find(
          (dc) => dc.diagramId === diagramId && dc.connectionId === v.connectionId,
        );
        if (existing) {
          const next = { ...existing, hidden: v.hidden };
          await ctx.update('diagramConnections', next);
          return next;
        }
        const created: DiagramConnection = {
          id: uuidv7(),
          landscapeId: diagram.landscapeId,
          diagramId,
          connectionId: v.connectionId,
          hidden: v.hidden,
        };
        await ctx.insert('diagramConnections', [created]);
        return created;
      }),
  };

  const placements = {
    /** Add an existing model object to a diagram. */
    create: (diagramId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreatePlacementInputSchema, input);
        const diagram = await landscapeOf(ctx.tx, 'diagrams', diagramId, 'Diagram');
        const s = await ctx.snapshot(diagram.landscapeId);
        const index = indexById(s.objects);
        const object = index.get(v.objectId);
        if (!object) throw notFound('Object', v.objectId);
        const problem = placementProblem(object, diagram, index);
        if (problem) throw new ModelError('INVALID_PLACEMENT', problem);
        if (s.diagramObjects.some((p) => p.diagramId === diagramId && p.objectId === v.objectId)) {
          throw new ModelError('CONFLICT', `${object.name} is already on this diagram`);
        }
        const size = DEFAULT_NODE_SIZE[object.type];
        const placement: DiagramObject = {
          id: v.id ?? uuidv7(),
          landscapeId: diagram.landscapeId,
          diagramId,
          objectId: object.id,
          x: v.x,
          y: v.y,
          w: v.w ?? size.w,
          h: v.h ?? size.h,
        };
        await ctx.insert('diagramObjects', [placement]);
        return placement;
      }),

    /** Move/resize several placements on one diagram at once. */
    move: (diagramId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(MovePlacementsInputSchema, input);
        const rows = await ctx.tx.diagramObjects.getMany(v.moves.map((m) => m.id));
        const byId = new Map(rows.map((r) => [r.id, r]));
        const out: DiagramObject[] = [];
        for (const m of v.moves) {
          const p = byId.get(m.id);
          if (!p || p.diagramId !== diagramId) throw notFound('Placement', m.id);
          const next = { ...p, x: m.x, y: m.y, w: m.w ?? p.w, h: m.h ?? p.h };
          await ctx.update('diagramObjects', next);
          out.push(next);
        }
        return out;
      }),

    /** Remove an object from one diagram (the model object stays). */
    delete: (id: string) =>
      mutate(async (ctx) => {
        await landscapeOf(ctx.tx, 'diagramObjects', id, 'Placement');
        await ctx.remove('diagramObjects', [id]);
        return { id };
      }),
  };

  async function validateSteps(ctx: Ctx, landscapeId: string, steps: { connectionId: string }[]) {
    const s = await ctx.snapshot(landscapeId);
    const ids = new Set(s.connections.map((c) => c.id));
    for (const st of steps)
      if (!ids.has(st.connectionId)) throw notFound('Connection', st.connectionId);
  }

  const flows = {
    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateFlowInputSchema, input);
        const diagram = await landscapeOf(ctx.tx, 'diagrams', v.diagramId, 'Diagram');
        if (diagram.landscapeId !== landscapeId) throw notFound('Diagram', v.diagramId);
        await validateSteps(ctx, landscapeId, v.steps ?? []);
        const now = nowIso();
        const flow: Flow = {
          id: v.id ?? uuidv7(),
          landscapeId,
          diagramId: v.diagramId,
          name: v.name,
          description: v.description ?? '',
          steps: (v.steps ?? []).map((st) => ({
            id: st.id ?? uuidv7(),
            connectionId: st.connectionId,
            description: st.description ?? '',
          })),
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('flows', [flow]);
        return flow;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateFlowInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'flows', id, 'Flow');
        if (v.steps) await validateSteps(ctx, current.landscapeId, v.steps);
        const next: Flow = {
          ...current,
          ...v,
          steps: v.steps
            ? v.steps.map((st) => ({
                id: st.id ?? uuidv7(),
                connectionId: st.connectionId,
                description: st.description ?? '',
              }))
            : current.steps,
          updatedAt: nowIso(),
        };
        await ctx.update('flows', next);
        return next;
      }),

    delete: (id: string) =>
      mutate(async (ctx) => {
        await landscapeOf(ctx.tx, 'flows', id, 'Flow');
        await ctx.remove('flows', [id]);
        return { id };
      }),
  };

  // --- delivery: environments, pipelines, deployments ----------------------

  async function checkObjects(ctx: Ctx, landscapeId: string, ids: string[]) {
    const s = await ctx.snapshot(landscapeId);
    const known = new Set(s.objects.map((o) => o.id));
    for (const id of ids) if (!known.has(id)) throw notFound('Object', id);
  }

  async function buildStages(ctx: Ctx, landscapeId: string, stages: PipelineStageInput[]) {
    const s = await ctx.snapshot(landscapeId);
    const envs = new Set(s.environments.map((e) => e.id));
    return stages.map((st) => {
      if (st.environmentId && !envs.has(st.environmentId))
        throw notFound('Environment', st.environmentId);
      return {
        id: st.id ?? uuidv7(),
        name: st.name,
        environmentId: st.environmentId ?? null,
        manual: st.manual ?? false,
      };
    });
  }

  const environments = {
    list: (landscapeId: string) => repo.environments.list(landscapeId),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateEnvironmentInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        if (v.id && s.environments.some((e) => e.id === v.id))
          throw new ModelError('CONFLICT', `Environment ${v.id} already exists`);
        const now = nowIso();
        const env: Environment = {
          id: v.id ?? uuidv7(),
          landscapeId,
          name: v.name,
          description: v.description ?? '',
          position: v.position ?? s.environments.reduce((m, e) => Math.max(m, e.position + 1), 0),
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('environments', [env]);
        return env;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateEnvironmentInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'environments', id, 'Environment');
        const next: Environment = { ...current, ...v, updatedAt: nowIso() };
        await ctx.update('environments', next);
        return next;
      }),

    /** Deletes the environment and its deployment details; pipeline stages are unlinked. */
    delete: (id: string) =>
      mutate(async (ctx) => {
        const current = await landscapeOf(ctx.tx, 'environments', id, 'Environment');
        const plan = planEnvironmentDeletion(await ctx.snapshot(current.landscapeId), id);
        await ctx.applyPlan(plan);
        return plan;
      }),
  };

  const pipelines = {
    list: (landscapeId: string) => repo.pipelines.list(landscapeId),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreatePipelineInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        if (v.id && s.pipelines.some((p) => p.id === v.id))
          throw new ModelError('CONFLICT', `Pipeline ${v.id} already exists`);
        await checkObjects(ctx, landscapeId, v.objectIds ?? []);
        const now = nowIso();
        const pipeline: Pipeline = {
          id: v.id ?? uuidv7(),
          landscapeId,
          name: v.name,
          description: v.description ?? '',
          repository: v.repository ?? '',
          branch: v.branch ?? '',
          provider: v.provider ?? '',
          deployProvider: v.deployProvider ?? '',
          objectIds: [...new Set(v.objectIds ?? [])],
          stages: await buildStages(ctx, landscapeId, v.stages ?? []),
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('pipelines', [pipeline]);
        return pipeline;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdatePipelineInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'pipelines', id, 'Pipeline');
        if (v.objectIds) await checkObjects(ctx, current.landscapeId, v.objectIds);
        const next: Pipeline = {
          ...current,
          ...v,
          objectIds: v.objectIds ? [...new Set(v.objectIds)] : current.objectIds,
          stages: v.stages ? await buildStages(ctx, current.landscapeId, v.stages) : current.stages,
          updatedAt: nowIso(),
        };
        await ctx.update('pipelines', next);
        return next;
      }),

    delete: (id: string) =>
      mutate(async (ctx) => {
        await landscapeOf(ctx.tx, 'pipelines', id, 'Pipeline');
        await ctx.remove('pipelines', [id]);
        return { id };
      }),
  };

  const deployments = {
    list: (landscapeId: string) => repo.deployments.list(landscapeId),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateDeploymentInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        if (!s.environments.some((e) => e.id === v.environmentId))
          throw notFound('Environment', v.environmentId);
        await checkObjects(ctx, landscapeId, [v.objectId]);
        if (
          s.deployments.some(
            (d) =>
              d.id === v.id || (d.environmentId === v.environmentId && d.objectId === v.objectId),
          )
        ) {
          throw new ModelError(
            'CONFLICT',
            'This object already has deployment details for that environment',
          );
        }
        const now = nowIso();
        const deployment: Deployment = {
          id: v.id ?? uuidv7(),
          landscapeId,
          environmentId: v.environmentId,
          objectId: v.objectId,
          url: v.url ?? '',
          version: v.version ?? '',
          notes: v.notes ?? '',
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('deployments', [deployment]);
        return deployment;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateDeploymentInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'deployments', id, 'Deployment');
        const next: Deployment = { ...current, ...v, updatedAt: nowIso() };
        await ctx.update('deployments', next);
        return next;
      }),

    delete: (id: string) =>
      mutate(async (ctx) => {
        await landscapeOf(ctx.tx, 'deployments', id, 'Deployment');
        await ctx.remove('deployments', [id]);
        return { id };
      }),
  };

  // --- infrastructure: hosts, impact and resilience ------------------------

  /** Validate a host's references: environment, objects, and a parent that is not inside it. */
  async function checkHost(ctx: Ctx, landscapeId: string, host: Host) {
    const s = await ctx.snapshot(landscapeId);
    if (host.environmentId && !s.environments.some((e) => e.id === host.environmentId))
      throw notFound('Environment', host.environmentId);
    await checkObjects(ctx, landscapeId, host.objectIds);
    if (host.parentId) {
      if (!s.hosts.some((h) => h.id === host.parentId)) throw notFound('Host', host.parentId);
      if (hostSubtree(host.id, s.hosts).some((h) => h.id === host.parentId))
        throw new ModelError(
          'VALIDATION',
          'A host cannot be placed inside itself or a host it contains',
        );
    }
  }

  const hosts = {
    list: (landscapeId: string) => repo.hosts.list(landscapeId),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateHostInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        if (v.id && s.hosts.some((h) => h.id === v.id))
          throw new ModelError('CONFLICT', `Host ${v.id} already exists`);
        const now = nowIso();
        const host: Host = {
          id: v.id ?? uuidv7(),
          landscapeId,
          name: v.name,
          description: v.description ?? '',
          kind: v.kind ?? 'server',
          technology: v.technology ?? '',
          provider: v.provider ?? '',
          location: v.location ?? '',
          url: v.url ?? '',
          parentId: v.parentId ?? null,
          environmentId: v.environmentId ?? null,
          objectIds: [...new Set(v.objectIds ?? [])],
          position: v.position ?? s.hosts.reduce((m, h) => Math.max(m, h.position + 1), 0),
          createdAt: now,
          updatedAt: now,
        };
        await checkHost(ctx, landscapeId, host);
        await ctx.insert('hosts', [host]);
        return host;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateHostInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'hosts', id, 'Host');
        const next: Host = {
          ...current,
          ...v,
          objectIds: v.objectIds ? [...new Set(v.objectIds)] : current.objectIds,
          updatedAt: nowIso(),
        };
        await checkHost(ctx, current.landscapeId, next);
        await ctx.update('hosts', next);
        return next;
      }),

    /** Deletes the host and the hosts nested in it. What ran there stays in the model. */
    delete: (id: string) =>
      mutate(async (ctx) => {
        const current = await landscapeOf(ctx.tx, 'hosts', id, 'Host');
        const plan = planHostDeletion(await ctx.snapshot(current.landscapeId), id);
        await ctx.applyPlan(plan);
        return plan;
      }),
  };

  const analysis = {
    /** What happens if this object or host goes down (or slows down)? */
    async impact(landscapeId: string, input: unknown): Promise<ImpactResult> {
      const v = validate(
        z.object({ target: ImpactTargetSchema, mode: ImpactModeSchema.default('down') }),
        input,
      );
      const s = await landscapes.snapshot(landscapeId);
      const known =
        v.target.kind === 'host'
          ? s.hosts.some((h) => h.id === v.target.id)
          : s.objects.some((o) => o.id === v.target.id);
      if (!known) throw notFound(v.target.kind === 'host' ? 'Host' : 'Object', v.target.id);
      return computeImpact(s, v.target, v.mode);
    },
    /** Single points of failure, ranked, plus what is not placed on any infrastructure. */
    resilience: async (landscapeId: string): Promise<ResilienceReport> =>
      computeResilience(await landscapes.snapshot(landscapeId)),
  };

  const delivery = {
    /** The derived delivery view: repositories → pipelines → environments → dependencies. */
    view: async (landscapeId: string): Promise<DeliveryView> =>
      computeDeliveryView(await landscapes.snapshot(landscapeId)),
  };

  // --- links between landscapes ---------------------------------------------------------

  /** Objects a link may start from or point at: the parts other landscapes can see. */
  const LINKABLE = new Set(['system', 'app', 'store']);

  const links = {
    list: (landscapeId: string) => repo.landscapeLinks.list(landscapeId),

    create: (landscapeId: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(CreateLandscapeLinkInputSchema, input);
        const s = await ctx.snapshot(landscapeId);
        if (v.id && s.links.some((l) => l.id === v.id))
          throw new ModelError('CONFLICT', `Link ${v.id} already exists`);
        checkLinkSource(s, v.fromObjectId ?? null);
        const peerId = v.peerId ?? null;
        let targetLandscapeName = v.targetLandscapeName ?? '';
        let targetObjectName = v.targetObjectName ?? '';
        if (!peerId) {
          // A landscape on this instance: it must exist, and so must the object.
          if (v.targetLandscapeId === landscapeId)
            throw new ModelError('VALIDATION', 'A link must point at another landscape');
          const target = await ctx.tx.landscapes.get(v.targetLandscapeId);
          if (!target) throw notFound('Landscape', v.targetLandscapeId);
          targetLandscapeName = target.name;
          targetObjectName = '';
          if (v.targetObjectId) {
            const o = await ctx.tx.objects.get(v.targetObjectId);
            if (!o || o.landscapeId !== target.id)
              throw new ModelError(
                'VALIDATION',
                `${target.name} has no object ${v.targetObjectId}`,
              );
            if (!LINKABLE.has(o.type))
              throw new ModelError('VALIDATION', 'Links point at systems, apps or stores');
            targetObjectName = o.name;
          }
        } else {
          // A landscape on a connected instance: remember the names it showed us.
          const peer = await ctx.tx.peers.get(peerId);
          if (!peer) throw notFound('Connected instance', peerId);
          if (!targetLandscapeName)
            throw new ModelError('VALIDATION', 'The remote landscape name is required');
        }
        const now = nowIso();
        const link: LandscapeLink = {
          id: v.id ?? uuidv7(),
          landscapeId,
          fromObjectId: v.fromObjectId ?? null,
          peerId,
          targetLandscapeId: v.targetLandscapeId,
          targetObjectId: v.targetObjectId ?? null,
          targetLandscapeName,
          targetObjectName,
          description: v.description ?? '',
          technology: v.technology ?? '',
          createdAt: now,
          updatedAt: now,
        };
        await ctx.insert('landscapeLinks', [link]);
        return link;
      }),

    update: (id: string, input: unknown) =>
      mutate(async (ctx) => {
        const v = validate(UpdateLandscapeLinkInputSchema, input);
        const current = await landscapeOf(ctx.tx, 'landscapeLinks', id, 'Link');
        if (v.fromObjectId !== undefined)
          checkLinkSource(await ctx.snapshot(current.landscapeId), v.fromObjectId);
        const next: LandscapeLink = { ...current, ...v, updatedAt: nowIso() };
        await ctx.update('landscapeLinks', next);
        return next;
      }),

    delete: (id: string) =>
      mutate(async (ctx) => {
        const current = await landscapeOf(ctx.tx, 'landscapeLinks', id, 'Link');
        await ctx.snapshot(current.landscapeId); // so live updates reach that landscape
        await ctx.remove('landscapeLinks', [id]);
        return current;
      }),
  };

  function checkLinkSource(s: LandscapeSnapshot, fromObjectId: string | null) {
    if (!fromObjectId) return;
    const o = s.objects.find((x) => x.id === fromObjectId);
    if (!o) throw new ModelError('VALIDATION', `This landscape has no object ${fromObjectId}`);
    if (!LINKABLE.has(o.type))
      throw new ModelError('VALIDATION', 'Links start from systems, apps or stores');
  }

  /** Every landscape on this instance (what it shares) and every link between landscapes. */
  async function workspace(): Promise<{ landscapes: CatalogLandscape[]; links: LandscapeLink[] }> {
    const all = await landscapes.list();
    const snapshots = await Promise.all(
      all.map((l) => repo.transaction((tx) => loadSnapshot(tx, l.id))),
    );
    return {
      landscapes: snapshots.map(catalogOf),
      links: snapshots.flatMap((s) => s.links),
    };
  }

  return {
    landscapes,
    objects,
    connections,
    diagrams,
    placements,
    flows,
    environments,
    pipelines,
    deployments,
    delivery,
    hosts,
    analysis,
    links,
    workspace,
  };
}

export type Services = ReturnType<typeof createServices>;
