import type { LiveEvent, PresenceLocation, Services } from '@archlens/core';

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
