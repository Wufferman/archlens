/**
 * archlens as part of Atrium, the parent application (https://github.com/wufferman/atrium). Everything here is off
 * unless ATRIUM_URL is set; see docs/atrium.md.
 *
 * - /.well-known/atrium.json describes archlens; /.well-known/atrium-confirm proves it consents to that one Atrium.
 * - inventory.sbom@1 (/api/atrium/sbom), inventory.services@1 (/api/atrium/services) and search@1
 *   (/api/atrium/search) answer Atrium's tokens.
 * - Changed landscapes are reported as archlens.landscape.changed@1; /mcp also accepts Atrium's tokens.
 * - Uses uptime.status@1 when a system provides it (Watchkeeper), to show which services are up, degraded or down.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AtriumTokenError,
  atriumClient,
  confirmPath,
  confirmResponse,
  defineManifest,
  manifestPath,
  manifestResponse,
  registerWithAtrium,
  verifyAtriumToken,
  MANIFEST_DEFAULTS,
  type AtriumSettings,
  type AtriumToken,
  type Manifest,
} from '@atrium/sdk';
import { checkRules } from '@archlens/model';
import type { DriftFound } from './git/routes';
import {
  runningServices,
  type ChangeEvent,
  type CodeActivity,
  type Services,
  type UptimeAnswer,
} from '@archlens/core';
import { ROLE_LABELS, ROLES, type Role } from '@archlens/model';
import { highestRole } from './access';

export const SYSTEM_ID = 'archlens';

export type UptimeResult =
  | { ok: true; provider: string; answer: UptimeAnswer }
  | { ok: false; reason: 'off' | 'none' | 'error'; message: string };

type Jwks = Parameters<typeof verifyAtriumToken>[2]['jwks'];

export interface AtriumOptions {
  settings: AtriumSettings;
  /** The URL people reach archlens at (PUBLIC_URL). */
  publicUrl: string;
  version?: string;
  /** A landscape's CycloneDX SBOM (from the git routes). */
  sbomOf: (landscapeId: string) => Promise<{ components: unknown[] }>;
  /** What pushes and the drift check found in a landscape's code (from the git routes). */
  activityOf: (landscapeId: string) => Promise<CodeActivity>;
  /** Why the last nightly backup failed; null when it worked. */
  backupFailure?: () => string | null;
  /** Tests: Atrium's keys and fetch. */
  jwks?: Jwks;
  fetch?: typeof fetch;
}

/** What archlens tells Atrium about itself. */
export function archlensManifest(publicUrl: string, version = '0.1.0'): Manifest {
  return defineManifest({
    atrium: 1,
    id: SYSTEM_ID,
    name: 'archlens',
    version,
    description:
      'Interactive C4 architecture models of your landscapes, with the software each service runs, read from its code.',
    baseUrl: publicUrl,
    icon: '/favicon.svg',
    docs: 'https://github.com/wufferman/archlens',
    roles: ROLES.map((id) => ({ id, label: ROLE_LABELS[id] })),
    ui: {
      embed: 'iframe',
      nav: [
        { label: { en: 'Landscapes', da: 'Landskaber' }, path: '/', icon: 'layers' },
        { label: { en: 'Map', da: 'Kort' }, path: '/map', icon: 'map' },
      ],
    },
    auth: { oidc: { redirectUris: ['/api/auth/callback/atrium'], roleClaim: 'roles' } },
    provides: [
      {
        capability: 'inventory.sbom@1',
        href: '/api/atrium/sbom',
        description: 'The software each landscape runs, read from the code linked to its apps.',
      },
      {
        capability: 'inventory.services@1',
        href: '/api/atrium/services',
        description:
          'Apps, stores and systems per environment, with their addresses and dependencies, for uptime monitors.',
      },
      { capability: 'search@1', href: '/api/atrium/search' },
      { capability: 'attention@1', href: '/api/atrium/attention' },
    ],
    requires: [
      {
        capability: 'uptime.status@1',
        optional: true,
        description:
          'Shows on the diagrams and the infrastructure view which services are up, degraded or down, from the monitors made from inventory.services@1.',
      },
      {
        capability: 'notify@1',
        optional: true,
        description: 'Tells developers and architects when the code has moved on from the model.',
      },
    ],
    events: { emits: ['archlens.landscape.changed@1'] },
    mcp: { url: '/mcp', description: 'Read and edit architecture models (C4) in archlens.' },
    health: '/api/health',
  });
}

