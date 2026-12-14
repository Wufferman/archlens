/**
 * Text shared by the MCP server and the in-app AI prompt helper: a guide to the sync format,
 * Markdown overviews of a landscape, and ready-made agent prompts. Pure string building.
 */
import { computeDeliveryView, repositoryLabel, type DeliveryView } from './delivery';
import { ancestorsOf, indexById } from './rules';
import { HOST_KINDS, type LandscapeSnapshot, type ModelObject } from './schemas';
import { SYNC_SPEC_EXAMPLE } from './sync';

export const SYNC_FORMAT_GUIDE = `# archlens sync format

archlens models software architecture with the C4 model. Describe what you know as JSON and
sync it; archlens creates or updates everything by name and never duplicates.

Object types and nesting:
- **actors**: people or roles using the systems (top level)
- **systems**: a product or service owned by one team; \`external: true\` for third parties
  (Stripe, SendGrid, a partner API)
  - **apps** (inside a system): separately deployable units, such as a web app, an API, a worker
    or a CLI. Use \`type: "store"\` for databases, queues, buckets and caches.
    - **components** (inside an app): major modules or packages within one app

Any object can say where its code is with \`source\`: \`{ "repo": "https://github.com/acme/shop",
"ref": "main", "path": "services/api" }\` (\`ref\` and \`path\` optional). Parts inside it use the
same repository unless they set their own, so binding the system or app is usually enough.

References use paths: \`"System"\`, \`"System/App"\`, \`"System/App/Component"\`. A unique name on its
own also works.

Delivery:
- **environments**: where software runs (Development, Staging, Production), in promotion order
- **pipelines**: one per CI/CD workflow. Give the \`repository\` where the code is stored, the
  CI system as \`provider\` (GitHub Actions, GitLab CI…), and \`deployProvider\` when a different
  CD system deploys (Argo CD, Flux, Octopus Deploy…), what it \`ships\` (paths) and ordered
  \`stages\`. A stage with \`environment\` deploys there (run by the CD system when there is one),
  and \`manual: true\` marks an approval gate.
- **deployments** (optional): per environment, the \`url\`/\`version\` of an app, or which instance
  of an external system that environment uses (a sandbox in staging, the live API in production)

Infrastructure:
- **hosts**: where things actually run. \`kind\` is one of ${HOST_KINDS.join(', ')}.
  Give the \`technology\` (Docker Compose, Kubernetes, IIS, systemd…), the \`provider\` (a hosting
  provider, Azure, Hetzner, on-premises…), \`location\`, the \`environment\` it serves and what it
  \`runs\` (paths of apps and stores). Nest hosts with \`parent\` (Docker on a NAS, a namespace in a
  cluster). An app on two hosts of the same environment is redundant; archlens uses this for
  single-point-of-failure analysis.

Rules:
- Matching is case-insensitive by name within the parent. Omitted fields are left unchanged.
- Connections are directional (\`from\` calls/uses \`to\`). Describe the purpose ("Reads orders"),
  not the mechanism, and put the protocol in \`technology\` ("HTTPS", "SQL", "AMQP").
- Nothing is deleted unless \`prune: true\`. Even then, only children of the systems and apps you
  list (when you list their apps/components) and connections between objects you list.
- Prefer a dry run first and check the summary.

Example:

\`\`\`json
${JSON.stringify(SYNC_SPEC_EXAMPLE, null, 2)}
\`\`\`
`;

const bullet = (depth: number) => `${'  '.repeat(depth)}- `;

function objectLine(o: ModelObject, depth: number, withIds: boolean) {
  const bits = [`**${o.name}**`, `(${o.type}${o.external ? ', external' : ''})`];
  if (o.technologies.length) bits.push(`[${o.technologies.join(', ')}]`);
  if (o.description) bits.push(`— ${o.description}`);
  if (withIds) bits.push(`\`${o.id}\``);
  return `${bullet(depth)}${bits.join(' ')}`;
}

