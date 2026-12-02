import { nowIso, uuidv7 } from './ids';
import { childDiagramLevel, DEFAULT_NODE_SIZE } from './rules';
import type {
  Connection,
  ConnectionDirection,
  Diagram,
  DiagramObject,
  Flow,
  LandscapeSnapshot,
  ModelObject,
  ObjectType,
} from './schemas';

export interface BuilderObjectOptions {
  parent?: ModelObject | null;
  description?: string;
  technologies?: string[];
  external?: boolean;
  tags?: string[];
  links?: { label: string; url: string }[];
}

/**
 * Builds a consistent landscape snapshot in memory (pure; no storage). Used for the demo seed and
 * for tests. Mirrors what the core services do: every System/App gets its child diagram.
 */
export class SnapshotBuilder {
  readonly snapshot: LandscapeSnapshot;
  readonly rootDiagram: Diagram;
  private readonly now = nowIso();

  constructor(name = 'Test landscape', description = '') {
    const id = uuidv7();
    this.snapshot = {
      landscape: { id, name, description, createdAt: this.now, updatedAt: this.now },
      objects: [],
      connections: [],
      diagrams: [],
      diagramObjects: [],
      diagramConnections: [],
      flows: [],
    };
    this.rootDiagram = this.diagram('context', null, 'Context');
  }

  get landscapeId(): string {
    return this.snapshot.landscape.id;
  }

  private diagram(level: Diagram['level'], scope: ModelObject | null, name: string): Diagram {
    const d: Diagram = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      level,
      scopeObjectId: scope?.id ?? null,
      name,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.diagrams.push(d);
    return d;
  }

  object(type: ObjectType, name: string, opts: BuilderObjectOptions = {}): ModelObject {
    const o: ModelObject = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      type,
      name,
      description: opts.description ?? '',
      technologies: opts.technologies ?? [],
      parentId: opts.parent?.id ?? null,
      external: opts.external ?? false,
      links: opts.links ?? [],
      tags: opts.tags ?? [],
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.objects.push(o);
    const level = childDiagramLevel(type);
    if (level) this.diagram(level, o, name);
    return o;
  }

  connect(
    origin: ModelObject,
    target: ModelObject,
    description = '',
    technology = '',
    direction: ConnectionDirection = 'outgoing',
  ): Connection {
    const c: Connection = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      originId: origin.id,
      targetId: target.id,
      description,
      technology,
      direction,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.connections.push(c);
    return c;
  }

  diagramOf(object: ModelObject): Diagram {
    const d = this.snapshot.diagrams.find((x) => x.scopeObjectId === object.id);
    if (!d) throw new Error(`${object.name} has no child diagram`);
    return d;
  }

  place(diagram: Diagram, object: ModelObject, x = 0, y = 0): DiagramObject {
    const size = DEFAULT_NODE_SIZE[object.type];
    const p: DiagramObject = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      diagramId: diagram.id,
      objectId: object.id,
      x,
      y,
      w: size.w,
      h: size.h,
    };
    this.snapshot.diagramObjects.push(p);
    return p;
  }

  hide(diagram: Diagram, connection: Connection): void {
    this.snapshot.diagramConnections.push({
      id: uuidv7(),
      landscapeId: this.landscapeId,
      diagramId: diagram.id,
      connectionId: connection.id,
      hidden: true,
    });
  }

  flow(diagram: Diagram, name: string, steps: [Connection, string][], description = ''): Flow {
    const f: Flow = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      diagramId: diagram.id,
      name,
      description,
      steps: steps.map(([c, d]) => ({ id: uuidv7(), connectionId: c.id, description: d })),
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.flows.push(f);
    return f;
  }

  build(): LandscapeSnapshot {
    return structuredClone(this.snapshot);
  }
}
