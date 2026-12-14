import { describe, expect, it } from 'vitest';
import { GITHUB_COM, GitError, bytesToText, giteaHost, gitApi, hostFor, readmeOf } from '../src';

type Route = (
  url: URL,
  init: RequestInit,
) => { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fake fetch answering by path; records every request. */
function fake(routes: Record<string, Route | unknown>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString(), headers: (init.headers ?? {}) as Record<string, string> });
    const r = routes[url.pathname];
    if (r === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    const out = typeof r === 'function' ? (r as Route)(url, init) : { body: r };
    return new Response(JSON.stringify(out.body ?? {}), {
      status: out.status ?? 200,
      headers: out.headers,
    });
  }) as typeof fetch;
  return { fn, calls };
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('hostFor', () => {
  const hosts = [GITHUB_COM, giteaHost('https://git.example.com/')];
  it('matches only configured hosts', () => {
    expect(hostFor(hosts, 'acme/shop')?.host.id).toBe('github');
    expect(
      hostFor(hosts, 'https://git.example.com/team/api/src/branch/main/cmd')?.ref,
    ).toMatchObject({
      owner: 'team',
      name: 'api',
      ref: 'main',
      path: 'cmd',
    });
    expect(hostFor(hosts, 'https://evil.example.org/a/b')).toBeNull();
    expect(hostFor(hosts, 'not a url')).toBeNull();
  });
});

