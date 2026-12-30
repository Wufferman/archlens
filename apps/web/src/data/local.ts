import {
  createGitService,
  createServices,
  GITHUB_COM,
  presenceColor,
  runningServices,
  ScanJobs,
  uptimeOf,
  type GitClient,
  type LandscapeUptime,
  type UptimeAnswer,
  type ChangeEvent,
  type LiveEvent,
  type PresenceLocation,
  type PresencePeer,
  type Services,
} from '@archlens/core';
import {
  deleteIndexedDb,
  MemoryRepository,
  openBrowserRepository,
  type Repository,
} from '@archlens/storage/browser';
import { OUTDATED_EVENT } from '../lib/events';
import {
  buildDemoWorkspace,
  DEMO_BACK_OFFICE_NAME,
  DEMO_ENTERPRISE_NAME,
  ModelError,
  toExportDocument,
  type ModelErrorCode,
  type Permission,
} from '@archlens/model';
import type { LiveTransport, LocalDataClient } from './client';
import { CLIENT_ID, savedDisplayName } from '../lib/client-id';

export const DEMO_DB_NAME = 'archlens-demo';

/** JSON round-trip so local results behave exactly like HTTP responses (no shared references). */
const json = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function wrap<T extends object>(group: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, fn] of Object.entries(group)) {
    out[k] = async (...args: unknown[]) =>
      json(await (fn as (...a: unknown[]) => Promise<unknown>)(...args.map(json)));
  }
  return out as T;
}

/** Runs `@archlens/core` directly in the browser, on IndexedDB (or memory as a fallback). */
export class LocalClient implements LocalDataClient {
  readonly mode = 'local' as const;
  private constructor(
    private repo: Repository,
    private persistent: boolean,
    private svc: Services,
    private readonly channelName: string,
  ) {
    this.bind();
    // Tabs of the same browser share one database: keep every tab's in-memory copy in step.
    if (persistent && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(channelName);
      this.channel.onmessage = (m) => void this.receive(m.data as TabMessage);
    }
  }

  private channel: BroadcastChannel | null = null;
  private listeners = new Set<(m: TabMessage) => void>();

  /** Another tab changed the data (or moved): apply it here, then tell the live layer. */
  private async receive(m: TabMessage) {
    if (m.type === 'changes') await this.repo.applyExternal?.(m.changes);
    for (const l of this.listeners) l(m);
  }

  /** Our own committed change: tell the other tabs. */
  private broadcast = (e: ChangeEvent) =>
    this.post({
      type: 'changes',
      landscapeIds: e.landscapeIds,
      changes: e.changes,
      origin: CLIENT_ID,
    });

  private post(m: TabMessage) {
    try {
      this.channel?.postMessage(m);
    } catch {
      /* channel closed */
    }
  }

  live(): LiveTransport {
    return new TabTransport(
      (m) => this.post(m),
      (l) => {
        this.listeners.add(l);
        return () => this.listeners.delete(l);
      },
    );
  }

  landscapes!: LocalDataClient['landscapes'];
  objects!: LocalDataClient['objects'];
  connections!: LocalDataClient['connections'];
  diagrams!: LocalDataClient['diagrams'];
  placements!: LocalDataClient['placements'];
  flows!: LocalDataClient['flows'];
  zones!: LocalDataClient['zones'];
  environments!: LocalDataClient['environments'];
  pipelines!: LocalDataClient['pipelines'];
  deployments!: LocalDataClient['deployments'];
  delivery!: LocalDataClient['delivery'];
  hosts!: LocalDataClient['hosts'];
  links!: LocalDataClient['links'];
  history!: LocalDataClient['history'];

