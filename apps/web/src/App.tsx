import { lazy, Suspense, useEffect } from 'react';
import { parseRoute, usePath, navigate, diagramPathFor } from './lib/router';
import { client, errorMessage, loadLandscape, toast, useStore } from './store';
import { useUptime } from './components/Uptime';
import { Editor } from './pages/Editor';
import { LandscapesPage } from './pages/LandscapesPage';
import { ScanTray } from './components/ScanTray';
import { Toasts } from './components/Toasts';
import { SupportNudge } from './components/Support';
import { DemoBanner } from './components/DemoBanner';
import { UpdateBanner } from './components/UpdateBanner';
import { reportPresence, useLiveCollaboration } from './lib/live';
import { Button, Spinner } from './components/ui';
import { exportLandscapeJson, importLandscapeJson } from './pages/landscapeIO';
import type { LocalDataClient } from './data/client';

// Pages beyond the diagrams load when first opened: the first screen downloads and parses less.
const ViewPage = lazy(() => import('./pages/ViewPage').then((m) => ({ default: m.ViewPage })));
const DeliveryPage = lazy(() =>
  import('./pages/DeliveryPage').then((m) => ({ default: m.DeliveryPage })),
);
const InfrastructurePage = lazy(() =>
  import('./pages/InfrastructurePage').then((m) => ({ default: m.InfrastructurePage })),
);
const MapPage = lazy(() => import('./pages/MapPage').then((m) => ({ default: m.MapPage })));
const ConnectionsPage = lazy(() =>
  import('./pages/ConnectionsPage').then((m) => ({ default: m.ConnectionsPage })),
);
const UsersPage = lazy(() => import('./pages/UsersPage').then((m) => ({ default: m.UsersPage })));
const BrandingPage = lazy(() =>
  import('./pages/BrandingPage').then((m) => ({ default: m.BrandingPage })),
);
const HistoryPage = lazy(() =>
  import('./pages/HistoryPage').then((m) => ({ default: m.HistoryPage })),
);
const UmlPage = lazy(() => import('./pages/UmlPage').then((m) => ({ default: m.UmlPage })));
const CodePage = lazy(() => import('./pages/CodePage').then((m) => ({ default: m.CodePage })));

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 items-center justify-center p-8">{children}</div>;
}

/** `/` → the first landscape; `/l/:id` → its context diagram. */
function Redirect({ landscapeId, checks }: { landscapeId?: string; checks?: boolean }) {
  useEffect(() => {
    (async () => {
      try {
        let id = landscapeId;
        if (!id) {
          const all = await client().landscapes.list();
          if (!all.length) return navigate('/landscapes', { replace: true });
          id = all[0]!.id;
        }
        const s = await client().landscapes.snapshot(id);
        useStore.setState({
          snapshot: s,
          ...(checks ? { checksOpen: true, zonePanel: null } : {}),
        });
        const root = s.diagrams.find((d) => d.level === 'context');
        navigate(root ? diagramPathFor(id, root.id) : '/landscapes', { replace: true });
      } catch (e) {
        toast(errorMessage(e), 'error');
        navigate('/landscapes', { replace: true });
      }
    })();
  }, [landscapeId, checks]);
  return (
    <Centered>
      <Spinner />
    </Centered>
  );
}

function LandscapeGate({
  landscapeId,
  children,
}: {
  landscapeId: string;
  children: React.ReactNode;
}) {
  const snapshot = useStore((s) => s.snapshot);
  const loading = useStore((s) => s.loading);
  const loadError = useStore((s) => s.loadError);
  useUptime(landscapeId);
  useEffect(() => {
    if (snapshot?.landscape.id !== landscapeId) void loadLandscape(landscapeId);
  }, [landscapeId, snapshot?.landscape.id]);
  if (loadError) {
    return (
      <Centered>
        <div className="text-center">
          <div className="font-semibold">Could not load this landscape</div>
          <p className="mt-1 text-sm text-slate-500">{loadError}</p>
          <Button className="mt-3" onClick={() => navigate('/landscapes')}>
            All landscapes
          </Button>
        </div>
      </Centered>
    );
  }
  if (loading || snapshot?.landscape.id !== landscapeId)
    return (
      <Centered>
        <Spinner label="Loading landscape…" />
      </Centered>
    );
  return <>{children}</>;
}

