import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

mkdirSync('docs/screenshots', { recursive: true });
test.describe.configure({ mode: 'serial' });

const node = (page: Page, name: string) => page.getByTestId(`node-${name}`);
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `docs/screenshots/${test.info().project.name}-${name}.png` });

async function openHome(page: Page) {
  await page.goto('./');
  await expect(node(page, 'Webshop')).toBeVisible({ timeout: 20_000 });
}

async function zoomInto(page: Page, name: string) {
  await node(page, name)
    .getByRole('button', { name: `Zoom into ${name}` })
    .click();
  await expect(page.getByTestId('breadcrumbs')).toContainText(name);
}

test('loads the seeded webshop on the context diagram with lifted connections', async ({
  page,
}) => {
  await openHome(page);
  await expect(page.getByTestId('breadcrumbs')).toContainText('Context');
  for (const n of ['Customer', 'Support Agent', 'Payment Provider', 'Email Service'])
    await expect(node(page, n)).toBeVisible();
  // lifted (implied) connection from an app inside Webshop to the external payment provider
  await expect(page.getByTestId('edge-label-Charges the card')).toBeVisible();
  if (test.info().project.name === 'demo')
    await expect(page.getByTestId('demo-banner')).toBeVisible();
  else await expect(page.getByTestId('demo-banner')).toHaveCount(0);
  await page.waitForTimeout(400);
  await shot(page, 'context');
});

test('white labeling: name, logo, favicon and colour come from branding.json', async ({ page }) => {
  const logo =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#0f766e"/></svg>';
  await page.route('**/branding.json', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        name: 'Acme Architecture',
        primaryColor: '#0f766e',
        logoUrl: `data:image/svg+xml,${encodeURIComponent(logo)}`,
      }),
    }),
  );
  await openHome(page);
  await expect(page.getByTestId('brand-name')).toHaveText('Acme Architecture');
  await expect(page).toHaveTitle('Acme Architecture');
  await expect(page.locator('img[data-testid="brand-logo"]')).toBeVisible();
  const brand = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--brand').trim(),
  );
  expect(brand).toBe('#0f766e');
  const favicon = await page.locator('link[rel="icon"]').getAttribute('href');
  expect(favicon).toContain('data:image/svg+xml');
  // A renamed product does not show the archlens author's coffee link.
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await expect(page.getByTestId('support-open')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await shot(page, 'white-label');
});

test('delivery view shows repositories, pipelines, environments and what they talk to', async ({
  page,
}) => {
  await openHome(page);
  await page.getByRole('navigation', { name: 'Views' }).getByText('Delivery').click();
  const prod = page.getByTestId('env-Production');
  await expect(prod).toBeVisible();
  await expect(prod.getByTestId('runs-Web App')).toContainText('shop.example.com');
  await expect(prod.getByTestId('talks-Payment Provider')).toContainText('api.payments.example');
  await expect(page.getByTestId('env-Staging').getByTestId('talks-Payment Provider')).toContainText(
    'sandbox.payments.example',
  );
  await expect(page.getByTestId('pipeline-Backend CI/CD')).toContainText('Payment Worker');
  // CI and CD can be different systems: GitHub Actions builds, Argo CD deploys
  const backend = page.getByTestId('pipeline-Backend CI/CD');
  await expect(backend.getByTestId('system-CI')).toContainText('GitHub Actions');
  await expect(backend.getByTestId('system-CD')).toContainText('Argo CD');
  await expect(page.getByTestId('repo-github.com/example/infrastructure')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1180 });
  await page.waitForTimeout(300);
  await shot(page, 'delivery');
  await page.setViewportSize({ width: 1440, height: 900 });

  // add an environment and a pipeline that deploys to it
  await page.getByRole('button', { name: '+ Environment' }).click();
  await page.getByLabel('Environment name').fill('QA');
  await page.getByRole('button', { name: 'Add environment' }).click();
  await expect(page.getByTestId('env-QA')).toBeVisible();
  await page.getByRole('button', { name: '+ Pipeline' }).first().click();
  await page.getByLabel('Pipeline name').fill('Nightly');
  await page.getByLabel('Repository').fill('https://github.com/example/nightly');
  await page.getByLabel('CI system').fill('Jenkins');
  await page.getByLabel('CD system').fill('Octopus Deploy');
  await page.getByRole('dialog').getByText('Payment Worker').click();
  await page.getByRole('button', { name: 'Add pipeline' }).click();
  await expect(page.getByTestId('pipeline-Nightly').getByTestId('system-CD')).toContainText(
    'Octopus Deploy',
  );
  await expect(page.getByTestId('env-QA').getByTestId('runs-Payment Worker')).toBeVisible();

  // deployment details for an external service in one environment
  await page.getByTestId('env-QA').getByTestId('talks-Payment Provider').click();
  await page.getByLabel('URL').fill('https://qa.payments.example');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('env-QA').getByTestId('talks-Payment Provider')).toContainText(
    'qa.payments.example',
  );
  await page.reload();
  await expect(page.getByTestId('env-QA').getByTestId('talks-Payment Provider')).toContainText(
    'qa.payments.example',
    { timeout: 20_000 },
  );
  // back to the diagrams
  await page.getByRole('navigation', { name: 'Views' }).getByText('Diagrams').click();
  await expect(node(page, 'Webshop')).toBeVisible();
});

