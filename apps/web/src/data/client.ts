import type {
  GitClient,
  LandscapeUptime,
  LiveEvent,
  PresenceLocation,
  Services,
} from '@archlens/core';
import type {
  CatalogLandscape,
  LandscapeLink,
  Permission,
  RemoteInstance,
  Role,
  SharingRule,
} from '@archlens/model';

/** What the current person may do. */
export interface AccessInfo {
  role: Role;
  /** How the role was decided: assigned, default, AUTH_ADMINS, no admin yet, sign-in off. */
  source: string;
  permissions: Permission[];
  signInEnabled: boolean;
}

export interface UserView {
  key: string;
  name: string;
  role: Role | null;
  lastSeenAt: string;
  effectiveRole: Role;
  source: string;
  fixed: boolean;
  passwordAccount: boolean;
}

/** People, roles and sharing (admins, self-hosted servers only). */
export interface AdminClient {
  users(): Promise<{ users: UserView[]; defaultRole: Role; noAdminYet: boolean }>;
  setRole(key: string, role: Role | null, name?: string): Promise<UserView>;
  removeUser(key: string): Promise<unknown>;
  sharing(): Promise<{
    peers: { id: string; name: string; status: string }[];
    landscapes: (CatalogLandscape & { rule: SharingRule })[];
  }>;
  setSharing(landscapeId: string, rule: SharingRule): Promise<SharingRule>;
  /** Branding set in the app (empty fields fall back to the deployment's). */
  setBranding(branding: Record<string, unknown>): Promise<Record<string, unknown>>;
}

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
  /** Fingerprint of their public key ('' until connected, or for old v1 connections). */
  fingerprint: string;
  /** Our invitation to them is unused until this time ('' otherwise). */
  inviteExpiresAt: string;
  createdAt: string;
}

/** Connections to other archlens instances (self-hosted servers only). */
export interface FederationClient {
  overview(): Promise<{
    instanceName: string;
    url: string;
    fingerprint: string;
    peers: PeerView[];
  }>;
  /** Invite another instance: a one-time invitation to hand to them (shown once). */
  invite(label: string): Promise<{ peer: PeerView; invite: string }>;
  /** Use an invitation from another instance (the servers do the handshake). */
  accept(invite: string): Promise<PeerView>;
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
  zones: Services['zones'];
  environments: Services['environments'];
  pipelines: Services['pipelines'];
  deployments: Services['deployments'];
  delivery: Services['delivery'];
  hosts: Services['hosts'];
  links: Services['links'];
  /** Git-style history of each landscape: commits, diffs, revert, restore. */
  history: Services['history'];
  /** Every landscape and the links between them, with what connected instances share. */
  map(): Promise<MapData>;
  /** Code on GitHub/Gitea: READMEs, files, commits, scanning code into the model. */
  git: GitClient;
  /** Connections to other instances; absent in the browser-only demo. */
  federation?: FederationClient;
  /** Users, roles and sharing; absent in the browser-only demo. */
  admin?: AdminClient;
  /** The current person's role and permissions (everything in the demo). */
  access(): Promise<AccessInfo>;
  /** Health info (driver for the server, storage kind for demo mode). */
  info(): Promise<{ driver: string; persistent: boolean }>;
  /** Real-time updates and presence for one landscape at a time. */
  live(): LiveTransport;
  /**
   * Which services are up, degraded or down, from an uptime monitor through Atrium (uptime.status@1, served by
   * Watchkeeper); simulated in the demo.
   */
  uptime(landscapeId: string): Promise<LandscapeUptime>;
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
