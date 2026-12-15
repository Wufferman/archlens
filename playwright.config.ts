import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { randomBytes, scryptSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dbDir = mkdtempSync(join(tmpdir(), 'archlens-e2e-'));
const SERVER_PORT = 3100;
/** A second instance, so the connections test can connect two archlens servers. */
const PEER_SERVER_PORT = 3103;
const AUTH_SERVER_PORT = 3101;
const MOCK_OIDC_PORT = 3102;
/** Stands in for the GitHub API (e2e/mock-github.mjs). */
const MOCK_GITHUB_PORT = 3104;

/** Password of the e2e password user (e2e/auth.spec.ts uses the same value). */
const E2E_PASSWORD = 'e2e correct horse';

/** Same format as hashPassword in apps/server/src/auth/crypto.ts. */
function scryptHash(password: string) {
  const N = 2 ** 15;
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', N, 8, 1, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/**
 * The smoke suite runs twice:
 *  - full-stack: API server (SQLite) + production web build served by `vite preview`
 *  - demo: the static GitHub Pages build (VITE_DEMO_MODE, base /archlens/), no server at all
 * The auth suite runs against a second server with sign-in on: a password user plus a mock
 * OpenID Connect provider (e2e/mock-oidc.mjs), so the browser does the real redirect round trip.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // Service workers are off by default (they hide requests from page.route); the PWA test opts in.
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    trace: 'off',
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'full-stack', testMatch: /smoke/, use: { baseURL: 'http://localhost:4173/' } },
    { name: 'demo', testMatch: /smoke/, use: { baseURL: 'http://localhost:4174/archlens/' } },
    { name: 'auth', testMatch: /auth/, use: { baseURL: 'http://localhost:4175/' } },
  ],
  webServer: [
    {
      command: `pnpm --filter @archlens/server exec tsx src/main.ts`,
      env: {
        PORT: String(SERVER_PORT),
        DB_SQLITE_PATH: join(dbDir, 'e2e.db'),
        LOG_LEVEL: 'warn',
        PUBLIC_URL: `http://localhost:${SERVER_PORT}`,
        GITHUB_API_URL: `http://localhost:${MOCK_GITHUB_PORT}`,
        GIT_WEBHOOK_SECRET: 'e2e-webhook-secret-0123456789',
      },
      url: `http://localhost:${SERVER_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm --filter @archlens/server exec tsx src/main.ts`,
      env: {
        PORT: String(PEER_SERVER_PORT),
        DB_SQLITE_PATH: join(dbDir, 'e2e-peer.db'),
        LOG_LEVEL: 'warn',
        PUBLIC_URL: `http://localhost:${PEER_SERVER_PORT}`,
        INSTANCE_NAME: 'Beta',
      },
      url: `http://localhost:${PEER_SERVER_PORT}/api/health`,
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
    {
      command: 'node e2e/mock-github.mjs',
      env: { MOCK_GITHUB_PORT: String(MOCK_GITHUB_PORT) },
      url: `http://localhost:${MOCK_GITHUB_PORT}/health`,
      reuseExistingServer: false,
    },
    {
      command: 'node e2e/mock-oidc.mjs',
      env: { MOCK_OIDC_PORT: String(MOCK_OIDC_PORT) },
      url: `http://localhost:${MOCK_OIDC_PORT}/health`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @archlens/server exec tsx src/main.ts`,
      env: {
        PORT: String(AUTH_SERVER_PORT),
        DB_SQLITE_PATH: join(dbDir, 'e2e-auth.db'),
        LOG_LEVEL: 'warn',
        PUBLIC_URL: 'http://localhost:4175',
        AUTH_SESSION_SECRET: randomBytes(32).toString('hex'),
        AUTH_USERS: `alice@example.com:${scryptHash(E2E_PASSWORD)}`,
        AUTH_ADMINS: 'alice@example.com',
        AUTH_ALLOWED_DOMAINS: 'acme.test',
        AUTH_ALLOW_INSECURE_URLS: 'true', // the mock provider runs on plain http
        OAUTH_MOCK_CLIENT_ID: 'archlens-e2e',
        OAUTH_MOCK_CLIENT_SECRET: 'e2e-secret',
        OAUTH_MOCK_ISSUER: `http://localhost:${MOCK_OIDC_PORT}`,
        OAUTH_MOCK_NAME: 'Mock IdP',
        MCP_TOKEN: 'e2e-agent-token-0123456789',
      },
      url: `http://localhost:${AUTH_SERVER_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command:
        'pnpm --filter @archlens/web exec vite build --outDir dist-auth && pnpm --filter @archlens/web exec vite preview --outDir dist-auth --port 4175 --strictPort',
      env: { ARCHLENS_API_URL: `http://localhost:${AUTH_SERVER_PORT}` },
      url: 'http://localhost:4175/',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
