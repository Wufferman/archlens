import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './index.css';
import { App } from './App';
import { refreshAccess, useStore } from './store';
import { HttpClient, apiReachable } from './data/http';
import type { DataClient } from './data/client';
import { Button, Spinner } from './components/ui';
import { branding, loadBranding } from './lib/branding';
import { fetchAuth, SIGNED_OUT_EVENT, takeAuthError, type AuthInfo } from './lib/auth';
import { LoginPage } from './pages/LoginPage';
import { watchForUpdates } from './lib/version';
import { setUpInstall } from './lib/pwa';
import { connectAtriumFrame } from './lib/atrium-frame';

const DEMO_BUILD = import.meta.env.VITE_DEMO_MODE === 'true';
// Inside Atrium: change pages in place when Atrium's menu is used, and tell Atrium where we are.
connectAtriumFrame();
const root = createRoot(document.getElementById('root')!);

async function startLocal(opts: { inMemory?: boolean } = {}): Promise<DataClient> {
  const { LocalClient } = await import('./data/local');
  return opts.inMemory ? LocalClient.openInMemory() : LocalClient.open();
}

/** The loading screen; after a while it explains itself and offers a reload. */
function Starting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 12_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <Spinner label={`Starting ${branding().name}…`} />
      {slow && (
        <div className="max-w-sm text-sm text-slate-500">
          This is taking longer than usual. If another tab with {branding().name} is open, close it,
          then reload.
          <div className="mt-3">
            <Button onClick={() => location.reload()}>Reload</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Startup failed: say why and offer a way forward instead of an endless spinner. */
function StartupProblem({ error }: { error: Error }) {
  const blocked = error.name === 'DatabaseBlockedError';
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="text-lg font-semibold">
          {blocked ? `${branding().name} was updated` : `${branding().name} could not start`}
        </div>
        <p className="mt-2 text-sm text-slate-500" data-testid="startup-error">
          {error.message}
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <Button variant="primary" disabled={busy} onClick={() => location.reload()}>
            Reload
          </Button>
          {blocked && (
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                useStore.setState({ client: await startLocal({ inMemory: true }) });
                render(<App />);
              }}
            >
              Continue without saving (changes are lost on reload)
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function render(node: React.ReactNode) {
  root.render(<StrictMode>{node}</StrictMode>);
}

/** Shown when the server cannot be reached: never fall back to demo mode silently. */
function ApiUnavailable() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="text-lg font-semibold">Can't reach the {branding().name} server</div>
        <p className="mt-2 text-sm text-slate-500">
          The API at <code>/api</code> did not answer. Check that the server is running, or try
          {branding().name} without one.
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <Button variant="primary" disabled={busy} onClick={() => location.reload()}>
            Retry
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              useStore.setState({ client: await startLocal() });
              render(<App />);
            }}
          >
            Continue in demo mode (data stays in this browser)
          </Button>
        </div>
      </div>
    </div>
  );
}

function showLogin(auth: AuthInfo, error: string | null, notice?: string) {
  render(
    <LoginPage
      auth={auth}
      error={error}
      notice={notice}
      onSignedIn={async (user) => {
        useStore.setState({ user, access: null });
        await refreshAccess();
        render(<App />);
      }}
    />,
  );
}

async function boot() {
  setUpInstall(); // first: the browser may offer installation early
  await loadBranding();
  watchForUpdates();
  render(<Starting />);
  try {
    if (DEMO_BUILD) {
      useStore.setState({ client: await startLocal() });
    } else if (await apiReachable()) {
      useStore.setState({ client: new HttpClient() });
      const auth = await fetchAuth();
      if (auth.enabled) {
        window.addEventListener(SIGNED_OUT_EVENT, () => {
          if (!useStore.getState().user) return;
          useStore.setState({ user: null, snapshot: null, access: null });
          showLogin(auth, null, 'Your session has ended. Please sign in again.');
        });
        if (!auth.user) {
          showLogin(auth, takeAuthError());
          return;
        }
        useStore.setState({ user: auth.user });
      }
    } else {
      render(<ApiUnavailable />);
      return;
    }
    await refreshAccess();
    render(<App />);
  } catch (e) {
    render(<StartupProblem error={e as Error} />);
  }
}

void boot();
