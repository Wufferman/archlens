import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, gzipSync } from 'node:zlib';

/** Identifies this build. The running app compares it with /version.json to spot updates. */
function buildId(): string {
  if (process.env.ARCHLENS_BUILD_ID) return process.env.ARCHLENS_BUILD_ID;
  let sha = 'dev';
  try {
    sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    /* not a git checkout (Docker build context): the timestamp alone is enough */
  }
  return `${sha}-${Date.now().toString(36)}`;
}
const BUILD_ID = buildId();

/**
 * Writes a gzip copy next to each built asset (JavaScript, CSS, SVG, JSON over 1 KB), compressed once and as hard
 * as gzip goes, so nginx sends it as is (gzip_static) instead of compressing on every request. Only `assets/`:
 * those files are named by their content and never change, while index.html, branding.json and the manifest are
 * rewritten when the container starts.
 */
function precompress(): Plugin {
  let outDir = 'dist';
  return {
    name: 'archlens-precompress',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const dir = join(outDir, 'assets');
      let files: string[];
      try {
        files = readdirSync(dir);
      } catch {
        return;
      }
      for (const f of files) {
        const path = join(dir, f);
        if (!/\.(js|css|svg|json|txt)$/.test(f) || statSync(path).size < 1024) continue;
        writeFileSync(
          `${path}.gz`,
          gzipSync(readFileSync(path), { level: constants.Z_BEST_COMPRESSION }),
        );
      }
    },
  };
}

/** Writes version.json next to index.html (served with no-cache). */
function versionFile(): Plugin {
  return {
    name: 'archlens-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ build: BUILD_ID }),
      });
    },
  };
}

/**
 * The web app manifest that makes archlens installable. URLs are relative to the manifest, so it
 * works under any base path (/ or /archlens/). Build-time branding (VITE_BRAND_NAME and
 * VITE_BRAND_PRIMARY_COLOR) is applied here; the web Docker image rewrites it from BRAND_* at
 * container start.
 */
export function webManifest(env: Record<string, string | undefined> = process.env) {
  const name = env.VITE_BRAND_NAME?.trim() || 'archlens';
  const color = env.VITE_BRAND_PRIMARY_COLOR?.trim() || '#4f46e5';
  return {
    id: './',
    name,
    short_name: name.length > 12 ? name.split(/\s+/)[0]!.slice(0, 12) : name,
    description: 'Model your software architecture with the C4 model.',
    start_url: './',
    scope: './',
    display: 'standalone',
    display_override: ['window-controls-overlay', 'standalone'],
    orientation: 'any',
    background_color: '#f8fafc',
    theme_color: color,
    categories: ['developer', 'productivity'],
    icons: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      {
        src: 'icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}

/** Serves manifest.webmanifest in dev and writes it into the build. */
function manifestFile(): Plugin {
  const body = () => JSON.stringify(webManifest(), null, 2);
  return {
    name: 'archlens-web-manifest',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split('?')[0]!.endsWith('/manifest.webmanifest')) return next();
        res.setHeader('Content-Type', 'application/manifest+json');
        res.end(body());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: body() });
    },
  };
}

/**
 * The service worker: sw-template.js with this build's id and the list of files to keep for
 * offline use (the hashed bundle). Only production builds register it.
 */
function serviceWorker(): Plugin {
  return {
    name: 'archlens-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => /^assets\/.+\.(js|css)$/.test(f));
      const template = readFileSync(new URL('./sw-template.js', import.meta.url), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template
          .replace('__BUILD_ID__', JSON.stringify(BUILD_ID))
          .replace('__PRECACHE__', JSON.stringify(files)),
      });
    },
  };
}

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
  plugins: [
    noNodeDrivers(),
    react(),
    tailwindcss(),
    versionFile(),
    manifestFile(),
    serviceWorker(),
    precompress(),
  ],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  server: { port: 5173, proxy: { '/api': apiTarget, '/mcp': apiTarget } },
  preview: { port: 4173, proxy: { '/api': apiTarget, '/mcp': apiTarget } },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: { manualChunks: { flow: ['@xyflow/react'] } },
    },
  },
});