  /**
   * The demo reads public GitHub repositories straight from the browser (anonymous, so GitHub's
   * limit of 60 requests an hour applies) and scans them locally.
   */
  git: GitClient = (() => {
    const service = createGitService({
      hosts: [GITHUB_COM],
      token: () => undefined,
      fetch: (...args) => globalThis.fetch(...args),
    });
    // Scans are jobs here too, so closing the dialog loses nothing (until the page is reloaded).
    const jobs = new ScanJobs({ concurrency: 2 });
    const start = (landscapeId: string, objectId: string, fresh?: boolean) =>
      jobs.start(
        '*',
        landscapeId,
        objectId,
        async (onProgress) =>
          service.scan(await this.svc.landscapes.snapshot(landscapeId), objectId, onProgress),
        { fresh },
      );
    return {
      hosts: async () => [
        {
          id: GITHUB_COM.id,
          kind: GITHUB_COM.kind,
          name: GITHUB_COM.name,
          baseUrl: GITHUB_COM.baseUrl,
          connected: false,
          canConnect: false,
        },
      ],
      repo: (repo) => service.repo(repo),
      list: (repo, ref, path) => service.list(repo, ref, path),
      file: (repo, ref, path) => service.file(repo, ref, path),
      readme: (repo, ref, path) => service.readme(repo, ref, path),
      commits: (repo, ref, path) => service.commits(repo, ref, path),
      pulls: (repo) => service.pulls(repo),
      repositories: (host, q, page) => service.repositories(host, q, page),
      scan: async (landscapeId, objectId, onProgress, opts) => {
        const job = start(landscapeId, objectId, opts?.fresh);
        const stop = jobs.watch(job, (e) => {
          if (e.type === 'progress') onProgress?.({ read: e.read, total: e.total });
        });
        await job.finished;
        stop();
        if (job.info.state === 'done') return json(job.proposal!);
        const f = job.info.failure!;
        throw new ModelError(f.error as ModelErrorCode, f.message, f.details);
      },
      startScans: async (landscapeId, objectIds) => {
        for (const id of objectIds) start(landscapeId, id, true);
        return jobs.list('*', landscapeId);
      },
      scans: async (landscapeId) => jobs.list('*', landscapeId),
      // The demo reads public code and receives no pushes.
      addWebhooks: async () => ({ hookUrl: '', results: [] }),
      dismissScan: async (landscapeId, objectId) => jobs.dismiss('*', landscapeId, objectId),
      activity: async () => ({}),
      dismissActivity: async () => {},
    };
  })();

  /** The demo has no sign-in: whoever uses this browser can do everything. */
  async access() {
    return {
      role: 'admin' as const,
      source: 'signin-off',
      permissions: ['read', 'edit', 'manageLandscapes', 'admin'] as Permission[],
      signInEnabled: false,
    };
  }

  async map() {
    return json({ local: await this.svc.workspace(), remotes: [] });
  }

  /**
   * The demo has no Watchkeeper: it makes up what one would say. Everything is up, except that in production the
   * first app another service needs is down (with an open incident) and the first store (or else another app) is degraded, so the views
   * show all three states.
   */
  async uptime(landscapeId: string): Promise<LandscapeUptime> {
    const snap = await this.svc.landscapes.snapshot(landscapeId);
    const services = runningServices(snap, '').sort((a, b) =>
      `${a.name}|${a.environment ?? ''}`.localeCompare(`${b.name}|${b.environment ?? ''}`),
    );
    const prod = (x: (typeof services)[number]) => /prod/i.test(x.environment ?? '');
    const needed = new Set(services.flatMap((x) => x.dependsOn));
    const down = services.find((x) => prod(x) && x.kind === 'app' && needed.has(x.id));
    const degraded =
      services.find((x) => prod(x) && x.kind === 'store' && x !== down) ??
      services.find((x) => prod(x) && x.kind === 'app' && x !== down);
    const now = Date.now();
    const watchkeeper = 'https://wufferman.github.io/watchkeeper/';
    const answer: UptimeAnswer = {
      monitors: services.map((x, i) => ({
        id: `m${i}`,
        name: x.environment ? `${x.name} (${x.environment})` : x.name,
        status: x === down ? 'down' : x === degraded ? 'degraded' : 'up',
        since: new Date(
          now - (x === down ? 7 : x === degraded ? 23 : 60 * 24 * 9) * 60_000,
        ).toISOString(),
        uptime30d: x === down ? 99.41 : x === degraded ? 99.87 : 100 - (i % 4) * 0.01,
        source: { system: 'archlens', ref: x.id },
        link: watchkeeper,
      })),
      incidents: down
        ? [
            {
              id: 'i1',
              title: `${down.name} is down`,
              status: 'open',
              severity: 'critical',
              openedAt: new Date(now - 7 * 60_000).toISOString(),
              monitors: [`m${services.indexOf(down)}`],
              link: watchkeeper,
            },
          ]
        : [],
    };
    return json(uptimeOf(snap, answer, 'archlens', 'Watchkeeper (simulated in the demo)'));
  }

