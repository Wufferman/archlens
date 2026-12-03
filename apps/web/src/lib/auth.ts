/** Sign-in state of a self-hosted server (the in-browser demo has no sign-in). */

export interface AuthUser {
  id: string;
  email?: string;
  name: string;
  picture?: string;
  method: string;
}

export interface AuthInfo {
  enabled: boolean;
  user: AuthUser | null;
  methods: { password: boolean; providers: { id: string; name: string }[] };
}

const api = (p: string) => `${import.meta.env.BASE_URL}api/auth${p}`;

export async function fetchAuth(): Promise<AuthInfo> {
  const res = await fetch(api('/me'), { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Could not read the sign-in state (${res.status})`);
  return (await res.json()) as AuthInfo;
}

export async function loginWithPassword(email: string, password: string): Promise<AuthUser> {
  const res = await fetch(api('/login'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json().catch(() => ({}))) as { user?: AuthUser; message?: string };
  if (!res.ok || !body.user) throw new Error(body.message ?? `Sign-in failed (${res.status})`);
  return body.user;
}

export async function logout(): Promise<void> {
  await fetch(api('/logout'), { method: 'POST', credentials: 'same-origin' }).catch(() => {});
}

/** Where the browser goes to start an OAuth sign-in; it comes back to the current page. */
export function providerLoginUrl(providerId: string, returnTo: string): string {
  return `${api(`/login/${encodeURIComponent(providerId)}`)}?returnTo=${encodeURIComponent(returnTo)}`;
}

/** The current location without our own `auth_error` parameter. */
export function currentReturnTo(loc: Location = window.location): string {
  const params = new URLSearchParams(loc.search);
  params.delete('auth_error');
  const q = params.toString();
  return `${loc.pathname}${q ? `?${q}` : ''}${loc.hash}`;
}

/** Read and remove `?auth_error=` (set by the server after a failed OAuth sign-in). */
export function takeAuthError(): string | null {
  const params = new URLSearchParams(window.location.search);
  const err = params.get('auth_error');
  if (err) window.history.replaceState(null, '', currentReturnTo());
  return err;
}

/** Fired by the HTTP client when the server answers 401 (session expired or signed out elsewhere). */
export const SIGNED_OUT_EVENT = 'archlens:signed-out';
