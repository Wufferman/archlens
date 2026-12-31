import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from 'react';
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
  useStore as useFlowStore,
  type Connection as FlowConnection,
  type ConnectionLineComponentProps,
  type FinalConnectionState,
  type Node,
  type NodeChange,
  type OnSelectionChangeParams,
} from '@xyflow/react';
import {
  changesOnDiagram,
  childDiagramOf,
  computeDiagramView,
  outsideEdgeIds,
  creatableTypes,
  descendantsOf,
  edgeForConnection,
  indexById,
  representativeOn,
  resolveSource,
  type DiagramView,
  type ObjectType,
  type ViewEdge,
} from '@archlens/model';
import { setShowOutsideLines, useStore } from '../store';
import type { CodeActivity } from '@archlens/core';
import { reportPresence } from '../lib/live';
import { connectObjects, connectProblem, connectToNewObject } from '../lib/connect';
import {
  createObjectOnDiagram,
  movePlacements,
  placeExistingObject,
  updateObject,
} from '../actions';
import { ObjectNode, type ObjectFlowNode } from './ObjectNode';
import { BoundaryNode, type BoundaryFlowNode } from './BoundaryNode';
import { ZoneNode, type ZoneFlowNode } from './ZoneNode';
import {
  BROKEN_COLOR,
  CHANGE_COLORS,
  ConnectionEdge,
  type ConnectionFlowEdge,
} from './ConnectionEdge';
import { ChangesBar, GhostNode, Legend, type GhostFlowNode } from './overlays';
import { useViolations } from '../lib/checks';
import { legendFor } from '../lib/overlay';
import { TYPE_COLORS, TYPE_LABELS } from '../lib/c4';
import { bundleEdges, type BundleBox, type BundleJoints } from '../lib/bundles';

const nodeTypes = { object: ObjectNode, boundary: BoundaryNode, zone: ZoneNode, ghost: GhostNode };
const edgeTypes = { connection: ConnectionEdge };
export const DRAG_OBJECT = 'application/x-archlens-object';
/** Further out than this, boxes show only name and status and lines only their label (see index.css). */
const DETAIL_ZOOM = 0.7;
export const DRAG_TYPE = 'application/x-archlens-type';
const NO_ACTIVITY: CodeActivity = {};
const BOUNDARY_ID = '__boundary';
/** Frames drawn around boxes (the scope boundary, zones): not dragged, selected or opened. */
const isFrame = (id: string) => id.startsWith('__');

const renameObject = (id: string, name: string | null) => {
  const { snapshot } = useStore.getState();
  useStore.setState({ editingObjectId: null });
  const current = snapshot?.objects.find((o) => o.id === id)?.name;
  if (name && name !== current) void updateObject(id, { name });
};
const canConnectFrom = (fromId: string, toId: string) => {
  const { snapshot } = useStore.getState();
  return !!snapshot && !connectProblem(snapshot, fromId, toId);
};

/** Whether two plain objects hold the same values, field by field. */
function sameFields(a: object, b: object, except: string[] = []): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(y);
  return (
    keys.length === Object.keys(x).length && keys.every((k) => except.includes(k) || x[k] === y[k])
  );
}
const samePoint = (a?: { x: number; y: number }, b?: { x: number; y: number }) =>
  a?.x === b?.x && a?.y === b?.y;
const markerColor = (e: ConnectionFlowEdge) =>
  [e.markerStart, e.markerEnd].map((m) => (typeof m === 'object' ? m.color : '')).join();
function sameEdge(a: ConnectionFlowEdge, b: ConnectionFlowEdge): boolean {
  return (
    a.source === b.source &&
    a.target === b.target &&
    markerColor(a) === markerColor(b) &&
    sameFields(a.data!, b.data!, ['joints', 'view']) &&
    (a.data!.view === b.data!.view || a.id.startsWith('__gone:')) &&
    samePoint(a.data!.joints?.start, b.data!.joints?.start) &&
    samePoint(a.data!.joints?.end, b.data!.joints?.end)
  );
}

