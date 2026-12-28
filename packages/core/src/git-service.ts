/**
 * Reading code for the side panel and scanning it into a model proposal. Used by the server
 * (with tokens) and by the browser demo (public GitHub repositories, anonymous).
 */
import { resolveSource, type LandscapeSnapshot } from '@archlens/model';
import {
  GitError,
  gitApi,
  hostFor,
  listRepositories,
  readmeOf,
  type GitApi,
  type GitCommit,
  type GitEntry,
  type GitFile,
  type GitHost,
  type GitPull,
  type RepoInfo,
  type RepoListing,
} from './git';
import {
  inventoryFilesToRead,
  inventoryOf,
  technologyInventory,
  type InventoryLimits,
  type ObjectInventory,
} from './inventory';
import { filesToRead, scanFacts, type ScanLimits } from './scan';
import { proposeFromScan, type ScanProposal } from './scan-propose';

export interface GitHostInfo {
  id: string;
  kind: GitHost['kind'];
  name: string;
  baseUrl: string;
  /** The person has connected an account on this host. */
  connected: boolean;
  /** The person can connect an account (OAuth is configured). */
  canConnect: boolean;
}

/** What the browser calls; the server and the demo implement it. */
export interface GitClient {
  hosts(): Promise<GitHostInfo[]>;
  repo(repo: string): Promise<RepoInfo>;
  list(repo: string, ref: string, path: string): Promise<GitEntry[]>;
  file(repo: string, ref: string, path: string): Promise<GitFile>;
  readme(repo: string, ref: string, path: string): Promise<GitFile | null>;
  commits(repo: string, ref: string, path: string): Promise<GitCommit[]>;
  pulls(repo: string): Promise<GitPull[]>;
  /** Repositories on a host to add to the model (see listRepositories). */
  repositories(hostId: string, query: string): Promise<RepoListing[]>;
  /** Read the code bound to a system or app and propose the model from it. */
  scan(landscapeId: string, objectId: string): Promise<ScanProposal>;
  /** Pushes to bound code since someone last looked (from webhooks); empty without a server. */
  activity(landscapeId: string): Promise<CodeActivity>;
  dismissActivity(landscapeId: string, objectId: string): Promise<void>;
}

/** Per object: the latest push that touched its code. */
export type CodeActivity = Record<string, CodePush>;
export interface CodePush {
  sha: string;
  message: string;
  author: string;
  at: string;
  /** Files changed under the object's folder. */
  files: number;
  /** A manifest, Dockerfile, compose file or workflow changed: a rescan may find something. */
  structural: boolean;
  url: string;
}

export interface GitServiceOptions {
  hosts: readonly GitHost[];
  /** The access token to use on a host for this request (absent: anonymous). */
  token(host: GitHost): string | undefined;
  fetch?: typeof fetch;
  limits?: Partial<ScanLimits>;
  /** Short-lived cache shared by requests (keyed with the token, so never across people). */
  cache?: TtlCache;
  /**
   * Cache for file contents, which never change for a given commit: kept longer, so scanning again (after a scan
   * that ran out of time) carries on rather than starting over. Defaults to `cache`.
   */
  fileCache?: TtlCache;
  /**
   * How long a scan may read files before it answers with what it has (default 30 s): under the 60 s most reverse
   * proxies wait, so a slow Git host makes a partial scan rather than a 504.
   */
  scanBudgetMs?: number;
}

/** A tiny in-memory cache with a time-to-live per entry. */
export class TtlCache {
  private entries = new Map<string, { at: number; value: Promise<unknown> }>();
  constructor(
    private ttlMs = 60_000,
    private max = 500,
  ) {}
  get<T>(key: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.value as Promise<T>;
    if (this.entries.size >= this.max) {
      for (const [k, v] of this.entries) if (now - v.at >= this.ttlMs) this.entries.delete(k);
      if (this.entries.size >= this.max) this.entries.delete(this.entries.keys().next().value!);
    }
    const value = load();
    this.entries.set(key, { at: now, value });
    value.catch(() => this.entries.delete(key));
    return value;
  }
}

