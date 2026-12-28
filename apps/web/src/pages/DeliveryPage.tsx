import { useMemo, useState, type ReactNode } from 'react';
import {
  computeDeliveryView,
  indexById,
  isExternalObject,
  repositoryLabel,
  sortEnvironments,
  type DeliveryDependency,
  type DeliveryEnvironment,
  type DeliveryPipeline,
  type Deployment,
  type Environment,
  type ModelObject,
  type Pipeline,
  type PipelineStageInput,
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
import { client, mutate, useCan, useStore } from '../store';
import { colorFor, TypeIcon } from '../lib/c4';
import { AiAssistant } from '../components/AiAssistant';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const PROVIDERS = [
  'GitHub Actions',
  'GitLab CI',
  'Azure DevOps',
  'Bitbucket Pipelines',
  'Jenkins',
  'CircleCI',
  'TeamCity',
  'Terraform Cloud',
  'AWS CodePipeline',
  'Google Cloud Build',
];

/** Systems that only deploy (continuous delivery), often next to a separate CI system. */
const CD_PROVIDERS = [
  'Argo CD',
  'Flux',
  'Octopus Deploy',
  'Spinnaker',
  'Harness',
  'Azure DevOps Releases',
  'AWS CodeDeploy',
  'Google Cloud Deploy',
  'Jenkins',
  'GitHub Actions',
  'GitLab CI',
];

/** Colour hint from the environment name: production red, staging amber, dev blue. */
export function envTone(name: string): { dot: string; strip: string; soft: string } {
  if (/prod|live/i.test(name))
    return {
      dot: 'bg-rose-500',
      strip: 'bg-rose-500',
      soft: 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300',
    };
  if (/stag|uat|pre|qa|test|accept/i.test(name))
    return {
      dot: 'bg-amber-500',
      strip: 'bg-amber-500',
      soft: 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
    };
  if (/dev|local|sandbox|preview/i.test(name))
    return {
      dot: 'bg-sky-500',
      strip: 'bg-sky-500',
      soft: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300',
    };
  return {
    dot: 'bg-slate-400',
    strip: 'bg-slate-400',
    soft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  };
}

export function ExternalLink({ url, children }: { url: string; children?: ReactNode }) {
  const safe = /^https?:\/\//i.test(url);
  if (!safe) return <span className="truncate font-mono text-[11px]">{children ?? url}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="truncate font-mono text-[11px] text-brand-600 hover:underline dark:text-brand-400"
      onClick={(e) => e.stopPropagation()}
    >
      {children ?? url.replace(/^https?:\/\//, '')}
    </a>
  );
}

export function ObjectChip({ object, external }: { object: ModelObject; external?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <TypeIcon type={object.type} color={colorFor(object.type, external)} />
      <span className="truncate">{object.name}</span>
    </span>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">{children}</h2>
      <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
      {action}
    </div>
  );
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

type Dialog =
  | { kind: 'environment'; environment: Environment | null }
  | { kind: 'pipeline'; pipeline: Pipeline | null }
  | {
      kind: 'deployment';
      environment: Environment;
      object: ModelObject | null;
      deployment: Deployment | null;
      dependency?: boolean;
    }
  | null;

export function DeliveryPage({ landscapeId }: { landscapeId: string }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const view = useMemo(() => computeDeliveryView(snapshot), [snapshot]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const L = landscapeId;
  const envs = view.environments;

  const moveEnv = async (index: number, delta: -1 | 1) => {
    const ordered = envs.map((e) => e.environment);
    const target = index + delta;
    if (target < 0 || target >= ordered.length) return;
    [ordered[index], ordered[target]] = [ordered[target]!, ordered[index]!];
    for (const [i, e] of ordered.entries()) {
      if (e.position !== i) await mutate(() => client().environments.update(e.id, { position: i }));
    }
  };

  const quickStart = async () => {
    for (const name of ['Development', 'Staging', 'Production'])
      await mutate(() => client().environments.create(L, { name }));
  };

  return (
    <>
      <HeaderBar>
        <Logo inLandscape />
        <HeaderDivider />
        <ViewTabs active="delivery" />
        <HeaderTitle>{snapshot.landscape.name}</HeaderTitle>
        <HeaderActions>
          <EditOnly>
            <Button
              variant="ghost"
              onClick={() => setAiOpen(true)}
              title="Let an AI agent map your CI/CD and environments"
            >
              ✦ AI
            </Button>
          </EditOnly>
          <EditOnly>
            <Button
              variant="ghost"
              onClick={() => setDialog({ kind: 'environment', environment: null })}
            >
              + Environment
            </Button>
          </EditOnly>
          <EditOnly>
            <Button variant="ghost" onClick={() => setDialog({ kind: 'pipeline', pipeline: null })}>
              + Pipeline
            </Button>
          </EditOnly>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>

      <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--canvas-bg)]">
        <div className="mx-auto max-w-[1400px] space-y-10 p-3 sm:p-6">
          <section aria-label="Environments">
            <SectionTitle>Environments · what runs where, and what it talks to</SectionTitle>
            {envs.length === 0 ? (
              <EmptyState
                title="No environments yet"
                text="Add the places your software runs (for example Development, Staging and Production). Pipelines deploy to them; connections in the model show what each one talks to."
                action={
                  <EditOnly>
                    <Button variant="primary" onClick={quickStart}>
                      Add Development, Staging and Production
                    </Button>
                  </EditOnly>
                }
              />
            ) : (
              <div className="flex items-stretch gap-2 overflow-x-auto pb-2">
                {envs.map((e, i) => (
                  <div key={e.environment.id} className="flex items-stretch gap-2">
                    {i > 0 && (
                      <div
                        className="flex w-4 shrink-0 items-center justify-center text-lg text-slate-300 dark:text-slate-600"
                        aria-hidden
                      >
                        ›
                      </div>
                    )}
                    <EnvironmentColumn
                      env={e}
                      first={i === 0}
                      last={i === envs.length - 1}
                      onMove={(d) => moveEnv(i, d)}
                      onEdit={() => setDialog({ kind: 'environment', environment: e.environment })}
                      onDetails={(object, deployment, dependency) =>
                        setDialog({
                          kind: 'deployment',
                          environment: e.environment,
                          object,
                          deployment,
                          dependency,
                        })
                      }
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section aria-label="Code and pipelines">
            <SectionTitle
              action={
                <EditOnly>
                  <Button
                    variant="ghost"
                    className="!py-0.5 text-xs"
                    onClick={() => setDialog({ kind: 'pipeline', pipeline: null })}
                  >
                    + Pipeline
                  </Button>
                </EditOnly>
              }
            >
              Code &amp; pipelines · where code lives and how it ships
            </SectionTitle>
            {view.undeployed.length > 0 && (
              <div
                className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white/60 px-3 py-2 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300"
                data-testid="undeployed"
              >
                <span className="font-medium">Not deployed anywhere yet:</span>
                {view.undeployed.map((o) => (
                  <span
                    key={o.id}
                    className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800"
                  >
                    <ObjectChip object={o} />
                  </span>
                ))}
                <span className="text-xs text-slate-400">
                  Add them to a pipeline, or record a deployment in an environment.
                </span>
              </div>
            )}
            {view.repositories.length === 0 ? (
              <EmptyState
                title="No pipelines yet"
                text="A pipeline names the repository the code lives in, the apps it builds, and its stages. Stages that deploy point at an environment."
                action={
                  <EditOnly>
                    <Button
                      variant="primary"
                      onClick={() => setDialog({ kind: 'pipeline', pipeline: null })}
                    >
                      Add a pipeline
                    </Button>
                  </EditOnly>
                }
              />
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {view.repositories.map((r) => (
                  <RepositoryCard
                    key={r.repository || '(none)'}
                    repository={r.repository}
                    pipelines={r.pipelines}
                    onEdit={(p) => setDialog({ kind: 'pipeline', pipeline: p })}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </main>

      {aiOpen && <AiAssistant onClose={() => setAiOpen(false)} initialTask="update_delivery" />}
      {dialog?.kind === 'environment' && (
        <EnvironmentDialog
          landscapeId={L}
          environment={dialog.environment}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'pipeline' && (
        <PipelineDialog
          landscapeId={L}
          pipeline={dialog.pipeline}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'deployment' && (
        <DeploymentDialog
          landscapeId={L}
          environment={dialog.environment}
          object={dialog.object}
          deployment={dialog.deployment}
          dependency={dialog.dependency ?? false}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

export function EmptyState({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white/60 p-8 text-center dark:border-slate-700 dark:bg-slate-900/40">
      <div className="font-semibold">{title}</div>
      <p className="mx-auto mt-1 max-w-lg text-sm text-slate-500">{text}</p>
      <div className="mt-4">{action}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// environment column
// ---------------------------------------------------------------------------

function EnvironmentColumn({
  env,
  first,
  last,
  onMove,
  onEdit,
  onDetails,
}: {
  env: DeliveryEnvironment;
  first: boolean;
  last: boolean;
  onMove: (delta: -1 | 1) => void;
  onEdit: () => void;
  onDetails: (object: ModelObject | null, d: Deployment | null, dependency?: boolean) => void;
}) {
  const { environment, deployed, dependencies, users } = env;
  const tone = envTone(environment.name);
  const external = dependencies.filter((d) => d.external);
  const internal = dependencies.filter((d) => !d.external);
  return (
    <article
      className="flex w-80 shrink-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
      data-testid={`env-${environment.name}`}
    >
      <div className={`h-1 ${tone.strip}`} />
      <header className="group flex items-start gap-2 px-4 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
            <span className={`h-2 w-2 rounded-full ${tone.dot}`} />
            {environment.name}
          </h3>
          {environment.description && (
            <p className="mt-0.5 text-xs text-slate-500">{environment.description}</p>
          )}
        </div>
        <div className="flex gap-0.5 opacity-60 transition group-hover:opacity-100">
          <IconButton edit label="Move left" disabled={first} onClick={() => onMove(-1)}>
            ‹
          </IconButton>
          <IconButton edit label="Move right" disabled={last} onClick={() => onMove(1)}>
            ›
          </IconButton>
          <IconButton edit label={`Edit ${environment.name}`} onClick={onEdit}>
            ✎
          </IconButton>
        </div>
      </header>

      <div className="flex-1 space-y-4 px-4 pb-4">
        <Block title="Runs" count={deployed.length}>
          {deployed.length === 0 && (
            <Empty>Nothing deployed. Point a pipeline stage at this environment.</Empty>
          )}
          {deployed.map((d) => (
            <Row
              key={d.object.id}
              onClick={() => onDetails(d.object, d.deployment)}
              testId={`runs-${d.object.name}`}
            >
              <div className="flex items-center gap-2">
                <ObjectChip object={d.object} />
                {d.deployment?.version && (
                  <span className="rounded bg-slate-100 px-1 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {d.deployment.version}
                  </span>
                )}
                <span className="ml-auto truncate text-[10px] text-slate-400">
                  {d.pipelines.map((p) => p.name).join(', ') || 'manual'}
                </span>
              </div>
              {d.deployment?.url && <ExternalLink url={d.deployment.url} />}
            </Row>
          ))}
          <button
            type="button"
            className="mt-1 text-xs text-slate-400 hover:text-brand-600"
            onClick={() => onDetails(null, null)}
          >
            + Record something else running here
          </button>
        </Block>

        <Block title="Talks to" count={dependencies.length}>
          {dependencies.length === 0 && (
            <Empty>No connections leave this environment in the model.</Empty>
          )}
          {[...internal, ...external].map((dep) => (
            <DependencyRow
              key={dep.object.id}
              dep={dep}
              onClick={() => onDetails(dep.object, dep.deployment, true)}
            />
          ))}
        </Block>

        {users.length > 0 && (
          <Block title="Used by" count={users.length}>
            <div className="flex flex-wrap gap-1.5">
              {users.map((u) => (
                <span
                  key={u.id}
                  className="rounded-md bg-slate-50 px-1.5 py-0.5 text-xs dark:bg-slate-800"
                >
                  <ObjectChip object={u} />
                </span>
              ))}
            </div>
          </Block>
        )}
      </div>
    </article>
  );
}

function DependencyRow({ dep, onClick }: { dep: DeliveryDependency; onClick: () => void }) {
  const missing = !dep.external && dep.deployedIn.length === 0;
  const elsewhere = !dep.external && dep.deployedIn.length > 0;
  return (
    <Row onClick={onClick} testId={`talks-${dep.object.name}`}>
      <div className="flex items-center gap-2">
        <ObjectChip object={dep.object} external={dep.external} />
        {dep.external && (
          <span className="rounded bg-slate-100 px-1 text-[10px] uppercase text-slate-500 dark:bg-slate-800">
            external
          </span>
        )}
        <span
          className="ml-auto truncate text-[10px] text-slate-400"
          title={dep.connections
            .map((c) => [c.description, c.technology].filter(Boolean).join(' · '))
            .join('\n')}
        >
          {[...new Set(dep.connections.map((c) => c.technology).filter(Boolean))].join(', ')}
        </span>
      </div>
      {dep.deployment?.url ? (
        <ExternalLink url={dep.deployment.url} />
      ) : dep.external ? (
        <span className="text-[11px] italic text-slate-400">Which instance? Click to set</span>
      ) : null}
      {elsewhere && (
        <span className="text-[11px] text-amber-600 dark:text-amber-400">
          Runs in {dep.deployedIn.map((e) => e.name).join(', ')} only
        </span>
      )}
      {missing && (
        <span className="text-[11px] text-amber-600 dark:text-amber-400">
          Not deployed in any environment
        </span>
      )}
    </Row>
  );
}

export function Block({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        {title}
        <span className="rounded-full bg-slate-100 px-1.5 text-[10px] text-slate-500 dark:bg-slate-800">
          {count}
        </span>
      </div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

export function Row({
  children,
  onClick,
  testId,
}: {
  children: ReactNode;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      onClick={onClick}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onClick()}
      className="flex cursor-pointer flex-col gap-0.5 rounded-lg border border-slate-100 px-2.5 py-1.5 text-sm transition hover:border-brand-200 hover:bg-brand-50/50 dark:border-slate-800 dark:hover:border-brand-800 dark:hover:bg-brand-950/30"
    >
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-xs text-slate-400">{children}</p>;
}

export function IconButton({
  label,
  children,
  onClick,
  disabled,
  edit,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** Changes something: hidden from people who can only view. */
  edit?: boolean;
}) {
  const canEdit = useCan('edit');
  if (edit && !canEdit) return null;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded px-1.5 py-0.5 text-sm text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// repositories and pipelines
// ---------------------------------------------------------------------------

function RepositoryCard({
  repository,
  pipelines,
  onEdit,
}: {
  repository: string;
  pipelines: DeliveryPipeline[];
  onEdit: (p: Pipeline) => void;
}) {
  const label = repository ? repositoryLabel(repository) : 'No repository set';
  return (
    <article
      className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
      data-testid={`repo-${label}`}
    >
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
        <RepoIcon />
        {repository && /^https?:\/\//.test(repository) ? (
          <a
            href={repository}
            target="_blank"
            rel="noreferrer"
            className="truncate font-mono text-sm font-medium text-slate-800 hover:text-brand-600 dark:text-slate-100"
          >
            {label}
          </a>
        ) : (
          <span className="truncate font-mono text-sm font-medium text-slate-800 dark:text-slate-100">
            {label}
          </span>
        )}
      </header>
      <div className="divide-y divide-slate-100 dark:divide-slate-800">
        {pipelines.map((p) => (
          <PipelineRow key={p.pipeline.id} p={p} onEdit={() => onEdit(p.pipeline)} />
        ))}
      </div>
    </article>
  );
}

function PipelineRow({ p, onEdit }: { p: DeliveryPipeline; onEdit: () => void }) {
  const { pipeline } = p;
  return (
    <div className="group px-4 py-3" data-testid={`pipeline-${pipeline.name}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="font-semibold text-slate-900 dark:text-white">{pipeline.name}</span>
            {pipeline.deployProvider ? (
              <>
                <SystemTag kind="CI" name={pipeline.provider || 'not set'} />
                <SystemTag kind="CD" name={pipeline.deployProvider} />
                {pipeline.branch && (
                  <span className="text-xs text-slate-400">on {pipeline.branch}</span>
                )}
              </>
            ) : (
              (pipeline.provider || pipeline.branch) && (
                <span className="text-xs text-slate-400">
                  {[pipeline.provider, pipeline.branch && `on ${pipeline.branch}`]
                    .filter(Boolean)
                    .join(' ')}
                </span>
              )
            )}
          </div>
          {pipeline.description && <p className="text-xs text-slate-500">{pipeline.description}</p>}
        </div>
        <IconButton edit label={`Edit ${pipeline.name}`} onClick={onEdit}>
          ✎
        </IconButton>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-slate-400">Ships</span>
        {p.objects.length === 0 && <span className="italic text-slate-400">nothing yet</span>}
        {p.objects.map((o) => (
          <span key={o.id} className="rounded-md bg-slate-50 px-1.5 py-0.5 dark:bg-slate-800">
            <ObjectChip object={o} />
          </span>
        ))}
      </div>
      {p.stages.length > 0 && (
        <ol className="mt-2.5 flex flex-wrap items-center gap-1" aria-label="Stages">
          {p.stages.map(({ stage, environment }, i) => {
            const tone = environment ? envTone(environment.name) : null;
            // With a separate CD system, deploy stages run there and the others in CI.
            const split = !!pipeline.deployProvider;
            const system = split && environment ? 'CD' : 'CI';
            const prev = p.stages[i - 1];
            const switched = split && (i === 0 || (prev?.environment ? 'CD' : 'CI') !== system);
            return (
              <li key={stage.id} className="flex items-center gap-1">
                {i > 0 && <span className="text-slate-300 dark:text-slate-600">→</span>}
                {switched && (
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wide text-slate-400"
                    title={system === 'CD' ? pipeline.deployProvider : pipeline.provider}
                  >
                    {system}
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
                    tone
                      ? tone.soft
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                  title={
                    environment
                      ? `Deploys to ${environment.name}${
                          pipeline.deployProvider ? ` with ${pipeline.deployProvider}` : ''
                        }${stage.manual ? ' (manual approval)' : ''}`
                      : stage.manual
                        ? 'Manual step'
                        : undefined
                  }
                >
                  {tone && <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} />}
                  {stage.name}
                  {stage.manual && <span aria-label="manual">✋</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function SystemTag({ kind, name }: { kind: 'CI' | 'CD'; name: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 text-xs text-slate-500 dark:border-slate-700"
      data-testid={`system-${kind}`}
      title={kind === 'CI' ? 'Builds and tests' : 'Deploys to environments'}
    >
      <b className="text-[10px] font-semibold text-slate-400">{kind}</b>
      {name}
    </span>
  );
}

function RepoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
      <path
        d="M5 4.5A2.5 2.5 0 0 1 7.5 2H19v16H7.5A2.5 2.5 0 0 0 5 20.5v-16Z"
        stroke="currentColor"
        strokeWidth="1.8"
        className="text-slate-400"
      />
      <path
        d="M5 20.5A2.5 2.5 0 0 0 7.5 23H19v-5"
        stroke="currentColor"
        strokeWidth="1.8"
        className="text-slate-400"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// dialogs
// ---------------------------------------------------------------------------

export function DialogActions({
  onDelete,
  deleteLabel = 'Delete',
  onClose,
  saveLabel = 'Save',
  canSave = true,
}: {
  onDelete?: () => void;
  deleteLabel?: string;
  onClose: () => void;
  saveLabel?: string;
  canSave?: boolean;
}) {
  return (
    <div className="mt-5 flex items-center gap-2">
      {onDelete && (
        <Button variant="danger" onClick={onDelete}>
          {deleteLabel}
        </Button>
      )}
      <span className="flex-1" />
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" type="submit" disabled={!canSave}>
        {saveLabel}
      </Button>
    </div>
  );
}

function EnvironmentDialog({
  landscapeId,
  environment,
  onClose,
}: {
  landscapeId: string;
  environment: Environment | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(environment?.name ?? '');
  const [description, setDescription] = useState(environment?.description ?? '');
  const save = async () => {
    const input = { name: name.trim(), description };
    const r = environment
      ? await mutate(() => client().environments.update(environment.id, input))
      : await mutate(() => client().environments.create(landscapeId, input));
    if (r) onClose();
  };
  return (
    <Modal title={environment ? `Edit ${environment.name}` : 'New environment'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        <Field label="Name">
          <input
            autoFocus
            aria-label="Environment name"
            className={inputClass}
            value={name}
            placeholder="Production"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Description">
          <input
            className={inputClass}
            value={description}
            placeholder="Where it runs, who uses it"
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <DialogActions
          onClose={onClose}
          canSave={!!name.trim()}
          saveLabel={environment ? 'Save' : 'Add environment'}
          onDelete={
            environment
              ? async () => {
                  if (
                    !window.confirm(
                      `Delete ${environment.name}? Pipelines stop deploying to it and its deployment details are removed.`,
                    )
                  )
                    return;
                  if (await mutate(() => client().environments.delete(environment.id))) onClose();
                }
              : undefined
          }
        />
      </form>
    </Modal>
  );
}

type StageDraft = PipelineStageInput & { key: string };
let stageKey = 0;
const draftStage = (s: Partial<PipelineStageInput> = {}): StageDraft => ({
  key: `s${stageKey++}`,
  name: s.name ?? '',
  environmentId: s.environmentId ?? null,
  manual: s.manual ?? false,
  id: s.id,
});

function PipelineDialog({
  landscapeId,
  pipeline,
  onClose,
}: {
  landscapeId: string;
  pipeline: Pipeline | null;
  onClose: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const environments = sortEnvironments(snapshot.environments);
  const index = indexById(snapshot.objects);
  const candidates = snapshot.objects
    .filter((o) => o.type !== 'actor' && o.type !== 'component' && !isExternalObject(o, index))
    .sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map<string, ModelObject[]>();
  for (const o of candidates) {
    const system = o.parentId ? (index.get(o.parentId)?.name ?? '') : o.name;
    groups.set(system, [...(groups.get(system) ?? []), o]);
  }

  const [name, setName] = useState(pipeline?.name ?? '');
  const [repository, setRepository] = useState(pipeline?.repository ?? '');
  const [branch, setBranch] = useState(pipeline?.branch ?? 'main');
  const [provider, setProvider] = useState(pipeline?.provider ?? '');
  const [deployProvider, setDeployProvider] = useState(pipeline?.deployProvider ?? '');
  const [description, setDescription] = useState(pipeline?.description ?? '');
  const [objectIds, setObjectIds] = useState<string[]>(pipeline?.objectIds ?? []);
  const [stages, setStages] = useState<StageDraft[]>(
    pipeline
      ? pipeline.stages.map((s) => draftStage(s))
      : [
          draftStage({ name: 'Build & test' }),
          ...environments.map((e, i) =>
            draftStage({
              name: `Deploy ${e.name.toLowerCase()}`,
              environmentId: e.id,
              manual: i === environments.length - 1 && environments.length > 1,
            }),
          ),
        ],
  );

  const updateStage = (key: string, patch: Partial<StageDraft>) =>
    setStages((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const moveStage = (i: number, d: -1 | 1) =>
    setStages((all) => {
      const next = [...all];
      const j = i + d;
      if (j < 0 || j >= next.length) return all;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });

  const save = async () => {
    const input = {
      name: name.trim(),
      repository: repository.trim(),
      branch: branch.trim(),
      provider: provider.trim(),
      deployProvider: deployProvider.trim(),
      description,
      objectIds,
      stages: stages
        .filter((s) => s.name.trim())
        .map(({ key: _key, ...s }) => ({ ...s, name: s.name.trim() })),
    };
    const r = pipeline
      ? await mutate(() => client().pipelines.update(pipeline.id, input))
      : await mutate(() => client().pipelines.create(landscapeId, input));
    if (r) onClose();
  };

  return (
    <Modal title={pipeline ? `Edit ${pipeline.name}` : 'New pipeline'} onClose={onClose} wide>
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
              aria-label="Pipeline name"
              className={inputClass}
              value={name}
              placeholder="Backend CI/CD"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Repository (where the code is stored)">
            <input
              aria-label="Repository"
              className={inputClass}
              value={repository}
              placeholder="https://github.com/acme/webshop"
              onChange={(e) => setRepository(e.target.value)}
            />
          </Field>
          <Field label="CI system (builds and tests)">
            <input
              aria-label="CI system"
              className={inputClass}
              list="archlens-providers"
              value={provider}
              placeholder="GitHub Actions"
              onChange={(e) => setProvider(e.target.value)}
            />
            <datalist id="archlens-providers">
              {PROVIDERS.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Field>
          <Field label="CD system (deploys), if different">
            <input
              aria-label="CD system"
              className={inputClass}
              list="archlens-cd-providers"
              value={deployProvider}
              placeholder={provider.trim() ? `Same as CI (${provider.trim()})` : 'Same as CI'}
              onChange={(e) => setDeployProvider(e.target.value)}
            />
            <datalist id="archlens-cd-providers">
              {CD_PROVIDERS.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Field>
          <Field label="Branch">
            <input
              className={inputClass}
              value={branch}
              placeholder="main"
              onChange={(e) => setBranch(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Description">
          <input
            className={inputClass}
            value={description}
            placeholder="What it builds and how"
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>

        <Field label="Ships (apps and stores built or deployed by this pipeline)">
          <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
            {candidates.length === 0 && (
              <p className="text-xs text-slate-400">Add apps to your model first.</p>
            )}
            {[...groups.entries()].map(([system, objs]) => (
              <div key={system}>
                <div className="text-[10px] font-semibold uppercase text-slate-400">{system}</div>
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

        <Field label="Stages (in order)">
          <div className="space-y-1.5">
            {stages.map((s, i) => (
              <div key={s.key} className="flex items-center gap-1.5">
                <span className="w-4 text-right text-xs text-slate-400">{i + 1}</span>
                <input
                  aria-label={`Stage ${i + 1} name`}
                  className={`${inputClass} !py-1`}
                  value={s.name}
                  placeholder="Stage name"
                  onChange={(e) => updateStage(s.key, { name: e.target.value })}
                />
                <select
                  aria-label={`Stage ${i + 1} environment`}
                  className={`${inputClass} !w-44 !py-1`}
                  value={s.environmentId ?? ''}
                  onChange={(e) => updateStage(s.key, { environmentId: e.target.value || null })}
                >
                  <option value="">No deploy</option>
                  {environments.map((e) => (
                    <option key={e.id} value={e.id}>
                      Deploys to {e.name}
                    </option>
                  ))}
                </select>
                <label
                  className="flex items-center gap-1 whitespace-nowrap text-xs text-slate-500"
                  title="Needs a manual approval"
                >
                  <input
                    type="checkbox"
                    className="accent-[var(--brand)]"
                    checked={!!s.manual}
                    onChange={(e) => updateStage(s.key, { manual: e.target.checked })}
                  />
                  manual
                </label>
                <IconButton
                  edit
                  label="Move up"
                  disabled={i === 0}
                  onClick={() => moveStage(i, -1)}
                >
                  ↑
                </IconButton>
                <IconButton
                  edit
                  label="Move down"
                  disabled={i === stages.length - 1}
                  onClick={() => moveStage(i, 1)}
                >
                  ↓
                </IconButton>
                <IconButton
                  edit
                  label="Remove stage"
                  onClick={() => setStages((all) => all.filter((x) => x.key !== s.key))}
                >
                  ✕
                </IconButton>
              </div>
            ))}
            <Button
              variant="ghost"
              className="!py-0.5 text-xs"
              onClick={() => setStages((all) => [...all, draftStage()])}
            >
              + Add stage
            </Button>
            {environments.length === 0 && (
              <p className="text-xs text-slate-400">
                Tip: add environments first to let stages deploy to them.
              </p>
            )}
          </div>
        </Field>

        <DialogActions
          onClose={onClose}
          canSave={!!name.trim()}
          saveLabel={pipeline ? 'Save' : 'Add pipeline'}
          onDelete={
            pipeline
              ? async () => {
                  if (!window.confirm(`Delete pipeline ${pipeline.name}?`)) return;
                  if (await mutate(() => client().pipelines.delete(pipeline.id))) onClose();
                }
              : undefined
          }
        />
      </form>
    </Modal>
  );
}

function DeploymentDialog({
  landscapeId,
  environment,
  object,
  deployment,
  dependency,
  onClose,
}: {
  landscapeId: string;
  environment: Environment;
  object: ModelObject | null;
  deployment: Deployment | null;
  dependency: boolean;
  onClose: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const [objectId, setObjectId] = useState(object?.id ?? '');
  const [url, setUrl] = useState(deployment?.url ?? '');
  const [version, setVersion] = useState(deployment?.version ?? '');
  const [notes, setNotes] = useState(deployment?.notes ?? '');
  const choices = snapshot.objects
    .filter((o) => o.type !== 'actor' && o.type !== 'component')
    .sort((a, b) => a.name.localeCompare(b.name));
  const target = object ?? snapshot.objects.find((o) => o.id === objectId) ?? null;
  const title = object
    ? dependency
      ? `${object.name} as used by ${environment.name}`
      : `${object.name} in ${environment.name}`
    : `Something running in ${environment.name}`;

  const save = async () => {
    const details = { url: url.trim(), version: version.trim(), notes };
    const r = deployment
      ? await mutate(() => client().deployments.update(deployment.id, details))
      : await mutate(() =>
          client().deployments.create(landscapeId, {
            environmentId: environment.id,
            objectId,
            ...details,
          }),
        );
    if (r) onClose();
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        {!object && (
          <Field label="What runs here">
            <select
              aria-label="Object"
              className={inputClass}
              value={objectId}
              onChange={(e) => setObjectId(e.target.value)}
            >
              <option value="">Choose…</option>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {dependency && (
          <p className="text-xs text-slate-500">
            Record which instance {environment.name} uses, for example a sandbox URL in staging and
            the live API in production.
          </p>
        )}
        <Field label={dependency ? 'Endpoint' : 'URL'}>
          <input
            autoFocus={!!object}
            aria-label="URL"
            className={inputClass}
            value={url}
            placeholder={
              dependency ? 'https://sandbox.payments.example' : 'https://staging.example.com'
            }
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        {!dependency && (
          <Field label="Version">
            <input
              aria-label="Version"
              className={inputClass}
              value={version}
              placeholder="1.4.2"
              onChange={(e) => setVersion(e.target.value)}
            />
          </Field>
        )}
        <Field label="Notes">
          <textarea
            className={`${inputClass} min-h-16`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
        {target && isExternalObject(target, indexById(snapshot.objects)) && !dependency && (
          <p className="text-xs text-slate-400">
            {target.name} is external: it is shown under “Talks to”, not “Runs”.
          </p>
        )}
        <DialogActions
          onClose={onClose}
          canSave={!!(deployment || objectId)}
          onDelete={
            deployment
              ? async () => {
                  if (await mutate(() => client().deployments.delete(deployment.id))) onClose();
                }
              : undefined
          }
          deleteLabel="Clear details"
        />
      </form>
    </Modal>
  );
}
