import { ROLES, RoleSchema, type Role } from '@archlens/model';
import { randomBytes } from 'node:crypto';
import { ConfigError } from '@archlens/storage/node';
import { atriumSettings, oidcIssuer } from '@atrium/sdk';

/**
 * Optional sign-in. Off unless password users or OAuth2/OIDC providers are configured (or
 * AUTH_ENABLED=true). Everything comes from environment variables; nothing is stored in the
 * database, so it works the same with all five drivers.
 */

export type ProviderKind = 'oidc' | 'github' | 'oauth2';

export interface OAuthProviderConfig {
  /** Lower-case id used in URLs: /api/auth/login/<id>. */
  id: string;
  /** Button label: "Sign in with <name>". */
  name: string;
  kind: ProviderKind;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  /** OIDC issuer, for discovery of the endpoints below. */
  issuer?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
  /** Treat the provider's email as verified even without `email_verified: true`. */
  trustEmail: boolean;
  /** How the client authenticates at the token endpoint (OAUTH_<ID>_TOKEN_AUTH): "post" (default) or "basic". */
  tokenAuth: 'post' | 'basic';
  /**
   * A claim (in the userinfo answer) holding archlens role names (OAUTH_<ID>_ROLE_CLAIM). When it names roles, the
   * highest becomes the person's role, instead of one assigned on the Users page.
   */
  roleClaim?: string;
  /**
   * The provider itself decides who may sign in (Atrium gives access only to people with a role in archlens), so
   * AUTH_ALLOWED_EMAILS and AUTH_ALLOWED_DOMAINS do not apply to it.
   */
  decidesAccess?: boolean;
  /**
   * The OIDC `prompt` sent with sign-in (OAUTH_<ID>_PROMPT; default "select_account", so a person with several
   * accounts can pick one). "none" sends none: Atrium, for one, signs people in without asking.
   */
  prompt?: string;
}

export interface PasswordUser {
  email: string;
  hash: string;
}

export interface AuthConfig {
  enabled: boolean;
  sessionSecret: Buffer;
  sessionTtlSeconds: number;
  /** External URL of the app (for OAuth redirect URIs and cookie security), no trailing slash. */
  publicUrl?: string;
  passwordUsers: Map<string, PasswordUser>;
  providers: OAuthProviderConfig[];
  allowedEmails: Set<string>;
  allowedDomains: Set<string>;
  allowAnyAccount: boolean;
  /** Bearer token accepted on /api and /mcp for agents and scripts (MCP_TOKEN). */
  apiToken?: string;
  /** People who are always admins (AUTH_ADMINS: emails, or provider:subject ids). */
  admins: Set<string>;
  /** Role of people with no role assigned, once an admin exists (AUTH_DEFAULT_ROLE). */
  defaultRole: Role;
  /** Role of the MCP_TOKEN bearer (MCP_TOKEN_ROLE). */
  tokenRole: Role;
  /** Things worth logging at startup (never secrets). */
  warnings: string[];
}

export const DISABLED_AUTH: AuthConfig = {
  enabled: false,
  sessionSecret: Buffer.alloc(32),
  sessionTtlSeconds: 0,
  passwordUsers: new Map(),
  providers: [],
  allowedEmails: new Set(),
  allowedDomains: new Set(),
  allowAnyAccount: false,
  admins: new Set(),
  defaultRole: 'viewer',
  tokenRole: 'admin',
  warnings: [],
};

interface Preset {
  name: string;
  kind: ProviderKind;
  scopes: string[];
  issuer?: (env: (k: string) => string | undefined) => string;
  authorizeUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
}

const PRESETS: Record<string, Preset> = {
  github: {
    name: 'GitHub',
    kind: 'github',
    scopes: ['read:user', 'user:email'],
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userinfoUrl: 'https://api.github.com/user',
  },
  google: {
    name: 'Google',
    kind: 'oidc',
    scopes: ['openid', 'email', 'profile'],
    issuer: () => 'https://accounts.google.com',
  },
  gitlab: {
    name: 'GitLab',
    kind: 'oidc',
    scopes: ['openid', 'email', 'profile'],
    issuer: () => 'https://gitlab.com',
  },
  microsoft: {
    name: 'Microsoft',
    kind: 'oidc',
    scopes: ['openid', 'email', 'profile'],
    issuer: (env) => `https://login.microsoftonline.com/${env('TENANT') ?? 'common'}/v2.0`,
  },
};

