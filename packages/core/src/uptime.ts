/**
 * What an uptime monitor (Atrium's uptime.status@1, served by Watchkeeper for example) says about a landscape's
 * services. The monitors were made from archlens's own inventory.services@1, so each carries the service id it came
 * from (`<object id>` or `<object id>@<environment id>`): that is how statuses find their way back to objects.
 */
import type { LandscapeSnapshot } from '@archlens/model';

export type UptimeStatus = 'up' | 'degraded' | 'down' | 'pending' | 'paused' | 'maintenance';

/** uptime.status@1's answer, as much of it as archlens uses. */
export interface UptimeAnswer {
  monitors: {
    id: string;
    name: string;
    status: UptimeStatus;
    since?: string;
    uptime30d?: number | null;
    source?: { system: string; ref: string };
    link?: string;
  }[];
  incidents: {
    id: string;
    title: string;
    status: 'open' | 'acknowledged';
    severity?: string;
    openedAt: string;
    monitors?: string[];
    link?: string;
  }[];
}

export interface ServiceUptime {
  /** The service id: `<object id>` or `<object id>@<environment id>`. */
  ref: string;
  objectId: string;
  environmentId: string | null;
  status: UptimeStatus;
  since: string | null;
  uptime30d: number | null;
  link: string | null;
}

/** A landscape's statuses, for the UI. `available: false` says why there are none. */
export type LandscapeUptime =
  | {
      available: true;
      /** Who answered, such as "Watchkeeper". */
      provider: string;
      checkedAt: string;
      services: ServiceUptime[];
      incidents: (UptimeAnswer['incidents'][number] & { objectIds: string[] })[];
    }
  | { available: false; reason: 'off' | 'none' | 'error'; message: string };

/** The worst first: what an object shows when several of its deployments are watched. */
export const UPTIME_ORDER: UptimeStatus[] = [
  'down',
  'degraded',
  'maintenance',
  'pending',
  'paused',
  'up',
];
export const worstUptime = (xs: UptimeStatus[]) => UPTIME_ORDER.find((s) => xs.includes(s)) ?? null;

/** The answer's monitors and incidents that belong to this landscape, by service id. */
export function uptimeOf(
  snap: LandscapeSnapshot,
  answer: UptimeAnswer,
  system: string,
  provider: string,
  now = new Date(),
): LandscapeUptime {
  const objects = new Set(snap.objects.map((o) => o.id));
  const byMonitor = new Map<string, ServiceUptime>();
  for (const m of answer.monitors) {
    if (m.source?.system !== system) continue;
    const [objectId, environmentId] = m.source.ref.split('@') as [string, string | undefined];
    if (!objects.has(objectId)) continue;
    byMonitor.set(m.id, {
      ref: m.source.ref,
      objectId,
      environmentId: environmentId ?? null,
      status: m.status,
      since: m.since ?? null,
      uptime30d: m.uptime30d ?? null,
      link: m.link ?? null,
    });
  }
  const incidents = answer.incidents
    .map((i) => ({
      ...i,
      objectIds: [
        ...new Set(
          (i.monitors ?? [])
            .map((id) => byMonitor.get(id)?.objectId)
            .filter((x): x is string => !!x),
        ),
      ],
    }))
    .filter((i) => i.objectIds.length);
  return {
    available: true,
    provider,
    checkedAt: now.toISOString(),
    services: [...byMonitor.values()],
    incidents,
  };
}