  private bind() {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { seedDemo, seedDemoIfEmpty, ...landscapes } = this.svc.landscapes;
    this.landscapes = wrap(landscapes);
    this.objects = wrap(this.svc.objects);
    this.connections = wrap(this.svc.connections);
    this.diagrams = wrap(this.svc.diagrams);
    this.placements = wrap(this.svc.placements);
    this.flows = wrap(this.svc.flows);
    this.zones = wrap(this.svc.zones);
    this.environments = wrap(this.svc.environments);
    this.pipelines = wrap(this.svc.pipelines);
    this.deployments = wrap(this.svc.deployments);
    this.delivery = wrap(this.svc.delivery);
    this.hosts = wrap(this.svc.hosts);
    this.links = wrap(this.svc.links);
    this.history = wrap(this.svc.history);
  }

  static async open(name = DEMO_DB_NAME): Promise<LocalClient> {
    const { repo, persistent } = await openBrowserRepository(name, {
      onVersionChange: () => globalThis.dispatchEvent?.(new Event(OUTDATED_EVENT)),
    });
    return LocalClient.start(repo, persistent, name);
  }

  /** A throw-away demo held in memory only (when the browser database cannot be opened). */
  static async openInMemory(): Promise<LocalClient> {
    return LocalClient.start(new MemoryRepository({ driver: 'memory' }), false, 'memory');
  }

  private static async start(
    repo: Repository,
    persistent: boolean,
    name: string,
  ): Promise<LocalClient> {
    await repo.migrate();
    const client = new LocalClient(repo, persistent, createServices(repo), `archlens-live:${name}`);
    client.svc = createServices(repo, { onChange: client.broadcast, author: guestAuthor });
    client.bind();
    await client.svc.landscapes.seedDemoIfEmpty();
    await addLaterDemoLandscapes(client.svc, name);
    return client;
  }

  async info() {
    return { driver: this.persistent ? 'indexeddb' : 'memory', persistent: this.persistent };
  }

  /** Wipe the browser database and start again from the seeded demo landscape. */
  async resetDemo(name = DEMO_DB_NAME): Promise<void> {
    await this.repo.close();
    if (this.persistent) await deleteIndexedDb(name);
    const { repo, persistent } = await openBrowserRepository(name);
    await repo.migrate();
    this.repo = repo;
    this.persistent = persistent;
    this.svc = createServices(repo, { onChange: this.broadcast, author: guestAuthor });
    await this.svc.landscapes.seedDemoIfEmpty();
    this.bind();
  }
}

/** Bump when the Retail Group demo changes enough that untouched copies should be renewed. */
const ENTERPRISE_RELEASE = `${DEMO_ENTERPRISE_NAME}@2`;

/**
 * Keeps the large "Retail Group" landscape of a demo saved in this browser up to date, without
 * a reset: a demo saved before it existed gets it once, and a copy from an older release that
 * nobody has edited is replaced by the current one. Edited copies are left alone, and one that
 * was deleted stays deleted. Remembered per browser.
 */
async function addLaterDemoLandscapes(svc: Services, dbName: string): Promise<void> {
  const key = `archlens-demo-extras:${dbName}`;
  let done: string[] = [];
  try {
    done = JSON.parse(globalThis.localStorage?.getItem(key) ?? '[]');
  } catch {
    // No storage (private mode): the checks below still keep it from being added twice.
  }
  if (done.includes(ENTERPRISE_RELEASE)) return;
  const landscapes = await svc.landscapes.list();
  const current = landscapes.find((l) => l.name === DEMO_ENTERPRISE_NAME);
  const offeredBefore = done.includes(DEMO_ENTERPRISE_NAME);
  if (current && offeredBefore) {
    // From an older release. Untouched means nothing but the commit that created it.
    const { commits } = await svc.history.list(current.id, { limit: 2 });
    if (commits.length <= 1) {
      await svc.landscapes.delete(current.id);
      await importEnterprise(svc, landscapes);
    }
  } else if (!current && !offeredBefore) {
    await importEnterprise(svc, landscapes);
  }
  try {
    globalThis.localStorage?.setItem(
      key,
      JSON.stringify([...new Set([...done, DEMO_ENTERPRISE_NAME, ENTERPRISE_RELEASE])]),
    );
  } catch {
    // Not remembered: harmless, see above.
  }
}

