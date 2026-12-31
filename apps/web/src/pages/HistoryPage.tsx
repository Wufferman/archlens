import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  changedFields,
  diagramsChanged,
  entryLabel,
  type Commit,
  type CommitEntry,
} from '@archlens/model';
import type { CommitSummary } from '@archlens/core';
import {
  HeaderActions,
  HeaderBar,
  HeaderDivider,
  HeaderTitle,
  Logo,
  ThemeToggle,
  UserMenu,
  ViewTabs,
} from '../components/Header';
import { Button, EditOnly, Spinner } from '../components/ui';
import { diagramPathFor, navigate } from '../lib/router';
import { client, errorMessage, mutate, toast, useStore } from '../store';

type FullCommit = Commit & { shortId: string };

/** Fields people care about, in this order; the rest follow alphabetically. */
const FIELD_ORDER = ['name', 'type', 'description', 'technologies', 'parentId', 'external'];
const HIDDEN_FIELDS = new Set(['id', 'landscapeId', 'createdAt', 'updatedAt']);

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 140 ? `${s.slice(0, 137)}…` : s;
}

const sortFields = (fields: string[]) =>
  [...fields].sort((a, b) => {
    const ia = FIELD_ORDER.indexOf(a);
    const ib = FIELD_ORDER.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return a.localeCompare(b);
  });

function when(iso: string) {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'full' });

