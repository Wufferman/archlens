import { SnapshotBuilder } from './fixtures';
import { uuidv7 } from './ids';
import { ENTERPRISE_LAYOUT } from './demo-enterprise-layout';
import { DEFAULT_NODE_SIZE } from './rules';
import type { Connection, Diagram, Environment, LandscapeSnapshot, ModelObject } from './schemas';

export const DEMO_ENTERPRISE_NAME = 'Retail Group';

/**
 * A large demo landscape: a retail group with web, mobile and physical stores, and dozens of
 * systems, apps, stores and components behind them. It exists to show what archlens looks like
 * on a complex landscape (many diagrams, lifted and aggregated connections, a crowded delivery
 * view and infrastructure with real single points of failure). Diagrams are laid out
 * automatically, so the data below is the whole definition.
 */
export function buildEnterpriseLandscape(
  options: {
    /** false: ignore the stored positions (the layout generator starts from scratch). */
    storedLayout?: boolean;
  } = {},
): LandscapeSnapshot {
  const useStored = options.storedLayout ?? true;
  const b = new SnapshotBuilder(
    DEMO_ENTERPRISE_NAME,
    'Demo landscape: a large retail group with online, mobile and store sales, ' +
      'and the platforms behind them. Shows archlens on a complex landscape.',
  );
  const byName = new Map<string, ModelObject>();
  const obj = (name: string): ModelObject => {
    const o = byName.get(name);
    if (!o) throw new Error(`Enterprise demo: no object named ${name}`);
    return o;
  };
  const add = (o: ModelObject) => {
    if (byName.has(o.name)) throw new Error(`Enterprise demo: duplicate name ${o.name}`);
    byName.set(o.name, o);
    return o;
  };

  // Shows what the rules find: apps that read another system's database.
  b.snapshot.landscape.rules = [{ id: uuidv7(), kind: 'foreign-store', allowed: [] }];

  // --- People -------------------------------------------------------------
  for (const [name, description] of ACTORS) add(b.object('actor', name, { description }));

  // --- Systems, with their apps, stores and components ----------------------
  for (const s of SYSTEMS) {
    const system = add(
      b.object('system', s.name, {
        description: s.description,
        technologies: s.technologies ?? [],
        external: s.external ?? false,
        tags: s.tags ?? [],
      }),
    );
    for (const [type, name, technologies, description, components] of s.parts ?? []) {
      const part = add(b.object(type, name, { parent: system, technologies, description }));
      for (const [cName, cTech, cDescription] of components ?? []) {
        add(
          b.object('component', cName, {
            parent: part,
            technologies: cTech,
            description: cDescription,
          }),
        );
      }
    }
  }

  // --- Connections ---------------------------------------------------------
  const connections = new Map<string, Connection>();
  for (const [from, to, description, technology] of CONNECTIONS) {
    const c = b.connect(obj(from), obj(to), description, technology);
    connections.set(`${from} -> ${to}`, c);
  }
  const conn = (from: string, to: string): Connection => {
    const c = connections.get(`${from} -> ${to}`);
    if (!c) throw new Error(`Enterprise demo: no connection ${from} -> ${to}`);
    return c;
  };

  // --- Diagrams: the context diagram and one per system and app ------------
  const all = b.snapshot.objects;
  layoutDiagram(b, b.rootDiagram, null, all, b.snapshot.connections, useStored);
  for (const o of all) {
    if (o.type !== 'system' && o.type !== 'app') continue;
    if (!all.some((c) => c.parentId === o.id)) continue; // external systems: nothing inside
    layoutDiagram(b, b.diagramOf(o), o, all, b.snapshot.connections, useStored);
  }

  // --- Flows ---------------------------------------------------------------
  // Each step starts where an earlier step arrived, so a flow reads as one path on its diagram.
  const ecommerce = b.diagramOf(obj('E-commerce Platform'));
  b.flow(
    b.rootDiagram,
    'Online order, from checkout to the door',
    [
      [conn('Online Customer', 'Storefront Web'), 'The customer checks out in the webshop'],
      [conn('Tax Client', 'Tax Engine'), 'Checkout asks the tax engine for the VAT'],
      [conn('Payment Client', 'Payment Gateway'), 'Checkout asks Payments to authorise the card'],
      [conn('Payment Gateway', 'Card Processor'), 'The card processor authorises the payment'],
      [conn('Order Submitter', 'Order API'), 'Checkout hands the paid basket to Order Management'],
      [conn('Order Orchestrator', 'Inventory Service'), 'Stock is reserved in a warehouse'],
      [conn('Order Orchestrator', 'Shipping Service'), 'Fulfilment books a shipment'],
      [conn('Carrier Integration', 'Parcel Carriers'), 'The carrier gets the label and the parcel'],
      [conn('Parcel Carriers', 'Courier'), 'A courier is assigned'],
      [conn('Courier', 'Online Customer'), 'The parcel arrives'],
    ],
    'The happy path of an online order, system by system.',
  );
  b.flow(
    b.rootDiagram,
    'Order confirmation email',
    [
      [conn('Order Events', 'Event Bus'), 'Order Management shares OrderConfirmed on the bus'],
      [conn('Event Bus', 'Notification Router'), 'The bus delivers it to Notifications'],
      [
        conn('Notification Router', 'Customer Profile Service'),
        'Notifications checks consent and language',
      ],
      [conn('Notification Router', 'Email Delivery Provider'), 'The email is sent'],
      [conn('Email Delivery Provider', 'Online Customer'), 'The customer reads it'],
    ],
    'How one business event becomes a message to the customer.',
  );
  b.flow(
    b.rootDiagram,
    'Store sale updates the website',
    [
      [conn('Store Associate', 'POS Terminal App'), 'A sale is rung up at the till'],
      [conn('Store Sync Service', 'Integration Hub'), 'The store sends its sales every minute'],
      [conn('Integration Hub', 'Inventory Service'), 'Stock levels are updated'],
      [conn('Inventory Service', 'Event Bus'), 'Inventory publishes StockChanged'],
      [conn('Event Bus', 'Search Indexer'), 'The webshop shows the new availability'],
    ],
    'A sale in a physical store changes what the website shows within minutes.',
  );
  b.flow(
    b.rootDiagram,
    'Return and refund',
    [
      [conn('Online Customer', 'Mobile App'), 'The customer starts a return in the app'],
      [conn('Mobile App', 'Mobile BFF'), 'The app calls its backend'],
      [conn('Mobile BFF', 'API Gateway'), 'The backend calls the public API'],
      [conn('API Gateway', 'Returns Service'), 'The return is registered'],
      [conn('Returns Service', 'Carrier Integration'), 'A return label is created'],
      [conn('Carrier Integration', 'Parcel Carriers'), 'The carrier gets the label'],
      [conn('Parcel Carriers', 'Courier'), 'A courier picks the parcel up'],
      [conn('Courier', 'Warehouse Operator'), 'The parcel reaches the warehouse'],
      [conn('Warehouse Operator', 'Returns Service'), 'It is inspected and approved'],
      [conn('Returns Service', 'Refund Service'), 'Payments is asked to refund'],
      [conn('Refund Service', 'Card Processor'), 'The money goes back to the card'],
    ],
    'From "I want to return this" to money back on the card.',
  );
  b.flow(
    ecommerce,
    'Checkout inside the webshop',
    [
      [conn('Online Customer', 'Storefront Web'), 'The customer clicks "Pay"'],
      [conn('Storefront Web', 'API Gateway'), 'The storefront calls the public API'],
      [conn('API Gateway', 'Checkout Controller'), 'The gateway routes it to Checkout'],
      [conn('Basket Validator', 'Cart Service'), 'Checkout reads the basket'],
      [conn('Cart Service', 'Pricing Engine'), 'The basket is priced'],
      [conn('Basket Validator', 'Inventory Service'), 'Checkout checks stock'],
      [conn('Payment Client', 'Payment Gateway'), 'The card is authorised'],
      [conn('Order Submitter', 'Order API'), 'The order is created'],
    ],
    'Which parts of the webshop a checkout touches, and where it leaves the webshop.',
  );
  b.flow(b.diagramOf(obj('Checkout Service')), 'Checkout, step by step', [
    [conn('API Gateway', 'Checkout Controller'), 'The checkout request arrives'],
    [conn('Checkout Controller', 'Basket Validator'), 'The basket is validated'],
    [conn('Basket Validator', 'Cart Service'), 'It reads the basket'],
    [conn('Basket Validator', 'Tax Client'), 'It adds the taxes'],
    [conn('Tax Client', 'Tax Engine'), 'The tax engine calculates the VAT'],
    [conn('Checkout Controller', 'Payment Client'), 'The payment is started'],
    [conn('Payment Client', 'Payment Gateway'), 'Payments authorises the card'],
    [conn('Checkout Controller', 'Order Submitter'), 'The order is submitted'],
    [conn('Order Submitter', 'Order API'), 'Order Management takes over'],
  ]);
  b.flow(
    b.diagramOf(obj('Order Management')),
    'Order saga',
    [
      [conn('Order Submitter', 'Order API'), 'Checkout creates the order'],
      [conn('Order API', 'Order Orchestrator'), 'The API starts a saga for it'],
      [conn('Order Orchestrator', 'Order DB'), 'The order is stored as "accepted"'],
      [conn('Order Orchestrator', 'Inventory Service'), 'Stock is reserved'],
      [conn('Order Orchestrator', 'Payment Gateway'), 'The authorised payment is captured'],
      [conn('Order Orchestrator', 'Shipping Service'), 'A shipment is booked'],
      [conn('Order Orchestrator', 'Order Events'), 'OrderConfirmed is published'],
      [conn('Order Events', 'Invoice Generator'), 'The invoice generator receives it'],
      [conn('Invoice Generator', 'Document Store'), 'The PDF invoice is stored'],
    ],
    'How the orchestrator coordinates stock, payment and shipping.',
  );

  // --- Delivery: environments, pipelines and deployments -------------------
  const dev = b.environment('Development', 'One namespace per team, deployed on every merge.');
  const test = b.environment('Test', 'Integration tests against sandboxes of every partner.');
  const staging = b.environment('Staging', 'Production copy with anonymised data.');
  const prodEu = b.environment('Production EU', 'Primary region, serves Europe.');
  const prodUs = b.environment('Production US', 'Second region, serves North America.');
  const stores = b.environment('Stores', 'The servers and tills in 340 physical stores.');
  const cloudEnvs = [dev, test, staging, prodEu, prodUs];

  const runnable = (o: ModelObject) => o.type === 'app' || o.type === 'store';
  const internal = SYSTEMS.filter((s) => !s.external && s.parts?.length);
  for (const s of internal) {
    const parts = all.filter((o) => o.parentId === obj(s.name).id && runnable(o));
    const apps = parts.filter((o) => o.type === 'app');
    const storesOfSystem = parts.filter((o) => o.type === 'store');
    const slug = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const inStores = s.name === 'Point of Sale';
    if (apps.length) {
      b.pipeline(`${s.name} CI/CD`, {
        repository: `https://git.example.com/retail/${slug}`,
        branch: 'main',
        provider: s.ci ?? 'GitHub Actions',
        deployProvider: inStores ? 'Store rollout tool' : 'Argo CD',
        description: `Builds, tests and deploys the ${s.name} apps.`,
        objects: apps,
        stages: inStores
          ? [
              ['Build & test', null],
              ['Deploy test', test],
              ['Pilot stores', stores, true],
              ['All stores', stores, true],
            ]
          : [
              ['Build & test', null],
              ['Security scan', null],
              ['Deploy dev', dev],
              ['Deploy test', test],
              ['Deploy staging', staging],
              ['Release EU', prodEu, true],
              ['Release US', prodUs, true],
            ],
      });
    }
    if (storesOfSystem.length && !inStores) {
      b.pipeline(`${s.name} infrastructure`, {
        repository: 'https://git.example.com/retail/platform-infrastructure',
        branch: 'main',
        provider: 'Terraform Cloud',
        description: `Databases, caches and topics for ${s.name}.`,
        objects: storesOfSystem,
        stages: [
          ['Plan', null],
          ['Apply staging', staging],
          ['Apply production', prodEu, true],
          ['Apply production US', prodUs, true],
        ],
      });
    }
    for (const part of parts) {
      if (inStores) {
        b.deployment(stores, part, { version: '2026.12.1', notes: 'Rolled out store by store' });
        b.deployment(test, part, { notes: 'Two test tills in the lab' });
        continue;
      }
      for (const env of cloudEnvs) {
        const prod = env === prodEu || env === prodUs;
        b.deployment(env, part, {
          url: part.type === 'app' && s.publicHost ? publicUrl(s.publicHost, env) : '',
          version: prod ? '2026.12.1' : '',
        });
      }
    }
  }
  // Partners, per environment.
  for (const s of SYSTEMS.filter((x) => x.external)) {
    const ext = obj(s.name);
    b.deployment(dev, ext, { notes: 'Mocked' });
    b.deployment(test, ext, { url: `https://sandbox.${s.domain}`, notes: 'Partner sandbox' });
    b.deployment(staging, ext, { url: `https://sandbox.${s.domain}` });
    b.deployment(prodEu, ext, { url: `https://eu.${s.domain}` });
    b.deployment(prodUs, ext, { url: `https://us.${s.domain}` });
  }

  // --- Infrastructure: where everything runs, per environment --------------
  const appsOf = (...systems: string[]) =>
    all.filter((o) => o.type === 'app' && systems.some((s) => o.parentId === obj(s).id));
  const storesNamed = (...names: string[]) => names.map(obj);
  for (const [env, region, provider] of [
    [prodEu, 'West Europe', 'Microsoft Azure'],
    [prodUs, 'East US', 'Microsoft Azure'],
  ] as [Environment, string, string][]) {
    const tag = env === prodEu ? 'EU' : 'US';
    const cluster = b.host(`Kubernetes ${tag}`, {
      kind: 'cluster',
      technology: 'Kubernetes (AKS), 24 nodes',
      provider,
      location: region,
      environment: env,
      description: 'Runs every containerised app of the group.',
    });
    b.host(`Commerce namespace ${tag}`, {
      kind: 'container-runtime',
      technology: 'Kubernetes namespace',
      parent: cluster,
      runs: appsOf('E-commerce Platform', 'Identity Platform', 'Loyalty'),
    });
    b.host(`Orders namespace ${tag}`, {
      kind: 'container-runtime',
      technology: 'Kubernetes namespace',
      parent: cluster,
      runs: appsOf(
        'Order Management',
        'Payments',
        'Fulfilment & Logistics',
        'Inventory & Supply Chain',
      ),
    });
    b.host(`Platform namespace ${tag}`, {
      kind: 'container-runtime',
      technology: 'Kubernetes namespace',
      parent: cluster,
      runs: appsOf(
        'Customer Service',
        'Marketing',
        'Notifications',
        'Integration Platform',
        'Data Platform',
      ),
    });
    b.host(`PostgreSQL ${tag}`, {
      kind: 'database-service',
      technology: 'Azure Database for PostgreSQL (zone redundant)',
      provider,
      location: region,
      environment: env,
      runs: storesNamed(
        'Identity DB',
        'Product DB',
        'Order DB',
        'Ledger DB',
        'Inventory DB',
        'Shipment DB',
        'Ticket DB',
        'Loyalty DB',
        'Marketing DB',
      ),
    });
    b.host(`Redis ${tag}`, {
      kind: 'database-service',
      technology: 'Azure Cache for Redis',
      provider,
      location: region,
      environment: env,
      runs: storesNamed('Session Cache', 'Cart Cache'),
    });
    b.host(`Search cluster ${tag}`, {
      kind: 'vm',
      technology: 'Elasticsearch, 3 VMs',
      provider,
      location: region,
      environment: env,
      runs: storesNamed('Search Index'),
    });
    b.host(`Object storage ${tag}`, {
      kind: 'cloud-service',
      technology: 'Azure Blob Storage',
      provider,
      location: region,
      environment: env,
      runs: storesNamed('Document Store', 'Media Library', 'Data Lake'),
    });
  }
  // One Kafka cluster and one warehouse serve both regions: single points of failure on purpose.
  b.host('Kafka cluster', {
    kind: 'cluster',
    technology: 'Apache Kafka, 5 brokers',
    provider: 'Confluent Cloud',
    location: 'West Europe',
    environment: prodEu,
    description: 'Shared by both regions; replicated to the US with a delay.',
    runs: storesNamed('Event Bus', 'Order Events', 'Notification Queue'),
  });
  b.host('Data warehouse', {
    kind: 'cloud-service',
    technology: 'Snowflake',
    provider: 'Snowflake',
    location: 'West Europe',
    environment: prodEu,
    runs: storesNamed('Data Warehouse', 'Feature Store'),
  });
  b.host('CDN', {
    kind: 'network',
    technology: 'Azure Front Door',
    provider: 'Microsoft Azure',
    environment: prodEu,
    url: 'https://www.retail.example',
    description: 'Serves the storefront and media, in front of both regions.',
    runs: [obj('Storefront Web'), obj('Media Library')],
  });
  b.host('Legacy integration server', {
    kind: 'server',
    technology: 'Windows Server 2019, IIS',
    provider: 'On-premises',
    location: 'Head office data centre',
    environment: prodEu,
    description: 'Still runs the EDI connector for suppliers. No failover.',
    runs: [obj('EDI Connector'), obj('Supplier Portal')],
  });
  const storeServer = b.host('Store server (per store)', {
    kind: 'server',
    technology: 'Intel NUC, Ubuntu',
    provider: 'On-premises',
    location: 'Back room of every store',
    environment: stores,
  });
  b.host('Store Docker', {
    kind: 'container-runtime',
    technology: 'Docker Compose',
    parent: storeServer,
    runs: [obj('Store Sync Service'), obj('Store DB')],
  });
  b.host('Tills', {
    kind: 'other',
    technology: 'Android POS terminals',
    location: 'Every store',
    environment: stores,
    runs: [obj('POS Terminal App')],
  });
  const devCluster = b.host('Shared dev cluster', {
    kind: 'cluster',
    technology: 'Kubernetes (k3s)',
    provider: 'On-premises (Proxmox)',
    location: 'Head office data centre',
    environment: dev,
  });
  b.host('Dev namespaces', {
    kind: 'container-runtime',
    technology: 'One namespace per team',
    parent: devCluster,
    runs: all.filter(
      (o) =>
        runnable(o) && !['Store Sync Service', 'Store DB', 'POS Terminal App'].includes(o.name),
    ),
  });

  return b.build();
}

