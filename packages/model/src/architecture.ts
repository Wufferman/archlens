import { ancestorsOf, indexById, OBJECT_TYPE_LABELS, type ObjectIndex } from './rules';
import type {
  ArchitectureRule,
  Connection,
  LandscapeSnapshot,
  ModelObject,
  RuleSelector,
} from './schemas';
import type { SyncPlan, SyncRef } from './sync';

/** One place where the model breaks a rule. */
export interface RuleViolation {
  ruleId: string;
  /** One sentence naming the boxes, e.g. "Orders API uses Billing DB, which belongs to Billing". */
  message: string;
  /** The boxes to mark. */
  objectIds: string[];
  /** The connections that break it (they can be allowed one by one). */
  connectionIds: string[];
}

const FIELD_NAMES = { description: 'a description', technology: 'a technology', code: 'code' };

function selectorText(
  sel: RuleSelector,
  s: Pick<LandscapeSnapshot, 'zones'>,
  index: ObjectIndex,
): string {
  switch (sel.by) {
    case 'any':
      return 'anything';
    case 'external':
      return 'external systems';
    case 'type':
      return `${(OBJECT_TYPE_LABELS as Record<string, string>)[sel.value] ?? sel.value}s`.toLowerCase();
    case 'tag':
      return `anything tagged “${sel.value}”`;
    case 'zone':
      return `the zone ${s.zones.find((z) => z.id === sel.value)?.name ?? '(deleted)'}`;
    case 'object':
      return index.get(sel.value)?.name ?? '(deleted)';
  }
}

