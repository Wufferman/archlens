import type { LandscapeSnapshot } from '@archlens/model';
import type { EntityMap, EntityName, ScopedEntityName } from '@archlens/storage';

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

const SNAPSHOT_KEYS: Record<ScopedEntityName, keyof Omit<LandscapeSnapshot, 'landscape'>> = {
  objects: 'objects',
  connections: 'connections',
  diagrams: 'diagrams',
  diagramObjects: 'diagramObjects',
  diagramConnections: 'diagramConnections',
  flows: 'flows',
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
  for (const name of Object.keys(SNAPSHOT_KEYS) as ScopedEntityName[]) {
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
  for (const name of Object.keys(SNAPSHOT_KEYS) as ScopedEntityName[]) {
    const ids = new Set(changes.remove[name] ?? []);
    if (!ids.size) continue;
    const key = SNAPSHOT_KEYS[name];
    out[key] = (snapshot[key] as { id: string }[]).filter((r) => ids.has(r.id));
  }
  return out as Partial<Omit<LandscapeSnapshot, 'landscape'>>;
}
