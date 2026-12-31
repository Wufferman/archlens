/** What can lie over a diagram: a commit's changes, or a legend for the colours of the boxes. */
import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { diagramsChanged, type DiagramChanges, type ModelObject } from '@archlens/model';
import { TYPE_LABELS } from '../lib/c4';
import type { LegendEntry } from '../lib/overlay';
import { navigate } from '../lib/router';
import { useStore } from '../store';

export type GhostFlowNode = Node<{ object: ModelObject }, 'ghost'>;

/** A box a commit took away, where it was. */
export const GhostNode = memo(function GhostNode({
  data,
  width,
  height,
}: NodeProps<GhostFlowNode>) {
  return (
    <div
      className="flex flex-col justify-center rounded-lg border-2 border-dashed border-rose-400 bg-rose-50/80 px-3 text-rose-900 dark:bg-rose-950/60 dark:text-rose-200"
      style={{ width, height }}
      data-testid={`ghost-${data.object.name}`}
      title="Removed in this change"
    >
      <span className="text-[10px] font-semibold tracking-wider uppercase">
        − {TYPE_LABELS[data.object.type]} · removed
      </span>
      <span className="truncate text-[15px] font-semibold line-through">{data.object.name}</span>
      <Handle type="source" position={Position.Top} className="!opacity-0" isConnectable={false} />
      <Handle type="target" position={Position.Top} className="!opacity-0" isConnectable={false} />
    </div>
  );
});

const BAR =
  'absolute top-[4.25rem] left-1/2 z-10 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 transition-[margin] rounded-xl border bg-white/95 px-3 py-1.5 text-xs shadow-sm backdrop-blur sm:max-w-[min(calc(100%-2rem),38rem)] dark:bg-slate-900/95';

/** Next to the panels that are open, not under them. */
function useBarClass() {
  const left = useStore((s) => s.checksOpen || !!s.zonePanel);
  const right = useStore((s) => !!s.selection);
  return `${BAR} ${left && right ? 'lg:max-w-[calc(100%-45rem)]' : left ? 'lg:ml-44 lg:max-w-[calc(100%-25rem)]' : right ? 'lg:-ml-40 lg:max-w-[calc(100%-23rem)]' : ''}`;
}

/** Which commit is shown, how much of it is here, and where else to look. */
export function ChangesBar({
  diagramId,
  shown,
  onOpenDiagram,
}: {
  diagramId: string;
  shown: DiagramChanges;
  onOpenDiagram: (id: string) => void;
}) {
  const bar = useBarClass();
  const changes = useStore((s) => s.shownChanges)!;
  const snapshot = useStore((s) => s.snapshot)!;
  const n = { added: 0, changed: 0 };
  for (const k of [...shown.objects.values(), ...shown.edges.values()]) n[k]++;
  const removed = shown.removed.length + shown.removedConnections.length;
  const diagrams = diagramsChanged(snapshot, changes.changes);
  const title = (id: string) => {
    const d = snapshot.diagrams.find((x) => x.id === id)!;
    return snapshot.objects.find((o) => o.id === d.scopeObjectId)?.name ?? d.name;
  };
  return (
    <div
      className={`${bar} flex flex-wrap items-center gap-x-3 gap-y-1 border-slate-200 dark:border-slate-700`}
      data-testid="changes-bar"
    >
      <button
        type="button"
        className="max-w-72 min-w-0 truncate font-medium hover:underline"
        title={`${changes.message}\nBack to the history`}
        onClick={() => navigate(`/l/${snapshot.landscape.id}/history`)}
      >
        {changes.message}
      </button>
      <span className="flex gap-2 font-semibold">
        <span className="text-emerald-700 dark:text-emerald-400">+{n.added}</span>
        <span className="text-amber-700 dark:text-amber-400">~{n.changed}</span>
        <span className="text-rose-700 dark:text-rose-400">−{removed}</span>
      </span>
      {(diagrams.length > 1 || (diagrams[0] && diagrams[0].diagramId !== diagramId)) && (
        <select
          className="max-w-44 rounded border border-slate-200 bg-transparent px-1 py-0.5 dark:border-slate-700 dark:bg-slate-900"
          aria-label="Diagrams with changes"
          value={diagrams.some((d) => d.diagramId === diagramId) ? diagramId : ''}
          onChange={(e) => e.target.value && onOpenDiagram(e.target.value)}
        >
          {!diagrams.some((d) => d.diagramId === diagramId) && (
            <option value="">Changes elsewhere…</option>
          )}
          {diagrams.map((d) => (
            <option key={d.diagramId} value={d.diagramId}>
              {title(d.diagramId)} ({d.count})
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        className="rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
        aria-label="Stop showing changes"
        title="Stop showing changes"
        onClick={() => useStore.setState({ shownChanges: null })}
      >
        ✕
      </button>
    </div>
  );
}

/** What the colours mean; press one to see only its boxes. */
export function Legend({ entries }: { entries: LegendEntry[] }) {
  const bar = useBarClass();
  const focus = useStore((s) => s.colorFocus);
  return (
    <div
      className={`${bar} flex max-h-20 flex-wrap items-center justify-center gap-1 overflow-y-auto border-slate-200 dark:border-slate-700`}
      role="group"
      aria-label="Legend"
      data-testid="legend"
    >
      {entries.map((e) => (
        <button
          key={e.label}
          type="button"
          className={`flex items-center gap-1.5 rounded-full px-2 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800 ${focus === e.label ? 'bg-slate-100 font-semibold dark:bg-slate-800' : ''} ${focus && focus !== e.label ? 'opacity-50' : ''}`}
          aria-pressed={focus === e.label}
          title={focus === e.label ? 'Show all boxes' : `Show only ${e.label}`}
          onClick={() => useStore.setState({ colorFocus: focus === e.label ? null : e.label })}
        >
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: e.color }} />
          {e.label}
          <span className="text-slate-400">{e.objectIds.length}</span>
        </button>
      ))}
    </div>
  );
}
