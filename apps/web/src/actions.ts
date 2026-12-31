import {
  uuidv7,
  type ArchitectureRule,
  type Connection,
  type DiagramObject,
  type ModelObject,
  type ObjectType,
  type UpdateConnectionInput,
  type UpdateObjectInput,
} from '@archlens/model';
import { client, mutate, perform, restorePayload, toast, useStore } from './store';
import { TYPE_LABELS } from './lib/c4';

const snap = () => {
  const s = useStore.getState().snapshot;
  if (!s) throw new Error('No landscape loaded');
  return s;
};
const L = () => snap().landscape.id;
const ok = <T>(r: T | null): r is T => r !== null;

export async function createObjectOnDiagram(
  type: ObjectType,
  name: string,
  diagramId: string,
  x: number,
  y: number,
): Promise<ModelObject | null> {
  const input = { id: uuidv7(), type, name, placement: { id: uuidv7(), diagramId, x, y } };
  let created: ModelObject | null = null;
  await perform(`create ${name}`, async () => {
    const r = await mutate(() => client().objects.create(L(), input));
    if (!ok(r)) return null;
    created = r.data.object;
    return {
      undo: () => mutate(() => client().objects.delete(input.id)),
      redo: () => mutate(() => client().objects.create(L(), input)),
    };
  });
  if (created)
    useStore.setState({ selection: { kind: 'object', id: input.id }, editingObjectId: input.id });
  return created;
}

export async function placeExistingObject(
  objectId: string,
  diagramId: string,
  x: number,
  y: number,
) {
  const input = { id: uuidv7(), objectId, x, y };
  await perform('add to diagram', async () => {
    const r = await mutate(() => client().placements.create(diagramId, input));
    if (!ok(r)) return null;
    return {
      undo: () => mutate(() => client().placements.delete(input.id)),
      redo: () => mutate(() => client().placements.create(diagramId, input)),
    };
  });
  useStore.setState({ selection: { kind: 'object', id: objectId } });
}

export async function movePlacements(
  diagramId: string,
  moves: { id: string; x: number; y: number }[],
) {
  if (!moves.length) return;
  const before = snap().diagramObjects.filter((p) => moves.some((m) => m.id === p.id));
  const back = before.map((p) => ({ id: p.id, x: p.x, y: p.y }));
  const changed = moves.filter((m) => {
    const b = back.find((x) => x.id === m.id);
    return !b || Math.abs(b.x - m.x) > 0.5 || Math.abs(b.y - m.y) > 0.5;
  });
  if (!changed.length) return;
  await perform(changed.length === 1 ? 'move' : `move ${changed.length} objects`, async () => {
    const r = await mutate(() => client().placements.move(diagramId, { moves: changed }));
    if (!ok(r)) return null;
    return {
      undo: () => mutate(() => client().placements.move(diagramId, { moves: back })),
      redo: () => mutate(() => client().placements.move(diagramId, { moves: changed })),
    };
  });
}

export async function removeFromDiagram(placements: DiagramObject[]) {
  if (!placements.length) return;
  await perform(
    placements.length === 1 ? 'remove from diagram' : `remove ${placements.length} from diagram`,
    async () => {
      for (const p of placements) {
        const r = await mutate(() => client().placements.delete(p.id));
        if (!ok(r)) return null;
      }
      const restore = async () => {
        for (const p of placements) {
          await mutate(() =>
            client().placements.create(p.diagramId, {
              id: p.id,
              objectId: p.objectId,
              x: p.x,
              y: p.y,
              w: p.w,
              h: p.h,
            }),
          );
        }
      };
      const again = async () => {
        for (const p of placements) await mutate(() => client().placements.delete(p.id));
      };
      return { undo: restore, redo: again };
    },
  );
  useStore.setState({ selection: null });
}

export async function deleteObjectFromModel(objectId: string) {
  const name = snap().objects.find((o) => o.id === objectId)?.name ?? 'object';
  await perform(`delete ${name}`, async () => {
    const before = snap();
    const r = await mutate(() => client().objects.delete(objectId));
    if (!ok(r)) return null;
    const payload = restorePayload(before, r.changes);
    return {
      undo: () => mutate(() => client().landscapes.restore(before.landscape.id, payload)),
      redo: () => mutate(() => client().objects.delete(objectId)),
    };
  });
  useStore.setState({ selection: null });
}

