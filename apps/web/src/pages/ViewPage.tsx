import { useCallback, useEffect, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { Canvas, useDiagramView } from '../canvas/Canvas';
import { SidePanel } from '../components/SidePanel';
import { FlowPanel } from '../components/FlowPanel';
import { Breadcrumbs, HeaderBar, Logo, ThemeToggle } from '../components/Header';
import { Button, Spinner } from '../components/ui';
import { client, errorMessage, loadLandscape, useStore } from '../store';
import { diagramPathFor, navigate } from '../lib/router';

/** Read-only share view: `/view/:diagramId`. No editing UI; zooming and flows still work. */
export function ViewPage({ diagramId }: { diagramId: string }) {
  const snapshot = useStore((s) => s.snapshot);
  const [error, setError] = useState<string | null>(null);
  const known = snapshot?.diagrams.some((d) => d.id === diagramId);
  useEffect(() => {
    if (known) return;
    client()
      .diagrams.get(diagramId)
      .then((d) => loadLandscape(d.landscapeId))
      .catch((e) => setError(errorMessage(e)));
  }, [diagramId, known]);
  if (error) return <div className="p-8 text-center text-slate-500">{error}</div>;
  if (!known)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  return (
    <ReactFlowProvider>
      <ViewInner diagramId={diagramId} />
    </ReactFlowProvider>
  );
}

function ViewInner({ diagramId }: { diagramId: string }) {
  const view = useDiagramView(diagramId);
  const snapshot = useStore((s) => s.snapshot)!;
  const [flowsOpen, setFlowsOpen] = useState(false);
  const open = useCallback((id: string) => {
    useStore.setState({ selection: null, flowPlay: null });
    navigate(`/view/${id}`);
  }, []);
  if (!view) return null;
  const hasFlows = snapshot.flows.some((f) => f.diagramId === diagramId);
  return (
    <>
      <HeaderBar>
        <Logo />
        <span className="h-5 w-px bg-slate-200 dark:bg-slate-700" />
        <Breadcrumbs diagram={view.diagram} onOpen={open} />
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-800">
          Read-only
        </span>
        <div className="ml-auto flex items-center gap-1">
          {hasFlows && (
            <Button variant="ghost" onClick={() => setFlowsOpen((v) => !v)}>
              ▶ Flows
            </Button>
          )}
          <Button
            variant="ghost"
            onClick={() => navigate(diagramPathFor(snapshot.landscape.id, diagramId))}
          >
            Open editor
          </Button>
          <ThemeToggle />
        </div>
      </HeaderBar>
      <main className="relative min-h-0 flex-1 bg-[var(--canvas-bg)]" data-testid="read-only-view">
        <div key={diagramId} className="h-full w-full animate-[zoomin_260ms_ease-out]">
          <Canvas diagramId={diagramId} readOnly onZoomInto={open} />
        </div>
        {flowsOpen && <FlowPanel view={view} readOnly onClose={() => setFlowsOpen(false)} />}
        <SidePanel diagram={view.diagram} readOnly onOpenDiagram={open} />
      </main>
    </>
  );
}
