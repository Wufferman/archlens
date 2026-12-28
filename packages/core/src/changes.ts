import type { LandscapeSnapshot } from '@archlens/model';
import type { EntityMap, EntityName, SnapshotEntityName } from '@archlens/storage';

/** Records written or removed by one mutation. Clients apply it to their local snapshot. */
export interface ChangeSet {
  upsert: { [K in EntityName]?: EntityMap[K][] };
  remove: { [K in EntityName]?: string[] };
}

export interface MutationResult<T> {
  data: T;
  changes: ChangeSet;
}

export function emptyChanges(): ChangeSet {
  return { upsert: {}, remove: {} };
}

const SNAPSHOT_KEYS: Record<SnapshotEntityName, keyof Omit<LandscapeSnapshot, 'landscape'>> = {
  objects: 'objects',
  connections: 'connections',
  diagrams: 'diagrams',
  diagramObjects: 'diagramObjects',
  diagramConnections: 'diagramConnections',
  flows: 'flows',
  zones: 'zones',
  environments: 'environments',
  pipelines: 'pipelines',
  deployments: 'deployments',
  hosts: 'hosts',
  landscapeLinks: 'links',
};

/** Apply a change set to a snapshot (pure; returns a new snapshot). */
export function applyChanges(snapshot: LandscapeSnapshot, changes: ChangeSet): LandscapeSnapshot {
  const next: LandscapeSnapshot = { ...snapshot };
  const landscape = changes.upsert.landscapes?.find((l) => l.id === snapshot.landscape.id);
  if (landscape) next.landscape = landscape;
  for (const name of Object.keys(SNAPSHOT_KEYS) as SnapshotEntityName[]) {
    const key = SNAPSHOT_KEYS[name];
    const removed = new Set(changes.remove[name] ?? []);
    const upserts = (changes.upsert[name] ?? []).filter(
      (r) => r.landscapeId === snapshot.landscape.id,
    );
    if (!removed.size && !upserts.length) continue;
    const byId = new Map<string, { id: string }>();
    for (const r of snapshot[key] as { id: string }[]) if (!removed.has(r.id)) byId.set(r.id, r);
    for (const r of upserts) byId.set(r.id, r);
    (next as unknown as Record<string, unknown>)[key] = [...byId.values()];
  }
  return next;
}

/** The records a change set will remove, looked up in the snapshot before applying (for undo). */
export function removedRecords(
  snapshot: LandscapeSnapshot,
  changes: ChangeSet,
): Partial<Omit<LandscapeSnapshot, 'landscape'>> {
  const out: Record<string, unknown[]> = {};
  for (const name of Object.keys(SNAPSHOT_KEYS) as SnapshotEntityName[]) {
    const ids = new Set(changes.remove[name] ?? []);
    if (!ids.size) continue;
    const key = SNAPSHOT_KEYS[name];
    out[key] = (snapshot[key] as { id: string }[]).filter((r) => ids.has(r.id));
  }
  return out as Partial<Omit<LandscapeSnapshot, 'landscape'>>;
}

/** The order things appear in when a change is played back step by step. */
const STAGE_ORDER: EntityName[] = [
  'landscapes',
  'environments',
  'objects',
  'diagrams',
  'connections',
  'flows',
  'pipelines',
  'hosts',
  'deployments',
  'landscapeLinks',
];

/**
 * Split one committed change into small steps that can be shown one after another, so people
 * watching see an AI agent's edit being built up instead of appearing all at once. Each step is
 * consistent on its own: an object comes with its diagram placements and its own diagram,
 * parents before children; a connection with its diagram placements. Removals come last, in one
 * step. Applying all steps gives exactly the original change. At most `maxSteps` steps.
 */
export function stageChanges(changes: ChangeSet, maxSteps = 40): ChangeSet[] {
  type Row = { id: string } & Record<string, unknown>;
  const up = changes.upsert as Record<string, Row[] | undefined>;
  const steps: ChangeSet[] = [];
  const used = new Set<string>();
  const take = (step: ChangeSet, name: EntityName, rows: Row[]) => {
    const fresh = rows.filter((r) => !used.has(`${name}:${r.id}`));
    if (!fresh.length) return;
    for (const r of fresh) used.add(`${name}:${r.id}`);
    ((step.upsert as Record<string, Row[]>)[name] ??= []).push(...fresh);
  };
  const objects = up.objects ?? [];
  const parentOf = new Map(objects.map((o) => [o.id, o.parentId as string | null]));
  const depth = (id: string) => {
    let d = 0;
    for (let p = parentOf.get(id); p && d < 50; p = parentOf.get(p)) d++;
    return d;
  };
  for (const name of STAGE_ORDER) {
    let rows = up[name] ?? [];
    if (name === 'objects') rows = [...rows].sort((a, b) => depth(a.id) - depth(b.id));
    for (const r of rows) {
      if (used.has(`${name}:${r.id}`)) continue;
      const step = emptyChanges();
      take(step, name, [r]);
      if (name === 'objects') {
        take(
          step,
          'diagrams',
          (up.diagrams ?? []).filter((d) => d.scopeObjectId === r.id),
        );
        take(
          step,
          'diagramObjects',
          (up.diagramObjects ?? []).filter((p) => p.objectId === r.id),
        );
      }
      if (name === 'connections')
        take(
          step,
          'diagramConnections',
          (up.diagramConnections ?? []).filter((p) => p.connectionId === r.id),
        );
      steps.push(step);
    }
  }
  // Whatever is left (placements of existing objects, moves, ...) and every removal.
  const rest = emptyChanges();
  for (const [name, rows] of Object.entries(up)) take(rest, name as EntityName, rows ?? []);
  rest.remove = changes.remove;
  if (Object.keys(rest.upsert).length || Object.values(rest.remove).some((r) => r?.length))
    steps.push(rest);
  if (steps.length <= maxSteps) return steps;
  // Too many: merge neighbours so it still finishes quickly.
  const per = Math.ceil(steps.length / maxSteps);
  const merged: ChangeSet[] = [];
  for (let i = 0; i < steps.length; i += per) {
    const m = emptyChanges();
    for (const s of steps.slice(i, i + per)) {
      for (const [name, rows] of Object.entries(s.upsert))
        ((m.upsert as Record<string, Row[]>)[name] ??= []).push(...((rows ?? []) as Row[]));
      for (const [name, ids] of Object.entries(s.remove))
        ((m.remove as Record<string, string[]>)[name] ??= []).push(...(ids ?? []));
    }
    merged.push(m);
  }
  return merged;
}
