import { describe, expect, it } from 'vitest';
import { SnapshotBuilder } from '@archlens/model';
import {
  createGitService,
  GITHUB_COM,
  imageItem,
  inventoryFilesToRead,
  inventoryOf,
  inventoryOfFile,
  technologyItem,
  toCycloneDx,
  versionOfTag,
} from '../src';

const purls = (path: string, text: string) => inventoryOfFile(path, text).map((i) => i.purl);

describe('inventory parsers', () => {
  it('reads npm lockfiles without dev dependencies', () => {
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'shop' },
        'node_modules/lodash': { version: '4.17.20' },
        'node_modules/@acme/ui': { version: '1.0.0' },
        'node_modules/vitest': { version: '4.0.0', dev: true },
        'packages/x': { version: '0.0.1', link: true },
      },
    });
    expect(purls('package-lock.json', lock)).toEqual([
      'pkg:npm/lodash@4.17.20',
      'pkg:npm/%40acme/ui@1.0.0',
    ]);
  });

  it('reads pnpm (v6 and v9) and yarn lockfiles', () => {
    const v6 =
      "lockfileVersion: '6.0'\npackages:\n\n  /lodash@4.17.21:\n    resolution: {}\n  /@babel/core@7.24.0(supports-color@8.1.1):\n    resolution: {}\n";
    expect(purls('pnpm-lock.yaml', v6)).toEqual([
      'pkg:npm/lodash@4.17.21',
      'pkg:npm/%40babel/core@7.24.0',
    ]);
    const v9 =
      "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      minimist:\n        specifier: ^1\n        version: 1.2.5\npackages:\n\n  minimist@1.2.5:\n    resolution: {}\n";
    expect(purls('pnpm-lock.yaml', v9)).toEqual(['pkg:npm/minimist@1.2.5']);
    const yarn =
      '"@babel/core@^7.0.0", "@babel/core@^7.1.0":\n  version "7.1.0"\n  resolved "x"\n\nlodash@^4:\n  version "4.17.15"\n';
    expect(purls('yarn.lock', yarn)).toEqual([
      'pkg:npm/%40babel/core@7.1.0',
      'pkg:npm/lodash@4.17.15',
    ]);
  });

  it('reads Python, Go, .NET, Java, Rust, PHP and Ruby', () => {
    expect(
      purls('requirements.txt', 'Django==4.2.1  # web\nrequests>=2\nPyYAML[extra]==6.0\n'),
    ).toEqual(['pkg:pypi/django@4.2.1', 'pkg:pypi/pyyaml@6.0']);
    expect(
      purls(
        'go.mod',
        'module github.com/acme/x\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0\n\tgolang.org/x/net v0.10.0 // indirect\n)\n',
      ),
    ).toEqual([
      'pkg:golang/github.com/gin-gonic/gin@v1.9.0',
      'pkg:golang/golang.org/x/net@v0.10.0',
    ]);
    expect(
      purls(
        'Api.csproj',
        '<PackageReference Include="Newtonsoft.Json" Version="12.0.1" />\n<PackageReference Include="X" Version="[1,2)" />',
      ),
    ).toEqual(['pkg:nuget/Newtonsoft.Json@12.0.1']);
    const pom =
      '<dependencies><dependency><groupId>org.apache.logging.log4j</groupId><artifactId>log4j-core</artifactId><version>2.14.1</version></dependency><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13</version><scope>test</scope></dependency><dependency><groupId>a</groupId><artifactId>b</artifactId><version>${v}</version></dependency></dependencies>';
    expect(purls('pom.xml', pom)).toEqual(['pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1']);
    const cargo =
      '[[package]]\nname = "app"\nversion = "0.1.0"\n\n[[package]]\nname = "serde"\nversion = "1.0.100"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n';
    expect(purls('Cargo.lock', cargo)).toEqual(['pkg:cargo/serde@1.0.100']);
    expect(
      purls(
        'composer.lock',
        JSON.stringify({ packages: [{ name: 'guzzlehttp/guzzle', version: 'v7.4.0' }] }),
      ),
    ).toEqual(['pkg:composer/guzzlehttp/guzzle@7.4.0']);
    expect(
      purls(
        'Gemfile.lock',
        'GEM\n  remote: https://rubygems.org/\n  specs:\n    rack (2.2.3)\n      x (>= 1)\n\nPLATFORMS\n',
      ),
    ).toEqual(['pkg:gem/rack@2.2.3']);
  });

  it('reads images from Dockerfiles, compose and Kubernetes files', () => {
    const df =
      'ARG PG=16.4\nFROM node:22.11-alpine AS build\nFROM build AS test\nFROM postgres:${PG}\nFROM scratch\n';
    const items = inventoryOfFile('Dockerfile', df);
    expect(items.map((i) => i.purl)).toEqual([
      'pkg:docker/library/node@22.11-alpine',
      'pkg:docker/library/postgres@16.4',
    ]);
    expect(items[1]!.cpe).toBe('cpe:2.3:a:postgresql:postgresql:16.4:*:*:*:*:*:*:*');
    expect(items[1]!.evidence).toEqual({ file: 'Dockerfile', line: 4 });
    const compose =
      'services:\n  db:\n    image: mariadb:11.4.2\n  web:\n    image: ghcr.io/acme/web:1.2.0\n  cache:\n    image: redis\n';
    expect(purls('compose.yaml', compose)).toEqual([
      'pkg:docker/library/mariadb@11.4.2',
      'pkg:docker/acme/web@1.2.0?repository_url=ghcr.io',
      'pkg:docker/library/redis',
    ]);
    expect(
      purls(
        'k8s/web.yaml',
        'kind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - image: nginx:1.27.0\n',
      ),
    ).toEqual(['pkg:docker/library/nginx@1.27.0']);
  });

  it('gives a CPE only for a known product with a precise version', () => {
    expect(versionOfTag('16')).toBe('');
    expect(versionOfTag('1.25.3-alpine')).toBe('1.25.3');
    expect(imageItem('nginx:latest', { file: 'x' })!.cpe).toBe('');
    expect(imageItem('acme/thing:1.2.3', { file: 'x' })!.cpe).toBe('');
    expect(technologyItem('PostgreSQL 16.4')).toMatchObject({
      name: 'PostgreSQL',
      version: '16.4',
      cpe: 'cpe:2.3:a:postgresql:postgresql:16.4:*:*:*:*:*:*:*',
    });
    expect(technologyItem('Node.js 22.11.0')!.cpe).toContain('nodejs:node.js:22.11.0');
    expect(technologyItem('React')).toBeNull();
    expect(technologyItem('Acme Gateway 3.1')).toMatchObject({
      name: 'Acme Gateway',
      version: '3.1',
      cpe: '',
    });
  });

  it('picks lockfiles and image files, not tests or vendored code', () => {
    const files = inventoryFilesToRead(
      [
        'package.json',
        'package-lock.json',
        'svc/Dockerfile',
        'node_modules/x/package-lock.json',
        'test/fixtures/yarn.lock',
        'deploy/app.yaml',
        'docs/a.yaml',
        'svc/go.mod',
      ],
      '',
    );
    expect(files).toEqual(['package-lock.json', 'svc/go.mod', 'deploy/app.yaml', 'svc/Dockerfile']);
    expect(inventoryFilesToRead(['a/go.mod', 'b/go.mod'], 'a')).toEqual(['a/go.mod']);
  });

  it('survives broken files and merges duplicates', () => {
    expect(inventoryOfFile('package-lock.json', '{nope')).toEqual([]);
    const merged = inventoryOf(
      new Map([
        ['a/requirements.txt', 'flask==2.0.0\n'],
        ['b/requirements.txt', 'flask==2.0.0\n'],
      ]),
    );
    expect(merged).toHaveLength(1);
  });
});

