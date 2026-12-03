import { ModelError, type ModelErrorCode } from '@archlens/model';
import type { DataClient } from './client';
import { SIGNED_OUT_EVENT } from '../lib/auth';

/** Calls the archlens REST API. Errors become ModelErrors with the server's code and message. */
export class HttpClient implements DataClient {
  readonly mode = 'http' as const;
  constructor(private readonly base = `${import.meta.env.BASE_URL}api`) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ModelError('NOT_FOUND', 'The archlens server cannot be reached');
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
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
      const { connectionId, hidden } = input as { connectionId: string; hidden: boolean };
      return this.put(`/diagrams/${diagramId}/connections/${connectionId}`, { hidden });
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
