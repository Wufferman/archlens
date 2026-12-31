/** What a pull request changes in the architecture model, as one comment that is kept up to date. */
import {
  checkRules,
  describeRule,
  planSync,
  previewPlan,
  violationKey,
  type LandscapeSnapshot,
} from '@archlens/model';
import { gitHeaders, GitError, type GitHost } from './git';
import type { ScanProposal } from './scan-propose';

/** The difference between two scans of the same box: the code a pull request starts from, and with it merged. */
export interface PullChanges {
  landscape: string;
  url?: string;
  /** What the model would get, a line each (`+` new, `~` changed). */
  model: string[];
  /** Found in the code before, not any more. */
  gone: string[];
  /** Architecture rules it breaks that were kept before. */
  broken: { rule: string; message: string }[];
}

/** Compare the scans of the landscape's boxes in a repository, before and after. */
export function pullChanges(
  snapshot: LandscapeSnapshot,
  scans: { before: ScanProposal; after: ScanProposal }[],
  url?: string,
): PullChanges {
  const model = new Set<string>();
  const gone = new Set<string>();
  const broken = new Map<string, { rule: string; message: string }>();
  for (const { before, after } of scans) {
    const was = planSync(snapshot, before.spec);
    const will = planSync(snapshot, after.spec);
    const known = new Set(was.summary);
    for (const line of will.summary) if (!known.has(line)) model.add(line);
    const still = new Set(after.findings.map((f) => f.label));
    for (const f of before.findings) if (!still.has(f.label)) gone.add(f.label);
    const old = new Set(checkRules(previewPlan(snapshot, was)).map(violationKey));
    for (const v of checkRules(previewPlan(snapshot, will)))
      if (!old.has(violationKey(v))) {
        const rule = snapshot.landscape.rules.find((r) => r.id === v.ruleId)!;
        broken.set(violationKey(v), { rule: describeRule(rule, snapshot), message: v.message });
      }
  }
  return {
    landscape: snapshot.landscape.name,
    url,
    model: [...model],
    gone: [...gone],
    broken: [...broken.values()],
  };
}

/** How archlens finds its own comment again. */
export const PULL_COMMENT_MARKER = '<!-- archlens:architecture -->';
const MAX_LINES = 40;

/** Names come from the code and the model: shown as they are, they could mention people or break the layout. */
const plain = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/`/g, "'");
const block = (lines: string[], mark = '') => [
  '```diff',
  ...lines.slice(0, MAX_LINES).map((l) => mark + plain(l)),
  '```',
  ...(lines.length > MAX_LINES ? [`…and ${lines.length - MAX_LINES} more.`] : []),
];

/** The comment's Markdown, or null when nothing in the model changes. */
export function pullComment(changes: PullChanges[], appName = 'archlens'): string | null {
  const some = changes.filter((c) => c.model.length || c.gone.length || c.broken.length);
  if (!some.length) return null;
  const out = [PULL_COMMENT_MARKER, '### Architecture changes'];
  for (const c of some) {
    out.push(
      '',
      `**${c.url ? `[\`${plain(c.landscape)}\`](${c.url})` : `\`${plain(c.landscape)}\``}**`,
    );
    if (c.broken.length)
      out.push(
        '',
        `⚠️ Breaks ${c.broken.length === 1 ? 'an architecture rule' : `architecture rules in ${c.broken.length} places`}:`,
        '',
        ...c.broken
          .slice(0, MAX_LINES)
          .map((b) => `- \`${plain(b.message)}\` (rule: \`${plain(b.rule)}\`)`),
      );
    if (c.model.length) out.push('', 'Once merged, the model would get:', '', ...block(c.model));
    if (c.gone.length) out.push('', 'No longer in the code:', '', ...block(c.gone, '- '));
  }
  out.push('', `<sub>Read from the code by ${plain(appName)}. Updated with every push.</sub>`);
  return out.join('\n');
}

const NOTHING_LEFT = `${PULL_COMMENT_MARKER}\n### Architecture changes\n\nThis pull request no longer changes the architecture model.`;

/**
 * Write the comment on a pull request, or update the one from before. With no `body`, an earlier comment is changed
 * to say so and otherwise nothing is written. Needs a token that may comment on the repository.
 */
export async function putPullComment(
  host: GitHost,
  token: string,
  repo: { owner: string; name: string },
  number: number,
  body: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<'created' | 'updated' | 'unchanged' | 'none'> {
  const root = `${host.apiUrl}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues`;
  const call = async (url: string, method = 'GET', payload?: unknown) => {
    const res = await fetchFn(url, {
      method,
      headers: { ...gitHeaders(host, token), 'Content-Type': 'application/json' },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok)
      throw new GitError(
        res.status === 401 || res.status === 403 || res.status === 404
          ? `${host.name} refused: the instance token needs write access to issues and pull requests of ${repo.owner}/${repo.name} to comment`
          : `${host.name} answered ${res.status}`,
        res.status,
      );
    return res.json() as Promise<unknown>;
  };
  let mine: { id: number; body: string } | undefined;
  // GitHub pages comments; Gitea answers all of them at once.
  for (let page = 1; page <= 10 && !mine; page++) {
    const some = (await call(`${root}/${number}/comments?per_page=100&page=${page}`)) as {
      id: number;
      body?: string;
    }[];
    const hit = some.find((c) => c.body?.startsWith(PULL_COMMENT_MARKER));
    if (hit) mine = { id: hit.id, body: hit.body! };
    if (host.kind === 'gitea' || some.length < 100) break;
  }
  if (!mine) {
    if (!body) return 'none';
    await call(`${root}/${number}/comments`, 'POST', { body });
    return 'created';
  }
  const next = body ?? NOTHING_LEFT;
  if (mine.body.replace(/\r\n/g, '\n').trim() === next.trim()) return 'unchanged';
  await call(`${root}/comments/${mine.id}`, 'PATCH', { body: next });
  return 'updated';
}

/** The commit a pull request's branch started from (GitHub names only the tip of the target branch). */
export async function mergeBase(
  host: GitHost,
  token: string,
  repo: { owner: string; name: string },
  base: string,
  head: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (host.kind !== 'github') return base;
  const res = await fetchFn(
    `${host.apiUrl}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=1`,
    { headers: gitHeaders(host, token), signal: AbortSignal.timeout(60_000) },
  ).catch(() => null);
  if (!res?.ok) return base;
  const body = (await res.json()) as { merge_base_commit?: { sha?: string } };
  return body.merge_base_commit?.sha ?? base;
}
