import {
  computeDiagramView,
  indexById,
  isAncestorOf,
  type Connection,
  type LandscapeSnapshot,
  type ObjectType,
} from '@archlens/model';
import { createConnectedObject, createConnection } from '../actions';
import { toast, useStore } from '../store';

/**
 * Why `origin` cannot connect to `target`, or null when it can. The same rules the server
 * enforces: not to itself, and not to its own parent or child (connect the parts instead).
 */
export function connectProblem(
  snapshot: LandscapeSnapshot,
  originId: string,
  targetId: string,
): string | null {
  if (originId === targetId) return 'A box cannot connect to itself.';
  const index = indexById(snapshot.objects);
  const o = index.get(originId);
  const t = index.get(targetId);
  if (!o || !t) return 'Pick two boxes on this diagram.';
  if (isAncestorOf(originId, targetId, index) || isAncestorOf(targetId, originId, index))
    return `${o.name} is inside ${t.name} or the other way round: connect the parts inside instead.`;
  return null;
}

const describe = (c: Connection) =>
  [c.description, c.technology && `[${c.technology}]`].filter(Boolean).join(' ');

/**
 * Connect two boxes the way a careful modeller would: refuse what the model does not allow,
 * ask before duplicating a connection, and point out when the diagram already shows the two
 * as connected through what is inside them (a direct link would say the same thing, vaguer).
 */
export async function connectObjects(originId: string, targetId: string, diagramId: string) {
  const snapshot = useStore.getState().snapshot;
  if (!snapshot) return;
  const problem = connectProblem(snapshot, originId, targetId);
  if (problem) {
    toast(problem, 'error');
    return;
  }
  const index = indexById(snapshot.objects);
  const name = (id: string) => index.get(id)?.name ?? '?';
  const existing = snapshot.connections.filter(
    (c) => c.originId === originId && c.targetId === targetId,
  );
  if (existing.length) {
    const what = existing.map(describe).filter(Boolean).join('; ');
    if (
      !window.confirm(
        `${name(originId)} already connects to ${name(targetId)}${what ? ` (${what})` : ''}. Add another connection with a different purpose?`,
      )
    ) {
      useStore.setState({ selection: { kind: 'connection', id: existing[0]!.id } });
      return;
    }
  } else {
    const view = computeDiagramView(snapshot, diagramId);
    const implied = view?.edges.find(
      (e) => e.kind === 'lifted' && e.originId === originId && e.targetId === targetId,
    );
    if (implied) {
      const inner = implied.connectionIds
        .map((id) => snapshot.connections.find((c) => c.id === id))
        .filter((c): c is Connection => !!c)
        .slice(0, 3)
        .map((c) => `${name(c.originId)} → ${name(c.targetId)}`)
        .join(', ');
      if (
        !window.confirm(
          `${name(originId)} and ${name(targetId)} are already connected through what is inside them (${inner}). A direct connection would say the same, less precisely. Add it anyway?`,
        )
      ) {
        useStore.setState({
          selection: { kind: 'lifted', edgeId: implied.id, connectionIds: implied.connectionIds },
        });
        return;
      }
    }
  }
  await createConnection(originId, targetId);
}

/** Dropped on empty canvas: a new box of `type` there, connected from `originId`. */
export async function connectToNewObject(
  originId: string,
  type: ObjectType,
  diagramId: string,
  x: number,
  y: number,
) {
  await createConnectedObject(originId, type, diagramId, x, y);
}
