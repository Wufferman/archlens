import { useMemo, useState, type ReactNode } from 'react';
import { UptimeBadge } from '../components/Uptime';
import {
  computeImpact,
  computeResilience,
  hostEnvironmentId,
  hostSubtree,
  HOST_KINDS,
  impactStatusLabel,
  indexById,
  isExternalObject,
  sortEnvironments,
  type Environment,
  type Host,
  type HostKind,
  type ImpactMode,
  type ImpactResult,
  type ImpactStatus,
  type ImpactTarget,
  type ModelObject,
} from '@archlens/model';
import {
  HeaderBar,
  Logo,
  ThemeToggle,
  ViewTabs,
  HeaderActions,
  HeaderDivider,
  HeaderTitle,
} from '../components/Header';
import { Button, EditOnly, Field, inputClass, Modal } from '../components/ui';
import { AiAssistant } from '../components/AiAssistant';
import { client, mutate, useStore } from '../store';
import {
  DialogActions,
  EmptyState,
  envTone,
  ExternalLink,
  IconButton,
  ObjectChip,
  SectionTitle,
} from './DeliveryPage';

// ---------------------------------------------------------------------------
// host kinds
// ---------------------------------------------------------------------------

export const HOST_KIND_LABEL: Record<HostKind, string> = {
  server: 'Server',
  vm: 'Virtual machine',
  nas: 'NAS',
  cluster: 'Cluster',
  'container-runtime': 'Container runtime',
  'cloud-service': 'Cloud service',
  'web-hosting': 'Web hosting',
  serverless: 'Serverless',
  'database-service': 'Managed database',
  network: 'Network / CDN',
  other: 'Other',
};

const TECHNOLOGIES = [
  'Docker',
  'Docker Compose',
  'Kubernetes',
  'k3s',
  'Podman',
  'IIS',
  'nginx',
  'Apache',
  'systemd',
  'Windows Service',
  'Azure App Service',
  'AWS Lambda',
  'AWS ECS',
  'Cloudflare Workers',
];
const PROVIDERS = [
  'On-premises',
  'QNAP',
  'Hosting provider',
  'Microsoft Azure',
  'Amazon Web Services',
  'Google Cloud',
  'Hetzner',
  'DigitalOcean',
  'OVHcloud',
  'Cloudflare',
  'Vercel',
  'Netlify',
];

const ICON_PATHS: Record<HostKind, ReactNode> = {
  server: (
    <>
      <rect x="3" y="4" width="18" height="7" rx="1.5" />
      <rect x="3" y="13" width="18" height="7" rx="1.5" />
      <path d="M7 7.5h.01M7 16.5h.01" />
    </>
  ),
  vm: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="1.5" />
      <path d="M8 21h8M12 17v4M7 8l3 3-3 3" />
    </>
  ),
  nas: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="1.5" />
      <path d="M9 7h6M9 11h6M9 15h6M9 18.5h.01" />
    </>
  ),
  cluster: (
    <>
      <circle cx="12" cy="5.5" r="2.5" />
      <circle cx="5.5" cy="17.5" r="2.5" />
      <circle cx="18.5" cy="17.5" r="2.5" />
      <path d="M10.7 7.7 6.8 15.3M13.3 7.7l3.9 7.6M8 17.5h8" />
    </>
  ),
  'container-runtime': (
    <>
      <path d="M3 10h18v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z" />
      <path d="M6 7h3v3H6zM10 7h3v3h-3zM10 4h3v3h-3zM14 7h3v3h-3z" />
    </>
  ),
  'cloud-service': <path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 10a4 4 0 0 1 0 8z" />,
  'web-hosting': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  serverless: <path d="M13 3 5 14h6l-1 7 8-11h-6z" />,
  'database-service': (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
    </>
  ),
  network: (
    <>
      <rect x="9" y="3" width="6" height="5" rx="1" />
      <rect x="3" y="16" width="6" height="5" rx="1" />
      <rect x="15" y="16" width="6" height="5" rx="1" />
      <path d="M12 8v4M6 16v-4h12v4" />
    </>
  ),
  other: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M9 12h6" />
    </>
  ),
};