function publicUrl(host: string, env: Environment): string {
  switch (env.name) {
    case 'Production EU':
      return `https://${host}.retail.example`;
    case 'Production US':
      return `https://${host}.us.retail.example`;
    default:
      return `https://${host}.${env.name.toLowerCase()}.retail.example`;
  }
}

// ---------------------------------------------------------------------------
// The model, as data
// ---------------------------------------------------------------------------

type Part = [
  type: 'app' | 'store',
  name: string,
  technologies: string[],
  description: string,
  components?: [name: string, technologies: string[], description: string][],
];

interface SystemDef {
  name: string;
  description: string;
  technologies?: string[];
  external?: boolean;
  tags?: string[];
  parts?: Part[];
  /** Host name of its public apps, e.g. "shop" for shop.retail.example. */
  publicHost?: string;
  ci?: string;
  /** Partner domain (external systems). */
  domain?: string;
}

const ACTORS: [string, string][] = [
  ['Online Customer', 'Shops on the website and in the mobile app.'],
  ['Store Associate', 'Sells in a physical store and helps customers at the till.'],
  ['Warehouse Operator', 'Receives goods, picks orders and handles returns.'],
  ['Customer Service Agent', 'Answers chats, calls and emails from customers.'],
  ['Marketing Manager', 'Plans campaigns and promotions.'],
  ['Merchandiser', 'Maintains the product range, prices and images.'],
  ['Finance Controller', 'Reconciles payments and closes the books.'],
  ['Data Analyst', 'Builds reports and forecasts from the data platform.'],
  ['Supplier', 'Delivers goods and confirms purchase orders.'],
  ['Courier', 'Delivers parcels to customers.'],
];