export async function updateObject(id: string, patch: UpdateObjectInput) {
  const current = snap().objects.find((o) => o.id === id);
  if (!current) return;
  const back: UpdateObjectInput = {};
  for (const k of Object.keys(patch) as (keyof UpdateObjectInput)[]) {
    (back as Record<string, unknown>)[k] = current[k as keyof ModelObject];
  }
  await perform(patch.name ? `rename to ${patch.name}` : `edit ${current.name}`, async () => {
    const r = await mutate(() => client().objects.update(id, patch));
    if (!ok(r)) return null;
    return {
      undo: () => mutate(() => client().objects.update(id, back)),
      redo: () => mutate(() => client().objects.update(id, patch)),
    };
  });
}

export async function createConnection(originId: string, targetId: string, description = '') {
  const input = { id: uuidv7(), originId, targetId, description };
  await perform('connect', async () => {
    const r = await mutate(() => client().connections.create(L(), input));
    if (!ok(r)) return null;
    return {
      undo: () => mutate(() => client().connections.delete(input.id)),
      redo: () => mutate(() => client().connections.create(L(), input)),
    };
  });
  if (snap().connections.some((c) => c.id === input.id)) {
    // Selected, with its description field focused: say what the connection is for right away.
    useStore.setState({
      selection: { kind: 'connection', id: input.id },
      focusConnectionId: input.id,
    });
  }
}

/**
 * A new object placed on a diagram and connected from `originId`, as one undoable step (undo
 * deletes the object, which takes the connection with it).
 */
export async function createConnectedObject(
  originId: string,
  type: ObjectType,
  diagramId: string,
  x: number,
  y: number,
) {
  const object = {
    id: uuidv7(),
    type,
    name: `New ${TYPE_LABELS[type]}`,
    placement: { id: uuidv7(), diagramId, x, y },
  };
  const connection = { id: uuidv7(), originId, targetId: object.id, description: '' };
  const make = async () => {
    const r = await mutate(() => client().objects.create(L(), object));
    if (!ok(r)) return null;
    const c = await mutate(() => client().connections.create(L(), connection));
    return c ? r : null;
  };
  await perform(`create ${object.name}`, async () => {
    if (!(await make())) return null;
    return {
      undo: () => mutate(() => client().objects.delete(object.id)),
      redo: make,
    };
  });
  if (snap().objects.some((o) => o.id === object.id))
    useStore.setState({ selection: { kind: 'object', id: object.id }, editingObjectId: object.id });
}

export async function updateConnection(id: string, patch: UpdateConnectionInput) {
  const current = snap().connections.find((c) => c.id === id);
  if (!current) return;
  const back: UpdateConnectionInput = {};
  for (const k of Object.keys(patch) as (keyof UpdateConnectionInput)[]) {
    (back as Record<string, unknown>)[k] = current[k as keyof Connection];
  }
  await perform('edit connection', async () => {
    const r = await mutate(() => client().connections.update(id, patch));
    if (!ok(r)) return null;
    return {
      undo: () => mutate(() => client().connections.update(id, back)),
      redo: () => mutate(() => client().connections.update(id, patch)),
    };
  });
}

export async function deleteConnectionFromModel(id: string) {
  await perform('delete connection', async () => {
    const before = snap();
    const r = await mutate(() => client().connections.delete(id));
    if (!ok(r)) return null;
    const payload = restorePayload(before, r.changes);
    return {
      undo: () => mutate(() => client().landscapes.restore(before.landscape.id, payload)),
      redo: () => mutate(() => client().connections.delete(id)),
    };
  });
  useStore.setState({ selection: null });
}

