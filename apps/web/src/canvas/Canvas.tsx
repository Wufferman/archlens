import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ViewportPortal,
  applyNodeChanges,
  useReactFlow,
  type Connection as FlowConnection,
  type Node,
  type NodeChange,
  type OnSelectionChangeParams,
} from '@xyflow/react';
import {
  childDiagramOf,
  computeDiagramView,
  descendantsOf,
  edgeForConnection,
  type DiagramView,
  type ObjectType,
} from '@archlens/model';
import { useStore } from '../store';
import { reportPresence } from '../lib/live';
import {
  createConnection,
  createObjectOnDiagram,
  movePlacements,
  placeExistingObject,
  updateObject,
} from '../actions';
import { ObjectNode, type ObjectFlowNode } from './ObjectNode';
import { BoundaryNode, type BoundaryFlowNode } from './BoundaryNode';
import { ConnectionEdge, type ConnectionFlowEdge } from './ConnectionEdge';
import { TYPE_COLORS, TYPE_LABELS } from '../lib/c4';

const nodeTypes = { object: ObjectNode, boundary: BoundaryNode };
const edgeTypes = { connection: ConnectionEdge };
export const DRAG_OBJECT = 'application/x-archlens-object';
export const DRAG_TYPE = 'application/x-archlens-type';
const BOUNDARY_ID = '__boundary';
const PAD = 40;

export function useDiagramView(diagramId: string): DiagramView | null {
  const snapshot = useStore((s) => s.snapshot);
  return useMemo(
    () => (snapshot ? computeDiagramView(snapshot, diagramId) : null),
    [snapshot, diagramId],
  );
}

/** Highlight state for the flow being played on this diagram. */
function useFlowHighlight(view: DiagramView | null) {
  const flowPlay = useStore((s) => s.flowPlay);
  const flows = useStore((s) => s.snapshot?.flows);
  return useMemo(() => {
    if (!view || !flowPlay || !flows) return null;
    const flow = flows.find((f) => f.id === flowPlay.flowId);
    if (!flow || flow.diagramId !== view.diagram.id) return null;
    const step = flow.steps[flowPlay.step];
    const edge = step ? edgeForConnection(view, step.connectionId) : undefined;
    const stepNumbers = new Map<string, number>();
    flow.steps.forEach((st, i) => {
      const e = edgeForConnection(view, st.connectionId);
      if (e && i <= flowPlay.step && !stepNumbers.has(e.id)) stepNumbers.set(e.id, i + 1);
    });
    if (edge) stepNumbers.set(edge.id, flowPlay.step + 1);
    return {
      edgeId: edge?.id ?? null,
      nodeIds: edge ? new Set([edge.originId, edge.targetId]) : new Set<string>(),
      stepNumbers,
    };
  }, [view, flowPlay, flows]);
}

interface CanvasProps {
  diagramId: string;
  readOnly?: boolean;
  onZoomInto: (diagramId: string) => void;
}

