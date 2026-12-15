import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const PASSWORD = 'e2e correct horse'; // matches playwright.config.ts
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `docs/screenshots/auth-${name}.png` });

test('the app and its API require sign-in', async ({ page, request }) => {
  expect((await request.get('api/landscapes')).status()).toBe(401);
  expect((await request.get('api/health')).status()).toBe(200);
  // Agents use the API token.
  const agent = await request.get('api/landscapes', {
    headers: { authorization: 'Bearer e2e-agent-token-0123456789' },
  });
  expect(agent.status()).toBe(200);

  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Sign in to archlens' })).toBeVisible();
  await expect(page.getByTestId('login-mock')).toHaveText('Continue with Mock IdP');
  await expect(page.getByRole('button', { name: 'Sign in with email' })).toBeVisible();
  await page.waitForTimeout(200);
  await shot(page, 'login');
});

test('password sign-in, then sign out', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('Email').fill('alice@example.com');
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong email or password');

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  await expect(page.getByTestId('node-Webshop')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('user-menu').click();
  await expect(page.getByText('alice@example.com')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to archlens' })).toBeVisible();
  // The session is really gone, not just hidden.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in to archlens' })).toBeVisible();
});

test('OAuth2 / OpenID Connect sign-in returns to the page you asked for', async ({ page }) => {
  await page.goto('./landscapes');
  await page.getByTestId('login-mock').click();
  await expect(page.getByRole('heading', { name: 'Mock IdP' })).toBeVisible();
  await page.getByLabel('IdP email').fill('ada.lovelace@acme.test');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page).toHaveURL(/\/landscapes$/);
  await expect(page.getByRole('heading', { name: 'Landscapes' })).toBeVisible();
  await page.getByTestId('user-menu').click();
  await expect(page.getByText('Ada Lovelace')).toBeVisible();
  await expect(page.getByText('ada.lovelace@acme.test')).toBeVisible();
  await page.waitForTimeout(200);
  await shot(page, 'signed-in');
});

test('accounts outside the allowlist and cancelled sign-ins are refused', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('login-mock').click();
  await page.getByLabel('IdP email').fill('mallory@evil.test');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'mallory@evil.test is not allowed to sign in here',
  );
  expect(page.url()).not.toContain('auth_error'); // cleaned from the address bar

  await page.getByTestId('login-mock').click();
  await page.getByRole('button', { name: 'Deny' }).click();
  await expect(page.getByRole('alert')).toHaveText('Sign-in was cancelled');
});

test('an expired session sends you back to sign-in', async ({ page, context }) => {
  await page.goto('./');
  await page.getByLabel('Email').fill('alice@example.com');
  await page.getByLabel('Password').fill(PASSWORD);
  // The last background request after loading a landscape: once it has answered, the click
  // below is the first request to meet the expired session.
  const settled = page.waitForResponse((r) => r.url().includes('/code-activity'));
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  await expect(page.getByTestId('node-Webshop')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('presence')).toBeAttached(); // live stream connected
  await settled;
  await context.clearCookies();
  await page.getByRole('button', { name: /^Add System/ }).click(); // writes to the API
  await expect(page.getByText('Your session has ended. Please sign in again.')).toBeVisible();
});

test('roles: people get the default role (viewer) until an admin gives them one', async ({
  browser,
}) => {
  // Ada signs in through the identity provider: no role yet, so she can only look.
  const adaCtx = await browser.newContext();
  const ada = await adaCtx.newPage();
  await ada.goto('./');
  await ada.getByTestId('login-mock').click();
  await ada.getByLabel('IdP email').fill('ada.lovelace@acme.test');
  await ada.getByRole('button', { name: 'Approve' }).click();
  await expect(ada.getByTestId('node-Webshop')).toBeVisible({ timeout: 20_000 });
  await expect(ada.getByTestId('view-only')).toBeVisible();
  await expect(ada.getByRole('button', { name: /^Add System/ })).toHaveCount(0);
  await ada.getByTestId('user-menu').click();
  await expect(ada.getByTestId('my-role')).toHaveText('Role: Viewer');
  await ada.waitForTimeout(200);
  await ada.screenshot({ path: 'docs/screenshots/auth-viewer.png' });

  // Alice is an admin (AUTH_ADMINS) and makes Ada a developer.
  const aliceCtx = await browser.newContext();
  const alice = await aliceCtx.newPage();
  await alice.goto('./');
  await alice.getByLabel('Email').fill('alice@example.com');
  await alice.getByLabel('Password').fill(PASSWORD);
  await alice.getByRole('button', { name: 'Sign in with email' }).click();
  await expect(alice.getByTestId('node-Webshop')).toBeVisible({ timeout: 20_000 });
  await alice.getByTestId('user-menu').click();
  await expect(alice.getByTestId('my-role')).toHaveText('Role: Admin');
  await alice.getByRole('button', { name: 'Users and roles' }).click();
  await expect(alice.getByRole('heading', { name: 'Users and roles' })).toBeVisible();
  await expect(alice.getByLabel('Role of alice@example.com')).toBeDisabled();
  await alice.getByLabel('Role of ada.lovelace@acme.test').selectOption('developer');
  await expect(alice.getByText('ada.lovelace@acme.test is now Developer')).toBeVisible();
  await alice.waitForTimeout(300);
  await alice.screenshot({ path: 'docs/screenshots/auth-users.png' });

  await ada.reload();
  await expect(ada.getByTestId('node-Webshop')).toBeVisible({ timeout: 20_000 });
  await expect(ada.getByTestId('view-only')).toHaveCount(0);
  await expect(ada.getByRole('button', { name: /^Add System/ })).toBeVisible();
  await adaCtx.close();
  await aliceCtx.close();
});