export async function setConnectionHidden(
  diagramId: string,
  connectionId: string,
  hidden: boolean,
) {
  await perform(hidden ? 'hide connection' : 'show connection', async () => {
    const r = await mutate(() =>
      client().diagrams.setConnectionVisibility(diagramId, { connectionId, hidden }),
    );
    if (!ok(r)) return null;
    return {
      undo: () =>
        mutate(() =>
          client().diagrams.setConnectionVisibility(diagramId, { connectionId, hidden: !hidden }),
        ),
      redo: () =>
        mutate(() =>
          client().diagrams.setConnectionVisibility(diagramId, { connectionId, hidden }),
        ),
    };
  });
  if (hidden) {
    useStore.setState({ selection: null });
    toast('Connection hidden on this diagram (it stays in the model)');
  }
}

/**
 * Bend a connection's line on one diagram: (x, y) is where its middle goes, relative to the
 * point halfway between the two boxes. (0, 0) straightens it (drawn automatically again).
 */
export async function setConnectionBend(
  diagramId: string,
  connectionId: string,
  x: number,
  y: number,
) {
  const current = snap().diagramConnections.find(
    (d) => d.diagramId === diagramId && d.connectionId === connectionId,
  );
  const before = { bendX: current?.bendX ?? 0, bendY: current?.bendY ?? 0 };
  const after = { bendX: Math.round(x), bendY: Math.round(y) };
  if (before.bendX === after.bendX && before.bendY === after.bendY) return;
  const set = (b: typeof after) =>
    mutate(() => client().diagrams.setConnectionVisibility(diagramId, { connectionId, ...b }));
  await perform(
    after.bendX || after.bendY ? 'bend connection' : 'straighten connection',
    async () => {
      const r = await set(after);
      if (!ok(r)) return null;
      return { undo: () => set(before), redo: () => set(after) };
    },
  );
}

// --- Zones (coloured groups of systems on the system landscape) -------------------------------

export async function createZone(input: { name: string; color: string; objectIds?: string[] }) {
  return (await mutate(() => client().zones.create(L(), input)))?.data ?? null;
}

export async function saveZone(
  id: string,
  patch: { name?: string; description?: string; color?: string; objectIds?: string[] },
) {
  return (await mutate(() => client().zones.update(id, patch)))?.data ?? null;
}

export async function deleteZone(id: string) {
  await mutate(() => client().zones.delete(id));
}

/** Replace the landscape's architecture rules. */
export async function saveRules(rules: ArchitectureRule[]) {
  return !!(await mutate(() => client().landscapes.update(L(), { rules })));
}

// --- Flows (not part of undo history; edited in their own panel) -------------------------------

export async function createFlow(diagramId: string, name: string) {
  const r = await mutate(() => client().flows.create(L(), { diagramId, name, steps: [] }));
  return r?.data ?? null;
}

export async function saveFlow(
  id: string,
  patch: { name?: string; steps?: { id?: string; connectionId: string; description?: string }[] },
) {
  return (await mutate(() => client().flows.update(id, patch)))?.data ?? null;
}

export async function deleteFlow(id: string) {
  await mutate(() => client().flows.delete(id));
  useStore.setState({ flowPlay: null });
}

/** Objects for repositories picked from a Git host: one per repository, bound to it, placed in a row. */
export async function createObjectsFromRepos(
  type: ObjectType,
  repos: { name: string; repo: string; description: string }[],
  diagramId: string,
  x: number,
  y: number,
) {
  const inputs = repos.map((r, i) => ({
    id: uuidv7(),
    type,
    name: r.name,
    description: r.description.slice(0, 500),
    source: { repo: r.repo, ref: '', path: '' },
    placement: { id: uuidv7(), diagramId, x: x + (i % 4) * 260, y: y + Math.floor(i / 4) * 160 },
  }));
  const created: string[] = [];
  await perform(`add ${repos.length} from Git`, async () => {
    for (const input of inputs) {
      const r = await mutate(() => client().objects.create(L(), input));
      if (ok(r)) created.push(input.id);
    }
    if (!created.length) return null;
    return {
      undo: async () => {
        for (const id of created) await mutate(() => client().objects.delete(id));
      },
      redo: async () => {
        for (const input of inputs.filter((i) => created.includes(i.id)))
          await mutate(() => client().objects.create(L(), input));
      },
    };
  });
  if (created.length === 1) useStore.setState({ selection: { kind: 'object', id: created[0]! } });
  return created;
}
