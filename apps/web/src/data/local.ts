import { createServices, type Services } from '@archlens/core';
import {
  deleteIndexedDb,
  MemoryRepository,
  openBrowserRepository,
  type Repository,
} from '@archlens/storage/browser';
import { OUTDATED_EVENT } from '../lib/events';
import type { LocalDataClient } from './client';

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
  ) {
    this.bind();
  }

  landscapes!: LocalDataClient['landscapes'];
  objects!: LocalDataClient['objects'];
  connections!: LocalDataClient['connections'];
  diagrams!: LocalDataClient['diagrams'];
  placements!: LocalDataClient['placements'];
  flows!: LocalDataClient['flows'];
  environments!: LocalDataClient['environments'];
  pipelines!: LocalDataClient['pipelines'];
  deployments!: LocalDataClient['deployments'];
  delivery!: LocalDataClient['delivery'];
  hosts!: LocalDataClient['hosts'];

  private bind() {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { seedDemo, seedDemoIfEmpty, ...landscapes } = this.svc.landscapes;
    this.landscapes = wrap(landscapes);
    this.objects = wrap(this.svc.objects);
    this.connections = wrap(this.svc.connections);
    this.diagrams = wrap(this.svc.diagrams);
    this.placements = wrap(this.svc.placements);
    this.flows = wrap(this.svc.flows);
    this.environments = wrap(this.svc.environments);
    this.pipelines = wrap(this.svc.pipelines);
    this.deployments = wrap(this.svc.deployments);
    this.delivery = wrap(this.svc.delivery);
    this.hosts = wrap(this.svc.hosts);
  }

  static async open(name = DEMO_DB_NAME): Promise<LocalClient> {
    const { repo, persistent } = await openBrowserRepository(name, {
      onVersionChange: () => window.dispatchEvent(new Event(OUTDATED_EVENT)),
    });
    return LocalClient.start(repo, persistent);
  }

  /** A throw-away demo held in memory only (when the browser database cannot be opened). */
  static async openInMemory(): Promise<LocalClient> {
    return LocalClient.start(new MemoryRepository({ driver: 'memory' }), false);
  }

  private static async start(repo: Repository, persistent: boolean): Promise<LocalClient> {
    await repo.migrate();
    const svc = createServices(repo);
    await svc.landscapes.seedDemoIfEmpty();
    return new LocalClient(repo, persistent, svc);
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
    this.svc = createServices(repo);
    await this.svc.landscapes.seedDemoIfEmpty();
    this.bind();
  }
}
