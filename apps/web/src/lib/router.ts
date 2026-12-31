import { useSyncExternalStore } from 'react';

/**
 * Minimal router. Demo builds (GitHub Pages) use hash routing so deep links survive reloads on a
 * static host; self-hosted builds use clean paths (nginx falls back to index.html).
 */
export const HASH_ROUTING =
  import.meta.env.VITE_DEMO_MODE === 'true' || import.meta.env.VITE_ROUTER === 'hash';
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

export function currentPath(): string {
  if (HASH_ROUTING) return window.location.hash.replace(/^#/, '') || '/';
  const p = window.location.pathname;
  return (p.startsWith(BASE) ? p.slice(BASE.length) : p) || '/';
}

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}
window.addEventListener('popstate', emit);
window.addEventListener('hashchange', emit);

export function href(path: string): string {
  return HASH_ROUTING ? `${BASE}/#${path}` : `${BASE}${path}`;
}

export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (path === currentPath()) return;
  const url = href(path);
  if (opts.replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  emit();
}

export function usePath(): string {
  return useSyncExternalStore((cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }, currentPath);
}

export type Route =
  | { name: 'home' }
  | { name: 'landscapes' }
  | { name: 'map' }
  | { name: 'connections' }
  | { name: 'users' }
  | { name: 'branding' }
  /** `checks`: with the checks panel open (Atrium links here). */
  | { name: 'landscape'; landscapeId: string; checks?: boolean }
  | { name: 'diagram'; landscapeId: string; diagramId: string }
  | { name: 'delivery'; landscapeId: string }
  | { name: 'infrastructure'; landscapeId: string }
  | { name: 'history'; landscapeId: string }
  | { name: 'uml'; landscapeId: string; kind: string | null; subject: string | null }
  | { name: 'code'; landscapeId: string; objectId: string }
  | { name: 'view'; diagramId: string }
  | { name: 'notFound' };

export function parseRoute(path: string): Route {
  const parts = path.split('?')[0]!.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'home' };
  if (parts[0] === 'landscapes' && parts.length === 1) return { name: 'landscapes' };
  if (parts[0] === 'map' && parts.length === 1) return { name: 'map' };
  if (parts[0] === 'connections' && parts.length === 1) return { name: 'connections' };
  if (parts[0] === 'users' && parts.length === 1) return { name: 'users' };
  if (parts[0] === 'branding' && parts.length === 1) return { name: 'branding' };
  if (parts[0] === 'l' && parts.length === 2) return { name: 'landscape', landscapeId: parts[1]! };
  if (parts[0] === 'l' && parts[2] === 'checks' && parts.length === 3)
    return { name: 'landscape', landscapeId: parts[1]!, checks: true };
  if (parts[0] === 'l' && parts[2] === 'd' && parts.length === 4) {
    return { name: 'diagram', landscapeId: parts[1]!, diagramId: parts[3]! };
  }
  if (parts[0] === 'l' && parts[2] === 'delivery' && parts.length === 3) {
    return { name: 'delivery', landscapeId: parts[1]! };
  }
  if (parts[0] === 'l' && parts[2] === 'infrastructure' && parts.length === 3) {
    return { name: 'infrastructure', landscapeId: parts[1]! };
  }
  if (parts[0] === 'l' && parts[2] === 'history' && parts.length === 3) {
    return { name: 'history', landscapeId: parts[1]! };
  }
  if (parts[0] === 'l' && parts[2] === 'uml' && parts.length >= 3 && parts.length <= 5) {
    return {
      name: 'uml',
      landscapeId: parts[1]!,
      kind: parts[3] ?? null,
      subject: parts[4] ?? null,
    };
  }
  if (parts[0] === 'l' && parts[2] === 'code' && parts.length === 4) {
    return { name: 'code', landscapeId: parts[1]!, objectId: parts[3]! };
  }
  if (parts[0] === 'view' && parts.length === 2) return { name: 'view', diagramId: parts[1]! };
  return { name: 'notFound' };
}

export const diagramPathFor = (landscapeId: string, diagramId: string) =>
  `/l/${landscapeId}/d/${diagramId}`;

export const deliveryPathFor = (landscapeId: string) => `/l/${landscapeId}/delivery`;

export const infrastructurePathFor = (landscapeId: string) => `/l/${landscapeId}/infrastructure`;
export const historyPathFor = (landscapeId: string) => `/l/${landscapeId}/history`;
export const umlPathFor = (landscapeId: string, kind?: string, subject?: string | null) =>
  `/l/${landscapeId}/uml${kind ? `/${kind}${subject ? `/${subject}` : ''}` : ''}`;
/** C4 level 4: the code of an object (a component, or any box linked to code). */
export const codePathFor = (landscapeId: string, objectId: string) =>
  `/l/${landscapeId}/code/${objectId}`;
