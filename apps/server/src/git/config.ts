import { createHash, randomBytes } from 'node:crypto';
import { GITHUB_COM, giteaHost, type GitHost } from '@archlens/core';
import { ConfigError } from '@archlens/storage/node';

/**
 * Reading code from GitHub and Gitea/Forgejo. GitHub.com works out of the box for public
 * repositories; tokens and "connect your account" are optional. Everything comes from
 * environment variables.
 */
export interface GitHostConfig extends GitHost {
  /** Instance token (a bot user or GitHub App installation token). */
  token?: string;
  /** OAuth client for "Connect your <host> account". */
  oauth?: { clientId: string; clientSecret: string; scopes: string };
}

export interface GitConfig {
  hosts: GitHostConfig[];
  /**
   * Let people read code with the instance token when they have not connected an account. On by
   * default only when sign-in is off (then everyone who can reach archlens is trusted anyway).
   * The scanner and webhooks always may use the instance token: they show names, not code.
   */
  shareInstanceToken: boolean;
  /** Shared secret of push webhooks (absent: the webhook endpoint is off). */
  webhookSecret?: string;
  /** Comment on pull requests with what they change in the model (needs the webhook and a token that may). */
  pullComments: boolean;
  /**
   * The hour (server time, 0-23) the nightly drift check reads every linked box's code and flags the boxes whose
   * model it no longer matches; null: off.
   */
  driftCheckHour: number | null;
  /** Encrypts connected-account tokens in their cookies. */
  tokenKey: Buffer;
  warnings: string[];
}

const bool = (v: string | undefined) => /^(true|1|yes)$/i.test(v ?? '');
const url = (name: string, v: string) => {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${name} must be a URL`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new ConfigError(`${name} must use http or https`);
  return v.replace(/\/+$/, '');
};

export function loadGitConfig(
  env: Record<string, string | undefined>,
  options: { signInEnabled: boolean },
): GitConfig {
  const get = (k: string) => (env[k] === '' ? undefined : env[k]);
  const warnings: string[] = [];
  const hosts: GitHostConfig[] = [];
  const oauth = (prefix: string, scopes: string) => {
    const clientId = get(`${prefix}_CLIENT_ID`);
    const clientSecret = get(`${prefix}_CLIENT_SECRET`);
    if (!clientId && !clientSecret) return undefined;
    if (!clientId || !clientSecret)
      throw new ConfigError(`${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET go together`);
    return { clientId, clientSecret, scopes: get(`${prefix}_SCOPES`) ?? scopes };
  };

  if (get('GITHUB_ENABLED') === undefined || bool(get('GITHUB_ENABLED'))) {
    const base = get('GITHUB_URL') ? url('GITHUB_URL', get('GITHUB_URL')!) : GITHUB_COM.baseUrl;
    const enterprise = base !== GITHUB_COM.baseUrl;
    hosts.push({
      ...GITHUB_COM,
      baseUrl: base,
      apiUrl: get('GITHUB_API_URL')
        ? url('GITHUB_API_URL', get('GITHUB_API_URL')!)
        : enterprise
          ? `${base}/api/v3`
          : GITHUB_COM.apiUrl,
      name: enterprise ? 'GitHub Enterprise' : 'GitHub',
      token: get('GITHUB_TOKEN'),
      // A GitHub App ignores scopes (its permissions apply); an OAuth app needs `repo` for
      // private repositories.
      oauth: oauth('GITHUB', 'repo'),
    });
  }
  if (get('GITEA_URL')) {
    hosts.push({
      ...giteaHost(url('GITEA_URL', get('GITEA_URL')!), 'gitea', get('GITEA_NAME') ?? 'Gitea'),
      token: get('GITEA_TOKEN'),
      oauth: oauth('GITEA', 'read:repository read:user'),
    });
  }

  const share = get('GIT_SHARE_INSTANCE_TOKEN');
  const shareInstanceToken = share === undefined ? !options.signInEnabled : bool(share);
  if (shareInstanceToken && options.signInEnabled && hosts.some((h) => h.token))
    warnings.push(
      'GIT_SHARE_INSTANCE_TOKEN=true: everyone signed in can read code the instance token can read',
    );

  const webhookSecret = get('GIT_WEBHOOK_SECRET');
  if (webhookSecret && webhookSecret.length < 16)
    throw new ConfigError('GIT_WEBHOOK_SECRET must be at least 16 characters');

  const pullComments = bool(get('GIT_PR_COMMENTS'));
  if (pullComments && !webhookSecret)
    throw new ConfigError(
      'GIT_PR_COMMENTS needs GIT_WEBHOOK_SECRET: the webhook tells archlens about pull requests',
    );
  if (pullComments && !hosts.some((h) => h.token))
    warnings.push(
      'GIT_PR_COMMENTS=true, but no host has an instance token (GITHUB_TOKEN, GITEA_TOKEN) to comment with',
    );

  const drift = (get('GIT_DRIFT_CHECK_HOUR') ?? '3').trim().toLowerCase();
  const driftCheckHour = /^(off|false|no|none)$/.test(drift) ? null : Number(drift);
  if (
    driftCheckHour !== null &&
    !(Number.isInteger(driftCheckHour) && driftCheckHour >= 0 && driftCheckHour <= 23)
  )
    throw new ConfigError('GIT_DRIFT_CHECK_HOUR must be an hour from 0 to 23, or off');

  const secret = get('AUTH_SESSION_SECRET');
  const tokenKey = secret
    ? createHash('sha256').update(`archlens git tokens\0${secret}`).digest()
    : randomBytes(32);
  if (!secret && hosts.some((h) => h.oauth))
    warnings.push(
      'AUTH_SESSION_SECRET is not set: connected Git accounts are forgotten when the server restarts',
    );
  return {
    hosts,
    shareInstanceToken,
    webhookSecret,
    pullComments,
    driftCheckHour,
    tokenKey,
    warnings,
  };
}

/** For tests and the default when nothing is configured: public GitHub.com only. */
export const DEFAULT_GIT: GitConfig = {
  hosts: [{ ...GITHUB_COM }],
  shareInstanceToken: false,
  pullComments: false,
  driftCheckHour: null,
  tokenKey: randomBytes(32),
  warnings: [],
};
