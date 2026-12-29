import { ModelError, type ModelErrorCode } from '@archlens/model';
import type {
  GitClient,
  LandscapeUptime,
  LiveEvent,
  PresenceLocation,
  ScanProposal,
} from '@archlens/core';
import type {
  AccessInfo,
  AdminClient,
  DataClient,
  FederationClient,
  LiveTransport,
  MapData,
} from './client';
import { CLIENT_ID, savedDisplayName } from '../lib/client-id';
import { SIGNED_OUT_EVENT } from '../lib/auth';

const REQUEST_TIMEOUT_MS = 30_000;

/** Calls the archlens REST API. Errors become ModelErrors with the server's code and message. */
const qs = (params: Record<string, string>) => new URLSearchParams(params).toString();

export class HttpClient implements DataClient {
  readonly mode = 'http' as const;
  /** Identifies this tab to the server, so live updates it caused are not echoed back. */
  readonly clientId = CLIENT_ID;
  constructor(private readonly base = `${import.meta.env.BASE_URL}api`) {}

  private async req<T>(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    let res: Response;
    let text: string;
    // Never wait forever (a phone on a flaky network otherwise shows a spinner indefinitely).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(this.clientId ? { 'x-archlens-client': this.clientId } : {}),
          // Who made a change, for the history (the server ignores it when people sign in).
          ...(savedDisplayName()
            ? { 'x-archlens-author': encodeURIComponent(savedDisplayName()) }
            : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      text = await res.text();
    } catch {
      throw new ModelError(
        'NOT_FOUND',
        ctrl.signal.aborted
          ? 'The archlens server did not answer in time'
          : 'The archlens server cannot be reached',
      );
    } finally {
      clearTimeout(timer);
    }
    let json: { error?: string; message?: string; details?: unknown } | undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      // An HTML error page from a proxy, or a stale page talking to a different server version.
      if (!res.ok) throw new ModelError('VALIDATION', `Request failed (${res.status})`);
      throw new ModelError('VALIDATION', 'The server sent an unexpected response');
    }
    if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    if (!res.ok) {
      const code = (json?.error ?? 'VALIDATION') as ModelErrorCode;
      throw new ModelError(code, json?.message ?? `Request failed (${res.status})`, json?.details);
    }
    return json as T;
  }

  private get = <T>(p: string) => this.req<T>('GET', p);
  private post = <T>(p: string, b: unknown) => this.req<T>('POST', p, b ?? {});
  private patch = <T>(p: string, b: unknown) => this.req<T>('PATCH', p, b ?? {});
  private put = <T>(p: string, b: unknown) => this.req<T>('PUT', p, b ?? {});
  private del = <T>(p: string) => this.req<T>('DELETE', p);

  live(): LiveTransport {
    return new SseTransport(this.base, this.clientId);
  }

  async info() {
    const h = await this.get<{ driver: string }>('/health');
    return { driver: h.driver, persistent: true };
  }

  landscapes: DataClient['landscapes'] = {
    list: () => this.get('/landscapes'),
    get: (id) => this.get(`/landscapes/${id}`),
    snapshot: (id) => this.get(`/landscapes/${id}/snapshot`),
    create: (input) => this.post('/landscapes', input),
    update: (id, input) => this.patch(`/landscapes/${id}`, input),
    delete: (id) => this.del(`/landscapes/${id}`),
    export: (id) => this.get(`/landscapes/${id}/export`),
    import: (doc, opts = {}) =>
      this.post(
        `/landscapes/import${opts.name ? `?name=${encodeURIComponent(opts.name)}` : ''}`,
        doc,
      ),
    restore: (id, records) => this.post(`/landscapes/${id}/restore`, records),
    spec: (id) => this.get(`/landscapes/${id}/spec`),
    sync: (id, spec, options = {}) =>
      this.post(`/landscapes/${id}/sync`, { ...(options as object), spec }),
  };

  objects: DataClient['objects'] = {
    get: (id) => this.get(`/objects/${id}`),
    create: (landscapeId, input) => this.post(`/landscapes/${landscapeId}/objects`, input),
    update: (id, input) => this.patch(`/objects/${id}`, input),
    delete: (id) => this.del(`/objects/${id}`),
  };

  connections: DataClient['connections'] = {
    get: (id) => this.get(`/connections/${id}`),
    create: (landscapeId, input) => this.post(`/landscapes/${landscapeId}/connections`, input),
    update: (id, input) => this.patch(`/connections/${id}`, input),
    delete: (id) => this.del(`/connections/${id}`),
  };

  diagrams: DataClient['diagrams'] = {
    get: (id) => this.get(`/diagrams/${id}`),
    update: (id, input) => this.patch(`/diagrams/${id}`, input),
    setConnectionVisibility: (diagramId, input) => {
      const { connectionId, ...changes } = input as { connectionId: string };
      return this.put(`/diagrams/${diagramId}/connections/${connectionId}`, changes);
    },
  };

  placements: DataClient['placements'] = {
    create: (diagramId, input) => this.post(`/diagrams/${diagramId}/placements`, input),
    move: (diagramId, input) => this.patch(`/diagrams/${diagramId}/placements`, input),
    delete: (id) => this.del(`/placements/${id}`),
  };

  flows: DataClient['flows'] = {
    create: (landscapeId, input) => this.post(`/landscapes/${landscapeId}/flows`, input),
    update: (id, input) => this.patch(`/flows/${id}`, input),
    delete: (id) => this.del(`/flows/${id}`),
  };

  zones: DataClient['zones'] = {
    create: (landscapeId, input) => this.post(`/landscapes/${landscapeId}/zones`, input),
    update: (id, input) => this.patch(`/zones/${id}`, input),
    delete: (id) => this.del(`/zones/${id}`),
  };

  private crud<K extends 'environments' | 'pipelines' | 'deployments' | 'hosts'>(
    kind: K,
  ): DataClient[K] {
    return {
      list: (landscapeId: string) => this.get(`/landscapes/${landscapeId}/${kind}`),
      create: (landscapeId: string, input: unknown) =>
        this.post(`/landscapes/${landscapeId}/${kind}`, input),
      update: (id: string, input: unknown) => this.patch(`/${kind}/${id}`, input),
      delete: (id: string) => this.del(`/${kind}/${id}`),
    } as DataClient[K];
  }

  environments = this.crud('environments');
  pipelines = this.crud('pipelines');
  deployments = this.crud('deployments');
  hosts = this.crud('hosts');

  delivery: DataClient['delivery'] = {
    view: (landscapeId) => this.get(`/landscapes/${landscapeId}/delivery`),
  };

  links: DataClient['links'] = {
    list: (landscapeId) => this.get(`/landscapes/${landscapeId}/links`),
    create: (landscapeId, input) => this.post(`/landscapes/${landscapeId}/links`, input),
    update: (id, input) => this.patch(`/links/${id}`, input),
    delete: (id) => this.del(`/links/${id}`),
  };

  history: DataClient['history'] = {
    list: (landscapeId, opts = {}) =>
      this.get(
        `/landscapes/${landscapeId}/history?${new URLSearchParams({
          ...(opts.before ? { before: opts.before } : {}),
          ...(opts.limit ? { limit: String(opts.limit) } : {}),
        })}`,
      ),
    get: (id) => this.get(`/commits/${id}`),
    finishAgentChange: (id, message) =>
      this.post(`/landscapes/${id}/history/finish`, { message: message ?? '' }),
    revert: (id) => this.post(`/commits/${id}/revert`, {}),
    restore: (landscapeId, commitId) =>
      this.post(`/landscapes/${landscapeId}/history/${commitId}/restore`, {}),
  };

  map = () => this.get<MapData>('/map');
  uptime = (id: string) => this.get<LandscapeUptime>(`/landscapes/${id}/uptime`);

  access = () => this.get<AccessInfo>('/access/me');

  admin: AdminClient = {
    users: () => this.get('/admin/users'),
    setRole: (key, role, name) =>
      this.put(`/admin/users/${encodeURIComponent(key)}`, { role, ...(name ? { name } : {}) }),
    removeUser: (key) => this.del(`/admin/users/${encodeURIComponent(key)}`),
    sharing: () => this.get('/admin/sharing'),
    setSharing: (landscapeId, rule) => this.put(`/admin/sharing/${landscapeId}`, rule),
    setBranding: (b) => this.put('/admin/branding', b),
  };

  git: GitClient = {
    hosts: () => this.get('/git/hosts'),
    repo: (repo) => this.get(`/git/repo?${qs({ repo })}`),
    list: (repo, ref, path) => this.get(`/git/list?${qs({ repo, ref, path })}`),
    file: (repo, ref, path) => this.get(`/git/file?${qs({ repo, ref, path })}`),
    readme: (repo, ref, path) => this.get(`/git/readme?${qs({ repo, ref, path })}`),
    commits: (repo, ref, path) => this.get(`/git/commits?${qs({ repo, ref, path })}`),
    pulls: (repo) => this.get(`/git/pulls?${qs({ repo })}`),
    repositories: (host, q, page = 1) =>
      this.get(`/git/repositories?${qs({ host, q, page: String(page) })}`),
    // Reading a whole repository takes a while: the server streams how far it is (NDJSON), so it may take as long
    // as it needs. Only silence (no line, not even the heartbeat, for two minutes) counts as failure.
    scan: async (landscapeId, objectId, onProgress, opts) => {
      const ctrl = new AbortController();
      let timer = setTimeout(() => ctrl.abort(), 120_000);
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), 120_000);
      };
      try {
        let res: Response;
        try {
          res = await fetch(`${this.base}/landscapes/${landscapeId}/scan`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/x-ndjson',
              ...(this.clientId ? { 'x-archlens-client': this.clientId } : {}),
            },
            body: JSON.stringify({ objectId, ...(opts?.fresh ? { fresh: true } : {}) }),
            signal: ctrl.signal,
          });
        } catch {
          throw new ModelError('NOT_FOUND', 'The archlens server cannot be reached');
        }
        if (!res.ok || !res.body) {
          const json = (await res.json().catch(() => null)) as {
            error?: string;
            message?: string;
            details?: unknown;
          } | null;
          if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
          throw new ModelError(
            (json?.error ?? 'VALIDATION') as ModelErrorCode,
            json?.message ?? `Request failed (${res.status})`,
            json?.details,
          );
        }
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          let chunk: ReadableStreamReadResult<string>;
          try {
            chunk = await reader.read();
          } catch {
            throw new ModelError(
              'NOT_FOUND',
              ctrl.signal.aborted
                ? 'The archlens server stopped answering during the scan'
                : 'The connection broke during the scan',
            );
          }
          if (chunk.done) break;
          alive();
          buf += chunk.value;
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const text = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!text) continue;
            const msg = JSON.parse(text) as
              | { type: 'progress'; read: number; total: number }
              | { type: 'done'; proposal: ScanProposal }
              | { type: 'error'; error: string; message: string; details?: unknown };
            if (msg.type === 'progress') onProgress?.({ read: msg.read, total: msg.total });
            else if (msg.type === 'done') return msg.proposal;
            else throw new ModelError(msg.error as ModelErrorCode, msg.message, msg.details);
          }
        }
        throw new ModelError('NOT_FOUND', 'The scan ended without a result');
      } finally {
        clearTimeout(timer);
      }
    },
    startScans: (landscapeId, objectIds) =>
      this.post(`/landscapes/${landscapeId}/scans`, { objectIds }),
    scans: (landscapeId) => this.get(`/landscapes/${landscapeId}/scans`),
    addWebhooks: (landscapeId, objectIds) =>
      this.post(`/landscapes/${landscapeId}/webhooks`, objectIds ? { objectIds } : {}),
    dismissScan: async (landscapeId, objectId) => {
      await this.del(`/landscapes/${landscapeId}/scans/${objectId}`);
    },
    activity: (landscapeId) => this.get(`/landscapes/${landscapeId}/code-activity`),
    dismissActivity: async (landscapeId, objectId) => {
      await this.del(`/landscapes/${landscapeId}/code-activity/${objectId}`);
    },
  };

  federation: FederationClient = {
    overview: () => this.get('/federation'),
    invite: (label) => this.post('/federation/invites', { label }),
    accept: (invite) => this.post('/federation/accept', { invite }),
    check: (id) => this.post(`/federation/peers/${id}/check`, {}),
    close: (id) => this.post(`/federation/peers/${id}/close`, {}),
    remove: (id) => this.del(`/federation/peers/${id}`),
    catalog: (id) => this.get(`/federation/peers/${id}/catalog`),
  };
}

