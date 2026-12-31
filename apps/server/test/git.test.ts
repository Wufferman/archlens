import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRepository } from '@archlens/storage/node';
import { buildApp } from '../src/app';
import { DISABLED_AUTH, loadAuthConfig } from '../src/auth/config';
import { loadGitConfig } from '../src/git/config';
import { openToken, sealToken, type DriftFound } from '../src/git/routes';

const WEBHOOK_SECRET = 'w'.repeat(32);

/** A fake GitHub: records requests, answers a tiny repository. */
function fakeGitHub() {
  const calls: { url: string; auth?: string; body?: string }[] = [];
  const hooks: {
    id: number;
    name?: string;
    config: { url: string; secret?: string };
    events?: string[];
  }[] = [];
  const files: Record<string, string> = {
    'README.md': '# Shop\n',
    'docker-compose.yml':
      'services:\n  api:\n    build: ./api\n    environment:\n      DATABASE_URL: postgres://db/x\n  db:\n    image: postgres:16\n',
    'api/package.json': JSON.stringify({ name: 'api', scripts: { start: 'node .' } }),
  };
  /** Files as they are at a pull request's head commit, over the ones above (null: gone). */
  const head: Record<string, string | null> = {};
  const comments: { id: number; body: string }[] = [];
  const at = (ref: string | null) => {
    if (ref !== 'head1' && ref !== 'head2') return files;
    const all = { ...files };
    for (const [p, text] of Object.entries(head))
      if (text === null) delete all[p];
      else all[p] = text;
    return all;
  };
  const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ url: url.toString(), auth: headers.Authorization, body: init.body?.toString() });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.pathname === '/login/oauth/access_token')
      return json({ access_token: 'user-token', expires_in: 28800, refresh_token: 'r1' });
    if (url.pathname === '/api/v1/repos/search')
      return json({
        ok: true,
        data: [
          {
            full_name: 'acme/shop',
            html_url: 'https://git.example.com/acme/shop',
            description: 'Shop',
            private: true,
            default_branch: 'main',
            updated_at: '2026-12-01T00:00:00Z',
          },
          { full_name: 'acme/old', html_url: 'https://git.example.com/acme/old', archived: true },
          {
            full_name: 'acme/billing',
            html_url: 'https://git.example.com/acme/billing/',
            description: null,
            private: false,
            default_branch: 'dev',
          },
        ].filter((r) => r.full_name.includes(url.searchParams.get('q') ?? '')),
      });
    if (url.pathname === '/user/repos')
      return json([
        {
          full_name: 'ada/notes',
          html_url: 'https://github.com/ada/notes',
          description: 'Notes',
          private: false,
        },
      ]);
    const p = url.pathname.replace('/repos/acme/shop', '');
    if (p === '/hooks' || p.startsWith('/hooks/')) {
      if (!headers.Authorization) return json({ message: 'Requires authentication' }, 401);
      if (init.method === 'POST') {
        const h = { id: hooks.length + 1, ...(JSON.parse(String(init.body)) as object) };
        hooks.push(h as (typeof hooks)[number]);
        return json(h, 201);
      }
      if (init.method === 'PATCH') {
        const h = hooks.find((x) => x.id === Number(p.slice('/hooks/'.length)));
        if (!h) return json({ message: 'Not Found' }, 404);
        Object.assign(h, JSON.parse(String(init.body)));
        return json(h);
      }
      return json(hooks);
    }
    if (p === '/issues/7/comments') {
      if (init.method === 'POST') {
        const c = { id: comments.length + 1, body: JSON.parse(String(init.body)).body as string };
        comments.push(c);
        return json(c, 201);
      }
      return json(comments);
    }
    if (p.startsWith('/issues/comments/')) {
      const c = comments.find((x) => x.id === Number(p.split('/').pop()))!;
      c.body = JSON.parse(String(init.body)).body as string;
      return json(c);
    }
    if (p.startsWith('/compare/')) return json({ merge_base_commit: { sha: 'abc123' } });
    if (p === '')
      return json({
        default_branch: 'main',
        private: false,
        description: 'Shop',
        html_url: 'https://github.com/acme/shop',
      });
    if (p === '/contents/' || p === '/contents')
      return json(
        Object.keys(files)
          .filter((f) => !f.includes('/'))
          .map((f) => ({ name: f, path: f, type: 'file', size: 9, sha: 's' })),
      );
    if (p.startsWith('/contents/')) {
      const path = decodeURIComponent(p.slice('/contents/'.length));
      const files = at(url.searchParams.get('ref'));
      if (!(path in files)) return json({ message: 'Not Found' }, 404);
      return json({
        path,
        size: files[path]!.length,
        sha: 's',
        content: Buffer.from(files[path]!).toString('base64'),
      });
    }
    if (p === '/commits')
      return json([
        {
          sha: /^head/.test(url.searchParams.get('sha') ?? '')
            ? url.searchParams.get('sha')
            : 'abc123',
          html_url: 'u',
          commit: { message: 'Hello', author: { name: 'Ada', date: '2026-01-01' } },
        },
      ]);
    if (p.startsWith('/git/trees/'))
      return json({
        sha: 't',
        truncated: false,
        tree: Object.keys(at(p.split('/').pop()!)).map((path) => ({
          path,
          type: 'blob',
          size: 10,
        })),
      });
    return json({ message: 'Not Found' }, 404);
  }) as typeof fetch;
  return { calls, fetchFn, hooks, head, comments };
}

