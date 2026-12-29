import { useEffect, useMemo, useRef, useState } from 'react';
import { humanize, type GitHostInfo, type RepoListing } from '@archlens/core';
import type { Diagram, ObjectType } from '@archlens/model';
import { client, toast, useStore } from '../store';
import { createObjectsFromRepos } from '../actions';
import { startScans, watchPushes } from '../lib/scans';
import { TYPE_LABELS } from '../lib/c4';
import { Button, inputClass, Modal, Spinner } from './ui';

const key = (url: string) =>
  url
    .trim()
    .toLowerCase()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');

/**
 * Pick repositories from a Git host (Gitea, GitHub) and add each as an object bound to it. Repositories already
 * bound to something in the model are shown with what they are bound to, and cannot be added twice.
 */
export function AddRepoDialog({
  diagram,
  type,
  hosts,
  at,
  onClose,
}: {
  diagram: Diagram;
  type: ObjectType;
  hosts: GitHostInfo[];
  at: { x: number; y: number };
  onClose: () => void;
}) {
  const objects = useStore((s) => s.snapshot!.objects);
  const [hostId, setHostId] = useState(hosts[0]?.id ?? '');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState<{
    repos: RepoListing[];
    error?: string;
    /** The last page loaded, and whether the host may have more. */
    page: number;
    more: boolean;
    loading?: boolean;
  } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [scanNow, setScanNow] = useState(true);
  const [watch, setWatch] = useState(true);
  const end = useRef<HTMLDivElement>(null);
  const landscapeId = useStore((s) => s.snapshot!.landscape.id);
  const host = hosts.find((h) => h.id === hostId);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    let live = true;
    setList(null);
    client()
      .git.repositories(hostId, query, 1)
      .then((r) => live && setList({ repos: r.repositories, page: 1, more: r.more }))
      .catch((e: Error) => live && setList({ repos: [], error: e.message, page: 1, more: false }));
    return () => {
      live = false;
    };
  }, [hostId, query]);

  // The next page as the end of the list scrolls into view (Gitea lists 50 at a time).
  const loadMore = () => {
    if (!list || !list.more || list.loading || list.error) return;
    const page = list.page + 1;
    setList({ ...list, loading: true });
    client()
      .git.repositories(hostId, query, page)
      .then((r) =>
        setList((cur) =>
          cur && cur.page === page - 1
            ? {
                repos: [
                  ...cur.repos,
                  ...r.repositories.filter((x) => !cur.repos.some((y) => y.webUrl === x.webUrl)),
                ],
                page,
                more: r.more && r.repositories.length > 0,
              }
            : cur,
        ),
      )
      .catch((e: Error) => {
        // What is listed stays; only the next page failed.
        setList((cur) => cur && { ...cur, loading: false, more: false });
        toast(`Could not load more repositories: ${e.message}`, 'error');
      });
  };
  useEffect(() => {
    const el = end.current;
    if (!el || !list?.more) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && loadMore());
    io.observe(el);
    return () => io.disconnect();
  });

  /** Repository URL → the names of the objects bound to it. */
  const bound = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const o of objects)
      if (o.source.repo) m.set(key(o.source.repo), [...(m.get(key(o.source.repo)) ?? []), o.name]);
    return m;
  }, [objects]);

  const toggle = (url: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(url)) n.delete(url);
      else n.add(url);
      return n;
    });
  const add = async () => {
    const repos = (list?.repos ?? [])
      .filter((r) => picked.has(r.webUrl))
      .map((r) => ({
        name: humanize(r.fullName.slice(r.fullName.indexOf('/') + 1)),
        repo: r.webUrl,
        description: r.description,
      }));
    setBusy(true);
    const created = await createObjectsFromRepos(type, repos, diagram.id, at.x, at.y);
    setBusy(false);
    // In the background, a few at a time: the scans tray shows how far they are and which are ready.
    if (scanNow && created.length) void startScans(landscapeId, created);
    if (watch && host?.webhooks && created.length) void watchPushes(landscapeId, created);
    onClose();
  };
  const free = (list?.repos ?? []).filter((r) => !bound.has(key(r.webUrl)));

  return (
    <Modal title={`Add ${TYPE_LABELS[type].toLowerCase()}s from Git`} onClose={onClose} wide>
      <div className="flex gap-2">
        {hosts.length > 1 && (
          <select
            className={`${inputClass} w-40`}
            aria-label="Git host"
            value={hostId}
            onChange={(e) => {
              setHostId(e.target.value);
              setPicked(new Set());
            }}
          >
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        )}
        <input
          autoFocus
          className={inputClass}
          placeholder={
            host?.kind === 'github' && !host.connected ? 'Search GitHub…' : 'Filter repositories…'
          }
          aria-label="Search repositories"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="mt-3 max-h-96 overflow-y-auto" data-testid="repo-list">
        {!list ? (
          <Spinner />
        ) : list.error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{list.error}</p>
        ) : !list.repos.length ? (
          <p className="py-6 text-center text-sm text-slate-500">
            {host?.kind === 'github' && !host.connected && !query
              ? 'Type to search public repositories, or connect your GitHub account to list yours.'
              : 'No repositories found.'}
          </p>
        ) : (
          <ul className="space-y-0.5">
            {list.repos.map((r) => {
              const names = bound.get(key(r.webUrl));
              return (
                <li key={r.webUrl}>
                  <label
                    className={`flex items-start gap-3 rounded-lg px-2 py-1.5 text-sm ${names ? 'opacity-70' : 'cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                    title={names ? `Already in the model as ${names.join(', ')}` : r.webUrl}
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={!!names}
                      checked={!!names || picked.has(r.webUrl)}
                      onChange={() => toggle(r.webUrl)}
                      aria-label={r.fullName}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{r.fullName}</span>
                        {r.private && (
                          <span className="rounded bg-slate-100 px-1.5 text-[10px] uppercase text-slate-500 dark:bg-slate-800">
                            private
                          </span>
                        )}
                      </span>
                      {r.description && (
                        <span className="block truncate text-xs text-slate-500">
                          {r.description}
                        </span>
                      )}
                    </span>
                    {names ? (
                      <span
                        className="shrink-0 text-xs text-emerald-700 dark:text-emerald-400"
                        data-testid="repo-added"
                      >
                        ✓ {names.slice(0, 2).join(', ')}
                        {names.length > 2 && ` +${names.length - 2}`}
                      </span>
                    ) : (
                      r.updatedAt && (
                        <span className="shrink-0 text-xs text-slate-400">
                          {new Date(r.updatedAt).toLocaleDateString()}
                        </span>
                      )
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {list?.more && (
          <div ref={end} className="py-2 text-center text-xs text-slate-500">
            {list.loading ? (
              'Loading more…'
            ) : (
              <button type="button" className="underline" onClick={loadMore}>
                Load more
              </button>
            )}
          </div>
        )}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <span className="text-xs text-slate-500">
          {list &&
            `${list.repos.length - free.length} of ${list.repos.length}${list.more ? '+' : ''} already in the model. `}
          Each one becomes {type === 'system' ? 'a system' : 'an app'} bound to its repository.
        </span>
        <label
          className="flex shrink-0 items-center gap-1.5 text-xs"
          title="Read each one's code in the background and propose what it holds; review or apply them from the scans tray"
        >
          <input
            type="checkbox"
            checked={scanNow}
            onChange={(e) => setScanNow(e.target.checked)}
            data-testid="repo-scan-now"
          />
          Scan them now
        </label>
        {host?.webhooks && (
          <label
            className="flex shrink-0 items-center gap-1.5 text-xs"
            title="Add a webhook to each repository, so archlens hears of pushes: changed code is flagged and read ahead"
          >
            <input
              type="checkbox"
              checked={watch}
              onChange={(e) => setWatch(e.target.checked)}
              data-testid="repo-watch"
            />
            Watch pushes
          </label>
        )}
        <Button
          className="ml-auto shrink-0"
          disabled={!picked.size || busy}
          onClick={() => void add()}
          data-testid="repo-add"
        >
          {busy ? 'Adding…' : `Add ${picked.size || ''}`.trim()}
        </Button>
      </div>
    </Modal>
  );
}