export interface GitService {
  api(repo: string): {
    api: GitApi;
    host: GitHost;
    owner: string;
    name: string;
    ref: string;
    path: string;
  };
  repo(repo: string): Promise<RepoInfo>;
  list(repo: string, ref: string, path: string): Promise<GitEntry[]>;
  file(repo: string, ref: string, path: string): Promise<GitFile>;
  readme(repo: string, ref: string, path: string): Promise<GitFile | null>;
  commits(repo: string, ref: string, path: string): Promise<GitCommit[]>;
  pulls(repo: string): Promise<GitPull[]>;
  repositories(hostId: string, query: string): Promise<RepoListing[]>;
  scan(snapshot: LandscapeSnapshot, objectId: string): Promise<ScanProposal>;
  /**
   * What each app and store runs: packages from lockfiles and manifests, images from
   * Dockerfiles, compose and Kubernetes files, plus versioned technology tags in the model.
   */
  inventory(
    snapshot: LandscapeSnapshot,
    limits?: Partial<InventoryLimits>,
  ): Promise<{ inventories: ObjectInventory[]; notes: string[] }>;
}

async function pool<T, R>(
  items: T[],
  n: number,
  fn: (t: T) => Promise<R>,
  stop: () => boolean = () => false,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length && !stop()) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export function createGitService(opts: GitServiceOptions): GitService {
  const cache = opts.cache ?? new TtlCache();
  const fileCache = opts.fileCache ?? cache;
  const resolve = (repo: string) => {
    const found = hostFor(opts.hosts, repo);
    if (!found)
      throw new GitError(
        `archlens is not set up to read code from ${repo || 'this repository'}. Supported: ${opts.hosts.map((h) => h.baseUrl).join(', ') || 'none'}.`,
        400,
      );
    const token = opts.token(found.host);
    return {
      api: gitApi(found.host, found.ref, token, opts.fetch),
      host: found.host,
      owner: found.ref.owner,
      name: found.ref.name,
      ref: found.ref.ref,
      path: found.ref.path,
      key: `${token ? `t:${token}` : 'anon'}|${found.host.id}|${found.ref.owner}/${found.ref.name}`,
    };
  };
  const cached = <T>(repo: string, what: string, load: (api: GitApi) => Promise<T>) => {
    const r = resolve(repo);
    return cache.get(`${r.key}|${what}`, () => load(r.api));
  };
  const clean = (p: string) => p.replace(/^\/+|\/+$/g, '');

  const service: GitService = {
    api: (repo) => resolve(repo),
    repo: (repo) => cached(repo, 'repo', (api) => api.repo()),
    list: (repo, ref, path) =>
      cached(repo, `list|${ref}|${clean(path)}`, (api) => api.list(ref, clean(path))),
    file: (repo, ref, path) =>
      cached(repo, `file|${ref}|${clean(path)}`, (api) => api.file(ref, clean(path))),
    readme: (repo, ref, path) =>
      cached(repo, `readme|${ref}|${clean(path)}`, (api) => readmeOf(api, ref, clean(path))),
    repositories: (hostId, query) => {
      const host = opts.hosts.find((h) => h.id === hostId);
      if (!host) throw new GitError(`No Git host ${hostId} is set up`, 404);
      const token = opts.token(host);
      return cache.get(`${token ? `t:${token}` : 'anon'}|${host.id}|repos|${query}`, () =>
        listRepositories(host, token, query, opts.fetch),
      );
    },
    commits: (repo, ref, path) =>
      cached(repo, `commits|${ref}|${clean(path)}`, (api) => api.commits(ref, clean(path), 10)),
    pulls: (repo) => cached(repo, 'pulls', (api) => api.pulls(10)),
    async scan(snapshot, objectId) {
      const src = resolveSource(snapshot, objectId);
      if (!src) throw new GitError('This object is not linked to a repository yet', 400);
      const o = snapshot.objects.find((x) => x.id === objectId)!;
      if (o.type !== 'system' && o.type !== 'app' && o.type !== 'store')
        throw new GitError('Scan a system or an app: they are what code maps into', 400);
      const r = resolve(src.repo);
      const ref = src.ref || (await service.repo(src.repo)).defaultBranch;
      const tree = await cache.get(`${r.key}|tree|${ref}`, () => r.api.tree(ref));
      const components = o.type !== 'system';
      const wanted = filesToRead(tree.files, src.path, { components, limits: opts.limits });
      const texts = new Map<string, string>();
      const until = Date.now() + (opts.scanBudgetMs ?? 30_000);
      let tried = 0;
      await pool(
        wanted,
        8,
        async (p) => {
          tried++;
          try {
            const f = await fileCache.get(`${r.key}|file|${tree.sha}|${p}`, () =>
              r.api.file(tree.sha, p),
            );
            if (f.text !== null) texts.set(p, f.text);
          } catch (e) {
            if (e instanceof GitError && e.status === 429) throw e;
            // One unreadable file does not stop the scan.
          }
        },
        () => Date.now() > until,
      );
      const facts = scanFacts({
        root: src.path,
        paths: tree.files.map((f) => f.path),
        read: (p) => texts.get(p),
        repoName: r.name,
        components,
      });
      if (tree.truncated)
        facts.notes.push('The repository is very large: only part of it was listed.');
      if (tried < wanted.length)
        facts.notes.push(
          `${r.host.name} is slow: ${tried} of ${wanted.length} files were read in time. Scan again to read the rest (what was read is kept for 15 minutes).`,
        );
      if (
        !tree.files.some((f) => f.path === src.path || f.path.startsWith(`${src.path}/`)) &&
        src.path
      )
        facts.notes.push(`There is no folder ${src.path} at ${ref}.`);
      return proposeFromScan(
        snapshot,
        objectId,
        facts,
        { repo: src.repo, ref: src.ref, path: src.path },
        tree.sha,
      );
    },
    async inventory(snapshot, limits) {
      const notes: string[] = [];
      const inventories = technologyInventory(snapshot);
      // Each linked folder once: an app that only inherits its system's link is covered by it.
      const bySource = new Map<
        string,
        { objectIds: string[]; repo: string; ref: string; path: string }
      >();
      for (const o of snapshot.objects) {
        if (o.external || (o.type !== 'app' && o.type !== 'store' && o.type !== 'system')) continue;
        const src = resolveSource(snapshot, o.id);
        if (!src || src.from === 'inherited') continue;
        const key = `${src.repo}|${src.ref}|${src.path}`;
        const entry = bySource.get(key) ?? {
          objectIds: [],
          repo: src.repo,
          ref: src.ref,
          path: src.path,
        };
        entry.objectIds.push(o.id);
        bySource.set(key, entry);
      }
      for (const src of bySource.values()) {
        const objects = src.objectIds.map((id) => snapshot.objects.find((x) => x.id === id)!);
        try {
          const r = resolve(src.repo);
          const ref = src.ref || (await service.repo(src.repo)).defaultBranch;
          const tree = await cache.get(`${r.key}|tree|${ref}`, () => r.api.tree(ref));
          const wanted = inventoryFilesToRead(
            tree.files.map((f) => f.path),
            src.path,
            limits,
          );
          const texts = new Map<string, string>();
          await pool(wanted, 8, async (p) => {
            try {
              const f = await fileCache.get(`${r.key}|file|${tree.sha}|${p}`, () =>
                r.api.file(tree.sha, p),
              );
              if (f.text !== null) texts.set(p, f.text);
            } catch (e) {
              if (e instanceof GitError && e.status === 429) throw e;
            }
          });
          const items = inventoryOf(texts);
          if (tree.truncated) notes.push(`${src.repo}: very large, only part of it was listed.`);
          // A shared folder (a pipeline building several apps): every one of them runs it.
          for (const o of objects) inventories.push({ object: o, repo: src.repo, items });
        } catch (e) {
          if (e instanceof GitError && e.status === 429) throw e;
          notes.push(
            `${objects.map((o) => o.name).join(', ')}: could not read ${src.repo} (${(e as Error).message})`,
          );
        }
      }
      return { inventories, notes };
    },
  };
  return service;
}