const SYSTEMS: SystemDef[] = [
  {
    name: 'Identity Platform',
    description: 'Sign-in, accounts and consent for customers and staff.',
    tags: ['platform'],
    publicHost: 'login',
    parts: [
      ['app', 'Auth Service', ['Keycloak'], 'OpenID Connect provider for every app.'],
      [
        'app',
        'Customer Profile Service',
        ['Kotlin', 'Spring Boot'],
        'Addresses, preferences and consent.',
      ],
      [
        'app',
        'Staff Directory Sync',
        ['Go'],
        'Mirrors staff accounts from the corporate directory.',
      ],
      ['store', 'Identity DB', ['PostgreSQL'], 'Accounts, credentials and consents.'],
      ['store', 'Session Cache', ['Redis'], 'Short-lived sessions and tokens.'],
    ],
  },
  {
    name: 'E-commerce Platform',
    description: 'The online shop: browsing, search, basket and checkout.',
    tags: ['core', 'revenue'],
    publicHost: 'shop',
    parts: [
      ['app', 'Storefront Web', ['Next.js', 'TypeScript'], 'Server-rendered shop for browsers.'],
      ['app', 'Mobile BFF', ['Node.js', 'GraphQL'], 'Backend for the mobile apps.'],
      [
        'app',
        'Product API',
        ['Java', 'Spring Boot'],
        'Products, variants, images and availability.',
        [
          ['Catalogue Controller', ['Spring MVC'], 'REST endpoints for products and categories.'],
          ['Availability Resolver', ['Java'], 'Combines warehouse and store stock.'],
          ['Product Repository', ['JPA'], 'Reads and writes product data.'],
          ['Media Resolver', ['Java'], 'Builds image URLs for the CDN.'],
        ],
      ],
      ['app', 'Search Service', ['Java'], 'Full-text search, filters and suggestions.'],
      [
        'app',
        'Search Indexer',
        ['Kotlin', 'Kafka Streams'],
        'Keeps the search index in step with products and stock.',
      ],
      ['app', 'Pricing Engine', ['Go'], 'Prices, promotions and member discounts.'],
      [
        'app',
        'Recommendation Service',
        ['Python', 'FastAPI'],
        '"You may also like" and personal ranking.',
      ],
      ['app', 'Cart Service', ['Go'], 'Baskets and saved lists.'],
      [
        'app',
        'Checkout Service',
        ['Kotlin', 'Spring Boot'],
        'Turns a basket into a paid order.',
        [
          [
            'Checkout Controller',
            ['Spring WebFlux'],
            'Steps of the checkout: address, delivery, payment.',
          ],
          ['Basket Validator', ['Kotlin'], 'Checks prices and stock before payment.'],
          ['Delivery Options', ['Kotlin'], 'Offers delivery slots and pickup points.'],
          ['Tax Client', ['Kotlin'], 'Calls the tax engine.'],
          ['Payment Client', ['Kotlin'], 'Starts and confirms payments.'],
          ['Order Submitter', ['Kotlin'], 'Hands the paid basket to order management.'],
        ],
      ],
      ['store', 'Product DB', ['PostgreSQL'], 'Product master data.'],
      ['store', 'Search Index', ['Elasticsearch'], 'Denormalised products for search.'],
      ['store', 'Cart Cache', ['Redis'], 'Baskets of signed-in and anonymous customers.'],
      ['store', 'Media Library', ['Blob storage'], 'Product images and videos.'],
    ],
  },
  {
    name: 'Mobile Apps',
    description: 'Native shopping apps for iOS and Android.',
    publicHost: 'app',
    ci: 'Bitrise',
    parts: [
      ['app', 'Mobile App', ['Swift', 'Kotlin'], 'The shopping app in the app stores.'],
      ['app', 'Remote Config', ['Node.js'], 'Feature flags and forced-update rules for the apps.'],
    ],
  },
  {
    name: 'Order Management',
    description: 'Every order from every channel, from acceptance to invoice and return.',
    tags: ['core'],
    parts: [
      [
        'app',
        'Order API',
        ['Java', 'Quarkus'],
        'Accepts orders from the web, the apps and the stores.',
      ],
      [
        'app',
        'Order Orchestrator',
        ['Java', 'Temporal'],
        'Runs the order saga: stock, payment, shipping, compensation.',
        [
          ['Saga Coordinator', ['Temporal workflow'], 'The steps of an order and their order.'],
          [
            'Compensation Handler',
            ['Java'],
            'Releases stock and voids payments when a step fails.',
          ],
          ['Status Tracker', ['Java'], 'Keeps the order status the customer sees.'],
          ['Split Shipment Planner', ['Java'], 'Splits an order over warehouses and stores.'],
        ],
      ],
      [
        'app',
        'Returns Service',
        ['Java', 'Quarkus'],
        'Return requests, labels and inspection results.',
      ],
      ['app', 'Invoice Generator', ['Python'], 'Creates PDF invoices and credit notes.'],
      ['store', 'Order DB', ['PostgreSQL'], 'Orders, lines, statuses and returns.'],
      ['store', 'Order Events', ['Kafka topic'], 'OrderAccepted, OrderConfirmed, OrderShipped, …'],
      ['store', 'Document Store', ['Blob storage'], 'Invoices, credit notes and labels.'],
    ],
  },
  {
    name: 'Payments',
    description: 'Payment methods, fraud checks, refunds and the payment ledger.',
    tags: ['core', 'pci'],
    publicHost: 'pay',
    parts: [
      ['app', 'Payment Gateway', ['Go'], 'One API in front of every payment provider.'],
      ['app', 'Fraud Detection', ['Python', 'scikit-learn'], 'Scores each payment for fraud risk.'],
      ['app', 'Refund Service', ['Go'], 'Refunds to the original payment method.'],
      ['app', 'Settlement Reconciler', ['Python'], 'Matches payouts to payments every night.'],
      ['store', 'Ledger DB', ['PostgreSQL'], 'Every payment, refund and payout.'],
    ],
  },
  {
    name: 'Inventory & Supply Chain',
    description: 'Stock in warehouses and stores, purchasing and replenishment.',
    parts: [
      ['app', 'Inventory Service', ['Java'], 'Stock per location, reservations and movements.'],
      ['app', 'Replenishment Planner', ['Python'], 'Proposes purchase orders from the forecast.'],
      ['app', 'Supplier Portal', ['ASP.NET'], 'Suppliers confirm orders and announce deliveries.'],
      ['app', 'EDI Connector', ['BizTalk'], 'EDIFACT messages to and from large suppliers.'],
      ['store', 'Inventory DB', ['PostgreSQL'], 'Stock levels and reservations.'],
    ],
  },
  {
    name: 'Fulfilment & Logistics',
    description: 'Shipments, carriers and parcel tracking.',
    parts: [
      ['app', 'Shipping Service', ['Kotlin'], 'Books shipments and chooses the carrier.'],
      ['app', 'Carrier Integration', ['Node.js'], 'Labels and status updates from every carrier.'],
      ['app', 'Tracking API', ['Node.js'], 'Where is my parcel, for customers and service agents.'],
      ['store', 'Shipment DB', ['PostgreSQL'], 'Shipments, labels and tracking events.'],
    ],
  },
  {
    name: 'Point of Sale',
    description: 'Tills and store servers in every physical store.',
    ci: 'Azure DevOps',
    parts: [
      [
        'app',
        'POS Terminal App',
        ['Kotlin', 'Android'],
        'The till: sales, returns and click & collect.',
      ],
      [
        'app',
        'Store Sync Service',
        ['Go'],
        'Queues sales and syncs prices and stock with head office.',
      ],
      ['store', 'Store DB', ['SQLite'], 'Prices, stock and sales of one store; works offline.'],
    ],
  },
  {
    name: 'Customer Service',
    description: 'Tickets, chat and the help centre.',
    publicHost: 'help',
    parts: [
      [
        'app',
        'Agent Desktop',
        ['React'],
        'One screen with the customer, their orders and tickets.',
      ],
      ['app', 'Chatbot', ['Python', 'LLM'], 'Answers common questions and hands over to an agent.'],
      ['app', 'Help Centre', ['Next.js'], 'Public help articles and contact forms.'],
      ['store', 'Ticket DB', ['PostgreSQL'], 'Tickets, conversations and notes.'],
    ],
  },
  {
    name: 'Loyalty',
    description: 'The membership programme: points, tiers and member prices.',
    publicHost: 'members',
    parts: [
      ['app', 'Loyalty API', ['C#', '.NET'], 'Membership, points balance and rewards.'],
      ['app', 'Points Engine', ['C#', '.NET'], 'Earns points from purchases, expires old points.'],
      ['store', 'Loyalty DB', ['PostgreSQL'], 'Members, points and rewards.'],
    ],
  },
  {
    name: 'Marketing',
    description: 'Campaigns, segments and personalised messages.',
    parts: [
      ['app', 'Campaign Manager', ['React', 'Node.js'], 'Plans campaigns and promotions.'],
      ['app', 'Segmentation Service', ['Python'], 'Builds audiences from behaviour and purchases.'],
      ['store', 'Marketing DB', ['PostgreSQL'], 'Campaigns, audiences and results.'],
    ],
  },
  {
    name: 'Notifications',
    description: 'Every email, SMS and push message to customers, in one place.',
    tags: ['platform'],
    parts: [
      ['app', 'Notification Router', ['Go'], 'Chooses channel and template, respects consent.'],
      ['app', 'Template Service', ['Node.js'], 'Renders messages in 14 languages.'],
      ['store', 'Notification Queue', ['Kafka topic'], 'Messages waiting to be sent.'],
    ],
  },
  {
    name: 'Integration Platform',
    description: 'The API gateway, the event bus and the integration hub between systems.',
    tags: ['platform'],
    publicHost: 'api',
    parts: [
      ['app', 'API Gateway', ['Kong'], 'Public and partner APIs: auth, rate limits, routing.'],
      [
        'app',
        'Integration Hub',
        ['Apache Camel'],
        'Batch and file integrations, mapping between systems.',
      ],
      ['store', 'Event Bus', ['Apache Kafka'], 'Business events shared between systems.'],
    ],
  },
  {
    name: 'Data Platform',
    description: 'Collects events and data from every system for reporting and machine learning.',
    tags: ['platform'],
    parts: [
      ['app', 'Event Collector', ['Go'], 'Click-stream and app events.'],
      ['app', 'Stream Processor', ['Apache Flink'], 'Cleans and enriches events in real time.'],
      ['app', 'BI Dashboards', ['Apache Superset'], 'Sales, stock and marketing reports.'],
      ['app', 'Forecasting', ['Python', 'Prophet'], 'Demand forecast per product and location.'],
      ['store', 'Data Lake', ['Parquet', 'Blob storage'], 'Raw events and nightly extracts.'],
      ['store', 'Data Warehouse', ['Snowflake'], 'Modelled data for reporting.'],
      ['store', 'Feature Store', ['Feast'], 'Features for recommendations and fraud.'],
    ],
  },
  // --- Partners --------------------------------------------------------------
  {
    name: 'Card Processor',
    description: 'Card and wallet payments.',
    technologies: ['REST'],
    external: true,
    domain: 'cards.example',
  },
  {
    name: 'Buy Now Pay Later',
    description: 'Pay in instalments.',
    technologies: ['REST'],
    external: true,
    domain: 'bnpl.example',
  },
  {
    name: 'Tax Engine',
    description: 'VAT and sales tax per country and state.',
    technologies: ['REST'],
    external: true,
    domain: 'tax.example',
  },
  {
    name: 'Parcel Carriers',
    description: 'Parcel delivery in 30 countries.',
    technologies: ['REST', 'SFTP'],
    external: true,
    domain: 'carriers.example',
  },
  {
    name: 'Email Delivery Provider',
    description: 'Transactional and marketing email.',
    technologies: ['SMTP', 'REST'],
    external: true,
    domain: 'mail.example',
  },
  {
    name: 'SMS Gateway',
    description: 'Text messages worldwide.',
    technologies: ['REST'],
    external: true,
    domain: 'sms.example',
  },
  {
    name: 'Push Services',
    description: 'Push notifications to iOS and Android.',
    technologies: ['APNs', 'FCM'],
    external: true,
    domain: 'push.example',
  },
  {
    name: 'Ad Platforms',
    description: 'Search and social advertising.',
    technologies: ['REST'],
    external: true,
    domain: 'ads.example',
  },
  {
    name: 'Address Validation',
    description: 'Checks and completes addresses.',
    technologies: ['REST'],
    external: true,
    domain: 'address.example',
  },
  {
    name: 'Corporate Directory',
    description: 'Staff accounts and groups.',
    technologies: ['SCIM', 'LDAP'],
    external: true,
    domain: 'directory.example',
  },
  {
    name: 'Bank',
    description: 'Payouts and bank statements.',
    technologies: ['SFTP', 'camt.053'],
    external: true,
    domain: 'bank.example',
  },
];

