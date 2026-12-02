import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dbDir = mkdtempSync(join(tmpdir(), 'archlens-e2e-'));
const SERVER_PORT = 3100;

/**
 * The smoke suite runs twice:
 *  - full-stack: API server (SQLite) + production web build served by `vite preview`
 *  - demo: the static GitHub Pages build (VITE_DEMO_MODE, base /archlens/), no server at all
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, trace: 'off' },
  projects: [
    { name: 'full-stack', use: { baseURL: 'http://localhost:4173/' } },
    { name: 'demo', use: { baseURL: 'http://localhost:4174/archlens/' } },
  ],
  webServer: [
    {
      command: `pnpm --filter @archlens/server exec tsx src/main.ts`,
      env: { PORT: String(SERVER_PORT), DB_SQLITE_PATH: join(dbDir, 'e2e.db'), LOG_LEVEL: 'warn' },
      url: `http://localhost:${SERVER_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command:
        'pnpm --filter @archlens/web exec vite build --outDir dist-e2e && pnpm --filter @archlens/web exec vite preview --outDir dist-e2e --port 4173 --strictPort',
      env: { ARCHLENS_API_URL: `http://localhost:${SERVER_PORT}` },
      url: 'http://localhost:4173/',
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command:
        'pnpm --filter @archlens/web exec vite build --outDir dist-demo && pnpm --filter @archlens/web exec vite preview --outDir dist-demo --port 4174 --strictPort',
      env: { VITE_DEMO_MODE: 'true', VITE_BASE_PATH: '/archlens/' },
      url: 'http://localhost:4174/archlens/',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
