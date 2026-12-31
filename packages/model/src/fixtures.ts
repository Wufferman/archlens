import { nowIso, uuidv7 } from './ids';
import { childDiagramLevel, DEFAULT_NODE_SIZE } from './rules';
import type {
  Deployment,
  Environment,
  Host,
  HostKind,
  Pipeline,
  Connection,
  ConnectionDirection,
  Diagram,
  DiagramObject,
  Flow,
  LandscapeLink,
  LandscapeSnapshot,
  ModelObject,
  ObjectType,
  Zone,
} from './schemas';

export interface BuilderObjectOptions {
  parent?: ModelObject | null;
  description?: string;
  technologies?: string[];
  external?: boolean;
  tags?: string[];
  links?: { label: string; url: string }[];
  source?: { repo: string; ref?: string; path?: string };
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
      landscape: { id, name, description, rules: [], createdAt: this.now, updatedAt: this.now },
      objects: [],
      connections: [],
      diagrams: [],
      diagramObjects: [],
      diagramConnections: [],
      flows: [],
      zones: [],
      environments: [],
      pipelines: [],
      deployments: [],
      hosts: [],
      links: [],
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
      source: { repo: '', ref: '', path: '', ...opts.source },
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
      bendX: 0,
      bendY: 0,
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

  zone(name: string, color: string, members: ModelObject[], description = ''): Zone {
    const z: Zone = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      name,
      description,
      color,
      objectIds: members.map((o) => o.id),
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.zones.push(z);
    return z;
  }

  environment(name: string, description = ''): Environment {
    const e: Environment = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      name,
      description,
      position: this.snapshot.environments.length,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.environments.push(e);
    return e;
  }

  pipeline(
    name: string,
    options: {
      repository?: string;
      branch?: string;
      provider?: string;
      deployProvider?: string;
      description?: string;
      objects?: ModelObject[];
      stages?: [string, Environment | null, boolean?][];
    } = {},
  ): Pipeline {
    const p: Pipeline = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      name,
      description: options.description ?? '',
      repository: options.repository ?? '',
      branch: options.branch ?? '',
      provider: options.provider ?? '',
      deployProvider: options.deployProvider ?? '',
      objectIds: (options.objects ?? []).map((o) => o.id),
      stages: (options.stages ?? []).map(([stageName, env, manual]) => ({
        id: uuidv7(),
        name: stageName,
        environmentId: env?.id ?? null,
        manual: manual ?? false,
      })),
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.pipelines.push(p);
    return p;
  }

  deployment(
    environment: Environment,
    object: ModelObject,
    details: { url?: string; version?: string; notes?: string } = {},
  ): Deployment {
    const d: Deployment = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      environmentId: environment.id,
      objectId: object.id,
      url: details.url ?? '',
      version: details.version ?? '',
      notes: details.notes ?? '',
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.deployments.push(d);
    return d;
  }

  host(
    name: string,
    details: {
      kind?: HostKind;
      technology?: string;
      provider?: string;
      location?: string;
      url?: string;
      description?: string;
      parent?: Host | null;
      environment?: Environment | null;
      runs?: ModelObject[];
    } = {},
  ): Host {
    const h: Host = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      name,
      description: details.description ?? '',
      kind: details.kind ?? 'server',
      technology: details.technology ?? '',
      provider: details.provider ?? '',
      location: details.location ?? '',
      url: details.url ?? '',
      parentId: details.parent?.id ?? null,
      environmentId: details.environment?.id ?? null,
      objectIds: (details.runs ?? []).map((o) => o.id),
      position: this.snapshot.hosts.length,
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.hosts.push(h);
    return h;
  }

  /** A link from this landscape (optionally from one of its objects) to another landscape. */
  link(
    target: { landscape: { id: string; name: string }; object?: ModelObject | null },
    details: {
      from?: ModelObject | null;
      description?: string;
      technology?: string;
      peerId?: string | null;
    } = {},
  ): LandscapeLink {
    const l: LandscapeLink = {
      id: uuidv7(),
      landscapeId: this.landscapeId,
      fromObjectId: details.from?.id ?? null,
      peerId: details.peerId ?? null,
      targetLandscapeId: target.landscape.id,
      targetObjectId: target.object?.id ?? null,
      targetLandscapeName: target.landscape.name,
      targetObjectName: target.object?.name ?? '',
      description: details.description ?? '',
      technology: details.technology ?? '',
      createdAt: this.now,
      updatedAt: this.now,
    };
    this.snapshot.links.push(l);
    return l;
  }

  build(): LandscapeSnapshot {
    return structuredClone(this.snapshot);
  }
}