async function setup(env: Record<string, string> = {}, authEnv?: Record<string, string>) {
  const gh = fakeGitHub();
  const auth = authEnv ? loadAuthConfig(authEnv, () => '') : DISABLED_AUTH;
  const git = loadGitConfig(
    { GIT_WEBHOOK_SECRET: WEBHOOK_SECRET, ...env },
    { signInEnabled: auth.enabled },
  );
  const repo = new MemoryRepository({ driver: 'memory' });
  await repo.migrate();
  const drift: DriftFound[][] = [];
  const built = buildApp(repo, { auth, git, fetch: gh.fetchFn, onDrift: (d) => drift.push(d) });
  await built.app.ready();
  const { data } = await built.services.landscapes.create({ name: 'Shop' });
  const sys = await built.services.objects.create(data.landscape.id, {
    type: 'system',
    name: 'Shop',
    source: { repo: 'https://github.com/acme/shop', ref: '', path: '' },
  });
  return { ...built, gh, git, drift, landscapeId: data.landscape.id, systemId: sys.data.object.id };
}

describe('git config', () => {
  it('has public GitHub by default and adds Gitea when configured', () => {
    const c = loadGitConfig({}, { signInEnabled: false });
    expect(c.hosts.map((h) => h.id)).toEqual(['github']);
    expect(c.shareInstanceToken).toBe(true);
    const g = loadGitConfig(
      {
        GITEA_URL: 'https://git.acme.test/',
        GITEA_CLIENT_ID: 'id',
        GITEA_CLIENT_SECRET: 's',
        GITHUB_ENABLED: 'false',
      },
      { signInEnabled: true },
    );
    expect(g.hosts).toEqual([
      expect.objectContaining({
        id: 'gitea',
        apiUrl: 'https://git.acme.test/api/v1',
        oauth: expect.objectContaining({ clientId: 'id' }),
      }),
    ]);
    expect(g.shareInstanceToken).toBe(false);
    expect(() => loadGitConfig({ GITHUB_CLIENT_ID: 'x' }, { signInEnabled: false })).toThrow(
      /go together/,
    );
    expect(
      loadGitConfig({ GITHUB_URL: 'https://ghe.acme.test' }, { signInEnabled: false }).hosts[0]!
        .apiUrl,
    ).toBe('https://ghe.acme.test/api/v3');
  });

  it('seals tokens so the browser cannot read or change them', () => {
    const key = Buffer.alloc(32, 7);
    const sealed = sealToken(
      { token: 'secret-token', exp: Math.floor(Date.now() / 1000) + 60 },
      key,
    );
    expect(sealed).not.toContain('secret');
    expect(openToken(sealed, key)?.token).toBe('secret-token');
    expect(openToken(sealed, Buffer.alloc(32, 8))).toBeNull();
    expect(openToken(`${sealed.slice(0, -2)}AA`, key)).toBeNull();
    expect(openToken(sealToken({ token: 't', exp: 1 }, key), key)).toBeNull();
  });
});

