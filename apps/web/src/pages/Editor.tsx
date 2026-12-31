import { useCallback, useEffect, useState } from 'react';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import {
  childDiagramOf,
  DEFAULT_NODE_SIZE,
  diagramPath,
  freeSpotNear,
  resolveSource,
  type ObjectType,
} from '@archlens/model';
import { Canvas, useDiagramView } from '../canvas/Canvas';
import { SidePanel } from '../components/SidePanel';
import { ModelTree } from '../components/ModelTree';
import { Toolbar } from '../components/Toolbar';
import { FlowPanel } from '../components/FlowPanel';
import { ChecksPanel } from '../components/ChecksPanel';
import { useOutOfDate, useViolations } from '../lib/checks';
import { COLOR_BY } from '../lib/overlay';
import { ZonePanel } from '../components/ZonePanel';
import { AddExistingDialog } from '../components/AddExistingDialog';
import { AddRepoDialog } from '../components/AddRepoDialog';
import { useHosts } from '../components/CodePanel';
import { ShortcutsHelp } from '../components/ShortcutsHelp';
import {
  Breadcrumbs,
  HeaderBar,
  Logo,
  ThemeToggle,
  ViewTabs,
  HeaderActions,
  HeaderDivider,
} from '../components/Header';
import { Button, Menu, MenuItem } from '../components/ui';
import { AiAssistant } from '../components/AiAssistant';
import { noteValueMoment } from '../components/Support';
import {
  createObjectOnDiagram,
  deleteConnectionFromModel,
  deleteObjectFromModel,
  movePlacements,
  removeFromDiagram,
  setConnectionHidden,
} from '../actions';
import { errorMessage, redo, toast, undo, useCan, useStore } from '../store';
import { codePathFor, diagramPathFor, href, navigate } from '../lib/router';
import { autoLayout } from '../lib/layout';
import { exportDiagramImage } from '../lib/export-image';
import { safeFileName } from '../lib/download';
import { TYPE_LABELS } from '../lib/c4';
import { exportLandscapeJson, importLandscapeJson } from './landscapeIO';

/** Shortcuts that change the model (ignored for people who can only view). */
const EDIT_KEYS = new Set(['a', 'A', 'g', 'G', 'l', 'L', 'F2', 'Delete']);

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t?.closest('input, textarea, select, [contenteditable=true]');
}

