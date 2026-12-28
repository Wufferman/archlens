import { SnapshotBuilder } from './fixtures';
import type { LandscapeLink, LandscapeSnapshot, ModelObject } from './schemas';
import { nowIso, uuidv7 } from './ids';
import { buildEnterpriseLandscape } from './demo-enterprise';

export const DEMO_LANDSCAPE_NAME = 'Webshop';

/**
 * The seeded demo landscape: a small webshop. Shared by the server seed script and the
 * browser demo mode so both start from exactly the same data.
 */
export function buildDemoLandscape(): LandscapeSnapshot {
  const b = new SnapshotBuilder(
    DEMO_LANDSCAPE_NAME,
    'Demo landscape: an online shop with ordering, payments and email notifications.',
  );
  const ctx = b.rootDiagram;

  // --- Context level -------------------------------------------------------
  const customer = b.object('actor', 'Customer', {
    description: 'Browses the catalogue, places orders and pays online.',
  });
  const support = b.object('actor', 'Support Agent', {
    description: 'Helps customers, manages orders and issues refunds.',
  });
  const webshop = b.object('system', 'Webshop', {
    description: 'Lets customers buy products online and tracks their orders.',
    tags: ['core'],
  });
  const payments = b.object('system', 'Payment Provider', {
    description: 'Third-party card payment processing.',
    technologies: ['REST'],
    external: true,
  });
  const email = b.object('system', 'Email Service', {
    description: 'Third-party transactional email delivery.',
    technologies: ['SMTP'],
    external: true,
  });

  // --- Inside the Webshop --------------------------------------------------
  const web = b.object('app', 'Web App', {
    parent: webshop,
    description: 'Single-page storefront and back-office UI.',
    technologies: ['React', 'TypeScript'],
  });
  const api = b.object('app', 'API', {
    parent: webshop,
    description: 'REST API for catalogue, ordering and customer accounts.',
    technologies: ['Node.js', 'Fastify'],
  });
  const worker = b.object('app', 'Payment Worker', {
    parent: webshop,
    description: 'Charges orders asynchronously and records the result.',
    technologies: ['Node.js'],
  });
  const orderDb = b.object('store', 'Order DB', {
    parent: webshop,
    description: 'Products, customers and orders.',
    technologies: ['PostgreSQL'],
  });
  const queue = b.object('store', 'Order Queue', {
    parent: webshop,
    description: 'Order events waiting to be processed.',
    technologies: ['RabbitMQ'],
  });

  // --- Inside the API ------------------------------------------------------
  const catalog = b.object('component', 'Catalog', {
    parent: api,
    description: 'Product listing, search and pricing.',
    technologies: ['TypeScript'],
  });
  const orders = b.object('component', 'Order Service', {
    parent: api,
    description: 'Validates and stores orders, then publishes events.',
    technologies: ['TypeScript'],
  });
  const auth = b.object('component', 'Auth', {
    parent: api,
    description: 'Customer sign-in and sessions.',
    technologies: ['TypeScript', 'JWT'],
  });

  // --- Connections (model level; diagrams show or lift them) ---------------
  const cBrowse = b.connect(customer, web, 'Browses and places orders', 'HTTPS');
  b.connect(support, web, 'Manages orders and refunds', 'HTTPS');
  b.connect(web, api, 'Calls', 'JSON/HTTPS');
  b.connect(web, catalog, 'Fetches products', 'JSON/HTTPS');
  const cSubmit = b.connect(web, orders, 'Submits orders', 'JSON/HTTPS');
  b.connect(web, auth, 'Signs in', 'JSON/HTTPS');
  b.connect(catalog, orderDb, 'Reads products', 'SQL/TCP');
  const cWrite = b.connect(orders, orderDb, 'Writes orders', 'SQL/TCP');
  b.connect(auth, orderDb, 'Looks up customers', 'SQL/TCP');
  const cPublish = b.connect(orders, queue, 'Publishes OrderPlaced', 'AMQP');
  const cConfirm = b.connect(orders, email, 'Sends order confirmation', 'SMTP');
  const cConsume = b.connect(worker, queue, 'Consumes OrderPlaced', 'AMQP');
  const cCharge = b.connect(worker, payments, 'Charges the card', 'HTTPS');
  const cPaid = b.connect(worker, orderDb, 'Marks order as paid', 'SQL/TCP');
  const cDeliver = b.connect(email, customer, 'Delivers emails', 'SMTP');

  // --- Context diagram -----------------------------------------------------
  b.place(ctx, customer, 0, 160);
  b.place(ctx, support, 0, 480);
  b.place(ctx, webshop, 440, 320);
  b.place(ctx, email, 440, 0);
  b.place(ctx, payments, 900, 320);

  // --- Webshop app diagram -------------------------------------------------
  const appD = b.diagramOf(webshop);
  b.place(appD, customer, 0, 0);
  b.place(appD, support, 0, 300);
  b.place(appD, web, 340, 150);
  b.place(appD, api, 680, 150);
  b.place(appD, orderDb, 680, 420);
  b.place(appD, queue, 1020, 420);
  b.place(appD, worker, 1020, 150);
  b.place(appD, payments, 1360, 150);
  b.place(appD, email, 680, -140);

  // --- API component diagram -----------------------------------------------
  const compD = b.diagramOf(api);
  b.place(compD, web, 0, 180);
  b.place(compD, catalog, 360, 0);
  b.place(compD, orders, 360, 180);
  b.place(compD, auth, 360, 360);
  b.place(compD, orderDb, 720, 180);
  b.place(compD, queue, 720, 400);
  b.place(compD, email, 720, -40);

  // --- Flows ---------------------------------------------------------------
  b.flow(
    ctx,
    'Customer places an order',
    [
      [cBrowse, 'The customer checks out in the webshop'],
      [cCharge, 'The webshop charges the card with the payment provider'],
      [cConfirm, 'The webshop asks the email service to send a confirmation'],
      [cDeliver, 'The customer receives the confirmation email'],
    ],
    'The happy path from checkout to confirmation email.',
  );
  b.flow(
    appD,
    'Order processing',
    [
      [cBrowse, 'Customer clicks "Buy" in the Web App'],
      [cSubmit, 'Web App submits the order to the API'],
      [cWrite, 'API stores the order as "pending"'],
      [cPublish, 'API publishes an OrderPlaced event'],
      [cConsume, 'Payment Worker picks up the event'],
      [cCharge, 'Payment Worker charges the card'],
      [cPaid, 'Payment Worker marks the order as paid'],
      [cConfirm, 'API sends the confirmation email'],
    ],
    'What happens inside the Webshop when an order is placed.',
  );

  // --- Zones: a system can be in several, so their frames cross -------------
  b.zone('Our platform', '#0ea5e9', [webshop], 'What we build and run.');
  b.zone(
    'Third parties',
    '#f59e0b',
    [payments, email],
    'Services we buy; their outages are not ours to fix.',
  );
  b.zone(
    'Card data (PCI DSS)',
    '#ef4444',
    [webshop, payments],
    'Systems that handle card payments: in PCI scope.',
  );

  // --- Delivery: repositories, pipelines and environments ------------------
  const dev = b.environment('Development', 'Shared dev cluster, deployed on every merge.');
  const staging = b.environment('Staging', 'Production-like; used for release testing.');
  const prod = b.environment('Production', 'Live shop at shop.example.com.');
  b.pipeline('Storefront CI/CD', {
    repository: 'https://github.com/example/webshop-web',
    branch: 'main',
    provider: 'GitHub Actions',
    description: 'Builds the SPA, uploads it to the CDN.',
    objects: [web],
    stages: [
      ['Build & test', null],
      ['Deploy dev', dev],
      ['Deploy staging', staging],
      ['Release', prod, true],
    ],
  });
  b.pipeline('Backend CI/CD', {
    repository: 'https://github.com/example/webshop-api',
    branch: 'main',
    provider: 'GitHub Actions',
    deployProvider: 'Argo CD',
    description:
      'GitHub Actions builds container images for the API and the payment worker; Argo CD rolls them out.',
    objects: [api, worker],
    stages: [
      ['Build & test', null],
      ['Image scan', null],
      ['Deploy dev', dev],
      ['Deploy staging', staging],
      ['Release', prod, true],
    ],
  });
  b.pipeline('Infrastructure', {
    repository: 'https://github.com/example/infrastructure',
    branch: 'main',
    provider: 'Terraform Cloud',
    description: 'Managed database and message broker.',
    objects: [orderDb, queue],
    stages: [
      ['Plan', null],
      ['Apply staging', staging],
      ['Apply production', prod, true],
    ],
  });
  b.deployment(dev, orderDb, { notes: 'Postgres container per developer namespace' });
  b.deployment(dev, queue, { notes: 'RabbitMQ container' });
  b.deployment(dev, payments, {
    url: 'https://sandbox.payments.example',
    notes: 'Test cards only',
  });
  b.deployment(dev, email, { notes: 'Captured by a local mail catcher' });
  b.deployment(dev, web, { url: 'https://dev.shop.example.com' });
  b.deployment(staging, web, { url: 'https://staging.shop.example.com' });
  b.deployment(staging, payments, { url: 'https://sandbox.payments.example' });
  b.deployment(staging, email, { url: 'smtp://sandbox.mail.example' });
  b.deployment(prod, web, { url: 'https://shop.example.com', version: '2026.11.3' });
  b.deployment(prod, api, { url: 'https://api.shop.example.com', version: '2026.11.3' });
  b.deployment(prod, payments, { url: 'https://api.payments.example' });
  b.deployment(prod, email, { url: 'smtp://mail.example' });

  // Infrastructure: where each environment actually runs.
  b.host('Production cluster', {
    kind: 'cluster',
    technology: 'Kubernetes (AKS)',
    provider: 'Microsoft Azure',
    location: 'West Europe',
    environment: prod,
    description: 'Runs the API and the payment worker, 3 nodes.',
    runs: [api, worker],
  });
  b.host('Hosting provider', {
    kind: 'web-hosting',
    technology: 'IIS',
    provider: 'Hosting provider',
    environment: prod,
    url: 'https://shop.example.com',
    description: 'Primary host for the storefront.',
    runs: [web],
  });
  b.host('Storefront failover', {
    kind: 'cloud-service',
    technology: 'Azure App Service',
    provider: 'Microsoft Azure',
    location: 'North Europe',
    environment: prod,
    description: 'Takes over the storefront when the hosting provider is unavailable.',
    runs: [web],
  });
  b.host('Managed PostgreSQL', {
    kind: 'database-service',
    technology: 'Azure Database for PostgreSQL',
    provider: 'Microsoft Azure',
    location: 'West Europe',
    environment: prod,
    runs: [orderDb],
  });
  b.host('Message broker VM', {
    kind: 'vm',
    technology: 'RabbitMQ (systemd)',
    provider: 'Hetzner',
    location: 'Falkenstein',
    environment: prod,
    runs: [queue],
  });
  const nas = b.host('Office NAS', {
    kind: 'nas',
    provider: 'On-premises',
    location: 'Office server rack',
    environment: staging,
  });
  b.host('NAS Docker', {
    kind: 'container-runtime',
    technology: 'Docker Compose',
    parent: nas,
    runs: [web, api, worker, orderDb, queue],
  });
  b.host('Dev cluster', {
    kind: 'cluster',
    technology: 'Kubernetes (k3s)',
    provider: 'On-premises (Proxmox)',
    location: 'Office server rack',
    environment: dev,
    runs: [web, api, worker, orderDb, queue],
  });

  return b.build();
}

