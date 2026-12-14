import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  GitCommit,
  GitEntry,
  GitFile,
  GitHostInfo,
  GitPull,
  RepoInfo,
  ScanProposal,
} from '@archlens/core';
import {
  indexById,
  parseRepoUrl,
  resolveSource,
  sourceFromInput,
  webUrl,
  type ModelObject,
  type Source,
  type SyncPlan,
} from '@archlens/model';
import { client, errorMessage, mutate, toast, useCan, useStore } from '../store';
import { updateObject } from '../actions';
import { Button, inputClass, Modal, Spinner } from './ui';

const link = 'text-brand-600 hover:underline';

function useHosts() {
  const [hosts, setHosts] = useState<GitHostInfo[]>([]);
  useEffect(() => {
    let live = true;
    client()
      .git.hosts()
      .then((h) => live && setHosts(h))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return hosts;
}

const hostOf = (hosts: GitHostInfo[], repo: string) => {
  const r = parseRepoUrl(repo);
  return r ? hosts.find((h) => h.baseUrl.toLowerCase() === r.baseUrl.toLowerCase()) : undefined;
};

/** A browser link into the repository, using the host's own URL scheme. */
function browseUrl(
  hosts: GitHostInfo[],
  source: Source,
  path: string,
  isFile = false,
  ref?: string,
) {
  const r = parseRepoUrl(source.repo);
  if (!r) return source.repo;
  return webUrl(r, hostOf(hosts, source.repo)?.kind ?? r.kind, ref ?? source.ref, path, isFile);
}

const shortRepo = (repo: string) => {
  const r = parseRepoUrl(repo);
  return r ? `${r.owner}/${r.name}` : repo;
};

/** Connect-account link (server only): back to this page afterwards. */
function connectUrl(host: GitHostInfo) {
  const back = `${window.location.pathname}${window.location.search}`;
  return `${import.meta.env.BASE_URL}api/git/connect/${host.id}?returnTo=${encodeURIComponent(back)}`;
}

// ---------------------------------------------------------------------------------------------
// The side-panel section

export function CodeSection({ object, readOnly }: { object: ModelObject; readOnly: boolean }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const push = useStore((s) => s.codeActivity[object.id]);
  const canEdit = useCan('edit') && !readOnly;
  const resolved = useMemo(() => resolveSource(snapshot, object.id), [snapshot, object.id]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [viewing, setViewing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const hosts = useHosts();
  const index = useMemo(() => indexById(snapshot.objects), [snapshot.objects]);
  const scannable = object.type === 'system' || object.type === 'app' || object.type === 'store';

  const save = () => {
    const text = draft.trim();
    if (!text) {
      void updateObject(object.id, { source: { repo: '', ref: '', path: '' } });
      setEditing(false);
      return;
    }
    // A folder path alone narrows the repository above (a component inside its app).
    const isLink = text.includes('://') || text.startsWith('git@');
    const s =
      !isLink && resolved?.from === 'inherited'
        ? { repo: resolved.repo, ref: resolved.ref, path: text.replace(/^\/+|\/+$/g, '') }
        : sourceFromInput(text);
    if (!s) {
      toast('Paste a repository link, e.g. https://github.com/acme/shop/tree/main/api', 'error');
      return;
    }
    void updateObject(object.id, { source: s });
    setEditing(false);
  };

  const startEdit = (initial: string) => {
    setDraft(initial);
    setEditing(true);
  };

  if (!resolved && !canEdit) return null;
  const from =
    resolved?.from === 'inherited'
      ? `from ${index.get(resolved.objectId ?? '')?.name ?? 'its parent'}`
      : resolved?.from === 'pipeline'
        ? `from pipeline ${resolved.pipelineName}`
        : '';

  return (
    <div
      className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800"
      data-testid="code-section"
    >
      <div className="flex items-center justify-between">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Code</div>
        {canEdit && resolved && !editing && (
          <button
            type="button"
            className="text-xs text-slate-500 hover:underline"
            data-testid="edit-code"
            onClick={() =>
              startEdit(
                resolved.from === 'inherited'
                  ? resolved.path
                  : browseUrl(hosts, resolved, resolved.path),
              )
            }
          >
            {resolved.from === 'inherited' ? 'Set own folder' : 'Change'}
          </button>
        )}
      </div>
      {editing ? (
        <div className="space-y-1.5">
          <input
            autoFocus
            aria-label="Repository link"
            className={inputClass}
            value={draft}
            placeholder="https://github.com/acme/shop/tree/main/api"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
              if (e.key === 'Escape') setEditing(false);
            }}
          />
          <p className="text-xs text-slate-500">
            A link to the repository or a folder in it (GitHub, Gitea, Forgejo, GitLab).
            {resolved && ' A folder path alone narrows the repository above.'} Empty unlinks.
          </p>
          <div className="flex gap-2">
            <Button variant="primary" onClick={save}>
              Save
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : resolved ? (
        <div className="space-y-2 text-sm">
          <div className="min-w-0">
            <a
              className={`${link} block truncate font-medium`}
              href={browseUrl(hosts, resolved, resolved.path)}
              target="_blank"
              rel="noreferrer"
              data-testid="code-link"
            >
              {shortRepo(resolved.repo)}
              {resolved.path && (
                <span className="font-normal text-slate-500"> / {resolved.path}</span>
              )}
            </a>
            <div className="text-xs text-slate-400">
              {resolved.ref ? `branch ${resolved.ref}` : 'default branch'}
              {from && ` · ${from}`}
            </div>
          </div>
          {resolved.from === 'pipeline' && canEdit && (
            <Button
              className="w-full"
              onClick={() =>
                void updateObject(object.id, {
                  source: { repo: resolved.repo, ref: resolved.ref, path: resolved.path },
                })
              }
            >
              Link to this repository
            </Button>
          )}
          {push && (
            <div
              className={`rounded-lg p-2 text-xs ${push.structural ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300' : 'bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300'}`}
              data-testid="code-push"
            >
              <div className="font-medium">
                Code changed: {push.message || push.sha.slice(0, 7)}
              </div>
              <div>
                {push.author && `${push.author} · `}
                {push.files} file{push.files === 1 ? '' : 's'}
                {push.structural &&
                  ' · build or deployment files changed, a scan may find something'}
              </div>
              <div className="mt-1 flex gap-3">
                {push.url && (
                  <a className="underline" href={push.url} target="_blank" rel="noreferrer">
                    See the changes
                  </a>
                )}
                {canEdit && (
                  <button
                    type="button"
                    className="underline"
                    onClick={async () => {
                      await client()
                        .git.dismissActivity(snapshot.landscape.id, object.id)
                        .catch(() => {});
                      const { [object.id]: _gone, ...rest } = useStore.getState().codeActivity;
                      useStore.setState({ codeActivity: rest });
                    }}
                  >
                    Mark as seen
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <Button className="flex-1" onClick={() => setViewing(true)} data-testid="view-code">
              View code
            </Button>
            {canEdit && scannable && (
              <Button
                className="flex-1"
                onClick={() => setScanning(true)}
                title="Read the code and propose apps, stores, components and connections"
                data-testid="scan-code"
              >
                Scan code…
              </Button>
            )}
          </div>
        </div>
      ) : (
        <Button className="w-full" onClick={() => startEdit('')} data-testid="link-code">
          Link to code…
        </Button>
      )}
      {viewing && resolved && (
        <CodeViewer
          title={object.name}
          source={resolved}
          hosts={hosts}
          onClose={() => setViewing(false)}
        />
      )}
      {scanning && <ScanDialog object={object} onClose={() => setScanning(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Reading code

type Tab = 'readme' | 'files' | 'commits' | 'pulls';

function GitProblem({
  error,
  hosts,
  repo,
}: {
  error: unknown;
  hosts: GitHostInfo[];
  repo: string;
}) {
  const host = hostOf(hosts, repo);
  const details = (error as { details?: { needsAuth?: boolean } })?.details;
  const needsAuth = details?.needsAuth ?? (error as { needsAuth?: boolean })?.needsAuth;
  const demo = client().mode === 'local';
  return (
    <div
      className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
      role="alert"
    >
      <p>{errorMessage(error)}</p>
      {needsAuth && host?.canConnect && !host.connected && (
        <a
          className="inline-block font-medium underline"
          href={connectUrl(host)}
          data-testid="git-connect"
        >
          Connect your {host.name} account
        </a>
      )}
      {needsAuth && demo && (
        <p className="text-xs">
          The in-browser demo can only read public GitHub repositories (and GitHub allows 60
          anonymous requests an hour). A self-hosted server reads private repositories too.
        </p>
      )}
      {needsAuth && !demo && host && !host.canConnect && (
        <p className="text-xs">
          Ask whoever runs this server to set a {host.name} token, or let people connect their
          accounts (see docs/git-integration.md).
        </p>
      )}
    </div>
  );
}

function useLoad<T>(load: (() => Promise<T>) | null, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({
    loading: !!load,
  });
  useEffect(() => {
    if (!load) return;
    let live = true;
    setState({ loading: true });
    load().then(
      (data) => live && setState({ data, loading: false }),
      (error: unknown) => live && setState({ error, loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

export function CodeViewer({
  title,
  source,
  hosts,
  onClose,
}: {
  title: string;
  source: Source;
  hosts: GitHostInfo[];
  onClose: () => void;
}) {
  const git = client().git;
  const [tab, setTab] = useState<Tab>('readme');
  const info = useLoad<RepoInfo>(() => git.repo(source.repo), [source.repo]);
  const ref = source.ref || info.data?.defaultBranch || '';
  const host = hostOf(hosts, source.repo);
  return (
    <Modal title={`Code: ${title}`} onClose={onClose} wide="xl">
      <div className="space-y-3" data-testid="code-viewer">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <a
            className={`${link} font-medium`}
            href={browseUrl(hosts, source, source.path, false, ref)}
            target="_blank"
            rel="noreferrer"
          >
            {shortRepo(source.repo)}
            {source.path && ` / ${source.path}`} ↗
          </a>
          {ref && <span className="text-xs text-slate-500">branch {ref}</span>}
          {info.data?.private && <span className="text-xs text-slate-500">private</span>}
          {host?.connected && (
            <span className="text-xs text-slate-500">
              read with your {host.name} account ·{' '}
              <button
                type="button"
                className="underline"
                onClick={async () => {
                  await fetch(`${import.meta.env.BASE_URL}api/git/disconnect/${host.id}`, {
                    method: 'POST',
                  });
                  window.location.reload();
                }}
              >
                disconnect
              </button>
            </span>
          )}
        </div>
        {info.data?.description && (
          <p className="text-sm text-slate-600 dark:text-slate-300">{info.data.description}</p>
        )}
        {info.error ? (
          <GitProblem error={info.error} hosts={hosts} repo={source.repo} />
        ) : info.loading ? (
          <Spinner />
        ) : (
          <>
            <div
              className="flex gap-1 border-b border-slate-100 dark:border-slate-800"
              role="tablist"
            >
              {(
                [
                  ['readme', 'Overview'],
                  ['files', 'Files'],
                  ['commits', 'Commits'],
                  ['pulls', 'Pull requests'],
                ] as [Tab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === id ? 'border-brand-600 font-medium text-slate-900 dark:text-white' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="max-h-[60vh] min-h-48 overflow-auto">
              {tab === 'readme' && <Readme source={source} gitRef={ref} hosts={hosts} />}
              {tab === 'files' && <Files source={source} gitRef={ref} hosts={hosts} />}
              {tab === 'commits' && <Commits source={source} gitRef={ref} hosts={hosts} />}
              {tab === 'pulls' && <Pulls source={source} hosts={hosts} />}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function Readme({
  source,
  gitRef,
  hosts,
}: {
  source: Source;
  gitRef: string;
  hosts: GitHostInfo[];
}) {
  const r = useLoad<GitFile | null>(
    () => client().git.readme(source.repo, gitRef, source.path),
    [source.repo, gitRef, source.path],
  );
  if (r.loading) return <Spinner />;
  if (r.error) return <GitProblem error={r.error} hosts={hosts} repo={source.repo} />;
  if (!r.data)
    return (
      <p className="text-sm text-slate-500">
        No README in {source.path || 'the repository root'}. See the Files tab.
      </p>
    );
  if (r.data.text === null)
    return <p className="text-sm text-slate-500">The README is too large to show.</p>;
  return (
    <div className="space-y-1">
      <div className="text-xs text-slate-400">{r.data.path}</div>
      <Markdown text={r.data.text} />
    </div>
  );
}

function Files({
  source,
  gitRef,
  hosts,
}: {
  source: Source;
  gitRef: string;
  hosts: GitHostInfo[];
}) {
  const [dir, setDir] = useState(source.path);
  const [file, setFile] = useState<string | null>(null);
  const listing = useLoad<GitEntry[]>(
    () => client().git.list(source.repo, gitRef, dir),
    [source.repo, gitRef, dir],
  );
  const crumbs = dir ? dir.split('/') : [];
  if (file)
    return (
      <FileView
        source={source}
        gitRef={gitRef}
        path={file}
        hosts={hosts}
        onBack={() => setFile(null)}
      />
    );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1 text-sm" aria-label="Folder">
        <button type="button" className={link} onClick={() => setDir('')}>
          {shortRepo(source.repo)}
        </button>
        {crumbs.map((c, i) => (
          <Fragment key={i}>
            <span className="text-slate-400">/</span>
            <button
              type="button"
              className={link}
              onClick={() => setDir(crumbs.slice(0, i + 1).join('/'))}
            >
              {c}
            </button>
          </Fragment>
        ))}
      </div>
      {listing.loading ? (
        <Spinner />
      ) : listing.error ? (
        <GitProblem error={listing.error} hosts={hosts} repo={source.repo} />
      ) : (
        <ul
          className="divide-y divide-slate-100 rounded-lg border border-slate-100 text-sm dark:divide-slate-800 dark:border-slate-800"
          data-testid="code-files"
        >
          {dir && (
            <li>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800"
                onClick={() => setDir(dir.split('/').slice(0, -1).join('/'))}
              >
                ..
              </button>
            </li>
          )}
          {listing.data?.map((e) => (
            <li key={e.path}>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
                onClick={() => (e.type === 'dir' ? setDir(e.path) : setFile(e.path))}
              >
                <span className="w-4 text-center text-slate-400">
                  {e.type === 'dir' ? '▸' : '·'}
                </span>
                <span className={e.type === 'dir' ? 'font-medium' : ''}>{e.name}</span>
                {e.type === 'file' && (
                  <span className="ml-auto text-xs text-slate-400">{formatSize(e.size)}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FileView({
  source,
  gitRef,
  path,
  hosts,
  onBack,
}: {
  source: Source;
  gitRef: string;
  path: string;
  hosts: GitHostInfo[];
  onBack: () => void;
}) {
  const f = useLoad<GitFile>(
    () => client().git.file(source.repo, gitRef, path),
    [source.repo, gitRef, path],
  );
  const lines = f.data?.text?.split('\n') ?? [];
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 text-sm">
        <button type="button" className={link} onClick={onBack}>
          ← Back
        </button>
        <span className="min-w-0 truncate font-mono text-xs">{path}</span>
        <a
          className={`${link} ml-auto shrink-0 text-xs`}
          href={browseUrl(hosts, source, path, true, gitRef)}
          target="_blank"
          rel="noreferrer"
        >
          Open on {hostOf(hosts, source.repo)?.name ?? 'the host'} ↗
        </a>
      </div>
      {f.loading ? (
        <Spinner />
      ) : f.error ? (
        <GitProblem error={f.error} hosts={hosts} repo={source.repo} />
      ) : f.data?.text === null ? (
        <p className="text-sm text-slate-500">This file is binary or too large to show here.</p>
      ) : path.toLowerCase().endsWith('.md') ? (
        <Markdown text={f.data!.text} />
      ) : (
        <pre
          className="overflow-auto rounded-lg bg-slate-50 py-2 text-xs leading-5 dark:bg-slate-950"
          data-testid="code-file"
        >
          <code>
            {lines.map((l, i) => (
              <div key={i} className="flex">
                <span className="w-12 shrink-0 select-none pr-3 text-right text-slate-400">
                  {i + 1}
                </span>
                <span className="whitespace-pre pr-3">{l}</span>
              </div>
            ))}
          </code>
        </pre>
      )}
    </div>
  );
}

function Commits({
  source,
  gitRef,
  hosts,
}: {
  source: Source;
  gitRef: string;
  hosts: GitHostInfo[];
}) {
  const r = useLoad<GitCommit[]>(
    () => client().git.commits(source.repo, gitRef, source.path),
    [source.repo, gitRef, source.path],
  );
  if (r.loading) return <Spinner />;
  if (r.error) return <GitProblem error={r.error} hosts={hosts} repo={source.repo} />;
  if (!r.data?.length) return <p className="text-sm text-slate-500">No commits here.</p>;
  return (
    <ul className="space-y-2 text-sm" data-testid="code-commits">
      {r.data.map((c) => (
        <li key={c.sha} className="flex gap-3">
          <a className={`${link} font-mono text-xs`} href={c.url} target="_blank" rel="noreferrer">
            {c.sha.slice(0, 7)}
          </a>
          <div className="min-w-0">
            <div className="truncate">{c.message}</div>
            <div className="text-xs text-slate-400">
              {c.author} · {c.date ? new Date(c.date).toLocaleString() : ''}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Pulls({ source, hosts }: { source: Source; hosts: GitHostInfo[] }) {
  const r = useLoad<GitPull[]>(() => client().git.pulls(source.repo), [source.repo]);
  if (r.loading) return <Spinner />;
  if (r.error) return <GitProblem error={r.error} hosts={hosts} repo={source.repo} />;
  if (!r.data?.length) return <p className="text-sm text-slate-500">No open pull requests.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {r.data.map((p) => (
        <li key={p.number}>
          <a className={link} href={p.url} target="_blank" rel="noreferrer">
            #{p.number} {p.title}
          </a>
          <div className="text-xs text-slate-400">
            {p.author} · updated {p.updatedAt ? new Date(p.updatedAt).toLocaleDateString() : ''}
          </div>
        </li>
      ))}
    </ul>
  );
}

const formatSize = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;

// ---------------------------------------------------------------------------------------------
// Scanning code into the model

export function ScanDialog({ object, onClose }: { object: ModelObject; onClose: () => void }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const landscapeId = snapshot.landscape.id;
  const hosts = useHosts();
  const [state, setState] = useState<{
    proposal?: ScanProposal;
    plan?: SyncPlan;
    error?: unknown;
  }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const proposal = await client().git.scan(landscapeId, object.id);
        const r = await client().landscapes.sync(landscapeId, proposal.spec, { dryRun: true });
        if (live) setState({ proposal, plan: r.data.plan });
      } catch (error) {
        if (live) setState({ error });
      }
    })();
    return () => {
      live = false;
    };
  }, [landscapeId, object.id]);

  const apply = async () => {
    if (!state.proposal) return;
    setBusy(true);
    const r = await mutate(() => client().landscapes.sync(landscapeId, state.proposal!.spec));
    setBusy(false);
    if (r) {
      toast(`Applied ${r.data.plan.summary.length} change(s) from the code`);
      await client()
        .git.dismissActivity(landscapeId, object.id)
        .catch(() => {});
      const { [object.id]: _gone, ...rest } = useStore.getState().codeActivity;
      useStore.setState({ codeActivity: rest });
      onClose();
    }
  };

  const { proposal, plan, error } = state;
  const resolved = resolveSource(snapshot, object.id);
  return (
    <Modal title={`Scan code: ${object.name}`} onClose={onClose} wide="xl">
      <div className="space-y-3 text-sm" data-testid="scan-dialog">
        {!proposal && !error && (
          <Spinner
            label={`Reading ${resolved ? shortRepo(resolved.repo) : 'the repository'}${resolved?.path ? ` / ${resolved.path}` : ''}…`}
          />
        )}
        {error ? <GitProblem error={error} hosts={hosts} repo={resolved?.repo ?? ''} /> : null}
        {proposal && plan && (
          <>
            <p className="text-slate-600 dark:text-slate-300">
              Read {shortRepo(proposal.source.repo)}
              {proposal.source.path && ` / ${proposal.source.path}`} at{' '}
              <span className="font-mono text-xs">{proposal.sha.slice(0, 7)}</span>. Nothing changes
              until you apply, and applying only adds and fills in: it never deletes.
            </p>
            <div
              className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"
              data-testid="scan-plan"
            >
              <div className="mb-1 font-medium">
                {plan.summary.length
                  ? `${plan.summary.length} change(s)`
                  : 'Nothing to change: the model already matches the code.'}
              </div>
              <PlanLines lines={plan.summary} />
              {plan.warnings.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
                  {plan.warnings.map((w, i) => (
                    <li key={i}>⚠ {w}</li>
                  ))}
                </ul>
              )}
            </div>
            {proposal.notes.length > 0 && (
              <ul className="space-y-0.5 text-xs text-slate-500">
                {proposal.notes.map((n, i) => (
                  <li key={i}>ℹ {n}</li>
                ))}
              </ul>
            )}
            {proposal.findings.length > 0 && (
              <details className="rounded-lg border border-slate-100 p-2 dark:border-slate-800">
                <summary className="cursor-pointer text-slate-600 dark:text-slate-300">
                  Why: what was found in the code ({proposal.findings.length})
                </summary>
                <ul className="mt-2 max-h-64 space-y-1.5 overflow-auto text-xs">
                  {proposal.findings.map((f, i) => (
                    <li key={i}>
                      <div className="font-medium">{f.label}</div>
                      {f.evidence.slice(0, 4).map((e, j) => (
                        <div key={j} className="text-slate-500">
                          <a
                            className={`${link} font-mono`}
                            href={`${browseUrl(hosts, proposal.source, e.file, true, proposal.sha)}${e.line ? `#L${e.line}` : ''}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {e.file}
                            {e.line ? `:${e.line}` : ''}
                          </a>{' '}
                          {e.note}
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            disabled={!plan?.summary.length || busy}
            onClick={apply}
            data-testid="scan-apply"
          >
            Apply
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function PlanLines({ lines }: { lines: string[] }) {
  return (
    <ul className="max-h-56 space-y-0.5 overflow-auto font-mono text-xs">
      {lines.map((l, i) => (
        <li
          key={i}
          className={
            l.startsWith('+')
              ? 'text-emerald-700 dark:text-emerald-400'
              : l.startsWith('-')
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-700 dark:text-amber-400'
          }
        >
          {l}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------
// A small, safe Markdown renderer for READMEs (React elements only, never raw HTML).

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(!?\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\))|(<https?:\/\/[^>]+>)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const key = `${keyBase}-${k++}`;
    if (m[1])
      out.push(
        <code
          key={key}
          className="rounded bg-slate-100 px-1 font-mono text-[0.9em] dark:bg-slate-800"
        >
          {t.slice(1, -1)}
        </code>,
      );
    else if (m[2]) out.push(<strong key={key}>{t.slice(2, -2)}</strong>);
    else if (m[3]) {
      const lm = /^(!?)\[([^\]]*)\]\(([^)\s]+)/.exec(t)!;
      const [, bang, label, href] = lm;
      if (bang)
        out.push(
          label ? (
            <span key={key} className="text-slate-400">
              [{label}]
            </span>
          ) : null,
        );
      else if (/^https?:\/\//.test(href!))
        out.push(
          <a key={key} className={link} href={href} target="_blank" rel="noreferrer">
            {label || href}
          </a>,
        );
      else out.push(<span key={key}>{label}</span>);
    } else if (m[4]) {
      const href = t.slice(1, -1);
      out.push(
        <a key={key} className={link} href={href} target="_blank" rel="noreferrer">
          {href}
        </a>,
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n');
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (para.length)
      blocks.push(<p key={blocks.length}>{inline(para.join(' '), `p${blocks.length}`)}</p>);
    para = [];
    if (list) {
      const items = list.items.map((it, i) => (
        <li key={i}>{inline(it, `l${blocks.length}-${i}`)}</li>
      ));
      blocks.push(
        list.ordered ? (
          <ol key={blocks.length} className="list-decimal space-y-0.5 pl-5">
            {items}
          </ol>
        ) : (
          <ul key={blocks.length} className="list-disc space-y-0.5 pl-5">
            {items}
          </ul>
        ),
      );
      list = null;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const fence = /^\s*(```|~~~)/.exec(l);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++)
        code.push(lines[i]!);
      blocks.push(
        <pre
          key={blocks.length}
          className="overflow-auto rounded-lg bg-slate-50 p-2 font-mono text-xs dark:bg-slate-950"
        >
          {code.join('\n')}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(l);
    if (h) {
      flush();
      const size = ['text-xl', 'text-lg', 'text-base', 'text-sm', 'text-sm', 'text-sm'][
        h[1]!.length - 1
      ];
      blocks.push(
        <div key={blocks.length} className={`${size} mt-2 font-semibold`}>
          {inline(h[2]!, `h${blocks.length}`)}
        </div>,
      );
      continue;
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (li) {
      const ordered = /\d/.test(li[1]!);
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(li[2]!);
      continue;
    }
    if (!l.trim() || /^(-{3,}|\*{3,}|_{3,})$/.test(l.trim()) || /^\s*<\/?\w+[^>]*>\s*$/.test(l)) {
      flush();
      continue;
    }
    if (list && /^\s{2,}\S/.test(l)) {
      list.items[list.items.length - 1] += ` ${l.trim()}`;
      continue;
    }
    if (list) flush();
    para.push(l.trim().replace(/^>\s?/, ''));
  }
  flush();
  return (
    <div className="space-y-2 text-sm text-slate-700 dark:text-slate-200" data-testid="markdown">
      {blocks}
    </div>
  );
}
