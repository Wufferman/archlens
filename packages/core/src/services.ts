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
  buildDemoLandscape,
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
  })
  .partial();

/** Collects writes during a mutation so they can be returned as a ChangeSet. */
class Ctx {
  readonly changes: ChangeSet = emptyChanges();
  private cached?: LandscapeSnapshot;
  constructor(readonly tx: RepositoryTx) {}

  async snapshot(landscapeId: string): Promise<LandscapeSnapshot> {
    if (!this.cached) this.cached = await loadSnapshot(this.tx, landscapeId);
    return this.cached;
  }

  private record<K extends EntityName>(name: K, rows: EntityMap[K][]) {
    const list = (this.changes.upsert[name] ??= []) as EntityMap[K][];
    for (const r of rows) {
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
  }

  /** Apply a deletion plan in reference order (safe to re-run if interrupted). */
  async applyPlan(plan: DeletionPlan) {
    await this.remove('flows', plan.flowIds);
    for (const f of plan.flowUpdates) await this.update('flows', { ...f, updatedAt: nowIso() });
    await this.remove('diagramConnections', plan.diagramConnectionIds);
    await this.remove('diagramObjects', plan.diagramObjectIds);
    await this.remove('connections', plan.connectionIds);
    await this.remove('diagrams', plan.diagramIds);
    await this.remove('objects', plan.objectIds);
  }
}

export async function loadSnapshot(
  tx: RepositoryTx,
  landscapeId: string,
): Promise<LandscapeSnapshot> {
  const landscape = await tx.landscapes.get(landscapeId);
  if (!landscape) throw notFound('Landscape', landscapeId);
  const [objects, connections, diagrams, diagramObjects, diagramConnections, flows] =
    await Promise.all([
      tx.objects.list(landscapeId),
      tx.connections.list(landscapeId),
      tx.diagrams.list(landscapeId),
      tx.diagramObjects.list(landscapeId),
      tx.diagramConnections.list(landscapeId),
      tx.flows.list(landscapeId),
    ]);
  return { landscape, objects, connections, diagrams, diagramObjects, diagramConnections, flows };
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

export interface ServiceOptions {
  log?: (msg: string) => void;
}

/**
 * Application services: every create/update/delete/import/export operation. Runs unchanged on the
 * server (any database) and in the browser (IndexedDB demo mode).
 */
export function createServices(repo: Repository, options: ServiceOptions = {}) {
  async function mutate<T>(fn: (ctx: Ctx) => Promise<T>): Promise<MutationResult<T>> {
    return repo.transaction(async (tx) => {
      const ctx = new Ctx(tx);
      const data = await fn(ctx);
      return { data, changes: ctx.changes };
    });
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
        const existingFlows = new Set(s.flows.map((f) => f.id));
        const newFlows = (r.flows ?? []).filter((f) => !existingFlows.has(f.id));
        const updatedFlows = (r.flows ?? []).filter((f) => existingFlows.has(f.id));
        const merged: LandscapeSnapshot = {
          landscape: s.landscape,
          objects: [...s.objects, ...(r.objects ?? [])],
          connections: [...s.connections, ...(r.connections ?? [])],
          diagrams: [...s.diagrams, ...(r.diagrams ?? [])],
          diagramObjects: [...s.diagramObjects, ...(r.diagramObjects ?? [])],
          diagramConnections: [...s.diagramConnections, ...(r.diagramConnections ?? [])],
          flows: [...s.flows.map((f) => updatedFlows.find((u) => u.id === f.id) ?? f), ...newFlows],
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
        return { restored: all.length };
      }),

    /** Create the demo landscape (used for first start and demo mode). */
    seedDemo: () =>
      mutate(async (ctx) => {
        const s = buildDemoLandscape();
        await insertSnapshot(ctx, s);
        return s.landscape;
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

  return { landscapes, objects, connections, diagrams, placements, flows };
}

export type Services = ReturnType<typeof createServices>;