export interface OverviewOptions {
  /** Show object ids (paths work everywhere, so ids are only needed by older clients). */
  withIds?: boolean;
  /** Only this object and what is inside it, and the connections that touch them. */
  scopeId?: string;
  /**
   * Levels of nesting to show (1: top level only). Deeper objects are counted, and their
   * connections are lifted to the deepest shown ancestor, like on a context diagram.
   */
  depth?: number;
}

/** Markdown overview: object tree, connections, and (for the whole landscape) delivery and hosts. */
export function landscapeOverviewMarkdown(
  s: LandscapeSnapshot,
  options: OverviewOptions = {},
): string {
  const withIds = options.withIds ?? false;
  const depth = options.depth && options.depth > 0 ? options.depth : Infinity;
  const index = indexById(s.objects);
  const byName = (a: ModelObject, b: ModelObject) => a.name.localeCompare(b.name);
  const scope = options.scopeId ? index.get(options.scopeId) : undefined;
  const children = new Map<string | null, ModelObject[]>();
  for (const o of s.objects) {
    const k = o.parentId ?? null;
    children.set(k, [...(children.get(k) ?? []), o]);
  }
  const countInside = (id: string): number =>
    (children.get(id) ?? []).reduce((n, c) => n + 1 + countInside(c.id), 0);
  const pathOf = (id: string) => {
    const o = index.get(id);
    return o ? [...ancestorsOf(o.id, index).reverse(), o].map((x) => x.name).join('/') : id;
  };

  // Objects shown, and for every object the shown object that stands for it.
  const shown = new Set<string>();
  const lines: string[] = [`# ${s.landscape.name}${scope ? ` › ${pathOf(scope.id)}` : ''}`];
  if (!scope && s.landscape.description) lines.push('', s.landscape.description);
  if (withIds) lines.push('', `Landscape id: \`${s.landscape.id}\``);
  const inScope = scope ? countInside(scope.id) + 1 : s.objects.length;
  lines.push('', `## Model (${inScope} objects)`);
  const line = (o: ModelObject, d: number) => {
    let l = objectLine(o, d, withIds);
    if (d + 1 >= depth) {
      const n = countInside(o.id);
      if (n) l += ` (+${n} inside)`;
    }
    return l;
  };
  const walk = (parentId: string | null, d: number) => {
    for (const o of [...(children.get(parentId) ?? [])].sort(byName)) {
      shown.add(o.id);
      lines.push(line(o, d));
      if (d + 1 < depth) walk(o.id, d + 1);
    }
  };
  if (scope) {
    shown.add(scope.id);
    lines.push(line(scope, 0));
    if (depth > 1) walk(scope.id, 1);
  } else walk(null, 0);
  if (!s.objects.length) lines.push('_empty_');

  const insideScope = (id: string) =>
    !scope || id === scope.id || ancestorsOf(id, index).some((a) => a.id === scope.id);
  const visible = (id: string): string | null => {
    if (shown.has(id)) return id;
    const up = ancestorsOf(id, index).find((a) => shown.has(a.id));
    return up?.id ?? null;
  };
  const conns = new Map<
    string,
    { from: string; to: string; arrow: string; extra: string; n: number }
  >();
  for (const c of s.connections) {
    if (scope && !insideScope(c.originId) && !insideScope(c.targetId)) continue;
    // Outside the scope the far end is shown by its full path; inside, lifted to what is shown.
    const from = insideScope(c.originId) ? visible(c.originId) : c.originId;
    const to = insideScope(c.targetId) ? visible(c.targetId) : c.targetId;
    if (!from || !to || from === to) continue;
    const arrow = c.direction === 'bidirectional' ? '↔' : c.direction === 'none' ? '—' : '→';
    const lifted = from !== c.originId || to !== c.targetId;
    const extra = lifted
      ? ''
      : [c.description, c.technology && `[${c.technology}]`].filter(Boolean).join(' ');
    const key = `${from}|${to}|${arrow}|${extra}`;
    const e = conns.get(key);
    if (e) e.n++;
    else conns.set(key, { from, to, arrow, extra, n: 1 });
  }
  lines.push('', `## Connections (${conns.size})`);
  for (const c of conns.values()) {
    const times = c.n > 1 ? ` (${c.n} connections)` : '';
    lines.push(
      `- ${pathOf(c.from)} ${c.arrow} ${pathOf(c.to)}${c.extra ? `: ${c.extra}` : ''}${times}`,
    );
  }
  if (!conns.size) lines.push('_none_');
  if (!scope && depth === Infinity) {
    if (s.environments.length || s.pipelines.length)
      lines.push('', deliveryMarkdown(computeDeliveryView(s), 3));
    if (s.hosts.length) lines.push('', infrastructureMarkdown(s, 3));
  } else if (s.environments.length || s.pipelines.length || s.hosts.length) {
    lines.push('', '_Delivery and infrastructure: ask for the delivery or infrastructure view._');
  }
  return lines.join('\n');
}

