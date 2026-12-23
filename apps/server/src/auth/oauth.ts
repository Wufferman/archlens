import { ROLES, type Role } from '@archlens/model';
import type { OAuthProviderConfig } from './config';

/**
 * OAuth 2.0 authorization-code flow with PKCE and `state`, for OpenID Connect providers (endpoints
 * from discovery), GitHub, and plain OAuth 2.0 providers with a userinfo endpoint.
 *
 * Identity comes from the userinfo endpoint, called with the access token we just received
 * directly from the token endpoint over TLS (no ID token parsing, so no JWKS handling needed).
 */

export interface Endpoints {
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
}

export interface OAuthProfile {
  /** Stable id at the provider. */
  subject: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
  /** Roles from the provider's role claim, when it has one (see OAuthProviderConfig.roleClaim). */
  roles?: Role[];
}

export class OAuthError extends Error {}

type Fetch = typeof fetch;

const discoveryCache = new Map<string, Promise<Endpoints>>();

export async function endpointsFor(p: OAuthProviderConfig, f: Fetch): Promise<Endpoints> {
  if (!p.issuer)
    return { authorizeUrl: p.authorizeUrl!, tokenUrl: p.tokenUrl!, userinfoUrl: p.userinfoUrl! };
  const key = `${p.id}|${p.issuer}`;
  let cached = discoveryCache.get(key);
  if (!cached) {
    cached = (async () => {
      const res = await f(`${p.issuer}/.well-known/openid-configuration`, {
        headers: { accept: 'application/json' },
      });
      if (!res.ok) throw new OAuthError(`OpenID discovery failed for ${p.name} (${res.status})`);
      const d = (await res.json()) as Record<string, string>;
      if (!d.authorization_endpoint || !d.token_endpoint || !d.userinfo_endpoint)
        throw new OAuthError(`OpenID discovery for ${p.name} is missing endpoints`);
      return {
        authorizeUrl: p.authorizeUrl ?? d.authorization_endpoint,
        tokenUrl: p.tokenUrl ?? d.token_endpoint,
        userinfoUrl: p.userinfoUrl ?? d.userinfo_endpoint,
      };
    })();
    cached.catch(() => discoveryCache.delete(key)); // retry discovery next time
    discoveryCache.set(key, cached);
  }
  return cached;
}

export function authorizeUrl(
  p: OAuthProviderConfig,
  ep: Endpoints,
  args: { redirectUri: string; state: string; challenge: string },
): string {
  const u = new URL(ep.authorizeUrl);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', args.redirectUri);
  u.searchParams.set('scope', p.scopes.join(' '));
  u.searchParams.set('state', args.state);
  u.searchParams.set('code_challenge', args.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  // "none" (or empty) sends no prompt at all: the provider's own default applies.
  const prompt = p.prompt ?? 'select_account';
  if (p.kind === 'oidc' && prompt && prompt !== 'none') u.searchParams.set('prompt', prompt);
  return u.toString();
}

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // GitHub can answer form-encoded when Accept is ignored.
    body = Object.fromEntries(new URLSearchParams(text));
  }
  if (!res.ok || body.error)
    throw new OAuthError(
      `${what} failed: ${String(body.error_description ?? body.error ?? res.status)}`,
    );
  return body;
}

export async function exchangeCode(
  p: OAuthProviderConfig,
  ep: Endpoints,
  args: { code: string; redirectUri: string; verifier: string },
  f: Fetch,
): Promise<string> {
  const res = await f(ep.tokenUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      ...(p.tokenAuth === 'basic'
        ? {
            authorization: `Basic ${Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`).toString('base64')}`,
          }
        : {}),
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: args.code,
      redirect_uri: args.redirectUri,
      client_id: p.clientId,
      ...(p.tokenAuth === 'basic' ? {} : { client_secret: p.clientSecret }),
      code_verifier: args.verifier,
    }),
  });
  const body = await json(res, 'Token exchange');
  if (typeof body.access_token !== 'string') throw new OAuthError('No access token returned');
  return body.access_token;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export async function fetchProfile(
  p: OAuthProviderConfig,
  ep: Endpoints,
  accessToken: string,
  f: Fetch,
): Promise<OAuthProfile> {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    accept: 'application/json',
    'user-agent': 'archlens',
  };
  const info = await json(await f(ep.userinfoUrl, { headers }), 'Fetching the user profile');

  if (p.kind === 'github') {
    // The public profile email may be empty or unverified: use the primary verified address.
    let email: string | undefined;
    const res = await f('https://api.github.com/user/emails', { headers });
    if (res.ok) {
      const emails = (await res.json()) as { email: string; primary: boolean; verified: boolean }[];
      email =
        emails.find((e) => e.primary && e.verified)?.email ?? emails.find((e) => e.verified)?.email;
    }
    return {
      subject: String(info.id ?? ''),
      email,
      emailVerified: !!email,
      name: str(info.name) ?? str(info.login),
      picture: str(info.avatar_url),
    };
  }

  const email = str(info.email);
  return {
    subject: String(info.sub ?? info.id ?? ''),
    email,
    emailVerified:
      !!email && (info.email_verified === true || info.email_verified === 'true' || p.trustEmail),
    name: str(info.name) ?? str(info.preferred_username) ?? str(info.login),
    picture: str(info.picture) ?? str(info.avatar_url),
    roles: p.roleClaim ? rolesIn(info[p.roleClaim]) : undefined,
  };
}

/** The archlens roles named in a claim (a list or a space-separated string); others are ignored. */
function rolesIn(v: unknown): Role[] {
  const names = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s+/) : [];
  return ROLES.filter((r) => names.includes(r));
}
