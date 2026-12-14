/**
 * UML views of the model. Nothing here is stored: every UML diagram is derived from the objects,
 * connections, flows and hosts that already exist, so it stays correct as the model changes.
 *
 *  - Sequence diagrams (and System Sequence Diagrams) from a flow's steps, or inferred from the
 *    connections by walking the call chain from an actor or object.
 *  - Use case diagrams: a system as the subject, its flows and the actor-facing connections as
 *    use cases, and who takes part in each.
 *  - Component diagrams: the parts of a system or app with provided interfaces (one per
 *    technology) and the dependencies on them.
 *  - Deployment diagrams: the hosts of one environment as nested nodes, with what runs on each
 *    and the communication paths between them.
 *
 * Each diagram also has a PlantUML rendering (and sequences a Mermaid one) for docs and wikis.
 */
import { ancestorsOf, descendantsOf, indexById, type ObjectIndex } from './rules';
import { isAsyncConnection, hostEnvironmentId } from './impact';
import { sortEnvironments } from './delivery';
import type {
  Connection,
  Diagram,
  Flow,
  Host,
  HostKind,
  LandscapeSnapshot,
  ModelObject,
  ObjectType,
} from './schemas';

export const UML_KINDS = ['sequence', 'usecase', 'component', 'deployment'] as const;
export type UmlKind = (typeof UML_KINDS)[number];

export const UML_KIND_LABELS: Record<UmlKind, string> = {
  sequence: 'Sequence',
  usecase: 'Use case',
  component: 'Component',
  deployment: 'Deployment',
};

/** What each kind answers, shown next to the switcher. */
export const UML_KIND_HINTS: Record<UmlKind, string> = {
  sequence: 'Who calls whom, in what order',
  usecase: 'Who uses the system, and for what',
  component: 'Parts, the interfaces they offer and what depends on them',
  deployment: 'Where everything runs, per environment',
};

// ---------------------------------------------------------------------------
// Shared: which box represents an object at a chosen depth.
// ---------------------------------------------------------------------------

/**
 * The object that stands for `objectId` when only the objects in `expanded` are opened up:
 * starting at its root ancestor, step one level down while the current object is expanded.
 * With nothing expanded every object is represented by its system (or actor); expanding a
 * system shows its apps and stores; expanding an app too shows its components.
 */
export function representativeAt(
  objectId: string,
  expanded: ReadonlySet<string>,
  index: ObjectIndex,
): string | null {
  if (!index.has(objectId)) return null;
  const chain = [
    ...ancestorsOf(objectId, index)
      .reverse()
      .map((o) => o.id),
    objectId,
  ];
  let i = 0;
  while (i < chain.length - 1 && expanded.has(chain[i]!)) i++;
  return chain[i]!;
}

