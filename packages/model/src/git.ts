/**
 * Where an object's code lives. Pure helpers shared by the server, the browser and the scanner:
 * parsing repository URLs (GitHub, Gitea/Forgejo, GitLab), building links to files on the web,
 * and resolving an object's binding (its own, inherited from a parent, or suggested by a
 * pipeline that ships it).
 */
import { ancestorsOf, indexById } from './rules';
import type { LandscapeSnapshot, ModelObject, Source } from './schemas';

export const GIT_PROVIDER_KINDS = ['github', 'gitea', 'gitlab'] as const;
export type GitProviderKind = (typeof GIT_PROVIDER_KINDS)[number];

export interface RepoRef {
  /** https://github.com (scheme and host, no trailing slash). */
  baseUrl: string;
  host: string;
  owner: string;
  name: string;
  /** Guessed from the host and URL shape; the server's configuration has the final word. */
  kind: GitProviderKind | null;
  /** Branch/tag and folder when the URL pointed inside the repository. */
  ref: string;
  path: string;
}

const trimSlashes = (s: string) => s.replace(/^\/+|\/+$/g, '');

/**
 * Parse a repository reference: `owner/name` (GitHub), `https://host/owner/name(.git)`,
 * `git@host:owner/name.git`, or a link into the repository (GitHub `tree|blob/<ref>/<path>`,
 * Gitea `src/branch|tag|commit/<ref>/<path>`, GitLab `-/tree|blob/<ref>/<path>`).
 * A ref containing `/` is ambiguous in such links; the first segment is taken as the ref.
 */
export function parseRepoUrl(input: string): RepoRef | null {
  const raw = input.trim();
  if (!raw) return null;
  let url: URL;
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(raw);
  if (ssh) url = new URL(`https://${ssh[1]}/${ssh[2]}`);
  else if (/^[\w.-]+\/[\w.-]+$/.test(raw)) url = new URL(`https://github.com/${raw}`);
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) return null;
  else {
    try {
      url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      return null;
    }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const parts = trimSlashes(decodeURIComponent(url.pathname)).split('/').filter(Boolean);
  // GitLab groups can nest: owner is everything before "-/" or the last segment.
  const dash = parts.indexOf('-');
  const repoParts = dash > 1 ? parts.slice(0, dash) : parts.slice(0, 2);
  if (repoParts.length < 2) return null;
  const name = repoParts[repoParts.length - 1]!.replace(/\.git$/, '');
  const owner = repoParts.slice(0, -1).join('/');
  const rest = dash > 1 ? parts.slice(dash + 1) : parts.slice(2);
  let ref = '';
  let path = '';
  let kind: GitProviderKind | null = null;
  const host = url.host.toLowerCase();
  if (host === 'github.com' || host.endsWith('.github.com')) kind = 'github';
  else if (host === 'gitlab.com' || dash > 1) kind = 'gitlab';
  else if (host.includes('gitea') || host.includes('forgejo') || host === 'codeberg.org')
    kind = 'gitea';
  if ((rest[0] === 'tree' || rest[0] === 'blob') && rest[1]) {
    ref = rest[1];
    path = rest.slice(2).join('/');
    if (!kind) kind = dash > 1 ? 'gitlab' : 'github';
  } else if (rest[0] === 'src' && ['branch', 'tag', 'commit'].includes(rest[1] ?? '') && rest[2]) {
    ref = rest[2];
    path = rest.slice(3).join('/');
    kind = 'gitea';
  }
  return { baseUrl: `${url.protocol}//${url.host}`, host, owner, name, kind, ref, path };
}

/** The canonical web URL of a repository (what is stored in `source.repo`). */
export const repoUrl = (r: Pick<RepoRef, 'baseUrl' | 'owner' | 'name'>) =>
  `${r.baseUrl}/${r.owner}/${r.name}`;

/** A browser link to a folder or file in a repository at a ref. */
export function webUrl(
  r: Pick<RepoRef, 'baseUrl' | 'owner' | 'name'>,
  kind: GitProviderKind | null,
  ref: string,
  path: string,
  isFile = false,
): string {
  const base = repoUrl(r);
  const p = trimSlashes(path);
  if (!ref && !p) return base;
  const at = encodeURI(ref || 'HEAD');
  const tail = p ? `/${p.split('/').map(encodeURIComponent).join('/')}` : '';
  if (kind === 'gitea') return `${base}/src/${ref ? 'branch' : 'commit'}/${at}${tail}`;
  if (kind === 'gitlab') return `${base}/-/${isFile ? 'blob' : 'tree'}/${at}${tail}`;
  return `${base}/${isFile ? 'blob' : 'tree'}/${at}${tail}`;
}

/** Turn whatever someone pasted into a stored binding (repo URL, ref, folder). */
export function sourceFromInput(input: string, fallback?: Partial<Source>): Source | null {
  const r = parseRepoUrl(input);
  if (!r) return null;
  return {
    repo: repoUrl(r),
    ref: r.ref || fallback?.ref || '',
    path: r.path || fallback?.path || '',
  };
}

export interface ResolvedSource extends Source {
  /** own: set on the object; inherited: from a parent; pipeline: suggested by a pipeline. */
  from: 'own' | 'inherited' | 'pipeline';
  /** The object the binding was set on (own or inherited). */
  objectId?: string;
  pipelineId?: string;
  pipelineName?: string;
}

/**
 * Where an object's code is: its own binding, else its nearest parent's (a component inside an
 * app bound to `services/api` has its code somewhere in there), else the repository of a
 * pipeline that ships it or a parent (a suggestion, to confirm with one click).
 */
export function resolveSource(
  snapshot: Pick<LandscapeSnapshot, 'objects' | 'pipelines'>,
  objectId: string,
  index = indexById(snapshot.objects),
): ResolvedSource | null {
  const o = index.get(objectId);
  if (!o) return null;
  if (o.source?.repo) return { ...o.source, from: 'own', objectId: o.id };
  const chain = ancestorsOf(o.id, index);
  for (const a of chain) {
    if (a.source?.repo) return { ...a.source, from: 'inherited', objectId: a.id };
  }
  for (const id of [o.id, ...chain.map((a) => a.id)]) {
    const p = snapshot.pipelines.find((pl) => pl.repository && pl.objectIds.includes(id));
    if (p) {
      const s = sourceFromInput(p.repository, { ref: p.branch });
      if (s)
        return {
          ...s,
          ref: s.ref || p.branch,
          from: 'pipeline',
          pipelineId: p.id,
          pipelineName: p.name,
        };
    }
  }
  return null;
}

/** Objects with their own binding, per repository URL (for scans and webhooks). */
export function boundObjectsByRepo(objects: readonly ModelObject[]): Map<string, ModelObject[]> {
  const out = new Map<string, ModelObject[]>();
  for (const o of objects) {
    if (!o.source?.repo) continue;
    const r = parseRepoUrl(o.source.repo);
    const key = r ? repoUrl(r).toLowerCase() : o.source.repo.toLowerCase();
    const list = out.get(key) ?? [];
    list.push(o);
    out.set(key, list);
  }
  return out;
}