/** Is the API reachable? Used at startup to decide whether to offer demo mode. */
export async function apiReachable(timeoutMs = 4000): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/health`, { signal: ctrl.signal });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.status === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** Live updates from the server: one EventSource per open landscape, presence via POST. */
class SseTransport implements LiveTransport {
  private source: EventSource | null = null;
  constructor(
    private readonly base: string,
    private readonly clientId: string,
  ) {}

  connect(landscapeId: string, name: string, onEvent: (e: LiveEvent) => void) {
    this.disconnect();
    const q = new URLSearchParams({ landscapeId, clientId: this.clientId, name });
    const source = new EventSource(`${this.base}/live?${q}`);
    for (const type of ['hello', 'changes', 'presence'] as const) {
      source.addEventListener(type, (m) => {
        try {
          onEvent(JSON.parse((m as MessageEvent<string>).data) as LiveEvent);
        } catch {
          /* ignore a malformed event */
        }
      });
    }
    // The browser reconnects by itself after network errors; each reconnect says "hello" again.
    this.source = source;
  }

  presence(location: PresenceLocation) {
    if (!this.source) return;
    void fetch(`${this.base}/live/presence`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: this.clientId, ...location }),
      keepalive: true,
    }).catch(() => {});
  }

  disconnect() {
    this.source?.close();
    this.source = null;
  }
}