export const DEMO_BACK_OFFICE_NAME = 'Back office';

/** A second, smaller landscape the webshop talks to: shows links between landscapes. */
export function buildDemoBackOffice(): LandscapeSnapshot {
  const b = new SnapshotBuilder(
    DEMO_BACK_OFFICE_NAME,
    'Demo landscape: order fulfilment, stock and bookkeeping behind the webshop.',
  );
  const ctx = b.rootDiagram;
  const warehouseStaff = b.object('actor', 'Warehouse Staff', {
    description: 'Picks, packs and ships orders.',
  });
  const erp = b.object('system', 'ERP', {
    description: 'Orders, stock and invoicing for the whole company.',
    technologies: ['Odoo'],
  });
  const wms = b.object('system', 'Warehouse System', {
    description: 'Tracks stock per shelf and prints shipping labels.',
  });
  const accounting = b.object('system', 'Accounting', {
    description: 'Bookkeeping and VAT returns (software as a service).',
    external: true,
  });
  b.object('app', 'Order Import', {
    parent: erp,
    description: 'Receives paid orders from sales channels.',
    technologies: ['Python'],
  });
  b.connect(warehouseStaff, wms, 'Picks and ships orders', 'Handheld scanner');
  b.connect(erp, wms, 'Sends orders to fulfil', 'REST');
  b.connect(erp, accounting, 'Books invoices', 'REST');
  b.place(ctx, warehouseStaff, 0, 0);
  b.place(ctx, wms, 320, 0);
  b.place(ctx, erp, 320, 220);
  b.place(ctx, accounting, 640, 220);
  return b.build();
}

