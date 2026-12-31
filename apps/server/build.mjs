// Bundles the server with everything it needs, so the image has no node_modules and nothing is installed for it.
import { rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: [
    'src/main.ts',
    'src/seed-cli.ts',
    'src/hash-password.ts',
    // stdio MCP server, usable with `docker compose exec -T server node dist/mcp.js`
    { in: '../../packages/mcp/src/cli.ts', out: 'mcp' },
  ],
  outdir: 'dist',
  bundle: true,
  // What is loaded on first use (database drivers, the MCP tools) goes in its own chunk.
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  // pg looks for this faster driver in C and does without it.
  external: ['pg-native'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: 'info',
});
