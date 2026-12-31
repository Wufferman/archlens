import { memo, useEffect, useRef, useState } from 'react';
import { Handle, Position, useConnection, type Node, type NodeProps } from '@xyflow/react';
import type { ModelObject } from '@archlens/model';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { usePeersOn } from '../components/Presence';
import { useStore } from '../store';
import { UptimeBadge } from '../components/Uptime';

export type ObjectNodeData = {
  object: ModelObject;
  hasChildDiagram: boolean;
  /** No diagram inside, but linked to code: zooming in opens the code (C4 level 4). */
  hasCode?: boolean;
  readOnly: boolean;
  dimmed: boolean;
  highlighted: boolean;
  /** The box's colour when boxes are not coloured by type. */
  tint?: string;
  /** What the commit being shown did to this box. */
  change?: 'added' | 'changed';
  /** Changes that commit made further in. */
  changesInside?: number;
  /** How the box (or something in it) breaks architecture rules, a line each. */
  broken?: string;
  editing: boolean;
  // Shared by all boxes (they take the box's id), so a box is only redrawn when it changes.
  onRename: (id: string, name: string | null) => void;
  onZoom: (id: string) => void;
  /** Whether a connection dragged from `fromId` may end here (see lib/connect). */
  canConnectFrom: (fromId: string, toId: string) => boolean;
};
export type ObjectFlowNode = Node<ObjectNodeData, 'object'>;

const ZOOM_BUTTON =
  'nodrag absolute right-1.5 bottom-1.5 flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 opacity-70 transition hover:border-brand-400 hover:text-brand-600 hover:opacity-100 group-hover:opacity-100 dark:border-slate-700 dark:bg-slate-800';

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