export function App() {
  const path = usePath();
  const route = parseRoute(path);
  const theme = useStore((s) => s.theme);
  useLiveCollaboration();
  useEffect(() => {
    reportPresence({
      view:
        route.name === 'diagram'
          ? 'diagrams'
          : route.name === 'delivery' || route.name === 'infrastructure'
            ? route.name
            : 'other',
      diagramId: route.name === 'diagram' ? route.diagramId : null,
      cursor: null,
    });
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const resetDemo = async () => {
    if (!window.confirm('Reset the demo? Everything you changed in this browser is discarded.'))
      return;
    const c = useStore.getState().client as LocalDataClient;
    await c.resetDemo();
    useStore.setState({
      snapshot: null,
      undoStack: [],
      redoStack: [],
      selection: null,
      flowPlay: null,
      shownChanges: null,
    });
    toast('Demo reset');
    navigate('/', { replace: true });
  };

  let page: React.ReactNode;
  switch (route.name) {
    case 'home':
      page = <Redirect />;
      break;
    case 'landscape':
      page = <Redirect landscapeId={route.landscapeId} checks={route.checks} />;
      break;
    case 'landscapes':
      page = <LandscapesPage />;
      break;
    case 'map':
      page = <MapPage />;
      break;
    case 'connections':
      page = <ConnectionsPage />;
      break;
    case 'users':
      page = <UsersPage />;
      break;
    case 'branding':
      page = <BrandingPage />;
      break;
    case 'diagram':
      page = (
        <LandscapeGate landscapeId={route.landscapeId}>
          <Editor landscapeId={route.landscapeId} diagramId={route.diagramId} />
        </LandscapeGate>
      );
      break;
    case 'delivery':
      page = (
        <LandscapeGate landscapeId={route.landscapeId}>
          <DeliveryPage landscapeId={route.landscapeId} />
        </LandscapeGate>
      );
      break;
    case 'infrastructure':
      page = (
        <LandscapeGate landscapeId={route.landscapeId}>
          <InfrastructurePage landscapeId={route.landscapeId} />
        </LandscapeGate>
      );
      break;
    case 'history':
      page = (
        <LandscapeGate landscapeId={route.landscapeId}>
          <HistoryPage landscapeId={route.landscapeId} />
        </LandscapeGate>
      );
      break;
    case 'uml':
      page = (
        <LandscapeGate landscapeId={route.landscapeId}>
          <UmlPage landscapeId={route.landscapeId} kind={route.kind} subject={route.subject} />
        </LandscapeGate>
      );
      break;
    case 'code':
      page = (
        <LandscapeGate landscapeId={route.landscapeId}>
          <CodePage landscapeId={route.landscapeId} objectId={route.objectId} />
        </LandscapeGate>
      );
      break;
    case 'view':
      page = <ViewPage diagramId={route.diagramId} />;
      break;
    default:
      page = (
        <Centered>
          <div className="text-center">
            <div className="text-lg font-semibold">Page not found</div>
            <Button className="mt-3" onClick={() => navigate('/')}>
              Go home
            </Button>
          </div>
        </Centered>
      );
  }

  return (
    <div className="flex h-full flex-col">
      <UpdateBanner />
      {route.name !== 'view' && (
        <DemoBanner
          onReset={resetDemo}
          onExport={() => {
            const id = useStore.getState().snapshot?.landscape.id;
            if (id) void exportLandscapeJson(id);
            else toast('Open a landscape first');
          }}
          onImport={importLandscapeJson}
        />
      )}
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center p-8">
            <Spinner />
          </div>
        }
      >
        {page}
      </Suspense>
      {route.name !== 'view' && <SupportNudge />}
      {route.name !== 'view' && <ScanTray />}
      <Toasts />
    </div>
  );
}
