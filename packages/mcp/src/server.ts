import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  AGENT_TASKS,
  ancestorsOf,
  buildAgentPrompt,
  computeDeliveryView,
  computeImpact,
  computeResilience,
  impactMarkdown,
  infrastructureMarkdown,
  resilienceMarkdown,
  ConnectionDirectionSchema,
  deliveryMarkdown,
  indexById,
  landscapeOverviewMarkdown,
  OBJECT_TYPES,
  SYNC_FORMAT_GUIDE,
  SyncSpecSchema,
  type AgentTask,
  type Landscape,
  type LandscapeSnapshot,
  type ModelObject,
  buildLandscapeMap,
  landscapeMapMarkdown,
  type Permission,
} from '@archlens/model';
import type { McpBackend } from './backend';

export const MCP_SERVER_VERSION = '0.2.0';

export interface ArchlensMcpOptions {
  /** Shown to clients as the server name (white labeling). */
  name?: string;
  version?: string;
  /**
   * What the caller may do (from its role). Tools it may not use are not offered at all.
   * Omitted: everything (stdio, or a server without sign-in).
   */
  can?: (permission: Permission) => boolean;
}

/** Tools that change landscapes themselves rather than what is inside them. */
const LANDSCAPE_TOOLS = new Set(['create_landscape']);

type ToolResult = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
};

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const json = (v: unknown): ToolResult => text(JSON.stringify(v, null, 2));

/** Run a tool body, turning errors into MCP tool errors the agent can read and act on. */
async function guard(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    return { content: [{ type: 'text', text: `Error: ${(e as Error).message}` }], isError: true };
  }
}

const norm = (s: string) => s.trim().toLowerCase();

export function pathOf(o: ModelObject, index: Map<string, ModelObject>): string {
  return [...ancestorsOf(o.id, index).reverse(), o].map((x) => x.name).join('/');
}

/** Find an object by id, path ("System/App") or unique name. */
export function findObject(s: LandscapeSnapshot, ref: string): ModelObject {
  const index = indexById(s.objects);
  const byId = index.get(ref.trim());
  if (byId) return byId;
  const wanted = norm(ref.replace(/\s*\/\s*/g, '/'));
  const byPath = s.objects.find((o) => norm(pathOf(o, index)) === wanted);
  if (byPath) return byPath;
  const byName = s.objects.filter((o) => norm(o.name) === wanted);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1)
    throw new Error(
      `"${ref}" is ambiguous: ${byName.map((o) => pathOf(o, index)).join(', ')}. Use a path.`,
    );
  throw new Error(`No object "${ref}" in ${s.landscape.name}. Use search_model to find it.`);
}

const LANDSCAPE_ARG = z
  .string()
  .optional()
  .describe('Landscape id or name. Optional when there is only one landscape.');

const ObjectFields = {
  description: z.string().max(5000).optional(),
  technologies: z.array(z.string().max(60)).max(30).optional(),
  tags: z.array(z.string().max(60)).max(30).optional(),
  external: z.boolean().optional().describe('Third-party system outside your control'),
};

/**
 * Build the archlens MCP server: tools to read, search and change the model (including a
 * declarative, idempotent `sync_model`), resources with Markdown/JSON views, and agent prompts.
 */