/** The object and its ancestors, nearest last; expanding all of them shows it as itself. */
function chainOf(objectId: string, index: ObjectIndex): string[] {
  return [...ancestorsOf(objectId, index).map((o) => o.id), objectId];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

// ---------------------------------------------------------------------------
// Sequence diagrams
// ---------------------------------------------------------------------------

/**
 * How much of the inside of systems a sequence diagram shows.
 *  - `system`: a System Sequence Diagram: every system is a black box, only what crosses its
 *    edge (actors and other systems) is shown.
 *  - `diagram`: the depth of the diagram the flow belongs to (e.g. the apps of the Webshop).
 *  - `detail`: every step between the exact objects it connects.
 */
export const SEQUENCE_DEPTHS = ['system', 'diagram', 'detail'] as const;
export type SequenceDepth = (typeof SEQUENCE_DEPTHS)[number];

export const SEQUENCE_DEPTH_LABELS: Record<SequenceDepth, string> = {
  system: 'System (SSD)',
  diagram: 'As on its diagram',
  detail: 'Full detail',
};

export interface SequenceParticipant {
  id: string;
  name: string;
  type: ObjectType;
  external: boolean;
}

export interface SequenceMessage {
  id: string;
  from: string;
  to: string;
  label: string;
  technology: string;
  /** Messaging, events, email: drawn with an open arrowhead. */
  async: boolean;
  /** A reply to an earlier call (dashed line); only in sequences inferred from connections. */
  reply: boolean;
  /** Both ends fall inside the same participant at this depth. */
  internal: boolean;
  /** The model connection(s) this message stands for (empty for replies). */
  connectionIds: string[];
  /** 0-based index of the flow step, when the sequence comes from a flow. */
  step?: number;
  /** How deep in the call chain (inferred sequences), for activation bars. */
  depth: number;
}

export interface SequenceDiagram {
  title: string;
  /** `flow`: the steps of a flow, in order. `inferred`: walked along the connections. */
  source: 'flow' | 'inferred';
  flowId?: string;
  startId?: string;
  depth: SequenceDepth;
  participants: SequenceParticipant[];
  messages: SequenceMessage[];
  /** Steps whose connection no longer exists. */
  missingSteps: number;
}

export interface SequenceOptions {
  depth?: SequenceDepth;
  /** Keep messages whose both ends fall inside one participant (shown as self-calls). */
  includeInternal?: boolean;
}

function expandedFor(
  depth: SequenceDepth,
  connections: readonly Connection[],
  index: ObjectIndex,
  diagram: Diagram | undefined,
): Set<string> {
  if (depth === 'system') return new Set();
  if (depth === 'diagram') {
    if (!diagram?.scopeObjectId) return new Set();
    return new Set(chainOf(diagram.scopeObjectId, index));
  }
  const out = new Set<string>();
  for (const c of connections) {
    for (const id of [c.originId, c.targetId]) {
      for (const a of ancestorsOf(id, index)) out.add(a.id);
    }
  }
  return out;
}

function participantOf(o: ModelObject): SequenceParticipant {
  return { id: o.id, name: o.name, type: o.type, external: o.external };
}

/** Lifelines in a readable order: actors first, then in order of first appearance. */
function orderParticipants(
  ids: string[],
  index: ObjectIndex,
  start?: string,
): SequenceParticipant[] {
  const seen = [...new Set(ids)];
  const rank = (id: string) => {
    const o = index.get(id)!;
    if (id === start) return 0;
    if (o.type === 'actor') return 1;
    return 2;
  };
  return seen
    .map((id, i) => ({ id, i }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i)
    .map(({ id }) => participantOf(index.get(id)!));
}

/** A sequence diagram from the steps of a flow, at the chosen depth. */
export function sequenceFromFlow(
  snapshot: LandscapeSnapshot,
  flowId: string,
  opts: SequenceOptions = {},
): SequenceDiagram | null {
  const flow = snapshot.flows.find((f) => f.id === flowId);
  if (!flow) return null;
  const depth = opts.depth ?? 'system';
  const index = indexById(snapshot.objects);
  const conns = indexById(snapshot.connections);
  const diagram = snapshot.diagrams.find((d) => d.id === flow.diagramId);
  const used = flow.steps.flatMap((s) => {
    const c = conns.get(s.connectionId);
    return c ? [c] : [];
  });
  const expanded = expandedFor(depth, used, index, diagram);
  const messages: SequenceMessage[] = [];
  let missing = 0;
  flow.steps.forEach((step, i) => {
    const c = conns.get(step.connectionId);
    if (!c) {
      missing++;
      return;
    }
    const from = representativeAt(c.originId, expanded, index);
    const to = representativeAt(c.targetId, expanded, index);
    if (!from || !to) return;
    const internal = from === to;
    if (internal && !opts.includeInternal) return;
    messages.push({
      id: `${flow.id}:${step.id}`,
      from,
      to,
      label: step.description || c.description || 'calls',
      technology: c.technology,
      async: isAsyncConnection(c),
      reply: false,
      internal,
      connectionIds: [c.id],
      step: i,
      depth: 0,
    });
  });
  const participants = orderParticipants(
    messages.flatMap((m) => [m.from, m.to]),
    index,
  );
  return {
    title: flow.name,
    source: 'flow',
    flowId: flow.id,
    depth,
    participants,
    messages,
    missingSteps: missing,
  };
}

export interface InferredSequenceOptions extends SequenceOptions {
  /** Add a dashed reply after each synchronous call returns. Default true. */
  replies?: boolean;
  /** Stop after this many calls (big landscapes). Default 60. */
  maxCalls?: number;
}

/**
 * A sequence inferred from the connections: start at an object (usually an actor), follow its
 * outgoing connections depth-first, each connection once, the way a request travels through the
 * system. Calls lifted onto the same pair of lifelines one after another are merged.
 * Asynchronous connections do not wait for a reply, so they get none.
 */
export function inferSequence(
  snapshot: LandscapeSnapshot,
  startId: string,
  opts: InferredSequenceOptions = {},
): SequenceDiagram | null {
  const index = indexById(snapshot.objects);
  const start = index.get(startId);
  if (!start) return null;
  const depth = opts.depth ?? 'system';
  const replies = opts.replies ?? true;
  const maxCalls = opts.maxCalls ?? 60;

  // Outgoing connections per object; a connection leaving a box also leaves its parents
  // (a request to the Webshop enters through whichever of its parts is called).
  const outgoing = new Map<string, Connection[]>();
  const add = (from: string, c: Connection) => {
    const list = outgoing.get(from) ?? [];
    list.push(c);
    outgoing.set(from, list);
  };
  for (const c of snapshot.connections) {
    add(c.originId, c);
    if (c.direction === 'bidirectional') add(c.targetId, c);
  }
  // Who picks up what is sent to a queue or topic: the async connections pointing at it
  // ("Payment Worker consumes OrderPlaced from the Order Queue").
  const consumers = new Map<string, Connection[]>();
  for (const c of snapshot.connections) {
    if (!isAsyncConnection(c) || c.direction === 'bidirectional') continue;
    const list = consumers.get(c.targetId) ?? [];
    list.push(c);
    consumers.set(c.targetId, list);
  }
  const subtree = (id: string) => [id, ...descendantsOf(id, snapshot.objects).map((o) => o.id)];

  const visited = new Set<string>();
  const raw: { c: Connection; from: string; to: string; depth: number; reply: boolean }[] = [];
  let calls = 0;
  const walk = (objectId: string, level: number, entered: Set<string>) => {
    for (const c of outgoing.get(objectId) ?? []) {
      if (calls >= maxCalls) return;
      if (visited.has(c.id)) continue;
      visited.add(c.id);
      const reversed = c.direction === 'bidirectional' && c.targetId === objectId;
      const from = reversed ? c.targetId : c.originId;
      const to = reversed ? c.originId : c.targetId;
      // Do not loop back into a box already on the call stack.
      if (entered.has(to)) continue;
      calls++;
      raw.push({ c, from, to, depth: level, reply: false });
      const target = index.get(to);
      // Actors and external systems end a chain: we cannot see what happens inside them.
      if (target && target.type !== 'actor' && !target.external) {
        const next = new Set(entered).add(to);
        walk(to, level + 1, next);
      }
      if (replies && !isAsyncConnection(c) && target?.type !== 'actor') {
        raw.push({ c, from: to, to: from, depth: level, reply: true });
      }
      // A message put on a queue or topic travels on to whoever consumes it.
      if (isAsyncConnection(c) && target?.type === 'store') {
        for (const k of consumers.get(to) ?? []) {
          if (calls >= maxCalls) return;
          if (visited.has(k.id) || entered.has(k.originId) || k.originId === from) continue;
          visited.add(k.id);
          calls++;
          raw.push({ c: k, from: to, to: k.originId, depth: level, reply: false });
          walk(k.originId, level + 1, new Set(entered).add(to).add(k.originId));
        }
      }
    }
  };
  // Start from the object and, for a system or app, from every part inside it that is
  // called from outside, so "what does the Webshop do" reads as a story.
  for (const id of subtree(startId)) walk(id, 0, new Set([id]));

  const used = raw.map((r) => r.c);
  const expanded =
    depth === 'diagram'
      ? new Set(
          used.flatMap((c) =>
            [c.originId, c.targetId].flatMap((id) =>
              chainOf(id, index).filter((x) => index.get(x)?.type === 'system'),
            ),
          ),
        )
      : expandedFor(depth, used, index, undefined);
  const messages: SequenceMessage[] = [];
  const labels = new Map<SequenceMessage, string[]>();
  for (const r of raw) {
    const from = representativeAt(r.from, expanded, index);
    const to = representativeAt(r.to, expanded, index);
    if (!from || !to) continue;
    const internal = from === to;
    if (internal && !opts.includeInternal) continue;
    const prev = messages[messages.length - 1];
    // Merge consecutive calls that look the same at this depth (lifted onto one pair).
    if (prev && prev.from === from && prev.to === to && prev.reply === r.reply) {
      if (!r.reply) {
        prev.connectionIds.push(r.c.id);
        const l = labels.get(prev)!;
        if (r.c.description && !l.includes(r.c.description)) l.push(r.c.description);
        prev.label = l.length <= 1 ? (l[0] ?? 'calls') : `${l[0]} (+${l.length - 1} more)`;
        if (r.c.technology && !prev.technology.split(', ').includes(r.c.technology)) {
          prev.technology = prev.technology
            ? `${prev.technology}, ${r.c.technology}`
            : r.c.technology;
        }
        prev.async &&= isAsyncConnection(r.c);
      }
      continue;
    }
    const m: SequenceMessage = {
      id: `${r.c.id}:${r.reply ? 'reply' : 'call'}:${messages.length}`,
      from,
      to,
      label: r.reply ? '' : r.c.description || 'calls',
      technology: r.reply ? '' : r.c.technology,
      async: !r.reply && isAsyncConnection(r.c),
      reply: r.reply,
      internal,
      connectionIds: r.reply ? [] : [r.c.id],
      depth: r.depth,
    };
    labels.set(m, r.c.description ? [r.c.description] : []);
    messages.push(m);
  }
  // Replies that end up right after their call with nothing in between carry no information
  // at this depth beyond "returns": keep them, they read naturally. Drop replies whose call was
  // merged away (no matching earlier call on the reversed pair).
  const cleaned = messages.filter((m, i) => {
    if (!m.reply) return true;
    return messages.slice(0, i).some((p) => !p.reply && p.from === m.to && p.to === m.from);
  });
  const startRep = representativeAt(start.id, expanded, index) ?? start.id;
  const ids = cleaned.flatMap((m) => [m.from, m.to]);
  return {
    title: `What happens from ${start.name}`,
    source: 'inferred',
    startId: start.id,
    depth,
    participants: orderParticipants(ids.length ? ids : [startRep], index, startRep),
    messages: cleaned,
    missingSteps: 0,
  };
}

/** Flows that involve an object (a step starts or ends in it or inside it). */
export function flowsTouching(snapshot: LandscapeSnapshot, objectId: string): Flow[] {
  const inside = new Set([objectId, ...descendantsOf(objectId, snapshot.objects).map((o) => o.id)]);
  const conns = indexById(snapshot.connections);
  return snapshot.flows.filter((f) =>
    f.steps.some((s) => {
      const c = conns.get(s.connectionId);
      return c && (inside.has(c.originId) || inside.has(c.targetId));
    }),
  );
}

// ---------------------------------------------------------------------------
// Use case diagrams
// ---------------------------------------------------------------------------

export interface UseCaseActor {
  id: string;
  name: string;
  type: ObjectType;
  external: boolean;
  /** Primary actors start interactions (left); secondary ones are called by the system (right). */
  role: 'primary' | 'secondary';
}

export interface UseCase {
  id: string;
  name: string;
  description: string;
  /** Where it comes from: a flow, or connections between an actor and the system. */
  source: 'flow' | 'connection';
  flowId?: string;
  connectionIds: string[];
}

export interface UseCaseLink {
  actorId: string;
  useCaseId: string;
}

export interface UseCaseDiagram {
  title: string;
  subject: { id: string; name: string } | null;
  actors: UseCaseActor[];
  useCases: UseCase[];
  links: UseCaseLink[];
}

/** Systems in a sensible order for pickers: internal ones with the most connections first. */
export function systemsByRelevance(snapshot: LandscapeSnapshot): ModelObject[] {
  const index = indexById(snapshot.objects);
  const count = new Map<string, number>();
  for (const c of snapshot.connections) {
    for (const id of [c.originId, c.targetId]) {
      const root = representativeAt(id, new Set(), index);
      if (root) count.set(root, (count.get(root) ?? 0) + 1);
    }
  }
  return snapshot.objects
    .filter((o) => o.type === 'system')
    .sort(
      (a, b) =>
        Number(a.external) - Number(b.external) ||
        (count.get(b.id) ?? 0) - (count.get(a.id) ?? 0) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * A use case diagram with one system as the subject. Its use cases are the flows that involve
 * it, plus what actors do with it directly (the description of each actor → system connection
 * not already told by a flow). Actors who start an interaction are primary; the systems and
 * people the subject reaches out to are secondary.
 */
export function computeUseCaseDiagram(
  snapshot: LandscapeSnapshot,
  systemId: string,
): UseCaseDiagram | null {
  const index = indexById(snapshot.objects);
  const subject = index.get(systemId);
  if (!subject) return null;
  const inside = new Set([
    subject.id,
    ...descendantsOf(subject.id, snapshot.objects).map((o) => o.id),
  ]);
  const root = (id: string) => representativeAt(id, new Set(), index);
  const conns = indexById(snapshot.connections);

  const actors = new Map<string, UseCaseActor>();
  const role = (id: string, r: UseCaseActor['role']) => {
    const o = index.get(id);
    if (!o || inside.has(id)) return;
    const existing = actors.get(id);
    // Primary wins: someone who starts an interaction is primary even if also called.
    if (existing && (existing.role === 'primary' || r === 'secondary')) return;
    actors.set(id, { id, name: o.name, type: o.type, external: o.external, role: r });
  };
  const useCases: UseCase[] = [];
  const links: UseCaseLink[] = [];
  const link = (actorId: string, useCaseId: string) => {
    if (!links.some((l) => l.actorId === actorId && l.useCaseId === useCaseId)) {
      links.push({ actorId, useCaseId });
    }
  };
  const told = new Set<string>();

  for (const flow of flowsTouching(snapshot, subject.id)) {
    const uc: UseCase = {
      id: `flow:${flow.id}`,
      name: flow.name,
      description: flow.description,
      source: 'flow',
      flowId: flow.id,
      connectionIds: [],
    };
    let first = true;
    for (const step of flow.steps) {
      const c = conns.get(step.connectionId);
      if (!c) continue;
      uc.connectionIds.push(c.id);
      told.add(c.id);
      const from = root(c.originId);
      const to = root(c.targetId);
      const fromInside = inside.has(c.originId);
      const toInside = inside.has(c.targetId);
      if (from && !fromInside) {
        // The one who starts the flow is primary; anyone else calling in is too.
        role(from, first || toInside ? 'primary' : 'secondary');
        link(from, uc.id);
      }
      if (to && !toInside) {
        role(to, index.get(to)?.type === 'actor' && !fromInside ? 'primary' : 'secondary');
        link(to, uc.id);
      }
      first = false;
    }
    useCases.push(uc);
  }

  // Direct use: actors (people) and outside systems calling into the subject.
  for (const c of snapshot.connections) {
    if (told.has(c.id)) continue;
    const fromInside = inside.has(c.originId);
    const toInside = inside.has(c.targetId);
    if (fromInside === toInside) continue;
    const outsideId = fromInside ? c.targetId : c.originId;
    const outside = root(outsideId);
    if (!outside) continue;
    const callsIn = toInside || c.direction === 'bidirectional';
    if (callsIn) {
      const name = c.description || `Uses ${subject.name}`;
      const key = `conn:${outside}:${name.toLowerCase()}`;
      let uc = useCases.find((u) => u.id === key);
      if (!uc) {
        uc = { id: key, name, description: '', source: 'connection', connectionIds: [] };
        useCases.push(uc);
      }
      uc.connectionIds.push(c.id);
      role(outside, 'primary');
      link(outside, uc.id);
    } else {
      // The subject calls out: the outside system supports the subject's use cases.
      role(outside, 'secondary');
    }
  }
  // Secondary actors not tied to any use case support the ones that lead to them.
  for (const a of actors.values()) {
    if (links.some((l) => l.actorId === a.id)) continue;
    for (const uc of useCases) {
      const reaches = snapshot.connections.some(
        (c) => inside.has(c.originId) && root(c.targetId) === a.id && uc.source === 'connection',
      );
      if (reaches) link(a.id, uc.id);
    }
    if (!links.some((l) => l.actorId === a.id) && useCases.length) {
      // Supports the subject in general: attach to every use case is noisy; attach to the first.
      link(a.id, useCases[0]!.id);
    }
  }
  const ordered = [...actors.values()].sort(
    (a, b) =>
      Number(a.type !== 'actor') - Number(b.type !== 'actor') || a.name.localeCompare(b.name),
  );
  return {
    title: `${subject.name}: use cases`,
    subject: { id: subject.id, name: subject.name },
    actors: ordered,
    useCases,
    links,
  };
}

// ---------------------------------------------------------------------------
// Component diagrams
// ---------------------------------------------------------------------------

export interface UmlComponent {
  id: string;
  name: string;
  type: ObjectType;
  external: boolean;
  technologies: string[];
  /** Inside the scope (drawn inside its frame) or a neighbour outside it. */
  inside: boolean;
  /** UML keyword shown above the name. */
  stereotype: string;
}

export interface UmlInterface {
  id: string;
  /** The component that provides it. */
  ownerId: string;
  name: string;
}

export interface UmlDependency {
  id: string;
  from: string;
  /** An interface id, or a component id for dependencies on people. */
  to: string;
  label: string;
  connectionIds: string[];
  async: boolean;
}

export interface ComponentDiagram {
  title: string;
  scope: { id: string; name: string; type: ObjectType } | null;
  components: UmlComponent[];
  interfaces: UmlInterface[];
  dependencies: UmlDependency[];
}

const STEREOTYPE: Record<ObjectType, string> = {
  actor: 'actor',
  system: 'subsystem',
  app: 'component',
  store: 'database',
  component: 'component',
};

/** "JSON/HTTPS" → "JSON/HTTPS"; empty → "<Name> API". */
function interfaceName(owner: ModelObject, technology: string): string {
  const t = technology.trim();
  return t || `${owner.name} API`;
}

/**
 * A component diagram of the parts inside `scopeId` (a system's apps and stores, or an app's
 * components), or of every system when `scopeId` is null. Each part provides one interface per
 * technology it is called with; callers depend on that interface. Neighbours outside the scope
 * that talk to its parts are shown around it.
 */
export function componentDiagram(
  snapshot: LandscapeSnapshot,
  scopeId: string | null,
): ComponentDiagram | null {
  const index = indexById(snapshot.objects);
  const scope = scopeId ? index.get(scopeId) : null;
  if (scopeId && !scope) return null;
  const expanded = new Set(scope ? chainOf(scope.id, index) : []);
  const insideIds = new Set(
    scope ? snapshot.objects.filter((o) => o.parentId === scope.id).map((o) => o.id) : [],
  );
  if (!scope) for (const o of snapshot.objects) if (o.type === 'system') insideIds.add(o.id);

  const components = new Map<string, UmlComponent>();
  const addComponent = (id: string) => {
    if (components.has(id)) return;
    const o = index.get(id)!;
    components.set(id, {
      id,
      name: o.name,
      type: o.type,
      external: o.external,
      technologies: o.technologies,
      inside: insideIds.has(id),
      stereotype: o.external && o.type === 'system' ? 'external system' : STEREOTYPE[o.type],
    });
  };
  for (const id of insideIds) addComponent(id);

  const interfaces = new Map<string, UmlInterface>();
  const deps = new Map<string, UmlDependency>();
  for (const c of snapshot.connections) {
    const ends: [string, string][] = [[c.originId, c.targetId]];
    if (c.direction === 'bidirectional') ends.push([c.targetId, c.originId]);
    for (const [o, t] of ends) {
      const from = representativeAt(o, expanded, index);
      const to = representativeAt(t, expanded, index);
      if (!from || !to || from === to) continue;
      // Only what touches the scope's parts (or, with no scope, everything between systems).
      if (!insideIds.has(from) && !insideIds.has(to)) continue;
      if (scope && (from === scope.id || to === scope.id)) continue;
      addComponent(from);
      addComponent(to);
      const target = index.get(to)!;
      let toId = to;
      if (target.type !== 'actor') {
        const name = interfaceName(target, c.technology);
        const iid = `${to}:${name.toLowerCase()}`;
        if (!interfaces.has(iid)) interfaces.set(iid, { id: iid, ownerId: to, name });
        toId = iid;
      }
      const key = `${from}->${toId}`;
      const d = deps.get(key);
      if (d) {
        d.connectionIds.push(c.id);
        if (c.description && d.label !== c.description) d.label = `${d.connectionIds.length} uses`;
        d.async &&= isAsyncConnection(c);
      } else {
        deps.set(key, {
          id: key,
          from,
          to: toId,
          label: c.description,
          connectionIds: [c.id],
          async: isAsyncConnection(c),
        });
      }
    }
  }
  const list = [...components.values()].sort(
    (a, b) => Number(b.inside) - Number(a.inside) || byName(a, b),
  );
  return {
    title: scope ? `${scope.name}: components` : `${snapshot.landscape.name}: systems`,
    scope: scope ? { id: scope.id, name: scope.name, type: scope.type } : null,
    components: list,
    interfaces: [...interfaces.values()],
    dependencies: [...deps.values()],
  };
}

// ---------------------------------------------------------------------------
// Deployment diagrams
// ---------------------------------------------------------------------------

export const HOST_STEREOTYPES: Record<HostKind, string> = {
  server: 'device',
  vm: 'virtual machine',
  nas: 'device',
  cluster: 'execution environment',
  'container-runtime': 'execution environment',
  'cloud-service': 'cloud service',
  'web-hosting': 'execution environment',
  serverless: 'execution environment',
  'database-service': 'database service',
  network: 'network',
  other: 'node',
};

export interface DeploymentNode {
  id: string;
  name: string;
  kind: HostKind;
  stereotype: string;
  technology: string;
  provider: string;
  location: string;
  parentId: string | null;
  /** Shared by every environment (no environment of its own or its parents'). */
  shared: boolean;
}

export interface DeploymentArtifact {
  /** `${hostId}:${objectId}`: the same app can run on several hosts. */
  id: string;
  objectId: string;
  nodeId: string;
  name: string;
  type: ObjectType;
  version: string;
}

export interface CommunicationPath {
  id: string;
  /** Node or external element ids. */
  from: string;
  to: string;
  technologies: string[];
  connectionIds: string[];
}

export interface DeploymentDiagram {
  title: string;
  environment: { id: string; name: string } | null;
  nodes: DeploymentNode[];
  artifacts: DeploymentArtifact[];
  /** Things called from what runs here but not placed on any host in it (external services). */
  externals: { id: string; name: string; type: ObjectType }[];
  paths: CommunicationPath[];
  /** Apps and stores the environment runs (by pipelines or deployments) that are on no host. */
  unplaced: { id: string; name: string }[];
}

/**
 * A deployment diagram for one environment (or, with null, for hosts that belong to no
 * environment). Hosts of the environment and shared hosts become nested nodes, the apps and
 * stores on them artifacts, and the connections between what runs on different hosts become
 * communication paths between the innermost hosts.
 */
export function deploymentDiagram(
  snapshot: LandscapeSnapshot,
  environmentId: string | null,
): DeploymentDiagram {
  const index = indexById(snapshot.objects);
  const hosts = indexById(snapshot.hosts);
  const env = environmentId
    ? (snapshot.environments.find((e) => e.id === environmentId) ?? null)
    : null;
  const envOf = (h: Host) => hostEnvironmentId(h, hosts);
  const included = snapshot.hosts.filter((h) => {
    const e = envOf(h);
    return e === null || e === environmentId;
  });
  const includedIds = new Set(included.map((h) => h.id));
  const nodes: DeploymentNode[] = included
    .sort((a, b) => a.position - b.position || byName(a, b))
    .map((h) => ({
      id: h.id,
      name: h.name,
      kind: h.kind,
      stereotype: HOST_STEREOTYPES[h.kind],
      technology: h.technology,
      provider: h.provider,
      location: h.location,
      parentId: h.parentId && includedIds.has(h.parentId) ? h.parentId : null,
      shared: envOf(h) === null,
    }));

  const versions = new Map(
    snapshot.deployments
      .filter((d) => d.environmentId === environmentId)
      .map((d) => [d.objectId, d.version]),
  );
  const artifacts: DeploymentArtifact[] = [];
  /** object id (and every object inside it) → the hosts it runs on. */
  const hostsOf = new Map<string, string[]>();
  for (const h of included) {
    for (const oid of h.objectIds) {
      const o = index.get(oid);
      if (!o) continue;
      artifacts.push({
        id: `${h.id}:${oid}`,
        objectId: oid,
        nodeId: h.id,
        name: o.name,
        type: o.type,
        version: versions.get(oid) ?? '',
      });
      for (const x of [o, ...descendantsOf(o.id, snapshot.objects)]) {
        const list = hostsOf.get(x.id) ?? [];
        if (!list.includes(h.id)) list.push(h.id);
        hostsOf.set(x.id, list);
      }
    }
  }
  // A component runs where its app runs.
  const placesOf = (id: string): string[] => {
    const direct = hostsOf.get(id);
    if (direct) return direct;
    for (const a of ancestorsOf(id, index)) {
      const h = hostsOf.get(a.id);
      if (h) return h;
    }
    return [];
  };

  const externals = new Map<string, { id: string; name: string; type: ObjectType }>();
  const paths = new Map<string, CommunicationPath>();
  const addPath = (from: string, to: string, c: Connection) => {
    if (from === to) return;
    const [a, b] = from < to ? [from, to] : [to, from];
    const key = `${a}--${b}`;
    const p = paths.get(key) ?? { id: key, from: a, to: b, technologies: [], connectionIds: [] };
    if (c.technology && !p.technologies.includes(c.technology)) p.technologies.push(c.technology);
    p.connectionIds.push(c.id);
    paths.set(key, p);
  };
  for (const c of snapshot.connections) {
    const fromHosts = placesOf(c.originId);
    const toHosts = placesOf(c.targetId);
    if (!fromHosts.length && !toHosts.length) continue;
    const outsideEnd = (id: string) => {
      const rep = representativeAt(id, new Set(), index);
      const o = rep ? index.get(rep) : undefined;
      if (!o || o.type === 'actor') return null;
      externals.set(o.id, { id: o.id, name: o.name, type: o.type });
      return o.id;
    };
    const froms = fromHosts.length ? fromHosts : [outsideEnd(c.originId)].filter(Boolean);
    const tos = toHosts.length ? toHosts : [outsideEnd(c.targetId)].filter(Boolean);
    for (const f of froms) for (const t of tos) addPath(f!, t!, c);
  }
  // A path between a host and one nested in it is drawn by the nesting already.
  const isInside = (inner: string, outer: string) => {
    for (let h = hosts.get(inner); h?.parentId; h = hosts.get(h.parentId)) {
      if (h.parentId === outer) return true;
    }
    return false;
  };
  for (const [k, p] of paths) if (isInside(p.from, p.to) || isInside(p.to, p.from)) paths.delete(k);

  const runsHere = new Set<string>();
  if (environmentId) {
    for (const pl of snapshot.pipelines) {
      if (pl.stages.some((s) => s.environmentId === environmentId)) {
        for (const id of pl.objectIds) runsHere.add(id);
      }
    }
    for (const d of snapshot.deployments)
      if (d.environmentId === environmentId) runsHere.add(d.objectId);
  }
  const unplaced = [...runsHere]
    .filter((id) => !placesOf(id).length && index.has(id) && !index.get(id)!.external)
    .map((id) => ({ id, name: index.get(id)!.name }))
    .sort(byName);

  return {
    title: env ? `Deployment: ${env.name}` : 'Deployment: shared hosts',
    environment: env ? { id: env.id, name: env.name } : null,
    nodes,
    artifacts,
    externals: [...externals.values()].sort(byName),
    paths: [...paths.values()],
    unplaced,
  };
}

/** The environment to show first: production if there is one, else the last in order. */
export function defaultDeploymentEnvironment(snapshot: LandscapeSnapshot): string | null {
  const envs = sortEnvironments(snapshot.environments);
  return (envs.find((e) => /prod/i.test(e.name)) ?? envs[envs.length - 1])?.id ?? null;
}

// ---------------------------------------------------------------------------
// Text exports: PlantUML (all kinds) and Mermaid (sequences)
// ---------------------------------------------------------------------------

const q = (s: string) => s.replace(/"/g, "'").replace(/\s+/g, ' ').trim();
/** A short, stable identifier for PlantUML/Mermaid (FNV-1a of the full id). */
const alias = (id: string, prefix = 'e') => {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return `${prefix}_${(h >>> 0).toString(36)}`;
};

const SEQ_KEYWORD: Record<ObjectType, string> = {
  actor: 'actor',
  system: 'participant',
  app: 'participant',
  store: 'database',
  component: 'participant',
};

export function sequenceToPlantUml(d: SequenceDiagram): string {
  const lines = ['@startuml', `title ${q(d.title)}`, 'autonumber'];
  for (const p of d.participants) {
    const kw = p.external && p.type === 'system' ? 'boundary' : SEQ_KEYWORD[p.type];
    lines.push(`${kw} "${q(p.name)}" as ${alias(p.id)}`);
  }
  for (const m of d.messages) {
    const arrow = m.reply ? '-->' : m.async ? '->>' : '->';
    const label = [m.label, m.technology && `[${m.technology}]`].filter(Boolean).join(' ');
    lines.push(`${alias(m.from)} ${arrow} ${alias(m.to)}${label ? `: ${q(label)}` : ''}`);
  }
  lines.push('@enduml');
  return lines.join('\n');
}

export function sequenceToMermaid(d: SequenceDiagram): string {
  const lines = ['sequenceDiagram', `  title ${q(d.title)}`, '  autonumber'];
  for (const p of d.participants) {
    lines.push(`  ${p.type === 'actor' ? 'actor' : 'participant'} ${alias(p.id)} as ${q(p.name)}`);
  }
  for (const m of d.messages) {
    const arrow = m.reply ? '-->>' : m.async ? '-)' : '->>';
    const label = [m.label, m.technology && `[${m.technology}]`].filter(Boolean).join(' ');
    lines.push(
      `  ${alias(m.from)}${arrow}${alias(m.to)}: ${q(label).replace(/[;#]/g, ',') || ' '}`,
    );
  }
  return lines.join('\n');
}

export function umlUseCaseToPlantUml(d: UseCaseDiagram): string {
  const lines = ['@startuml', `title ${q(d.title)}`, 'left to right direction'];
  for (const a of d.actors) {
    lines.push(
      `${a.type === 'actor' ? 'actor' : 'actor'} "${q(a.name)}" as ${alias(a.id)}${a.type === 'actor' ? '' : ' <<system>>'}`,
    );
  }
  lines.push(`rectangle "${q(d.subject?.name ?? 'System')}" {`);
  for (const u of d.useCases) lines.push(`  usecase "${q(u.name)}" as ${alias(u.id, 'uc')}`);
  lines.push('}');
  for (const l of d.links) {
    const a = d.actors.find((x) => x.id === l.actorId);
    lines.push(
      a?.role === 'secondary'
        ? `${alias(l.useCaseId, 'uc')} --> ${alias(l.actorId)}`
        : `${alias(l.actorId)} --> ${alias(l.useCaseId, 'uc')}`,
    );
  }
  lines.push('@enduml');
  return lines.join('\n');
}

export function componentToPlantUml(d: ComponentDiagram): string {
  const lines = ['@startuml', `title ${q(d.title)}`];
  const decl = (c: UmlComponent, indent = '') => {
    if (c.type === 'actor') return `${indent}actor "${q(c.name)}" as ${alias(c.id)}`;
    if (c.type === 'store') return `${indent}database "${q(c.name)}" as ${alias(c.id)}`;
    return `${indent}component "${q(c.name)}" as ${alias(c.id)} <<${c.stereotype}>>`;
  };
  if (d.scope) {
    lines.push(`package "${q(d.scope.name)}" {`);
    for (const c of d.components.filter((x) => x.inside)) lines.push(decl(c, '  '));
    lines.push('}');
    for (const c of d.components.filter((x) => !x.inside)) lines.push(decl(c));
  } else {
    for (const c of d.components) lines.push(decl(c));
  }
  for (const i of d.interfaces) {
    lines.push(`interface "${q(i.name)}" as ${alias(i.id, 'i')}`);
    lines.push(`${alias(i.ownerId)} - ${alias(i.id, 'i')}`);
  }
  for (const dep of d.dependencies) {
    const isIface = d.interfaces.some((i) => i.id === dep.to);
    const to = isIface ? alias(dep.to, 'i') : alias(dep.to);
    lines.push(
      `${alias(dep.from)} ${dep.async ? '..>' : '-->'} ${to}${dep.label ? ` : ${q(dep.label)}` : ''}`,
    );
  }
  lines.push('@enduml');
  return lines.join('\n');
}

export function deploymentToPlantUml(d: DeploymentDiagram): string {
  const lines = ['@startuml', `title ${q(d.title)}`];
  const children = (parent: string | null) => d.nodes.filter((n) => n.parentId === parent);
  const emit = (n: DeploymentNode, indent: string) => {
    const kw =
      n.kind === 'database-service' ? 'database' : n.kind === 'cloud-service' ? 'cloud' : 'node';
    lines.push(`${indent}${kw} "${q(n.name)}" as ${alias(n.id, 'n')} <<${n.stereotype}>> {`);
    for (const a of d.artifacts.filter((x) => x.nodeId === n.id)) {
      lines.push(
        `${indent}  artifact "${q(a.name)}${a.version ? ` ${q(a.version)}` : ''}" as ${alias(a.id, 'a')}`,
      );
    }
    for (const c of children(n.id)) emit(c, `${indent}  `);
    lines.push(`${indent}}`);
  };
  for (const n of children(null)) emit(n, '');
  for (const x of d.externals)
    lines.push(`node "${q(x.name)}" as ${alias(x.id, 'n')} <<external>>`);
  for (const p of d.paths) {
    lines.push(
      `${alias(p.from, 'n')} -- ${alias(p.to, 'n')}${p.technologies.length ? ` : ${q(p.technologies.join(', '))}` : ''}`,
    );
  }
  lines.push('@enduml');
  return lines.join('\n');
}
