import { ModelError } from './errors';
import { uuidv7, nowIso } from './ids';
import { isValidParent, indexById } from './rules';
import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  ExportDocumentSchema,
  type ExportDocument,
  type LandscapeSnapshot,
  type RuleSelector,
} from './schemas';

export function toExportDocument(snapshot: LandscapeSnapshot): ExportDocument {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: nowIso(),
    landscape: snapshot.landscape,
    objects: snapshot.objects,
    connections: snapshot.connections,
    diagrams: snapshot.diagrams,
    diagramObjects: snapshot.diagramObjects,
    diagramConnections: snapshot.diagramConnections,
    flows: snapshot.flows,
    zones: snapshot.zones,
    environments: snapshot.environments,
    pipelines: snapshot.pipelines,
    deployments: snapshot.deployments,
    hosts: snapshot.hosts,
    links: snapshot.links,
  };
}

/**
 * Upgraders for older export documents, keyed by the version they upgrade FROM (v → v+1).
 * APPEND-ONLY: when the export format changes, bump EXPORT_VERSION and add an upgrader here, so
 * that every backup ever written by archlens can still be imported. Golden files for every past
 * version live in `packages/model/test/fixtures/` and are imported in tests.
 */
export const EXPORT_UPGRADERS: Record<
  number,
  (doc: Record<string, unknown>) => Record<string, unknown>
> = {
  // v1 → v2 (archlens 0.2): adds delivery data (environments, pipelines, deployments).
  1: (doc) => ({
    ...doc,
    version: 2,
    environments: doc.environments ?? [],
    pipelines: doc.pipelines ?? [],
    deployments: doc.deployments ?? [],
  }),
  // v2 → v3 (archlens 0.3): adds infrastructure (hosts).
  2: (doc) => ({ ...doc, version: 3, hosts: doc.hosts ?? [] }),
  // v3 → v4 (archlens 0.4): pipelines can name a separate CD system (deployProvider).
  3: (doc) => ({
    ...doc,
    version: 4,
    pipelines: Array.isArray(doc.pipelines)
      ? doc.pipelines.map((p: Record<string, unknown>) => ({ deployProvider: '', ...p }))
      : doc.pipelines,
  }),
  // v4 → v5 (archlens 0.5): links to other landscapes.
  4: (doc) => ({ ...doc, version: 5, links: doc.links ?? [] }),
  // v5 → v6 (archlens 0.8): connection lines can be bent per diagram (bendX/bendY).
  5: (doc) => ({
    ...doc,
    version: 6,
    diagramConnections: Array.isArray(doc.diagramConnections)
      ? doc.diagramConnections.map((d: Record<string, unknown>) => ({ bendX: 0, bendY: 0, ...d }))
      : doc.diagramConnections,
  }),
  // v6 → v7 (archlens 0.9): objects can point at their code (repository, branch, folder).
  6: (doc) => ({
    ...doc,
    version: 7,
    objects: Array.isArray(doc.objects)
      ? doc.objects.map((o: Record<string, unknown>) => ({
          source: { repo: '', ref: '', path: '' },
          ...o,
        }))
      : doc.objects,
  }),
  // v7 → v8 (archlens 0.10): coloured zones that group systems.
  7: (doc) => ({ ...doc, version: 8, zones: doc.zones ?? [] }),
  // v8 → v9 (archlens 0.11): architecture rules on the landscape.
  8: (doc) => ({
    ...doc,
    version: 9,
    landscape: { rules: [], ...(doc.landscape as Record<string, unknown>) },
  }),
};

/** Bring an older export document up to the current format version. */
export function upgradeExportDocument(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return input;
  let doc = input as Record<string, unknown>;
  if (doc.format !== EXPORT_FORMAT) return doc;
  const version = doc.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return doc;
  if (version > EXPORT_VERSION) {
    throw new ModelError(
      'IMPORT_INVALID',
      `This file was exported by a newer archlens (format v${version}; this version reads up to v${EXPORT_VERSION}). Upgrade archlens to import it.`,
    );
  }
  for (let v = version; v < EXPORT_VERSION; v++) {
    const up = EXPORT_UPGRADERS[v];
    if (!up) throw new ModelError('IMPORT_INVALID', `No upgrade path from export format v${v}`);
    doc = up(doc);
  }
  return doc;
}

