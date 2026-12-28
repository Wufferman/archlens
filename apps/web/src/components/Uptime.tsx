/**
 * Which services are up, degraded or down, as an uptime monitor sees them: Watchkeeper (or any system providing
 * Atrium's uptime.status@1), through archlens's server. Shown on the diagram's boxes, the infrastructure view, the
 * side panel and as a summary in the header; nothing at all when no monitor is connected.
 */
import { useEffect, useState } from 'react';
import { worstUptime, type ServiceUptime, type UptimeStatus } from '@archlens/core';
import { client, useStore } from '../store';

const POLL_MS = 30_000;

export const UPTIME_LABEL: Record<UptimeStatus, string> = {
  up: 'Up',
  degraded: 'Degraded',
  down: 'Down',
  maintenance: 'Maintenance',
  pending: 'Pending',
  paused: 'Paused',
};
const DOT: Record<UptimeStatus, string> = {
  up: 'bg-emerald-500',
  degraded: 'bg-amber-500',
  down: 'bg-rose-600',
  maintenance: 'bg-sky-500',
  pending: 'bg-slate-400',
  paused: 'bg-slate-400',
};
const PILL: Record<UptimeStatus, string> = {
  up: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  degraded: 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  down: 'bg-rose-600 text-white',
  maintenance: 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  pending: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  paused: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

/** Keeps the store's uptime for this landscape fresh while it is open and the tab is visible. */
export function useUptime(landscapeId: string) {
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const u = await client().uptime(landscapeId);
        if (!stopped) useStore.setState({ uptime: { ...u, landscapeId } });
      } catch {
        // An older server without the route, or no permission: no statuses, nothing to say.
        if (!stopped) useStore.setState({ uptime: null });
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    const onVisible = () => !document.hidden && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [landscapeId]);
}

/**
 * The watched services of one object (one per environment it is deployed to), optionally in one environment. With
 * `inside`, also those of everything in it: a system box is down when an app inside it is.
 */
export function useObjectUptime(
  objectId: string,
  environmentId?: string | null,
  inside = false,
): ServiceUptime[] {
  const u = useStore((s) => s.uptime);
  const objects = useStore((s) => s.snapshot?.objects);
  const snapId = useStore((s) => s.snapshot?.landscape.id);
  if (!u?.available || u.landscapeId !== snapId) return [];
  const parent = new Map(objects?.map((o) => [o.id, o.parentId]));
  const within = (id: string) => {
    if (id === objectId) return true;
    if (!inside) return false;
    for (let p = parent.get(id), n = 0; p && n < 20; p = parent.get(p), n++)
      if (p === objectId) return true;
    return false;
  };
  return u.services.filter(
    (x) =>
      within(x.objectId) &&
      (environmentId === undefined ||
        x.environmentId === null ||
        x.environmentId === environmentId),
  );
}

function useEnvName() {
  const envs = useStore((s) => s.snapshot?.environments);
  return (id: string | null) => (id ? (envs?.find((e) => e.id === id)?.name ?? id) : null);
}

const ago = (iso: string | null) => {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 60
    ? `${m} min`
    : m < 48 * 60
      ? `${Math.round(m / 60)} h`
      : `${Math.round(m / 1440)} days`;
};

/** One line per deployment: "Production: down for 7 min · 99.41% in 30 days". */
function describe(x: ServiceUptime, env: string | null) {
  return `${env ? `${env}: ` : ''}${UPTIME_LABEL[x.status].toLowerCase()}${x.since ? ` for ${ago(x.since)}` : ''}${
    x.uptime30d !== null ? ` · ${x.uptime30d}% in 30 days` : ''
  }`;
}

/**
 * The status of an object's services as a small pill (or a dot with `dot`): the worst of its deployments, with each
 * one in the tooltip. Nothing when none is watched.
 */