/** The line while dragging a new connection: an arrow, red where it cannot end. */
function ConnectLine({ fromX, fromY, toX, toY, connectionStatus }: ConnectionLineComponentProps) {
  const color = connectionStatus === 'invalid' ? '#e11d48' : 'var(--brand)';
  const angle = Math.atan2(toY - fromY, toX - fromX);
  const head = (a: number) => `${toX - 11 * Math.cos(angle + a)},${toY - 11 * Math.sin(angle + a)}`;
  return (
    <g>
      <path
        d={`M${fromX},${fromY} L${toX},${toY}`}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeDasharray="6 4"
      />
      <polygon points={`${toX},${toY} ${head(0.45)} ${head(-0.45)}`} fill={color} />
    </g>
  );
}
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
  /** C4 level 4: open the code of a box that has no diagram of its own (not in shared views). */
  onZoomIntoCode?: (objectId: string) => void;
}

export function Canvas({ diagramId, readOnly = false, onZoomInto, onZoomIntoCode }: CanvasProps) {
  const fullView = useDiagramView(diagramId);
  const snapshot = useStore((s) => s.snapshot);
  const editingObjectId = useStore((s) => s.editingObjectId);
  const theme = useStore((s) => s.theme);
  const highlight = useFlowHighlight(fullView);
  const selectedEdgeId = useStore((s) =>
    s.selection?.kind === 'connection'
      ? s.selection.id
      : s.selection?.kind === 'lifted'
        ? s.selection.edgeId
        : null,
  );
  // Zoomed into a system or app, the lines between the boxes around it are about other systems:
  // left out unless asked for. A line still shows while it is selected or a playing flow uses it.
  const showOutside = useStore((s) => s.showOutsideLines);
  const outside = useMemo(
    () => (fullView && snapshot ? outsideEdgeIds(fullView, snapshot.objects) : new Set<string>()),
    [fullView, snapshot],
  );
  const view = useMemo(() => {
    if (!fullView || showOutside || !outside.size) return fullView;
    const keep = (e: ViewEdge) =>
      !outside.has(e.id) ||
      e.id === selectedEdgeId ||
      e.id === highlight?.edgeId ||
      !!highlight?.stepNumbers.has(e.id);
    return { ...fullView, edges: fullView.edges.filter(keep) };
  }, [fullView, showOutside, outside, selectedEdgeId, highlight]);
  // The box under the pointer, or else the selected one: its lines stand out and the other
  // lines fade (with a selection, the boxes it doesn't talk to fade too).
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const selectedObjectId = useStore((s) =>
    s.selection?.kind === 'object' ? s.selection.id : null,
  );
  const focusOf = useCallback(
    (id: string | null) => {
      // A playing flow decides what stands out.
      if (!view || !id || highlight || !view.nodes.some((n) => n.object.id === id)) return null;
      const edgeIds = new Set<string>();
      const nodeIds = new Set([id]);
      for (const e of view.edges) {
        if (e.originId !== id && e.targetId !== id) continue;
        edgeIds.add(e.id);
        nodeIds.add(e.originId);
        nodeIds.add(e.targetId);
      }
      return { edgeIds, nodeIds };
    },
    [view, highlight],
  );
  const focus = useMemo(
    () => focusOf(hoveredId ?? selectedObjectId),
    [focusOf, hoveredId, selectedObjectId],
  );
  // Boxes only fade for a selection: on hover they would flicker as the pointer moves, and
  // the boxes are left alone so a hover never rebuilds them.
  const fadedBoxes = useMemo(
    () => focusOf(selectedObjectId)?.nodeIds ?? null,
    [focusOf, selectedObjectId],
  );
  // Boxes coloured by technology, tag, uptime or code, with a legend whose entries can be picked.
  const colorBy = useStore((s) => s.colorBy);
  const colorFocus = useStore((s) => s.colorFocus);
  const codeActivity = useStore((s) => (s.colorBy === 'code' ? s.codeActivity : NO_ACTIVITY));
  const uptime = useStore((s) => (s.colorBy === 'uptime' ? s.uptime : null));
  const legend = useMemo(
    () =>
      view && snapshot
        ? legendFor(
            colorBy,
            view.nodes.map((n) => n.object),
            snapshot,
            codeActivity,
            uptime,
          )
        : null,
    [view, snapshot, colorBy, codeActivity, uptime],
  );
  const tints = useMemo(
    () => new Map(legend?.flatMap((e) => e.objectIds.map((id) => [id, e] as const))),
    [legend],
  );
  // The changes of a commit picked in the history, drawn on the diagram as it is now.
  const shownChanges = useStore((s) => s.shownChanges);
  const changed = useMemo(
    () =>
      fullView && snapshot && shownChanges
        ? changesOnDiagram(fullView, snapshot, shownChanges.changes)
        : null,
    [fullView, snapshot, shownChanges],
  );
  // Where the model breaks its rules: on the box itself, or on the one it is in.
  const violations = useViolations();
  const broken = useMemo(() => {
    const boxes = new Map<string, string>();
    const lines = new Set(violations.flatMap((v) => v.connectionIds));
    if (view && snapshot && violations.length) {
      const placed = new Set(view.nodes.map((n) => n.object.id));
      const index = indexById(snapshot.objects);
      const messages = new Map<string, Set<string>>();
      for (const v of violations)
        for (const id of v.objectIds) {
          const at = representativeOn(id, placed, index);
          if (at) messages.set(at, (messages.get(at) ?? new Set()).add(v.message));
        }
      for (const [id, m] of messages)
        boxes.set(
          id,
          [...m].slice(0, 5).join('\n') + (m.size > 5 ? `\nand ${m.size - 5} more` : ''),
        );
    }
    return { boxes, lines };
  }, [view, snapshot, violations]);
  const rf = useReactFlow();
  // The canvas zoom, for things that keep their size on screen (the connect dots).
  const zoom = useFlowStore((s) => s.transform[2]);
  const [nodes, setNodes] = useState<Node[]>([]);
  // A connection dropped on empty canvas: offer a new box there, already connected.
  const [dropMenu, setDropMenu] = useState<{
    fromId: string;
    left: number;
    top: number;
    x: number;
    y: number;
  } | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const menuOpenedAt = useRef(0);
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

  // Reads the model when it is called, so its identity survives edits and boxes keep their data.
  const zoomHandlers = useRef({ onZoomInto, onZoomIntoCode });
  zoomHandlers.current = { onZoomInto, onZoomIntoCode };
  const zoomInto = useCallback((objectId: string) => {
    const snap = useStore.getState().snapshot;
    const d = snap ? childDiagramOf(objectId, snap.diagrams) : undefined;
    if (d) zoomHandlers.current.onZoomInto(d.id);
    else zoomHandlers.current.onZoomIntoCode?.(objectId);
  }, []);
  const canZoomIntoCode = !!onZoomIntoCode;

  // Build React Flow nodes from the view, keeping positions of nodes being dragged.
  useEffect(() => {
    if (!view || !snapshot) return;
    const index = indexById(snapshot.objects);
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      const objectNodes: ObjectFlowNode[] = view.nodes.map(({ placement: p, object }) => {
        const old = prevById.get(object.id);
        const dragging = old?.dragging;
        const data: ObjectFlowNode['data'] = {
          object,
          hasChildDiagram: !!childDiagramOf(object.id, snapshot.diagrams),
          hasCode:
            canZoomIntoCode &&
            object.type !== 'actor' &&
            !!resolveSource(snapshot, object.id, index),
          readOnly,
          dimmed:
            (!!highlight && !highlight.nodeIds.has(object.id)) ||
            (!!fadedBoxes && !fadedBoxes.has(object.id)) ||
            (!!legend && !!colorFocus && tints.get(object.id)?.label !== colorFocus) ||
            (!!changed && !changed.objects.has(object.id) && !changed.inside.has(object.id)),
          highlighted: !!highlight?.nodeIds.has(object.id),
          tint: tints.get(object.id)?.color,
          change: changed?.objects.get(object.id),
          changesInside: changed?.inside.get(object.id),
          broken: broken.boxes.get(object.id),
          editing: editingObjectId === object.id && !readOnly,
          onRename: renameObject,
          onZoom: zoomInto,
          canConnectFrom,
        };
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
          // Unchanged boxes keep their data, so an edit only redraws the boxes it touches.
          data: old && sameFields(old.data, data) ? (old as ObjectFlowNode).data : data,
        };
      });
      return objectNodes;
    });
  }, [
    view,
    snapshot,
    readOnly,
    highlight,
    fadedBoxes,
    editingObjectId,
    zoomInto,
    canZoomIntoCode,
    tints,
    legend,
    colorFocus,
    changed,
    broken,
  ]);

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

  // Zones on the system landscape: a coloured frame around each zone's boxes. Every zone has its own margin, so
  // frames around the same box stay apart, and a box in several zones sits where they cross.
  const zones = snapshot?.zones;
  const zoneNodes = useMemo<ZoneFlowNode[]>(() => {
    if (!zones?.length || view?.diagram.level !== 'context') return [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return [...zones]
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((zone, i) => {
        const members = zone.objectIds.map((id) => byId.get(id)).filter((n): n is Node => !!n);
        if (!members.length) return [];
        // Frames step out by 12 px per zone, and their labels by 24 px, so neither lines nor labels meet.
        const pad = 16 + (i % 4) * 12;
        const top = 26 + (i % 4) * 24;
        const minX = Math.min(...members.map((n) => n.position.x)) - pad;
        const minY = Math.min(...members.map((n) => n.position.y)) - top;
        const maxX = Math.max(...members.map((n) => n.position.x + (n.width ?? 0))) + pad;
        const maxY = Math.max(...members.map((n) => n.position.y + (n.height ?? 0))) + pad;
        return [
          {
            id: `__zone:${zone.id}`,
            type: 'zone' as const,
            position: { x: minX, y: minY },
            width: maxX - minX,
            height: maxY - minY,
            data: { zone, onOpen: () => useStore.setState({ zonePanel: { zoneId: zone.id } }) },
            draggable: false,
            selectable: false,
            connectable: false,
            focusable: false,
            zIndex: 0,
            // Only the label takes clicks: the frame never covers boxes, lines or another zone's label.
            style: { pointerEvents: 'none' as const },
          },
        ];
      });
  }, [zones, view, nodes]);

  // Boxes the shown commit took away, where they were. They get an id of their own, as frames do.
  const ghosts = useMemo<GhostFlowNode[]>(
    () =>
      (changed?.removed ?? []).map(({ object, placement: p }) => ({
        id: `__gone:${object.id}`,
        type: 'ghost' as const,
        position: { x: p.x, y: p.y },
        width: p.w,
        height: p.h,
        data: { object },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
        zIndex: 1,
      })),
    [changed],
  );

  const allNodes = useMemo(
    () => [
      ...(boundary ? [boundary as Node] : []),
      ...(zoneNodes as Node[]),
      ...(ghosts as Node[]),
      ...nodes,
    ],
    [boundary, zoneNodes, ghosts, nodes],
  );

  // Lines going the same way from or to a box share a trunk next to it (see bundles.ts). Worked
  // out from where the boxes are now, so it follows a box being dragged; keyed on the geometry
  // alone, so a selection change doesn't redo it.
  const geometryKey = nodes
    .map(
      (n) =>
        `${n.id}:${Math.round(n.position.x)},${Math.round(n.position.y)},${n.measured?.width ?? n.width},${n.measured?.height ?? n.height}`,
    )
    .join(';');
  const joints = useMemo(() => {
    if (!view) return new Map<string, BundleJoints>();
    const boxes = new Map<string, BundleBox>();
    for (const n of nodes)
      boxes.set(n.id, {
        x: n.position.x,
        y: n.position.y,
        w: n.measured?.width ?? n.width ?? 0,
        h: n.measured?.height ?? n.height ?? 0,
      });
    // Lines bent by hand keep their own shape.
    return bundleEdges(
      boxes,
      view.edges
        .filter((e) => !e.bend)
        .map((e) => ({ id: e.id, from: e.originId, to: e.targetId, kind: e.kind })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `nodes` is read through geometryKey
  }, [view, geometryKey]);

  // The lines as last drawn. A line whose data came out the same is handed back as it was, so
  // dragging one box redraws its own lines and not every line on the diagram.
  const drawnEdges = useRef(new Map<string, ConnectionFlowEdge>());
  const edges = useMemo<ConnectionFlowEdge[]>(() => {
    if (!view) return [];
    // Lines between the same two boxes (either direction) would be drawn on top of each other:
    // give each its own lane, side by side.
    const pairKey = (e: ViewEdge) =>
      e.originId < e.targetId ? `${e.originId}|${e.targetId}` : `${e.targetId}|${e.originId}`;
    const pairs = new Map<string, string[]>();
    for (const e of view.edges) pairs.set(pairKey(e), [...(pairs.get(pairKey(e)) ?? []), e.id]);
    const laneOf = (e: ViewEdge) => {
      const ids = pairs.get(pairKey(e))!;
      const lane = ids.indexOf(e.id) - (ids.length - 1) / 2;
      // Lanes are measured on the pair's own axis, so lines in opposite directions don't swap.
      return e.originId < e.targetId ? lane : -lane;
    };
    const next = view.edges.map((e): ConnectionFlowEdge => {
      const hl = highlight?.edgeId === e.id;
      const change = changed?.edges.get(e.id);
      const isBroken = broken.lines.size > 0 && e.connectionIds.some((c) => broken.lines.has(c));
      const marker = {
        type: MarkerType.ArrowClosed,
        width: 16,
        height: 16,
        color: hl
          ? 'var(--brand)'
          : change
            ? CHANGE_COLORS[change]
            : isBroken
              ? BROKEN_COLOR
              : 'var(--edge-color)',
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
          dimmed:
            (!!highlight && !hl) || (!!focus && !focus.edgeIds.has(e.id)) || (!!changed && !change),
          change,
          broken: isBroken,
          highlighted: hl,
          focused: !!focus?.edgeIds.has(e.id),
          stepNumber: highlight?.stepNumbers.get(e.id),
          lane: laneOf(e),
          joints: joints.get(e.id),
          diagramId,
          editable: !readOnly && e.kind === 'direct',
          // From the app's selection (also set from the side panel), not React Flow's own: feeding
          // it back into React Flow would re-trigger its selection events.
          active: e.id === selectedEdgeId,
        },
      };
    });
    // Lines the shown commit took away, between the boxes there are or were.
    const gone = new Set(changed?.removed.map((r) => r.object.id));
    const end = (id: string) => (gone.has(id) ? `__gone:${id}` : id);
    for (const c of changed?.removedConnections ?? [])
      next.push({
        id: `__gone:${c.id}`,
        type: 'connection',
        source: end(c.originId),
        target: end(c.targetId),
        selectable: false,
        focusable: false,
        deletable: false,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: CHANGE_COLORS.removed,
        },
        data: {
          view: {
            id: `__gone:${c.id}`,
            kind: 'direct',
            originId: c.originId,
            targetId: c.targetId,
            connectionIds: [],
            label: c.description,
            technology: c.technology,
            direction: c.direction,
          },
          dimmed: false,
          highlighted: false,
          change: 'removed',
        },
      });
    const kept = next.map((e) => {
      const old = drawnEdges.current.get(e.id);
      return old && sameEdge(old, e) ? old : e;
    });
    drawnEdges.current = new Map(kept.map((e) => [e.id, e]));
    return kept;
  }, [view, highlight, focus, joints, diagramId, readOnly, selectedEdgeId, changed, broken]);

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
        changes.filter((c) => !('id' in c) || !isFrame(c.id)),
        ns,
      ),
    );
  }, []);

  const onNodeDragStop = useCallback(
    (_: unknown, _node: Node, dragged: Node[]) => {
      for (const n of dragged) {
        if (isFrame(n.id)) continue;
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

  const onConnect = useCallback(
    (c: FlowConnection) => {
      if (c.source && c.target) void connectObjects(c.source, c.target, diagramId);
    },
    [diagramId],
  );
  const isValidConnection = useCallback(
    (c: FlowConnection | { source: string; target: string }) =>
      !!snapshot && !connectProblem(snapshot, c.source, c.target),
    [snapshot],
  );
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || !state.fromNode || state.toNode) return;
      const point = 'changedTouches' in event ? event.changedTouches[0] : event;
      if (!point || !wrapper.current) return;
      // Only a drop on empty canvas (not on a box that refused it, an edge or the controls).
      const el = document.elementFromPoint(point.clientX, point.clientY);
      if (
        !el ||
        !wrapper.current.contains(el) ||
        el.closest(
          '.react-flow__node, .react-flow__edge, .react-flow__panel, .react-flow__controls, .react-flow__minimap',
        )
      )
        return;
      menuOpenedAt.current = Date.now();
      const box = wrapper.current.getBoundingClientRect();
      const pos = rf.screenToFlowPosition({ x: point.clientX, y: point.clientY });
      setDropMenu({
        fromId: state.fromNode.id,
        left: Math.min(point.clientX - box.left, box.width - 190),
        top: Math.min(point.clientY - box.top, box.height - 220),
        x: Math.round(pos.x - 100),
        y: Math.round(pos.y - 60),
      });
    },
    [rf],
  );
  useEffect(() => {
    if (!dropMenu) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setDropMenu(null);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [dropMenu]);

  // The edge React Flow itself last reported as selected (it doesn't know about connections
  // selected from their label or the side panel).
  const flowEdge = useRef<string | null>(null);
  const onSelectionChange = useCallback(
    ({ nodes: sn, edges: se }: OnSelectionChangeParams) => {
      const hadEdge = flowEdge.current;
      flowEdge.current = se.length === 1 ? se[0]!.id : null;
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
        // nor a line selected by its label: React Flow never had it (a canvas click clears it)
        if (cur?.kind === 'connection' && hadEdge !== cur.id) return;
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

  // On a phone the properties sheet covers the lower part of the screen: bring the selected box
  // above it, so it stays visible and its connect dots can be dragged.
  useEffect(() => {
    if (selection?.kind !== 'object' || !wrapper.current) return;
    if (!window.matchMedia?.('(max-width: 639px)').matches) return;
    const n = nodes.find((x) => x.id === selection.id);
    if (!n) return;
    const { x, y, zoom: z } = rf.getViewport();
    const { width: w, height: h } = wrapper.current.getBoundingClientRect();
    const cx = n.position.x + (n.width ?? 0) / 2;
    const cy = n.position.y + (n.height ?? 0) / 2;
    const sx = cx * z + x;
    const sy = cy * z + y;
    if (sy > h * 0.12 && sy < h * 0.36 && sx > 0 && sx < w) return; // already in view
    void rf.setViewport(
      { x: sx > w * 0.1 && sx < w * 0.9 ? x : w / 2 - cx * z, y: h * 0.24 - cy * z, zoom: z },
      { duration: 250 },
    );
    // Only when the selection changes, not on every node update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      ref={wrapper}
      style={{ '--zoom': zoom } as CSSProperties}
      data-far={zoom < DETAIL_ZOOM || undefined}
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
        onNodeMouseEnter={(e, n) => {
          // Not while a button is down: a box dragged across others would restyle every line.
          if (n.type === 'object' && !e.buttons) setHoveredId(n.id);
        }}
        onNodeMouseLeave={(e) => !e.buttons && setHoveredId(null)}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        isValidConnection={isValidConnection}
        connectionLineComponent={ConnectLine}
        onPaneClick={() => {
          // The click that ends the drag lands on the pane too: keep the menu it just opened.
          if (Date.now() - menuOpenedAt.current > 400) setDropMenu(null);
          else return;
          if (useStore.getState().selection?.kind === 'connection')
            useStore.setState({ selection: null });
        }}
        onSelectionChange={onSelectionChange}
        onNodeDoubleClick={(_, n) => {
          if (isFrame(n.id)) return;
          // Read-only: double-click zooms in (a diagram, or the code). Editing: rename.
          if (readOnly) zoomInto(n.id);
          else useStore.setState({ editingObjectId: n.id });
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
            const tint = (n.data as { tint?: string }).tint;
            if (tint) return tint;
            const o = (n.data as { object?: { type: ObjectType; external: boolean } }).object;
            if (!o || n.type === 'boundary' || n.type === 'zone' || n.type === 'ghost')
              return 'transparent';
            return o.external ? '#cbd5e1' : TYPE_COLORS[o.type];
          }}
          nodeBorderRadius={6}
        />
      </ReactFlow>
      {changed ? (
        <ChangesBar diagramId={diagramId} shown={changed} onOpenDiagram={onZoomInto} />
      ) : (
        legend && <Legend entries={legend} />
      )}
      {view.scope && outside.size > 0 && (
        // Above the zoom buttons: says what is left out, and brings it back.
        <button
          type="button"
          className="absolute bottom-[8.5rem] left-[15px] z-10 max-w-[calc(100%-30px)] xl:bottom-[15px] xl:left-[56px] xl:max-w-[calc(50%-200px)] rounded-full border border-slate-200 bg-white/95 px-3 py-1.5 text-left text-xs text-slate-600 shadow-sm backdrop-blur hover:border-brand-300 hover:text-brand-700 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-300"
          onClick={() => setShowOutsideLines(!showOutside)}
          aria-pressed={showOutside}
          title={
            showOutside
              ? `Hide the lines that don't touch ${view.scope.name}`
              : `${outside.size} lines between the systems around ${view.scope.name} are hidden`
          }
          data-testid="outside-lines-toggle"
        >
          {showOutside ? (
            <>Hide lines that don't touch {view.scope.name}</>
          ) : (
            <>
              Lines to {view.scope.name} only ·{' '}
              <span className="font-medium text-brand-700 dark:text-brand-300">
                show {outside.size} more
              </span>
            </>
          )}
        </button>
      )}
      {dropMenu && (
        <div
          className="absolute z-20 w-44 rounded-xl border border-slate-200 bg-white p-1.5 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
          style={{ left: dropMenu.left, top: dropMenu.top }}
          role="menu"
          aria-label="Connect to a new box"
          data-testid="connect-menu"
        >
          <div className="px-2 py-1 text-xs text-slate-500">Connect to a new…</div>
          {creatableTypes(view.diagram.level).map((type) => (
            <button
              key={type}
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => {
                const m = dropMenu;
                setDropMenu(null);
                void connectToNewObject(m.fromId, type, diagramId, m.x, m.y);
              }}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: TYPE_COLORS[type] }}
              />
              {TYPE_LABELS[type]}
            </button>
          ))}
          <button
            type="button"
            className="mt-1 w-full rounded-lg px-2 py-1 text-left text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={() => setDropMenu(null)}
          >
            Cancel
          </button>
        </div>
      )}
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
