import { Fragment, useEffect, useMemo, useState } from 'react';
import type { GitEntry, GitFile, RepoInfo } from '@archlens/core';
import {
  childDiagramOf,
  diagramPath,
  diagramTitle,
  indexById,
  resolveSource,
  type Diagram,
  type LandscapeSnapshot,
  type ModelObject,
} from '@archlens/model';
import {
  HeaderActions,
  HeaderBar,
  HeaderDivider,
  Logo,
  ThemeToggle,
  ViewTabs,
} from '../components/Header';
import {
  browseUrl,
  Commits,
  GitProblem,
  hostOf,
  Markdown,
  Pulls,
  Readme,
  shortRepo,
  useHosts,
  useLoad,
} from '../components/CodePanel';
import { Button, Spinner } from '../components/ui';
import { client, useStore } from '../store';
import { diagramPathFor, navigate } from '../lib/router';
import { outline, type CodeSymbol } from '../lib/outline';
import { highlightLines, languageOf, TOKEN_CLASS } from '../lib/highlight';

const link = 'text-brand-600 hover:underline';

/** The diagram an object is drawn in: its parent's zoom-in diagram, or the context diagram. */
export function diagramOfObject(snapshot: LandscapeSnapshot, o: ModelObject): Diagram | undefined {
  if (o.parentId) return childDiagramOf(o.parentId, snapshot.diagrams);
  return snapshot.diagrams.find((d) => d.level === 'context');
}

/**
 * C4 level 4, Code: what is inside a component (or any box linked to code), reached by zooming
 * into the box like every other level. The folder's files, the open file with an outline of its
 * classes and functions, the README and the recent commits.
 */
export function CodePage({ landscapeId, objectId }: { landscapeId: string; objectId: string }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const index = useMemo(() => indexById(snapshot.objects), [snapshot.objects]);
  const object = index.get(objectId);
  const parentDiagram = object ? diagramOfObject(snapshot, object) : undefined;
  const trail = parentDiagram ? diagramPath(parentDiagram, snapshot) : [];
  const source = useMemo(
    () => (object ? resolveSource(snapshot, object.id, index) : null),
    [snapshot, object, index],
  );

  const back = () => {
    if (!parentDiagram) return navigate(`/l/${landscapeId}`);
    useStore.setState({ selection: { kind: 'object', id: objectId } });
    navigate(diagramPathFor(landscapeId, parentDiagram.id));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, [contenteditable="true"]')) return;
      if (
        e.key === 'Backspace' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parentDiagram?.id, objectId]);

  return (
    <>
      <HeaderBar>
        <Logo inLandscape />
        <HeaderDivider />
        <ViewTabs active="diagrams" />
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 items-center gap-1 text-sm"
          data-testid="breadcrumbs"
        >
          {trail.map((d) => (
            <span key={d.id} className="flex min-w-0 items-center gap-1">
              <span className="text-slate-300 dark:text-slate-600">›</span>
              <button
                type="button"
                className="truncate text-slate-600 hover:text-brand-600 hover:underline dark:text-slate-300"
                onClick={() => navigate(diagramPathFor(landscapeId, d.id))}
              >
                {d.level === 'context' ? 'Context' : diagramTitle(d, index)}
              </button>
            </span>
          ))}
          <span className="flex min-w-0 items-center gap-1">
            <span className="text-slate-300 dark:text-slate-600">›</span>
            <span
              className="truncate font-semibold text-slate-900 dark:text-white"
              aria-current="page"
            >
              {object?.name ?? 'Unknown'}
              <span className="ml-1.5 hidden rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-500 sm:inline dark:bg-slate-800">
                code
              </span>
            </span>
          </span>
        </nav>
        <HeaderActions>
          <Button variant="ghost" onClick={back} title="Back to the diagram (Backspace)">
            ↑ Up to {parentDiagram ? diagramTitle(parentDiagram, index) : 'the landscape'}
          </Button>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      {!object ? (
        <Empty>This object no longer exists.</Empty>
      ) : !source ? (
        <Empty>
          <p>
            <b>{object.name}</b> isn&apos;t linked to code yet.
          </p>
          <p className="text-slate-500">
            Select it in the diagram and use <i>Link to code…</i> in its panel, or link the app
            around it to a repository and scan it.
          </p>
          <Button onClick={back}>Back to the diagram</Button>
        </Empty>
      ) : (
        <CodeLevel object={object} source={source} />
      )}
    </>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md space-y-3 text-center text-sm" data-testid="code-empty">
        {children}
      </div>
    </div>
  );
}