/** Markdown for the infrastructure tree: hosts, nesting and what runs on each. */
export function infrastructureMarkdown(s: LandscapeSnapshot, level = 2): string {
  const h = '#'.repeat(level);
  const lines: string[] = [`${h} Infrastructure`];
  const index = indexById(s.objects);
  const envName = new Map(s.environments.map((e) => [e.id, e.name]));
  const walk = (parentId: string | null, depth: number) => {
    const hosts = s.hosts
      .filter((x) => (x.parentId ?? null) === parentId)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    for (const host of hosts) {
      const meta = [host.kind, host.technology, host.provider, host.location]
        .filter(Boolean)
        .join(', ');
      const env = host.environmentId ? ` {${envName.get(host.environmentId) ?? '?'}}` : '';
      const runs = host.objectIds
        .map((id) => index.get(id)?.name)
        .filter(Boolean)
        .join(', ');
      lines.push(`${bullet(depth)}**${host.name}** (${meta})${env}${runs ? ` runs: ${runs}` : ''}`);
      if (depth < 20) walk(host.id, depth + 1);
    }
  };
  walk(null, 0);
  if (!s.hosts.length) lines.push('_none_');
  return lines.join('\n');
}

/** Markdown for the derived delivery view. */
export function deliveryMarkdown(view: DeliveryView, level = 2): string {
  const h = '#'.repeat(level);
  const lines: string[] = [`${h} Delivery`];
  lines.push('', `${h}# Environments`);
  if (!view.environments.length) lines.push('_none_');
  for (const e of view.environments) {
    lines.push(
      '',
      `**${e.environment.name}**${e.environment.description ? ` — ${e.environment.description}` : ''}`,
    );
    lines.push(
      `- Runs: ${
        e.deployed
          .map((d) => {
            const extra = [d.deployment?.version, d.deployment?.url].filter(Boolean).join(' ');
            return `${d.object.name}${extra ? ` (${extra})` : ''}`;
          })
          .join(', ') || '—'
      }`,
    );
    lines.push(
      `- Talks to: ${
        e.dependencies
          .map((d) => {
            const where = d.deployment?.url ? ` (${d.deployment.url})` : '';
            const note = !d.external && d.deployedIn.length === 0 ? ' [not deployed anywhere]' : '';
            return `${d.object.name}${d.external ? ' [external]' : ''}${where}${note}`;
          })
          .join(', ') || '—'
      }`,
    );
    if (e.users.length) lines.push(`- Used by: ${e.users.map((u) => u.name).join(', ')}`);
  }
  lines.push('', `${h}# Repositories and pipelines`);
  if (!view.repositories.length) lines.push('_none_');
  for (const r of view.repositories) {
    lines.push('', `**${r.repository ? repositoryLabel(r.repository) : '(no repository)'}**`);
    for (const p of r.pipelines) {
      const systems = p.pipeline.deployProvider
        ? `CI: ${p.pipeline.provider || '?'}, CD: ${p.pipeline.deployProvider}`
        : p.pipeline.provider;
      const meta = [systems, p.pipeline.branch && `on ${p.pipeline.branch}`]
        .filter(Boolean)
        .join(' ');
      lines.push(`- ${p.pipeline.name}${meta ? ` (${meta})` : ''}`);
      lines.push(`  - Ships: ${p.objects.map((o) => o.name).join(', ') || '—'}`);
      lines.push(
        `  - Stages: ${
          p.stages
            .map(
              (st) =>
                `${st.stage.name}${st.environment ? ` → ${st.environment.name}` : ''}${st.stage.manual ? ' (manual)' : ''}`,
            )
            .join(' › ') || '—'
        }`,
      );
    }
  }
  if (view.undeployed.length) {
    lines.push('', `Not deployed anywhere: ${view.undeployed.map((o) => o.name).join(', ')}`);
  }
  return lines.join('\n');
}