test('infrastructure: where things run, what-if failures and single points of failure', async ({
  page,
}) => {
  await openHome(page);
  await page.getByRole('navigation', { name: 'Views' }).getByText('Infrastructure').click();
  const nas = page.getByTestId('host-Office NAS');
  await expect(nas).toBeVisible();
  // nested: Docker runs inside the NAS
  await expect(nas.getByTestId('host-NAS Docker')).toContainText('Docker Compose');
  await expect(page.getByTestId('host-Hosting provider')).toContainText('IIS');
  await expect(
    page.getByRole('region', { name: 'Environment Production' }).getByText('Message broker VM'),
  ).toBeVisible();
  await expect(page.getByTestId('risk-Message broker VM')).toContainText('single point of failure');

  // what if the broker VM goes down?
  await page.getByRole('button', { name: 'What if Message broker VM goes down?' }).click();
  const panel = page.getByRole('complementary', { name: 'What if' });
  await expect(page.getByTestId('impact-summary')).toContainText('If Message broker VM goes down');
  await expect(panel).toContainText('Order processing');
  await expect(page.getByTestId('host-Message broker VM')).toContainText('down');
  await page.setViewportSize({ width: 1440, height: 1180 });
  await page.waitForTimeout(300);
  await shot(page, 'infrastructure');
  await page.setViewportSize({ width: 1440, height: 900 });

  // slowness: the queue is asynchronous, so its users get a backlog instead of slowing down
  await page.getByRole('button', { name: 'slows down' }).click();
  await expect(page.getByTestId('impact-summary')).toContainText('slows down');
  await expect(panel).toContainText('work queues up');
  await page.getByRole('button', { name: 'Close what-if' }).click();

  // add a second broker in production: the VM is no longer a single point of failure
  await page.getByRole('button', { name: '+ Host' }).click();
  await page.getByLabel('Host name').fill('Backup broker');
  await page.getByLabel('Host kind').selectOption('vm');
  await page.getByLabel('Environment', { exact: true }).selectOption({ label: 'Production' });
  await page.getByRole('dialog').getByText('Order Queue').click();
  await page.getByRole('button', { name: 'Add host' }).click();
  await expect(page.getByTestId('host-Backup broker')).toContainText('Order Queue');
  await expect(page.getByTestId('risk-Message broker VM')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('host-Backup broker')).toBeVisible({ timeout: 20_000 });

  // delete it again
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Edit Backup broker' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('host-Backup broker')).toHaveCount(0);
  await expect(page.getByTestId('risk-Message broker VM')).toBeVisible();
});