/** Import the Retail Group, linked to this browser's own back office when it still has one. */
async function importEnterprise(svc: Services, landscapes: { id: string; name: string }[]) {
  const group = buildDemoWorkspace().find((s) => s.landscape.name === DEMO_ENTERPRISE_NAME)!;
  const office = landscapes.find((l) => l.name === DEMO_BACK_OFFICE_NAME);
  const erp = office
    ? (await svc.landscapes.snapshot(office.id)).objects.find((o) => o.name === 'ERP')
    : undefined;
  group.links =
    office && erp
      ? group.links.map((l) => ({ ...l, targetLandscapeId: office.id, targetObjectId: erp.id }))
      : [];
  await svc.landscapes.import(toExportDocument(group));
}

/** In the demo, changes are by whoever uses this browser (the name others see). */
const guestAuthor = () => ({ key: '', name: savedDisplayName() });

type TabMessage =
  | { type: 'changes'; landscapeIds: string[]; changes: ChangeEvent['changes']; origin: string }
  | { type: 'beat'; landscapeId: string; peer: PresencePeer }
  | { type: 'who'; landscapeId: string }
  | { type: 'bye'; clientId: string };

const BEAT_MS = 4000;
const GONE_MS = 12_000;

/** Live collaboration between tabs of the same browser (the demo has no server). */
class TabTransport implements LiveTransport {
  private landscapeId = '';
  private me: PresencePeer | null = null;
  private others = new Map<string, { peer: PresencePeer; landscapeId: string; seen: number }>();
  private onEvent: (e: LiveEvent) => void = () => {};
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly onHide = () => this.post({ type: 'bye', clientId: CLIENT_ID });

  constructor(
    private readonly post: (m: TabMessage) => void,
    private readonly subscribe: (l: (m: TabMessage) => void) => () => void,
  ) {}

  connect(landscapeId: string, name: string, onEvent: (e: LiveEvent) => void) {
    this.disconnect();
    this.landscapeId = landscapeId;
    this.onEvent = onEvent;
    this.me = { clientId: CLIENT_ID, name, color: presenceColor(name), view: 'other' };
    this.unsubscribe = this.subscribe((m) => this.receive(m));
    this.timer = setInterval(() => {
      this.beat();
      this.prune();
    }, BEAT_MS);
    globalThis.addEventListener?.('pagehide', this.onHide);
    onEvent({ type: 'hello', clientId: CLIENT_ID });
    this.post({ type: 'who', landscapeId });
    this.beat();
    this.emitPresence();
  }

  presence(location: PresenceLocation) {
    if (!this.me) return;
    this.me = { ...this.me, ...location };
    this.beat();
    this.emitPresence();
  }

  disconnect() {
    if (!this.me) return;
    this.post({ type: 'bye', clientId: CLIENT_ID });
    this.unsubscribe?.();
    if (this.timer) clearInterval(this.timer);
    globalThis.removeEventListener?.('pagehide', this.onHide);
    this.me = null;
    this.others.clear();
  }

  private beat() {
    if (this.me) this.post({ type: 'beat', landscapeId: this.landscapeId, peer: this.me });
  }

  private receive(m: TabMessage) {
    switch (m.type) {
      case 'changes':
        this.onEvent({
          type: 'changes',
          landscapeIds: m.landscapeIds,
          changes: m.changes,
          origin: m.origin,
        });
        return;
      case 'who':
        if (m.landscapeId === this.landscapeId) this.beat();
        return;
      case 'beat':
        this.others.set(m.peer.clientId, {
          peer: m.peer,
          landscapeId: m.landscapeId,
          seen: Date.now(),
        });
        this.emitPresence();
        return;
      case 'bye':
        if (this.others.delete(m.clientId)) this.emitPresence();
        return;
    }
  }

  private prune() {
    const before = this.others.size;
    for (const [id, o] of this.others) if (Date.now() - o.seen > GONE_MS) this.others.delete(id);
    if (this.others.size !== before) this.emitPresence();
  }

  private emitPresence() {
    if (!this.me) return;
    const here = [...this.others.values()]
      .filter((o) => o.landscapeId === this.landscapeId)
      .map((o) => o.peer);
    this.onEvent({ type: 'presence', landscapeId: this.landscapeId, peers: [this.me, ...here] });
  }
}
