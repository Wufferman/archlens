import { ModelError } from './errors';
import type {
  Connection,
  Diagram,
  DiagramLevel,
  LandscapeSnapshot,
  ModelObject,
  ObjectType,
} from './schemas';

/** Human labels for C4 object types (used in UI and error messages). */
export const OBJECT_TYPE_LABELS: Record<ObjectType, string> = {
  actor: 'Actor',
  system: 'System',
  app: 'App',
  store: 'Store',
  component: 'Component',
};

export const DIAGRAM_LEVEL_LABELS: Record<DiagramLevel, string> = {
  context: 'Context',
  app: 'App',
  component: 'Component',
};

/** Which parent types an object type may have. `null` means "at the root of the landscape". */
export const VALID_PARENT_TYPES: Record<ObjectType, readonly (ObjectType | null)[]> = {
  actor: [null],
  system: [null],
  app: ['system'],
  store: ['system'],
  component: ['app'],
};

/** Default size of a node on a diagram, per type. */
export const DEFAULT_NODE_SIZE: Record<ObjectType, { w: number; h: number }> = {
  actor: { w: 200, h: 130 },
  system: { w: 240, h: 140 },
  app: { w: 220, h: 130 },
  store: { w: 220, h: 130 },
  component: { w: 200, h: 120 },
};

export type ObjectIndex = Map<string, ModelObject>;

export function indexById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((i) => [i.id, i]));
}

export function isValidParent(type: ObjectType, parent: ModelObject | null | undefined): boolean {
  const allowed = VALID_PARENT_TYPES[type];
  if (!parent) return allowed.includes(null);
  return allowed.includes(parent.type);
}

export function parentRequirement(type: ObjectType): string {
  const allowed = VALID_PARENT_TYPES[type];
  return allowed
    .map((t) => (t === null ? 'the landscape root' : `a ${OBJECT_TYPE_LABELS[t]}`))
    .join(' or ');
}

/** Throws a ModelError when `parent` is not a valid parent for an object of type `type`. */
export function assertValidParent(
  type: ObjectType,
  parent: ModelObject | null | undefined,
  objectId?: string,
): void {
  if (parent && objectId && parent.id === objectId) {
    throw new ModelError('INVALID_PARENT', 'An object cannot be its own parent');
  }
  if (!isValidParent(type, parent)) {
    throw new ModelError(
      'INVALID_PARENT',
      `${OBJECT_TYPE_LABELS[type]} must belong to ${parentRequirement(type)}` +
        (parent ? `, not a ${OBJECT_TYPE_LABELS[parent.type]}` : ''),
    );
  }
}

/** Ancestors of an object, nearest first. Guards against cycles in corrupt data. */
export function ancestorsOf(objectId: string, index: ObjectIndex): ModelObject[] {
  const out: ModelObject[] = [];
  const seen = new Set<string>([objectId]);
  let current = index.get(objectId)?.parentId ?? null;
  while (current && !seen.has(current)) {
    seen.add(current);
    const parent = index.get(current);
    if (!parent) break;
    out.push(parent);
    current = parent.parentId;
  }
  return out;
}

/** All descendants (children, grandchildren, …) of an object. */
export function descendantsOf(objectId: string, objects: readonly ModelObject[]): ModelObject[] {
  const byParent = new Map<string, ModelObject[]>();
  for (const o of objects) {
    if (!o.parentId) continue;
    const list = byParent.get(o.parentId) ?? [];
    list.push(o);
    byParent.set(o.parentId, list);
  }
  const out: ModelObject[] = [];
  const stack = [objectId];
  const seen = new Set<string>([objectId]);
  while (stack.length) {
    const id = stack.pop()!;
    for (const child of byParent.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      stack.push(child.id);
    }
  }
  return out;
}

export function isAncestorOf(
  maybeAncestorId: string,
  objectId: string,
  index: ObjectIndex,
): boolean {
  return ancestorsOf(objectId, index).some((a) => a.id === maybeAncestorId);
}

/** Every System, App and Component gets its own child diagram one level down. */
export function childDiagramLevel(type: ObjectType): DiagramLevel | null {
  switch (type) {
    case 'system':
      return 'app';
    case 'app':
      return 'component';
    default:
      return null;
  }
}

export function hasChildDiagram(type: ObjectType): boolean {
  return childDiagramLevel(type) !== null;
}

/** Object types whose children are shown on a diagram at `level`. */
export function scopeTypeForLevel(level: DiagramLevel): ObjectType | null {
  return level === 'app' ? 'system' : level === 'component' ? 'app' : null;
}

/** Explain why `obj` cannot be placed on `diagram`, or return null when it can. */
export function placementProblem(
  obj: ModelObject,
  diagram: Diagram,
  index: ObjectIndex,
): string | null {
  if (obj.landscapeId !== diagram.landscapeId) return 'Object belongs to a different landscape';
  const label = OBJECT_TYPE_LABELS[obj.type];
  if (diagram.level === 'context') {
    return obj.type === 'actor' || obj.type === 'system'
      ? null
      : `${label}s are shown on App or Component diagrams, not on the Context diagram`;
  }
  const scopeId = diagram.scopeObjectId;
  if (!scopeId) return 'Diagram has no scope object';
  if (obj.id === scopeId) return 'An object cannot be placed on its own diagram';
  if (isAncestorOf(obj.id, scopeId, index)) {
    return 'The object that contains this diagram cannot be placed on it';
  }
  if (diagram.level === 'app' && obj.type === 'component') {
    return 'Components are shown on Component diagrams';
  }
  return null;
}

export function canPlaceOnDiagram(obj: ModelObject, diagram: Diagram, index: ObjectIndex): boolean {
  return placementProblem(obj, diagram, index) === null;
}

