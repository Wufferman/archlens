import { useCallback, useEffect, useState } from 'react';
import { HeaderActions, HeaderBar, HeaderDivider, Logo, ThemeToggle } from '../components/Header';
import { Button, Field, inputClass, Modal, Spinner } from '../components/ui';
import { client, errorMessage, toast } from '../store';
import { navigate } from '../lib/router';
import type { AdminClient, FederationClient, PeerView } from '../data/client';
import { SharingSection } from '../components/SharingSection';

const STATUS: Record<PeerView['status'], { label: string; tone: string }> = {
  connected: {
    label: 'Connected',
    tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  },
  pending: {
    label: 'Waiting',
    tone: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  },
  closed: {
    label: 'Closed',
    tone: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
};

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Key copied');
  } catch {
    toast('Select the key and copy it', 'error');
  }
}

/** Our new key, shown exactly once (only a hash of its secret is kept). */
function KeyDialog({ keyText, onClose }: { keyText: string; onClose: () => void }) {
  return (
    <Modal title="Your connection key" onClose={onClose}>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Give this key to the people running the other archlens instance; they add it under
        Connections there. It is shown only now. Anyone holding it can see the names of your
        landscapes and their systems, apps and stores, so share it privately.
      </p>
      <textarea
        readOnly
        className={`${inputClass} mt-3 h-28 font-mono text-xs`}
        value={keyText}
        data-testid="our-key"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => void copy(keyText)}>Copy</Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}

function AddKeyDialog({
  peer,
  onClose,
  onSubmit,
}: {
  peer: PeerView | null;
  onClose: () => void;
  onSubmit: (key: string, label: string) => Promise<void>;
}) {
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={peer ? `Add the key from ${peer.name}` : 'New connection'} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onSubmit(key.trim(), label.trim());
          } finally {
            setBusy(false);
          }
        }}
      >
        {!peer && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Paste the key the other instance gave you, if you have one. Either way you get a key of
            your own to give them: the connection opens once both sides have added the other&apos;s
            key.
          </p>
        )}
        <Field label="Their key">
          <textarea
            className={`${inputClass} h-24 font-mono text-xs`}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="archlens-key-1.…"
            aria-label="Their key"
            required={!!peer}
          />
        </Field>
        {!peer && !key.trim() && (
          <Field label="Name (until their key is added)">
            <input
              className={inputClass}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Payments team"
            />
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>
            {peer ? 'Add key' : key.trim() ? 'Connect' : 'Create my key'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ConnectionsInner({ fed, admin }: { fed: FederationClient; admin?: AdminClient }) {
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{ instanceName: string; url: string; peers: PeerView[] }>();
  const [newKey, setNewKey] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ peer: PeerView | null } | null>(null);
  const [browse, setBrowse] = useState<{
    peer: PeerView;
    landscapes: { id: string; name: string; objects: { id: string; name: string }[] }[];
  } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await fed.overview());
      setVersion((v) => v + 1);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [fed]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast(done);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    await load();
  };

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto p-4 sm:p-6">
      <h1 className="text-xl font-semibold">Connections to other archlens instances</h1>
      <p className="mt-1 text-sm text-slate-500">
        Connected instances can see each other&apos;s landscapes and the systems, apps and stores in
        them, so you can link to them and see them on the landscape map. Either side can close a
        connection at any time.
      </p>
      {data && (
        <p className="mt-2 text-xs text-slate-400">
          This instance: <b>{data.instanceName}</b> at <code>{data.url}</code>
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setAdding({ peer: null })}>
          + New connection
        </Button>
        <Button onClick={() => navigate('/map')}>Landscape map</Button>
      </div>
      <ul className="mt-6 space-y-2" data-testid="peers">
        {!data && (
          <li>
            <Spinner />
          </li>
        )}
        {data?.peers.length === 0 && (
          <li className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">
            No connections yet. Create a key and give it to the other instance, then add theirs.
          </li>
        )}
        {data?.peers.map((p) => (
          <li
            key={p.id}
            data-testid="peer"
            className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{p.name}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS[p.status].tone}`}
                data-testid="peer-status"
              >
                {STATUS[p.status].label}
              </span>
              {p.url && <span className="truncate text-xs text-slate-400">{p.url}</span>}
            </div>
            {p.note && <p className="mt-1 text-sm text-slate-500">{p.note}</p>}
            {p.lastSeenAt && (
              <p className="mt-1 text-xs text-slate-400">
                Last reached {new Date(p.lastSeenAt).toLocaleString()}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {p.status === 'connected' && (
                <Button
                  onClick={() =>
                    void fed
                      .catalog(p.id)
                      .then((c) => setBrowse(c))
                      .catch((e) => toast(errorMessage(e), 'error'))
                  }
                >
                  Browse landscapes
                </Button>
              )}
              {p.status === 'pending' && !p.hasTheirKey && (
                <Button variant="primary" onClick={() => setAdding({ peer: p })}>
                  Add their key
                </Button>
              )}
              {p.status !== 'closed' && p.hasTheirKey && (
                <Button onClick={() => void act(() => fed.check(p.id))}>Check now</Button>
              )}
              {p.status !== 'closed' && (
                <Button
                  variant="danger"
                  onClick={() => {
                    if (
                      window.confirm(
                        `Close the connection with ${p.name}? Neither side can see the other any more; links stay, marked as disconnected.`,
                      )
                    )
                      void act(() => fed.close(p.id), 'Connection closed');
                  }}
                >
                  Close connection
                </Button>
              )}
              {p.status !== 'connected' && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(`Remove ${p.name} from this list?`))
                      void act(() => fed.remove(p.id));
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {adding && (
        <AddKeyDialog
          peer={adding.peer}
          onClose={() => setAdding(null)}
          onSubmit={async (key, label) => {
            try {
              if (adding.peer) {
                const p = await fed.addKey(adding.peer.id, key);
                toast(p.status === 'connected' ? `Connected to ${p.name}` : p.note || 'Key added');
              } else {
                const r = await fed.create(key ? { theirKey: key } : { label });
                setNewKey(r.key);
              }
              setAdding(null);
              await load();
            } catch (e) {
              toast(errorMessage(e), 'error');
            }
          }}
        />
      )}
      {admin && <SharingSection admin={admin} version={version} />}
      {newKey && <KeyDialog keyText={newKey} onClose={() => setNewKey(null)} />}
      {browse && (
        <Modal title={`Landscapes on ${browse.peer.name}`} onClose={() => setBrowse(null)} wide>
          {browse.landscapes.length === 0 && (
            <p className="text-sm text-slate-500">They have no landscapes yet.</p>
          )}
          <ul className="space-y-3" data-testid="remote-landscapes">
            {browse.landscapes.map((l) => (
              <li key={l.id}>
                <div className="font-semibold">{l.name}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {l.objects.map((o) => (
                    <span
                      key={o.id}
                      className="rounded-md bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800"
                    >
                      {o.name}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </main>
  );
}

export function ConnectionsPage() {
  const fed = client().federation;
  const admin = client().admin;
  return (
    <>
      <HeaderBar>
        <Logo />
        <HeaderDivider />
        <span className="truncate text-sm font-semibold">Connections</span>
        <HeaderActions>
          <Button variant="ghost" onClick={() => navigate('/landscapes')}>
            All landscapes
          </Button>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      {fed ? (
        <ConnectionsInner fed={fed} admin={admin} />
      ) : (
        <main className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">
          Connecting instances needs a self-hosted archlens server; the browser demo has none.
        </main>
      )}
    </>
  );
}
