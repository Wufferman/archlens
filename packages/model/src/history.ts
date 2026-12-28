import { z } from 'zod';

/**
 * Git-style history of a landscape: every change anyone makes is a commit with an author, a
 * message, a time, and the records it changed (before and after), so it can be shown as a diff,
 * reverted, or the landscape restored to how it was at any commit.
 */

/** The kinds of records a commit can change (everything inside a landscape, and itself). */
export const HISTORY_ENTITIES = [
  'landscapes',
  'objects',
  'connections',
  'diagrams',
  'diagramObjects',
  'diagramConnections',
  'flows',
  'zones',
  'environments',
  'pipelines',
  'deployments',
  'hosts',
  'landscapeLinks',
] as const;
export type HistoryEntity = (typeof HISTORY_ENTITIES)[number];

type Rec = { id: string } & Record<string, unknown>;

export const CommitEntrySchema = z.object({
  entity: z.enum(HISTORY_ENTITIES),
  id: z.string().max(100),
  /** null: the record was created by this commit. */
  before: z.record(z.string(), z.unknown()).nullable(),
  /** null: the record was deleted by this commit. */
  after: z.record(z.string(), z.unknown()).nullable(),
});
export type CommitEntry = Omit<z.infer<typeof CommitEntrySchema>, 'before' | 'after'> & {
  before: Rec | null;
  after: Rec | null;
};

export const CommitSchema = z.object({
  id: z.string().max(64),
  landscapeId: z.string().max(64),
  /** The commit before this one on the same landscape (null for the first). */
  parentId: z.string().max(64).nullable(),
  /** Email or account id of who made the change; '' when unknown. */
  authorKey: z.string().max(320).default(''),
  authorName: z.string().max(200).default(''),
  message: z.string().max(500),
  changes: z.array(CommitEntrySchema),
  /** The changes were too many to keep (a big import): the commit cannot be undone. */
  truncated: z.boolean().default(false),
  /** An AI agent's commit is open (its next edits join it) until sealed or idle. */
  sealed: z.boolean().default(true),
  createdAt: z.string().max(40),
});
export type Commit = Omit<z.infer<typeof CommitSchema>, 'changes'> & { changes: CommitEntry[] };

/** Commits whose changes are bigger than this keep only a summary (export a landscape instead). */
export const MAX_COMMIT_ENTRIES = 2000;

/** Who made a change. */
export interface Author {
  key: string;
  name: string;
}

/** AI agents (MCP, or the API with the agent token). */
export const AGENT_AUTHOR: Author = { key: 'agent', name: 'AI agent' };
/** An agent's edits join its open commit until it finishes, or pauses this long. */
export const AGENT_IDLE_MS = 10 * 60 * 1000;

/** A git-like short id. */
export const shortCommitId = (id: string) => id.replace(/-/g, '').slice(-7);

const LABELS: Record<HistoryEntity, [string, string]> = {
  landscapes: ['landscape', 'landscapes'],
  objects: ['element', 'elements'],
  connections: ['connection', 'connections'],
  diagrams: ['diagram', 'diagrams'],
  diagramObjects: ['diagram element', 'diagram elements'],
  diagramConnections: ['diagram connection', 'diagram connections'],
  flows: ['flow', 'flows'],
  zones: ['zone', 'zones'],
  environments: ['environment', 'environments'],
  pipelines: ['pipeline', 'pipelines'],
  deployments: ['deployment', 'deployments'],
  hosts: ['host', 'hosts'],
  landscapeLinks: ['landscape link', 'landscape links'],
};

const TYPE_LABELS: Record<string, string> = {
  person: 'person',
  system: 'system',
  app: 'app',
  store: 'store',
  component: 'component',
};

/** "system “Payments”", "connection", … */
export function entryLabel(e: CommitEntry): string {
  const r = (e.after ?? e.before) as Record<string, unknown>;
  const name = typeof r.name === 'string' && r.name ? ` “${r.name}”` : '';
  if (e.entity === 'objects') return `${TYPE_LABELS[String(r.type)] ?? 'element'}${name}`;
  if (e.entity === 'connections') {
    const d = typeof r.description === 'string' && r.description ? ` “${r.description}”` : '';
    return `connection${d}`;
  }
  return `${LABELS[e.entity][0]}${name}`;
}

/** Fields that changed between before and after (bookkeeping fields left out). */
export function changedFields(e: CommitEntry): string[] {
  if (!e.before || !e.after) return [];
  const keys = new Set([...Object.keys(e.before), ...Object.keys(e.after)]);
  const out: string[] = [];
  for (const k of keys) {
    if (k === 'updatedAt' || k === 'createdAt') continue;
    if (JSON.stringify(e.before[k]) !== JSON.stringify(e.after[k])) out.push(k);
  }
  return out.sort();
}

const LAYOUT_FIELDS = new Set(['x', 'y', 'w', 'h']);

/** Only positions on diagrams moved (a drag): consecutive ones are folded into one commit. */
export function isLayoutOnly(changes: CommitEntry[]): boolean {
  return (
    changes.length > 0 &&
    changes.every(
      (e) =>
        e.entity === 'diagramObjects' &&
        e.before &&
        e.after &&
        changedFields(e).every((f) => LAYOUT_FIELDS.has(f)),
    )
  );
}

const plural = (n: number, entity: HistoryEntity) => `${n} ${LABELS[entity][n === 1 ? 0 : 1]}`;

/** A commit message written from the changes, like a person would ("Rename app “API”"). */
export function describeChanges(changes: CommitEntry[]): string {
  if (!changes.length) return 'No changes';
  if (isLayoutOnly(changes))
    return changes.length === 1
      ? 'Move a diagram element'
      : `Move ${plural(changes.length, 'diagramObjects')}`;
  // What a person did is about model records; diagram placements follow from them.
  // (and a system's or app's own diagram follows it: created, renamed and deleted with it).
  const hasObjects = changes.some((e) => e.entity === 'objects');
  const main = changes.filter(
    (e) =>
      e.entity !== 'diagramObjects' &&
      e.entity !== 'diagramConnections' &&
      !(hasObjects && e.entity === 'diagrams'),
  );
  const list = main.length ? main : changes;
  const created = list.filter((e) => !e.before);
  const deleted = list.filter((e) => !e.after);
  const updated = list.filter((e) => e.before && e.after);
  const parts: string[] = [];
  const describe = (verb: string, items: CommitEntry[]) => {
    if (!items.length) return;
    if (items.length === 1) {
      const e = items[0]!;
      if (verb === 'Change') {
        const f = changedFields(e);
        if (f.length === 1 && f[0] === 'name')
          parts.push(
            `Rename ${entryLabel({ ...e, after: e.before })} to “${String(e.after!.name)}”`,
          );
        else parts.push(`Change ${entryLabel(e)}${f.length ? ` (${f.join(', ')})` : ''}`);
      } else parts.push(`${verb} ${entryLabel(e)}`);
      return;
    }
    const byEntity = new Map<HistoryEntity, number>();
    for (const e of items) byEntity.set(e.entity, (byEntity.get(e.entity) ?? 0) + 1);
    parts.push(`${verb} ${[...byEntity].map(([entity, n]) => plural(n, entity)).join(', ')}`);
  };
  describe('Add', created);
  describe('Delete', deleted);
  describe('Change', updated);
  const msg = parts.join('; ');
  return msg.length > 200 ? `${msg.slice(0, 197)}…` : msg;
}
