// Bundles the server (and the workspace packages it imports, which ship as
// TypeScript source) into a single ESM file. Database drivers and other
// third-party packages stay external and are resolved from node_modules.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((d) => !d.startsWith('@archlens/'));

await build({
  entryPoints: [
    'src/main.ts',
    'src/seed-cli.ts',
    // stdio MCP server, usable with `docker compose exec -T server node dist/mcp.js`
    { in: '../../packages/mcp/src/cli.ts', out: 'mcp' },
  ],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: [...external, 'kysely', 'idb'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: 'info',
});
