/**
 * Reading code from GitHub and Gitea/Forgejo. One small interface, two adapters, plain `fetch`,
 * so the same code runs on the server (with tokens) and in the browser demo (public repositories).
 */
import { parseRepoUrl, type GitProviderKind, type RepoRef } from '@archlens/model';

/** A Git host archlens may talk to. Requests only ever go to configured hosts (no SSRF). */
export interface GitHost {
  /** Stable id used in URLs and cookies: `github`, `gitea`. */
  id: string;
  kind: Exclude<GitProviderKind, 'gitlab'>;
  /** Web address, e.g. https://github.com or https://git.example.com (no trailing slash). */
  baseUrl: string;
  /** API root, e.g. https://api.github.com or https://git.example.com/api/v1. */
  apiUrl: string;
  /** Shown in the UI. */
  name: string;
}

export const GITHUB_COM: GitHost = {
  id: 'github',
  kind: 'github',
  baseUrl: 'https://github.com',
  apiUrl: 'https://api.github.com',
  name: 'GitHub',
};

export function giteaHost(baseUrl: string, id = 'gitea', name = 'Gitea'): GitHost {
  const base = baseUrl.replace(/\/+$/, '');
  return { id, kind: 'gitea', baseUrl: base, apiUrl: `${base}/api/v1`, name };
}

/** The configured host serving a repository URL, if any. */
export function hostFor(
  hosts: readonly GitHost[],
  repo: string,
): { host: GitHost; ref: RepoRef } | null {
  const ref = parseRepoUrl(repo);
  if (!ref) return null;
  const host = hosts.find((h) => h.baseUrl.toLowerCase() === ref.baseUrl.toLowerCase());
  return host ? { host, ref } : null;
}

export interface RepoInfo {
  defaultBranch: string;
  private: boolean;
  description: string;
  webUrl: string;
}

export interface GitEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
}

export interface GitFile {
  path: string;
  size: number;
  /** null for binary files and files over the size limit. */
  text: string | null;
  sha: string;
}