describe('CycloneDX and the git service', () => {
  it('builds one SBOM for a landscape from linked code and model tags', async () => {
    const files: Record<string, string> = {
      'shop/package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/lodash': { version: '4.17.20' } },
      }),
      'shop/Dockerfile': 'FROM node:22.11.0\n',
      'other/go.mod': 'require github.com/x/y v1.0.0\n',
    };
    const fetchFn = (async (input: string | URL) => {
      const p = new URL(String(input)).pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (/\/repos\/acme\/gone/.test(p)) return new Response('{}', { status: 404 });
      if (p.endsWith('/commits'))
        return json([{ sha: 'sha1', html_url: '', commit: { message: '' } }]);
      if (p.endsWith('/git/trees/sha1'))
        return json({
          sha: 'sha1',
          truncated: false,
          tree: Object.keys(files).map((path) => ({ path, type: 'blob', size: 10 })),
        });
      const m = /\/contents\/(.+)$/.exec(p);
      if (m) {
        const path = decodeURIComponent(m[1]!);
        return json({
          path,
          size: 10,
          sha: 'x',
          content: Buffer.from(files[path] ?? '').toString('base64'),
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const b = new SnapshotBuilder('Shop');
    const sys = b.object('system', 'Webshop');
    const app = b.object('app', 'Storefront', {
      parentId: sys.id,
      source: { repo: 'https://github.com/acme/webshop', ref: 'main', path: 'shop' },
    });
    b.object('app', 'Inherits', { parentId: app.id });
    const db = b.object('store', 'Orders DB', {
      parentId: sys.id,
      technologies: ['PostgreSQL 16.4', 'SQL'],
    });
    b.object('app', 'Broken', {
      parentId: sys.id,
      source: { repo: 'https://github.com/acme/gone', ref: 'main', path: '' },
    });
    const svc = createGitService({ hosts: [GITHUB_COM], token: () => undefined, fetch: fetchFn });
    const { inventories, notes } = await svc.inventory(b.snapshot);
    const bom = toCycloneDx(b.snapshot.landscape, inventories, {
      notes,
      version: '1.0.0',
      serial: 'urn:uuid:x',
      now: new Date(0),
    });
    expect(bom.bomFormat).toBe('CycloneDX');
    const byObject = (id: string) =>
      bom.components.filter((c) =>
        (c.properties as { name: string; value: string }[]).some(
          (p) => p.name === 'archlens:object-id' && p.value === id,
        ),
      );
    expect(
      byObject(app.id)
        .map((c) => c.purl)
        .sort(),
    ).toEqual(['pkg:docker/library/node@22.11.0', 'pkg:npm/lodash@4.17.20']);
    expect(byObject(db.id)).toEqual([
      expect.objectContaining({
        type: 'application',
        name: 'PostgreSQL',
        version: '16.4',
        cpe: expect.stringContaining('postgresql'),
      }),
    ]);
    expect(notes.join('\n')).toContain('Broken: could not read');
    expect(JSON.stringify(bom.metadata)).toContain('could not read');
  });
});
