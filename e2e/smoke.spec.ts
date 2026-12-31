import { devices, expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { createHmac } from 'node:crypto';
// @ts-expect-error plain JavaScript test helper
import { githubAnswer } from './mock-github.mjs';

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

test('checks: a rule marks what breaks it, and colouring the boxes shows a legend', async ({
  page,
}) => {
  await openHome(page);
  await page.getByTestId('view-options').click();
  await page.getByTestId('checks-toggle').click();
  await page.getByTestId('add-rule').click();
  await page.getByTestId('rule-kind-forbid').click();
  await page.getByLabel('This: by').selectOption('object');
  await page.getByLabel('This: which').selectOption({ label: 'Webshop' });
  await page.getByLabel('must not use: by').selectOption('object');
  await page.getByLabel('must not use: which').selectOption({ label: 'Payment Provider' });
  await page.getByTestId('rule-save').click();
  await expect(page.getByTestId('rule')).toHaveCount(1);
  await expect(page.getByTestId('violation').first()).toContainText('Payment Provider');
  await expect(page.getByTestId('broken-Webshop')).toBeVisible();
  await shot(page, 'checks');
  // Clicking a finding goes to a diagram that shows it.
  await page.getByTestId('violation').first().click();
  await expect(page.getByTestId('checks-panel')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByLabel('Delete this rule').click();
  await expect(page.getByTestId('rule')).toHaveCount(0);
  await expect(page.locator('[data-testid^="broken-"]')).toHaveCount(0);

  await openHome(page);
  await page.getByTestId('view-options').click();
  await page.getByTestId('color-by').selectOption('technology');
  await expect(page.getByTestId('legend')).toBeVisible();
  await shot(page, 'colour-by');
  await page.getByTestId('color-by').selectOption('type');
  await expect(page.getByTestId('legend')).toHaveCount(0);
});

test('history: a change is shown on the diagram', async ({ page }) => {
  await openHome(page);
  await page.getByTestId('add-menu').click();
  await page.getByTestId('add-system').click();
  await expect(node(page, 'New System')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page
    .getByRole('link', { name: 'History' })
    .or(page.getByRole('button', { name: 'History' }))
    .first()
    .click();
  await page.getByTestId('show-on-diagram').click();
  await expect(page.getByTestId('changes-bar')).toContainText('+1');
  await expect(page.getByTestId('change-added-New System')).toBeVisible();
  await shot(page, 'changes-on-diagram');
  await page.getByLabel('Stop showing changes').click();
  await expect(page.getByTestId('changes-bar')).toHaveCount(0);
  await page.getByRole('button', { name: /Undo/ }).first().click();
  await expect(node(page, 'New System')).toHaveCount(0);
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
  // The landscape can be chosen once for the connection instead of on every call.
  const r = await request.post(url, {
    headers: { ...headers, 'x-archlens-landscape': 'Webshop' },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'describe_landscape', arguments: { view: 'delivery' } },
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

test('history: every change is a commit with a diff; revert and restore', async ({ page }) => {
  await openHome(page);
  await node(page, 'Webshop').click();
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Online shop');
  await name.press('Enter');
  await expect(node(page, 'Online shop')).toBeVisible();
  const views = page.getByRole('navigation', { name: 'Views' });
  await views.getByText('History').click();
  const commits = page.getByTestId('commit');
  await expect(commits.first()).toContainText('Rename system “Webshop” to “Online shop”');
  const detail = page.getByTestId('commit-detail');
  await expect(detail.getByTestId('diff-entry').first()).toContainText('Online shop');
  await page.waitForTimeout(300);
  await shot(page, 'history');

  // Revert: a new commit that undoes it.
  page.once('dialog', (d) => d.accept());
  await detail.getByRole('button', { name: 'Revert' }).click();
  await expect(commits.first()).toContainText('Revert “Rename system “Webshop” to “Online shop””');
  // Restore to before the revert: the rename is back...
  await commits.nth(1).click();
  await expect(detail).toContainText('Rename system “Webshop”');
  page.once('dialog', (d) => d.accept());
  await detail.getByRole('button', { name: 'Restore to here' }).click();
  await expect(commits.first()).toContainText('Restore to');
  await views.getByText('Diagrams').click();
  await expect(node(page, 'Online shop')).toBeVisible();
  // ...and reverting that restore puts the original name back for the next tests.
  await views.getByText('History').click();
  await expect(commits.first()).toContainText('Restore to');
  page.once('dialog', (d) => d.accept());
  await detail.getByRole('button', { name: 'Revert' }).click();
  await expect(commits.first()).toContainText('Revert “Restore to');
  await views.getByText('Diagrams').click();
  await expect(node(page, 'Webshop')).toBeVisible();
});

test('an AI agent editing over MCP shows up live, step by step, as one commit', async ({
  page,
  request,
}) => {
  test.skip(test.info().project.name === 'demo', 'needs the MCP endpoint');
  await openHome(page);
  await expect(page.getByTestId('presence')).toBeAttached(); // the live stream is connected
  const call = (id: number, name: string, args: object) =>
    request.post('mcp', {
      headers: { accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    });
  const sync = call(1, 'sync_model', {
    landscape: 'Webshop',
    spec: {
      systems: [
        { name: 'Recommendations', description: 'Suggests products' },
        { name: 'Reviews', description: 'Customer reviews' },
        { name: 'Loyalty', description: 'Points and rewards' },
      ],
    },
  });
  // People watching see the agent at work and each new system as it lands.
  await expect(page.getByTestId('agent-editing')).toBeVisible({ timeout: 10_000 });
  await expect(node(page, 'Recommendations')).toBeVisible();
  await expect(node(page, 'Recommendations').locator('[data-flash]')).toBeVisible();
  await shot(page, 'agent-live');
  expect((await sync).ok()).toBe(true);
  await expect(node(page, 'Loyalty')).toBeVisible();
  const done = await (
    await call(2, 'finish_change', { landscape: 'Webshop', message: 'Add three shop services' })
  ).json();
  expect(done.result.content[0].text).toMatch(/^Committed/);
  await expect(page.getByTestId('agent-editing')).toBeHidden({ timeout: 10_000 });
  await page.getByRole('navigation', { name: 'Views' }).getByText('History').click();
  await expect(page.getByTestId('commit').first()).toContainText('Add three shop services');
  await expect(page.getByTestId('commit').first()).toContainText('AI agent');
  // Undo the whole agent change in one go (keeps the next tests unchanged).
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('commit-detail').getByRole('button', { name: 'Revert' }).click();
  await expect(page.getByTestId('commit').first()).toContainText(
    'Revert “Add three shop services”',
  );
});

test('creates a system, zooms in, adds an app and a store and connects them', async ({ page }) => {
  await openHome(page);
  await page.getByTestId('add-menu').click();
  await page.getByTestId('add-system').click();
  const input = page.getByLabel('Object name');
  await input.fill('Billing');
  await input.press('Enter');
  await expect(node(page, 'Billing')).toBeVisible();
  await zoomInto(page, 'Billing');
  await expect(page.getByText('This diagram is empty')).toBeVisible();
  await page.getByTestId('add-menu').click();
  await page.getByTestId('add-app').click();
  await page.getByLabel('Object name').fill('Billing API');
  await page.getByLabel('Object name').press('Enter');
  await page.getByTestId('add-menu').click();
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

/** Drag with the mouse from a box's connect dot to a point. */
async function dragConnect(page: Page, from: string, side: string, to: { x: number; y: number }) {
  await page.keyboard.press('Escape'); // close the side panel: it can cover boxes
  const dot = node(page, from).getByTestId(`connect-${side}`);
  await node(page, from).hover();
  const b = (await dot.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}
const centre = async (page: Page, name: string) => {
  const b = (await node(page, name).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('connecting: dots on the selected box, guided drops, drop on empty space, or pick one', async ({
  page,
}) => {
  await openHome(page);
  // The selected box shows its connect dots without hovering (touch screens have no hover).
  await node(page, 'Support Agent').click();
  await page.mouse.move(5, 300); // away from every box
  await expect(node(page, 'Support Agent').getByTestId('connect-right')).toHaveCSS('opacity', '1');
  await expect(node(page, 'Customer').getByTestId('connect-right')).toHaveCSS('opacity', '0');

  // A new connection: its description field is ready to type in.
  await dragConnect(page, 'Support Agent', 'right', await centre(page, 'Payment Provider'));
  await expect(page.getByTestId('connection-panel')).toContainText(
    'Support Agent → Payment Provider',
  );
  await expect(page.getByLabel('Connection description')).toBeFocused();
  await page.keyboard.type('Issues refunds');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edge-label-Issues refunds')).toBeVisible();

  // Webshop and Payment Provider are already connected through what is inside Webshop:
  // archlens says so instead of adding a vaguer duplicate.
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await dragConnect(page, 'Webshop', 'right', await centre(page, 'Payment Provider'));
  await expect.poll(() => asked).toContain('already connected through what is inside them');
  await expect(page.getByTestId('edge-label-Issues refunds')).toHaveCount(1);

  // Dropped on empty space: a new box of a type this diagram allows, already connected.
  // (between Webshop and Payment Provider, below the line joining them: empty canvas)
  const pp = await centre(page, 'Payment Provider');
  const ws = await centre(page, 'Webshop');
  const sa = await centre(page, 'Support Agent');
  await dragConnect(page, 'Payment Provider', 'bottom', { x: (ws.x + pp.x) / 2, y: sa.y + 30 });
  const menu = page.getByTestId('connect-menu');
  await expect(menu.getByRole('menuitem')).toHaveText(['Actor', 'System']);
  await shot(page, 'connect-menu');
  await menu.getByRole('menuitem', { name: 'System' }).click();
  await page.getByLabel('Object name').fill('Fraud Check');
  await page.getByLabel('Object name').press('Enter');
  await expect(node(page, 'Fraud Check')).toBeVisible();
  await node(page, 'Fraud Check').click();
  await expect(page.getByTestId('object-panel')).toContainText('← Payment Provider');
  // One undo removes the new box together with its connection.
  await page.keyboard.press('Escape');
  await page.getByTestId('undo').click();
  await page.getByTestId('undo').click(); // and the rename before it
  await expect(node(page, 'Fraud Check')).toHaveCount(0);
  await expect(node(page, 'New System')).toHaveCount(0);

  // Without dragging: pick the other box in the side panel.
  await node(page, 'Email Service').click();
  await page
    .getByLabel('Connect Email Service to')
    .selectOption({ label: 'Support Agent (Actor)' });
  await expect(page.getByTestId('connection-panel')).toContainText('Email Service → Support Agent');
  await page.keyboard.type('Forwards complaints');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edge-label-Forwards complaints')).toBeVisible();

  // Undo puts the landscape back as it was for the next tests: two connections, each with its
  // description edit.
  await page.keyboard.press('Escape');
  for (let i = 0; i < 4; i++) await page.getByTestId('undo').click();
  await expect(page.getByTestId('edge-label-Forwards complaints')).toHaveCount(0);
  await expect(page.getByTestId('edge-label-Issues refunds')).toHaveCount(0);
});

test('lines between the same boxes sit side by side, and can be dragged into shape', async ({
  page,
}) => {
  await openHome(page);
  const connect = async (from: string, to: string, what: string) => {
    await node(page, from).click();
    await page.getByLabel(`Connect ${from} to`).selectOption({ label: to });
    await expect(page.getByLabel('Connection description')).toBeFocused();
    await page.keyboard.type(what);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
  };
  await connect('Email Service', 'Support Agent (Actor)', 'Forwards complaints');
  await connect('Support Agent', 'Email Service (System)', 'Asks for a resend');
  const one = page.getByTestId('edge-label-Forwards complaints');
  const two = page.getByTestId('edge-label-Asks for a resend');
  // Not stacked: both labels can be seen (and clicked) on their own.
  await expect(one).toBeVisible();
  await expect(two).toBeVisible();
  const b1 = (await one.boundingBox())!;
  const b2 = (await two.boundingBox())!;
  const apart = Math.hypot(b1.x - b2.x, b1.y - b2.y);
  expect(apart).toBeGreaterThan(30);

  // Drag a line by its label: it stays where it was put.
  const from = { x: b2.x + b2.width / 2, y: b2.y + b2.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 70, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('connection-panel')).toContainText('Support Agent → Email Service');
  await expect.poll(async () => (await two.boundingBox())?.y ?? 0).toBeGreaterThan(b2.y + 40);
  await shot(page, 'bent-connection');
  // Straighten it again from the side panel.
  await page.getByRole('button', { name: 'Straighten line' }).click();
  await expect
    .poll(async () => Math.round((await two.boundingBox())?.y ?? -1))
    .toBe(Math.round(b2.y));
  await expect(page.getByRole('button', { name: 'Straighten line' })).toHaveCount(0);

  // Back as it was: bend, straighten, and two connections each with a description edit.
  await page.keyboard.press('Escape');
  for (let i = 0; i < 6; i++) await page.getByTestId('undo').click();
  await expect(one).toHaveCount(0);
  await expect(two).toHaveCount(0);
});

test('phone: tap a box, then drag one of its dots to connect', async ({ browser }) => {
  const baseURL = test.info().project.use.baseURL!;
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
  const page = await context.newPage();
  await openHome(page);
  await node(page, 'Support Agent').tap();
  // The sheet covers the lower part of the screen: the selected box is moved above it.
  await page.waitForTimeout(400);
  const sheet = (await page.getByRole('complementary', { name: 'Properties' }).boundingBox())!;
  const dot = node(page, 'Support Agent').getByTestId('connect-right');
  await expect(dot).toHaveCSS('opacity', '1');
  const b = (await dot.boundingBox())!;
  expect(b.y + b.height).toBeLessThan(sheet.y);
  expect(b.width).toBeGreaterThanOrEqual(19.5); // big enough for a finger
  await shot(page, 'phone-connect-dots');
  const to = await centre(page, 'Email Service');
  // A real touch drag (touchstart, moves, touchend), as a finger does it.
  const cdp = await context.newCDPSession(page);
  const at = (x: number, y: number) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: at(b.x + b.width / 2, b.y + b.height / 2),
  });
  for (let i = 1; i <= 10; i++) {
    const x = b.x + b.width / 2 + ((to.x - b.x - b.width / 2) * i) / 10;
    const y = b.y + b.height / 2 + ((to.y - b.y - b.height / 2) * i) / 10;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x, y) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByTestId('connection-panel')).toContainText('Support Agent → Email Service');
  await shot(page, 'phone-connect');
  page.once('dialog', (d) => d.accept());
  await page
    .getByTestId('connection-panel')
    .getByRole('button', { name: /Delete from model/ })
    .click();
  await expect(page.getByTestId('connection-panel')).toHaveCount(0);
  await context.close();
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

test('code: link a box to GitHub, read it, and scan it into components', async ({ page }) => {
  if (test.info().project.name === 'demo')
    // The demo calls GitHub from the browser; the full stack's server uses the mock API itself.
    await page.route('https://api.github.com/**', (route) => {
      const { status, body } = githubAnswer(new URL(route.request().url()).pathname);
      return route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body),
      });
    });
  await openHome(page);
  await zoomInto(page, 'Webshop');
  await node(page, 'API').click();
  const panel = page.getByTestId('code-section');
  // The demo's pipeline already suggests a repository; point the API at its folder instead.
  await expect(panel).toContainText('from pipeline Backend CI/CD');
  await panel.getByTestId('edit-code').click();
  await panel
    .getByLabel('Repository link')
    .fill('https://github.com/acme/webshop/tree/main/services/api');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByTestId('code-link')).toContainText('acme/webshop / services/api');
  await expect(node(page, 'API').getByTestId('code-badge')).toBeVisible();

  // C4 level 4: zooming into the box's code, in the same drill-down as the diagrams.
  await panel.getByTestId('view-code').click();
  const code = page.getByTestId('code-level');
  await expect(page.getByTestId('breadcrumbs')).toContainText('Webshop');
  await expect(page.getByTestId('breadcrumbs')).toContainText('API');
  await expect(code.getByTestId('markdown')).toContainText('Serves the shop.');
  await expect(code.getByTestId('markdown').locator('li')).toHaveCount(2);
  await expect(code.getByTestId('code-commits')).toContainText('Add the catalog');
  await code.getByTestId('code-files').getByRole('button', { name: 'package.json' }).click();
  await expect(code.getByTestId('code-file')).toContainText('"fastify"');
  await shot(page, 'code-level');
  await page.getByRole('button', { name: /Up to Webshop/ }).click();
  await expect(node(page, 'API')).toBeVisible();

  await panel.getByTestId('scan-code').click();
  const plan = page.getByTestId('scan-plan');
  // The existing Catalog component is matched to its folder; the rest is new.
  await expect(plan).toContainText('~ component Webshop/API/Catalog: source', { timeout: 20_000 });
  await expect(plan).toContainText('+ component Webshop/API/Payments');
  await expect(plan).toContainText('+ connection Webshop/API → Webshop/Order DB (DATABASE_URL)');
  await expect(plan).toContainText('Webshop/API/Payments → Webshop/API/Orders');
  await page.getByText(/Why: what was found/).click();
  await expect(page.getByTestId('scan-dialog')).toContainText('services/api/package.json');
  await shot(page, 'code-scan');
  await page.getByTestId('scan-apply').click();
  await expect(page.getByText(/Applied \d+ change\(s\) from the code/)).toBeVisible();
  await zoomInto(page, 'API');
  await expect(node(page, 'Payments')).toBeVisible();
  await expect(node(page, 'Catalog').getByTestId('code-badge')).toBeVisible();
  await expect(node(page, 'Catalog').getByTestId('code-path')).toContainText('catalog');
  // A component has no diagram inside: zooming in opens its code, with an outline per file.
  await node(page, 'Catalog').getByTestId('code-zoom').click();
  await expect(page.getByTestId('breadcrumbs')).toContainText('Catalog');
  await page.getByTestId('code-files').getByRole('button', { name: 'search.ts' }).click();
  await expect(page.getByTestId('code-file')).toContainText('export const search');
  await expect(page.getByTestId('code-outline')).toContainText('search');
  await shot(page, 'code-component');
  await page.keyboard.press('Backspace');
  await expect(node(page, 'Payments')).toBeVisible();

  if (test.info().project.name === 'demo') return; // webhooks need a server
  // A push to the API's folder: its box shows that the code changed.
  const payload = JSON.stringify({
    ref: 'refs/heads/main',
    after: 'feedface',
    repository: { html_url: 'https://github.com/acme/webshop', default_branch: 'main' },
    head_commit: { message: 'Add Redis cache', author: { name: 'Bob' } },
    commits: [
      { added: ['services/api/src/cache/redis.ts'], modified: ['services/api/package.json'] },
    ],
  });
  const signature = createHmac('sha256', 'e2e-webhook-secret-0123456789')
    .update(payload)
    .digest('hex');
  const hook = await page.request.post(new URL('/api/git/webhook', page.url()).toString(), {
    data: payload,
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-hub-signature-256': `sha256=${signature}`,
    },
  });
  expect(hook.status(), await hook.text()).toBe(200);
  await page.getByTestId('breadcrumbs').getByRole('button', { name: 'Webshop' }).click();
  await page.reload();
  await expect(node(page, 'API').getByTestId('code-changed')).toBeVisible({ timeout: 20_000 });
  await node(page, 'API').click();
  await expect(page.getByTestId('code-push')).toContainText('Add Redis cache');
  await page.getByTestId('code-push').getByRole('button', { name: 'Mark as seen' }).click();
  await expect(node(page, 'API').getByTestId('code-changed')).toHaveCount(0);
});

test('UML views follow what is on screen and are derived from the model', async ({ page }) => {
  await openHome(page);
  const tabs = page.getByRole('navigation', { name: 'Views' });
  // From the context diagram: who uses the main system, and for what.
  await tabs.getByRole('link', { name: 'UML' }).click();
  const svg = page.getByTestId('uml-svg');
  await expect(svg).toHaveAttribute('data-kind', 'usecase');
  await expect(
    page.getByTestId('uml-usecase').filter({ hasText: 'Customer places an order' }),
  ).toBeVisible();
  await expect(page.getByTestId('uml-actor').filter({ hasText: 'Support Agent' })).toBeVisible();
  await shot(page, 'uml-usecase');
  // A use case that is a flow opens as a sequence diagram (a system sequence diagram first).
  await page.getByTestId('uml-usecase').filter({ hasText: 'Customer places an order' }).click();
  await expect(svg).toHaveAttribute('data-kind', 'sequence');
  await expect(page.getByTestId('uml-message')).toHaveCount(4);
  // Order processing at the depth of its diagram: the apps inside the Webshop.
  await page.getByTestId('uml-subject').selectOption({ label: 'Order processing (Webshop)' });
  await page.getByTestId('uml-depth-diagram').click();
  await expect(
    page.getByTestId('uml-lifeline').filter({ hasText: 'Payment Worker' }),
  ).toBeVisible();
  await expect(page.getByTestId('uml-message')).toHaveCount(8);
  await shot(page, 'uml-sequence');
  // Back on the C4 side, zoomed into the Webshop, UML shows its components.
  await page.getByTestId('uml-kind-usecase').click();
  await tabs.getByRole('link', { name: 'Diagrams' }).click();
  await openHome(page);
  await zoomInto(page, 'Webshop');
  await tabs.getByRole('link', { name: 'UML' }).click();
  await page.getByTestId('uml-kind-component').click();
  await expect(svg).toHaveAttribute('data-kind', 'component');
  await expect(page.getByTestId('uml-component').filter({ hasText: 'Order DB' })).toBeVisible();
  await expect(page.getByTestId('uml-interface').filter({ hasText: 'SQL/TCP' })).toBeVisible();
  await shot(page, 'uml-component');
  await page.getByTestId('uml-kind-deployment').click();
  await expect(svg).toHaveAttribute('data-kind', 'deployment');
  await expect(page.getByTestId('uml-node').first()).toBeVisible();
  await expect(page.getByTestId('uml-artifact').filter({ hasText: 'API' })).toBeVisible();
  await shot(page, 'uml-deployment');
  // Clicking a box finds it on its C4 diagram.
  await page.getByTestId('uml-artifact').filter({ hasText: 'API' }).first().click();
  await expect(page.getByTestId('breadcrumbs')).toContainText('Webshop');
});

test('exports SVG, PNG and JSON', async ({ page }) => {
  await openHome(page);
  for (const [id, ext] of [
    ['export-svg', '.svg'],
    ['export-png', '.png'],
  ] as const) {
    const dl = page.waitForEvent('download');
    await page.getByTestId('export-menu').click();
    await page.getByTestId(id).click();
    expect((await dl).suggestedFilename()).toMatch(new RegExp(`\\${ext}$`));
  }
  const dl = page.waitForEvent('download');
  await page.getByTestId('export-menu').click();
  await page.getByTestId('export-json').click();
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
    await page.getByTestId('export-menu').click();
    await page.getByTestId('export-json').click();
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

test('zoomed out, boxes show only name and status until selected', async ({ page }) => {
  await openHome(page);
  const text = node(page, 'Webshop').getByText('Lets customers buy products online');
  await expect(text).toBeVisible();
  for (let i = 0; i < 3; i++) await page.locator('.react-flow__controls-zoomout').click();
  await expect(text).toBeHidden();
  await expect(node(page, 'Webshop').getByText('Webshop', { exact: true })).toBeVisible();
  await node(page, 'Webshop').click();
  await expect(text).toBeVisible();
});

test('dark mode', async ({ page }) => {
  await openHome(page);
  await page.getByTestId('header-more').click();
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await zoomInto(page, 'Webshop');
  await page.waitForTimeout(400);
  await shot(page, 'dark');
  await page.getByTestId('header-more').click();
  await page.getByRole('button', { name: 'Light mode' }).click();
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

test('zoomed into a system, lines between the systems around it are hidden until asked for', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'demo', 'the large demo landscape is in the demo');
  await page.goto('./#/landscapes');
  await page.getByText('Retail Group', { exact: true }).first().click();
  await zoomInto(page, 'E-commerce Platform');
  const toggle = page.getByTestId('outside-lines-toggle');
  await expect(toggle).toContainText('Lines to E-commerce Platform only');
  const edges = page.locator('.react-flow__edge');
  const fewer = await edges.count();
  await toggle.click();
  await expect(toggle).toContainText("Hide lines that don't touch E-commerce Platform");
  await expect.poll(() => edges.count()).toBeGreaterThan(fewer);
  // The choice is remembered.
  await page.reload();
  await expect(page.getByTestId('outside-lines-toggle')).toContainText('Hide lines', {
    timeout: 20_000,
  });
  await page.getByTestId('outside-lines-toggle').click();
  await expect.poll(() => edges.count()).toBe(fewer);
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
    // The header hides what overflows it, so the page alone would not show a cut-off button.
    const header = await page.evaluate(() => {
      const h = document.querySelector('header');
      return h ? h.scrollWidth - h.clientWidth : 0;
    });
    expect(header).toBeLessThanOrEqual(0);
  };
  const view = async (name: string) => {
    await page.getByTestId('view-menu').click();
    await page.getByRole('menuitemradio', { name }).click();
  };
  await fits();
  await node(page, 'Webshop').click();
  await expect(page.getByRole('complementary').getByText('Name')).toBeVisible();
  await shot(page, 'phone-diagram');
  await page.getByTestId('more-actions').click();
  await expect(page.getByRole('menu').getByText('Whole landscape as JSON')).toBeVisible();
  await shot(page, 'phone-menu');
  await page.keyboard.press('Escape');
  await view('Infrastructure');
  await expect(page.getByTestId('host-Production cluster')).toBeVisible();
  await fits();
  await shot(page, 'phone-infrastructure');
  await view('Delivery');
  await expect(page.getByRole('region', { name: 'Environments' })).toBeVisible();
  await fits();
  await fits();
  await view('All landscapes');
  await expect(page).toHaveURL(/landscapes/);
  await page.goto(test.info().project.name === 'demo' ? './#/map' : './map');
  await expect(page.locator('[data-testid="map-node"][data-name="Back office"]')).toBeVisible({
    timeout: 20_000,
  });
  await fits();
  await page.waitForTimeout(400);
  await shot(page, 'phone-landscape-map');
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

test('landscape map: linked landscapes, a new link from a system, edit and delete it', async ({
  page,
}) => {
  await openHome(page);
  // The demo has two landscapes that depend on each other.
  await page.getByRole('button', { name: 'Map' }).click();
  const map = page.getByTestId('landscape-map');
  await expect(map.locator('[data-testid="map-node"][data-name="Webshop"]')).toBeVisible({
    timeout: 20_000,
  });
  await expect(map.locator('[data-testid="map-node"][data-name="Back office"]')).toBeVisible();
  // Both directions between the two are drawn as one line.
  await expect(map.getByText('2 links')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'landscape-map');

  // Link from a system on its properties panel.
  await page.getByRole('button', { name: 'All landscapes' }).click();
  await page.getByRole('button', { name: /^Webshop/ }).click();
  await expect(node(page, 'Webshop')).toBeVisible({ timeout: 20_000 });
  await node(page, 'Email Service').click();
  const panel = page.getByRole('complementary', { name: 'Properties' });
  await panel.getByTestId('add-landscape-link').click();
  const dialog = page.getByRole('dialog', { name: 'Link to another landscape' });
  await dialog.getByLabel('To landscape').selectOption({ label: 'Back office' });
  await dialog.getByLabel('To', { exact: true }).selectOption({ label: 'ERP (system)' });
  await dialog.getByLabel('Description').fill('Sends invoices');
  await dialog.getByLabel('Technology').fill('SMTP');
  await dialog.getByRole('button', { name: 'Create link' }).click();
  await expect(panel.getByTestId('outgoing-link')).toContainText('ERP in Back office');
  await shot(page, 'landscape-link-panel');

  // It shows up on the map, as a third link between the same two landscapes.
  await page.goto(test.info().project.name === 'demo' ? './#/map' : './map');
  await expect(map.getByText('3 links')).toBeVisible({ timeout: 20_000 });
  await map.getByText('3 links').click({ force: true }); // the label's background sits on top of its text
  const details = page.getByTestId('map-panel');
  await expect(details).toContainText('Email Service → ERP');
  const item = details.locator('li', { hasText: 'Email Service → ERP' });
  await item.getByRole('button', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit link' });
  await edit.getByLabel('Technology').fill('SMTP relay');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(details).toContainText('[SMTP relay]');
  page.once('dialog', (d) => d.accept());
  await item.getByRole('button', { name: 'Delete' }).click();
  await expect(map.getByText('2 links')).toBeVisible();
  await expect(details).not.toContainText('Email Service');
});

test('installable: manifest, icons and a service worker; the demo starts offline', async ({
  browser,
}) => {
  const baseURL = test.info().project.use.baseURL!;
  const { viewport } = test.info().project.use;
  const context = await browser.newContext({ baseURL, viewport, serviceWorkers: 'allow' });
  const page = await context.newPage();
  await openHome(page);

  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const res = await page.request.get(new URL(href!, page.url()).href);
  expect(res.ok()).toBe(true);
  const manifest = await res.json();
  expect(manifest).toMatchObject({ name: 'archlens', display: 'standalone', start_url: './' });
  expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  for (const icon of manifest.icons) {
    const r = await page.request.get(new URL(icon.src, res.url()).href);
    expect(r.ok(), icon.src).toBe(true);
  }

  // The service worker takes control of the page.
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), {
      timeout: 15_000,
    })
    .toBe(true);

  // Our own "Install app" button appears when the browser offers installation.
  await page.getByRole('link', { name: 'archlens home' }).click();
  await expect(page.getByLabel('New landscape name')).toBeVisible();
  await expect(page.getByTestId('install-app')).toHaveCount(0);
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(e, {
      prompt: async () => undefined,
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });
    window.dispatchEvent(e);
  });
  await expect(page.getByTestId('install-app')).toBeVisible();
  await shot(page, 'install');
  await page.getByTestId('install-app').click();
  await expect(page.getByTestId('install-app')).toHaveCount(0);

  if (test.info().project.name === 'demo') {
    // Everything runs in the browser, so the installed demo works without a network.
    await context.setOffline(true);
    await openHome(page);
    await context.setOffline(false);
  }
  await context.close();
});

test('connections: one invitation connects two instances, which either side can close', async ({
  page,
  request,
}) => {
  test.skip(test.info().project.name === 'demo', 'needs a server');
  // A second archlens server ("Beta", see playwright.config.ts) uses the invitation made here.
  const BETA = 'http://localhost:3103/api';
  await page.goto('./connections');
  await expect(page.getByText('No connections yet')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: '+ New connection' }).click();
  await page.getByLabel('Who is it for').fill('Beta team');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create invitation', exact: true })
    .click();
  const invite = await page.getByTestId('our-invite').inputValue();
  expect(invite).toMatch(/^archlens-invite-2\./);
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByTestId('peer-status')).toHaveText('Waiting');
  await expect(page.getByTestId('peer')).toContainText('Invitation valid until');

  // Beta's admin pastes it; the servers do the signed handshake on their own.
  const accepted = await request.post(`${BETA}/federation/accept`, { data: { invite } });
  expect(accepted.status()).toBe(201);
  const betaPeer = await accepted.json();
  await page.reload();
  await expect(page.getByTestId('peer-status')).toHaveText('Connected');
  await expect(page.getByTestId('peer')).toContainText('Beta');
  // The fingerprints match on both sides.
  const beta = await (await request.get(`${BETA}/federation`)).json();
  await expect(page.getByTestId('peer-fingerprint')).toHaveText(beta.fingerprint);
  expect(betaPeer.fingerprint).toBe(await page.getByTestId('our-fingerprint').textContent());
  await page.getByTestId('peer').first().getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByTestId('peer-status')).toHaveText('Connected');

  // Nothing is shared until an admin chooses: share Back office, but keep one system hidden.
  await page.getByTestId('peer').first().getByRole('button', { name: 'Browse landscapes' }).click();
  await expect(page.getByText('They have no landscapes yet.')).toBeVisible();
  await page.keyboard.press('Escape');
  const row = page.getByTestId('sharing-row').filter({ hasText: 'Back office' });
  await expect(row.getByTestId('sharing-summary')).toHaveText('Not shared');
  await row.getByRole('button', { name: 'Sharing…' }).click();
  const share = page.getByRole('dialog');
  await share.getByLabel('All connected instances, including ones connected later').check();
  const firstHideable = share.getByTestId('hide-objects').getByRole('checkbox').first();
  const hiddenName = (await firstHideable.getAttribute('aria-label'))!.replace(/^Hide /, '');
  await firstHideable.check();
  await page.waitForTimeout(300);
  await shot(page, 'sharing');
  await share.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row.getByTestId('sharing-summary')).toHaveText(
    'Shared with all connected instances · 1 hidden',
  );
  // Beta sees Back office, without the hidden system.
  const seen = await (await request.get(`${BETA}/federation/peers/${betaPeer.id}/catalog`)).json();
  expect(seen.landscapes.map((l: { name: string }) => l.name)).toEqual(['Back office']);
  expect(JSON.stringify(seen)).not.toContain(hiddenName);
  // And when Beta shares its landscapes, they show up here.
  const betaLandscapes = await (await request.get(`${BETA}/landscapes`)).json();
  for (const l of betaLandscapes)
    await request.put(`${BETA}/admin/sharing/${l.id}`, {
      data: { peers: 'all', hiddenObjectIds: [] },
    });
  await page.getByTestId('peer').first().getByRole('button', { name: 'Browse landscapes' }).click();
  await expect(page.getByTestId('remote-landscapes')).toContainText(betaLandscapes[0].name);
  await page.waitForTimeout(400);
  await shot(page, 'connections-browse');
  await page.keyboard.press('Escape');
  await shot(page, 'connections');

  // The other instance's landscapes show up on the map.
  await page.getByRole('button', { name: 'Landscape map' }).click();
  await expect(page.getByText(/^on /).first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(400);
  await shot(page, 'landscape-map-connected');

  // Close from one side: it tells the other side, which closes too.
  await page.goto('./connections');
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('peer').first().getByRole('button', { name: 'Close connection' }).click();
  await expect(page.getByTestId('peer-status')).toHaveText('Closed');
  const betaAfter = await (await request.get(`${BETA}/federation`)).json();
  expect(betaAfter.peers[0]).toMatchObject({ status: 'closed' });
  expect(betaAfter.peers[0].note).toMatch(/^Closed by /);
  await request.delete(`${BETA}/federation/peers/${betaPeer.id}`);
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('peer').first().getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No connections yet')).toBeVisible();
});