/** Parse and validate an export document (shape + referential integrity). Throws ModelError. */
export function parseExportDocument(input: unknown): ExportDocument {
  const parsed = ExportDocumentSchema.safeParse(upgradeExportDocument(input));
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 10)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ModelError(
      'IMPORT_INVALID',
      `Not a valid archlens export: ${issues.join('; ')}`,
      issues,
    );
  }
  const problems = integrityProblems(parsed.data);
  if (problems.length) {
    throw new ModelError(
      'IMPORT_INVALID',
      `Export is inconsistent: ${problems.slice(0, 10).join('; ')}`,
      problems,
    );
  }
  return parsed.data;
}

/** Referential-integrity problems in a snapshot (empty array when consistent). */
export function integrityProblems(s: LandscapeSnapshot): string[] {
  const problems: string[] = [];
  const objects = indexById(s.objects);
  const connections = indexById(s.connections);
  const diagrams = indexById(s.diagrams);
  const seen = new Set<string>();
  const all = [
    s.landscape,
    ...s.objects,
    ...s.connections,
    ...s.diagrams,
    ...s.diagramObjects,
    ...s.diagramConnections,
    ...s.flows,
    ...s.zones,
    ...s.environments,
    ...s.pipelines,
    ...s.deployments,
    ...s.hosts,
    ...s.links,
    ...s.pipelines.flatMap((p) => p.stages),
  ];
  for (const r of all) {
    if (seen.has(r.id)) problems.push(`duplicate id ${r.id}`);
    seen.add(r.id);
  }
  for (const o of s.objects) {
    const parent = o.parentId ? objects.get(o.parentId) : null;
    if (o.parentId && !parent) problems.push(`object ${o.name}: parent ${o.parentId} missing`);
    else if (!isValidParent(o.type, parent)) problems.push(`object ${o.name}: invalid parent`);
  }
  for (const c of s.connections) {
    if (!objects.has(c.originId) || !objects.has(c.targetId)) {
      problems.push(`connection ${c.id}: missing endpoint`);
    }
  }
  for (const d of s.diagrams) {
    if (d.scopeObjectId && !objects.has(d.scopeObjectId)) {
      problems.push(`diagram ${d.name}: scope object missing`);
    }
  }
  for (const p of s.diagramObjects) {
    if (!diagrams.has(p.diagramId) || !objects.has(p.objectId)) {
      problems.push(`placement ${p.id}: missing diagram or object`);
    }
  }
  for (const dc of s.diagramConnections) {
    if (!diagrams.has(dc.diagramId) || !connections.has(dc.connectionId)) {
      problems.push(`diagram connection ${dc.id}: missing diagram or connection`);
    }
  }
  for (const f of s.flows) {
    if (!diagrams.has(f.diagramId)) problems.push(`flow ${f.name}: diagram missing`);
    for (const step of f.steps) {
      if (!connections.has(step.connectionId))
        problems.push(`flow ${f.name}: step connection missing`);
    }
  }
  for (const z of s.zones)
    for (const oid of z.objectIds)
      if (!objects.has(oid)) problems.push(`zone ${z.name}: object ${oid} missing`);
  const environments = indexById(s.environments);
  for (const p of s.pipelines) {
    for (const oid of p.objectIds)
      if (!objects.has(oid)) problems.push(`pipeline ${p.name}: object ${oid} missing`);
    for (const st of p.stages)
      if (st.environmentId && !environments.has(st.environmentId))
        problems.push(`pipeline ${p.name}: stage ${st.name} environment missing`);
  }
  const deploymentKeys = new Set<string>();
  for (const d of s.deployments) {
    if (!environments.has(d.environmentId) || !objects.has(d.objectId))
      problems.push(`deployment ${d.id}: missing environment or object`);
    const key = `${d.environmentId}:${d.objectId}`;
    if (deploymentKeys.has(key))
      problems.push(`deployment ${d.id}: duplicate for object/environment`);
    deploymentKeys.add(key);
  }
  const hosts = indexById(s.hosts);
  for (const h of s.hosts) {
    if (h.parentId && !hosts.has(h.parentId)) problems.push(`host ${h.name}: parent missing`);
    if (h.environmentId && !environments.has(h.environmentId))
      problems.push(`host ${h.name}: environment missing`);
    for (const oid of h.objectIds)
      if (!objects.has(oid)) problems.push(`host ${h.name}: object ${oid} missing`);
    // No cycles in the host tree.
    const seenUp = new Set<string>([h.id]);
    for (
      let p = h.parentId ? hosts.get(h.parentId) : undefined;
      p;
      p = p.parentId ? hosts.get(p.parentId) : undefined
    ) {
      if (seenUp.has(p.id)) {
        problems.push(`host ${h.name}: parent cycle`);
        break;
      }
      seenUp.add(p.id);
    }
  }
  for (const l of s.links)
    if (l.fromObjectId && !objects.has(l.fromObjectId))
      problems.push(`landscape link ${l.id}: object ${l.fromObjectId} missing`);
  return problems;
}

