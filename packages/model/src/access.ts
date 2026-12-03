import { z } from 'zod';
import type { CatalogLandscape, CatalogObject } from './map';

/**
 * Roles and what each may do, and what a landscape shares with connected archlens instances.
 * Pure definitions, shared by the server (which enforces them) and the web app (which hides
 * what a role cannot use).
 */

/** Ordered from least to most: each role can do everything the roles before it can. */
export const ROLES = ['viewer', 'developer', 'architect', 'admin'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  viewer: 'Viewer',
  developer: 'Developer',
  architect: 'Architect',
  admin: 'Admin',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  viewer: 'Sees every landscape, diagram, map and analysis, and can export them. Changes nothing.',
  developer:
    'Also edits what is inside landscapes: systems, apps, components, connections, diagrams, flows, delivery and infrastructure, and applies AI sync.',
  architect:
    'Also creates, renames, imports and deletes landscapes, and links landscapes to each other.',
  admin:
    'Also manages people and their roles, connections to other archlens instances, and what is shared with them.',
};

/** What a request needs. */
export type Permission =
  /** See everything (read-only). */
  | 'read'
  /** Change what is inside a landscape. */
  | 'edit'
  /** Create, rename, import, delete landscapes; links between landscapes. */
  | 'manageLandscapes'
  /** Users and roles, instance connections, sharing. */
  | 'admin';

const NEEDS: Record<Permission, Role> = {
  read: 'viewer',
  edit: 'developer',
  manageLandscapes: 'architect',
  admin: 'admin',
};

export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLES.indexOf(role) >= ROLES.indexOf(NEEDS[permission]);
}

/** Every permission a role has (sent to the web app). */
export function permissionsOf(role: Role): Permission[] {
  return (Object.keys(NEEDS) as Permission[]).filter((p) => can(role, p));
}

// ---- stored settings ----------------------------------------------------------------------------

/**
 * Instance-wide settings, one row each: `{ id, value, updatedAt }`. Not part of any landscape,
 * never exported with one. Keys: `user:<email or account id>`, `sharing:<landscapeId>`, `instance:identity` (this instance's Ed25519 signing key).
 */
export const InstanceSettingSchema = z.object({
  id: z.string().min(1).max(400),
  value: z.unknown(),
  updatedAt: z.string().min(1),
});
export type InstanceSetting = z.infer<typeof InstanceSettingSchema>;

export const userSettingId = (key: string) => `user:${key.toLowerCase()}`;
export const sharingSettingId = (landscapeId: string) => `sharing:${landscapeId}`;

/** A person known to this instance: assigned a role, or seen signing in. */
export const UserRecordSchema = z.object({
  /** Email (lower case), or `<provider>:<subject>` for accounts without one. */
  key: z.string().trim().min(1).max(320),
  name: z.string().trim().max(200).default(''),
  /** null: no role assigned, so the default role applies. */
  role: RoleSchema.nullable().default(null),
  lastSeenAt: z.string().max(40).default(''),
});
export type UserRecord = z.infer<typeof UserRecordSchema>;

/** Who may see a landscape from connected instances, and what stays hidden. */
export const SharingRuleSchema = z.object({
  /** 'none' (the default), 'all' connected instances, or the ids of chosen ones. */
  peers: z.union([z.literal('none'), z.literal('all'), z.array(z.string().max(100)).max(500)]),
  /** Systems, apps and stores (and everything inside them) never shown to other instances. */
  hiddenObjectIds: z.array(z.string().max(100)).max(5000).default([]),
});
export type SharingRule = z.infer<typeof SharingRuleSchema>;

export const NOT_SHARED: SharingRule = { peers: 'none', hiddenObjectIds: [] };

export function sharedWith(rule: SharingRule | undefined, peerId: string): boolean {
  if (!rule || rule.peers === 'none') return false;
  return rule.peers === 'all' || rule.peers.includes(peerId);
}

/** Hidden objects, plus everything nested inside them. */
export function hiddenObjectSet(objects: CatalogObject[], hiddenIds: string[]): Set<string> {
  const hidden = new Set(hiddenIds);
  if (!hidden.size) return hidden;
  const parentOf = new Map(objects.map((o) => [o.id, o.parentId]));
  for (const o of objects) {
    let p: string | null | undefined = o.id;
    const seen = new Set<string>();
    while (p && !seen.has(p)) {
      if (hidden.has(p)) {
        hidden.add(o.id);
        break;
      }
      seen.add(p);
      p = parentOf.get(p);
    }
  }
  return hidden;
}

/**
 * What one connected instance may see: only landscapes shared with it, without hidden objects
 * (and a parent reference to a hidden object is dropped too).
 */
export function catalogFor(
  peerId: string,
  landscapes: CatalogLandscape[],
  rules: Map<string, SharingRule>,
): CatalogLandscape[] {
  const out: CatalogLandscape[] = [];
  for (const l of landscapes) {
    const rule = rules.get(l.id);
    if (!sharedWith(rule, peerId)) continue;
    const hidden = hiddenObjectSet(l.objects, rule!.hiddenObjectIds);
    out.push({
      ...l,
      objects: l.objects.filter((o) => !hidden.has(o.id)),
    });
  }
  return out;
}