/** [from, to, description, technology] */
/**
 * [from, to, description, technology]. The website, the apps, the tills and the service desk
 * reach the domains through the API gateway, and domains tell each other what happened through
 * the event bus (drawn from the bus to whoever it delivers to): direct calls between domains are
 * kept to the few that a checkout or an order really needs.
 */
const CONNECTIONS: [string, string, string, string][] = [
  // People
  ['Online Customer', 'Storefront Web', 'Browses and buys', 'HTTPS'],
  ['Online Customer', 'Mobile App', 'Shops on the go', 'iOS / Android'],
  ['Online Customer', 'Help Centre', 'Looks for help, contacts support', 'HTTPS'],
  ['Online Customer', 'Chatbot', 'Chats', 'WebSocket'],
  ['Store Associate', 'POS Terminal App', 'Sells and handles returns', 'Touch screen'],
  ['Warehouse Operator', 'Inventory Service', 'Books goods in and out', 'Handheld scanner'],
  ['Warehouse Operator', 'Shipping Service', 'Prints labels, closes parcels', 'HTTPS'],
  ['Warehouse Operator', 'Returns Service', 'Records inspected returns', 'Handheld scanner'],
  ['Customer Service Agent', 'Agent Desktop', 'Handles tickets and chats', 'HTTPS'],
  ['Marketing Manager', 'Campaign Manager', 'Plans campaigns', 'HTTPS'],
  ['Merchandiser', 'Product API', 'Maintains products and images', 'Back-office UI'],
  ['Merchandiser', 'Pricing Engine', 'Sets prices and promotions', 'Back-office UI'],
  ['Finance Controller', 'BI Dashboards', 'Reads financial reports', 'HTTPS'],
  ['Finance Controller', 'Settlement Reconciler', 'Resolves unmatched payments', 'HTTPS'],
  ['Data Analyst', 'BI Dashboards', 'Builds reports', 'HTTPS'],
  ['Data Analyst', 'Data Warehouse', 'Queries', 'SQL'],
  ['Supplier', 'Supplier Portal', 'Confirms purchase orders', 'HTTPS'],
  ['Parcel Carriers', 'Courier', 'Assigns deliveries', 'Driver app'],
  ['Courier', 'Online Customer', 'Delivers parcels', 'In person'],
  ['Courier', 'Warehouse Operator', 'Brings returned parcels', 'In person'],

  // Identity
  ['Storefront Web', 'Auth Service', 'Signs customers in', 'OIDC'],
  ['Mobile App', 'Auth Service', 'Signs customers in', 'OIDC / PKCE'],
  ['Agent Desktop', 'Auth Service', 'Signs staff in', 'OIDC'],
  ['Auth Service', 'Identity DB', 'Reads and writes accounts', 'SQL'],
  ['Auth Service', 'Session Cache', 'Stores sessions', 'RESP'],
  ['Customer Profile Service', 'Identity DB', 'Reads and writes profiles', 'SQL'],
  ['Customer Profile Service', 'Address Validation', 'Validates addresses', 'HTTPS'],
  ['Staff Directory Sync', 'Corporate Directory', 'Reads staff and groups', 'SCIM'],
  ['Staff Directory Sync', 'Auth Service', 'Provisions staff accounts', 'Admin API'],

  // Channels: the website and the apps
  ['Storefront Web', 'API Gateway', 'Calls the shop APIs', 'JSON/HTTPS'],
  ['Storefront Web', 'Media Library', 'Loads images', 'HTTPS via CDN'],
  ['Storefront Web', 'Event Collector', 'Sends click events', 'HTTPS'],
  ['Mobile BFF', 'Event Collector', 'Forwards app events', 'HTTPS'],
  ['Mobile App', 'Mobile BFF', 'Calls', 'GraphQL'],
  ['Mobile App', 'Remote Config', 'Reads feature flags', 'HTTPS'],
  ['Mobile BFF', 'API Gateway', 'Calls the shop APIs', 'JSON/HTTPS'],

  // The API gateway routes every outside call to its domain
  ['API Gateway', 'Auth Service', 'Validates tokens', 'JWKS'],
  ['API Gateway', 'Catalogue Controller', 'Routes product requests', 'HTTP'],
  ['API Gateway', 'Search Service', 'Routes search', 'HTTP'],
  ['API Gateway', 'Recommendation Service', 'Routes recommendations', 'HTTP'],
  ['API Gateway', 'Cart Service', 'Routes basket calls', 'HTTP'],
  ['API Gateway', 'Checkout Controller', 'Routes checkout', 'HTTP'],
  ['API Gateway', 'Customer Profile Service', 'Routes account calls', 'HTTP'],
  ['API Gateway', 'Order API', 'Routes order lookups', 'HTTP'],
  ['API Gateway', 'Returns Service', 'Routes returns', 'HTTP'],
  ['API Gateway', 'Tracking API', 'Routes parcel tracking', 'HTTP'],
  ['API Gateway', 'Loyalty API', 'Routes member cards and points', 'HTTP'],
  ['API Gateway', 'Payment Gateway', 'Routes in-store card payments', 'HTTP'],
  ['API Gateway', 'Refund Service', 'Routes goodwill refunds', 'HTTP'],

  // Product API inside
  ['Catalogue Controller', 'Product Repository', 'Reads products', 'In-process'],
  ['Catalogue Controller', 'Availability Resolver', 'Adds stock to products', 'In-process'],
  ['Catalogue Controller', 'Media Resolver', 'Adds image URLs', 'In-process'],
  ['Catalogue Controller', 'Pricing Engine', 'Gets prices', 'gRPC'],
  ['Product Repository', 'Product DB', 'Reads and writes', 'SQL'],
  ['Product Repository', 'Event Bus', 'Publishes ProductChanged', 'Kafka'],
  ['Availability Resolver', 'Inventory Service', 'Gets stock per location', 'gRPC'],
  ['Media Resolver', 'Media Library', 'Lists media', 'Blob API'],

  // Search, pricing, recommendations, basket
  ['Search Service', 'Search Index', 'Queries', 'HTTP'],
  ['Event Bus', 'Search Indexer', 'Delivers product, price and stock changes', 'Kafka'],
  ['Search Indexer', 'Search Index', 'Writes documents', 'HTTP'],
  ['Pricing Engine', 'Loyalty API', 'Gets member prices', 'gRPC'],
  ['Pricing Engine', 'Event Bus', 'Publishes PriceChanged', 'Kafka'],
  ['Recommendation Service', 'Search Service', 'Fetches candidates', 'HTTP'],
  ['Recommendation Service', 'Feature Store', 'Reads features', 'gRPC'],
  ['Cart Service', 'Cart Cache', 'Stores baskets', 'RESP'],
  ['Cart Service', 'Pricing Engine', 'Prices the basket', 'gRPC'],

  // Checkout inside
  ['Checkout Controller', 'Basket Validator', 'Validates the basket', 'In-process'],
  ['Checkout Controller', 'Delivery Options', 'Gets delivery options', 'In-process'],
  ['Checkout Controller', 'Payment Client', 'Starts the payment', 'In-process'],
  ['Checkout Controller', 'Order Submitter', 'Submits the order', 'In-process'],
  ['Basket Validator', 'Cart Service', 'Reads the basket', 'gRPC'],
  ['Basket Validator', 'Inventory Service', 'Checks stock', 'gRPC'],
  ['Basket Validator', 'Tax Client', 'Adds taxes', 'In-process'],
  ['Tax Client', 'Tax Engine', 'Calculates VAT', 'HTTPS'],
  ['Delivery Options', 'Shipping Service', 'Gets slots and pickup points', 'gRPC'],
  ['Payment Client', 'Payment Gateway', 'Authorises the payment', 'gRPC'],
  ['Order Submitter', 'Order API', 'Creates the order', 'JSON/HTTPS'],

  // Orders
  ['Order API', 'Order Orchestrator', 'Starts the order saga', 'Temporal'],
  ['Order API', 'Order DB', 'Reads orders', 'SQL'],
  ['Order Orchestrator', 'Order DB', 'Writes order status', 'SQL'],
  ['Order Orchestrator', 'Inventory Service', 'Reserves and releases stock', 'gRPC'],
  ['Order Orchestrator', 'Payment Gateway', 'Captures or voids', 'gRPC'],
  ['Order Orchestrator', 'Shipping Service', 'Books shipments', 'gRPC'],
  ['Order Orchestrator', 'Points Engine', 'Earns points', 'gRPC'],
  ['Order Orchestrator', 'Order Events', 'Publishes order events', 'Kafka'],
  ['Saga Coordinator', 'Split Shipment Planner', 'Plans shipments', 'In-process'],
  ['Saga Coordinator', 'Status Tracker', 'Reports progress', 'In-process'],
  ['Saga Coordinator', 'Compensation Handler', 'Rolls back on failure', 'In-process'],
  ['Split Shipment Planner', 'Inventory Service', 'Finds stock per location', 'gRPC'],
  ['Status Tracker', 'Order DB', 'Writes status', 'SQL'],
  ['Compensation Handler', 'Payment Gateway', 'Voids payments', 'gRPC'],
  ['Order Events', 'Invoice Generator', 'Delivers OrderConfirmed', 'Kafka'],
  ['Invoice Generator', 'Document Store', 'Stores PDF invoices', 'Blob API'],
  ['Order Events', 'Event Bus', 'Mirrored to the shared bus', 'MirrorMaker'],
  ['Returns Service', 'Order DB', 'Records returns', 'SQL'],
  ['Returns Service', 'Carrier Integration', 'Creates return labels', 'gRPC'],
  ['Returns Service', 'Refund Service', 'Approves refunds', 'gRPC'],

  // Payments
  ['Payment Gateway', 'Fraud Detection', 'Scores the payment', 'gRPC'],
  ['Payment Gateway', 'Card Processor', 'Authorises and captures', 'HTTPS'],
  ['Payment Gateway', 'Buy Now Pay Later', 'Creates instalment plans', 'HTTPS'],
  ['Payment Gateway', 'Ledger DB', 'Records payments', 'SQL'],
  ['Refund Service', 'Card Processor', 'Refunds to the card', 'HTTPS'],
  ['Refund Service', 'Ledger DB', 'Records refunds', 'SQL'],
  ['Settlement Reconciler', 'Card Processor', 'Downloads settlement reports', 'SFTP'],
  ['Settlement Reconciler', 'Bank', 'Reads statements', 'SFTP'],
  ['Settlement Reconciler', 'Ledger DB', 'Matches payouts', 'SQL'],

  // Inventory and suppliers
  ['Inventory Service', 'Inventory DB', 'Reads and writes stock', 'SQL'],
  ['Inventory Service', 'Event Bus', 'Publishes StockChanged', 'Kafka'],
  ['Supplier Portal', 'Inventory Service', 'Announces deliveries', 'REST'],
  ['Replenishment Planner', 'Inventory Service', 'Reads stock', 'gRPC'],
  ['Replenishment Planner', 'Forecasting', 'Reads the demand forecast', 'SQL'],
  ['Replenishment Planner', 'EDI Connector', 'Sends purchase orders', 'File drop'],
  ['EDI Connector', 'Supplier', 'Exchanges orders and invoices', 'EDIFACT/AS2'],

  // Fulfilment
  ['Shipping Service', 'Shipment DB', 'Stores shipments', 'SQL'],
  ['Shipping Service', 'Carrier Integration', 'Books with a carrier', 'gRPC'],
  ['Carrier Integration', 'Parcel Carriers', 'Labels and status', 'REST / SFTP'],
  ['Carrier Integration', 'Shipment DB', 'Writes tracking events', 'SQL'],
  ['Carrier Integration', 'Event Bus', 'Publishes ParcelStatusChanged', 'Kafka'],
  ['Tracking API', 'Shipment DB', 'Reads tracking', 'SQL'],

  // Stores
  ['POS Terminal App', 'Store Sync Service', 'Queues sales', 'Local HTTP'],
  ['POS Terminal App', 'Store DB', 'Reads prices and stock', 'SQLite'],
  ['POS Terminal App', 'API Gateway', 'Card payments and member cards', 'HTTPS'],
  ['Store Sync Service', 'Store DB', 'Syncs', 'SQLite'],
  ['Store Sync Service', 'Integration Hub', 'Sends sales, gets prices and stock', 'HTTPS batch'],
  ['Integration Hub', 'Inventory Service', 'Updates stock from store sales', 'REST'],
  ['Integration Hub', 'Pricing Engine', 'Reads store prices', 'REST'],
  ['Integration Hub', 'Order API', 'Click & collect orders', 'REST'],
  ['Integration Hub', 'Data Lake', 'Nightly extracts', 'Parquet'],

  // Customer service
  ['Agent Desktop', 'Ticket DB', 'Reads and writes tickets', 'SQL'],
  ['Agent Desktop', 'API Gateway', 'Looks up orders, parcels, customers; refunds', 'JSON/HTTPS'],
  ['Chatbot', 'API Gateway', 'Answers order questions', 'JSON/HTTPS'],
  ['Chatbot', 'Agent Desktop', 'Hands over to an agent', 'WebSocket'],
  ['Help Centre', 'Ticket DB', 'Creates tickets from forms', 'SQL'],

  // Loyalty
  ['Loyalty API', 'Loyalty DB', 'Reads members and points', 'SQL'],
  ['Points Engine', 'Loyalty DB', 'Books points', 'SQL'],
  ['Points Engine', 'Event Bus', 'Publishes TierChanged', 'Kafka'],

  // Marketing
  ['Campaign Manager', 'Marketing DB', 'Stores campaigns', 'SQL'],
  ['Campaign Manager', 'Segmentation Service', 'Selects an audience', 'REST'],
  ['Campaign Manager', 'Pricing Engine', 'Creates promotions', 'REST'],
  ['Campaign Manager', 'Notification Router', 'Sends campaign messages', 'REST'],
  ['Campaign Manager', 'Ad Platforms', 'Uploads audiences and budgets', 'HTTPS'],
  ['Segmentation Service', 'Marketing DB', 'Stores audiences', 'SQL'],
  ['Segmentation Service', 'Data Warehouse', 'Reads purchase history', 'SQL'],

  // Notifications
  ['Event Bus', 'Notification Router', 'Delivers order, parcel and tier events', 'Kafka'],
  ['Notification Router', 'Customer Profile Service', 'Checks consent and language', 'gRPC'],
  ['Notification Router', 'Template Service', 'Renders the message', 'gRPC'],
  ['Notification Router', 'Notification Queue', 'Queues messages', 'Kafka'],
  ['Notification Router', 'Email Delivery Provider', 'Sends email', 'SMTP'],
  ['Notification Router', 'SMS Gateway', 'Sends SMS', 'HTTPS'],
  ['Notification Router', 'Push Services', 'Sends push messages', 'HTTP/2'],
  ['Email Delivery Provider', 'Online Customer', 'Delivers email', 'SMTP'],
  ['SMS Gateway', 'Online Customer', 'Delivers text messages', 'SMS'],
  ['Push Services', 'Mobile App', 'Delivers push messages', 'APNs / FCM'],

  // Data platform
  ['Event Collector', 'Stream Processor', 'Forwards click and app events', 'HTTP'],
  ['Event Bus', 'Stream Processor', 'Delivers every business event', 'Kafka'],
  ['Stream Processor', 'Data Lake', 'Writes enriched events', 'Parquet'],
  ['Stream Processor', 'Feature Store', 'Updates real-time features', 'gRPC'],
  ['Data Lake', 'Data Warehouse', 'Loaded every hour', 'Snowpipe'],
  ['BI Dashboards', 'Data Warehouse', 'Queries', 'SQL'],
  ['Forecasting', 'Data Warehouse', 'Reads sales history', 'SQL'],
  ['Forecasting', 'Feature Store', 'Writes forecasts', 'gRPC'],
];