function ObjectNodeInner({ data, selected, width, height }: NodeProps<ObjectFlowNode>) {
  const { object: o, readOnly } = data;
  const color = data.tint ?? colorFor(o.type, o.external);
  // Only where a drag started, not each pointer move: otherwise every box follows the pointer.
  const connecting = useConnection((c) => c.inProgress);
  const fromId = useConnection((c) => (c.inProgress ? c.fromNode?.id : undefined));
  const dragging = !!fromId && fromId !== o.id;
  // While someone drags a connection: light up where it may end, fade where it may not.
  const isTarget = dragging && data.canConnectFrom(fromId!, o.id);
  const refused = dragging && !isTarget;
  const [draft, setDraft] = useState(o.name);
  const peers = usePeersOn(o.id);
  // Just added or changed live by an AI agent: highlight it for a moment.
  const flashing = useStore((s) => !!s.flash[o.id]);
  const push = useStore((s) => s.codeActivity[o.id]);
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
      {data.change && (
        <div
          className={`pointer-events-none absolute -inset-1.5 rounded-xl border-[3px] ${data.change === 'added' ? 'border-emerald-500' : 'border-amber-500'}`}
          data-testid={`change-${data.change}-${o.name}`}
        />
      )}
      {(data.change || data.changesInside) && (
        <span
          className={`absolute -top-3.5 left-2 z-10 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white ${data.change === 'added' ? 'bg-emerald-600' : 'bg-amber-600'}`}
        >
          {data.change === 'added' ? '+ added' : data.change ? '~ changed' : ''}
          {data.changesInside ? `${data.change ? ' · ' : ''}${data.changesInside} inside` : ''}
        </span>
      )}
      <div
        className={`relative flex h-full w-full flex-col overflow-hidden border bg-white shadow-sm transition-[opacity,box-shadow] duration-200 dark:bg-slate-900 ${shape} ${
          data.dimmed || refused ? 'opacity-30' : ''
        } ${selected ? 'shadow-md ring-2 ring-offset-1 dark:ring-offset-slate-950' : ''} ${
          isTarget ? 'outline-2 outline-offset-4 outline-dashed outline-brand-500' : ''
        } ${
          data.highlighted ? 'shadow-lg ring-4' : ''
        } ${flashing ? 'shadow-lg ring-4 ring-violet-400' : ''}`}
        data-flash={flashing ? 'true' : undefined}
        style={{
          width,
          height,
          borderColor: o.external && !data.tint ? '#cbd5e1' : `${color}66`,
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
            <span className="flex-1" />
            {data.broken && (
              <button
                type="button"
                className="nodrag flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] leading-none font-bold text-white"
                title={`Breaks a rule\n${data.broken}`}
                aria-label={`${o.name} breaks a rule`}
                data-testid={`broken-${o.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  useStore.setState({ checksOpen: true, zonePanel: null });
                }}
              >
                !
              </button>
            )}
            <UptimeBadge objectId={o.id} inside />
            {o.source?.repo && (
              <span
                className="font-mono normal-case tracking-normal text-slate-400"
                title={`Code: ${o.source.repo}${o.source.path ? ` / ${o.source.path}` : ''}`}
                data-testid="code-badge"
              >
                {'</>'}
              </span>
            )}
            {push && (
              <span
                className={`h-2 w-2 rounded-full ${push.drift ? 'bg-rose-500' : push.structural ? 'bg-amber-500' : 'bg-sky-500'}`}
                title={[
                  push.drift &&
                    `Model out of date: the code suggests ${push.drift} change${push.drift === 1 ? '' : 's'}`,
                  push.files > 0 &&
                    `Code changed: ${push.message || push.sha.slice(0, 7)}${push.author ? ` (${push.author})` : ''}${push.structural ? ' · rescan suggested' : ''}`,
                ]
                  .filter(Boolean)
                  .join('\n')}
                data-testid={push.drift ? 'model-out-of-date' : 'code-changed'}
              />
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
                if (e.key === 'Enter') data.onRename(o.id, draft.trim() || null);
                if (e.key === 'Escape') data.onRename(o.id, null);
              }}
              onBlur={() => data.onRename(o.id, draft.trim() || null)}
            />
          ) : (
            <div
              className={`box-name truncate text-[15px] font-semibold leading-tight ${o.external ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}
              title={o.name}
            >
              {o.name}
            </div>
          )}
          {o.source?.repo && o.source.path && (
            <div
              className="detail truncate font-mono text-[10px] text-slate-400"
              title={o.source.path}
              data-testid="code-path"
            >
              {o.source.path}/
            </div>
          )}
          {o.technologies.length > 0 && (
            <div className="detail flex flex-wrap gap-1 overflow-hidden" style={{ maxHeight: 20 }}>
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
              className="detail line-clamp-2 text-[11.5px] leading-snug text-slate-500 dark:text-slate-400"
              title={o.description}
            >
              {o.description}
            </p>
          )}
        </div>
      </div>
      {data.hasChildDiagram ? (
        <button
          type="button"
          title="Zoom in (Z)"
          aria-label={`Zoom into ${o.name}`}
          className={ZOOM_BUTTON}
          onClick={(e) => {
            e.stopPropagation();
            data.onZoom(o.id);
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
      ) : (
        data.hasCode && (
          <button
            type="button"
            title="Zoom into the code (Z)"
            aria-label={`Zoom into the code of ${o.name}`}
            className={ZOOM_BUTTON}
            data-testid="code-zoom"
            onClick={(e) => {
              e.stopPropagation();
              data.onZoom(o.id);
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
              strokeLinejoin="round"
            >
              <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
            </svg>
          </button>
        )
      )}
      {!readOnly &&
        SIDES.map((side) => (
          // Drag from a dot to connect. Shown on hover, and on the selected box so that touch
          // screens (no hover) can connect too: tap a box, then drag one of its dots.
          <Handle
            key={side}
            id={side}
            type="source"
            position={side}
            title="Drag to connect"
            data-testid={`connect-${side}`}
            className={`!h-[calc(14px/var(--zoom,1))] !w-[calc(14px/var(--zoom,1))] !border-2 !border-white shadow transition-opacity pointer-coarse:!h-[calc(20px/var(--zoom,1))] pointer-coarse:!w-[calc(20px/var(--zoom,1))] ${
              selected && !connecting ? '!opacity-100' : '!opacity-0 group-hover:!opacity-100'
            }`}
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