/** One changed record: added (green), deleted (red) or changed (field by field). */
function EntryDiff({ e }: { e: CommitEntry }) {
  const kind = !e.before ? 'added' : !e.after ? 'deleted' : 'changed';
  const rec = (e.after ?? e.before)!;
  const fields =
    kind === 'changed'
      ? sortFields(changedFields(e))
      : sortFields(Object.keys(rec).filter((k) => !HIDDEN_FIELDS.has(k)));
  const tone = {
    added: 'border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40',
    deleted: 'border-rose-300 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/40',
    changed: 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900',
  }[kind];
  const sign = { added: '+', deleted: '−', changed: '~' }[kind];
  return (
    <li className={`rounded-lg border p-3 text-sm ${tone}`} data-testid="diff-entry">
      <div className="font-medium">
        <span className="mr-1.5 font-mono">{sign}</span>
        {kind === 'added' ? 'Added' : kind === 'deleted' ? 'Deleted' : 'Changed'} {entryLabel(e)}
      </div>
      {fields.length > 0 && (
        <table className="mt-2 w-full table-fixed text-xs">
          <tbody>
            {fields.map((f) => (
              <tr key={f} className="align-top">
                <td className="w-28 py-0.5 pr-2 text-slate-500">{f}</td>
                {kind === 'changed' ? (
                  <td className="py-0.5 break-words">
                    <del className="rounded bg-rose-100 px-1 text-rose-900 no-underline dark:bg-rose-950 dark:text-rose-200">
                      {show(e.before![f])}
                    </del>{' '}
                    →{' '}
                    <ins className="rounded bg-emerald-100 px-1 text-emerald-900 no-underline dark:bg-emerald-950 dark:text-emerald-200">
                      {show(e.after![f])}
                    </ins>
                  </td>
                ) : (
                  <td className="py-0.5 break-words">{show(rec[f])}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}

function CommitDetail({
  commit,
  isLatest,
  onDone,
}: {
  commit: FullCommit;
  isLatest: boolean;
  onDone: () => void;
}) {
  const [showLayout, setShowLayout] = useState(false);
  // Placements on diagrams follow from model changes; keep them out of the way.
  const layout = commit.changes.filter(
    (e) => e.entity === 'diagramObjects' || e.entity === 'diagramConnections',
  );
  const snapshot = useStore((s) => s.snapshot)!;
  const diagrams = useMemo(() => diagramsChanged(snapshot, commit.changes), [snapshot, commit]);
  const main = commit.changes.filter((e) => !layout.includes(e));
  const shown = main.length ? main : layout;
  return (
    <section className="min-w-0 flex-1" data-testid="commit-detail">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold break-words">{commit.message}</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            <code className="mr-1.5 rounded bg-slate-100 px-1 dark:bg-slate-800">
              {commit.shortId}
            </code>
            {commit.authorName || 'Someone'} ·{' '}
            {new Date(commit.createdAt).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </p>
        </div>
        {!commit.truncated && diagrams.length > 0 && (
          <Button
            variant="primary"
            data-testid="show-on-diagram"
            title="See what was added, changed and removed on the diagram"
            onClick={() => {
              useStore.setState({
                shownChanges: {
                  commitId: commit.id,
                  message: commit.message,
                  changes: commit.changes,
                },
                selection: null,
                flowPlay: null,
              });
              navigate(diagramPathFor(commit.landscapeId, diagrams[0]!.diagramId));
            }}
          >
            Show on diagram
          </Button>
        )}
        <EditOnly>
          <Button
            onClick={async () => {
              if (!window.confirm(`Undo “${commit.message}”? This adds a new commit.`)) return;
              const r = await mutate(() => client().history.revert(commit.id));
              if (r) {
                toast('Reverted');
                onDone();
              }
            }}
            disabled={commit.truncated}
          >
            Revert
          </Button>
          {!isLatest && (
            <Button
              onClick={async () => {
                if (
                  !window.confirm(
                    `Make the landscape look like it did after ${commit.shortId}? Later changes are undone in one new commit (you can revert that too).`,
                  )
                )
                  return;
                const r = await mutate(() =>
                  client().history.restore(commit.landscapeId, commit.id),
                );
                if (r) {
                  toast(`Restored to ${commit.shortId}`);
                  onDone();
                }
              }}
            >
              Restore to here
            </Button>
          )}
        </EditOnly>
      </div>
      {commit.truncated ? (
        <p className="mt-4 text-sm text-slate-500">
          This change was too big to keep in the history (a large import), so it cannot be shown or
          reverted.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {shown.map((e) => (
            <EntryDiff key={`${e.entity}:${e.id}`} e={e} />
          ))}
        </ul>
      )}
      {main.length > 0 && layout.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            className="text-xs text-slate-500 underline"
            onClick={() => setShowLayout((v) => !v)}
          >
            {showLayout ? 'Hide' : 'Show'} {layout.length} change{layout.length === 1 ? '' : 's'} to
            diagram placements
          </button>
          {showLayout && (
            <ul className="mt-2 space-y-2">
              {layout.map((e) => (
                <EntryDiff key={`${e.entity}:${e.id}`} e={e} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export function HistoryPage({ landscapeId }: { landscapeId: string }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const [commits, setCommits] = useState<CommitSummary[] | null>(null);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<FullCommit | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await client().history.list(landscapeId);
      setCommits(r.commits);
      setMore(r.more);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [landscapeId]);

  // Reload when the landscape changes (here, or live from someone else).
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load, snapshot]);

  const current = selected ?? commits?.[0]?.id ?? null;
  useEffect(() => {
    if (!current) return;
    let stale = false;
    client()
      .history.get(current)
      .then((c) => !stale && setDetail(c))
      .catch((e) => toast(errorMessage(e), 'error'));
    return () => {
      stale = true;
    };
  }, [current, commits]);

  const groups = useMemo(() => {
    const out: { day: string; commits: CommitSummary[] }[] = [];
    for (const c of commits ?? []) {
      const d = day(c.createdAt);
      if (out[out.length - 1]?.day !== d) out.push({ day: d, commits: [] });
      out[out.length - 1]!.commits.push(c);
    }
    return out;
  }, [commits]);

  return (
    <>
      <HeaderBar>
        <Logo inLandscape />
        <HeaderDivider />
        <ViewTabs active="history" />
        <HeaderTitle>{snapshot.landscape.name}</HeaderTitle>
        <HeaderActions>
          <ThemeToggle />
          <UserMenu />
        </HeaderActions>
      </HeaderBar>
      <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:flex-row md:p-6">
        <nav className="shrink-0 md:w-96" aria-label="Commits">
          <h1 className="text-xl font-semibold">History</h1>
          <p className="mt-1 text-sm text-slate-500">
            Every change to this landscape, newest first. Pick one to see what changed, undo it, or
            bring the landscape back to how it was.
          </p>
          {!commits && <Spinner />}
          {groups.map((g) => (
            <div key={g.day} className="mt-4">
              <h3 className="text-xs font-semibold tracking-wide text-slate-400 uppercase">
                {g.day}
              </h3>
              <ol className="mt-1 space-y-1">
                {g.commits.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      data-testid="commit"
                      aria-current={current === c.id ? 'true' : undefined}
                      onClick={() => setSelected(c.id)}
                      className={`w-full rounded-lg px-3 py-2 text-left text-sm transition ${
                        current === c.id
                          ? 'bg-brand-50 ring-1 ring-brand-300 dark:bg-brand-950 dark:ring-brand-800'
                          : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div className="line-clamp-2 font-medium break-words">{c.message}</div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        <code>{c.shortId}</code> · {c.authorName || 'Someone'} · {when(c.createdAt)}
                      </div>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ))}
          {more && (
            <Button
              className="mt-3"
              onClick={async () => {
                const last = commits![commits!.length - 1]!;
                const r = await client().history.list(landscapeId, { before: last.id });
                setCommits([...commits!, ...r.commits]);
                setMore(r.more);
              }}
            >
              Older changes
            </Button>
          )}
        </nav>
        {detail && current === detail.id ? (
          <CommitDetail
            commit={detail}
            isLatest={commits?.[0]?.id === detail.id}
            onDone={() => {
              setSelected(null);
              void load();
            }}
          />
        ) : (
          commits?.length !== 0 && <Spinner />
        )}
      </main>
    </>
  );
}