function CodeLevel({
  object,
  source,
}: {
  object: ModelObject;
  source: NonNullable<ReturnType<typeof resolveSource>>;
}) {
  const hosts = useHosts();
  const snapshot = useStore((s) => s.snapshot)!;
  const info = useLoad<RepoInfo>(() => client().git.repo(source.repo), [source.repo]);
  const ref = source.ref || info.data?.defaultBranch || '';
  const [dir, setDir] = useState(source.path);
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    setDir(source.path);
    setFile(null);
  }, [source.repo, source.path]);
  const host = hostOf(hosts, source.repo);
  const inheritedFrom =
    source.from === 'inherited' && source.objectId
      ? snapshot.objects.find((o) => o.id === source.objectId)?.name
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row" data-testid="code-level">
      <aside className="shrink-0 space-y-4 overflow-auto border-b border-slate-200 bg-white p-4 md:w-80 md:border-b-0 md:border-r dark:border-slate-800 dark:bg-slate-900">
        <div className="space-y-1">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-400">
            {object.type} · code
          </div>
          <h1 className="text-lg font-semibold">{object.name}</h1>
          {object.description && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{object.description}</p>
          )}
          <a
            className={`${link} block break-all text-sm font-medium`}
            href={browseUrl(hosts, source, source.path, false, ref)}
            target="_blank"
            rel="noreferrer"
          >
            {shortRepo(source.repo)}
            {source.path && ` / ${source.path}`} ↗
          </a>
          <div className="text-xs text-slate-500">
            {ref && <>branch {ref}</>}
            {info.data?.private && <> · private</>}
            {host?.connected && (
              <>
                {' '}
                · read with your {host.name} account ·{' '}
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
              </>
            )}
          </div>
          {inheritedFrom && (
            <p className="text-xs text-slate-500">
              Shown from {inheritedFrom}&apos;s folder: this {object.type} has no folder of its own.
            </p>
          )}
          {source.from === 'pipeline' && (
            <p className="text-xs text-slate-500">
              Suggested by the pipeline {source.pipelineName}; confirm it in the side panel.
            </p>
          )}
        </div>
        {info.error ? (
          <GitProblem error={info.error} hosts={hosts} repo={source.repo} />
        ) : info.loading ? (
          <Spinner />
        ) : (
          <>
            <section className="space-y-1">
              <h2 className="text-xs font-medium uppercase tracking-wide text-slate-400">Files</h2>
              <Tree
                repo={source.repo}
                root={source.path}
                gitRef={ref}
                dir={dir}
                file={file}
                hosts={hosts}
                onDir={setDir}
                onFile={setFile}
              />
            </section>
            <section className="space-y-2">
              <h2 className="text-xs font-medium uppercase tracking-wide text-slate-400">
                Recent commits
              </h2>
              <Commits source={source} gitRef={ref} hosts={hosts} />
            </section>
            <section className="space-y-2">
              <h2 className="text-xs font-medium uppercase tracking-wide text-slate-400">
                Open pull requests
              </h2>
              <Pulls source={source} hosts={hosts} />
            </section>
          </>
        )}
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-auto bg-slate-50 p-4 dark:bg-slate-950">
        {info.data &&
          (file ? (
            <SourceFile
              key={file}
              source={source}
              gitRef={ref}
              path={file}
              hosts={hosts}
              onClose={() => setFile(null)}
            />
          ) : (
            <div className="mx-auto max-w-3xl rounded-xl bg-white p-5 shadow-sm dark:bg-slate-900">
              <Readme source={source} gitRef={ref} hosts={hosts} />
            </div>
          ))}
      </main>
    </div>
  );
}

function Tree({
  repo,
  root,
  gitRef,
  dir,
  file,
  hosts,
  onDir,
  onFile,
}: {
  repo: string;
  root: string;
  gitRef: string;
  dir: string;
  file: string | null;
  hosts: ReturnType<typeof useHosts>;
  onDir: (d: string) => void;
  onFile: (f: string | null) => void;
}) {
  const listing = useLoad<GitEntry[]>(
    () => client().git.list(repo, gitRef, dir),
    [repo, gitRef, dir],
  );
  // Breadcrumbs inside the component's folder (and up to the repository root, for context).
  const crumbs = dir ? dir.split('/') : [];
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1 text-xs" aria-label="Folder">
        <button type="button" className={link} onClick={() => onDir('')}>
          {shortRepo(repo)}
        </button>
        {crumbs.map((c, i) => {
          const p = crumbs.slice(0, i + 1).join('/');
          return (
            <Fragment key={p}>
              <span className="text-slate-400">/</span>
              <button
                type="button"
                className={`${link} ${p === root ? 'font-semibold' : ''}`}
                onClick={() => onDir(p)}
              >
                {c}
              </button>
            </Fragment>
          );
        })}
      </div>
      {listing.loading ? (
        <Spinner />
      ) : listing.error ? (
        <GitProblem error={listing.error} hosts={hosts} repo={repo} />
      ) : (
        <ul className="text-sm" data-testid="code-files">
          {dir && (
            <li>
              <button
                type="button"
                className="w-full rounded px-2 py-1 text-left text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                onClick={() => onDir(dir.split('/').slice(0, -1).join('/'))}
              >
                ..
              </button>
            </li>
          )}
          {listing.data?.map((e) => (
            <li key={e.path}>
              <button
                type="button"
                aria-current={e.path === file ? 'true' : undefined}
                className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800 ${e.path === file ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-950 dark:text-brand-300' : ''}`}
                onClick={() => (e.type === 'dir' ? onDir(e.path) : onFile(e.path))}
              >
                <span className="w-3 text-center text-slate-400">
                  {e.type === 'dir' ? '▸' : '·'}
                </span>
                <span className={`truncate ${e.type === 'dir' ? 'font-medium' : ''}`}>
                  {e.name}
                </span>
              </button>
            </li>
          ))}
          {listing.data?.length === 0 && <li className="px-2 text-slate-500">Empty folder.</li>}
        </ul>
      )}
    </div>
  );
}