/** The rule as a sentence, e.g. "The zone Public must not use stores". */
export function describeRule(
  rule: ArchitectureRule,
  s: Pick<LandscapeSnapshot, 'zones' | 'objects'>,
): string {
  const index = indexById(s.objects);
  switch (rule.kind) {
    case 'foreign-store':
      return 'No app uses another system’s database';
    case 'cycles':
      return 'No circular dependencies';
    case 'require':
      return `Every ${rule.types.map((t) => OBJECT_TYPE_LABELS[t].toLowerCase()).join(' and ')} has ${rule.field === 'code' ? 'its code linked' : FIELD_NAMES[rule.field]}`;
    case 'forbid': {
      const text = `${selectorText(rule.from, s, index)} must not use ${selectorText(rule.to, s, index)}`;
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
  }
}

/** Message brokers are drawn as stores, but sharing them between systems is what they are for. */
const BROKER =
  /\b(kafka|rabbit ?mq|active ?mq|nats|mqtt|pulsar|kinesis|sqs|sns|pub ?\/? ?sub|(service|event|message) ?(bus|hubs?|grid|broker|queue)|queues?|topics?|broker)\b/i;
const isBroker = (o: ModelObject) => [o.name, ...o.technologies].some((t) => BROKER.test(t));

/** Whether an object is meant by a selector: itself, or through the box it sits in. */
function selects(
  sel: RuleSelector,
  o: ModelObject,
  lineage: readonly ModelObject[],
  zones: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  switch (sel.by) {
    case 'any':
      return true;
    case 'external':
      return lineage.some((x) => x.external);
    case 'type':
      return o.type === sel.value;
    case 'tag':
      return lineage.some((x) => x.tags.some((t) => t.toLowerCase() === sel.value.toLowerCase()));
    case 'zone':
      return lineage.some((x) => zones.get(sel.value)?.has(x.id));
    case 'object':
      return lineage.some((x) => x.id === sel.value);
  }
}

/** Groups of two or more nodes that can all reach each other (Tarjan, without recursion). */
function cycles(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  for (const root of edges.keys()) {
    if (order.has(root)) continue;
    const work = [{ id: root, next: [...(edges.get(root) ?? [])] }];
    const enter = (id: string) => {
      order.set(id, order.size);
      low.set(id, order.get(id)!);
      stack.push(id);
      onStack.add(id);
    };
    enter(root);
    while (work.length) {
      const top = work[work.length - 1]!;
      const to = top.next.pop();
      if (to !== undefined) {
        if (!order.has(to)) {
          enter(to);
          work.push({ id: to, next: [...(edges.get(to) ?? [])] });
        } else if (onStack.has(to)) low.set(top.id, Math.min(low.get(top.id)!, order.get(to)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(top.id)!));
      if (low.get(top.id) !== order.get(top.id)) continue;
      const group: string[] = [];
      let id: string;
      do {
        id = stack.pop()!;
        onStack.delete(id);
        group.push(id);
      } while (id !== top.id);
      if (group.length > 1) out.push(group);
    }
  }
  return out;
}

/** Every place the model breaks its landscape's rules, in the order of the rules. */
export function checkRules(
  s: Pick<LandscapeSnapshot, 'landscape' | 'objects' | 'connections' | 'zones'>,
): RuleViolation[] {
  const rules = s.landscape.rules;
  if (!rules.length) return [];
  const index = indexById(s.objects);
  const lineages = new Map<string, ModelObject[]>();
  const lineage = (o: ModelObject) => {
    let l = lineages.get(o.id);
    if (!l) lineages.set(o.id, (l = [o, ...ancestorsOf(o.id, index)]));
    return l;
  };
  /** The system (or actor) an object belongs to. */
  const top = (o: ModelObject) => lineage(o)[lineage(o).length - 1]!;
  const zones = new Map(s.zones.map((z) => [z.id, new Set(z.objectIds)]));
  const connections = s.connections.flatMap((c) => {
    const from = index.get(c.originId);
    const to = index.get(c.targetId);
    return from && to ? [{ c, from, to }] : [];
  });
  const out: RuleViolation[] = [];

  for (const rule of rules) {
    const allowed = new Set('allowed' in rule ? rule.allowed : []);
    const live = connections.filter(({ c }) => !allowed.has(c.id));
    switch (rule.kind) {
      case 'foreign-store':
        for (const { c, from, to } of live) {
          const store = to.type === 'store' ? to : from.type === 'store' ? from : null;
          const user = store === to ? from : to;
          if (!store || isBroker(store) || user.type === 'actor' || top(store).id === top(user).id)
            continue;
          out.push({
            ruleId: rule.id,
            message: `${user.name} uses ${store.name}, which belongs to ${top(store).name}`,
            objectIds: [user.id, store.id],
            connectionIds: [c.id],
          });
        }
        break;
      case 'forbid':
        for (const { c, from, to } of live) {
          if (
            !selects(rule.from, from, lineage(from), zones) ||
            !selects(rule.to, to, lineage(to), zones)
          )
            continue;
          out.push({
            ruleId: rule.id,
            message: `${from.name} uses ${to.name}`,
            objectIds: [from.id, to.id],
            connectionIds: [c.id],
          });
        }
        break;
      case 'require':
        for (const o of s.objects) {
          if (o.external || !rule.types.includes(o.type)) continue;
          const has =
            rule.field === 'description'
              ? !!o.description.trim()
              : rule.field === 'technology'
                ? o.technologies.length > 0
                : lineage(o).some((x) => !!x.source.repo);
          if (has) continue;
          out.push({
            ruleId: rule.id,
            message: `${o.name} has no ${rule.field === 'code' ? 'code linked' : rule.field}`,
            objectIds: [o.id],
            connectionIds: [],
          });
        }
        break;
      case 'cycles': {
        // Between systems, and between the apps of one system. A two-way connection is one conversation,
        // not a cycle: only separate connections in both directions (or a longer round trip) count.
        const levels = [
          (a: ModelObject, b: ModelObject) => [top(a), top(b)] as const,
          (a: ModelObject, b: ModelObject) => {
            const app = (o: ModelObject) =>
              lineage(o).find((x) => x.type === 'app' || x.type === 'store');
            const [x, y] = [app(a), app(b)];
            return x && y && x.parentId === y.parentId ? ([x, y] as const) : null;
          },
        ];
        for (const level of levels) {
          const edges = new Map<string, Set<string>>();
          const used: { c: Connection; from: string; to: string }[] = [];
          for (const { c, from, to } of live) {
            const pair = level(from, to);
            if (!pair || pair[0].id === pair[1].id || c.direction === 'none') continue;
            if (pair.some((o) => o.type === 'actor')) continue;
            for (const o of pair) if (!edges.has(o.id)) edges.set(o.id, new Set());
            edges.get(pair[0].id)!.add(pair[1].id);
            used.push({ c, from: pair[0].id, to: pair[1].id });
          }
          for (const group of cycles(edges)) {
            const ids = new Set(group);
            const names = group.map((id) => index.get(id)!.name).sort();
            out.push({
              ruleId: rule.id,
              message:
                names.length === 2
                  ? `${names[0]} and ${names[1]} depend on each other`
                  : `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''} depend on each other in a circle`,
              objectIds: group,
              connectionIds: used
                .filter((u) => ids.has(u.from) && ids.has(u.to))
                .map((u) => u.c.id),
            });
          }
        }
        break;
      }
    }
  }
  return out;
}

/** A violation's identity across versions of the model, to tell new ones from old ones. */
export const violationKey = (v: RuleViolation) => `${v.ruleId}|${v.message}`;

/**
 * The objects and connections as they would be after a sync plan, without applying it: enough to check the rules
 * against a proposed change (a pull request).
 */
export function previewPlan<T extends Pick<LandscapeSnapshot, 'objects' | 'connections'>>(
  s: T & { landscape: { id: string } },
  plan: Pick<SyncPlan, 'operations'>,
): T & { landscape: { id: string } } {
  const objects = new Map(s.objects.map((o) => [o.id, o]));
  const connections = new Map(s.connections.map((c) => [c.id, c]));
  const id = (r: SyncRef) => ('id' in r ? r.id : `new:${r.key}`);
  const base = { landscapeId: s.landscape.id, createdAt: '', updatedAt: '' };
  for (const op of plan.operations) {
    if (op.op === 'createObject')
      objects.set(`new:${op.key}`, {
        ...base,
        description: '',
        technologies: [],
        external: false,
        links: [],
        tags: [],
        source: { repo: '', ref: '', path: '' },
        ...op.fields,
        id: `new:${op.key}`,
        type: op.type,
        name: op.name,
        parentId: op.parent ? id(op.parent) : null,
      });
    else if (op.op === 'updateObject') {
      const o = objects.get(op.id);
      if (o) objects.set(op.id, { ...o, ...op.patch });
    } else if (op.op === 'deleteObject') {
      const gone = new Set([op.id]);
      for (let grew = true; grew;) {
        grew = false;
        for (const o of objects.values())
          if (o.parentId && gone.has(o.parentId) && !gone.has(o.id)) {
            gone.add(o.id);
            grew = true;
          }
      }
      for (const g of gone) objects.delete(g);
      for (const c of [...connections.values()])
        if (gone.has(c.originId) || gone.has(c.targetId)) connections.delete(c.id);
    } else if (op.op === 'createConnection')
      connections.set(`new:${op.key}`, {
        ...base,
        ...op.fields,
        id: `new:${op.key}`,
        originId: id(op.from),
        targetId: id(op.to),
      });
    else if (op.op === 'updateConnection') {
      const c = connections.get(op.id);
      if (c) connections.set(op.id, { ...c, ...op.patch });
    } else if (op.op === 'deleteConnection') connections.delete(op.id);
  }
  return { ...s, objects: [...objects.values()], connections: [...connections.values()] };
}