describe('GitHub adapter', () => {
  it('reads repo, folders, files, commits and pulls with a bearer token', async () => {
    const { fn, calls } = fake({
      '/repos/acme/shop': {
        default_branch: 'main',
        private: true,
        description: null,
        html_url: 'https://github.com/acme/shop',
      },
      '/repos/acme/shop/contents/services': [
        { name: 'z.ts', path: 'services/z.ts', type: 'file', size: 3, sha: 'a' },
        { name: 'api', path: 'services/api', type: 'dir', size: 0, sha: 'b' },
        { name: 'README.md', path: 'services/README.md', type: 'file', size: 5, sha: 'c' },
      ],
      '/repos/acme/shop/contents/services/README.md': {
        name: 'README.md',
        path: 'services/README.md',
        type: 'file',
        size: 9,
        sha: 'c',
        content: b64('# Hi ✓\n'),
        encoding: 'base64',
      },
      '/repos/acme/shop/commits': [
        {
          sha: 'abc',
          html_url: 'https://github.com/acme/shop/commit/abc',
          commit: {
            message: 'Fix it\n\nlong body',
            author: { name: 'Ada', date: '2026-01-01T00:00:00Z' },
          },
        },
      ],
      '/repos/acme/shop/pulls': [
        {
          number: 4,
          title: 'Add cart',
          html_url: 'u',
          updated_at: '2026-01-02',
          user: { login: 'bob' },
        },
      ],
    });
    const api = gitApi(GITHUB_COM, { owner: 'acme', name: 'shop' }, 'tok', fn);
    expect(await api.repo()).toEqual({
      defaultBranch: 'main',
      private: true,
      description: '',
      webUrl: 'https://github.com/acme/shop',
    });
    expect(calls[0]!.headers.Authorization).toBe('Bearer tok');
    expect(calls[0]!.headers.Accept).toBe('application/vnd.github+json');

    const entries = await api.list('dev', 'services/');
    expect(entries.map((e) => e.name)).toEqual(['api', 'README.md', 'z.ts']);
    expect(calls[1]!.url).toBe('https://api.github.com/repos/acme/shop/contents/services?ref=dev');

    const readme = await readmeOf(api, 'dev', 'services');
    expect(readme?.text).toBe('# Hi ✓\n');

    const commits = await api.commits('main', 'services/api', 5);
    expect(commits[0]).toMatchObject({ sha: 'abc', message: 'Fix it', author: 'Ada' });
    expect(calls.at(-1)!.url).toContain('per_page=5');

    expect((await api.pulls())[0]).toMatchObject({ number: 4, author: 'bob' });
  });

  it('lists the whole tree at the head commit', async () => {
    const { fn, calls } = fake({
      '/repos/acme/shop/commits': [{ sha: 'head1', html_url: '', commit: { message: '' } }],
      '/repos/acme/shop/git/trees/head1': {
        sha: 't',
        truncated: false,
        tree: [
          { path: 'src', type: 'tree' },
          { path: 'src/a.ts', type: 'blob', size: 10 },
        ],
      },
    });
    const t = await gitApi(GITHUB_COM, { owner: 'acme', name: 'shop' }, undefined, fn).tree('main');
    expect(t).toEqual({ sha: 'head1', files: [{ path: 'src/a.ts', size: 10 }], truncated: false });
    expect(calls[1]!.url).toContain('recursive=1');
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  it('marks binary and oversized files as unreadable', async () => {
    const { fn } = fake({
      '/repos/a/b/contents/logo.png': {
        path: 'logo.png',
        size: 4,
        sha: 's',
        content: b64('\0PNG'),
      },
      '/repos/a/b/contents/big.json': { path: 'big.json', size: 10_000_000, sha: 's' },
    });
    const api = gitApi(GITHUB_COM, { owner: 'a', name: 'b' }, undefined, fn);
    expect((await api.file('', 'logo.png')).text).toBeNull();
    expect((await api.file('', 'big.json')).text).toBeNull();
    expect(bytesToText(new Uint8Array([0xff, 0xfe]))).toBeNull();
  });

  it('turns 404 without a token into a hint to connect, and reports rate limits', async () => {
    const { fn } = fake({
      '/repos/a/limited': () => ({ status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
    });
    const missing = await gitApi(GITHUB_COM, { owner: 'a', name: 'secret' }, undefined, fn)
      .repo()
      .catch((e) => e);
    expect(missing).toBeInstanceOf(GitError);
    expect(missing).toMatchObject({ status: 404, needsAuth: true });

    const withToken = await gitApi(GITHUB_COM, { owner: 'a', name: 'secret' }, 't', fn)
      .repo()
      .catch((e) => e);
    expect(withToken).toMatchObject({ status: 404, needsAuth: false });

    const limited = await gitApi(GITHUB_COM, { owner: 'a', name: 'limited' }, undefined, fn)
      .repo()
      .catch((e) => e);
    expect(limited).toMatchObject({ status: 429, needsAuth: true });

    const down = await gitApi(GITHUB_COM, { owner: 'a', name: 'b' }, undefined, (async () => {
      throw new Error('offline');
    }) as typeof fetch)
      .repo()
      .catch((e) => e);
    expect(down).toMatchObject({ status: 0 });
  });
});

describe('paths', () => {
  it('refuses dot segments, which would let a request leave the repository', async () => {
    const { fn, calls } = fake({});
    const api = gitApi(GITHUB_COM, { owner: 'a', name: 'b' }, 'tok', fn);
    await expect(api.file('', '../../../user')).rejects.toMatchObject({ status: 400 });
    await expect(api.list('', 'src/./x')).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });
});

describe('Gitea adapter', () => {
  const host = giteaHost('https://git.example.com');
  it('uses token auth and limit parameters', async () => {
    const { fn, calls } = fake({
      '/api/v1/repos/team/api/commits': [{ sha: 'x', html_url: '', commit: { message: 'm' } }],
      '/api/v1/repos/team/api/pulls': [],
    });
    const api = gitApi(host, { owner: 'team', name: 'api' }, 'tok', fn);
    await api.commits('main', 'cmd', 3);
    await api.pulls(2);
    expect(calls[0]!.headers.Authorization).toBe('token tok');
    expect(calls[0]!.url).toContain('limit=3');
    expect(calls[0]!.url).not.toContain('per_page');
    expect(calls[1]!.url).toContain('limit=2');
  });

  it('follows paged recursive trees', async () => {
    const { fn, calls } = fake({
      '/api/v1/repos/team/api/commits': [{ sha: 'h', html_url: '', commit: { message: '' } }],
      '/api/v1/repos/team/api/git/trees/h': (url: URL) => {
        const page = Number(url.searchParams.get('page'));
        return {
          body: {
            sha: 'h',
            truncated: page < 2,
            tree: [{ path: `f${page}.go`, type: 'blob', size: page }],
          },
        };
      },
    });
    const t = await gitApi(host, { owner: 'team', name: 'api' }, undefined, fn).tree('main');
    expect(t.files.map((f) => f.path)).toEqual(['f1.go', 'f2.go']);
    expect(t.truncated).toBe(false);
    expect(calls).toHaveLength(3);
  });
});