export function HostIcon({ kind, className = '' }: { kind: HostKind; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 shrink-0 ${className}`}
      aria-hidden
    >
      {ICON_PATHS[kind]}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// impact status presentation
// ---------------------------------------------------------------------------

const STATUS_TONE: Record<ImpactStatus, string> = {
  down: 'bg-rose-600 text-white',
  slow: 'bg-orange-500 text-white',
  'loses-dependency': 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200',
  indirect: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  slowed: 'bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200',
  backlog: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200',
  'reduced-capacity': 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
};

function StatusBadge({ status }: { status: ImpactStatus }) {
  return (
    <span
      className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[status]}`}
    >
      {impactStatusLabel(status)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

type Dialog = { kind: 'host'; host: Host | null; parentId?: string | null } | null;

export function InfrastructurePage({ landscapeId }: { landscapeId: string }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [sim, setSim] = useState<{ target: ImpactTarget; mode: ImpactMode } | null>(null);
  const environments = sortEnvironments(snapshot.environments);
  const hostsById = useMemo(() => indexById(snapshot.hosts), [snapshot.hosts]);
  const report = useMemo(() => computeResilience(snapshot), [snapshot]);
  const impact = useMemo(
    () => (sim ? computeImpact(snapshot, sim.target, sim.mode) : null),
    [snapshot, sim],
  );

  // Top-level hosts grouped by the environment they serve (inherited by nested hosts).
  const roots = snapshot.hosts
    .filter((h) => !h.parentId || !hostsById.has(h.parentId))
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  // Production first, then back down the promotion order; empty lanes at the end.
  const isProd = (e: Environment) => /\b(prod|production|live)\b/i.test(e.name);
  const columns: { env: Environment | null; hosts: Host[] }[] = [
    ...[...environments]
      .reverse()
      .sort((a, b) => Number(isProd(b)) - Number(isProd(a)))
      .map((env) => ({
        env,
        hosts: roots.filter((h) => hostEnvironmentId(h, hostsById) === env.id),
      })),
    { env: null, hosts: roots.filter((h) => !hostEnvironmentId(h, hostsById)) },
  ]
    .filter((c) => c.hosts.length || c.env)
    .sort((a, b) => Number(!a.hosts.length) - Number(!b.hosts.length));

  // Highlight what the current simulation hits.
  const hit = new Map<string, ImpactStatus>();
  for (const s of impact?.services ?? []) hit.set(s.object.id, s.status);
  const downHosts = new Set(impact?.hosts.map((h) => h.id));
  // A host outage is about one environment: do not light up the same app in the others.
  const hitEnv = sim?.target.kind === 'host' ? (impact?.environment?.id ?? null) : null;

  const simulate = (target: ImpactTarget, mode: ImpactMode = sim?.mode ?? 'down') =>
    setSim({ target, mode });

  return (
    <>
      <HeaderBar>
        <Logo inLandscape />
        <HeaderDivider />
        <ViewTabs active="infrastructure" />
        <HeaderTitle>{snapshot.landscape.name}</HeaderTitle>
        <HeaderActions>
          <EditOnly>
            <Button
              variant="ghost"
              onClick={() => setAiOpen(true)}
              title="Let an AI agent map where everything runs"
            >
              ✦ AI
            </Button>
          </EditOnly>
          <Button
            variant="ghost"
            onClick={() =>
              simulate(
                report.risks[0]?.target ?? {
                  kind: 'object',
                  id: snapshot.objects.find((o) => o.type === 'app')?.id ?? '',
                },
              )
            }
            disabled={!snapshot.objects.some((o) => o.type !== 'actor')}
          >
            ⚡ What if…
          </Button>
          <EditOnly>
            <Button variant="ghost" onClick={() => setDialog({ kind: 'host', host: null })}>
              + Host
            </Button>
          </EditOnly>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>

      <div className="relative flex min-h-0 flex-1">
        <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--canvas-bg)]">
          <div className="mx-auto max-w-[1400px] space-y-10 p-3 sm:p-6">
            <section aria-label="Hosts">
              <SectionTitle>Infrastructure · where each app and store runs</SectionTitle>
              {snapshot.hosts.length === 0 ? (
                <EmptyState
                  title="No infrastructure yet"
                  text="Add the servers, NAS boxes, clusters, Docker hosts, hosting providers and managed services your apps run on, nested where one runs inside another (Docker on a NAS). Then see what breaks when one of them goes down."
                  action={
                    <EditOnly>
                      <Button
                        variant="primary"
                        onClick={() => setDialog({ kind: 'host', host: null })}
                      >
                        Add the first host
                      </Button>
                    </EditOnly>
                  }
                />
              ) : (
                <div className="flex flex-col items-stretch gap-6 pb-2 md:flex-row md:items-start md:gap-4 md:overflow-x-auto">
                  {columns.map((col) => (
                    <EnvironmentLane
                      key={col.env?.id ?? 'shared'}
                      env={col.env}
                      hosts={col.hosts}
                      render={(h) => (
                        <HostCard
                          key={h.id}
                          host={h}
                          depth={0}
                          hit={hit}
                          hitEnv={hitEnv}
                          downHosts={downHosts}
                          onEdit={(host) => setDialog({ kind: 'host', host })}
                          onAddNested={(parentId) =>
                            setDialog({ kind: 'host', host: null, parentId })
                          }
                          onSimulate={(id) => simulate({ kind: 'host', id })}
                          onSimulateObject={(id) => simulate({ kind: 'object', id })}
                        />
                      )}
                    />
                  ))}
                </div>
              )}
            </section>

            <ResilienceSection
              report={report}
              onSimulate={(t) => simulate(t, 'down')}
              hasHosts={snapshot.hosts.length > 0}
            />
          </div>
        </main>

        {sim && impact && (
          <ImpactPanel sim={sim} impact={impact} onChange={setSim} onClose={() => setSim(null)} />
        )}
      </div>

      {dialog?.kind === 'host' && (
        <HostDialog
          landscapeId={landscapeId}
          host={dialog.host}
          parentId={dialog.parentId ?? null}
          onClose={() => setDialog(null)}
        />
      )}
      {aiOpen && <AiAssistant onClose={() => setAiOpen(false)} initialTask="map_infrastructure" />}
    </>
  );
}

