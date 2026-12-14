// A tiny stand-in for the GitHub REST API with one repository, acme/webshop, for the e2e tests.
// The full-stack server reads it through GITHUB_API_URL; the in-browser demo gets the same
// answers through page.route (see the "code" test in smoke.spec.ts).
import { createServer } from 'node:http';

export const FILES = {
  'README.md': '# Webshop\n\nThe **demo** shop.\n',
  'docker-compose.yml': [
    'services:',
    '  api:',
    '    build: ./services/api',
    '    environment:',
    '      DATABASE_URL: postgres://order-db:5432/shop',
    '  order-db:',
    '    image: postgres:16',
    '',
  ].join('\n'),
  'services/api/README.md':
    '# API\n\nServes the shop.\n\n- Orders\n- Payments\n\n```sh\npnpm start\n```\n',
  'services/api/package.json': JSON.stringify(
    {
      name: 'api',
      scripts: { start: 'node dist/main.js' },
      dependencies: { fastify: '^5', pg: '^8' },
    },
    null,
    2,
  ),
  'services/api/src/orders/order-service.ts':
    "import { charge } from '../payments/charge';\nexport const placeOrder = () => charge();\n",
  'services/api/src/orders/repo.ts': 'export const orders = [];\n',
  'services/api/src/payments/charge.ts': 'export const charge = () => 42;\n',
  'services/api/src/payments/refund.ts':
    "import { orders } from '../orders/repo';\nexport const refund = () => orders;\n",
  'services/api/src/catalog/search.ts': 'export const search = () => [];\n',
  'services/api/src/catalog/products.ts':
    "import { orders } from '../orders/repo';\nexport const products = orders;\n",
};
const SHA = 'c0ffee1234567890c0ffee1234567890c0ffee12';

/** The answer to one GitHub API request: { status, body }. */
export function githubAnswer(pathname) {
  const base = '/repos/acme/webshop';
  if (!pathname.startsWith(base)) return { status: 404, body: { message: 'Not Found' } };
  const p = pathname.slice(base.length);
  if (p === '' || p === '/')
    return {
      status: 200,
      body: {
        default_branch: 'main',
        private: false,
        description: 'The demo shop',
        html_url: 'https://github.com/acme/webshop',
      },
    };
  if (p === '/commits')
    return {
      status: 200,
      body: [
        {
          sha: SHA,
          html_url: `https://github.com/acme/webshop/commit/${SHA}`,
          commit: {
            message: 'Add the catalog\n\nDetails',
            author: { name: 'Ada', date: '2026-01-02T10:00:00Z' },
          },
        },
      ],
    };
  if (p === '/pulls') return { status: 200, body: [] };
  if (p === `/git/trees/${SHA}`)
    return {
      status: 200,
      body: {
        sha: SHA,
        truncated: false,
        tree: Object.entries(FILES).map(([path, t]) => ({ path, type: 'blob', size: t.length })),
      },
    };
  if (p.startsWith('/contents')) {
    const path = decodeURIComponent(p.slice('/contents'.length)).replace(/^\/+|\/+$/g, '');
    if (FILES[path] !== undefined)
      return {
        status: 200,
        body: {
          name: path.split('/').at(-1),
          path,
          type: 'file',
          size: FILES[path].length,
          sha: 'f',
          content: Buffer.from(FILES[path]).toString('base64'),
          encoding: 'base64',
        },
      };
    const prefix = path ? `${path}/` : '';
    const entries = new Map();
    for (const f of Object.keys(FILES)) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.slice(prefix.length);
      const name = rest.split('/')[0];
      const isDir = rest.includes('/');
      entries.set(name, {
        name,
        path: prefix + name,
        type: isDir ? 'dir' : 'file',
        size: isDir ? 0 : FILES[f].length,
        sha: 's',
      });
    }
    if (entries.size) return { status: 200, body: [...entries.values()] };
  }
  return { status: 404, body: { message: 'Not Found' } };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').at(-1))) {
  const port = Number(process.env.MOCK_GITHUB_PORT ?? 3104);
  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/health') return res.end('ok');
    const { status, body } = githubAnswer(url.pathname);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }).listen(port, () => console.log(`mock GitHub API on ${port}`));
}