/**
 * The parent a new object of `type` gets when created directly on `diagram`.
 * Throws when that type cannot be created on that diagram.
 */
export function defaultParentForNewObject(
  type: ObjectType,
  diagram: Diagram,
  index: ObjectIndex,
): string | null {
  if (type === 'actor' || type === 'system') return null;
  const scope = diagram.scopeObjectId ? index.get(diagram.scopeObjectId) : undefined;
  if (type === 'app' || type === 'store') {
    if (diagram.level === 'app' && scope) return scope.id;
    if (diagram.level === 'component' && scope?.parentId) return scope.parentId;
  }
  if (type === 'component' && diagram.level === 'component' && scope) return scope.id;
  throw new ModelError(
    'INVALID_PLACEMENT',
    `A new ${OBJECT_TYPE_LABELS[type]} cannot be created on a ${DIAGRAM_LEVEL_LABELS[diagram.level]} diagram`,
  );
}

/** Which object types the "add" toolbar offers on a diagram at this level. */
export function creatableTypes(level: DiagramLevel): ObjectType[] {
  switch (level) {
    case 'context':
      return ['actor', 'system'];
    case 'app':
      return ['actor', 'system', 'app', 'store'];
    case 'component':
      return ['actor', 'system', 'app', 'store', 'component'];
  }
}

/** Throws when a connection between origin and target would be invalid. */
export function assertValidConnection(
  originId: string,
  targetId: string,
  index: ObjectIndex,
  landscapeId?: string,
): void {
  const origin = index.get(originId);
  const target = index.get(targetId);
  if (!origin) throw new ModelError('INVALID_CONNECTION', `Origin object ${originId} not found`);
  if (!target) throw new ModelError('INVALID_CONNECTION', `Target object ${targetId} not found`);
  if (origin.id === target.id) {
    throw new ModelError('INVALID_CONNECTION', 'An object cannot connect to itself');
  }
  if (
    origin.landscapeId !== target.landscapeId ||
    (landscapeId && origin.landscapeId !== landscapeId)
  ) {
    throw new ModelError('INVALID_CONNECTION', 'Both ends must be in the same landscape');
  }
  if (isAncestorOf(origin.id, target.id, index) || isAncestorOf(target.id, origin.id, index)) {
    throw new ModelError(
      'INVALID_CONNECTION',
      'An object cannot connect to its own parent or child; connect the parts instead',
    );
  }
}

export function connectionsTouching(
  objectIds: ReadonlySet<string>,
  connections: readonly Connection[],
): Connection[] {
  return connections.filter((c) => objectIds.has(c.originId) || objectIds.has(c.targetId));
}

/** Display title of a diagram: scoped diagrams follow the (possibly renamed) scope object. */
export function diagramTitle(diagram: Diagram, index: ObjectIndex): string {
  if (diagram.scopeObjectId) {
    const scope = index.get(diagram.scopeObjectId);
    if (scope) return scope.name;
  }
  return diagram.name;
}

/** Breadcrumb trail from the root context diagram down to `diagram`. */
export function diagramPath(
  diagram: Diagram,
  snapshot: Pick<LandscapeSnapshot, 'objects' | 'diagrams'>,
): Diagram[] {
  const index = indexById(snapshot.objects);
  const byScope = new Map(snapshot.diagrams.map((d) => [d.scopeObjectId ?? '', d]));
  const trail: Diagram[] = [diagram];
  if (diagram.scopeObjectId) {
    for (const a of ancestorsOf(diagram.scopeObjectId, index)) {
      const d = byScope.get(a.id);
      if (d) trail.unshift(d);
    }
    const root = byScope.get('');
    if (root && root.id !== diagram.id) trail.unshift(root);
  }
  return trail;
}

/** The diagram that zooms into `objectId`, if it has one. */
export function childDiagramOf(
  objectId: string,
  diagrams: readonly Diagram[],
): Diagram | undefined {
  return diagrams.find((d) => d.scopeObjectId === objectId);
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The free position closest to `at` (top-left) for a box of `size`, so that new objects never
 * land on top of existing ones. Searches rings of grid positions around `at`.
 */
export function freeSpotNear(
  at: { x: number; y: number },
  size: { w: number; h: number },
  taken: readonly Rect[],
  gap = 40,
  /** Prefer spots fully inside this area (e.g. the visible part of the canvas). */
  within?: Rect,
): { x: number; y: number } {
  const inside = (x: number, y: number) =>
    !within ||
    (x >= within.x &&
      y >= within.y &&
      x + size.w <= within.x + within.w &&
      y + size.h <= within.y + within.h);
  const overlaps = (x: number, y: number) =>
    taken.some(
      (r) =>
        x < r.x + r.w + gap &&
        x + size.w + gap > r.x &&
        y < r.y + r.h + gap &&
        y + size.h + gap > r.y,
    );
  if (!overlaps(at.x, at.y) && inside(at.x, at.y)) return at;
  let fallback: { x: number; y: number } | null = null;
  const stepX = size.w / 2 + gap;
  const stepY = size.h / 2 + gap;
  for (let ring = 1; ring <= 40; ring++) {
    const candidates: { x: number; y: number; d: number }[] = [];
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const x = at.x + i * stepX;
        const y = at.y + j * stepY;
        candidates.push({ x, y, d: Math.hypot(i * stepX, j * stepY) });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (const c of candidates) {
      if (overlaps(c.x, c.y)) continue;
      if (inside(c.x, c.y)) return { x: Math.round(c.x), y: Math.round(c.y) };
      fallback ??= { x: Math.round(c.x), y: Math.round(c.y) };
    }
  }
  return fallback ?? at;
}
