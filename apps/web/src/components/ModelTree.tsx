import { useMemo, useState } from 'react';
import { diagramsContaining, type ModelObject } from '@archlens/model';
import { useStore } from '../store';
import { colorFor, TypeIcon } from '../lib/c4';
import { DRAG_OBJECT } from '../canvas/Canvas';
import { inputClass } from './ui';

const ORDER = { actor: 0, system: 1, app: 2, store: 3, component: 4 } as const;

/** Browsable, searchable tree of every object in the model. Drag an item onto the canvas to place it. */
export function ModelTree({ diagramId }: { diagramId: string }) {
  const snapshot = useStore((s) => s.snapshot);
  const selection = useStore((s) => s.selection);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const { roots, children, onDiagram } = useMemo(() => {
    const children = new Map<string, ModelObject[]>();
    const roots: ModelObject[] = [];
    for (const o of snapshot?.objects ?? []) {
      if (o.parentId) children.set(o.parentId, [...(children.get(o.parentId) ?? []), o]);
      else roots.push(o);
    }
    const sort = (a: ModelObject, b: ModelObject) =>
      ORDER[a.type] - ORDER[b.type] || a.name.localeCompare(b.name);
    roots.sort(sort);
    for (const list of children.values()) list.sort(sort);
    const onDiagram = new Set(
      snapshot?.diagramObjects.filter((p) => p.diagramId === diagramId).map((p) => p.objectId),
    );
    return { roots, children, onDiagram };
  }, [snapshot, diagramId]);

  if (!snapshot) return null;
  const q = query.trim().toLowerCase();
  const matches = (o: ModelObject): boolean =>
    !q ||
    o.name.toLowerCase().includes(q) ||
    o.technologies.some((t) => t.toLowerCase().includes(q)) ||
    (children.get(o.id) ?? []).some(matches);

  const renderItem = (o: ModelObject, depth: number) => {
    if (!matches(o)) return null;
    const kids = children.get(o.id) ?? [];
    const open = q ? true : !collapsed.has(o.id);
    const color = colorFor(o.type, o.external);
    const selected = selection?.kind === 'object' && selection.id === o.id;
    const count = diagramsContaining(o.id, snapshot).length;
    return (
      <li key={o.id}>
        <div
          className={`group flex cursor-pointer items-center gap-1 rounded-md py-1 pr-1.5 text-sm ${selected ? 'bg-indigo-50 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100' : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          style={{ paddingLeft: 4 + depth * 14 }}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_OBJECT, o.id);
            e.dataTransfer.effectAllowed = 'copy';
          }}
          onClick={() => useStore.setState({ selection: { kind: 'object', id: o.id } })}
          title={
            onDiagram.has(o.id)
              ? `${o.name} (on this diagram)`
              : `Drag ${o.name} onto the canvas to add it`
          }
          data-testid={`tree-${o.name}`}
        >
          <button
            type="button"
            aria-label={open ? 'Collapse' : 'Expand'}
            className={`flex h-4 w-4 items-center justify-center text-[10px] text-slate-400 ${kids.length ? '' : 'invisible'}`}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed((c) => {
                const n = new Set(c);
                if (n.has(o.id)) n.delete(o.id);
                else n.add(o.id);
                return n;
              });
            }}
          >
            {open ? '▾' : '▸'}
          </button>
          <TypeIcon type={o.type} size={13} color={color} />
          <span className={`flex-1 truncate ${o.external ? 'text-slate-400' : ''}`}>{o.name}</span>
          {onDiagram.has(o.id) && (
            <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" title="On this diagram" />
          )}
          <span className="text-[10px] text-slate-400" title={`On ${count} diagram(s)`}>
            {count}
          </span>
        </div>
        {open && kids.length > 0 && <ul>{kids.map((k) => renderItem(k, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="p-3 pb-2">
        <input
          className={inputClass}
          placeholder="Search model…"
          aria-label="Search model"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Model · {snapshot.objects.length} objects
      </div>
      <ul className="flex-1 overflow-y-auto px-2 pb-3" aria-label="Model tree">
        {roots.map((o) => renderItem(o, 0))}
        {!snapshot.objects.length && (
          <li className="px-2 py-4 text-sm text-slate-400">
            No objects yet. Add some from the toolbar.
          </li>
        )}
      </ul>
    </div>
  );
}
