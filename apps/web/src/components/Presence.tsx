import { useState } from 'react';
import { initialsOf, type PresencePeer } from '@archlens/core';
import { useSameItems } from '../lib/create-store';
import { useStore } from '../store';
import { renameMe } from '../lib/live';
import { diagramPathFor, deliveryPathFor, infrastructurePathFor, navigate } from '../lib/router';

const VIEW_LABEL: Record<string, string> = {
  diagrams: 'a diagram',
  delivery: 'Delivery',
  infrastructure: 'Infrastructure',
  map: 'the landscape map',
};

function where(p: PresencePeer, diagramName: (id: string) => string | undefined) {
  if (p.view === 'diagrams' && p.diagramId) return diagramName(p.diagramId) ?? 'a diagram';
  return VIEW_LABEL[p.view ?? ''] ?? 'this landscape';
}

function Avatar({
  peer,
  me,
  onClick,
  title,
}: {
  peer: PresencePeer;
  me?: boolean;
  onClick?: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      data-testid={me ? 'presence-me' : `presence-${peer.name}`}
      className={`-ml-1.5 flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full text-[11px] font-semibold text-white ring-2 ring-white first:ml-0 dark:ring-slate-900 ${me ? 'opacity-70' : ''}`}
      style={{ background: peer.color }}
    >
      {peer.picture ? (
        <img
          src={peer.picture}
          alt=""
          className="h-full w-full object-cover"
          referrerPolicy="no-referrer"
        />
      ) : (
        initialsOf(peer.name)
      )}
    </button>
  );
}

/** Who else is here: one avatar per person, click to jump to where they are. */
export function PresenceBar() {
  const peers = useStore((s) => s.peers);
  const me = useStore((s) => s.me);
  const user = useStore((s) => s.user);
  const snapshot = useStore((s) => s.snapshot);
  const [more, setMore] = useState(false);
  const agent = useStore((s) => s.agentEditing);
  if (!snapshot || !me) return null;
  const L = snapshot.landscape.id;
  const diagramName = (id: string) => {
    const d = snapshot.diagrams.find((x) => x.id === id);
    if (!d) return undefined;
    if (d.level === 'context') return 'the context diagram';
    return snapshot.objects.find((o) => o.id === d.scopeObjectId)?.name ?? d.name;
  };
  const follow = (p: PresencePeer) => {
    if (p.view === 'delivery') navigate(deliveryPathFor(L));
    else if (p.view === 'infrastructure') navigate(infrastructurePathFor(L));
    else if (
      p.view === 'diagrams' &&
      p.diagramId &&
      snapshot.diagrams.some((d) => d.id === p.diagramId)
    )
      navigate(diagramPathFor(L, p.diagramId));
  };
  const shown = peers.slice(0, 3);
  const rest = peers.slice(3);
  return (
    <div className="relative flex shrink-0 items-center" data-testid="presence">
      {agent && (
        <span
          className="mr-2 inline-flex animate-pulse items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-violet-800 dark:bg-violet-950 dark:text-violet-200"
          data-testid="agent-editing"
          title="An AI agent is changing this landscape; you see each step as it lands"
        >
          ✦ AI agent editing
          <span className="hidden tabular-nums sm:inline">
            {' '}
            {agent.step}/{agent.total}
          </span>
        </span>
      )}
      {shown.map((p) => (
        <Avatar
          key={p.clientId}
          peer={p}
          title={`${p.name} is viewing ${where(p, diagramName)}. Click to go there.`}
          onClick={() => follow(p)}
        />
      ))}
      {rest.length > 0 && (
        <button
          type="button"
          className="-ml-1.5 flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-200 px-1 text-[11px] font-semibold text-slate-600 ring-2 ring-white dark:bg-slate-700 dark:text-slate-200 dark:ring-slate-900"
          aria-label={`${rest.length} more people here`}
          onClick={() => setMore((v) => !v)}
        >
          +{rest.length}
        </button>
      )}
      {/* Signed in, the account avatar is already you: on phones, show only that one. */}
      <span className={user ? 'hidden sm:contents' : 'contents'}>
        <Avatar
          peer={me}
          me
          title={
            user
              ? `You (${me.name})`
              : `You appear to others as "${me.name}". Click to change your name.`
          }
          onClick={
            user
              ? undefined
              : () => {
                  const name = window.prompt('Your name, as others see it', me.name);
                  if (name?.trim()) renameMe(name);
                }
          }
        />
      </span>
      {more && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMore(false)} />
          <ul className="absolute right-0 top-9 z-50 w-64 rounded-xl border border-slate-200 bg-white p-1.5 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900">
            {peers.map((p) => (
              <li key={p.clientId}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  onClick={() => {
                    setMore(false);
                    follow(p);
                  }}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ background: p.color }}
                  />
                  <span className="truncate">{p.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-slate-400">
                    {where(p, diagramName)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** People who have this object or connection selected on the diagram you are looking at. */
export function usePeersOn(id: string, diagramId?: string): PresencePeer[] {
  // useSameItems: a freshly filtered array each time would re-render forever.
  return useStore(
    useSameItems((s: ReturnType<typeof useStore.getState>) =>
      s.peers.filter((p) => p.selectedId === id && (!diagramId || p.diagramId === diagramId)),
    ),
  );
}
