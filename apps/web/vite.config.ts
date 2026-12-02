import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const apiTarget = process.env.ARCHLENS_API_URL ?? 'http://localhost:3000';

/** Modules that must never reach the browser bundle (Node-only database drivers). */
export const FORBIDDEN_IN_BROWSER = [
  'pg',
  'mysql2',
  'better-sqlite3',
  'mongodb',
  'kysely',
  '@archlens/storage/node',
  'node:fs',
  'node:dns/promises',
];

/** Fails the build if anything imports a Node-only database driver (keeps demo mode honest). */
function noNodeDrivers(): Plugin {
  return {
    name: 'archlens-no-node-drivers',
    enforce: 'pre',
    resolveId(id, importer) {
      const bare = id.split('?')[0]!;
      if (FORBIDDEN_IN_BROWSER.some((f) => bare === f || bare.startsWith(`${f}/`))) {
        this.error(
          `"${bare}" must not be bundled into the web app (imported from ${importer}). Use @archlens/storage/browser.`,
        );
      }
      return null;
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [noNodeDrivers(), react(), tailwindcss()],
  server: { port: 5173, proxy: { '/api': apiTarget, '/mcp': apiTarget } },
  preview: { port: 4173, proxy: { '/api': apiTarget, '/mcp': apiTarget } },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: { manualChunks: { flow: ['@xyflow/react'] } },
    },
  },
});
