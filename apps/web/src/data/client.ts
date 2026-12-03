import type { LiveEvent, PresenceLocation, Services } from '@archlens/core';
import type { CatalogLandscape, LandscapeLink, RemoteInstance } from '@archlens/model';

/** Everything the landscape map is drawn from. */
export interface MapData {
  local: { landscapes: CatalogLandscape[]; links: LandscapeLink[] };
  remotes: RemoteInstance[];
}

/** A connected archlens instance as people on this instance see it (never any secret). */
export interface PeerView {
  id: string;
  name: string;
  url: string;
  status: 'pending' | 'connected' | 'closed';
  note: string;
  lastSeenAt: string;
  hasTheirKey: boolean;
  createdAt: string;
}

/** Connections to other archlens instances (self-hosted servers only). */
export interface FederationClient {
  overview(): Promise<{ instanceName: string; url: string; peers: PeerView[] }>;
  /** Start a connection: returns our key to hand to them (shown once). */
  create(input: { theirKey?: string; label?: string }): Promise<{ peer: PeerView; key: string }>;
  addKey(id: string, theirKey: string): Promise<PeerView>;
  check(id: string): Promise<PeerView>;
  close(id: string): Promise<PeerView>;
  remove(id: string): Promise<unknown>;
  catalog(id: string): Promise<{ peer: PeerView; landscapes: CatalogLandscape[] }>;
}

/**
 * Everything the UI needs from the backend. Two implementations:
 *  - HttpClient: the REST API of a self-hosted server
 *  - LocalClient: `@archlens/core` running in the browser on IndexedDB (demo mode)
 * The rest of the UI never knows which one it uses.
 */
export interface DataClient {
  readonly mode: 'http' | 'local';
  landscapes: Omit<Services['landscapes'], 'seedDemo' | 'seedDemoIfEmpty'>;
  objects: Services['objects'];
  connections: Services['connections'];
  diagrams: Services['diagrams'];
  placements: Services['placements'];
  flows: Services['flows'];
  environments: Services['environments'];
  pipelines: Services['pipelines'];
  deployments: Services['deployments'];
  delivery: Services['delivery'];
  hosts: Services['hosts'];
  links: Services['links'];
  /** Every landscape and the links between them, with what connected instances share. */
  map(): Promise<MapData>;
  /** Connections to other instances; absent in the browser-only demo. */
  federation?: FederationClient;
  /** Health info (driver for the server, storage kind for demo mode). */
  info(): Promise<{ driver: string; persistent: boolean }>;
  /** Real-time updates and presence for one landscape at a time. */
  live(): LiveTransport;
}

/**
 * Live collaboration channel. The server streams events over Server-Sent Events; the browser demo
 * shares them between tabs of the same browser over a BroadcastChannel.
 */
export interface LiveTransport {
  connect(landscapeId: string, name: string, onEvent: (e: LiveEvent) => void): void;
  /** Tell the others where this tab is (throttled by the caller). */
  presence(location: PresenceLocation): void;
  disconnect(): void;
}

export interface LocalDataClient extends DataClient {
  readonly mode: 'local';
  resetDemo(): Promise<void>;
}