describe('git routes', () => {
  it('reads repositories, READMEs and commits through configured hosts only', async () => {
    const { app, gh } = await setup({ GITHUB_TOKEN: 'instance-token' });
    const hosts = await app.inject({ url: '/api/git/hosts' });
    expect(hosts.json()).toEqual([
      expect.objectContaining({ id: 'github', connected: false, canConnect: false }),
    ]);
    const readme = await app.inject({ url: '/api/git/readme?repo=acme/shop&ref=main&path=' });
    expect(readme.statusCode).toBe(200);
    expect(readme.json().text).toBe('# Shop\n');
    // Sign-in is off, so the instance token is shared.
    expect(gh.calls.at(-1)!.auth).toBe('Bearer instance-token');
    const commits = await app.inject({
      url: '/api/git/commits?repo=https://github.com/acme/shop&path=api',
    });
    expect(commits.json()[0]).toMatchObject({ sha: 'abc123', author: 'Ada' });
    const missing = await app.inject({ url: '/api/git/file?repo=acme/shop&path=nope.txt' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: 'GIT' });
    const elsewhere = await app.inject({ url: '/api/git/repo?repo=https://evil.test/a/b' });
    expect(elsewhere.statusCode).toBe(400);
    expect(gh.calls.some((c) => c.url.includes('evil.test'))).toBe(false);
  });

  it('lists the repositories a host lets the token see, to add them to the model', async () => {
    const { app, gh } = await setup({
      GITEA_URL: 'https://git.example.com',
      GITEA_TOKEN: 'gitea-token',
      GITHUB_TOKEN: 'gh-token',
    });
    const gitea = await app.inject({ url: '/api/git/repositories?host=gitea' });
    expect(gitea.statusCode).toBe(200);
    expect(gitea.json().more).toBe(false); // fewer than a page (50): nothing more to load
    expect(gitea.json().repositories).toEqual([
      {
        fullName: 'acme/shop',
        webUrl: 'https://git.example.com/acme/shop',
        description: 'Shop',
        private: true,
        defaultBranch: 'main',
        updatedAt: '2026-12-01T00:00:00Z',
      },
      {
        fullName: 'acme/billing',
        webUrl: 'https://git.example.com/acme/billing',
        description: '',
        private: false,
        defaultBranch: 'dev',
        updatedAt: '',
      },
    ]);
    expect(gh.calls.at(-1)).toMatchObject({ auth: 'token gitea-token' });
    expect(gh.calls.at(-1)!.url).toContain('/api/v1/repos/search?q=&limit=50&page=1');
    await app.inject({ url: '/api/git/repositories?host=gitea&page=2' });
    expect(gh.calls.at(-1)!.url).toContain('/api/v1/repos/search?q=&limit=50&page=2');
    const filtered = await app.inject({ url: '/api/git/repositories?host=gitea&q=bill' });
    expect(filtered.json().repositories.map((r: { fullName: string }) => r.fullName)).toEqual([
      'acme/billing',
    ]);
    const github = await app.inject({ url: '/api/git/repositories?host=github' });
    expect(github.json().repositories).toEqual([
      expect.objectContaining({ fullName: 'ada/notes' }),
    ]);
    const unknown = await app.inject({ url: '/api/git/repositories?host=nope' });
    expect(unknown.statusCode).toBe(404);
  });

  it('does not lend the instance token for reading code when told not to', async () => {
    const { app, gh } = await setup({
      GITHUB_TOKEN: 'instance-token',
      GIT_SHARE_INSTANCE_TOKEN: 'false',
    });
    await app.inject({ url: '/api/git/repo?repo=acme/shop' });
    expect(gh.calls.at(-1)!.auth).toBeUndefined();
  });

  it('connects an account with OAuth and reads with the person’s token', async () => {
    const { app, gh } = await setup({ GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' });
    const start = await app.inject({ url: '/api/git/connect/github?returnTo=/l/x' });
    expect(start.statusCode).toBe(302);
    const to = new URL(start.headers.location as string);
    expect(to.origin + to.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(to.searchParams.get('scope')).toBe('repo');
    const flow = String(start.headers['set-cookie']).split(';')[0]!;
    const back = await app.inject({
      url: `/api/git/callback/github?code=c1&state=${to.searchParams.get('state')}`,
      headers: { cookie: flow },
    });
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe('/l/x?git_connected=github');
    const exchange = gh.calls.find((c) => c.url.endsWith('/login/oauth/access_token'))!;
    expect(exchange.body).toContain('code_verifier=');
    const cookies = ([] as string[]).concat(back.headers['set-cookie'] as string[]);
    const tokenCookie = cookies.find((c) => c.startsWith('archlens_git_github='))!;
    expect(tokenCookie).toContain('HttpOnly');
    expect(tokenCookie).not.toContain('user-token');
    const cookie = tokenCookie.split(';')[0]!;
    const hosts = await app.inject({ url: '/api/git/hosts', headers: { cookie } });
    expect(hosts.json()[0]).toMatchObject({ connected: true, canConnect: true });
    await app.inject({ url: '/api/git/repo?repo=acme/shop', headers: { cookie } });
    expect(gh.calls.at(-1)!.auth).toBe('Bearer user-token');

    // A forged state is refused.
    const bad = await app.inject({
      url: '/api/git/callback/github?code=c1&state=nope',
      headers: { cookie: flow },
    });
    expect(bad.headers.location).toContain('git_error=');
  });

  it('scans a bound system into a proposal', async () => {
    const { app, landscapeId, systemId } = await setup();
    const r = await app.inject({
      method: 'POST',
      url: `/api/landscapes/${landscapeId}/scan`,
      payload: { objectId: systemId },
    });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.sha).toBe('abc123');
    expect(p.spec.systems[0].apps.map((a: { name: string }) => a.name).sort()).toEqual([
      'API',
      'DB',
    ]);
    expect(p.spec.connections).toEqual([
      expect.objectContaining({ from: 'Shop/API', to: 'Shop/DB', technology: 'PostgreSQL' }),
    ]);
  });

  it('keeps scans as jobs: a finished one is reused, runs in the background, is listed and dismissed', async () => {
    const { app, gh, landscapeId, systemId } = await setup();
    const scan = (body: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/landscapes/${landscapeId}/scan`, payload: body });
    const reads = () => gh.calls.filter((c) => c.url.includes('/contents/')).length;
    const first = await scan({ objectId: systemId });
    expect(first.statusCode).toBe(200);
    const read = reads();
    expect(read).toBeGreaterThan(0);
    // Opening it again (the dialog was closed, the page reloaded): the same proposal, nothing read again.
    const again = await scan({ objectId: systemId });
    expect(again.json()).toEqual(first.json());
    expect(reads()).toBe(read);
    // Scanning again on purpose runs a new scan (file contents come from the cache: same commit).
    expect((await scan({ objectId: systemId, fresh: true })).statusCode).toBe(200);
    // In the background: answered at once, listed with how far it is, then done.
    const started = await app.inject({
      method: 'POST',
      url: `/api/landscapes/${landscapeId}/scans`,
      payload: { objectIds: [systemId] },
    });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual([
      expect.objectContaining({
        objectId: systemId,
        state: expect.stringMatching(/queued|running/),
      }),
    ]);
    await scan({ objectId: systemId }); // joins the running one and waits for it
    const list = await app.inject({ url: `/api/landscapes/${landscapeId}/scans` });
    expect(list.json()).toEqual([
      expect.objectContaining({ objectId: systemId, state: 'done', findings: expect.any(Number) }),
    ]);
    const bad = await app.inject({
      method: 'POST',
      url: `/api/landscapes/${landscapeId}/scans`,
      payload: { objectIds: [] },
    });
    expect(bad.json().message).toMatch(/^objectIds:/);
    const gone = await app.inject({
      method: 'DELETE',
      url: `/api/landscapes/${landscapeId}/scans/${systemId}`,
    });
    expect(gone.statusCode).toBe(204);
    expect((await app.inject({ url: `/api/landscapes/${landscapeId}/scans` })).json()).toEqual([]);
  });

  it('streams how far a scan is as NDJSON, ending with the proposal or the error', async () => {
    const { app, services, landscapeId, systemId } = await setup();
    const ask = (objectId: string) =>
      app.inject({
        method: 'POST',
        url: `/api/landscapes/${landscapeId}/scan`,
        headers: { accept: 'application/x-ndjson' },
        payload: { objectId },
      });
    const r = await ask(systemId);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('application/x-ndjson');
    expect(r.headers['x-accel-buffering']).toBe('no');
    const lines = r.body
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({ type: 'progress', read: 0, total: 0 });
    const last = lines.at(-1);
    expect(last.type).toBe('done');
    expect(last.proposal.sha).toBe('abc123');
    const progress = lines.filter((l) => l.type === 'progress');
    expect(progress.at(-1)).toMatchObject({ read: progress.at(-1).total });
    // A failure arrives as the last line (the status is already sent).
    const loose = await services.objects.create(landscapeId, { type: 'system', name: 'Loose' });
    const failed = (await ask(loose.data.object.id)).body
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(failed.at(-1)).toMatchObject({
      type: 'error',
      error: 'GIT',
      message: expect.stringContaining('not linked'),
    });
  });

  it('serves the software inventory as a CycloneDX SBOM, read with the instance token', async () => {
    const { app, gh, landscapeId, systemId } = await setup({ GITHUB_TOKEN: 'instance-token' });
    const r = await app.inject({ method: 'GET', url: `/api/landscapes/${landscapeId}/sbom` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('application/vnd.cyclonedx+json');
    const bom = r.json();
    expect(bom.bomFormat).toBe('CycloneDX');
    expect(bom.components).toEqual([
      expect.objectContaining({
        type: 'container',
        purl: 'pkg:docker/library/postgres@16',
        properties: expect.arrayContaining([{ name: 'archlens:object-id', value: systemId }]),
      }),
    ]);
    expect(
      gh.calls
        .filter((c) => c.url.includes('/contents/'))
        .every((c) => c.auth === 'Bearer instance-token'),
    ).toBe(true);
  });

  it('says in the SBOM which repositories it could not read, and that the instance has no token', async () => {
    const { app, services, landscapeId } = await setup();
    await services.objects.create(landscapeId, {
      type: 'system',
      name: 'Secret',
      source: { repo: 'https://github.com/acme/private-nobody-has', ref: '', path: '' },
    });
    const bom = (
      await app.inject({ method: 'GET', url: `/api/landscapes/${landscapeId}/sbom` })
    ).json();
    const notes = (bom.metadata.properties as { name: string; value: string }[]).map(
      (p) => p.value,
    );
    expect(notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^Secret: could not read https:\/\/github\.com\/acme\/private-nobody-has/,
        ),
        expect.stringContaining('GitHub has no instance token (GITHUB_TOKEN)'),
      ]),
    );
  });

  it('shows an edited technology in the SBOM at once', async () => {
    const { app, services, landscapeId, systemId } = await setup({
      GITHUB_TOKEN: 'instance-token',
    });
    const sbom = async () =>
      (await app.inject({ method: 'GET', url: `/api/landscapes/${landscapeId}/sbom` })).json()
        .components as { name: string; version?: string }[];
    expect((await sbom()).map((c) => c.name)).not.toContain('Redis');
    const cache = await services.objects.create(landscapeId, {
      type: 'store',
      name: 'Cache',
      parentId: systemId,
      technologies: ['Redis 7.2'],
    });
    expect(await sbom()).toContainEqual(expect.objectContaining({ name: 'Redis', version: '7.2' }));
    await services.objects.update(cache.data.object.id, { technologies: ['Redis 7.4'] });
    expect(await sbom()).toContainEqual(expect.objectContaining({ name: 'Redis', version: '7.4' }));
  });

  it('flags objects whose code a signed push touched', async () => {
    const { app, services, landscapeId, systemId } = await setup();
    const api = await services.objects.create(landscapeId, {
      type: 'app',
      name: 'API',
      parentId: systemId,
      source: { repo: 'https://github.com/acme/shop', ref: '', path: 'api' },
    });
    const payload = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'def456',
      repository: { html_url: 'https://github.com/acme/shop', default_branch: 'main' },
      head_commit: {
        message: 'Add Redis\n\nbody',
        author: { name: 'Bob' },
        timestamp: '2026-02-02T00:00:00Z',
      },
      commits: [{ added: ['api/redis.ts'], modified: ['api/package.json'], removed: [] }],
    });
    const sig = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(payload).digest('hex')}`;
    const headers = { 'content-type': 'application/json', 'x-github-event': 'push' };
    const forged = await app.inject({
      method: 'POST',
      url: '/api/git/webhook',
      payload,
      headers: { ...headers, 'x-hub-signature-256': 'sha256=00' },
    });
    expect(forged.statusCode).toBe(401);
    const ok = await app.inject({
      method: 'POST',
      url: '/api/git/webhook',
      payload,
      headers: { ...headers, 'x-hub-signature-256': sig },
    });
    expect(ok.json()).toMatchObject({ ok: true, flagged: 2 }); // the system (whole repo) and the API
    const activity = (
      await app.inject({ url: `/api/landscapes/${landscapeId}/code-activity` })
    ).json();
    expect(activity[api.data.object.id]).toMatchObject({
      sha: 'def456',
      message: 'Add Redis',
      files: 2,
      structural: true,
    });
    await app.inject({
      method: 'DELETE',
      url: `/api/landscapes/${landscapeId}/code-activity/${api.data.object.id}`,
    });
    const after = (
      await app.inject({ url: `/api/landscapes/${landscapeId}/code-activity` })
    ).json();
    expect(after[api.data.object.id]).toBeUndefined();
    expect(after[systemId]).toBeDefined();
  });

  it('adds the push webhook to the repositories of a landscape, once each, and updates it after', async () => {
    const none = await setup();
    const hosts = (await none.app.inject({ url: '/api/git/hosts' })).json() as {
      webhooks: boolean;
    }[];
    expect(hosts[0]!.webhooks).toBe(false);
    const refused = await none.app.inject({
      method: 'POST',
      url: `/api/landscapes/${none.landscapeId}/webhooks`,
      payload: {},
    });
    expect(refused.json().results).toEqual([
      expect.objectContaining({
        status: 'failed',
        message: expect.stringContaining('instance token'),
      }),
    ]);

    const { app, gh, landscapeId, services, systemId } = await setup({
      GITHUB_TOKEN: 'instance-token',
    });
    expect(
      ((await app.inject({ url: '/api/git/hosts' })).json() as { webhooks: boolean }[])[0]!
        .webhooks,
    ).toBe(true);
    // A second object in the same repository: still one webhook.
    await services.objects.create(landscapeId, {
      type: 'app',
      parentId: systemId,
      name: 'API',
      source: { repo: 'https://github.com/acme/shop', ref: '', path: 'api' },
    });
    const add = () =>
      app.inject({ method: 'POST', url: `/api/landscapes/${landscapeId}/webhooks`, payload: {} });
    const first = (await add()).json();
    expect(first.results).toEqual([{ repo: 'https://github.com/acme/shop', status: 'created' }]);
    expect(gh.hooks).toHaveLength(1);
    expect(gh.hooks[0]).toMatchObject({
      name: 'web',
      events: ['push'],
      config: { url: first.hookUrl, secret: WEBHOOK_SECRET },
    });
    expect((await add()).json().results[0].status).toBe('updated');
    expect(gh.hooks).toHaveLength(1);
  });

  it('comments on a pull request with what it changes in the model, and keeps the comment up to date', async () => {
    const { app, gh, landscapeId, services } = await setup({
      GITHUB_TOKEN: 'instance-token',
      GIT_PR_COMMENTS: 'true',
    });
    await services.landscapes.update(landscapeId, {
      rules: [
        {
          id: '01890000-0000-7000-8000-000000000001',
          kind: 'require',
          field: 'description',
          types: ['app'],
        },
      ],
    });
    const pull = async (sha: string, action = 'synchronize') => {
      const payload = JSON.stringify({
        action,
        number: 7,
        repository: { html_url: 'https://github.com/acme/shop', default_branch: 'main' },
        pull_request: { number: 7, base: { ref: 'main', sha: 'tip' }, head: { sha } },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/git/webhook',
        payload,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-hub-signature-256': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(payload).digest('hex')}`,
        },
      });
      return res.json();
    };
    // A pull request that changes nothing in the model gets no comment.
    expect(await pull('head0', 'opened')).toEqual({ ok: true, reviewing: true });
    await vi.waitFor(() => expect(gh.calls.some((c) => c.url.includes('/issues/7/'))).toBe(true));
    expect(gh.comments).toEqual([]);

    // A new service, and the database gone.
    gh.head['docker-compose.yml'] =
      'services:\n  api:\n    build: ./api\n  billing:\n    build: ./billing\n';
    gh.head['billing/package.json'] = JSON.stringify({ name: 'billing', scripts: { start: 'x' } });
    await pull('head1');
    await vi.waitFor(() => expect(gh.comments).toHaveLength(1));
    const [added, gone] = gh.comments[0]!.body.split('No longer in the code:');
    expect(added).toMatch(/^\+ .*Billing/m);
    expect(added).not.toMatch(/^\+ .*Api/im); // it is in the code already, whatever the model says
    expect(added).toContain('Breaks an architecture rule');
    expect(gone).toMatch(/^- store /m);

    // Taken back: the same comment says so.
    for (const k of Object.keys(gh.head)) delete gh.head[k];
    await pull('head2');
    await vi.waitFor(() => expect(gh.comments[0]!.body).toContain('no longer changes'));
    expect(gh.comments).toHaveLength(1);
    // Closing it, or having the comments off, does nothing.
    expect(await pull('head2', 'closed')).toEqual({ ok: true, reviewing: false });
  });

  it('flags boxes whose model the code no longer matches, and unflags them once it does', async () => {
    const { app, landscapeId, systemId, services, drift } = await setup({
      GITHUB_TOKEN: 'instance-token',
    });
    const check = async () =>
      (await app.inject({ method: 'POST', url: '/api/admin/drift-check' })).json();
    const activity = async () =>
      (await app.inject({ url: `/api/landscapes/${landscapeId}/code-activity` })).json();
    expect(await check()).toEqual({ checked: 1, outOfDate: 1, failed: 0 });
    expect(drift).toEqual([[{ landscapeId, landscape: 'Shop', boxes: ['Shop'] }]]);
    // Only what is new is told of.
    await check();
    expect(drift).toHaveLength(1);
    const flagged = (await activity())[systemId];
    expect(flagged.drift).toBeGreaterThan(0);
    expect(flagged.files).toBe(0);
    // Apply what the code says: the next check finds nothing and drops the flag.
    const scan = await app.inject({
      method: 'POST',
      url: `/api/landscapes/${landscapeId}/scan`,
      payload: { objectId: systemId },
    });
    await services.landscapes.sync(landscapeId, scan.json().spec);
    // (Applying added boxes with their own code links: they are checked too.)
    expect(await check()).toMatchObject({ outOfDate: 0, failed: 0 });
    expect((await activity())[systemId]).toBeUndefined();
  });

  it('reads GIT_DRIFT_CHECK_HOUR', () => {
    expect(loadGitConfig({}, { signInEnabled: false }).driftCheckHour).toBe(3);
    expect(
      loadGitConfig({ GIT_DRIFT_CHECK_HOUR: 'off' }, { signInEnabled: false }).driftCheckHour,
    ).toBeNull();
    expect(() => loadGitConfig({ GIT_DRIFT_CHECK_HOUR: '24' }, { signInEnabled: false })).toThrow(
      /GIT_DRIFT_CHECK_HOUR/,
    );
  });

  it('keeps code behind sign-in but lets webhooks through', async () => {
    const { app } = await setup(
      {},
      {
        AUTH_USERS: 'a@acme.test:scrypt$16384$8$1$c2FsdA$aGFzaA',
        AUTH_SESSION_SECRET: 's'.repeat(40),
      },
    );
    expect((await app.inject({ url: '/api/git/repo?repo=acme/shop' })).statusCode).toBe(401);
    const hook = await app.inject({
      method: 'POST',
      url: '/api/git/webhook',
      payload: '{}',
      headers: {
        'content-type': 'application/json',
        'x-gitea-event': 'push',
        'x-gitea-signature': 'bad',
      },
    });
    expect(hook.statusCode).toBe(401); // reached the route, refused by the signature check
    expect(hook.json().message).toBe('Bad signature');
  });
});