const KIND_ICON: Record<CodeSymbol['kind'], string> = {
  class: 'C',
  interface: 'I',
  type: 'T',
  function: 'ƒ',
  method: 'm',
  route: '→',
};

function SourceFile({
  source,
  gitRef,
  path,
  hosts,
  onClose,
}: {
  source: NonNullable<ReturnType<typeof resolveSource>>;
  gitRef: string;
  path: string;
  hosts: ReturnType<typeof useHosts>;
  onClose: () => void;
}) {
  const f = useLoad<GitFile>(
    () => client().git.file(source.repo, gitRef, path),
    [source.repo, gitRef, path],
  );
  const [line, setLine] = useState<number | null>(null);
  const text = f.data?.text ?? null;
  const lines = useMemo(() => {
    const l = text?.split('\n') ?? [];
    if (l.length > 1 && l.at(-1) === '') l.pop();
    return l;
  }, [text]);
  const symbols = useMemo(() => (text ? outline(path, text) : []), [path, text]);
  // Very large files stay plain: colouring them would slow the page down.
  const tokens = useMemo(
    () => (lines.length <= 5000 ? highlightLines(languageOf(path), lines) : null),
    [path, lines],
  );
  const jump = (n: number) => {
    setLine(n);
    document.getElementById(`L${n}`)?.scrollIntoView({ block: 'center' });
  };
  return (
    <div className="flex min-w-0 gap-4">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-3 text-sm">
          <button type="button" className={link} onClick={onClose}>
            ← Overview
          </button>
          <span className="min-w-0 truncate font-mono text-xs" data-testid="code-file-path">
            {path}
          </span>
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
        ) : text === null ? (
          <p className="text-sm text-slate-500">This file is binary or too large to show here.</p>
        ) : path.toLowerCase().endsWith('.md') ? (
          <div className="rounded-xl bg-white p-5 shadow-sm dark:bg-slate-900">
            <Markdown text={text} />
          </div>
        ) : (
          <pre
            className="overflow-auto rounded-xl bg-white py-2 text-xs leading-5 shadow-sm dark:bg-slate-900"
            data-testid="code-file"
          >
            <code>
              {lines.map((l, i) => (
                <div
                  key={i}
                  id={`L${i + 1}`}
                  className={`flex ${line === i + 1 ? 'bg-amber-100 dark:bg-amber-900/40' : ''}`}
                >
                  <span className="w-12 shrink-0 select-none pr-3 text-right text-slate-400">
                    {i + 1}
                  </span>
                  <span className="whitespace-pre pr-3">
                    {tokens
                      ? tokens[i]!.map((t, j) =>
                          t.kind === 'plain' ? (
                            t.text
                          ) : (
                            <span key={j} className={TOKEN_CLASS[t.kind]}>
                              {t.text}
                            </span>
                          ),
                        )
                      : l}
                  </span>
                </div>
              ))}
            </code>
          </pre>
        )}
      </div>
      {symbols.length > 0 && (
        <nav
          className="sticky top-0 hidden max-h-[calc(100vh-8rem)] w-56 shrink-0 self-start overflow-auto lg:block"
          aria-label="Outline"
          data-testid="code-outline"
        >
          <h2 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-400">
            Outline
          </h2>
          <ul className="space-y-0.5 text-sm">
            {symbols.map((s) => (
              <li key={`${s.line}:${s.name}`}>
                <button
                  type="button"
                  className={`flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800 ${s.nested ? 'pl-5' : ''}`}
                  onClick={() => jump(s.line)}
                  title={`${s.kind} · line ${s.line}`}
                >
                  <span className="w-4 shrink-0 text-center font-mono text-[10px] text-slate-400">
                    {KIND_ICON[s.kind]}
                  </span>
                  <span className="truncate font-mono text-xs">{s.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
