import { ModelError } from './errors';
import { uuidv7, nowIso } from './ids';
import { isValidParent, indexById } from './rules';
import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  ExportDocumentSchema,
  type ExportDocument,
  type LandscapeSnapshot,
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
  };
}

/** Parse and validate an export document (shape + referential integrity). Throws ModelError. */
export function parseExportDocument(input: unknown): ExportDocument {
  const parsed = ExportDocumentSchema.safeParse(input);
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
  };
}
