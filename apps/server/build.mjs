// Bundles the server (and the workspace packages it imports, which ship as
// TypeScript source) into a single ESM file. Database drivers and other
// third-party packages stay external and are resolved from node_modules.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const deps = Object.keys(pkg.dependencies);
const external = deps.filter((d) => !d.startsWith('@archlens/'));

const result = await build({
  entryPoints: [
    'src/main.ts',
    'src/seed-cli.ts',
    'src/hash-password.ts',
    // stdio MCP server, usable with `docker compose exec -T server node dist/mcp.js`
    { in: '../../packages/mcp/src/cli.ts', out: 'mcp' },
  ],
  outdir: 'dist',
  bundle: true,
  // Code loaded on first use (the MCP tools) goes in its own chunk, so the server does not load it at startup.
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  // idb is browser-only (IndexedDB adapter); it must never be reached at runtime here.
  external: [...external, 'idb'],
  metafile: true,
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: 'info',
});

// Every package left external must be resolvable in the production image, which only installs
// this package's own dependencies: fail the build instead of the container at startup.
const pkgName = (p) =>
  (p.startsWith('@') ? p.split('/').slice(0, 2) : p.split('/').slice(0, 1)).join('/');
const missing = new Set();
for (const [out, meta] of Object.entries(result.metafile.outputs)) {
  if (out.endsWith('.map')) continue;
  for (const imp of meta.imports) {
    if (!imp.external || imp.path.startsWith('node:') || imp.path === 'idb') continue;
    // Node built-ins imported without the node: prefix (the yaml package does).
    if (builtinModules.includes(pkgName(imp.path))) continue;
    if (!deps.includes(pkgName(imp.path))) missing.add(pkgName(imp.path));
  }
}
if (missing.size) {
  console.error(
    `External packages missing from apps/server dependencies: ${[...missing].join(', ')}`,
  );
  process.exit(1);
}