/** The highest archlens role in an Atrium token on someone's behalf; null when it has none. */
export function roleFromToken(t: AtriumToken): Role | null {
  const roles = (t.person?.roles ?? []).filter((r): r is Role =>
    (ROLES as readonly string[]).includes(r),
  );
  return roles.length ? highestRole(roles) : null;
}

const bearer = (req: FastifyRequest) =>
  /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];

export function registerAtrium(app: FastifyInstance, svc: Services, o: AtriumOptions) {
  const manifest = archlensManifest(o.publicUrl, o.version);
  const { settings } = o;
  const verify = (token: string, scope: string) =>
    verifyAtriumToken(settings, token, {
      systemId: SYSTEM_ID,
      scope,
      jwks: o.jwks,
      algorithms: MANIFEST_DEFAULTS.tokenSigning, // quantum-safe ML-DSA-65 only
    });

  app.get(manifestPath, async (_req, reply) => {
    const r = manifestResponse(manifest);
    return reply.code(r.status).headers(r.headers).send(r.body);
  });
  app.post(confirmPath, async (req, reply) => {
    const r = await confirmResponse(settings, manifest, req.body);
    return reply.code(r.status).headers(r.headers).send(r.body);
  });

  /** Capability endpoints answer Atrium's tokens for their scope, and nothing else. */
  const guard = async (req: FastifyRequest, reply: FastifyReply, scope: string) => {
    const t = bearer(req);
    try {
      if (!t) throw new AtriumTokenError('a bearer token from Atrium is required');
      return await verify(t, scope);
    } catch (e) {
      if (!(e instanceof AtriumTokenError)) throw e;
      await reply
        .status(401)
        .header('www-authenticate', 'Bearer error="invalid_token"')
        .send({ error: 'UNAUTHORIZED', message: e.message });
      return null;
    }
  };

  // inventory.sbom@1: one CycloneDX document for every landscape, or one landscape with `scope`.
  app.get<{ Querystring: { scope?: string } }>('/api/atrium/sbom', async (req, reply) => {
    if (!(await guard(req, reply, 'inventory:read'))) return reply;
    const all = await svc.landscapes.list();
    const wanted = req.query.scope
      ? all.filter((l) => l.id === req.query.scope || l.name === req.query.scope)
      : all;
    if (req.query.scope && !wanted.length)
      return reply
        .status(404)
        .send({ error: 'NOT_FOUND', message: `No landscape "${req.query.scope}"` });
    const components: Record<string, unknown>[] = [];
    const notes: { name: string; value: string }[] = [];
    // Two landscapes at a time; most answer at once with the SBOM built before (see sbomOf).
    const built: PromiseSettledResult<Awaited<ReturnType<typeof o.sbomOf>>>[] = [];
    for (let i = 0; i < wanted.length; i += 2)
      built.push(...(await Promise.allSettled(wanted.slice(i, i + 2).map((l) => o.sbomOf(l.id)))));
    for (const [i, l] of wanted.entries()) {
      try {
        const r = built[i]!;
        if (r.status === 'rejected') throw r.reason;
        const bom = r.value;
        // What could not be read (a private repository without a token, …): passed on, so the reader can say so.
        const meta = (bom as { metadata?: { properties?: { name: string; value: string }[] } })
          .metadata;
        for (const p of meta?.properties ?? [])
          if (p.name === 'archlens:note')
            notes.push({ name: 'archlens:note', value: `${l.name}: ${p.value}` });
        for (const c of bom.components as Record<string, unknown>[])
          components.push({
            ...c,
            'bom-ref': `${l.id}/${String(c['bom-ref'])}`,
            properties: [
              ...((c.properties as unknown[]) ?? []),
              { name: 'archlens:landscape', value: l.name },
            ],
          });
      } catch (e) {
        // Left out, and said so, rather than failing everything.
        notes.push({ name: 'archlens:error', value: `${l.name}: ${(e as Error).message}` });
      }
    }
    reply.header('content-type', 'application/vnd.cyclonedx+json; version=1.6');
    reply.header('cache-control', 'private, max-age=60');
    return {
      bomFormat: 'CycloneDX',
      specVersion: '1.6',
      serialNumber: `urn:uuid:${crypto.randomUUID()}`,
      version: 1,
      metadata: {
        timestamp: new Date().toISOString(),
        tools: {
          components: [
            { type: 'application', name: 'archlens', ...(o.version ? { version: o.version } : {}) },
          ],
        },
        component: { type: 'application', 'bom-ref': 'archlens', name: 'archlens' },
        ...(notes.length ? { properties: notes } : {}),
      },
      components,
    };
  });

  // inventory.services@1: what runs where, and what it needs; every landscape, or one with `scope`.
  app.get<{ Querystring: { scope?: string; environment?: string } }>(
    '/api/atrium/services',
    async (req, reply) => {
      if (!(await guard(req, reply, 'inventory:read'))) return reply;
      const all = await svc.landscapes.list();
      const wanted = req.query.scope
        ? all.filter((l) => l.id === req.query.scope || l.name === req.query.scope)
        : all;
      if (req.query.scope && !wanted.length)
        return reply
          .status(404)
          .send({ error: 'NOT_FOUND', message: `No landscape "${req.query.scope}"` });
      const services = [];
      for (const l of wanted)
        services.push(
          ...runningServices(
            await svc.landscapes.snapshot(l.id),
            `${o.publicUrl}/l/${l.id}`,
            req.query.environment,
          ),
        );
      reply.header('cache-control', 'private, max-age=60');
      return { services };
    },
  );

  // search@1: landscapes and the objects in them (systems, apps, stores, …), by name, description or technology.
  app.get<{ Querystring: { q?: string; limit?: string } }>(
    '/api/atrium/search',
    async (req, reply) => {
      if (!(await guard(req, reply, 'search'))) return reply;
      const q = String(req.query.q ?? '')
        .trim()
        .toLowerCase();
      if (!q || q.length > 200)
        return reply
          .status(400)
          .send({ error: 'VALIDATION', message: 'q must be 1 to 200 characters' });
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
      const results: { title: string; url: string; snippet?: string; type: string }[] = [];
      for (const l of await svc.landscapes.list()) {
        if (results.length >= limit) break;
        if (l.name.toLowerCase().includes(q))
          results.push({ title: l.name, url: `/l/${l.id}`, type: 'landscape' });
        const snap = await svc.landscapes.snapshot(l.id);
        for (const obj of snap.objects) {
          if (results.length >= limit) break;
          const text = [obj.name, obj.description, ...obj.technologies].join(' ').toLowerCase();
          if (!text.includes(q)) continue;
          results.push({
            title: obj.name.slice(0, 200),
            url: `/l/${l.id}`,
            snippet:
              `${obj.type} in ${l.name}${obj.description ? ` — ${obj.description}` : ''}`.slice(
                0,
                500,
              ),
            type: obj.type,
          });
        }
      }
      return { results };
    },
  );

  // attention@1: what someone should look at: boxes out of date with their code, broken rules, a failed backup.
  app.get<{ Querystring: { limit?: string } }>('/api/atrium/attention', async (req, reply) => {
    const token = await guard(req, reply, 'attention');
    if (!token) return reply;
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const items: {
      title: string;
      url: string;
      severity: 'info' | 'low' | 'medium' | 'high' | 'critical';
      detail?: string;
    }[] = [];
    const failed = o.backupFailure?.();
    if (failed && roleFromToken(token) === 'admin')
      items.push({
        title: 'The nightly backup failed',
        url: '/',
        severity: 'high',
        detail: failed,
      });
    for (const l of await svc.landscapes.list()) {
      const snap = await svc.landscapes.snapshot(l.id);
      const activity = await o.activityOf(l.id);
      const url = `/l/${l.id}/checks`;
      const old = snap.objects.filter((x) => activity[x.id]?.drift).map((x) => x.name);
      if (old.length)
        items.push({
          title: `${l.name}: ${old.length} ${old.length === 1 ? 'box is' : 'boxes are'} out of date with the code`,
          url,
          severity: 'low',
          detail: names(old),
        });
      const broken = checkRules(snap);
      if (broken.length)
        items.push({
          title: `${l.name}: architecture rules broken in ${broken.length} ${broken.length === 1 ? 'place' : 'places'}`,
          url,
          severity: 'medium',
          detail: broken[0]!.message.slice(0, 500),
        });
    }
    const order = ['critical', 'high', 'medium', 'low', 'info'];
    items.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
    return { items: items.slice(0, limit) };
  });

  app.addHook('onListen', async () => {
    if (settings.connectToken)
      void registerWithAtrium(settings, manifest, {
        fetch: o.fetch,
        log: (m) => app.log.info(`[atrium] ${m}`),
      });
  });

  const client = settings.clientSecret
    ? atriumClient(settings, SYSTEM_ID, { fetch: o.fetch })
    : null;
  let cached: { at: number; value: Promise<UptimeResult> } | null = null;
  /** uptime.status@1 for archlens's services, shared by everyone for 30 seconds (monitors check about once a minute). */
  const uptime = (): Promise<UptimeResult> => {
    if (!client)
      return Promise.resolve({
        ok: false,
        reason: 'off',
        message:
          'archlens needs ATRIUM_CONNECT_TOKEN (or ATRIUM_CLIENT_SECRET) to ask Atrium for uptime',
      });
    if (cached && Date.now() - cached.at < 30_000) return cached.value;
    const value = (async (): Promise<UptimeResult> => {
      try {
        const [provider] = await client.providers('uptime.status@1');
        if (!provider)
          return {
            ok: false,
            reason: 'none',
            message: 'No system in Atrium provides uptime.status@1 (Watchkeeper does)',
          };
        const res = await client.call('uptime.status@1', {
          provider: provider.id,
          params: { system: SYSTEM_ID },
          init: { signal: AbortSignal.timeout(8000) },
        });
        if (!res.ok) throw new Error(`${provider.name} answered ${res.status}`);
        return { ok: true, provider: provider.name, answer: (await res.json()) as UptimeAnswer };
      } catch (e) {
        return { ok: false, reason: 'error', message: (e as Error).message };
      }
    })();
    cached = { at: Date.now(), value };
    // Failures are not kept as long: try again on the next view.
    void value.then((r) => {
      if (!r.ok && cached?.value === value) cached.at = Date.now() - 25_000;
    });
    return value;
  };

  return {
    uptime,
    /** For /mcp: the role an Atrium token (scope mcp) gives, or null when it is not a valid one. */
    async mcpRole(authorization: string | undefined): Promise<Role | null> {
      const t = /^Bearer (.+)$/i.exec(authorization ?? '')?.[1];
      if (!t) return null;
      try {
        return roleFromToken(await verify(t, 'mcp'));
      } catch {
        return null;
      }
    },
  };
}

