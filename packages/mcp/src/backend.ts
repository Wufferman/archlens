import type { Services } from '@archlens/core';
import type { RemoteInstance } from '@archlens/model';

/**
 * The operations the MCP server needs. Implemented directly by `@archlens/core` services (inside
 * the archlens server) or by `createHttpBackend` (stand-alone stdio server talking to the REST API).
 */
export interface McpBackend {
  landscapes: Pick<
    Services['landscapes'],
    'list' | 'get' | 'snapshot' | 'create' | 'spec' | 'sync' | 'export'
  >;
  objects: Pick<Services['objects'], 'create' | 'update' | 'delete'>;
  connections: Pick<Services['connections'], 'create' | 'update' | 'delete'>;
  environments: Pick<Services['environments'], 'delete'>;
  pipelines: Pick<Services['pipelines'], 'delete'>;
  /** Close the agent's open commit in a landscape's history (absent: older servers). */
  history?: Pick<Services['history'], 'finishAgentChange'>;
  /** Every landscape and the links between them, with connected instances (when available). */
  map?: () => Promise<{
    local: Awaited<ReturnType<Services['workspace']>>;
    remotes?: RemoteInstance[];
  }>;
}

export class BackendError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'BackendError';
  }
}

export interface HttpBackendOptions {
  /** Base URL of an archlens server, e.g. http://localhost:8080 (the `/api` prefix is added). */
  baseUrl: string;
  /** Optional bearer token, sent as `Authorization: Bearer …` (for a reverse proxy in front). */
  token?: string;
  fetch?: typeof fetch;
}

/** Backend that calls the archlens REST API. */
export function createHttpBackend(options: HttpBackendOptions): McpBackend {
  const base = options.baseUrl.replace(/\/+$/, '').replace(/\/api$/, '');
  const doFetch = options.fetch ?? fetch;
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    // x-archlens-agent: changes are shown live step by step and recorded as the AI agent's
    // (a label only; with sign-in on, the token decides who is calling).
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-archlens-agent': '1',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    let res: Response;
    try {
      res = await doFetch(`${base}/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new BackendError(
        `Cannot reach archlens at ${base}: ${(e as Error).message}. Is the server running?`,
      );
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      throw new BackendError(data?.message ?? `HTTP ${res.status}`, res.status, data?.error);
    }
    return data as T;
  }
  const get = <T>(p: string) => call<T>('GET', p);
  const post = <T>(p: string, b: unknown) => call<T>('POST', p, b);
  const patch = <T>(p: string, b: unknown) => call<T>('PATCH', p, b);
  const del = <T>(p: string) => call<T>('DELETE', p);
  return {
    landscapes: {
      list: () => get('/landscapes'),
      get: (id) => get(`/landscapes/${id}`),
      snapshot: (id) => get(`/landscapes/${id}/snapshot`),
      create: (input) => post('/landscapes', input),
      spec: (id) => get(`/landscapes/${id}/spec`),
      sync: (id, spec, opts = {}) => post(`/landscapes/${id}/sync`, { ...(opts as object), spec }),
      export: (id) => get(`/landscapes/${id}/export`),
    },
    objects: {
      create: (L, input) => post(`/landscapes/${L}/objects`, input),
      update: (id, input) => patch(`/objects/${id}`, input),
      delete: (id) => del(`/objects/${id}`),
    },
    connections: {
      create: (L, input) => post(`/landscapes/${L}/connections`, input),
      update: (id, input) => patch(`/connections/${id}`, input),
      delete: (id) => del(`/connections/${id}`),
    },
    environments: { delete: (id) => del(`/environments/${id}`) },
    pipelines: { delete: (id) => del(`/pipelines/${id}`) },
    history: {
      finishAgentChange: (id, message) =>
        post(`/landscapes/${id}/history/finish`, { message: message ?? '' }),
    },
    map: () => get('/map'),
  };
}