export function UptimeBadge({
  objectId,
  environmentId,
  dot,
  inside,
}: {
  objectId: string;
  environmentId?: string | null;
  dot?: boolean;
  /** Also the services inside this object (a system's apps and stores). */
  inside?: boolean;
}) {
  const services = useObjectUptime(objectId, environmentId, inside);
  const objects = useStore((s) => s.snapshot?.objects);
  const nameOf = (id: string) =>
    id === objectId ? '' : `${objects?.find((o) => o.id === id)?.name ?? id} · `;
  const env = useEnvName();
  const provider = useStore((s) => (s.uptime?.available ? s.uptime.provider : ''));
  const worst = worstUptime(services.map((x) => x.status));
  if (!worst) return null;
  const title = `${provider}\n${services
    .map((x) => nameOf(x.objectId) + describe(x, env(x.environmentId)))
    .join('\n')}`;
  if (dot)
    return (
      <span
        className={`inline-block h-2 w-2 shrink-0 rounded-full ${DOT[worst]} ${worst === 'down' ? 'animate-pulse' : ''}`}
        title={title}
        aria-label={UPTIME_LABEL[worst]}
        data-testid="uptime-dot"
        data-status={worst}
      />
    );
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-px text-[10px] font-semibold normal-case tracking-normal ${PILL[worst]}`}
      title={title}
      data-testid="uptime-badge"
      data-status={worst}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${worst === 'down' ? 'animate-pulse bg-white' : DOT[worst]}`}
      />
      {UPTIME_LABEL[worst]}
    </span>
  );
}

