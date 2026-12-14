import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  parseExportDocument,
  parseRepoUrl,
  planSync,
  resolveSource,
  sourceFromInput,
  toExportDocument,
  toSyncSpec,
  webUrl,
} from '../src';

describe('parseRepoUrl', () => {
  it('reads GitHub shorthand, URLs, .git and SSH', () => {
    for (const s of [
      'acme/shop',
      'https://github.com/acme/shop',
      'https://github.com/acme/shop.git',
      'git@github.com:acme/shop.git',
      'github.com/acme/shop/',
    ]) {
      expect(parseRepoUrl(s)).toMatchObject({
        baseUrl: 'https://github.com',
        owner: 'acme',
        name: 'shop',
        kind: 'github',
      });
    }
  });
  it('reads links into a folder on GitHub, Gitea and GitLab', () => {
    expect(parseRepoUrl('https://github.com/acme/shop/tree/main/services/api')).toMatchObject({
      ref: 'main',
      path: 'services/api',
      kind: 'github',
    });
    expect(
      parseRepoUrl('https://git.example.com/acme/shop/src/branch/develop/api/src'),
    ).toMatchObject({
      baseUrl: 'https://git.example.com',
      ref: 'develop',
      path: 'api/src',
      kind: 'gitea',
    });
    expect(parseRepoUrl('https://gitlab.com/group/sub/shop/-/tree/main/api')).toMatchObject({
      owner: 'group/sub',
      name: 'shop',
      ref: 'main',
      path: 'api',
      kind: 'gitlab',
    });
  });
  it('rejects things that are not repositories', () => {
    expect(parseRepoUrl('')).toBeNull();
    expect(parseRepoUrl('https://github.com/acme')).toBeNull();
    expect(parseRepoUrl('ftp://x/a/b')).toBeNull();
  });
  it('builds web links per provider', () => {
    const r = parseRepoUrl('https://git.example.com/acme/shop')!;
    expect(webUrl(r, 'gitea', 'main', 'api/x.ts', true)).toBe(
      'https://git.example.com/acme/shop/src/branch/main/api/x.ts',
    );
    expect(webUrl(r, 'github', 'main', 'api/x.ts', true)).toBe(
      'https://git.example.com/acme/shop/blob/main/api/x.ts',
    );
    expect(webUrl(r, 'github', '', '')).toBe('https://git.example.com/acme/shop');
  });
  it('turns pasted links into bindings', () => {
    expect(sourceFromInput('https://github.com/acme/shop/tree/main/api/')).toEqual({
      repo: 'https://github.com/acme/shop',
      ref: 'main',
      path: 'api',
    });
  });
});

describe('resolveSource', () => {
  const s = buildDemoLandscape();
  const byName = (n: string) => s.objects.find((o) => o.name === n)!;
  it('suggests the repository of a pipeline that ships the object or a parent', () => {
    const r = resolveSource(s, byName('Order Service').id)!;
    expect(r.from).toBe('pipeline');
    expect(r.repo).toBe('https://github.com/example/webshop-api');
    expect(r.pipelineName).toBeTruthy();
  });
  it('prefers its own binding, then a parent’s', () => {
    const t = structuredClone(s);
    const api = t.objects.find((o) => o.name === 'API')!;
    api.source = { repo: 'https://github.com/acme/shop', ref: '', path: 'api' };
    expect(resolveSource(t, api.id)).toMatchObject({ from: 'own', path: 'api' });
    const comp = t.objects.find((o) => o.name === 'Order Service')!;
    expect(resolveSource(t, comp.id)).toMatchObject({ from: 'inherited', objectId: api.id });
    expect(resolveSource(t, t.objects.find((o) => o.name === 'Customer')!.id)).toBeNull();
  });
});

describe('source in sync and export', () => {
  it('sets a binding by sync and round-trips it through toSyncSpec', () => {
    const s = buildDemoLandscape();
    const plan = planSync(s, {
      systems: [
        {
          name: 'Webshop',
          apps: [{ name: 'API', source: { repo: 'https://github.com/acme/shop', path: '/api/' } }],
        },
      ],
    });
    expect(plan.operations).toEqual([
      expect.objectContaining({
        op: 'updateObject',
        patch: { source: { repo: 'https://github.com/acme/shop', ref: '', path: 'api' } },
      }),
    ]);
    const t = structuredClone(s);
    t.objects.find((o) => o.name === 'API')!.source = {
      repo: 'https://github.com/acme/shop',
      ref: '',
      path: 'api',
    };
    expect(planSync(t, toSyncSpec(t)).operations).toEqual([]);
  });
  it('upgrades v6 exports: objects get an empty binding', () => {
    const doc = toExportDocument(buildDemoLandscape()) as unknown as Record<string, unknown>;
    doc.version = 6;
    for (const o of doc.objects as Record<string, unknown>[]) delete o.source;
    const up = parseExportDocument(doc);
    expect(up.objects.every((o) => o.source.repo === '')).toBe(true);
  });
});