/** The first few names, and how many more there are. */
const names = (all: string[]) =>
  (all.slice(0, 5).join(', ') + (all.length > 5 ? ` and ${all.length - 5} more` : '')).slice(
    0,
    500,
  );

/**
 * One notification in Atrium when the nightly check finds boxes the code has moved on from. Only what is new since
 * the last check: what stays out of date is on Atrium's home page (attention@1).
 */
export function driftNotice(
  settings: AtriumSettings,
  options: { fetch?: typeof fetch; log?: (m: string) => void } = {},
) {
  if (!settings.enabled || !settings.clientSecret) return (_found: DriftFound[]) => {};
  const client = atriumClient(settings, SYSTEM_ID, { fetch: options.fetch });
  return (found: DriftFound[]) => {
    const n = found.reduce((sum, l) => sum + l.boxes.length, 0);
    client
      .notify({
        title: `${n} ${n === 1 ? 'box is' : 'boxes are'} out of date with the code`,
        body: found
          .map((l) => `${l.landscape}: ${names(l.boxes)}`)
          .join('\n')
          .slice(0, 2000),
        severity: 'low',
        link: found.length === 1 ? `/l/${found[0]!.landscapeId}/checks` : '/landscapes',
        audience: { roles: ['developer', 'architect', 'admin'] },
      })
      .catch((e: Error) => options.log?.(`notification not sent: ${e.message}`));
  };
}

/**
 * Reports changed landscapes to Atrium as archlens.landscape.changed@1, at most once a minute per landscape (edits
 * come in bursts). Needs the client secret (from ATRIUM_CONNECT_TOKEN or ATRIUM_CLIENT_SECRET); a no-op without it.
 */
export function landscapeEvents(
  settings: AtriumSettings,
  options: { fetch?: typeof fetch; log?: (m: string) => void; delayMs?: number } = {},
) {
  if (!settings.enabled || !settings.clientSecret) return (_e: ChangeEvent) => {};
  const client = atriumClient(settings, SYSTEM_ID, { fetch: options.fetch });
  const pending = new Map<string, NodeJS.Timeout>();
  return (e: ChangeEvent) => {
    for (const id of e.landscapeIds) {
      if (pending.has(id)) continue;
      const timer = setTimeout(() => {
        pending.delete(id);
        client
          .emit(
            'archlens.landscape.changed@1',
            { landscapeId: id, link: `/l/${id}` },
            { subject: id },
          )
          .catch((err: Error) => options.log?.(`event not sent: ${err.message}`));
      }, options.delayMs ?? 60_000);
      timer.unref();
      pending.set(id, timer);
    }
  };
}