test('AI assistant: prompt, paste an answer, preview and apply it', async ({ page }) => {
  await openHome(page);
  await page.getByRole('button', { name: '✦ AI' }).click();
  await expect(page.getByTestId('ai-prompt')).toContainText('Webshop');
  await expect(page.getByTestId('ai-prompt')).toContainText('"Payment Worker"');
  await page.getByRole('button', { name: '2 · Apply answer' }).click();
  const answer = {
    systems: [
      {
        name: 'Search',
        description: 'Product search',
        apps: [{ name: 'Indexer', technologies: ['OpenSearch'] }],
      },
    ],
    connections: [
      { from: 'Webshop/API', to: 'Search/Indexer', description: 'Queries', technology: 'HTTPS' },
    ],
  };
  await page
    .getByLabel('AI answer')
    .fill(`Here you go:\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``);
  await page.getByRole('button', { name: 'Preview changes' }).click();
  const preview = page.getByTestId('sync-preview');
  await expect(preview).toContainText('+ system Search');
  await expect(preview).toContainText('+ connection Webshop/API → Search/Indexer');
  await shot(page, 'ai-assistant');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText(/Applied 3 change/)).toBeVisible();
  await page.getByRole('button', { name: 'Connect via MCP' }).click();
  if (test.info().project.name === 'demo') {
    await expect(page.getByRole('dialog')).toContainText('in-browser demo');
  } else {
    await expect(page.getByTestId('mcp-url')).toContainText('/mcp');
  }
  await page.keyboard.press('Escape');
  await expect(node(page, 'Search')).toBeVisible();
  await page.reload();
  await expect(node(page, 'Search')).toBeVisible({ timeout: 20_000 });
});

test('MCP endpoint answers through the web proxy', async ({ page, request }) => {
  test.skip(test.info().project.name === 'demo', 'no server in the static demo');
  await page.goto('./');
  const url = new URL('mcp', page.url()).toString();
  const headers = { accept: 'application/json, text/event-stream' };
  const r = await request.post(url, {
    headers,
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_delivery', arguments: { landscape: 'Webshop' } },
    },
  });
  expect(r.ok()).toBe(true);
  const body = await r.json();
  expect(body.result.content[0].text).toContain('Production');
});

test('drills down from context to apps to components', async ({ page }) => {
  await openHome(page);
  await zoomInto(page, 'Webshop');
  for (const n of ['Web App', 'API', 'Order DB', 'Payment Worker'])
    await expect(node(page, n)).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'app-diagram');
  await zoomInto(page, 'API');
  await expect(node(page, 'Order Service')).toBeVisible();
  await expect(page.getByTestId('breadcrumbs')).toContainText('Webshop');
  await page.waitForTimeout(400);
  await shot(page, 'component-diagram');
  // breadcrumb back up
  await page.getByTestId('breadcrumbs').getByRole('button', { name: 'Context' }).click();
  await expect(node(page, 'Webshop')).toBeVisible();
});

test('renaming an object on one diagram updates every other diagram', async ({ page }) => {
  await openHome(page);
  await zoomInto(page, 'Webshop');
  await node(page, 'Customer').dblclick();
  const input = page.getByLabel('Object name');
  await input.fill('Shopper');
  await input.press('Enter');
  await expect(node(page, 'Shopper')).toBeVisible();
  await page.getByTestId('breadcrumbs').getByRole('button', { name: 'Context' }).click();
  await expect(node(page, 'Shopper')).toBeVisible();
  await expect(page.getByTestId('tree-Shopper')).toBeVisible();
  // edits survive a reload, and the deep link survives too
  await page.reload();
  await expect(node(page, 'Shopper')).toBeVisible({ timeout: 20_000 });
  // undo the rename through the side panel for the next tests
  await node(page, 'Shopper').click();
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Customer');
  await name.press('Enter');
  await expect(node(page, 'Customer')).toBeVisible();
});

test('creates a system, zooms in, adds an app and a store and connects them', async ({ page }) => {
  await openHome(page);
  await page.getByTestId('add-system').click();
  const input = page.getByLabel('Object name');
  await input.fill('Billing');
  await input.press('Enter');
  await expect(node(page, 'Billing')).toBeVisible();
  await zoomInto(page, 'Billing');
  await expect(page.getByText('This diagram is empty')).toBeVisible();
  await page.getByTestId('add-app').click();
  await page.getByLabel('Object name').fill('Billing API');
  await page.getByLabel('Object name').press('Enter');
  await page.getByTestId('add-store').click();
  await page.getByLabel('Object name').fill('Invoices DB');
  await page.getByLabel('Object name').press('Enter');
  await expect(node(page, 'Invoices DB')).toBeVisible();
  // close the side panel (new objects are placed next to, never on top of, existing ones)
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('object-panel')).toHaveCount(0);
  const db = node(page, 'Invoices DB');
  // drag from the API's right handle onto the store
  const api = node(page, 'Billing API');
  await api.hover();
  const handle = api.locator('.react-flow__handle-right');
  const hb = (await handle.boundingBox())!;
  const tb = (await db.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByTestId('connection-panel')).toBeVisible();
  await page.getByLabel('Connection description').fill('Stores invoices in');
  await page.getByLabel('Connection description').press('Enter');
  await expect(page.getByTestId('edge-label-Stores invoices in')).toBeVisible();
  await shot(page, 'new-system');
  // the context diagram now shows nothing new between Billing and others, but the tree has it all
  await expect(page.getByTestId('tree-Invoices DB')).toBeVisible();
  // undo removes the connection, redo restores it
  await page.keyboard.press('Escape');
  await page.getByTestId('undo').click();
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('edge-label-Stores invoices in')).toHaveCount(0);
  await page.getByTestId('redo').click();
  await page.getByTestId('redo').click();
  await expect(page.getByTestId('edge-label-Stores invoices in')).toBeVisible();
});

test('plays a flow step by step', async ({ page }) => {
  await openHome(page);
  await page.getByTestId('play-flow-pill').click();
  await expect(page.getByTestId('flow-player')).toContainText('step 1 of 4');
  await expect(page.getByTestId('flow-step-text')).toContainText('checks out');
  await page.getByRole('button', { name: 'Next step' }).click();
  await expect(page.getByTestId('flow-player')).toContainText('step 2 of 4');
  await expect(page.getByTestId('flow-step-text')).toContainText('charges the card');
  await page.waitForTimeout(300);
  await shot(page, 'flow');
  await page.getByRole('button', { name: 'Previous step' }).click();
  await expect(page.getByTestId('flow-player')).toContainText('step 1 of 4');
});

test('exports SVG, PNG and JSON', async ({ page }) => {
  await openHome(page);
  for (const [id, ext] of [
    ['export-svg', '.svg'],
    ['export-png', '.png'],
  ] as const) {
    const dl = page.waitForEvent('download');
    await page.getByTestId(id).click();
    expect((await dl).suggestedFilename()).toMatch(new RegExp(`\\${ext}$`));
  }
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).first().click();
  const file = await dl;
  expect(file.suggestedFilename()).toMatch(/\.archlens\.json$/);
  const path = await file.path();
  const doc = JSON.parse(await (await import('node:fs/promises')).readFile(path!, 'utf8'));
  expect(doc.format).toBe('archlens.landscape');
});

test('buy me a coffee: quiet link, one gentle card after real use, QR that loads', async ({
  page,
}) => {
  await openHome(page);
  await page.getByRole('link', { name: /home$/ }).click();
  await expect(page.getByRole('heading', { name: /landscapes/i })).toBeVisible();
  await page.locator('footer').getByTestId('support-open').click();
  const qr = page.getByTestId('support-qr');
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100);
  await expect(page.getByTestId('support-link')).toHaveAttribute(
    'href',
    /^https:\/\/www\.paypal\.me\/jeffstampe$/,
  );
  await page.keyboard.press('Escape');

  await openHome(page);
  const exportJson = async () => {
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).first().click();
    await dl;
  };
  await exportJson();
  await expect(page.getByTestId('support-nudge')).toHaveCount(0); // not after the first use
  await exportJson();
  await expect(page.getByTestId('support-nudge')).toBeVisible();
  await page.waitForTimeout(250);
  await shot(page, 'support-nudge');
  await page.getByTestId('support-nudge').getByRole('button', { name: 'Show the QR code' }).click();
  await expect(page.getByTestId('support-qr')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'support-dialog');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('support-nudge')).toHaveCount(0);
  // Answered once: never again.
  await page.reload();
  await expect(node(page, 'Webshop')).toBeVisible();
  await exportJson();
  await exportJson();
  await page.waitForTimeout(200);
  await expect(page.getByTestId('support-nudge')).toHaveCount(0);
});

test('read-only share view has no editing UI and survives reload', async ({ page }) => {
  await openHome(page);
  await zoomInto(page, 'Webshop');
  const url = page.url();
  const diagramId = url.split('/d/')[1]!;
  await page.goto(`./${test.info().project.name === 'demo' ? '#' : ''}/view/${diagramId}`);
  await expect(page.getByTestId('read-only-view')).toBeVisible({ timeout: 20_000 });
  await expect(node(page, 'API')).toBeVisible();
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  await page.reload();
  await expect(node(page, 'API')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'read-only');
});

test('dark mode', async ({ page }) => {
  await openHome(page);
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await zoomInto(page, 'Webshop');
  await page.waitForTimeout(400);
  await shot(page, 'dark');
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
});

test('demo: reset restores the seed', async ({ page }) => {
  test.skip(test.info().project.name !== 'demo', 'demo mode only');
  await openHome(page);
  await node(page, 'Customer').dblclick();
  await page.getByLabel('Object name').fill('Changed');
  await page.getByLabel('Object name').press('Enter');
  await expect(node(page, 'Changed')).toBeVisible();
  await page.reload();
  await expect(node(page, 'Changed')).toBeVisible({ timeout: 20_000 });
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Reset demo' }).click();
  await expect(node(page, 'Customer')).toBeVisible({ timeout: 20_000 });
  await expect(node(page, 'Changed')).toHaveCount(0);
});

test('phone: every page fits the screen, actions fold into a menu, panels become sheets', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  const fits = async () => {
    const [scroll, inner] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ]);
    expect(scroll).toBeLessThanOrEqual(inner);
  };
  await fits();
  await node(page, 'Webshop').click();
  await expect(page.getByRole('complementary').getByText('Name')).toBeVisible();
  await shot(page, 'phone-diagram');
  await page.getByTestId('more-actions').click();
  await expect(page.getByRole('menu').getByText('Export JSON')).toBeVisible();
  await shot(page, 'phone-menu');
  await page.keyboard.press('Escape');
  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('link', { name: 'Infra' })
    .click();
  await expect(page.getByTestId('host-Production cluster')).toBeVisible();
  await fits();
  await shot(page, 'phone-infrastructure');
  await page
    .getByRole('navigation', { name: 'Views' })
    .getByRole('link', { name: 'Delivery' })
    .click();
  await expect(page.getByRole('region', { name: 'Environments' })).toBeVisible();
  await fits();
});

test('live collaboration: two people see each other, their edits and selections', async ({
  browser,
  page,
}) => {
  // Full-stack: two separate browsers (separate people). Demo: two tabs of one browser.
  const demo = test.info().project.name === 'demo';
  const otherContext = demo ? null : await browser.newContext();
  const other = demo ? await page.context().newPage() : await otherContext!.newPage();
  await openHome(page);
  await other.goto(page.url());
  await expect(node(other, 'Webshop')).toBeVisible({ timeout: 20_000 });

  // Each sees the other's avatar next to their own.
  await expect(page.getByTestId('presence').getByRole('button')).toHaveCount(2);
  await expect(other.getByTestId('presence').getByRole('button')).toHaveCount(2);

  // The other person selects Webshop: it is outlined with their name on this screen.
  await node(other, 'Webshop').click();
  await expect(page.getByTestId('peer-selection-Webshop')).toBeVisible();

  // ... and renames it: this screen updates without a reload.
  const name = other.getByRole('complementary').getByLabel('Name');
  await name.fill('Webshop Live');
  await name.press('Enter');
  await expect(node(page, 'Webshop Live')).toBeVisible();
  await shot(page, 'live-collaboration');

  // Undo it on this screen (as a normal edit), and the other screen follows.
  await node(page, 'Webshop Live').click();
  const mine = page.getByRole('complementary').getByLabel('Name');
  await mine.fill('Webshop');
  await mine.press('Enter');
  await expect(node(other, 'Webshop')).toBeVisible();

  // When they leave, their avatar goes away.
  await other.close();
  await expect(page.getByTestId('presence').getByRole('button')).toHaveCount(1, {
    timeout: 20_000,
  });
  await otherContext?.close();
});
