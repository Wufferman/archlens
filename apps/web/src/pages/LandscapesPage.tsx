import { branding } from '../lib/branding';
import { REPO_URL } from '../components/DemoBanner';
import { useEffect, useState } from 'react';
import type { Landscape } from '@archlens/model';
import { HeaderBar, Logo, ThemeToggle, HeaderActions, InstallButton } from '../components/Header';
import { Button, inputClass, Spinner } from '../components/ui';
import { client, errorMessage, mutate, toast, useCan, useStore } from '../store';
import { navigate } from '../lib/router';
import { SupportLink } from '../components/Support';
import { exportLandscapeJson, importLandscapeJson } from './landscapeIO';

export function LandscapesPage() {
  const [items, setItems] = useState<Landscape[] | null>(null);
  const [name, setName] = useState('');
  const canManage = useCan('manageLandscapes');
  const isAdmin = useCan('admin');
  const load = () =>
    client()
      .landscapes.list()
      .then(setItems)
      .catch((e) => toast(errorMessage(e), 'error'));
  useEffect(() => {
    void load();
  }, []);

  const create = async () => {
    const r = await mutate(() =>
      client().landscapes.create({ name: name.trim() || 'Untitled landscape' }),
    );
    if (r) {
      useStore.setState({ snapshot: null });
      navigate(`/l/${r.data.landscape.id}/d/${r.data.rootDiagram.id}`);
    }
  };

  return (
    <>
      <HeaderBar>
        <Logo />
        <HeaderActions>
          <Button variant="ghost" onClick={() => navigate('/map')} data-testid="open-map">
            Landscape map
          </Button>
          {client().federation && isAdmin && (
            <Button variant="ghost" onClick={() => navigate('/connections')}>
              Connections
            </Button>
          )}
          {client().admin && isAdmin && useStore.getState().access?.signInEnabled && (
            <Button variant="ghost" onClick={() => navigate('/users')}>
              Users
            </Button>
          )}
          {isAdmin && (
            <Button
              variant="ghost"
              onClick={() => navigate('/branding')}
              data-testid="open-branding"
            >
              Branding
            </Button>
          )}
          {canManage && (
            <Button variant="ghost" onClick={importLandscapeJson}>
              Import JSON
            </Button>
          )}
          <InstallButton />
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      <main className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto p-4 sm:p-6">
        <h1 className="text-xl font-semibold">Landscapes</h1>
        <p className="mt-1 text-sm text-slate-500">
          A landscape is one model of your software: systems, apps, stores, components and how they
          connect.
        </p>
        {canManage && (
          <form
            className="mt-5 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input
              className={inputClass}
              placeholder="New landscape name"
              aria-label="New landscape name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button variant="primary" type="submit">
              Create
            </Button>
          </form>
        )}
        <ul className="mt-6 space-y-2">
          {items === null && (
            <li>
              <Spinner />
            </li>
          )}
          {items?.length === 0 && (
            <li className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
              No landscapes yet. Create one, or import a JSON export.
            </li>
          )}
          {items?.map((l) => (
            <li
              key={l.id}
              className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => navigate(`/l/${l.id}`)}
              >
                <div className="font-semibold text-slate-900 hover:text-brand-600 dark:text-white">
                  {l.name}
                </div>
                {l.description && (
                  <div className="truncate text-sm text-slate-500">{l.description}</div>
                )}
              </button>
              <Button variant="ghost" onClick={() => exportLandscapeJson(l.id)}>
                Export
              </Button>
              {canManage && (
                <Button
                  variant="ghost"
                  className="text-red-600"
                  onClick={async () => {
                    if (!window.confirm(`Delete landscape "${l.name}" and everything in it?`))
                      return;
                    await mutate(() => client().landscapes.delete(l.id));
                    if (useStore.getState().snapshot?.landscape.id === l.id)
                      useStore.setState({ snapshot: null });
                    void load();
                  }}
                >
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
        <footer className="mt-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-xs text-slate-400">
          {branding().poweredBy && branding().name !== 'archlens' && (
            <span data-testid="powered-by">
              Powered by{' '}
              <a className="underline" href={REPO_URL} target="_blank" rel="noreferrer">
                archlens
              </a>
            </span>
          )}
          {branding().name === 'archlens' && (
            <span>
              Free and open source ·{' '}
              <a className="underline" href={REPO_URL} target="_blank" rel="noreferrer">
                GitHub
              </a>
            </span>
          )}
          <SupportLink />
        </footer>
      </main>
    </>
  );
}