export const AGENT_TASKS = {
  document_codebase: {
    title: 'Document this codebase',
    description: 'Map the repository to systems, apps, stores, components and connections.',
  },
  update_delivery: {
    title: 'Map CI/CD and environments',
    description:
      'Read CI workflows and deploy config; record pipelines, environments and endpoints.',
  },
  map_infrastructure: {
    title: 'Map infrastructure',
    description: 'Record where each app and store runs: servers, NAS, clusters, hosting.',
  },
  review_architecture: {
    title: 'Review the architecture',
    description: 'Look for gaps, inconsistencies and risks in the current model.',
  },
} as const;
export type AgentTask = keyof typeof AGENT_TASKS;

const TASK_STEPS: Record<AgentTask, string> = {
  document_codebase: `Explore the codebase in your workspace and keep the architecture model up to date:
1. Find the deployable units (services, web apps, workers, functions, CLIs): look at package
   manifests, Dockerfiles, docker-compose, Kubernetes/Helm, serverless config and entry points.
   Each one is an **app** inside the system that owns it.
2. Find data stores and messaging (databases, caches, queues, buckets) and model them as
   \`type: "store"\` apps.
3. Find external services the code calls (SDKs, API base URLs, environment variables such as
   \`STRIPE_KEY\` or \`SENDGRID_API_KEY\`), and model them as \`external: true\` systems.
4. Identify the people or roles using the system as **actors**.
5. For larger apps, list the main modules as **components** (only the important ones, 3–10 per app).
6. Add **connections** for real calls and reads/writes, with the purpose as the description and
   the protocol as the technology.
7. Keep existing names when something is already modelled, and do not invent what you cannot see.`,
  update_delivery: `Map how the code is built, deployed and where it runs:
1. Read CI/CD config (.github/workflows, .gitlab-ci.yml, azure-pipelines.yml, Jenkinsfile,
   circleci, Argo CD/Flux manifests, Terraform, Helm values per environment).
2. For each workflow that builds or deploys, add a **pipeline**: its repository URL, the CI system
   as \`provider\`, branch, what it \`ships\` (paths of existing apps/stores) and its ordered
   **stages**. Mark stages that deploy to an environment, and \`manual: true\` for approval gates.
   When a different system deploys (CI builds an image, then Argo CD, Flux, Octopus Deploy or
   Spinnaker rolls it out), set \`deployProvider\` to that CD system in the same pipeline.
3. Add **environments** in promotion order (e.g. Development, Staging, Production).
4. Where config reveals them, add **deployments**: app URLs per environment, and which
   instance of each external service an environment uses (sandbox vs live endpoints).
5. Only describe delivery for apps that already exist in the model; add missing apps first.`,
  map_infrastructure: `Map where everything runs (the infrastructure):
1. Read deploy and infrastructure config: docker-compose files, Kubernetes/Helm manifests,
   Terraform/Bicep/Pulumi, IIS or web.config publish profiles, systemd units, Ansible inventories,
   hosting provider config and README deployment notes.
2. For each machine, cluster, NAS, hosting account or managed service, add a **host** with its
   \`kind\`, \`technology\` (Docker Compose, Kubernetes, IIS…), \`provider\` and \`location\`, and
   the \`environment\` it serves.
3. Nest runtimes in what they run on with \`parent\` (Docker on a NAS, a namespace in a
   cluster), and list in \`runs\` the apps and stores deployed there (paths of existing objects).
4. When an app runs on several hosts (replicas, failover), list it on each; that is how
   redundancy is recognised.
5. Do not guess: leave out hosts you cannot find evidence for.`,
  review_architecture: `Review the architecture model and report findings (do not change the model unless asked):
- apps with no connections, or connections without a description or technology
- external services used by an environment without a recorded endpoint
- apps that are not deployed anywhere, or deployed by no pipeline
- inconsistent naming or misplaced objects (e.g. a database modelled as an app)
- single points of failure and risky dependencies (hosts whose outage breaks flows, apps that
  run on a single host in production, apps not placed on any infrastructure)
Suggest concrete fixes as a sync spec the user can apply.`,
};

