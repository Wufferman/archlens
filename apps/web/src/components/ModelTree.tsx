import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ModelObject } from '@archlens/model';
import { useStore } from '../store';
import { colorFor, TypeIcon } from '../lib/c4';
import { DRAG_OBJECT } from '../canvas/Canvas';
import { inputClass } from './ui';

const ORDER = { actor: 0, system: 1, app: 2, store: 3, component: 4 } as const;
/** Every row is this tall, so the rows in view can be worked out from the scroll position. */
const ROW = 28;
/** Rows drawn above and below the ones in view. */
const EXTRA = 8;
/** A model up to this size opens fully; a larger one opens on its systems. */
const OPEN_ALL = 60;

type Row = { o: ModelObject; depth: number; kids: number; open: boolean };

/** Browsable, searchable tree of every object in the model. Drag an item onto the canvas to place it. */
export function ModelTree({ diagramId }: { diagramId: string }) {
  const snapshot = useStore((s) => s.snapshot);
  const selection = useStore((s) => s.selection);
  const codeActivity = useStore((s) => s.codeActivity);
  const [query, setQuery] = useState('');
  // The boxes opened or closed by hand; the others follow the size of the model.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [view, setView] = useState({ top: 0, height: 800 });
  const list = useRef<HTMLDivElement>(null);

  const landscapeId = snapshot?.landscape.id;
  const openAll = useRef({ id: '', open: true });
  if (landscapeId && openAll.current.id !== landscapeId)
    openAll.current = { id: landscapeId, open: snapshot.objects.length <= OPEN_ALL };

  const { roots, children, byId, diagrams, onDiagram } = useMemo(() => {
    const children = new Map<string, ModelObject[]>();
    const byId = new Map<string, ModelObject>();
    const roots: ModelObject[] = [];
    for (const o of snapshot?.objects ?? []) {
      byId.set(o.id, o);
      if (!o.parentId) roots.push(o);
      else if (children.has(o.parentId)) children.get(o.parentId)!.push(o);
      else children.set(o.parentId, [o]);
    }
    const sort = (a: ModelObject, b: ModelObject) =>
      ORDER[a.type] - ORDER[b.type] || a.name.localeCompare(b.name);
    roots.sort(sort);
    for (const siblings of children.values()) siblings.sort(sort);
    const diagrams = new Map<string, Set<string>>();
    const onDiagram = new Set<string>();
    for (const p of snapshot?.diagramObjects ?? []) {
      if (!diagrams.has(p.objectId)) diagrams.set(p.objectId, new Set());
      diagrams.get(p.objectId)!.add(p.diagramId);
      if (p.diagramId === diagramId) onDiagram.add(p.objectId);
    }
    return { roots, children, byId, diagrams, onDiagram };
  }, [snapshot, diagramId]);

  const q = query.trim().toLowerCase();
  const rows = useMemo(() => {
    // A search shows what matches, with the boxes it sits in.
    let shown: Set<string> | null = null;
    if (q) {
      shown = new Set();
      for (const o of byId.values()) {
        if (
          !o.name.toLowerCase().includes(q) &&
          !o.technologies.some((t) => t.toLowerCase().includes(q))
        )
          continue;
        let at: ModelObject | undefined = o;
        while (at && !shown.has(at.id)) {
          shown.add(at.id);
          at = at.parentId ? byId.get(at.parentId) : undefined;
        }
      }
    }
    const rows: Row[] = [];
    const add = (o: ModelObject, depth: number) => {
      if (shown && !shown.has(o.id)) return;
      const kids = children.get(o.id) ?? [];
      const open = !!shown || (toggled.get(o.id) ?? openAll.current.open);
      rows.push({ o, depth, kids: kids.length, open });
      if (open) for (const k of kids) add(k, depth + 1);
    };
    for (const o of roots) add(o, 0);
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- landscapeId decides openAll
  }, [q, roots, children, byId, toggled, landscapeId]);

  // Something selected elsewhere (on the canvas, in a search): open what it sits in and show it.
  const selectedId = selection?.kind === 'object' ? selection.id : null;
  const [reveal, setReveal] = useState<string | null>(null);
  const clicked = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId || clicked.current === selectedId) {
      clicked.current = null;
      return;
    }
    const parents: string[] = [];
    for (let at = byId.get(selectedId)?.parentId; at; at = byId.get(at)?.parentId) parents.push(at);
    setToggled((t) =>
      parents.every((id) => t.get(id) ?? openAll.current.open)
        ? t
        : new Map([...t, ...parents.map((id) => [id, true] as const)]),
    );
    setReveal(selectedId);
    // Only when the selection changes: closing a box by hand must not open it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!reveal || !el) return;
    const i = rows.findIndex((r) => r.o.id === reveal);
    setReveal(null);
    if (i < 0) return;
    const y = i * ROW;
    if (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight)
      el.scrollTop = y - el.clientHeight / 3;
  }, [reveal, rows]);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => setView((v) => ({ ...v, height: el.clientHeight }));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  if (!snapshot) return null;

  const toggle = (id: string, open: boolean) => setToggled((t) => new Map(t).set(id, open));
  const select = (id: string) => {
    clicked.current = id;
    useStore.setState({ selection: { kind: 'object', id } });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = rows.findIndex((r) => r.o.id === selectedId);
    const row = rows[at];
    let to = -1;
    if (e.key === 'ArrowDown') to = Math.min(at + 1, rows.length - 1);
    else if (e.key === 'ArrowUp') to = Math.max(at - 1, 0);
    else if (e.key === 'ArrowRight' && row?.kids && !row.open) toggle(row.o.id, true);
    else if (e.key === 'ArrowLeft' && row?.kids && row.open) toggle(row.o.id, false);
    else if (e.key === 'ArrowLeft' && row?.o.parentId)
      to = rows.findIndex((r) => r.o.id === row.o.parentId);
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (!rows[to]) return;
    select(rows[to].o.id);
    setReveal(rows[to].o.id);
  };

  const first = Math.max(0, Math.floor(view.top / ROW) - EXTRA);
  const last = Math.min(rows.length, Math.ceil((view.top + (view.height || 800)) / ROW) + EXTRA);

  const renderRow = ({ o, depth, kids, open }: Row, i: number) => {
    const selected = selectedId === o.id;
    const count = diagrams.get(o.id)?.size ?? 0;
    const push = codeActivity[o.id];
    return (
      <div
        key={o.id}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={selected}
        aria-expanded={kids ? open : undefined}
        className={`group absolute inset-x-2 flex cursor-pointer items-center gap-1 rounded-md pr-1.5 text-sm ${selected ? 'bg-brand-50 text-brand-900 dark:bg-brand-950 dark:text-brand-100' : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
        style={{ paddingLeft: 4 + depth * 14, top: i * ROW, height: ROW }}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_OBJECT, o.id);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={() => select(o.id)}
        onDoubleClick={() => kids && toggle(o.id, !open)}
        title={
          onDiagram.has(o.id)
            ? `${o.name} (on this diagram)`
            : `Drag ${o.name} onto the canvas to add it`
        }
        data-testid={`tree-${o.name}`}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? 'Collapse' : 'Expand'}
          className={`flex h-full w-5 shrink-0 items-center justify-center text-[10px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 ${kids ? '' : 'invisible'}`}
          onClick={(e) => {
            e.stopPropagation();
            toggle(o.id, !open);
          }}
        >
          {open ? '▾' : '▸'}
        </button>
        <TypeIcon type={o.type} size={13} color={colorFor(o.type, o.external)} />
        <span className={`flex-1 truncate ${o.external ? 'text-slate-400' : ''}`}>{o.name}</span>
        {!!push?.drift && (
          <span
            className="h-2 w-2 shrink-0 rounded-full bg-rose-500"
            title={`Model out of date: the code suggests ${push.drift} change${push.drift === 1 ? '' : 's'}`}
            data-testid={`tree-drift-${o.name}`}
          />
        )}
        {onDiagram.has(o.id) && (
          <span className="h-1.5 w-1.5 rounded-full bg-brand-500" title="On this diagram" />
        )}
        <span className="text-[10px] text-slate-400" title={`On ${count} diagram(s)`}>
          {count}
        </span>
      </div>
    );
  };

  const foldAll = (open: boolean) => {
    openAll.current = { id: landscapeId!, open };
    setToggled(new Map());
  };

  return (
    <div className="flex h-full flex-col">
      <div className="p-3 pb-2">
        <input
          className={inputClass}
          placeholder="Search model…"
          aria-label="Search model"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (list.current) list.current.scrollTop = 0;
          }}
        />
      </div>
      <div className="flex items-center px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <span className="flex-1">
          {q ? `${rows.length} shown` : `Model · ${snapshot.objects.length} objects`}
        </span>
        {!q && children.size > 0 && (
          <>
            {(['Collapse all', 'Expand all'] as const).map((label) => (
              <button
                key={label}
                type="button"
                className="rounded px-1.5 text-sm leading-5 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                title={label}
                aria-label={label}
                onClick={() => foldAll(label === 'Expand all')}
              >
                {label === 'Expand all' ? '⊞' : '⊟'}
              </button>
            ))}
          </>
        )}
      </div>
      <div
        ref={list}
        role="tree"
        tabIndex={0}
        className="relative flex-1 overflow-y-auto pb-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-300"
        aria-label="Model tree"
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          // Redraw when a new row comes into reach, not on every pixel.
          if (Math.abs(top - view.top) >= ROW * 2 || top < ROW) setView((v) => ({ ...v, top }));
        }}
      >
        <div style={{ height: rows.length * ROW }}>
          {rows.slice(first, last).map((r, i) => renderRow(r, first + i))}
        </div>
        {!rows.length && (
          <div className="absolute inset-x-0 top-0 px-4 py-4 text-sm text-slate-400">
            {q ? 'Nothing matches.' : 'No objects yet. Add some from the toolbar.'}
          </div>
        )}
      </div>
    </div>
  );
}
