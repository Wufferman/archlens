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
  await page.getByRole('button', { name: 'Sign in with email' }).click();
  await expect(page.getByTestId('node-Webshop')).toBeVisible({ timeout: 20_000 });
  await context.clearCookies();
  await page.getByRole('button', { name: /^Add System/ }).click(); // writes to the API
  await expect(page.getByText('Your session has ended. Please sign in again.')).toBeVisible();
});