const list = (v: string | undefined) =>
  (v ?? '')
    .split(/[,\s;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const bool = (v: string | undefined) => /^(1|true|yes)$/i.test(v ?? '');

function httpsUrl(name: string, v: string, allowHttp: boolean): string {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${name} is not a valid URL`);
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:'))
    throw new ConfigError(`${name} must use https`);
  return v.replace(/\/$/, '');
}

/** Parse `email:hash` entries separated by newlines or semicolons. */
export function parsePasswordUsers(raw: string): Map<string, PasswordUser> {
  const users = new Map<string, PasswordUser>();
  for (const line of raw.split(/[\n;]+/)) {
    const entry = line.trim();
    if (!entry || entry.startsWith('#')) continue;
    const at = entry.indexOf(':');
    const email = entry.slice(0, at).trim().toLowerCase();
    const hash = entry.slice(at + 1).trim();
    if (at < 1 || !email.includes('@') || !hash.startsWith('scrypt$'))
      throw new ConfigError(
        'AUTH_USERS entries must look like "email:scrypt$…" (create a hash with `node dist/hash-password.js`)',
      );
    users.set(email, { email, hash });
  }
  return users;
}

export function loadAuthConfig(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string,
): AuthConfig {
  const get = (k: string) => {
    const v = env[k];
    if (v !== undefined && v !== '') return v;
    const file = env[`${k}_FILE`];
    return file ? readFile(file).trim() : undefined;
  };
  const warnings: string[] = [];
  const allowHttp = bool(env.AUTH_ALLOW_INSECURE_URLS); // for local test providers only

  const usersRaw = get('AUTH_USERS');
  const passwordUsers = usersRaw ? parsePasswordUsers(usersRaw) : new Map<string, PasswordUser>();

  const ids = Object.keys(env)
    .map((k) => /^OAUTH_([A-Z0-9]+)_CLIENT_ID$/.exec(k)?.[1])
    .filter((id): id is string => !!id && !!env[`OAUTH_${id}_CLIENT_ID`]);
  const providers: OAuthProviderConfig[] = ids.map((ID) => {
    const p = (k: string) => get(`OAUTH_${ID}_${k}`);
    const id = ID.toLowerCase();
    const preset = PRESETS[id];
    const clientSecret = p('CLIENT_SECRET');
    if (!clientSecret) throw new ConfigError(`OAUTH_${ID}_CLIENT_SECRET is required`);
    const issuerRaw = p('ISSUER') ?? preset?.issuer?.(p);
    const authorizeUrl = p('AUTHORIZE_URL') ?? preset?.authorizeUrl;
    const tokenUrl = p('TOKEN_URL') ?? preset?.tokenUrl;
    const userinfoUrl = p('USERINFO_URL') ?? preset?.userinfoUrl;
    if (!issuerRaw && !(authorizeUrl && tokenUrl && userinfoUrl))
      throw new ConfigError(
        `OAuth provider "${id}" needs OAUTH_${ID}_ISSUER (OpenID Connect) or OAUTH_${ID}_AUTHORIZE_URL, _TOKEN_URL and _USERINFO_URL`,
      );
    const kind: ProviderKind = preset?.kind ?? (issuerRaw ? 'oidc' : 'oauth2');
    return {
      id,
      name: p('NAME') ?? preset?.name ?? ID.charAt(0) + ID.slice(1).toLowerCase(),
      kind,
      clientId: p('CLIENT_ID')!,
      clientSecret,
      scopes: p('SCOPES') ? list(p('SCOPES')) : (preset?.scopes ?? ['openid', 'email', 'profile']),
      issuer: issuerRaw ? httpsUrl(`OAUTH_${ID}_ISSUER`, issuerRaw, allowHttp) : undefined,
      authorizeUrl: authorizeUrl && httpsUrl(`OAUTH_${ID}_AUTHORIZE_URL`, authorizeUrl, allowHttp),
      tokenUrl: tokenUrl && httpsUrl(`OAUTH_${ID}_TOKEN_URL`, tokenUrl, allowHttp),
      userinfoUrl: userinfoUrl && httpsUrl(`OAUTH_${ID}_USERINFO_URL`, userinfoUrl, allowHttp),
      trustEmail: bool(p('TRUST_EMAIL')),
      tokenAuth: p('TOKEN_AUTH')?.toLowerCase() === 'basic' ? 'basic' : 'post',
      roleClaim: p('ROLE_CLAIM'),
      prompt: p('PROMPT'),
    };
  });
  // Sign-in through Atrium, the parent application, when archlens is connected to one (docs/atrium.md).
  const atrium = atriumProvider(env, get);
  if (atrium && !providers.some((p) => p.id === 'atrium')) providers.push(atrium);

  const explicit = env.AUTH_ENABLED;
  const enabled =
    explicit !== undefined && explicit !== ''
      ? bool(explicit)
      : passwordUsers.size > 0 || providers.length > 0;
  if (!enabled) return { ...DISABLED_AUTH, warnings };
  if (!passwordUsers.size && !providers.length)
    throw new ConfigError(
      'AUTH_ENABLED=true but no sign-in method is configured: set AUTH_USERS and/or OAUTH_<PROVIDER>_CLIENT_ID',
    );

  const allowedEmails = new Set(list(env.AUTH_ALLOWED_EMAILS));
  const allowedDomains = new Set(list(env.AUTH_ALLOWED_DOMAINS).map((d) => d.replace(/^@/, '')));
  const allowAnyAccount = bool(env.AUTH_ALLOW_ANY_ACCOUNT);
  const listed = providers.filter((p) => !p.decidesAccess);
  if (listed.length && !allowedEmails.size && !allowedDomains.size && !allowAnyAccount)
    throw new ConfigError(
      'OAuth sign-in needs AUTH_ALLOWED_EMAILS and/or AUTH_ALLOWED_DOMAINS (or AUTH_ALLOW_ANY_ACCOUNT=true to let anyone with an account at the provider in)',
    );
  if (allowAnyAccount && listed.length)
    warnings.push(
      'AUTH_ALLOW_ANY_ACCOUNT=true: anyone who can sign in at the provider gets access',
    );

  let sessionSecret: Buffer;
  const secret = get('AUTH_SESSION_SECRET');
  if (secret) {
    if (secret.length < 32)
      throw new ConfigError('AUTH_SESSION_SECRET must be at least 32 characters');
    sessionSecret = Buffer.from(secret);
  } else {
    sessionSecret = randomBytes(32);
    warnings.push(
      'AUTH_SESSION_SECRET is not set: using a random one, so everyone is signed out when the server restarts',
    );
  }

  const hours = Number(env.AUTH_SESSION_HOURS ?? 168);
  if (!Number.isFinite(hours) || hours <= 0)
    throw new ConfigError('AUTH_SESSION_HOURS must be > 0');

  const publicUrl = env.PUBLIC_URL ? httpsUrl('PUBLIC_URL', env.PUBLIC_URL, true) : undefined;
  if (providers.length && !publicUrl)
    warnings.push(
      'PUBLIC_URL is not set: OAuth redirect URIs are derived from request headers; set it to your external URL',
    );

  const apiToken = get('MCP_TOKEN');
  const role = (name: string, fallback: Role): Role => {
    const v = get(name)?.toLowerCase();
    if (!v) return fallback;
    const parsed = RoleSchema.safeParse(v);
    if (!parsed.success) throw new ConfigError(`${name} must be one of: ${ROLES.join(', ')}`);
    return parsed.data;
  };
  const admins = new Set(list(env.AUTH_ADMINS).map((a) => a.toLowerCase()));
  if (!admins.size)
    warnings.push(
      'AUTH_ADMINS is not set: until someone is made an admin on the Users page, everyone who signs in is an admin',
    );
  return {
    enabled: true,
    sessionSecret,
    sessionTtlSeconds: Math.round(hours * 3600),
    publicUrl,
    passwordUsers,
    providers,
    allowedEmails,
    allowedDomains,
    allowAnyAccount,
    apiToken,
    admins,
    defaultRole: role('AUTH_DEFAULT_ROLE', 'viewer'),
    tokenRole: role('MCP_TOKEN_ROLE', 'architect'),
    warnings,
  };
}

/** May this (verified) email sign in through an OAuth provider? */
export function emailAllowed(cfg: AuthConfig, email: string | undefined): boolean {
  if (cfg.allowAnyAccount) return true;
  if (!email) return false;
  const e = email.toLowerCase();
  return cfg.allowedEmails.has(e) || cfg.allowedDomains.has(e.split('@')[1] ?? '');
}

/**
 * The "atrium" provider: with ATRIUM_URL and ATRIUM_CONNECT_TOKEN (or ATRIUM_CLIENT_SECRET), people sign in through Atrium (client id
 * "archlens"), which sends their archlens role in the "roles" claim and lets in only people with one.
 */
function atriumProvider(
  env: Record<string, string | undefined>,
  get: (k: string) => string | undefined,
): OAuthProviderConfig | null {
  let settings;
  try {
    settings = atriumSettings({
      ATRIUM_URL: get('ATRIUM_URL'),
      ATRIUM_CONNECT_TOKEN: get('ATRIUM_CONNECT_TOKEN'),
      ATRIUM_CLIENT_SECRET: get('ATRIUM_CLIENT_SECRET'),
    });
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
  if (!settings.enabled || !settings.clientSecret) return null;
  return {
    id: 'atrium',
    name: env.ATRIUM_SIGN_IN_NAME || 'Atrium',
    kind: 'oidc',
    clientId: 'archlens',
    clientSecret: settings.clientSecret,
    scopes: ['openid', 'email', 'profile', 'roles'],
    issuer: oidcIssuer(settings),
    trustEmail: false,
    tokenAuth: 'basic',
    roleClaim: 'roles',
    decidesAccess: true,
    // Inside Atrium the person is already signed in there; Atrium does not offer account selection.
    prompt: 'none',
  };
}
