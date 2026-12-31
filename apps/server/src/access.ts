import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  can,
  catalogOf,
  NOT_SHARED,
  permissionsOf,
  ROLE_LABELS,
  ROLES,
  RoleSchema,
  SharingRuleSchema,
  sharingSettingId,
  UserRecordSchema,
  userSettingId,
  ModelError,
  type InstanceSetting,
  type Permission,
  type Role,
  type SharingRule,
  type UserRecord,
} from '@archlens/model';
import type { Services } from '@archlens/core';
import type { Repository } from '@archlens/storage';
import type { AuthConfig } from './auth/config';
import type { SessionUser } from './auth/routes';

declare module 'fastify' {
  interface FastifyRequest {
    /** What this caller may do (admin when sign-in is off). */
    role?: Role;
  }
}

/** How a person's role was decided (shown on the Users page). */
export type RoleSource =
  'signin-off' | 'env' | 'assigned' | 'default' | 'no-admin-yet' | 'token' | 'provider';

export interface UserView extends UserRecord {
  /** The role in effect. */
  effectiveRole: Role;
  source: RoleSource;
  /** Listed in AUTH_ADMINS: cannot be changed here. */
  fixed: boolean;
  /** A password account configured in AUTH_USERS. */
  passwordAccount: boolean;
}

/** The permission a REST call needs, from its method and route pattern; null = not checked here. */
export function permissionFor(method: string, route: string | undefined): Permission | null {
  if (!route || !route.startsWith('/api/')) return null;
  if (route === '/api/health' || route.startsWith('/api/auth')) return null;
  // Branding is shown on the sign-in page; changing it is /api/admin/branding.
  if (route === '/api/branding' && method === 'GET') return null;
  // Other archlens instances authenticate with their connection key.
  if (route.startsWith('/api/federation/peer/')) return null;
  // Git push webhooks are signed with GIT_WEBHOOK_SECRET.
  if (route === '/api/git/webhook') return null;
  // Atrium's capability calls check Atrium's tokens themselves (atrium.ts).
  if (route.startsWith('/api/atrium/')) return null;
  if (route.startsWith('/api/federation') || route.startsWith('/api/admin')) return 'admin';
  if (method === 'GET' || method === 'HEAD') return 'read';
  // Writes that change nothing: presence, what-if analysis.
  if (route === '/api/live/presence' || route === '/api/landscapes/:id/impact') return 'read';
  if (
    route === '/api/landscapes' ||
    route === '/api/landscapes/import' ||
    (route === '/api/landscapes/:id' && method !== 'GET') ||
    route.startsWith('/api/landscapes/:id/links') ||
    route.startsWith('/api/links/')
  )
    return 'manageLandscapes';
  return 'edit';
}

const WHAT: Record<Permission, string> = {
  read: 'see this',
  edit: 'make changes',
  manageLandscapes: 'create, delete or link landscapes',
  admin: 'manage users, connections and sharing',
};

const keyOf = (u: SessionUser) => (u.email ?? u.id).toLowerCase();
const TOUCH_EVERY_MS = 60 * 60 * 1000;
const nowIso = () => new Date().toISOString();

export interface Access {
  roleOf(user: SessionUser | undefined): { role: Role; source: RoleSource };
  /** Sharing rules for every landscape (absent = not shared). */
  sharingRules(): Promise<Map<string, SharingRule>>;
  /** Read and write other instance settings (e.g. this instance's signing key). */
  getSetting(id: string): Promise<unknown>;
  putSetting(id: string, value: unknown): Promise<void>;
}

/**
 * Roles and sharing. Settings live in the `settings` store and are cached in memory (one
 * server process; every write goes through here, so the cache stays current).
 */
