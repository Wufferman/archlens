import { useMemo, useState } from 'react';
import { indexById, placementProblem, type Diagram } from '@archlens/model';
import { useStore } from '../store';
import { placeExistingObject } from '../actions';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { inputClass, Modal } from './ui';

/** Pick an object that already exists in the model and place it on this diagram. */
export function AddExistingDialog({
  diagram,
  at,
  onClose,
}: {
  diagram: Diagram;
  at: { x: number; y: number };
  onClose: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const [q, setQ] = useState('');
  const candidates = useMemo(() => {
    const index = indexById(snapshot.objects);
    const placed = new Set(
      snapshot.diagramObjects.filter((p) => p.diagramId === diagram.id).map((p) => p.objectId),
    );
    return snapshot.objects
      .filter((o) => !placed.has(o.id) && !placementProblem(o, diagram, index))
      .map((o) => ({ o, parent: o.parentId ? index.get(o.parentId)?.name : undefined }));
  }, [snapshot, diagram]);
  const filtered = candidates.filter(({ o }) =>
    o.name.toLowerCase().includes(q.trim().toLowerCase()),
  );
  let offset = 0;
  return (
    <Modal title="Add existing object" onClose={onClose}>
      <input
        autoFocus
        className={inputClass}
        placeholder="Search…"
        aria-label="Search objects"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto">
        {filtered.map(({ o, parent }) => (
          <li key={o.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => {
                void placeExistingObject(o.id, diagram.id, at.x + offset, at.y + offset);
                offset += 30;
                onClose();
              }}
            >
              <TypeIcon type={o.type} color={colorFor(o.type, o.external)} />
              <span className="flex-1 truncate font-medium">{o.name}</span>
              <span className="text-xs text-slate-400">
                {TYPE_LABELS[o.type]}
                {parent && ` in ${parent}`}
              </span>
            </button>
          </li>
        ))}
        {!filtered.length && (
          <li className="py-6 text-center text-sm text-slate-400">
            No objects that fit this diagram.
          </li>
        )}
      </ul>
      <p className="mt-3 text-xs text-slate-400">
        Reusing an object keeps it in sync on every diagram: rename it once, it changes everywhere.
      </p>
    </Modal>
  );
}
