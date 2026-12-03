import { memo, useEffect, useRef, useState } from 'react';
import { Handle, Position, useConnection, type Node, type NodeProps } from '@xyflow/react';
import type { ModelObject } from '@archlens/model';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { usePeersOn } from '../components/Presence';
import { useStore } from '../store';

export type ObjectNodeData = {
  object: ModelObject;
  hasChildDiagram: boolean;
  readOnly: boolean;
  dimmed: boolean;
  highlighted: boolean;
  editing: boolean;
  onRename: (name: string | null) => void;
  onZoom: () => void;
};
export type ObjectFlowNode = Node<ObjectNodeData, 'object'>;

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

function ObjectNodeInner({ data, selected, width, height }: NodeProps<ObjectFlowNode>) {
  const { object: o, readOnly } = data;
  const color = colorFor(o.type, o.external);
  const connection = useConnection();
  const isTarget = connection.inProgress && connection.fromNode?.id !== o.id;
  const [draft, setDraft] = useState(o.name);
  const peers = usePeersOn(o.id);
  // Just added or changed live by an AI agent: highlight it for a moment.
  const flashing = useStore((s) => !!s.flash[o.id]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (data.editing) {
      setDraft(o.name);
      requestAnimationFrame(() => input.current?.select());
    }
    // Only when editing starts: a rename by someone else must not reset what you are typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.editing]);

  const shape =
    o.type === 'actor'
      ? 'rounded-[28px]'
      : o.type === 'store'
        ? 'rounded-[8px] rounded-t-[22px] rounded-b-[22px]'
        : o.type === 'component'
          ? 'rounded-md'
          : 'rounded-lg';

  return (
    <div
      className="group relative h-full w-full"
      style={{ width, height }}
      data-testid={`node-${o.name}`}
      data-object-id={o.id}
    >
      {peers.length > 0 && (
        // Someone else has this selected: outline it in their colour with their name.
        <div
          className="pointer-events-none absolute -inset-1.5 z-10 rounded-xl border-2"
          style={{ borderColor: peers[0]!.color }}
          data-testid={`peer-selection-${o.name}`}
        >
          <span
            className="absolute -top-5 left-0 max-w-full truncate rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
            style={{ background: peers[0]!.color }}
          >
            {peers.map((p) => p.name).join(', ')}
          </span>
        </div>
      )}
      <div
        className={`relative flex h-full w-full flex-col overflow-hidden border bg-white shadow-sm transition-[opacity,box-shadow] duration-200 dark:bg-slate-900 ${shape} ${
          data.dimmed ? 'opacity-30' : ''
        } ${selected ? 'shadow-md ring-2 ring-offset-1 dark:ring-offset-slate-950' : ''} ${
          data.highlighted ? 'shadow-lg ring-4' : ''
        } ${flashing ? 'shadow-lg ring-4 ring-violet-400' : ''}`}
        data-flash={flashing ? 'true' : undefined}
        style={{
          width,
          height,
          borderColor: o.external ? '#cbd5e1' : `${color}66`,
          // @ts-expect-error CSS custom property for the ring colour
          '--tw-ring-color': data.highlighted ? `${color}55` : color,
        }}
      >
        <div className="h-1.5 w-full shrink-0" style={{ background: color }} />
        <div className="flex min-h-0 flex-1 flex-col gap-1 px-3 py-2">
          <div
            className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider"
            style={{ color }}
          >
            <TypeIcon type={o.type} size={12} color={color} />
            {TYPE_LABELS[o.type]}
            {o.external && (
              <span className="text-slate-400 normal-case tracking-normal">· external</span>
            )}
          </div>
          {data.editing ? (
            <input
              ref={input}
              aria-label="Object name"
              className="nodrag w-full rounded border border-slate-300 bg-white px-1 text-sm font-semibold text-slate-900 outline-none focus:border-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') data.onRename(draft.trim() || null);
                if (e.key === 'Escape') data.onRename(null);
              }}
              onBlur={() => data.onRename(draft.trim() || null)}
            />
          ) : (
            <div
              className={`truncate text-[15px] font-semibold leading-tight ${o.external ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}
              title={o.name}
            >
              {o.name}
            </div>
          )}
          {o.technologies.length > 0 && (
            <div className="flex flex-wrap gap-1 overflow-hidden" style={{ maxHeight: 20 }}>
              {o.technologies.slice(0, 4).map((t) => (
                <span
                  key={t}
                  className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                >
                  {t}
                </span>
              ))}
            </div>
          )}
          {o.description && (
            <p
              className="line-clamp-2 text-[11.5px] leading-snug text-slate-500 dark:text-slate-400"
              title={o.description}
            >
              {o.description}
            </p>
          )}
        </div>
      </div>
      {data.hasChildDiagram && (
        <button
          type="button"
          title="Zoom in (Z)"
          aria-label={`Zoom into ${o.name}`}
          className="nodrag absolute right-1.5 bottom-1.5 flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 opacity-70 transition hover:border-brand-400 hover:text-brand-600 hover:opacity-100 group-hover:opacity-100 dark:border-slate-700 dark:bg-slate-800"
          onClick={(e) => {
            e.stopPropagation();
            data.onZoom();
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          >
            <circle cx="11" cy="11" r="6" />
            <path d="m20 20-4.5-4.5M11 8v6M8 11h6" />
          </svg>
        </button>
      )}
      {!readOnly &&
        SIDES.map((side) => (
          <Handle
            key={side}
            id={side}
            type="source"
            position={side}
            className="!h-3 !w-3 !border-2 !border-white !opacity-0 transition-opacity group-hover:!opacity-100"
            style={{ background: color }}
          />
        ))}
      {!readOnly && (
        <Handle
          type="target"
          id="target"
          position={Position.Top}
          isConnectableStart={false}
          className="!absolute !inset-0 !h-full !w-full !translate-none !transform-none !rounded-none !border-0 !bg-transparent !opacity-0"
          style={{ pointerEvents: isTarget ? 'all' : 'none' }}
        />
      )}
    </div>
  );
}

export const ObjectNode = memo(ObjectNodeInner);