export function registerAccess(
  app: FastifyInstance,
  repo: Repository,
  svc: Services,
  cfg: AuthConfig,
): Access {
  const cache = new Map<string, InstanceSetting>();
  // Loaded on first use (the database is migrated after the app is built).
  let loading: Promise<void> | null = null;
  const ready = () =>
    (loading ??= repo.settings.list().then(
      (rows) => {
        for (const s of rows) cache.set(s.id, s);
      },
      (e) => {
        loading = null;
        throw e;
      },
    ));

  const put = async (id: string, value: unknown) => {
    const row: InstanceSetting = { id, value, updatedAt: nowIso() };
    if (cache.has(id)) await repo.settings.update(row);
    else await repo.settings.insert([row]);
    cache.set(id, row);
  };
  const remove = async (id: string) => {
    await repo.settings.delete([id]);
    cache.delete(id);
  };

  const storedUsers = (): UserRecord[] =>
    [...cache.values()]
      .filter((s) => s.id.startsWith('user:'))
      .map((s) => UserRecordSchema.safeParse(s.value))
      .filter((r) => r.success)
      .map((r) => r.data!);
  const stored = (key: string): UserRecord | undefined => {
    const v = cache.get(userSettingId(key))?.value;
    const r = UserRecordSchema.safeParse(v);
    return r.success ? r.data : undefined;
  };
  const isEnvAdmin = (key: string, id?: string) =>
    cfg.admins.has(key.toLowerCase()) || (!!id && cfg.admins.has(id.toLowerCase()));
  /** Until somebody is an admin, everyone is (so upgrading never locks anyone out). */
  const anyAdmin = () => cfg.admins.size > 0 || storedUsers().some((u) => u.role === 'admin');

  function roleOf(user: SessionUser | undefined): { role: Role; source: RoleSource } {
    if (!cfg.enabled) return { role: 'admin', source: 'signin-off' };
    if (!user) return { role: 'viewer', source: 'default' };
    if (user.method === 'token') return { role: cfg.tokenRole, source: 'token' };
    // The sign-in provider decides (Atrium): its highest role for the person.
    if (user.roles?.length) return { role: highestRole(user.roles), source: 'provider' };
    const key = keyOf(user);
    if (isEnvAdmin(key, user.id)) return { role: 'admin', source: 'env' };
    const assigned = stored(key)?.role;
    if (assigned) return { role: assigned, source: 'assigned' };
    if (!anyAdmin()) return { role: 'admin', source: 'no-admin-yet' };
    return { role: cfg.defaultRole, source: 'default' };
  }

  // Remember who signs in (at most once an hour each), so admins can give them a role.
  const touched = new Map<string, number>();
  const touch = (user: SessionUser) => {
    const key = keyOf(user);
    const last = touched.get(key) ?? 0;
    if (Date.now() - last < TOUCH_EVERY_MS) return;
    touched.set(key, Date.now());
    const prev = stored(key);
    void put(userSettingId(key), {
      key,
      name: user.name || prev?.name || '',
      role: prev?.role ?? null,
      lastSeenAt: nowIso(),
    } satisfies UserRecord).catch((e) => app.log.warn({ err: (e as Error).message }, 'user'));
  };

  // Runs after sign-in's hook has identified the caller.
  app.addHook('onRequest', async (req) => {
    await ready();
    req.role = roleOf(req.user).role;
    if (cfg.enabled && req.user && req.user.method !== 'token') touch(req.user);
  });
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    const needed = permissionFor(req.method, req.routeOptions.url);
    if (!needed || !cfg.enabled) return;
    // Sign-in's hook has answered already; this is the second lock on the same door.
    if (!req.user)
      return reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Sign in required' });
    if (!can(req.role, needed))
      return reply.status(403).send({
        error: 'FORBIDDEN',
        message: `Your role (${ROLE_LABELS[req.role ?? 'viewer']}) cannot ${WHAT[needed]}`,
      });
  });

  app.get('/api/access/me', async (req) => {
    const { role, source } = roleOf(req.user);
    return { role, source, permissions: permissionsOf(role), signInEnabled: cfg.enabled };
  });

  // ---- users and roles (admin) ----------------------------------------------------------------

  function userViews(): UserView[] {
    const byKey = new Map<string, UserRecord>();
    for (const u of storedUsers()) byKey.set(u.key, u);
    for (const email of cfg.passwordUsers.keys())
      if (!byKey.has(email)) byKey.set(email, { key: email, name: '', role: null, lastSeenAt: '' });
    for (const a of cfg.admins)
      if (!byKey.has(a)) byKey.set(a, { key: a, name: '', role: null, lastSeenAt: '' });
    return [...byKey.values()]
      .map((u) => {
        const fixed = isEnvAdmin(u.key);
        const { role, source } = fixed
          ? { role: 'admin' as Role, source: 'env' as RoleSource }
          : u.role
            ? { role: u.role, source: 'assigned' as RoleSource }
            : anyAdmin()
              ? { role: cfg.defaultRole, source: 'default' as RoleSource }
              : { role: 'admin' as Role, source: 'no-admin-yet' as RoleSource };
        return {
          ...u,
          effectiveRole: role,
          source,
          fixed,
          passwordAccount: cfg.passwordUsers.has(u.key),
        };
      })
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  app.get('/api/admin/users', async () => ({
    users: userViews(),
    defaultRole: cfg.defaultRole,
    noAdminYet: !anyAdmin(),
  }));

  /** Give someone a role (null: back to the default). Works before their first sign-in too. */
  app.put<{ Params: { key: string }; Body: { role?: unknown; name?: unknown } }>(
    '/api/admin/users/:key',
    async (req) => {
      const key = decodeURIComponent(req.params.key).trim().toLowerCase();
      if (!key || key.length > 320) throw new ModelError('VALIDATION', 'An email is required');
      const role = req.body?.role === null ? null : RoleSchema.parse(req.body?.role);
      if (isEnvAdmin(key))
        throw new ModelError('CONFLICT', `${key} is an admin through AUTH_ADMINS on the server`);
      const me = req.user ? keyOf(req.user) : '';
      if (key === me && role !== 'admin' && roleOf(req.user).source !== 'no-admin-yet')
        throw new ModelError('CONFLICT', 'You cannot take away your own admin role');
      const prev = stored(key);
      if (prev?.role === 'admin' && role !== 'admin' && cfg.admins.size === 0) {
        const admins = storedUsers().filter((u) => u.role === 'admin');
        if (admins.length <= 1)
          throw new ModelError('CONFLICT', 'There must always be at least one admin');
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 200) : '';
      const next: UserRecord = {
        key,
        name: name || prev?.name || '',
        role,
        lastSeenAt: prev?.lastSeenAt ?? '',
      };
      await put(userSettingId(key), next);
      req.log.info({ target: key, role }, 'role changed');
      return userViews().find((u) => u.key === key);
    },
  );

  app.delete<{ Params: { key: string } }>('/api/admin/users/:key', async (req) => {
    const key = decodeURIComponent(req.params.key).trim().toLowerCase();
    const prev = stored(key);
    if (!prev) return { removed: false };
    if (req.user && key === keyOf(req.user))
      throw new ModelError('CONFLICT', 'You cannot remove yourself');
    if (prev.role === 'admin' && cfg.admins.size === 0) {
      const admins = storedUsers().filter((u) => u.role === 'admin');
      if (admins.length <= 1)
        throw new ModelError('CONFLICT', 'There must always be at least one admin');
    }
    await remove(userSettingId(key));
    return { removed: true };
  });

  // ---- sharing with connected instances (admin) -------------------------------------------------

  const ruleOf = (landscapeId: string): SharingRule => {
    const r = SharingRuleSchema.safeParse(cache.get(sharingSettingId(landscapeId))?.value);
    return r.success ? r.data : NOT_SHARED;
  };

  app.get('/api/admin/sharing', async () => {
    const all = await svc.landscapes.list();
    const snapshots = await Promise.all(all.map((l) => svc.landscapes.snapshot(l.id)));
    const peers = (await repo.peers.list()).map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
    }));
    return {
      peers,
      landscapes: snapshots.map((s) => ({ ...catalogOf(s), rule: ruleOf(s.landscape.id) })),
    };
  });

  app.put<{ Params: { id: string }; Body: unknown }>('/api/admin/sharing/:id', async (req) => {
    const landscape = await svc.landscapes.get(req.params.id);
    const parsed = SharingRuleSchema.safeParse(req.body);
    if (!parsed.success)
      throw new ModelError('VALIDATION', 'peers must be "none", "all" or a list of ids');
    await put(sharingSettingId(landscape.id), parsed.data);
    req.log.info({ landscape: landscape.id }, 'sharing changed');
    return parsed.data;
  });

  return {
    roleOf,
    async getSetting(id) {
      await ready();
      return cache.get(id)?.value;
    },
    async putSetting(id, value) {
      await ready();
      await put(id, value);
    },
    async sharingRules() {
      await ready();
      const out = new Map<string, SharingRule>();
      for (const [id] of cache) {
        if (!id.startsWith('sharing:')) continue;
        out.set(id.slice('sharing:'.length), ruleOf(id.slice('sharing:'.length)));
      }
      return out;
    },
  };
}

/** The most powerful of several roles (ROLES runs from least to most). */
export function highestRole(roles: readonly Role[]): Role {
  return [...ROLES].reverse().find((r) => roles.includes(r)) ?? 'viewer';
}
