import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './index.css';
import { App } from './App';
import { useStore } from './store';
import { HttpClient, apiReachable } from './data/http';
import type { DataClient } from './data/client';
import { Button, Spinner } from './components/ui';
import { branding, loadBranding } from './lib/branding';
import { fetchAuth, SIGNED_OUT_EVENT, takeAuthError, type AuthInfo } from './lib/auth';
import { LoginPage } from './pages/LoginPage';

const DEMO_BUILD = import.meta.env.VITE_DEMO_MODE === 'true';
const root = createRoot(document.getElementById('root')!);

async function startLocal(): Promise<DataClient> {
  const { LocalClient } = await import('./data/local');
  return LocalClient.open();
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
      onSignedIn={(user) => {
        useStore.setState({ user });
        render(<App />);
      }}
    />,
  );
}

async function boot() {
  await loadBranding();
  render(
    <div className="flex h-full items-center justify-center">
      <Spinner label={`Starting ${branding().name}…`} />
    </div>,
  );
  try {
    if (DEMO_BUILD) {
      useStore.setState({ client: await startLocal() });
    } else if (await apiReachable()) {
      useStore.setState({ client: new HttpClient() });
      const auth = await fetchAuth();
      if (auth.enabled) {
        window.addEventListener(SIGNED_OUT_EVENT, () => {
          if (!useStore.getState().user) return;
          useStore.setState({ user: null, snapshot: null });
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
    render(<App />);
  } catch (e) {
    render(
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div>
          <div className="text-lg font-semibold">{branding().name} could not start</div>
          <p className="mt-2 max-w-md text-sm text-slate-500">{(e as Error).message}</p>
        </div>
      </div>,
    );
  }
}

void boot();