export interface GitCommit {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

export interface GitPull {
  number: number;
  title: string;
  author: string;
  updatedAt: string;
  url: string;
}

/** A file in the recursive listing of a repository (for the scanner). */
export interface GitTreeEntry {
  path: string;
  size: number;
}

/** A request to a Git host failed. `status` is the host's HTTP status (0: network). */
export class GitError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The repository may be private: connecting an account (or a token) would help. */
    readonly needsAuth = false,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

export const MAX_FILE_BYTES = 512 * 1024;

export interface GitApi {
  repo(): Promise<RepoInfo>;
  /** One folder (not recursive). */
  list(ref: string, path: string): Promise<GitEntry[]>;
  file(ref: string, path: string): Promise<GitFile>;
  commits(ref: string, path: string, limit?: number): Promise<GitCommit[]>;
  pulls(limit?: number): Promise<GitPull[]>;
  /** Every file in the repository at a ref (blobs only), and whether the host cut the list short. */
  tree(ref: string): Promise<{ sha: string; files: GitTreeEntry[]; truncated: boolean }>;
}

/** A repository path for a URL. `.` and `..` are refused: fetch would resolve them and the
 * request could reach other API endpoints with the caller's token. */
const enc = (p: string) => {
  const parts = p.split('/').filter(Boolean);
  if (parts.some((s) => s === '.' || s === '..' || s.includes('\\')))
    throw new GitError('Invalid path', 400);
  return parts.map(encodeURIComponent).join('/');
};

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** UTF-8 text, or null when the bytes look binary. */
export function bytesToText(bytes: Uint8Array): string | null {
  const head = bytes.subarray(0, 8000);
  if (head.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const firstLine = (s: string) => (s.split('\n')[0] ?? '').slice(0, 200);

/**
 * An API client for one repository on one host. `token` is the person's or the instance's
 * access token (absent: anonymous, public repositories only).
 */
export function gitApi(
  host: GitHost,
  repo: Pick<RepoRef, 'owner' | 'name'>,
  token?: string,
  fetchFn: typeof fetch = fetch,
): GitApi {
  if (!repo.owner || !repo.name || [repo.owner, repo.name].some((x) => /^\.{1,2}$|[/\\]/.test(x)))
    throw new GitError('Invalid repository', 400);
  const root = `${host.apiUrl}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (host.kind === 'github') {
    headers.Accept = 'application/vnd.github+json';
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }
  if (token) headers.Authorization = host.kind === 'gitea' ? `token ${token}` : `Bearer ${token}`;

  const get = async <T>(url: string): Promise<T> => {
    let res: Response;
    try {
      // A request that hangs fails on its own instead of holding the page (or a scan) until the proxy gives up.
      res = await fetchFn(url, { headers, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new GitError(
        (e as Error).name === 'TimeoutError'
          ? `${host.name} did not answer within 60 seconds`
          : `Could not reach ${host.name}: ${(e as Error).message}`,
        0,
      );
    }
    if (!res.ok) {
      const status = res.status;
      const limited = status === 403 && res.headers.get('x-ratelimit-remaining') === '0';
      if (limited)
        throw new GitError(
          `${host.name} rate limit reached${token ? '' : ' (anonymous requests: connect an account)'}`,
          429,
          !token,
        );
      // Private repositories answer 404 to people without access.
      const needsAuth = status === 401 || status === 403 || (status === 404 && !token);
      throw new GitError(
        status === 404
          ? needsAuth
            ? `Not found on ${host.name}. If the repository is private, connect your ${host.name} account.`
            : `Not found on ${host.name}`
          : `${host.name} answered ${status}`,
        status,
        needsAuth,
      );
    }
    return (await res.json()) as T;
  };
  const q = (params: Record<string, string | number | undefined>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== '') sp.set(k, String(v));
    const s = sp.toString();
    return s ? `?${s}` : '';
  };

  type Content = {
    name: string;
    path: string;
    type: string;
    size: number;
    sha: string;
    content?: string;
    encoding?: string;
  };
  const contents = (ref: string, path: string) =>
    get<Content | Content[]>(`${root}/contents/${enc(path)}${q({ ref })}`);

  type CommitJson = {
    sha: string;
    html_url: string;
    commit: { message: string; author?: { name?: string; date?: string } };
    author?: { login?: string } | null;
  };
  const toCommit = (c: CommitJson): GitCommit => ({
    sha: c.sha,
    message: firstLine(c.commit.message),
    author: c.commit.author?.name ?? c.author?.login ?? '',
    date: c.commit.author?.date ?? '',
    url: c.html_url,
  });

  return {
    async repo() {
      const r = await get<{
        default_branch: string;
        private: boolean;
        description: string | null;
        html_url: string;
      }>(root);
      return {
        defaultBranch: r.default_branch,
        private: r.private,
        description: r.description ?? '',
        webUrl: r.html_url,
      };
    },
    async list(ref, path) {
      const r = await contents(ref, path);
      if (!Array.isArray(r)) throw new GitError(`${path} is a file, not a folder`, 400);
      return r
        .map((e) => ({
          name: e.name,
          path: e.path,
          type: e.type === 'dir' ? ('dir' as const) : ('file' as const),
          size: e.size ?? 0,
        }))
        .sort((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1,
        );
    },
    async file(ref, path) {
      const r = await contents(ref, path);
      if (Array.isArray(r)) throw new GitError(`${path} is a folder`, 400);
      if (r.size > MAX_FILE_BYTES || !r.content)
        return { path: r.path, size: r.size, text: null, sha: r.sha };
      return { path: r.path, size: r.size, text: bytesToText(decodeBase64(r.content)), sha: r.sha };
    },
    async commits(ref, path, limit = 10) {
      const params =
        host.kind === 'gitea'
          ? { sha: ref, path, limit, stat: 'false', verification: 'false', files: 'false' }
          : { sha: ref, path, per_page: limit };
      return (await get<CommitJson[]>(`${root}/commits${q(params)}`)).map(toCommit);
    },
    async pulls(limit = 10) {
      const params =
        host.kind === 'gitea' ? { state: 'open', limit } : { state: 'open', per_page: limit };
      const r = await get<
        {
          number: number;
          title: string;
          html_url: string;
          updated_at: string;
          user?: { login?: string };
        }[]
      >(`${root}/pulls${q(params)}`);
      return r.map((p) => ({
        number: p.number,
        title: p.title,
        author: p.user?.login ?? '',
        updatedAt: p.updated_at,
        url: p.html_url,
      }));
    },
    async tree(ref) {
      // Resolve the ref to a commit first: both hosts list trees by SHA reliably.
      const params = host.kind === 'gitea' ? { sha: ref, limit: 1 } : { sha: ref, per_page: 1 };
      const [head] = await get<CommitJson[]>(`${root}/commits${q(params)}`);
      if (!head) throw new GitError('The repository has no commits', 404);
      type TreeJson = {
        sha: string;
        truncated: boolean;
        tree: { path: string; type: string; size?: number }[];
        page?: number;
        total_count?: number;
      };
      const files: GitTreeEntry[] = [];
      let truncated = false;
      if (host.kind === 'gitea') {
        // Gitea pages recursive trees.
        for (let page = 1; page <= 20; page++) {
          const t = await get<TreeJson>(
            `${root}/git/trees/${head.sha}${q({ recursive: 'true', per_page: 1000, page })}`,
          );
          for (const e of t.tree)
            if (e.type === 'blob') files.push({ path: e.path, size: e.size ?? 0 });
          if (!t.truncated) break;
          if (page === 20) truncated = true;
        }
      } else {
        const t = await get<TreeJson>(`${root}/git/trees/${head.sha}${q({ recursive: '1' })}`);
        for (const e of t.tree)
          if (e.type === 'blob') files.push({ path: e.path, size: e.size ?? 0 });
        truncated = t.truncated;
      }
      return { sha: head.sha, files, truncated };
    },
  };
}

/** The README in a folder, if there is one (first match, case-insensitive). */
export async function readmeOf(api: GitApi, ref: string, path: string): Promise<GitFile | null> {
  const entries = await api.list(ref, path);
  const readme =
    entries.find((e) => e.type === 'file' && /^readme\.(md|markdown)$/i.test(e.name)) ??
    entries.find((e) => e.type === 'file' && /^readme(\.\w+)?$/i.test(e.name));
  return readme ? api.file(ref, readme.path) : null;
}

/** A repository someone can pick to add to the model. */
export interface RepoListing {
  /** owner/name */
  fullName: string;
  webUrl: string;
  description: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
}

/**
 * The repositories on a host the token can see (most recently changed first), filtered by `query`.
 * Gitea: its repository search, which includes private repositories the token may read. GitHub: the token's own
 * repositories; anonymously, a search for `query` (nothing without one).
 */
export async function listRepositories(
  host: GitHost,
  token: string | undefined,
  query = '',
  fetchFn: typeof fetch = fetch,
  page = 1,
): Promise<RepoPage> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (host.kind === 'github') {
    headers.Accept = 'application/vnd.github+json';
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }
  if (token) headers.Authorization = host.kind === 'gitea' ? `token ${token}` : `Bearer ${token}`;
  const q = query.trim().slice(0, 100);
  let url: string;
  if (host.kind === 'gitea')
    url = `${host.apiUrl}/repos/search?${new URLSearchParams({ q, limit: String(PAGE.gitea), page: String(page), sort: 'updated', order: 'desc' })}`;
  else if (token)
    url = `${host.apiUrl}/user/repos?per_page=${PAGE.github}&page=${page}&sort=updated`;
  else if (q)
    url = `${host.apiUrl}/search/repositories?${new URLSearchParams({ q, per_page: String(PAGE.search), page: String(page) })}`;
  else return { repositories: [], more: false };
  const size = host.kind === 'gitea' ? PAGE.gitea : token ? PAGE.github : PAGE.search;
  let res: Response;
  try {
    res = await fetchFn(url, { headers, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new GitError(`Could not reach ${host.name}: ${(e as Error).message}`, 0);
  }
  if (!res.ok)
    throw new GitError(
      res.status === 401 || res.status === 403
        ? `${host.name} refused the repository list: check the token or connect your account`
        : `${host.name} answered ${res.status}`,
      res.status,
      res.status === 401 || res.status === 403,
    );
  let body = (await res.json()) as unknown;
  // Anonymous GitHub search matches names: a query that is an account name also lists that account's repositories.
  if (host.kind === 'github' && !token && page === 1 && /^[\w-]{1,39}$/.test(q)) {
    const own = await fetchFn(
      `${host.apiUrl}/users/${encodeURIComponent(q)}/repos?per_page=100&sort=updated`,
      {
        headers,
      },
    ).catch(() => null);
    if (own?.ok) {
      const items = ((body as { items?: unknown[] }).items ?? []) as { full_name?: string }[];
      const mine = (await own.json()) as { full_name?: string }[];
      body = [...mine, ...items.filter((i) => !mine.some((m) => m.full_name === i.full_name))];
    }
  }
  const raw = (
    Array.isArray(body)
      ? body
      : ((body as { data?: unknown[]; items?: unknown[] }).data ??
        (body as { items?: unknown[] }).items ??
        [])
  ) as {
    full_name?: string;
    html_url?: string;
    description?: string | null;
    private?: boolean;
    default_branch?: string;
    updated_at?: string;
    archived?: boolean;
  }[];
  const needle = q.toLowerCase();
  // A full page means there may be more (Gitea caps its page size at its MAX_RESPONSE_ITEMS, 50 by default).
  const more = raw.length >= size || (host.kind === 'gitea' && raw.length >= 50);
  const repositories = raw
    .filter((r) => r.full_name && r.html_url && !r.archived)
    .filter(
      (r) =>
        !needle ||
        host.kind !== 'github' ||
        !token ||
        `${r.full_name} ${r.description ?? ''}`.toLowerCase().includes(needle),
    )
    .map((r) => ({
      fullName: r.full_name!,
      webUrl: r.html_url!.replace(/\/+$/, ''),
      description: r.description ?? '',
      private: !!r.private,
      defaultBranch: r.default_branch ?? '',
      updatedAt: r.updated_at ?? '',
    }));
  return { repositories, more };
}

/** Page sizes when listing repositories. */
const PAGE = { gitea: 50, github: 100, search: 30 };

/** One page of a host's repositories, and whether a next page may hold more. */
export interface RepoPage {
  repositories: RepoListing[];
  more: boolean;
}

/**
 * Make sure a repository sends its pushes to `hookUrl`, signed with `secret`: creates the webhook, or updates the one
 * already pointing there (so a changed secret takes effect). Needs a token allowed to manage the repository's
 * webhooks (admin rights on it).
 */
export async function ensurePushWebhook(
  host: GitHost,
  token: string,
  ref: { owner: string; name: string },
  hookUrl: string,
  secret: string,
  fetchFn: typeof fetch = fetch,
): Promise<'created' | 'updated'> {
  const headers: Record<string, string> = {
    Accept: host.kind === 'github' ? 'application/vnd.github+json' : 'application/json',
    'Content-Type': 'application/json',
    Authorization: host.kind === 'gitea' ? `token ${token}` : `Bearer ${token}`,
  };
  if (host.kind === 'github') headers['X-GitHub-Api-Version'] = '2022-11-28';
  const base = `${host.apiUrl}/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}/hooks`;
  const call = async (url: string, init: RequestInit = {}) => {
    let res: Response;
    try {
      res = await fetchFn(url, { ...init, headers, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new GitError(`Could not reach ${host.name}: ${(e as Error).message}`, 0);
    }
    if (!res.ok)
      throw new GitError(
        res.status === 401 || res.status === 403 || res.status === 404
          ? `${host.name} refused: the instance token needs admin rights on ${ref.owner}/${ref.name} to add a webhook`
          : `${host.name} answered ${res.status}`,
        res.status,
      );
    return res;
  };
  const same = (u: unknown) => typeof u === 'string' && u.replace(/\/+$/, '') === hookUrl;
  const hooks = (await (await call(`${base}?per_page=100&limit=50`)).json()) as {
    id: number;
    config?: { url?: string };
  }[];
  const existing = Array.isArray(hooks) ? hooks.find((h) => same(h.config?.url)) : undefined;
  const config = { url: hookUrl, content_type: 'json', secret };
  const body = { config, events: ['push'], active: true };
  if (existing) {
    await call(`${base}/${existing.id}`, { method: 'PATCH', body: JSON.stringify(body) });
    return 'updated';
  }
  await call(base, {
    method: 'POST',
    body: JSON.stringify(
      host.kind === 'gitea' ? { type: 'gitea', ...body } : { name: 'web', ...body },
    ),
  });
  return 'created';
}
