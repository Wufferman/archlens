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

/** Our new invitation, shown exactly once (only a hash of its token is kept). */
function InviteShown({ invite, onClose }: { invite: string; onClose: () => void }) {
  return (
    <Modal title="Your invitation" onClose={onClose}>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Give this to an admin of the other archlens instance; they paste it under Connections → Use
        an invitation, and the two servers connect on their own. It works once, for 7 days, and is
        shown only now. Share it privately.
      </p>
      <textarea
        readOnly
        className={`${inputClass} mt-3 h-28 font-mono text-xs`}
        value={invite}
        data-testid="our-invite"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => void copy(invite)}>Copy</Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}

function NewConnectionDialog({
  onClose,
  onInvite,
  onAccept,
}: {
  onClose: () => void;
  onInvite: (label: string) => Promise<void>;
  onAccept: (invite: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<'invite' | 'accept'>('invite');
  const [label, setLabel] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const tab = (m: typeof mode, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium ${
        mode === m
          ? 'bg-white shadow-sm dark:bg-slate-700'
          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
      }`}
      onClick={() => setMode(m)}
    >
      {text}
    </button>
  );
  return (
    <Modal title="New connection" onClose={onClose}>
      <div role="tablist" className="mb-4 flex gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
        {tab('invite', 'Invite an instance')}
        {tab('accept', 'Use an invitation')}
      </div>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            if (mode === 'invite') await onInvite(label.trim());
            else await onAccept(invite.trim());
          } finally {
            setBusy(false);
          }
        }}
      >
        {mode === 'invite' ? (
          <>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Creates a one-time invitation with this instance&apos;s address and public key. When
              the other instance uses it, both servers exchange public keys and sign every request
              from then on: no shared secret is ever sent.
            </p>
            <Field label="Who is it for">
              <input
                className={inputClass}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Payments team"
              />
            </Field>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Paste the invitation an admin of the other instance gave you. This server contacts
              theirs, checks it really holds the key in the invitation, and connects.
            </p>
            <Field label="Invitation">
              <textarea
                className={`${inputClass} h-24 font-mono text-xs`}
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                placeholder="archlens-invite-2.…"
                aria-label="Invitation"
                required
              />
            </Field>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>
            {mode === 'invite' ? 'Create invitation' : busy ? 'Connecting…' : 'Connect'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ConnectionsInner({ fed, admin }: { fed: FederationClient; admin?: AdminClient }) {
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{
    instanceName: string;
    url: string;
    fingerprint: string;
    peers: PeerView[];
  }>();
  const [newInvite, setNewInvite] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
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
        Connected instances can see the landscapes each side shares, and the systems, apps and
        stores in them, so you can link to them and see them on the landscape map. Either side can
        close a connection at any time.
      </p>
      {data && (
        <p className="mt-2 text-xs text-slate-400">
          This instance: <b>{data.instanceName}</b> at <code>{data.url}</code> · key fingerprint{' '}
          <code data-testid="our-fingerprint">{data.fingerprint}</code>
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setAdding(true)}>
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
            No connections yet. Invite another instance, or use an invitation from one.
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
            {p.inviteExpiresAt && (
              <p className="mt-1 text-xs text-slate-400">
                Invitation valid until {new Date(p.inviteExpiresAt).toLocaleString()}
              </p>
            )}
            {p.fingerprint && (
              <p className="mt-1 text-xs text-slate-400">
                Their key fingerprint <code data-testid="peer-fingerprint">{p.fingerprint}</code>
              </p>
            )}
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
        <NewConnectionDialog
          onClose={() => setAdding(false)}
          onInvite={async (label) => {
            try {
              const r = await fed.invite(label);
              setAdding(false);
              setNewInvite(r.invite);
              await load();
            } catch (e) {
              toast(errorMessage(e), 'error');
            }
          }}
          onAccept={async (invite) => {
            try {
              const p = await fed.accept(invite);
              toast(`Connected to ${p.name}`);
              setAdding(false);
              await load();
            } catch (e) {
              toast(errorMessage(e), 'error');
            }
          }}
        />
      )}
      {admin && <SharingSection admin={admin} version={version} />}
      {newInvite && <InviteShown invite={newInvite} onClose={() => setNewInvite(null)} />}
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