export interface PromptOptions {
  task: AgentTask;
  /** 'mcp': the agent has the archlens MCP tools. 'paste': it answers with JSON to paste back. */
  mode: 'mcp' | 'paste';
  landscapeName: string;
  landscapeId?: string;
  /** Current model as a sync spec (included in paste mode so the agent sees what exists). */
  currentSpec?: unknown;
  /** Extra focus from the user, e.g. "only the payments service". */
  focus?: string;
  productName?: string;
}

/** A ready-to-paste prompt for an AI coding agent. */
export function buildAgentPrompt(o: PromptOptions): string {
  const product = o.productName ?? 'archlens';
  const parts: string[] = [];
  parts.push(
    `You are helping maintain the architecture model "${o.landscapeName}" in ${product}, a C4 modelling tool.`,
  );
  if (o.focus?.trim()) parts.push(`Focus: ${o.focus.trim()}`);
  parts.push('', TASK_STEPS[o.task]);
  if (o.mode === 'mcp') {
    parts.push(
      '',
      `Use the ${product} MCP tools:`,
      `- \`get_landscape_spec\` with landscape "${o.landscapeId ?? o.landscapeName}" to read the current model in sync format`,
      '- `sync_model` to apply your changes; pass `commit_message` (one line) on the last call so the whole change becomes one history commit. Use `dry_run: true` first only with `prune`',
      '- `describe_landscape` for a readable overview (`depth: 1` and `scope` on big landscapes; `view` for delivery, infrastructure or resilience); `search_model` and `get_object` to find things',
      '- `analyze_impact` to see what breaks when a service or host fails',
      'The tool descriptions and the `archlens://docs/sync-format` resource explain the format.',
    );
    if (o.task === 'review_architecture') {
      parts.push('Read with the tools, but do not call `sync_model` unless the user agrees.');
    }
  } else {
    parts.push(
      '',
      o.task === 'review_architecture'
        ? 'Answer with your findings, then a JSON sync spec with the fixes you suggest in a ```json block.'
        : 'Answer with ONLY a JSON sync spec in a single ```json block (no other text). It will be pasted back into the tool, previewed and applied.',
      '',
      SYNC_FORMAT_GUIDE,
    );
    if (o.currentSpec) {
      parts.push(
        '',
        '## The current model (same format)',
        'Reuse these names exactly when you refer to existing objects.',
        '',
        '```json',
        JSON.stringify(o.currentSpec, null, 2),
        '```',
      );
    }
  }
  return parts.join('\n');
}

/** Pull a JSON object out of an AI answer (a ```json block, or the first {...} span). */
export function extractJsonFromAnswer(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenced ? fenced[1]! : text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('No JSON object found in the answer');
  }
}