export function createArchlensMcpServer(
  backend: McpBackend,
  options: ArchlensMcpOptions = {},
): McpServer {
  const product = options.name ?? 'archlens';
  const server = new McpServer(
    { name: product, version: options.version ?? MCP_SERVER_VERSION },
    {
      instructions: `${product} holds the C4 architecture model (actors, systems, apps, stores, components, connections) and its delivery (repositories, pipelines, environments) and infrastructure (hosts: where each app runs). Use analyze_impact / resilience_report for what-if failure analysis. Read with describe_landscape / get_landscape_spec / search_model, change with sync_model (declarative, idempotent; dry_run first) or the single-object tools. People watching the landscape see your changes appear live, step by step. All your changes for one request become a single commit in the landscape's history: when you are done, call finish_change with a one-line summary of what you did. The archlens://docs/sync-format resource documents the format.`,
    },
  );

  // Offer only the tools this caller's role allows.
  if (options.can) {
    const can = options.can;
    const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
    (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (
      ...args: unknown[]
    ) => {
      const name = args[0] as string;
      const readOnly = (args[1] as { annotations?: { readOnlyHint?: boolean } }).annotations
        ?.readOnlyHint;
      const needed: Permission = readOnly
        ? 'read'
        : LANDSCAPE_TOOLS.has(name)
          ? 'manageLandscapes'
          : 'edit';
      return can(needed) ? register(...args) : undefined;
    };
  }

  async function landscape(ref?: string): Promise<Landscape> {
    const all = await backend.landscapes.list();
    if (!ref) {
      if (all.length === 1) return all[0]!;
      if (!all.length) throw new Error('There are no landscapes yet; call create_landscape.');
      throw new Error(
        `Several landscapes exist; pass "landscape": ${all.map((l) => `"${l.name}" (${l.id})`).join(', ')}`,
      );
    }
    const found =
      all.find((l) => l.id === ref.trim()) ?? all.filter((l) => norm(l.name) === norm(ref)).at(0);
    if (!found)
      throw new Error(
        `No landscape "${ref}". Available: ${all.map((l) => `"${l.name}"`).join(', ') || 'none'}`,
      );
    return found;
  }
  const snapshotOf = async (ref?: string) => backend.landscapes.snapshot((await landscape(ref)).id);

  // --- read tools ------------------------------------------------------------

  server.registerTool(
    'list_landscapes',
    {
      title: 'List landscapes',
      description: 'List the architecture landscapes (models) with their ids.',
      annotations: { readOnlyHint: true },
    },
    () =>
      guard(async () => {
        const all = await backend.landscapes.list();
        if (!all.length) return text('No landscapes yet. Use create_landscape.');
        return text(
          all
            .map((l) => `- ${l.name} (id: ${l.id})${l.description ? ` — ${l.description}` : ''}`)
            .join('\n'),
        );
      }),
  );

  server.registerTool(
    'describe_landscape',
    {
      title: 'Describe a landscape',
      description:
        'Markdown overview of a landscape: the object tree (with ids), all connections and the delivery view.',
      inputSchema: { landscape: LANDSCAPE_ARG },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l }) =>
      guard(async () => text(landscapeOverviewMarkdown(await snapshotOf(l), { withIds: true }))),
  );

  server.registerTool(
    'get_landscape_spec',
    {
      title: 'Get the model as a sync spec',
      description:
        'The current model in the same JSON format sync_model accepts. Read it, edit it, and sync it back.',
      inputSchema: { landscape: LANDSCAPE_ARG },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l }) =>
      guard(async () => json(await backend.landscapes.spec((await landscape(l)).id))),
  );

  server.registerTool(
    'get_delivery',
    {
      title: 'Get the delivery view',
      description:
        'Where code is stored, the CI/CD pipelines and their stages, the environments, what runs in each, and which services each environment talks to.',
      inputSchema: { landscape: LANDSCAPE_ARG },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l }) =>
      guard(async () => text(deliveryMarkdown(computeDeliveryView(await snapshotOf(l))))),
  );

  server.registerTool(
    'get_infrastructure',
    {
      title: 'Get the infrastructure',
      description:
        'Where everything runs: servers, VMs, NAS, clusters, container runtimes, web hosting and managed services, nested, with the environment each serves and the apps and stores on it.',
      inputSchema: { landscape: LANDSCAPE_ARG },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l }) => guard(async () => text(infrastructureMarkdown(await snapshotOf(l)))),
  );

  server.registerTool(
    'analyze_impact',
    {
      title: 'What if it fails?',
      description:
        'Simulate a failure: what happens if a service (app, store, system) or a host goes down, or slows down. Lists affected services with the dependency path, broken or degraded flows, and affected people. Hosts take nested hosts with them; services that also run on another host of the same environment only lose capacity.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        target: z
          .string()
          .min(1)
          .describe('Object path ("Webshop/API"), unique name, host name, or id'),
        mode: z
          .enum(['down', 'slow'])
          .default('down')
          .describe('"down": unavailable. "slow": high latency (asynchronous links absorb it).'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, target, mode }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const host =
          s.hosts.find((h) => h.id === target.trim()) ??
          s.hosts.find((h) => norm(h.name) === norm(target));
        const t = host
          ? { kind: 'host' as const, id: host.id }
          : { kind: 'object' as const, id: findObject(s, target).id };
        return text(impactMarkdown(computeImpact(s, t, mode)));
      }),
  );

  server.registerTool(
    'get_landscape_map',
    {
      title: 'Landscape map',
      description:
        'All landscapes and the links between them: which system in one landscape depends on which system in another, including landscapes on connected archlens instances.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      guard(async () => {
        if (!backend.map) throw new Error('This archlens server does not provide a landscape map.');
        const m = await backend.map();
        return text(landscapeMapMarkdown(buildLandscapeMap(m.local, m.remotes ?? [])));
      }),
  );

  server.registerTool(
    'resilience_report',
    {
      title: 'Resilience report',
      description:
        'Single points of failure ranked by impact (production first), apps running on a single host without failover, apps not placed on any infrastructure, and services nothing depends on.',
      inputSchema: { landscape: LANDSCAPE_ARG },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l }) =>
      guard(async () => text(resilienceMarkdown(computeResilience(await snapshotOf(l))))),
  );

  server.registerTool(
    'search_model',
    {
      title: 'Search the model',
      description:
        'Find objects by name, description, technology or tag (case-insensitive). Returns paths and ids.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        query: z.string().min(1).describe('Text to look for'),
        type: z.enum(OBJECT_TYPES).optional().describe('Only objects of this type'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, query, type }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const index = indexById(s.objects);
        const q = norm(query);
        const hits = s.objects.filter(
          (o) =>
            (!type || o.type === type) &&
            [o.name, o.description, ...o.technologies, ...o.tags].some((f) => norm(f).includes(q)),
        );
        if (!hits.length) return text(`No objects match "${query}".`);
        return text(
          hits
            .map(
              (o) =>
                `- ${pathOf(o, index)} (${o.type}${o.external ? ', external' : ''}, id: ${o.id})${o.technologies.length ? ` [${o.technologies.join(', ')}]` : ''}`,
            )
            .join('\n'),
        );
      }),
  );

  server.registerTool(
    'get_object',
    {
      title: 'Get an object',
      description: 'An object with its children and all incoming and outgoing connections.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        object: z.string().describe('Object id, path ("System/App") or unique name'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, object }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const o = findObject(s, object);
        const index = indexById(s.objects);
        const p = (id: string) => (index.get(id) ? pathOf(index.get(id)!, index) : id);
        return json({
          ...o,
          path: pathOf(o, index),
          children: s.objects
            .filter((c) => c.parentId === o.id)
            .map((c) => ({ id: c.id, name: c.name, type: c.type })),
          outgoing: s.connections
            .filter((c) => c.originId === o.id)
            .map((c) => ({
              id: c.id,
              to: p(c.targetId),
              description: c.description,
              technology: c.technology,
            })),
          incoming: s.connections
            .filter((c) => c.targetId === o.id)
            .map((c) => ({
              id: c.id,
              from: p(c.originId),
              description: c.description,
              technology: c.technology,
            })),
        });
      }),
  );

  server.registerTool(
    'export_landscape',
    {
      title: 'Export a landscape',
      description: 'Full JSON export (backup/import format) of a landscape, including layout.',
      inputSchema: { landscape: LANDSCAPE_ARG },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l }) =>
      guard(async () => json(await backend.landscapes.export((await landscape(l)).id))),
  );

  // --- write tools -----------------------------------------------------------

  server.registerTool(
    'sync_model',
    {
      title: 'Sync the model (declarative)',
      description: `Make the model match a JSON spec describing actors, systems (with apps/stores and their components), connections, environments, pipelines and deployments. Matches by name and is idempotent, so running it twice changes nothing. Omitted fields stay unchanged, and nothing is deleted unless prune is true. Run with dry_run first and check the summary. New objects are placed on diagrams automatically.\n\n${SYNC_FORMAT_GUIDE}`,
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        spec: SyncSpecSchema,
        dry_run: z.boolean().optional().describe('Only return the plan, change nothing'),
        prune: z
          .boolean()
          .optional()
          .describe(
            'Also delete children of listed systems/apps and connections between listed objects that the spec does not mention',
          ),
      },
      annotations: { idempotentHint: true, destructiveHint: false },
    },
    ({ landscape: l, spec, dry_run, prune }) =>
      guard(async () => {
        const target = await landscape(l);
        const r = await backend.landscapes.sync(target.id, spec, { dryRun: dry_run, prune });
        const { plan, applied } = r.data;
        const lines = [
          plan.summary.length
            ? `${applied ? 'Applied' : dry_run ? 'Dry run, would apply' : 'Planned'} ${plan.summary.length} change(s) to ${target.name}:`
            : `${target.name} already matches the spec; nothing to change.`,
          ...plan.summary,
        ];
        if (plan.warnings.length)
          lines.push('', 'Warnings:', ...plan.warnings.map((w) => `- ${w}`));
        if (dry_run && plan.summary.length) lines.push('', 'Run again without dry_run to apply.');
        return text(lines.join('\n'));
      }),
  );

  server.registerTool(
    'finish_change',
    {
      title: 'Finish (commit) your change',
      description:
        "Call once when you have finished all the changes for the user's request. Everything you changed in this landscape since your last finish_change becomes one commit in its git-style history, with this message; your next edits start a new commit. People can review, revert or restore it in the History view.",
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        message: z
          .string()
          .max(500)
          .describe('One line describing what you changed, like a git commit message'),
      },
      annotations: { idempotentHint: true, destructiveHint: false },
    },
    ({ landscape: l, message }) =>
      guard(async () => {
        const target = await landscape(l);
        if (!backend.history) return text('This archlens server has no history yet.');
        const c = await backend.history.finishAgentChange(target.id, message);
        return text(
          c
            ? `Committed ${c.shortId} to ${target.name}: ${c.message} (${c.changeCount} change(s)).`
            : `Nothing to commit in ${target.name}: no open change of yours.`,
        );
      }),
  );

  server.registerTool(
    'create_landscape',
    {
      title: 'Create a landscape',
      description: 'Create a new, empty landscape (one per product or domain).',
      inputSchema: {
        name: z.string().min(1).max(200),
        description: z.string().max(5000).optional(),
      },
    },
    ({ name, description }) =>
      guard(async () => {
        const r = await backend.landscapes.create({ name, description });
        return text(`Created landscape "${r.data.landscape.name}" (id: ${r.data.landscape.id}).`);
      }),
  );

  server.registerTool(
    'create_object',
    {
      title: 'Create an object',
      description:
        'Create one actor, system, app, store or component. Apps/stores need a system parent, and components need an app parent. Prefer sync_model for many changes.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        type: z.enum(OBJECT_TYPES),
        name: z.string().min(1).max(200),
        parent: z.string().optional().describe('Parent id, path or unique name'),
        ...ObjectFields,
      },
    },
    ({ landscape: l, parent, ...input }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const parentId = parent ? findObject(s, parent).id : null;
        const r = await backend.objects.create(s.landscape.id, { ...input, parentId });
        return text(
          `Created ${r.data.object.type} "${r.data.object.name}" (id: ${r.data.object.id}).`,
        );
      }),
  );

  server.registerTool(
    'update_object',
    {
      title: 'Update an object',
      description: 'Rename an object, change its fields or move it to another parent.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        object: z.string().describe('Object id, path or unique name'),
        name: z.string().min(1).max(200).optional(),
        parent: z.string().optional().describe('New parent id, path or name'),
        ...ObjectFields,
      },
    },
    ({ landscape: l, object, parent, ...patch }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const o = findObject(s, object);
        const input: Record<string, unknown> = Object.fromEntries(
          Object.entries(patch).filter(([, v]) => v !== undefined),
        );
        if (parent !== undefined) input.parentId = parent ? findObject(s, parent).id : null;
        const r = await backend.objects.update(o.id, input);
        return text(`Updated "${r.data.name}".`);
      }),
  );

  server.registerTool(
    'delete_object',
    {
      title: 'Delete an object',
      description:
        'Delete an object from the model together with its children, connections, diagrams and placements.',
      inputSchema: { landscape: LANDSCAPE_ARG, object: z.string() },
      annotations: { destructiveHint: true },
    },
    ({ landscape: l, object }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const o = findObject(s, object);
        const r = await backend.objects.delete(o.id);
        return text(
          `Deleted "${o.name}" (${r.data.objectIds.length} object(s), ${r.data.connectionIds.length} connection(s)).`,
        );
      }),
  );

  server.registerTool(
    'create_connection',
    {
      title: 'Connect two objects',
      description:
        'Add a connection: `from` uses/calls `to`. Describe the purpose; put the protocol in technology.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        from: z.string().describe('Origin id, path or unique name'),
        to: z.string().describe('Target id, path or unique name'),
        description: z.string().max(500).optional(),
        technology: z.string().max(200).optional(),
        direction: ConnectionDirectionSchema.optional(),
      },
    },
    ({ landscape: l, from, to, ...rest }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const r = await backend.connections.create(s.landscape.id, {
          originId: findObject(s, from).id,
          targetId: findObject(s, to).id,
          ...rest,
        });
        return text(`Connected ${from} → ${to} (id: ${r.data.id}).`);
      }),
  );

  server.registerTool(
    'update_connection',
    {
      title: 'Update a connection',
      description:
        'Change the description, technology or direction of a connection (ids from get_object).',
      inputSchema: {
        connection_id: z.string(),
        description: z.string().max(500).optional(),
        technology: z.string().max(200).optional(),
        direction: ConnectionDirectionSchema.optional(),
      },
    },
    ({ connection_id, ...patch }) =>
      guard(async () => {
        const input = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        await backend.connections.update(connection_id, input);
        return text('Connection updated.');
      }),
  );

  server.registerTool(
    'delete_connection',
    {
      title: 'Delete a connection',
      description: 'Delete a connection from the model (and from flows that use it).',
      inputSchema: { connection_id: z.string() },
      annotations: { destructiveHint: true },
    },
    ({ connection_id }) =>
      guard(async () => {
        await backend.connections.delete(connection_id);
        return text('Connection deleted.');
      }),
  );

  server.registerTool(
    'delete_environment',
    {
      title: 'Delete an environment',
      description: 'Delete an environment; pipeline stages stop deploying to it.',
      inputSchema: { landscape: LANDSCAPE_ARG, name: z.string() },
      annotations: { destructiveHint: true },
    },
    ({ landscape: l, name }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const env = s.environments.find((e) => norm(e.name) === norm(name) || e.id === name);
        if (!env) throw new Error(`No environment "${name}"`);
        await backend.environments.delete(env.id);
        return text(`Deleted environment ${env.name}.`);
      }),
  );

  server.registerTool(
    'delete_pipeline',
    {
      title: 'Delete a pipeline',
      description: 'Delete a CI/CD pipeline.',
      inputSchema: { landscape: LANDSCAPE_ARG, name: z.string() },
      annotations: { destructiveHint: true },
    },
    ({ landscape: l, name }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        const p = s.pipelines.find((x) => norm(x.name) === norm(name) || x.id === name);
        if (!p) throw new Error(`No pipeline "${name}"`);
        await backend.pipelines.delete(p.id);
        return text(`Deleted pipeline ${p.name}.`);
      }),
  );

  // --- resources -----------------------------------------------------------

  server.registerResource(
    'sync-format',
    'archlens://docs/sync-format',
    {
      title: 'Sync format guide',
      description: 'How to describe architecture for sync_model, with an example',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: SYNC_FORMAT_GUIDE }],
    }),
  );

  server.registerResource(
    'landscapes',
    'archlens://landscapes',
    { title: 'Landscapes', description: 'All landscapes', mimeType: 'application/json' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await backend.landscapes.list(), null, 2),
        },
      ],
    }),
  );

  const listLandscapeResources = (suffix: string, mimeType: string) => async () => ({
    resources: (await backend.landscapes.list()).map((l) => ({
      uri: `archlens://landscapes/${l.id}/${suffix}`,
      name: `${l.name} (${suffix})`,
      mimeType,
    })),
  });

  const views: [string, string, string, (id: string) => Promise<string>][] = [
    [
      'overview',
      'text/markdown',
      'Markdown overview of a landscape',
      async (id) =>
        landscapeOverviewMarkdown(await backend.landscapes.snapshot(id), { withIds: true }),
    ],
    [
      'spec',
      'application/json',
      'The model in sync format',
      async (id) => JSON.stringify(await backend.landscapes.spec(id), null, 2),
    ],
    [
      'delivery',
      'text/markdown',
      'Repositories, pipelines, environments and dependencies',
      async (id) => deliveryMarkdown(computeDeliveryView(await backend.landscapes.snapshot(id))),
    ],
    [
      'infrastructure',
      'text/markdown',
      'Hosts, what runs where, and single points of failure',
      async (id) => {
        const s = await backend.landscapes.snapshot(id);
        return `${infrastructureMarkdown(s)}\n\n${resilienceMarkdown(computeResilience(s))}`;
      },
    ],
  ];
  for (const [suffix, mimeType, description, read] of views) {
    server.registerResource(
      `landscape-${suffix}`,
      new ResourceTemplate(`archlens://landscapes/{id}/${suffix}`, {
        list: listLandscapeResources(suffix, mimeType),
      }),
      { title: `Landscape ${suffix}`, description, mimeType },
      async (uri, vars) => ({
        contents: [{ uri: uri.href, mimeType, text: await read(String(vars.id)) }],
      }),
    );
  }

  // --- prompts -------------------------------------------------------------

  for (const [task, meta] of Object.entries(AGENT_TASKS) as [
    AgentTask,
    (typeof AGENT_TASKS)[AgentTask],
  ][]) {
    server.registerPrompt(
      task,
      {
        title: meta.title,
        description: meta.description,
        argsSchema: {
          landscape: z.string().optional().describe('Landscape id or name'),
          focus: z.string().optional().describe('Optional focus, e.g. "only the payments service"'),
        },
      },
      async ({ landscape: l, focus }) => {
        let name = l ?? 'the landscape';
        let id = l;
        try {
          const found = await landscape(l);
          name = found.name;
          id = found.id;
        } catch {
          /* the agent can still pick one */
        }
        return {
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: buildAgentPrompt({
                  task,
                  mode: 'mcp',
                  landscapeName: name,
                  landscapeId: id,
                  focus,
                  productName: product,
                }),
              },
            },
          ],
        };
      },
    );
  }

  return server;
}