function EditorInner({ landscapeId, diagramId }: { landscapeId: string; diagramId: string }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const undoStack = useStore((s) => s.undoStack);
  const redoStack = useStore((s) => s.redoStack);
  const theme = useStore((s) => s.theme);
  const canEdit = useCan('edit');
  const canManage = useCan('manageLandscapes');
  const view = useDiagramView(diagramId);
  const rf = useReactFlow();
  const [flowsOpen, setFlowsOpen] = useState(false);
  const zonePanel = useStore((s) => s.zonePanel);
  // A zone's label on the canvas opens the zones panel: it takes the place of the flows panel.
  useEffect(() => {
    if (zonePanel) setFlowsOpen(false);
  }, [zonePanel]);
  const checksOpen = useStore((s) => s.checksOpen);
  useEffect(() => {
    if (checksOpen) setFlowsOpen(false);
  }, [checksOpen]);
  const violations = useViolations();
  const outOfDate = useOutOfDate();
  const colorBy = useStore((s) => s.colorBy);
  const hasUptime = useStore((s) => !!s.uptime?.available);
  const openPanel = (panel: 'flows' | 'zones' | 'checks' | null) => {
    setFlowsOpen(panel === 'flows');
    useStore.setState({
      zonePanel: panel === 'zones' ? { zoneId: null } : null,
      checksOpen: panel === 'checks',
    });
  };
  const [aiOpen, setAiOpen] = useState(false);
  useEffect(() => useStore.setState({ lastDiagramId: diagramId }), [diagramId]);
  const diagramFlows = snapshot.flows.filter((f) => f.diagramId === diagramId && f.steps.length);
  const flowPlay = useStore((s) => s.flowPlay);
  const [addExisting, setAddExisting] = useState(false);
  const [addFromGit, setAddFromGit] = useState(false);
  const hosts = useHosts();
  // Repositories become systems on the context diagram and apps inside a system.
  const repoType =
    view?.diagram.level === 'context' ? 'system' : view?.diagram.level === 'app' ? 'app' : null;
  const canAddFromGit = canEdit && !!hosts.length && !!repoType;
  const [help, setHelp] = useState(false);
  const [treeOpen, setTreeOpen] = useState(() => window.innerWidth > 900);

  const openDiagram = useCallback(
    (id: string) => {
      useStore.setState({ selection: null, flowPlay: null, editingObjectId: null });
      navigate(diagramPathFor(landscapeId, id));
    },
    [landscapeId],
  );
  const openCode = useCallback(
    (objectId: string) => {
      useStore.setState({ flowPlay: null, editingObjectId: null });
      navigate(codePathFor(landscapeId, objectId));
    },
    [landscapeId],
  );

  /** Show boxes (and a line between them): on this diagram when they are here, else on one that has them. */
  const showOnDiagram = (objectIds: string[], connectionIds: string[] = []) => {
    const on = (id: string) =>
      objectIds.filter((o) =>
        snapshot.diagramObjects.some((p) => p.diagramId === id && p.objectId === o),
      ).length;
    const best = snapshot.diagrams
      .map((d) => ({ id: d.id, n: on(d.id) + (d.id === diagramId ? 0.5 : 0) }))
      .sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < 1) return;
    if (best.id !== diagramId) openDiagram(best.id);
    const line = connectionIds.length === 1 && best.n >= 2 ? connectionIds[0] : undefined;
    const box = objectIds.find((o) =>
      snapshot.diagramObjects.some((p) => p.diagramId === best.id && p.objectId === o),
    )!;
    useStore.setState({
      selection: line ? { kind: 'connection', id: line } : { kind: 'object', id: box },
    });
    // Bring it out from behind the panels (another diagram needs a moment to be drawn first).
    setTimeout(
      () =>
        void rf.fitView({
          nodes: objectIds.map((id) => ({ id })),
          duration: 400,
          padding: 0.9,
          maxZoom: 0.9,
        }),
      best.id === diagramId ? 0 : 450,
    );
  };

  const center = () => {
    const el = document.querySelector('[data-testid=canvas]')?.getBoundingClientRect();
    const p = rf.screenToFlowPosition({
      x: (el?.left ?? 0) + (el?.width ?? 800) / 2,
      y: (el?.top ?? 0) + (el?.height ?? 600) / 2,
    });
    return { x: Math.round(p.x - 110), y: Math.round(p.y - 65) };
  };

  /** The canvas area not covered by the toolbar and the properties panel, in flow coordinates. */
  const visibleArea = () => {
    const el = document.querySelector('[data-testid=canvas]')?.getBoundingClientRect();
    if (!el) return undefined;
    const tl = rf.screenToFlowPosition({ x: el.left + 16, y: el.top + 64 });
    const br = rf.screenToFlowPosition({ x: el.right - 352, y: el.bottom - 16 });
    return { x: tl.x, y: tl.y, w: Math.max(0, br.x - tl.x), h: Math.max(0, br.y - tl.y) };
  };

  const addType = (type: ObjectType) => {
    const spot = freeSpotNear(
      center(),
      DEFAULT_NODE_SIZE[type],
      (view?.nodes ?? []).map((n) => n.placement),
      40,
      visibleArea(),
    );
    void createObjectOnDiagram(type, `New ${TYPE_LABELS[type]}`, diagramId, spot.x, spot.y);
  };

  const layout = async () => {
    if (!view?.nodes.length) return;
    try {
      const moves = await autoLayout(view, snapshot.objects);
      await movePlacements(diagramId, moves);
      setTimeout(() => rf.fitView({ padding: 0.18, duration: 400, maxZoom: 1.1 }), 60);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const exportImage = async (format: 'svg' | 'png') => {
    try {
      const nodes = rf.getNodes().filter((n) => n.type === 'object' || n.type === 'boundary');
      const title = view?.scope?.name ?? `${snapshot.landscape.name}-context`;
      await exportDiagramImage(nodes, format, safeFileName(title), theme === 'dark');
      noteValueMoment();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const mod = e.ctrlKey || e.metaKey;
      const sel = useStore.getState().selection;
      // View only: navigation and help, nothing that changes the model.
      if (!canEdit && (mod || EDIT_KEYS.has(e.key) || (e.key === 'Backspace' && sel))) return;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void (e.shiftKey ? redo() : undo());
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        void redo();
        return;
      }
      if (mod) return;
      if (e.key === '?') setHelp(true);
      else if (e.key === 'Escape') useStore.setState({ selection: null, editingObjectId: null });
      else if (e.key === 'a' || e.key === 'A') setAddExisting(true);
      else if ((e.key === 'g' || e.key === 'G') && canAddFromGit) setAddFromGit(true);
      else if (e.key === 'l' || e.key === 'L') void layout();
      else if (e.key === 'f' || e.key === 'F') openPanel(flowsOpen ? null : 'flows');
      else if (e.key === 'c' || e.key === 'C') openPanel(checksOpen ? null : 'checks');
      else if ((e.key === 'z' || e.key === 'Z' || e.key === 'Enter') && sel?.kind === 'object') {
        const d = childDiagramOf(sel.id, snapshot.diagrams);
        if (d) openDiagram(d.id);
        else if (resolveSource(snapshot, sel.id)) openCode(sel.id);
      } else if (e.key === 'F2' && sel?.kind === 'object') {
        useStore.setState({ editingObjectId: sel.id });
      } else if (e.key === 'Delete' || (e.key === 'Backspace' && sel)) {
        e.preventDefault();
        const selectedNodes = rf.getNodes().filter((n) => n.selected && n.type === 'object');
        if (e.shiftKey) {
          if (
            sel?.kind === 'object' &&
            window.confirm('Delete the selected object from the model (every diagram)?')
          )
            void deleteObjectFromModel(sel.id);
          if (
            sel?.kind === 'connection' &&
            window.confirm('Delete this connection from the model?')
          )
            void deleteConnectionFromModel(sel.id);
          return;
        }
        if (selectedNodes.length) {
          const ids = new Set(selectedNodes.map((n) => n.id));
          void removeFromDiagram(
            snapshot.diagramObjects.filter((p) => p.diagramId === diagramId && ids.has(p.objectId)),
          );
        } else if (sel?.kind === 'connection') {
          void setConnectionHidden(diagramId, sel.id, true);
        }
      } else if (e.key === 'Backspace') {
        const trail = view ? diagramPath(view.diagram, snapshot) : [];
        if (trail.length > 1) openDiagram(trail[trail.length - 2]!.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!view) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        <div>
          <div className="text-lg font-semibold">Diagram not found</div>
          <Button className="mt-3" onClick={() => navigate(`/l/${landscapeId}`)}>
            Open the context diagram
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <HeaderBar>
        <Logo inLandscape />
        <HeaderDivider />
        <ViewTabs active="diagrams" />
        <button
          type="button"
          className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          aria-label="Toggle model tree"
          title="Model tree"
          onClick={() => setTreeOpen((v) => !v)}
        >
          ☰
        </button>
        <Breadcrumbs diagram={view.diagram} onOpen={openDiagram} />
        <HeaderActions>
          <Button
            variant="ghost"
            onClick={() => navigate('/map')}
            title="All landscapes and the links between them"
          >
            Map
          </Button>
          {canEdit && (
            <Button
              variant="ghost"
              onClick={() => setAiOpen(true)}
              title="Let an AI agent document your codebase into this model"
            >
              ✦ AI
            </Button>
          )}
          <Menu label="Export ▾" title="Export" testId="export-menu" align="right">
            <MenuItem onClick={() => exportImage('png')} data-testid="export-png">
              Diagram as PNG
            </MenuItem>
            <MenuItem onClick={() => exportImage('svg')} data-testid="export-svg">
              Diagram as SVG
            </MenuItem>
            <MenuItem onClick={() => exportLandscapeJson(landscapeId)} data-testid="export-json">
              Whole landscape as JSON
            </MenuItem>
          </Menu>
          <Button
            variant="ghost"
            title="Copy a read-only link to this diagram"
            onClick={async () => {
              const url = new URL(href(`/view/${diagramId}`), window.location.href).toString();
              try {
                await navigator.clipboard.writeText(url);
                toast('Read-only link copied');
              } catch {
                window.prompt('Read-only link', url);
              }
            }}
          >
            Share
          </Button>
          <Menu label="⋯" title="More" testId="header-more" align="right">
            {canManage && <MenuItem onClick={importLandscapeJson}>Import a landscape</MenuItem>}
            <MenuItem hint="?" onClick={() => setHelp(true)}>
              Keyboard shortcuts
            </MenuItem>
            <ThemeToggle />
          </Menu>
        </HeaderActions>
      </HeaderBar>
      <div className="relative flex min-h-0 flex-1">
        {treeOpen && (
          <aside
            className="absolute inset-y-0 left-0 z-30 w-[min(16rem,85vw)] shadow-xl md:static md:w-64 md:shrink-0 md:shadow-none border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            aria-label="Model"
          >
            <ModelTree diagramId={diagramId} />
          </aside>
        )}
        <main className="relative min-w-0 flex-1 bg-[var(--canvas-bg)]">
          <div key={diagramId} className="h-full w-full animate-[zoomin_260ms_ease-out]">
            <Canvas
              diagramId={diagramId}
              readOnly={!canEdit}
              onZoomInto={openDiagram}
              onZoomIntoCode={openCode}
            />
          </div>
          <Toolbar
            level={view.diagram.level}
            onAdd={addType}
            onAddExisting={() => setAddExisting(true)}
            onAddFromGit={canAddFromGit ? () => setAddFromGit(true) : undefined}
            onLayout={layout}
            onToggleFlows={() => openPanel(flowsOpen ? null : 'flows')}
            flowsOpen={flowsOpen}
            onToggleZones={
              view.diagram.level === 'context'
                ? () => openPanel(zonePanel ? null : 'zones')
                : undefined
            }
            zonesOpen={!!zonePanel}
            onToggleChecks={() => openPanel(checksOpen ? null : 'checks')}
            checksOpen={checksOpen}
            checksFound={violations.length + outOfDate.length}
            colorBy={colorBy}
            onColorBy={(by) => useStore.setState({ colorBy: by, colorFocus: null })}
            colorOptions={COLOR_BY.filter((c) => c.id !== 'uptime' || hasUptime)}
            onUndo={undo}
            onRedo={redo}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            readOnly={!canEdit}
          />
          {!flowsOpen && !flowPlay && diagramFlows[0] && (
            <button
              type="button"
              data-testid="play-flow-pill"
              className="absolute bottom-6 left-1/2 z-10 flex max-w-[calc(100%-7rem)] -translate-x-1/2 items-center gap-2 truncate rounded-full border border-brand-200 bg-white px-4 py-2 text-sm font-medium text-brand-700 shadow-md transition hover:shadow-lg dark:border-brand-900 dark:bg-slate-900 dark:text-brand-200"
              onClick={() => {
                setFlowsOpen(true);
                useStore.setState({
                  flowPlay: { flowId: diagramFlows[0]!.id, step: 0 },
                  selection: null,
                });
              }}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-[10px] text-white">
                ▶
              </span>
              Play flow: {diagramFlows[0].name}
            </button>
          )}
          {zonePanel && view.diagram.level === 'context' && !flowsOpen && !checksOpen && (
            <ZonePanel readOnly={!canEdit} onClose={() => useStore.setState({ zonePanel: null })} />
          )}
          {checksOpen && !flowsOpen && (
            <ChecksPanel
              readOnly={!canEdit}
              onClose={() => useStore.setState({ checksOpen: false })}
              onShow={showOnDiagram}
            />
          )}
          {flowsOpen && (
            <FlowPanel view={view} readOnly={!canEdit} onClose={() => setFlowsOpen(false)} />
          )}
          <SidePanel diagram={view.diagram} readOnly={!canEdit} onOpenDiagram={openDiagram} />
        </main>
      </div>
      {addExisting && (
        <AddExistingDialog
          diagram={view.diagram}
          at={center()}
          onClose={() => setAddExisting(false)}
        />
      )}
      {addFromGit && repoType && (
        <AddRepoDialog
          diagram={view.diagram}
          type={repoType}
          hosts={hosts}
          at={center()}
          onClose={() => setAddFromGit(false)}
        />
      )}
      {help && <ShortcutsHelp onClose={() => setHelp(false)} />}
      {aiOpen && <AiAssistant onClose={() => setAiOpen(false)} />}
    </>
  );
}

export function Editor(props: { landscapeId: string; diagramId: string }) {
  return (
    <ReactFlowProvider>
      <EditorInner {...props} />
    </ReactFlowProvider>
  );
}