function linkBetween(
  from: LandscapeSnapshot,
  fromObject: ModelObject | null,
  to: LandscapeSnapshot,
  toObject: ModelObject | null,
  description: string,
  technology: string,
): LandscapeLink {
  const now = nowIso();
  const link: LandscapeLink = {
    id: uuidv7(),
    landscapeId: from.landscape.id,
    fromObjectId: fromObject?.id ?? null,
    peerId: null,
    targetLandscapeId: to.landscape.id,
    targetObjectId: toObject?.id ?? null,
    targetLandscapeName: to.landscape.name,
    targetObjectName: toObject?.name ?? '',
    description,
    technology,
    createdAt: now,
    updatedAt: now,
  };
  from.links.push(link);
  return link;
}

/**
 * Everything the demo starts with: the webshop and the back office, linked both ways, and a
 * large retail group landscape that shows archlens on a complex model.
 */
export function buildDemoWorkspace(): LandscapeSnapshot[] {
  const shop = buildDemoLandscape();
  const office = buildDemoBackOffice();
  const group = buildEnterpriseLandscape();
  const find = (s: LandscapeSnapshot, name: string) => s.objects.find((o) => o.name === name)!;
  linkBetween(shop, find(shop, 'API'), office, find(office, 'ERP'), 'Sends paid orders', 'REST');
  linkBetween(
    office,
    find(office, 'Warehouse System'),
    shop,
    find(shop, 'Webshop'),
    'Updates stock levels',
    'Webhook',
  );
  linkBetween(
    group,
    find(group, 'Settlement Reconciler'),
    office,
    find(office, 'ERP'),
    'Books reconciled payments',
    'REST',
  );
  return [shop, office, group];
}