function EnvironmentLane({
  env,
  hosts,
  render,
}: {
  env: Environment | null;
  hosts: Host[];
  render: (h: Host) => ReactNode;
}) {
  const tone = env ? envTone(env.name) : null;
  return (
    <section
      aria-label={env ? `Environment ${env.name}` : 'Shared infrastructure'}
      className="flex w-full shrink-0 flex-col gap-2 md:w-[320px]"
    >
      <div className="flex items-center gap-2 px-1 text-sm font-semibold">
        <span className={`h-2.5 w-2.5 rounded-full ${tone?.dot ?? 'bg-slate-300'}`} />
        {env ? env.name : 'Shared / no environment'}
        <span className="text-xs font-normal text-slate-400">
          {hosts.length} host{hosts.length === 1 ? '' : 's'}
        </span>
      </div>
      {hosts.length ? (
        hosts.map(render)
      ) : (
        <p className="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-400 dark:border-slate-800">
          Nothing placed in {env?.name ?? 'this group'} yet.
        </p>
      )}
    </section>
  );
}

function HostCard({
  host,
  depth,
  hit,
  hitEnv,
  downHosts,
  onEdit,
  onAddNested,
  onSimulate,
  onSimulateObject,
}: {
  host: Host;
  depth: number;
  hit: Map<string, ImpactStatus>;
  hitEnv: string | null;
  downHosts: Set<string>;
  onEdit: (h: Host) => void;
  onAddNested: (parentId: string) => void;
  onSimulate: (hostId: string) => void;
  onSimulateObject: (objectId: string) => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const objects = indexById(snapshot.objects);
  const children = snapshot.hosts
    .filter((h) => h.parentId === host.id)
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const runs = host.objectIds.map((id) => objects.get(id)).filter((o): o is ModelObject => !!o);
  const meta = [host.technology, host.provider, host.location].filter(Boolean);
  const envId = hostEnvironmentId(host, indexById(snapshot.hosts));
  const isDown = downHosts.has(host.id);
  return (
    <article
      data-testid={`host-${host.name}`}
      aria-label={`Host ${host.name}`}
      className={`rounded-xl border bg-white shadow-sm transition dark:bg-slate-900 ${
        isDown
          ? 'border-rose-400 ring-2 ring-rose-300/60 dark:border-rose-700 dark:ring-rose-900'
          : 'border-slate-200 dark:border-slate-800'
      } ${depth > 0 ? 'shadow-none' : ''}`}
    >
      <header className="flex items-start gap-2 px-3 pt-2.5">
        <span
          className={`mt-0.5 rounded-md p-1 ${
            isDown
              ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
          }`}
          title={HOST_KIND_LABEL[host.kind]}
        >
          <HostIcon kind={host.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-sm font-semibold">{host.name}</h3>
            {isDown && (
              <span className="rounded bg-rose-600 px-1.5 text-[10px] font-semibold uppercase text-white">
                down
              </span>
            )}
          </div>
          <div className="truncate text-xs text-slate-500">
            {HOST_KIND_LABEL[host.kind]}
            {meta.length ? ` · ${meta.join(' · ')}` : ''}
          </div>
          {host.url && <ExternalLink url={host.url} />}
        </div>
        <IconButton label={`What if ${host.name} goes down?`} onClick={() => onSimulate(host.id)}>
          ⚡
        </IconButton>
        <IconButton edit label={`Edit ${host.name}`} onClick={() => onEdit(host)}>
          ✎
        </IconButton>
      </header>
      {host.description && (
        <p className="px-3 pt-1 text-xs text-slate-500 dark:text-slate-400">{host.description}</p>
      )}
      <div className="space-y-2 p-3 pt-2">
        {runs.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={`Runs on ${host.name}`}>
            {runs.map((o) => {
              const status = !hitEnv || envId === hitEnv ? hit.get(o.id) : undefined;
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    title={`What if ${o.name} goes down?`}
                    onClick={() => onSimulateObject(o.id)}
                    className={`flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs transition ${
                      status
                        ? `${STATUS_TONE[status]} border-transparent`
                        : 'border-slate-200 hover:border-brand-300 hover:bg-brand-50 dark:border-slate-700 dark:hover:border-brand-700 dark:hover:bg-brand-950'
                    }`}
                  >
                    <UptimeBadge objectId={o.id} environmentId={envId ?? undefined} dot />
                    <ObjectChip object={o} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {children.map((c) => (
          <div key={c.id} className="border-l-2 border-slate-200 pl-2 dark:border-slate-700">
            <HostCard
              host={c}
              depth={depth + 1}
              hit={hit}
              hitEnv={hitEnv}
              downHosts={downHosts}
              onEdit={onEdit}
              onAddNested={onAddNested}
              onSimulate={onSimulate}
              onSimulateObject={onSimulateObject}
            />
          </div>
        ))}
        {!runs.length && !children.length && (
          <p className="text-xs text-slate-400">Nothing runs here yet.</p>
        )}
        {depth < 4 && (
          <button
            type="button"
            className="text-xs text-slate-400 hover:text-brand-600"
            onClick={() => onAddNested(host.id)}
          >
            + nested host
          </button>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// resilience report
// ---------------------------------------------------------------------------

function ResilienceSection({
  report,
  onSimulate,
  hasHosts,
}: {
  report: ReturnType<typeof computeResilience>;
  onSimulate: (t: ImpactTarget) => void;
  hasHosts: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const spofs = report.risks.filter((r) => r.singlePointOfFailure);
  const shown = showAll ? report.risks : spofs.slice(0, 8);
  return (
    <section aria-label="Resilience">
      <SectionTitle
        action={
          report.risks.length > shown.length || showAll ? (
            <Button variant="ghost" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Single points of failure only' : `Show all ${report.risks.length}`}
            </Button>
          ) : undefined
        }
      >
        Resilience · single points of failure, worst first
      </SectionTitle>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <ol className="space-y-1.5" aria-label="Risks">
          {shown.length === 0 && (
            <p className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500 dark:border-slate-800">
              No single point of failure found: nothing on its own breaks a flow or takes down other
              services.
            </p>
          )}
          {shown.map((r, i) => (
            <li key={`${r.target.kind}:${r.target.id}`}>
              <button
                type="button"
                data-testid={`risk-${r.target.name}`}
                onClick={() => onSimulate(r.target)}
                className="flex w-full items-start gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm shadow-sm transition hover:border-brand-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-brand-700"
              >
                <span className="mt-0.5 w-5 text-right font-mono text-xs text-slate-400">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold">{r.target.name}</span>
                    <span className="text-xs text-slate-400">{r.label}</span>
                    {r.environment && (
                      <span
                        className={`rounded px-1.5 text-[11px] ${envTone(r.environment.name).soft}`}
                      >
                        {r.environment.name}
                      </span>
                    )}
                    {r.singlePointOfFailure && (
                      <span className="rounded bg-rose-100 px-1.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                        single point of failure
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-500">
                    {r.reasons.join(' · ') || r.impact.summary}
                  </span>
                </span>
                <span className="self-center text-xs text-brand-600 dark:text-brand-400">
                  simulate ›
                </span>
              </button>
            </li>
          ))}
        </ol>
        <div className="space-y-4 text-sm">
          <Callout
            title="No failover"
            hint="Runs on a single host in that environment."
            empty={hasHosts ? 'Everything placed has a second host.' : 'Add hosts to see this.'}
            items={report.singleHosted.map((x) => (
              <span key={`${x.object.id}:${x.host.id}`}>
                <b>{x.object.name}</b>
                {x.environment ? ` in ${x.environment.name}` : ''}: only on {x.host.name}
              </span>
            ))}
          />
          <Callout
            title="Not placed anywhere"
            hint="Apps and stores with no host: where do they run?"
            empty="Every app and store is placed on a host."
            items={report.unplaced.map((o) => (
              <span key={o.id}>{o.name}</span>
            ))}
          />
          <Callout
            title="Nothing depends on these"
            hint="Not used by anything and in no flow. Unused, or missing connections?"
            empty="Every service is used."
            items={report.isolated.map((o) => (
              <span key={o.id}>{o.name}</span>
            ))}
          />
        </div>
      </div>
    </section>
  );
}

function Callout({
  title,
  hint,
  items,
  empty,
}: {
  title: string;
  hint: string;
  items: ReactNode[];
  empty: string;
}) {
  return (
    <div
      className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
      aria-label={title}
      role="group"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title}
        <span className="rounded-full bg-slate-100 px-1.5 text-[10px] dark:bg-slate-800">
          {items.length}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-slate-400">{hint}</p>
      {items.length ? (
        <ul className="mt-2 space-y-0.5 text-xs">
          {items.slice(0, 12).map((it, i) => (
            <li key={i}>{it}</li>
          ))}
          {items.length > 12 && <li className="text-slate-400">and {items.length - 12} more</li>}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">{empty}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// what-if panel
// ---------------------------------------------------------------------------

function ImpactPanel({
  sim,
  impact,
  onChange,
  onClose,
}: {
  sim: { target: ImpactTarget; mode: ImpactMode };
  impact: ImpactResult;
  onChange: (s: { target: ImpactTarget; mode: ImpactMode }) => void;
  onClose: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const index = indexById(snapshot.objects);
  const services = snapshot.objects
    .filter((o) => o.type === 'app' || o.type === 'store' || o.type === 'system')
    .sort((a, b) => a.name.localeCompare(b.name));
  const value = `${sim.target.kind}:${sim.target.id}`;
  const failed = impact.services.filter((s) => s.depth === 0);
  const dependents = impact.services.filter((s) => s.depth > 0);
  return (
    <aside
      aria-label="What if"
      className="absolute inset-0 z-30 flex w-full flex-col md:static md:w-[400px] md:max-w-[90vw] md:shrink-0 border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">⚡ What if…</h2>
        <span className="flex-1" />
        <button
          type="button"
          aria-label="Close what-if"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="space-y-3 border-b border-slate-100 p-4 dark:border-slate-800">
        <select
          aria-label="Failing service or host"
          className={inputClass}
          value={value}
          onChange={(e) => {
            const [kind, id] = e.target.value.split(':') as ['object' | 'host', string];
            onChange({ ...sim, target: { kind, id } });
          }}
        >
          {snapshot.hosts.length > 0 && (
            <optgroup label="Infrastructure">
              {[...snapshot.hosts]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((h) => (
                  <option key={h.id} value={`host:${h.id}`}>
                    {h.name}
                  </option>
                ))}
            </optgroup>
          )}
          <optgroup label="Services">
            {services.map((o) => (
              <option key={o.id} value={`object:${o.id}`}>
                {o.name}
                {o.parentId ? ` (${index.get(o.parentId)?.name})` : ''}
              </option>
            ))}
          </optgroup>
        </select>
        <div className="flex rounded-lg bg-slate-100 p-0.5 text-sm dark:bg-slate-800" role="group">
          {(
            [
              ['down', 'goes down'],
              ['slow', 'slows down'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={sim.mode === mode}
              onClick={() => onChange({ ...sim, mode })}
              className={`flex-1 rounded-md px-2 py-1 font-medium ${
                sim.mode === mode
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p
          className="rounded-lg bg-slate-50 p-2.5 text-sm font-medium dark:bg-slate-800"
          data-testid="impact-summary"
        >
          {impact.summary}
        </p>
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat
            value={dependents.length}
            label={dependents.length === 1 ? 'service affected' : 'services affected'}
          />
          <Stat
            value={impact.flows.filter((f) => f.status === 'broken').length}
            label="flows broken"
            danger
          />
          <Stat value={impact.actors.length} label="user groups" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
        {impact.hosts.length > 1 && (
          <PanelBlock title="Hosts going down">
            {impact.hosts.map((h) => (
              <li key={h.id} className="flex items-center gap-1.5">
                <HostIcon kind={h.kind} className="text-slate-400" />
                {h.name}
              </li>
            ))}
          </PanelBlock>
        )}
        <PanelBlock title={sim.target.kind === 'host' ? 'Running there' : 'Failing'}>
          {failed.length === 0 && <li className="text-slate-400">Nothing runs there.</li>}
          {failed.map((s) => (
            <li key={s.object.id} className="flex items-center gap-2">
              <ObjectChip object={s.object} external={isExternalObject(s.object, index)} />
              <span className="flex-1" />
              <StatusBadge status={s.status} />
            </li>
          ))}
        </PanelBlock>
        <PanelBlock title="Depends on it">
          {dependents.length === 0 && <li className="text-slate-400">Nothing else is affected.</li>}
          {dependents.map((s) => (
            <li key={s.object.id}>
              <div className="flex items-center gap-2">
                <ObjectChip object={s.object} external={isExternalObject(s.object, index)} />
                <span className="flex-1" />
                <StatusBadge status={s.status} />
              </div>
              <div className="ml-6 truncate text-[11px] text-slate-400" title={s.path.join(' → ')}>
                {s.path.join(' → ')}
              </div>
            </li>
          ))}
        </PanelBlock>
        <PanelBlock title="Flows">
          {impact.flows.length === 0 && <li className="text-slate-400">No flow is affected.</li>}
          {impact.flows.map((f) => (
            <li key={f.flow.id} className="flex items-center gap-2">
              <span className="truncate">{f.flow.name}</span>
              <span className="flex-1" />
              <span className="text-[11px] text-slate-400">
                step{f.steps.length > 1 ? 's' : ''} {f.steps.join(', ')}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  f.status === 'broken'
                    ? 'bg-rose-600 text-white'
                    : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'
                }`}
              >
                {f.status}
              </span>
            </li>
          ))}
        </PanelBlock>
        {impact.actors.length > 0 && (
          <PanelBlock title="People affected">
            {impact.actors.map((a) => (
              <li key={a.id}>
                <ObjectChip object={a} />
              </li>
            ))}
          </PanelBlock>
        )}
        <p className="text-[11px] leading-relaxed text-slate-400">
          A connection from A to B means A depends on B. Components count as their app. Asynchronous
          links (queues, events, email) absorb slowness. A service that also runs on another host of
          the same environment only loses capacity.
        </p>
      </div>
    </aside>
  );
}

function Stat({ value, label, danger }: { value: number; label: string; danger?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-100 p-2 dark:border-slate-800">
      <div
        className={`text-xl font-semibold ${danger && value ? 'text-rose-600 dark:text-rose-400' : ''}`}
      >
        {value}
      </div>
      <div className="text-[11px] text-slate-500">{label}</div>
    </div>
  );
}

function PanelBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        {title}
      </h3>
      <ul className="space-y-1.5">{children}</ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// host dialog
// ---------------------------------------------------------------------------

function HostDialog({
  landscapeId,
  host,
  parentId: initialParent,
  onClose,
}: {
  landscapeId: string;
  host: Host | null;
  parentId: string | null;
  onClose: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const environments = sortEnvironments(snapshot.environments);
  const index = indexById(snapshot.objects);
  const [name, setName] = useState(host?.name ?? '');
  const [kind, setKind] = useState<HostKind>(
    host?.kind ?? (initialParent ? 'container-runtime' : 'server'),
  );
  const [technology, setTechnology] = useState(host?.technology ?? '');
  const [provider, setProvider] = useState(host?.provider ?? '');
  const [location, setLocation] = useState(host?.location ?? '');
  const [url, setUrl] = useState(host?.url ?? '');
  const [description, setDescription] = useState(host?.description ?? '');
  const [parentId, setParentId] = useState<string | null>(host?.parentId ?? initialParent);
  const [environmentId, setEnvironmentId] = useState<string | null>(host?.environmentId ?? null);
  const [objectIds, setObjectIds] = useState<string[]>(host?.objectIds ?? []);

  // A host cannot be nested in itself or in one of its own nested hosts.
  const excluded = new Set(host ? hostSubtree(host.id, snapshot.hosts).map((h) => h.id) : []);
  const parents = snapshot.hosts.filter((h) => !excluded.has(h.id));
  const inherited = parentId
    ? hostEnvironmentId(
        { ...(host ?? ({} as Host)), parentId, environmentId: null } as Host,
        indexById(snapshot.hosts),
      )
    : null;
  const candidates = snapshot.objects
    .filter((o) => (o.type === 'app' || o.type === 'store') && !isExternalObject(o, index))
    .sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map<string, ModelObject[]>();
  for (const o of candidates) {
    const system = o.parentId ? (index.get(o.parentId)?.name ?? '') : '';
    groups.set(system, [...(groups.get(system) ?? []), o]);
  }

  const save = async () => {
    const input = {
      name: name.trim(),
      kind,
      technology: technology.trim(),
      provider: provider.trim(),
      location: location.trim(),
      url: url.trim(),
      description,
      parentId,
      environmentId,
      objectIds,
    };
    const r = host
      ? await mutate(() => client().hosts.update(host.id, input))
      : await mutate(() => client().hosts.create(landscapeId, input));
    if (r) onClose();
  };

  return (
    <Modal title={host ? `Edit ${host.name}` : 'New host'} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <input
              autoFocus
              aria-label="Host name"
              className={inputClass}
              value={name}
              placeholder="Office NAS"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Kind">
            <select
              aria-label="Host kind"
              className={inputClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as HostKind)}
            >
              {HOST_KINDS.map((k) => (
                <option key={k} value={k}>
                  {HOST_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Runs things with">
            <input
              aria-label="Technology"
              className={inputClass}
              list="archlens-host-tech"
              value={technology}
              placeholder="Docker Compose, Kubernetes, IIS…"
              onChange={(e) => setTechnology(e.target.value)}
            />
            <datalist id="archlens-host-tech">
              {TECHNOLOGIES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </Field>
          <Field label="Provider">
            <input
              aria-label="Provider"
              className={inputClass}
              list="archlens-host-providers"
              value={provider}
              placeholder="Hosting provider, Azure, on-premises…"
              onChange={(e) => setProvider(e.target.value)}
            />
            <datalist id="archlens-host-providers">
              {PROVIDERS.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Field>
          <Field label="Location">
            <input
              aria-label="Location"
              className={inputClass}
              value={location}
              placeholder="Office rack, West Europe…"
              onChange={(e) => setLocation(e.target.value)}
            />
          </Field>
          <Field label="URL (console or endpoint)">
            <input
              aria-label="Host URL"
              className={inputClass}
              value={url}
              placeholder="https://nas.local:5001"
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
          <Field label="Runs inside">
            <select
              aria-label="Parent host"
              className={inputClass}
              value={parentId ?? ''}
              onChange={(e) => setParentId(e.target.value || null)}
            >
              <option value="">— nothing (top level) —</option>
              {parents.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Environment">
            <select
              aria-label="Environment"
              className={inputClass}
              value={environmentId ?? ''}
              onChange={(e) => setEnvironmentId(e.target.value || null)}
            >
              <option value="">
                {inherited
                  ? `Same as parent (${environments.find((e) => e.id === inherited)?.name})`
                  : '— shared / none —'}
              </option>
              {environments.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Description">
          <input
            className={inputClass}
            value={description}
            placeholder="Hardware, sizing, who manages it"
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <Field label="Runs (apps and stores deployed directly on this host)">
          <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
            {candidates.length === 0 && (
              <p className="text-xs text-slate-400">Add apps and stores to your model first.</p>
            )}
            {[...groups.entries()].map(([system, objs]) => (
              <div key={system}>
                {system && (
                  <div className="text-[10px] font-semibold uppercase text-slate-400">{system}</div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {objs.map((o) => {
                    const on = objectIds.includes(o.id);
                    return (
                      <label
                        key={o.id}
                        className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-sm ${
                          on
                            ? 'border-brand-300 bg-brand-50 dark:border-brand-700 dark:bg-brand-950'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="accent-[var(--brand)]"
                          checked={on}
                          onChange={() =>
                            setObjectIds((ids) =>
                              on ? ids.filter((x) => x !== o.id) : [...ids, o.id],
                            )
                          }
                        />
                        <ObjectChip object={o} />
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </Field>
        <DialogActions
          onClose={onClose}
          canSave={!!name.trim()}
          saveLabel={host ? 'Save' : 'Add host'}
          onDelete={
            host
              ? async () => {
                  const nested = hostSubtree(host.id, snapshot.hosts).length - 1;
                  if (
                    !window.confirm(
                      `Delete ${host.name}${nested ? ` and ${nested} nested host(s)` : ''}? The apps stay in the model.`,
                    )
                  )
                    return;
                  if (await mutate(() => client().hosts.delete(host.id))) onClose();
                }
              : undefined
          }
        />
      </form>
    </Modal>
  );
}
