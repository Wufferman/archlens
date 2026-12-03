import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  buildLandscapeMap,
  type LandscapeMap,
  type MapEdge,
  type MapLinkView,
  type MapNode,
} from '@archlens/model';
import { HeaderActions, HeaderBar, HeaderDivider, Logo, ThemeToggle } from '../components/Header';
import { Button, Spinner } from '../components/ui';
import { LinkDialog } from '../components/LinkDialog';
import { client, errorMessage, mutate, toast, useCan, useStore } from '../store';
import { navigate } from '../lib/router';
import type { MapData } from '../data/client';

const NODE_W = 250;
const nodeHeight = (n: MapNode) => 64 + Math.min(n.linked.length, 6) * 24;

type LandscapeFlowNode = Node<{ node: MapNode; vertical: boolean }, 'landscape'>;

/** Narrow screens stack the map top to bottom, so the boxes stay readable. */
const isNarrow = () => typeof window !== 'undefined' && window.innerWidth < 640;

function LandscapeBox({ data, selected }: NodeProps<LandscapeFlowNode>) {
  const n = data.node;
  const remote = !!n.peerId;
  return (
    <div
      data-testid="map-node"
      data-name={n.name}
      className={`rounded-xl border-2 bg-white px-3 py-2.5 shadow-sm transition dark:bg-slate-900 ${
        selected ? 'ring-4 ring-brand-500/25' : ''
      } ${
        n.missing
          ? 'border-dashed border-slate-300 opacity-70 dark:border-slate-600'
          : remote
            ? 'border-violet-400 dark:border-violet-500'
            : 'border-brand-500'
      }`}
      style={{ width: NODE_W }}
    >
      <Handle
        type="target"
        position={data.vertical ? Position.Top : Position.Left}
        className="!opacity-0"
      />
      <Handle
        type="source"
        position={data.vertical ? Position.Bottom : Position.Right}
        className="!opacity-0"
      />
      <div className="flex items-center gap-1.5">
        <span className="truncate font-semibold text-slate-900 dark:text-white">{n.name}</span>
        {n.missing && <span title="Deleted, or its instance cannot be reached">⚠</span>}
      </div>
      <div className="truncate text-[11px] text-slate-500">
        {remote ? `on ${n.instanceName}` : 'Landscape'}
        {!n.missing && ` · ${n.objectCount} system${n.objectCount === 1 ? '' : 's'} & parts`}
      </div>
      {n.linked.length > 0 && (
        <ul className="mt-2 space-y-1">
          {n.linked.slice(0, 6).map((o) => (
            <li
              key={o.id ?? o.name}
              className="truncate rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {o.name}
            </li>
          ))}
          {n.linked.length > 6 && (
            <li className="text-[11px] text-slate-400">+{n.linked.length - 6} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

const nodeTypes = { landscape: LandscapeBox };

async function layout(
  map: LandscapeMap,
  vertical: boolean,
): Promise<Map<string, { x: number; y: number }>> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const res = await new ELK().layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': vertical ? 'DOWN' : 'RIGHT',
      'elk.spacing.nodeNode': '60',
      'elk.layered.spacing.nodeNodeBetweenLayers': '160',
      'elk.separateConnectedComponents': 'true',
    },
    children: map.nodes.map((n) => ({ id: n.key, width: NODE_W, height: nodeHeight(n) })),
    // One edge per pair, drawn left to right exactly as laid out.
    edges: pairsOf(map.edges).map((e) => ({ id: e.key, sources: [e.source], targets: [e.target] })),
  });
  return new Map((res.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]));
}

/** Both directions between two landscapes, drawn as one line (two lines would overlap). */
interface Pair {
  key: string;
  source: string;
  target: string;
  both: boolean;
  links: MapLinkView[];
}

function pairsOf(edges: MapEdge[]): Pair[] {
  const pairs = new Map<string, Pair>();
  for (const e of edges) {
    const key = [e.fromKey, e.toKey].sort().join('<->');
    const p = pairs.get(key);
    if (p) {
      p.both ||= p.source !== e.fromKey;
      p.links.push(...e.links);
    } else
      pairs.set(key, {
        key,
        source: e.fromKey,
        target: e.toKey,
        both: false,
        links: [...e.links],
      });
  }
  return [...pairs.values()];
}

function pairLabel(p: Pair) {
  if (p.links.length > 1) return `${p.links.length} links`;
  const l = p.links[0]!;
  return l.technology || l.description || '';
}

function MapInner() {
  const theme = useStore((s) => s.theme);
  const canLink = useCan('manageLandscapes');
  const isAdmin = useCan('admin');
  const rf = useReactFlow();
  const [data, setData] = useState<MapData | null>(null);
  const [vertical] = useState(isNarrow);
  const [positions, setPositions] = useState<Map<string, { x: number; y: number }>>(new Map());
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge'; key: string } | null>(null);
  const [adding, setAdding] = useState<{ fromLandscapeId?: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await client().map());
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, []);
  useEffect(() => {
    void load();
    const onFocus = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onFocus);
    return () => document.removeEventListener('visibilitychange', onFocus);
  }, [load]);

  const map = useMemo(() => (data ? buildLandscapeMap(data.local, data.remotes) : null), [data]);
  useEffect(() => {
    if (!map) return;
    let live = true;
    void layout(map, vertical).then((p) => {
      if (!live) return;
      setPositions(p);
      requestAnimationFrame(() => rf.fitView({ padding: 0.2, maxZoom: 1.1 }));
    });
    return () => {
      live = false;
    };
  }, [map, rf, vertical]);

  const nodes: LandscapeFlowNode[] = useMemo(
    () =>
      (map?.nodes ?? []).map((n) => ({
        id: n.key,
        type: 'landscape',
        position: positions.get(n.key) ?? { x: 0, y: 0 },
        data: { node: n, vertical },
        selected: selected?.kind === 'node' && selected.key === n.key,
      })),
    [map, positions, selected, vertical],
  );
  const pairs = useMemo(() => pairsOf(map?.edges ?? []), [map]);
  const edges: Edge[] = useMemo(
    () =>
      pairs.map((e) => {
        const broken = e.links.some((l) => l.targetMissing);
        const active = selected?.kind === 'edge' && selected.key === e.key;
        const color = broken ? '#f59e0b' : active ? '#2563eb' : '#64748b';
        return {
          id: e.key,
          source: e.source,
          target: e.target,
          label: pairLabel(e),
          labelStyle: { fontSize: 11, fill: theme === 'dark' ? '#e2e8f0' : '#334155' },
          labelBgStyle: { fill: theme === 'dark' ? '#0f172a' : '#ffffff' },
          labelBgPadding: [6, 3] as [number, number],
          style: { stroke: color, strokeWidth: active ? 2.5 : 1.75 },
          markerEnd: { type: MarkerType.ArrowClosed, color },
          ...(e.both ? { markerStart: { type: MarkerType.ArrowClosed, color } } : {}),
        };
      }),
    [pairs, selected, theme],
  );

  const selNode = selected?.kind === 'node' ? map?.nodes.find((n) => n.key === selected.key) : null;
  const selEdge = selected?.kind === 'edge' ? pairs.find((e) => e.key === selected.key) : null;
  const byKey = new Map((map?.nodes ?? []).map((n) => [n.key, n]));
  const editLink = editing ? data?.local.links.find((l) => l.id === editing) : undefined;

  const removeLink = async (id: string) => {
    if (!window.confirm('Delete this link?')) return;
    const r = await mutate(() => client().links.delete(id));
    if (r) void load();
  };

  return (
    <>
      <HeaderBar>
        <Logo />
        <HeaderDivider />
        <h1 className="truncate text-sm font-semibold">Landscape map</h1>
        <HeaderActions>
          {canLink && (
            <Button variant="ghost" onClick={() => setAdding({})} data-testid="map-add-link">
              + Link landscapes
            </Button>
          )}
          <Button variant="ghost" onClick={() => void load()}>
            Refresh
          </Button>
          {client().federation && isAdmin && (
            <Button variant="ghost" onClick={() => navigate('/connections')}>
              Connections
            </Button>
          )}
          <Button variant="ghost" onClick={() => navigate('/landscapes')}>
            All landscapes
          </Button>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      <main className="relative min-h-0 flex-1" data-testid="landscape-map">
        {!map ? (
          <div className="flex h-full items-center justify-center">
            <Spinner label="Drawing the map…" />
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            nodesDraggable
            nodesConnectable={false}
            onNodesChange={(changes) => {
              // Let people tidy the map by dragging; positions are not saved.
              for (const c of changes)
                if (c.type === 'position' && c.position)
                  setPositions((p) => new Map(p).set(c.id, c.position!));
            }}
            onNodeClick={(_, n) => setSelected({ kind: 'node', key: n.id })}
            onEdgeClick={(_, e) => setSelected({ kind: 'edge', key: e.id })}
            onPaneClick={() => setSelected(null)}
            onNodeDoubleClick={(_, n) => {
              const node = byKey.get(n.id);
              if (node && !node.peerId && !node.missing) navigate(`/l/${node.landscapeId}`);
            }}
            fitView
            minZoom={0.15}
            maxZoom={2}
            colorMode={theme}
            proOptions={{ hideAttribution: true }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={22}
              size={1.2}
              color="var(--dot-color)"
            />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
        )}
        {canLink && map && map.nodes.length > 0 && map.edges.length === 0 && !selected && (
          <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center px-4">
            <div className="pointer-events-auto rounded-xl border border-slate-200 bg-white/95 px-4 py-3 text-center text-sm shadow dark:border-slate-700 dark:bg-slate-900/95">
              No links between landscapes yet.{' '}
              <button
                type="button"
                className="font-medium text-brand-600 hover:underline"
                onClick={() => setAdding({})}
              >
                Link two landscapes
              </button>
            </div>
          </div>
        )}
        {(selNode || selEdge) && (
          <aside
            className="absolute inset-x-2 bottom-2 z-20 max-h-[60%] overflow-y-auto rounded-xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur sm:inset-x-auto sm:top-3 sm:right-3 sm:bottom-3 sm:max-h-none sm:w-80 dark:border-slate-800 dark:bg-slate-900/95"
            aria-label="Map details"
            data-testid="map-panel"
          >
            <button
              type="button"
              aria-label="Close panel"
              className="absolute top-2 right-2 rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => setSelected(null)}
            >
              ✕
            </button>
            {selNode && (
              <div className="space-y-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {selNode.peerId ? `Landscape on ${selNode.instanceName}` : 'Landscape'}
                  </div>
                  <div className="font-semibold">{selNode.name}</div>
                  {selNode.description && (
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {selNode.description}
                    </p>
                  )}
                  {selNode.missing && (
                    <p className="mt-1 text-sm text-amber-600">
                      {selNode.peerId
                        ? 'Its instance cannot be reached right now, or the connection was closed.'
                        : 'This landscape no longer exists.'}
                    </p>
                  )}
                </div>
                {!selNode.peerId && !selNode.missing && (
                  <div className="flex flex-col gap-2">
                    <Button variant="primary" onClick={() => navigate(`/l/${selNode.landscapeId}`)}>
                      Open landscape
                    </Button>
                    {canLink && (
                      <Button onClick={() => setAdding({ fromLandscapeId: selNode.landscapeId })}>
                        + Link from here
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            {selEdge && (
              <div className="space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  {byKey.get(selEdge.source)?.name} {selEdge.both ? '↔' : '→'}{' '}
                  {byKey.get(selEdge.target)?.name}
                </div>
                <ul className="space-y-3" data-testid="map-links">
                  {selEdge.links.map((l) => (
                    <li
                      key={l.id}
                      className="rounded-lg border border-slate-200 p-2.5 text-sm dark:border-slate-700"
                    >
                      <div className="font-medium">
                        {l.fromName} → {l.toName}
                        {l.targetMissing && (
                          <span className="ml-1 text-amber-600" title="The target is gone">
                            ⚠
                          </span>
                        )}
                      </div>
                      {l.description && (
                        <div className="text-slate-600 dark:text-slate-300">{l.description}</div>
                      )}
                      {l.technology && (
                        <div className="text-xs text-slate-500">[{l.technology}]</div>
                      )}
                      {l.link && !canLink ? null : l.link ? (
                        <div className="mt-2 flex gap-2">
                          <Button onClick={() => setEditing(l.link!.id)}>Edit</Button>
                          <Button variant="danger" onClick={() => void removeLink(l.link!.id)}>
                            Delete
                          </Button>
                        </div>
                      ) : (
                        <div className="mt-1 text-xs text-slate-400">
                          Made on {byKey.get(l.fromKey)?.instanceName}; only they can change it.
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        )}
      </main>
      {adding && (
        <LinkDialog
          fromLandscapeId={adding.fromLandscapeId}
          onClose={() => setAdding(null)}
          onSaved={() => void load()}
        />
      )}
      {editLink && (
        <LinkDialog link={editLink} onClose={() => setEditing(null)} onSaved={() => void load()} />
      )}
    </>
  );
}

export function MapPage() {
  return (
    <ReactFlowProvider>
      <MapInner />
    </ReactFlowProvider>
  );
}