// ---------------------------------------------------------------------------
// Automatic layout
// ---------------------------------------------------------------------------

const GAP_X = 140;
const GAP_Y = 60;
/** Extra room between what is inside a diagram's scope and what is outside it. */
const FRAME_GAP = 120;

/**
 * Places what a diagram shows. Uses the positions stored by `pnpm layout:demo` when they
 * cover exactly what the diagram shows; otherwise (the model changed since `pnpm layout:demo`)
 * falls back to a simple layout of what the diagram shows (the scope's children, plus whatever
 * outside them they talk to, lifted to the level of the diagram) in layers from left to right, following the direction of
 * the connections, and orders each layer to keep lines short.
 */
function layoutDiagram(
  b: SnapshotBuilder,
  diagram: Diagram,
  scope: ModelObject | null,
  objects: readonly ModelObject[],
  connections: readonly Connection[],
  useStored: boolean,
): void {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const chain = (o: ModelObject): ModelObject[] => {
    const out: ModelObject[] = [];
    for (let c: ModelObject | undefined = o; c; c = c.parentId ? byId.get(c.parentId) : undefined)
      out.unshift(c);
    return out; // root first
  };
  const scopeChain = scope ? chain(scope) : [];
  // The object that represents `o` on this diagram, or null when it cannot be shown there.
  const visible = (o: ModelObject): ModelObject | null => {
    const c = chain(o);
    if (scope && c.some((x) => x.id === scope.id)) {
      const i = c.findIndex((x) => x.id === scope.id);
      return c[i + 1] ?? null; // the scope itself is not on its own diagram
    }
    let common = 0;
    while (
      common < c.length &&
      common < scopeChain.length &&
      c[common]!.id === scopeChain[common]!.id
    )
      common++;
    const shown = c[common] ?? null;
    if (!shown) return null;
    if (diagram.level === 'context' && shown.type !== 'actor' && shown.type !== 'system')
      return null;
    if (diagram.level === 'app' && shown.type === 'component') return null;
    return shown;
  };

  const inside = scope
    ? objects.filter((o) => o.parentId === scope.id)
    : objects.filter((o) => o.parentId === null);
  const nodes = new Map(inside.map((o) => [o.id, o]));
  const edges = new Set<string>();
  for (const c of connections) {
    const a = visible(byId.get(c.originId)!);
    const t = visible(byId.get(c.targetId)!);
    if (!a || !t || a.id === t.id) continue;
    // Only what touches the inside of this diagram (on the context diagram: everything).
    if (scope && !inside.some((o) => o.id === a.id || o.id === t.id)) continue;
    nodes.set(a.id, a);
    nodes.set(t.id, t);
    edges.add(`${a.id} ${t.id}`);
  }

  // Positions optimised for readability by `pnpm layout:demo`, when they still fit.
  const stored = useStored ? ENTERPRISE_LAYOUT[scope?.name ?? ''] : undefined;
  const names = [...nodes.values()].map((o) => o.name);
  if (stored && names.length === Object.keys(stored).length && names.every((n) => stored[n])) {
    for (const o of nodes.values()) b.place(diagram, o, ...stored[o.name]!);
    return;
  }

  const ids = [...nodes.keys()];
  const insideIds = new Set(inside.map((o) => o.id));
  // On a system or app diagram, the parts inside are laid out in layers in the middle, with
  // what calls them on the left and what they call on the right, outside the scope's frame.
  const layered = scope ? ids.filter((id) => insideIds.has(id)) : ids;
  const isLayered = new Set(layered);
  const out = new Map(ids.map((id) => [id, [] as string[]]));
  const into = new Map(ids.map((id) => [id, [] as string[]]));
  for (const e of edges) {
    const [a, t] = e.split(' ') as [string, string];
    out.get(a)!.push(t);
    into.get(t)!.push(a);
  }

  // Break cycles (depth-first, ignoring back edges), then take the longest path as the layer.
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const t of out.get(id)!.filter((x) => isLayered.has(x))) {
      if (state.get(t) === 1) back.add(`${id} ${t}`);
      else if (!state.has(t)) visit(t);
    }
    state.set(id, 2);
  };
  const people = (id: string) => nodes.get(id)!.type === 'actor';
  for (const id of [...layered].sort((x, y) => Number(people(y)) - Number(people(x))))
    if (!state.has(id)) visit(id);
  const layer = new Map<string, number>();
  const layerOf = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    layer.set(id, 0);
    let l = 0;
    for (const a of into.get(id)!)
      if (isLayered.has(a) && !back.has(`${a} ${id}`)) l = Math.max(l, layerOf(a) + 1);
    layer.set(id, l);
    return l;
  };
  layered.forEach(layerOf);
  // Systems nothing points at sit just before the first thing they use, not all at the left
  // (people stay at the left).
  for (const id of layered) {
    if (people(id) || into.get(id)!.some((a) => isLayered.has(a))) continue;
    const next = out.get(id)!.flatMap((t) => (isLayered.has(t) ? [layer.get(t)!] : []));
    if (next.length) layer.set(id, Math.max(0, Math.min(...next) - 1));
  }
  // Very deep chains make a wide, thin picture: fold them into at most a few columns.
  const depth = Math.max(0, ...layer.values()) + 1;
  const maxColumns = scope ? 5 : 6;
  const middle: string[][] = Array.from({ length: Math.min(depth, maxColumns) }, () => []);
  for (const id of layered) {
    const l = layer.get(id)!;
    const col = depth > maxColumns ? Math.floor((l * maxColumns) / depth) : l;
    middle[col]!.push(id);
  }
  const outside = ids.filter((id) => !isLayered.has(id));
  const callers = outside.filter((id) => people(id) || out.get(id)!.some((t) => isLayered.has(t)));
  const called = outside.filter((id) => !callers.includes(id));
  const columns = scope ? [callers, ...middle, called] : middle;
  // Which group each column belongs to (left, middle, right), to leave room for the frame.
  const groupOf = (col: string[]) => (col === callers ? 0 : col === called ? 2 : 1);
  // Order each column by the average position of its neighbours (a few sweeps both ways).
  const index = new Map<string, number>();
  const place = () => columns.forEach((col) => col.forEach((id, i) => index.set(id, i)));
  columns.forEach((col) =>
    col.sort((x, y) => nodes.get(x)!.name.localeCompare(nodes.get(y)!.name)),
  );
  place();
  const neighbours = (id: string) => [...out.get(id)!, ...into.get(id)!];
  for (let sweep = 0; sweep < 6; sweep++) {
    const order = sweep % 2 ? [...columns].reverse() : columns;
    for (const col of order) {
      const score = new Map(
        col.map((id) => {
          const ns = neighbours(id).filter((n) => index.has(n));
          const avg = ns.length
            ? ns.reduce((s, n) => s + index.get(n)! / Math.max(1, columnOf(n).length), 0) /
              ns.length
            : index.get(id)! / Math.max(1, col.length);
          return [id, avg];
        }),
      );
      col.sort((x, y) => score.get(x)! - score.get(y)!);
      place();
    }
  }
  function columnOf(id: string): string[] {
    return columns.find((c) => c.includes(id))!;
  }

  // A column much taller than the picture is wide is dealt over several narrower ones, keeping
  // the order from top to bottom.
  const maxRows = Math.max(4, Math.ceil(Math.sqrt(ids.length * 1.5)));
  const laidOut: { ids: string[]; group: number }[] = [];
  for (const col of columns.filter((c) => c.length)) {
    const parts = Math.ceil(col.length / maxRows);
    for (let p = 0; p < parts; p++)
      laidOut.push({ ids: col.filter((_, i) => i % parts === p), group: groupOf(col) });
  }

  const rowHeight = Math.max(...Object.values(DEFAULT_NODE_SIZE).map((s) => s.h)) + GAP_Y;
  const colWidth = Math.max(...Object.values(DEFAULT_NODE_SIZE).map((s) => s.w)) + GAP_X;
  const tallest = Math.max(...laidOut.map((c) => c.ids.length));
  let left = 0;
  laidOut.forEach(({ ids: col, group }, x) => {
    if (x > 0 && group !== laidOut[x - 1]!.group) left += FRAME_GAP;
    const offset = ((tallest - col.length) * rowHeight) / 2;
    col.forEach((id, y) => {
      const o = nodes.get(id)!;
      const size = DEFAULT_NODE_SIZE[o.type];
      b.place(
        diagram,
        o,
        Math.round(left + (colWidth - GAP_X - size.w) / 2),
        Math.round(offset + y * rowHeight + (rowHeight - GAP_Y - size.h) / 2),
      );
    });
    left += colWidth;
  });
}