/**
 * Give every record in a snapshot a fresh id (and the new landscape id), rewriting all references.
 * Importing always remaps, so the same file can be imported many times, into any database.
 */
export function remapSnapshot(
  s: LandscapeSnapshot,
  options: { name?: string; newId?: () => string } = {},
): LandscapeSnapshot {
  const newId = options.newId ?? (() => uuidv7());
  const map = new Map<string, string>();
  const id = (old: string): string => {
    let v = map.get(old);
    if (!v) {
      v = newId();
      map.set(old, v);
    }
    return v;
  };
  const ref = (old: string | null): string | null => (old ? id(old) : null);
  const landscapeId = id(s.landscape.id);
  const now = nowIso();
  return {
    landscape: {
      ...s.landscape,
      id: landscapeId,
      name: options.name ?? s.landscape.name,
      rules: s.landscape.rules.map((r) => {
        const own = { ...r, id: newId() };
        if ('allowed' in own) own.allowed = own.allowed.map(id);
        if (own.kind !== 'forbid') return own;
        const sel = (x: RuleSelector) =>
          x.by === 'zone' || x.by === 'object' ? { ...x, value: id(x.value) } : x;
        return { ...own, from: sel(own.from), to: sel(own.to) };
      }),
      createdAt: now,
      updatedAt: now,
    },
    objects: s.objects.map((o) => ({ ...o, id: id(o.id), landscapeId, parentId: ref(o.parentId) })),
    connections: s.connections.map((c) => ({
      ...c,
      id: id(c.id),
      landscapeId,
      originId: id(c.originId),
      targetId: id(c.targetId),
    })),
    diagrams: s.diagrams.map((d) => ({
      ...d,
      id: id(d.id),
      landscapeId,
      scopeObjectId: ref(d.scopeObjectId),
    })),
    diagramObjects: s.diagramObjects.map((p) => ({
      ...p,
      id: id(p.id),
      landscapeId,
      diagramId: id(p.diagramId),
      objectId: id(p.objectId),
    })),
    diagramConnections: s.diagramConnections.map((dc) => ({
      ...dc,
      id: id(dc.id),
      landscapeId,
      diagramId: id(dc.diagramId),
      connectionId: id(dc.connectionId),
    })),
    flows: s.flows.map((f) => ({
      ...f,
      id: id(f.id),
      landscapeId,
      diagramId: id(f.diagramId),
      steps: f.steps.map((st) => ({ ...st, id: id(st.id), connectionId: id(st.connectionId) })),
    })),
    zones: s.zones.map((z) => ({
      ...z,
      id: id(z.id),
      landscapeId,
      objectIds: z.objectIds.map(id),
    })),
    environments: s.environments.map((e) => ({ ...e, id: id(e.id), landscapeId })),
    pipelines: s.pipelines.map((p) => ({
      ...p,
      id: id(p.id),
      landscapeId,
      objectIds: p.objectIds.map(id),
      stages: p.stages.map((st) => ({
        ...st,
        id: id(st.id),
        environmentId: ref(st.environmentId),
      })),
    })),
    deployments: s.deployments.map((d) => ({
      ...d,
      id: id(d.id),
      landscapeId,
      environmentId: id(d.environmentId),
      objectId: id(d.objectId),
    })),
    hosts: s.hosts.map((h) => ({
      ...h,
      id: id(h.id),
      landscapeId,
      parentId: ref(h.parentId),
      environmentId: ref(h.environmentId),
      objectIds: h.objectIds.map(id),
    })),
    // Targets live in other landscapes (or on other instances): their ids stay as they are.
    links: s.links.map((l) => ({
      ...l,
      id: id(l.id),
      landscapeId,
      fromObjectId: ref(l.fromObjectId),
    })),
  };
}