export function Canvas({ diagramId, readOnly = false, onZoomInto }: CanvasProps) {
  const view = useDiagramView(diagramId);
  const snapshot = useStore((s) => s.snapshot);
  const editingObjectId = useStore((s) => s.editingObjectId);
  const theme = useStore((s) => s.theme);
  const highlight = useFlowHighlight(view);
  const rf = useReactFlow();
  const [nodes, setNodes] = useState<Node[]>([]);
  const pendingMoves = useRef(new Map<string, { id: string; x: number; y: number }>());
  const moveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // While an AI agent edits live, keep what it adds in sight: once it pauses, show everything.
  const agentEditing = useStore((s) => !!s.agentEditing);
  const wasAgentEditing = useRef(false);
  useEffect(() => {
    if (wasAgentEditing.current && !agentEditing)
      void rf.fitView({ padding: 0.18, maxZoom: 1.1, duration: 500 });
    wasAgentEditing.current = agentEditing;
  }, [agentEditing, rf]);

  const zoomInto = useCallback(
    (objectId: string) => {
      const d = snapshot ? childDiagramOf(objectId, snapshot.diagrams) : undefined;
      if (d) onZoomInto(d.id);
    },
    [snapshot, onZoomInto],
  );

  // Build React Flow nodes from the view, keeping positions of nodes being dragged.
  useEffect(() => {
    if (!view || !snapshot) return;
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      const objectNodes: ObjectFlowNode[] = view.nodes.map(({ placement: p, object }) => {
        const old = prevById.get(object.id);
        const dragging = old?.dragging;
        return {
          id: object.id,
          type: 'object',
          position: dragging ? old!.position : { x: p.x, y: p.y },
          width: p.w,
          height: p.h,
          selected: old?.selected ?? false,
          dragging,
          draggable: !readOnly,
          connectable: !readOnly,
          zIndex: 2,
          data: {
            object,
            hasChildDiagram: !!childDiagramOf(object.id, snapshot.diagrams),
            readOnly,
            dimmed: !!highlight && !highlight.nodeIds.has(object.id),
            highlighted: !!highlight?.nodeIds.has(object.id),
            editing: editingObjectId === object.id && !readOnly,
            onRename: (name) => {
              useStore.setState({ editingObjectId: null });
              if (name && name !== object.name) void updateObject(object.id, { name });
            },
            onZoom: () => zoomInto(object.id),
          },
        };
      });
      return objectNodes;
    });
  }, [view, snapshot, readOnly, highlight, editingObjectId, zoomInto]);

  // Scope boundary (e.g. the system frame on an App diagram), sized around its inner objects.
  const boundary = useMemo<BoundaryFlowNode | null>(() => {
    if (!view?.scope || !snapshot) return null;
    const inner = new Set(descendantsOf(view.scope.id, snapshot.objects).map((o) => o.id));
    const members = nodes.filter((n) => inner.has(n.id));
    if (!members.length) return null;
    const minX = Math.min(...members.map((n) => n.position.x)) - PAD;
    const minY = Math.min(...members.map((n) => n.position.y)) - PAD;
    const maxX = Math.max(...members.map((n) => n.position.x + (n.width ?? 0))) + PAD;
    const maxY = Math.max(...members.map((n) => n.position.y + (n.height ?? 0))) + PAD;
    return {
      id: BOUNDARY_ID,
      type: 'boundary',
      position: { x: minX, y: minY },
      width: maxX - minX,
      height: maxY - minY,
      data: { object: view.scope },
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: false,
      zIndex: 0,
    };
  }, [view, snapshot, nodes]);

  const allNodes = useMemo(
    () => (boundary ? [boundary as Node, ...nodes] : nodes),
    [boundary, nodes],
  );

  const edges = useMemo<ConnectionFlowEdge[]>(() => {
    if (!view) return [];
    return view.edges.map((e) => {
      const hl = highlight?.edgeId === e.id;
      const marker = {
        type: MarkerType.ArrowClosed,
        width: 16,
        height: 16,
        color: hl ? 'var(--brand)' : 'var(--edge-color)',
      };
      return {
        id: e.id,
        type: 'connection',
        source: e.originId,
        target: e.targetId,
        selectable: true,
        deletable: false,
        markerEnd: e.direction === 'none' ? undefined : marker,
        markerStart: e.direction === 'bidirectional' ? marker : undefined,
        data: {
          view: e,
          dimmed: !!highlight && !hl,
          highlighted: hl,
          stepNumber: highlight?.stepNumbers.get(e.id),
        },
      };
    });
  }, [view, highlight]);

  const flushMoves = useCallback(() => {
    const moves = [...pendingMoves.current.values()];
    pendingMoves.current.clear();
    if (!view) return;
    const byObject = new Map(view.nodes.map((n) => [n.object.id, n.placement.id]));
    const out = moves
      .map((m) => ({ id: byObject.get(m.id)!, x: Math.round(m.x), y: Math.round(m.y) }))
      .filter((m) => m.id);
    void movePlacements(diagramId, out);
  }, [view, diagramId]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((ns) =>
      applyNodeChanges(
        changes.filter((c) => !('id' in c) || c.id !== BOUNDARY_ID),
        ns,
      ),
    );
  }, []);

  const onNodeDragStop = useCallback(
    (_: unknown, _node: Node, dragged: Node[]) => {
      for (const n of dragged) {
        if (n.id === BOUNDARY_ID) continue;
        pendingMoves.current.set(n.id, { id: n.id, x: n.position.x, y: n.position.y });
      }
      if (moveTimer.current) clearTimeout(moveTimer.current);
      moveTimer.current = setTimeout(flushMoves, 250); // debounce saves
    },
    [flushMoves],
  );
  useEffect(
    () => () => {
      if (moveTimer.current) {
        clearTimeout(moveTimer.current);
        flushMoves();
      }
    },
    [flushMoves],
  );

  const onConnect = useCallback((c: FlowConnection) => {
    if (c.source && c.target && c.source !== c.target) void createConnection(c.source, c.target);
  }, []);

  const onSelectionChange = useCallback(
    ({ nodes: sn, edges: se }: OnSelectionChangeParams) => {
      if (sn.length === 1 && se.length === 0) {
        useStore.setState({ selection: { kind: 'object', id: sn[0]!.id } });
      } else if (se.length === 1 && sn.length === 0) {
        const e = view?.edges.find((x) => x.id === se[0]!.id);
        if (!e) return;
        useStore.setState({
          selection:
            e.kind === 'direct'
              ? { kind: 'connection', id: e.id }
              : { kind: 'lifted', edgeId: e.id, connectionIds: e.connectionIds },
        });
      } else if (sn.length === 0 && se.length === 0) {
        const cur = useStore.getState().selection;
        // keep selections made from the tree/side panel for objects not on this diagram
        if (cur && cur.kind === 'object' && !view?.nodes.some((n) => n.object.id === cur.id))
          return;
        useStore.setState({ selection: null });
      }
    },
    [view],
  );

  // Keep React Flow's selection in sync when selection changes from outside (tree, panel).
  const selection = useStore((s) => s.selection);
  useEffect(() => {
    if (selection?.kind !== 'object') return;
    const id = selection.id;
    setNodes((ns) =>
      ns.some((n) => n.id === id && !n.selected)
        ? ns.map((n) => ({ ...n, selected: n.id === id }))
        : ns,
    );
  }, [selection]);

  const onDragOver = (e: DragEvent) => {
    if (readOnly) return;
    if (e.dataTransfer.types.includes(DRAG_OBJECT) || e.dataTransfer.types.includes(DRAG_TYPE)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDrop = (e: DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const objectId = e.dataTransfer.getData(DRAG_OBJECT);
    const type = e.dataTransfer.getData(DRAG_TYPE) as ObjectType;
    if (objectId)
      void placeExistingObject(
        objectId,
        diagramId,
        Math.round(pos.x - 100),
        Math.round(pos.y - 60),
      );
    else if (type)
      void createObjectOnDiagram(
        type,
        `New ${TYPE_LABELS[type]}`,
        diagramId,
        Math.round(pos.x - 100),
        Math.round(pos.y - 60),
      );
  };

  if (!view) return null;
  const empty = view.nodes.length === 0;

  return (
    <div
      className="relative h-full w-full"
      onDragOver={onDragOver}
      onDrop={onDrop}
      onPointerMove={(e) => {
        if (e.pointerType !== 'mouse') return; // touch has no hovering pointer to share
        reportPresence({ cursor: rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
      }}
      onPointerLeave={() => reportPresence({ cursor: null })}
      data-testid="canvas"
    >
      <ReactFlow
        nodes={allNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        onSelectionChange={onSelectionChange}
        onNodeDoubleClick={(_, n) => {
          if (!readOnly && n.id !== BOUNDARY_ID) useStore.setState({ editingObjectId: n.id });
        }}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        elementsSelectable
        deleteKeyCode={null}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        connectionRadius={40}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1.1 }}
        minZoom={0.15}
        maxZoom={2.5}
        colorMode={theme}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: 'connection' }}
      >
        <RemoteCursors diagramId={diagramId} />
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--dot-color)" />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          className="!hidden md:!block"
          nodeColor={(n) => {
            const o = (n.data as { object?: { type: ObjectType; external: boolean } }).object;
            if (!o || n.type === 'boundary') return 'transparent';
            return o.external ? '#cbd5e1' : TYPE_COLORS[o.type];
          }}
          nodeBorderRadius={6}
        />
      </ReactFlow>
      {empty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="max-w-sm rounded-xl border border-dashed border-slate-300 bg-white/80 p-6 text-center shadow-sm backdrop-blur dark:border-slate-700 dark:bg-slate-900/80">
            <div className="text-base font-semibold text-slate-800 dark:text-slate-100">
              This diagram is empty
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {readOnly
                ? 'Nothing has been added here yet.'
                : 'Drag a type from the toolbar, or an existing object from the model tree, onto the canvas.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/** Other people's pointers on this diagram, in diagram coordinates (they pan and zoom along). */
function RemoteCursors({ diagramId }: { diagramId: string }) {
  const peers = useStore((s) => s.peers);
  const here = peers.filter((p) => p.cursor && p.view === 'diagrams' && p.diagramId === diagramId);
  if (!here.length) return null;
  return (
    <ViewportPortal>
      {here.map((p) => (
        <div
          key={p.clientId}
          className="pointer-events-none absolute left-0 top-0 z-[1000] transition-transform duration-100 ease-linear"
          style={{ transform: `translate(${p.cursor!.x}px, ${p.cursor!.y}px)` }}
          data-testid={`cursor-${p.name}`}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
            <path d="M1 1l6.5 15 2.2-6.3L16 7.5z" fill={p.color} stroke="white" strokeWidth="1.2" />
          </svg>
          <span
            className="ml-3 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold text-white shadow"
            style={{ background: p.color }}
          >
            {p.name}
          </span>
        </div>
      ))}
    </ViewportPortal>
  );
}