/** For the side panel: each deployment's status, its 30-day uptime and a link to the monitor. */
export function UptimeSection({ objectId }: { objectId: string }) {
  const services = useObjectUptime(objectId);
  const env = useEnvName();
  const provider = useStore((s) => (s.uptime?.available ? s.uptime.provider : ''));
  // Select the stored object, then filter: a selector that builds a new array re-renders without end.
  const uptime = useStore((s) => s.uptime);
  const incidents = uptime?.available
    ? uptime.incidents.filter((i) => i.objectIds.includes(objectId))
    : [];
  if (!services.length) return null;
  return (
    <section aria-label="Uptime" className="space-y-1.5" data-testid="uptime-section">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        Uptime <span className="font-normal normal-case tracking-normal">· {provider}</span>
      </h3>
      <ul className="space-y-1">
        {services.map((x) => (
          <li key={x.ref} className="flex items-center gap-2 text-sm">
            <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[x.status]}`} />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{env(x.environmentId) ?? 'Running'}</span>{' '}
              <span className="text-slate-500">
                {UPTIME_LABEL[x.status].toLowerCase()}
                {x.since ? ` for ${ago(x.since)}` : ''}
              </span>
            </span>
            {x.uptime30d !== null && (
              <span className="font-mono text-xs text-slate-500" title="Up in the last 30 days">
                {x.uptime30d}%
              </span>
            )}
            {x.link && (
              <a
                href={x.link}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-brand-600 hover:underline"
                aria-label={`Open the monitor in ${provider}`}
              >
                ↗
              </a>
            )}
          </li>
        ))}
      </ul>
      {incidents.map((i) => (
        <a
          key={i.id}
          href={i.link}
          target="_blank"
          rel="noreferrer"
          className="block rounded-md bg-rose-50 px-2 py-1 text-xs text-rose-800 hover:underline dark:bg-rose-950 dark:text-rose-300"
        >
          {i.status === 'acknowledged' ? 'Acknowledged' : 'Open'} incident: {i.title}
        </a>
      ))}
    </section>
  );
}

/**
 * The header's summary while a landscape is open: how many watched services are down, degraded and up, opening a
 * list of what is not up and the open incidents. Quiet (absent) when no monitor is connected.
 */
export function UptimeChip() {
  const u = useStore((s) => s.uptime);
  const snapId = useStore((s) => s.snapshot?.landscape.id);
  const objects = useStore((s) => s.snapshot?.objects);
  const env = useEnvName();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!u || u.landscapeId !== snapId) return null;
  if (!u.available)
    // Only a failure is worth a word; "not connected" is the normal case for most installations.
    return u.reason === 'error' ? (
      <span
        className="hidden shrink-0 items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-500 sm:flex dark:border-slate-700"
        title={u.message}
        data-testid="uptime-chip"
      >
        <span className="h-2 w-2 rounded-full bg-slate-300" />
        Uptime unavailable
      </span>
    ) : null;
  if (!u.services.length) return null;
  const count = (s: UptimeStatus) => u.services.filter((x) => x.status === s).length;
  const down = count('down');
  const degraded = count('degraded');
  const up = count('up');
  const name = (id: string) => objects?.find((o) => o.id === id)?.name ?? id;
  const notUp = u.services
    .filter((x) => x.status !== 'up')
    .sort((a, b) => worstRank(a.status) - worstRank(b.status));
  const worst = worstUptime(u.services.map((x) => x.status))!;
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-testid="uptime-chip"
        aria-expanded={open}
        aria-label={`Uptime from ${u.provider}: ${down} down, ${degraded} degraded, ${up} up`}
        title={`From ${u.provider}, checked ${new Date(u.checkedAt).toLocaleTimeString()}`}
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded-md border px-1.5 py-1 font-mono text-xs sm:px-2 transition hover:bg-slate-50 dark:hover:bg-slate-800 ${
          down
            ? 'border-rose-300 text-rose-700 dark:border-rose-800 dark:text-rose-300'
            : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
        }`}
      >
        <span className={`h-2 w-2 rounded-full ${DOT[worst]} ${down ? 'animate-pulse' : ''}`} />
        {/* Phones: the dot and one number, so the header stays short. */}
        <span className="sm:hidden">{down || degraded || up}</span>
        {down > 0 && <span className="hidden sm:inline">{down} down</span>}
        {degraded > 0 && <span className="hidden sm:inline">{degraded} degraded</span>}
        {!down && !degraded && <span className="hidden sm:inline">{up} up</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="dialog"
            aria-label="Uptime"
            className="fixed inset-x-3 top-14 z-50 rounded-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-10 sm:w-[340px] border border-slate-200 bg-white p-3 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <span className="font-semibold">Uptime</span>
              <span className="truncate text-xs text-slate-500">{u.provider}</span>
            </div>
            <div className="mb-2 grid grid-cols-3 gap-1 text-center font-mono text-xs">
              {(['down', 'degraded', 'up'] as const).map((s) => (
                <div key={s} className="rounded-md bg-slate-50 py-1.5 dark:bg-slate-800">
                  <div className="text-base font-semibold">{count(s)}</div>
                  <div className="text-slate-500">{s}</div>
                </div>
              ))}
            </div>
            {u.incidents.map((i) => (
              <a
                key={i.id}
                href={i.link}
                target="_blank"
                rel="noreferrer"
                className="mb-1 block rounded-md bg-rose-50 px-2 py-1.5 text-xs text-rose-800 hover:underline dark:bg-rose-950 dark:text-rose-300"
              >
                <strong>{i.status === 'acknowledged' ? 'Acknowledged' : 'Open'} incident</strong> ·{' '}
                {i.title}
              </a>
            ))}
            {notUp.length ? (
              <ul className="space-y-1">
                {notUp.map((x) => (
                  <li key={x.ref} className="flex items-center gap-2 text-xs">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[x.status]}`} />
                    <span className="min-w-0 flex-1 truncate">
                      {name(x.objectId)}
                      {env(x.environmentId) ? (
                        <span className="text-slate-500"> · {env(x.environmentId)}</span>
                      ) : null}
                    </span>
                    <span className="text-slate-500">
                      {UPTIME_LABEL[x.status].toLowerCase()} {ago(x.since)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-500">Every watched service is up.</p>
            )}
            <p className="mt-2 text-[11px] text-slate-400">
              {u.services.length} services watched · checked{' '}
              {new Date(u.checkedAt).toLocaleTimeString()}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

const worstRank = (s: UptimeStatus) =>
  ['down', 'degraded', 'maintenance', 'pending', 'paused', 'up'].indexOf(s);
