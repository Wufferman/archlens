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
  HOST_KINDS,
  deliveryMarkdown,
  indexById,
  landscapeOverviewMarkdown,
  OBJECT_TYPES,
  SYNC_FORMAT_GUIDE,
  SyncSpecSchema,
  type AgentTask,
  type Connection,
  type Landscape,
  type LandscapeSnapshot,
  type ModelObject,
  buildLandscapeMap,
  landscapeMapMarkdown,
  type Permission,
  resolveSource,
} from '@archlens/model';
import type { McpBackend } from './backend';
import { McpServer, type ToolConfig, type ToolResult } from './protocol';

export const MCP_SERVER_VERSION = '0.3.0';

export interface ArchlensMcpOptions {
  /** Shown to clients as the server name (white labeling). */
  name?: string;
  version?: string;
  /**
   * What the caller may do (from its role). Tools it may not use are not offered at all.
   * Omitted: everything (stdio, or a server without sign-in).
   */
  can?: (permission: Permission) => boolean;
  /** Landscape (id or name) used when a call names none: saves agents a round trip. */
  defaultLandscape?: string;
}

/** Tools that change landscapes themselves rather than what is inside them. */
const LANDSCAPE_TOOLS = new Set(['create_landscape']);

/**
 * Answers longer than this are cut, with a hint to narrow the question: one oversized answer
 * (a whole big landscape) can otherwise fill an agent's context.
 */
export const MAX_ANSWER_CHARS = 50_000;

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });

/** Compact JSON without what carries no information (empty lists and strings, `false`, null). */
export function compactJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x === null || x === '' || x === false || (Array.isArray(x) && x.length === 0) ? undefined : x,
  );
}

function fit(t: string, hint: string): ToolResult {
  if (t.length <= MAX_ANSWER_CHARS) return text(t);
  return text(
    `${t.slice(0, MAX_ANSWER_CHARS)}\n\n[Cut at ${MAX_ANSWER_CHARS} of ${t.length} characters. ${hint}]`,
  );
}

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

const ARROW = /\s*(?:->|→|=>)\s*/;

/** Find a connection by id or as "From -> To" (paths or unique names). */
export function findConnection(s: LandscapeSnapshot, ref: string): Connection {
  const byId = s.connections.find((c) => c.id === ref.trim());
  if (byId) return byId;
  const parts = ref.split(ARROW);
  if (parts.length !== 2)
    throw new Error(`Name the connection as "From -> To" (paths or unique names), or by id.`);
  const from = findObject(s, parts[0]!);
  const to = findObject(s, parts[1]!);
  const hits = s.connections.filter((c) => c.originId === from.id && c.targetId === to.id);
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) throw new Error(`No connection ${parts[0]} -> ${parts[1]}.`);
  throw new Error(
    `Several connections ${parts[0]} -> ${parts[1]}; pass one id: ${hits
      .map(
        (c) =>
          `${c.id} (${[c.description, c.technology].filter(Boolean).join(', ') || 'no description'})`,
      )
      .join('; ')}`,
  );
}

const LANDSCAPE_ARG = z
  .string()
  .optional()
  .describe('Name or id; needed only when it is unclear which');

const IDS_ARG = z.boolean().optional().describe('Include ids (not needed: paths work everywhere)');

const ObjectFields = {
  description: z.string().max(5000).optional(),
  technologies: z.array(z.string().max(60)).max(30).optional(),
  tags: z.array(z.string().max(60)).max(30).optional(),
  external: z.boolean().optional().describe('Third-party system outside your control'),
};

/**
 * What sync_model needs to say; the full guide is the archlens://docs/sync-format resource. The fields are listed here
 * in words, and the advertised schema names only the lists: the nested schema is four times as long, every agent
 * pays for it on every turn, and it did not make small models any better at writing specs (docs/ai-and-mcp.md).
 */
const SYNC_DESCRIPTION = `Make the model match a JSON spec; matched by name, idempotent, omitted fields unchanged, nothing deleted unless prune. New objects are placed on diagrams. Pass commit_message to also commit (no finish_change needed). Use dry_run only with prune or when unsure.
Send only what is new or changed, inside its parents by name. ? marks optional fields. Refer to objects by path: "System", "System/App", "System/App/Component".
actors: {name}. systems: {name, external? (true for third parties), apps?: [{name, type? ("app", or "store" for databases, queues, caches), components?: [{name}]}]}. All of these also: description?, technologies? [text], tags? [text], links? [{label, url}], source? {repo, ref?, path?} (where its code is).
connections: {from, to, description? (purpose), technology? (protocol), direction? (outgoing | bidirectional | none)}. environments, in promotion order: {name, description?}. pipelines: {name, repository?, branch?, provider? (CI), deployProvider? (CD), ships?: [paths], stages?: [{name, environment?, manual?}]}. deployments: {environment, object, url?, version?, notes?}. hosts: {name, kind? (${HOST_KINDS.join(' | ')}), technology?, provider?, location?, url?, environment?, parent? (host), runs?: [paths]}. zones: {name, color? (#rrggbb), systems: [paths]} colour groups of systems; a system may be in several. flows: {name, description?, diagram? (object whose diagram shows it), steps: [{from, to, description?}]} along listed or existing connections.
Full guide: resource archlens://docs/sync-format. get_landscape_spec returns the current model in this format.`;

const SPEC_LISTS = Object.keys(SyncSpecSchema.shape);

/** Keep a spec to one top-level actor or system and the connections that touch it. */
export function scopeSpec<
  T extends {
    actors?: { name: string }[];
    systems?: { name: string }[];
    connections?: { from: string; to: string }[];
  },
>(spec: T, scope: string): T {
  const top = norm(scope.split('/')[0]!);
  const system = spec.systems?.find((x) => norm(x.name) === top);
  const actor = spec.actors?.find((x) => norm(x.name) === top);
  if (!system && !actor)
    throw new Error(
      `No top-level system or actor "${scope.split('/')[0]}". Systems: ${(spec.systems ?? []).map((x) => x.name).join(', ') || 'none'}`,
    );
  const touches = (p: string) => norm(p.split('/')[0]!) === top;
  return {
    ...(actor ? { actors: [actor] } : {}),
    ...(system ? { systems: [system] } : {}),
    connections: (spec.connections ?? []).filter((c) => touches(c.from) || touches(c.to)),
  } as unknown as T;
}

/**
 * Build the archlens MCP server: tools to read, search and change the model (including a
 * declarative, idempotent `sync_model`), resources with Markdown/JSON views, and agent prompts.
 * Tool definitions and answers are kept small: agents pay for every character, on every turn.
 */
export function createArchlensMcpServer(
  backend: McpBackend,
  options: ArchlensMcpOptions = {},
): McpServer {
  const product = options.name ?? 'archlens';
  const server = new McpServer(
    { name: product, version: options.version ?? MCP_SERVER_VERSION },
    `${product} holds a C4 architecture model (actors, systems, apps, stores, components, connections), its delivery (repositories, pipelines, environments) and infrastructure (hosts). Read with describe_landscape (use depth/scope on big landscapes), search_model and get_object; change with sync_model (declarative, idempotent) or the single-object tools. Refer to objects by path ("System/App"). People watching see your changes live. All your changes for one request become one history commit: pass commit_message to your last sync_model, or call finish_change when done.`,
  );

  /** Offers a tool, unless this caller's role does not allow it. */
  const tool = <S extends z.ZodRawShape>(
    name: string,
    config: ToolConfig<S>,
    run: (args: z.output<z.ZodObject<S>>) => Promise<ToolResult>,
  ) => {
    const needed: Permission = config.annotations?.readOnlyHint
      ? 'read'
      : LANDSCAPE_TOOLS.has(name)
        ? 'manageLandscapes'
        : 'edit';
    if (!options.can || options.can(needed)) server.registerTool(name, config, run);
  };

  async function landscape(ref?: string): Promise<Landscape> {
    const all = await backend.landscapes.list();
    const wanted = ref?.trim() || options.defaultLandscape?.trim();
    if (!wanted) {
      if (all.length === 1) return all[0]!;
      if (!all.length) throw new Error('There are no landscapes yet; call create_landscape.');
      throw new Error(
        `Several landscapes exist; pass "landscape": ${all.map((l) => `"${l.name}"`).join(', ')}`,
      );
    }
    const found =
      all.find((l) => l.id === wanted) ?? all.find((l) => norm(l.name) === norm(wanted));
    if (!found)
      throw new Error(
        `No landscape "${wanted}". Available: ${all.map((l) => `"${l.name}"`).join(', ') || 'none'}`,
      );
    return found;
  }
  const snapshotOf = async (ref?: string) => backend.landscapes.snapshot((await landscape(ref)).id);

  /** With no landscape named: the ones there are, for tools that can look in all of them. */
  const inScope = async (ref?: string) =>
    ref?.trim() || options.defaultLandscape?.trim()
      ? [await landscape(ref)]
      : await backend.landscapes.list();

  /**
   * The landscape a call is about. Without a name it is the only one in which `find` finds what the call names
   * (an object path usually says enough), so an agent need not ask for the list of landscapes first.
   */
  async function snapshotWith(
    ref: string | undefined,
    find: (s: LandscapeSnapshot) => unknown,
  ): Promise<LandscapeSnapshot> {
    const all = await inScope(ref);
    if (all.length < 2) return snapshotOf(ref);
    const found: LandscapeSnapshot[] = [];
    let problem: Error | undefined;
    for (const l of all) {
      const s = await backend.landscapes.snapshot(l.id);
      try {
        find(s);
        found.push(s);
      } catch (e) {
        // "Ambiguous in this landscape" helps more than "not in that one".
        if (!problem || /ambiguous|Several/.test((e as Error).message)) problem = e as Error;
      }
    }
    if (found.length === 1) return found[0]!;
    if (!found.length)
      throw /^No /.test(problem!.message)
        ? new Error(
            `${problem!.message.replace(/ in .*$|\.$/s, '')} in any landscape (${all.map((l) => l.name).join(', ')}). Use search_model to find it.`,
          )
        : problem!;
    throw new Error(
      `That is in several landscapes; pass "landscape": ${found.map((s) => `"${s.landscape.name}"`).join(', ')}`,
    );
  }

  // --- read tools ------------------------------------------------------------

  tool(
    'list_landscapes',
    {
      title: 'List landscapes',
      description:
        'List the landscapes (models). Not needed first: search_model looks in all, and tools find objects by name.',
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

  tool(
    'describe_landscape',
    {
      title: 'Describe a landscape',
      description:
        'Markdown view of a landscape. overview: object tree and connections (plus delivery and hosts when unscoped); delivery: repositories, pipelines, environments, what runs and talks to what; infrastructure: hosts and what runs where; resilience: single points of failure, apps without failover.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        view: z.enum(['overview', 'delivery', 'infrastructure', 'resilience']).optional(),
        scope: z
          .string()
          .optional()
          .describe('Overview of one object (path) and what is inside it'),
        depth: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Overview levels to show; 1 = top level with counts (start here when big)'),
        ids: IDS_ARG,
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, view, scope, depth, ids }) =>
      guard(async () => {
        const s = await (scope ? snapshotWith(l, (x) => findObject(x, scope)) : snapshotOf(l));
        if (view === 'delivery') return fit(deliveryMarkdown(computeDeliveryView(s)), '');
        if (view === 'infrastructure') return fit(infrastructureMarkdown(s), '');
        if (view === 'resilience') return fit(resilienceMarkdown(computeResilience(s)), '');
        const md = landscapeOverviewMarkdown(s, {
          withIds: ids,
          depth,
          scopeId: scope ? findObject(s, scope).id : undefined,
        });
        return fit(md, 'Use depth: 1 for the top level, then scope to one system.');
      }),
  );

  tool(
    'get_landscape_spec',
    {
      title: 'Get the model as a sync spec',
      description:
        'The current model as compact JSON in the format sync_model accepts: edit it and sync it back.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        scope: z
          .string()
          .optional()
          .describe('Only this top-level system or actor and its connections'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, scope }) =>
      guard(async () => {
        const full = await backend.landscapes.spec((await landscape(l)).id);
        const spec = scope ? scopeSpec(full, scope) : full;
        const out = compactJson(spec);
        if (out.length > MAX_ANSWER_CHARS)
          return text(
            `The spec is ${out.length} characters; ask for one system with scope. Top level: ${[
              ...(full.actors ?? []),
              ...(full.systems ?? []),
            ]
              .map((x) => x.name)
              .join(', ')}`,
          );
        return text(out);
      }),
  );

  tool(
    'analyze_impact',
    {
      title: 'What if it fails?',
      description:
        'Simulate a service (app, store, system) or host going down or slowing down: affected services with the dependency path, broken or degraded flows, affected people. Nested hosts fail with their parent; services also running on another host of the same environment only lose capacity.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        target: z.string().min(1).describe('Object path, host name, or id'),
        mode: z
          .enum(['down', 'slow'])
          .default('down')
          .describe('slow: high latency (asynchronous links absorb it)'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, target, mode }) =>
      guard(async () => {
        const hostIn = (x: LandscapeSnapshot) =>
          x.hosts.find((h) => h.id === target.trim()) ??
          x.hosts.find((h) => norm(h.name) === norm(target));
        const s = await snapshotWith(l, (x) => hostIn(x) ?? findObject(x, target));
        const host = hostIn(s);
        const t = host
          ? { kind: 'host' as const, id: host.id }
          : { kind: 'object' as const, id: findObject(s, target).id };
        return fit(impactMarkdown(computeImpact(s, t, mode)), '');
      }),
  );

  tool(
    'get_landscape_map',
    {
      title: 'Landscape map',
      description:
        'All landscapes and which system in one depends on which system in another, including connected archlens instances.',
      annotations: { readOnlyHint: true },
    },
    () =>
      guard(async () => {
        if (!backend.map) throw new Error('This archlens server does not provide a landscape map.');
        const m = await backend.map();
        return fit(landscapeMapMarkdown(buildLandscapeMap(m.local, m.remotes ?? [])), '');
      }),
  );

  tool(
    'search_model',
    {
      title: 'Search the model',
      description: 'Find objects by name, description, technology or tag; returns their paths.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        query: z.string().min(1),
        type: z.enum(OBJECT_TYPES).optional(),
        ids: IDS_ARG,
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, query, type, ids }) =>
      guard(async () => {
        // Every word must be there, in any order: "payment api" finds "API (payments)".
        const words = norm(query).split(/\s+/);
        const all = await inScope(l);
        const lines: string[] = [];
        for (const ls of all) {
          const s = await backend.landscapes.snapshot(ls.id);
          const index = indexById(s.objects);
          const hits = s.objects.filter((o) => {
            const about = norm([o.name, o.description, ...o.technologies, ...o.tags].join(' '));
            return (!type || o.type === type) && words.every((w) => about.includes(w));
          });
          if (hits.length && all.length > 1) lines.push(`In ${ls.name}:`);
          lines.push(
            ...hits.map(
              (o) =>
                `- ${pathOf(o, index)} (${o.type}${o.external ? ', external' : ''}${ids ? `, id: ${o.id}` : ''})${o.technologies.length ? ` [${o.technologies.join(', ')}]` : ''}`,
            ),
          );
        }
        if (!lines.length)
          return text(
            `No objects match "${query}"${all.length > 1 ? ` in any landscape (${all.map((x) => x.name).join(', ')})` : ''}.`,
          );
        return fit(lines.join('\n'), 'Search for something more specific, or pass type.');
      }),
  );

  tool(
    'get_object',
    {
      title: 'Get an object',
      description: 'An object with its children and its incoming and outgoing connections.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        object: z.string().describe('Path ("System/App"), unique name or id'),
        ids: IDS_ARG,
      },
      annotations: { readOnlyHint: true },
    },
    ({ landscape: l, object, ids }) =>
      guard(async () => {
        const s = await snapshotWith(l, (x) => findObject(x, object));
        const o = findObject(s, object);
        const index = indexById(s.objects);
        const p = (id: string) => (index.get(id) ? pathOf(index.get(id)!, index) : id);
        const id = <T extends object>(v: string, rest: T) => (ids ? { id: v, ...rest } : rest);
        return text(
          compactJson(
            id(o.id, {
              path: pathOf(o, index),
              type: o.type,
              external: o.external,
              description: o.description,
              technologies: o.technologies,
              tags: o.tags,
              links: o.links,
              ...(() => {
                const src = resolveSource(s, o.id, index);
                return src
                  ? { source: { repo: src.repo, ref: src.ref, path: src.path, from: src.from } }
                  : {};
              })(),
              children: s.objects
                .filter((c) => c.parentId === o.id)
                .map((c) => id(c.id, { name: c.name, type: c.type })),
              outgoing: s.connections
                .filter((c) => c.originId === o.id)
                .map((c) =>
                  id(c.id, {
                    to: p(c.targetId),
                    description: c.description,
                    technology: c.technology,
                  }),
                ),
              incoming: s.connections
                .filter((c) => c.targetId === o.id)
                .map((c) =>
                  id(c.id, {
                    from: p(c.originId),
                    description: c.description,
                    technology: c.technology,
                  }),
                ),
            }),
          ),
        );
      }),
  );

  // --- write tools -----------------------------------------------------------

  async function commit(landscapeId: string, name: string, message: string) {
    if (!backend.history) return 'This server keeps no history.';
    const c = await backend.history.finishAgentChange(landscapeId, message);
    return c
      ? `Committed ${c.shortId} to ${name}: ${c.message} (${c.changeCount} change(s)).`
      : `Nothing to commit in ${name}: no open change of yours.`;
  }

  tool(
    'sync_model',
    {
      title: 'Sync the model (declarative)',
      description: SYNC_DESCRIPTION,
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        spec: SyncSpecSchema,
        dry_run: z.boolean().optional().describe('Only return the plan'),
        prune: z
          .boolean()
          .optional()
          .describe(
            'Also delete children of listed systems/apps and connections between listed objects that the spec leaves out',
          ),
        commit_message: z
          .string()
          .max(500)
          .optional()
          .describe('One line (like a git commit message): applies and commits your whole change'),
      },
      advertise: {
        spec: {
          type: 'object',
          properties: Object.fromEntries(
            SPEC_LISTS.map((k) => [k, { type: 'array', items: { type: 'object' } }]),
          ),
        },
      },
      annotations: { idempotentHint: true, destructiveHint: false },
    },
    ({ landscape: l, spec, dry_run, prune, commit_message }) =>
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
        if (!dry_run && commit_message?.trim())
          lines.push('', await commit(target.id, target.name, commit_message.trim()));
        return fit(lines.join('\n'), '');
      }),
  );

  tool(
    'finish_change',
    {
      title: 'Finish (commit) your change',
      description:
        "Call once when the user's request is done (unless your last sync_model had commit_message): everything you changed in this landscape since then becomes one history commit with this message.",
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        message: z.string().max(500).describe('One line, like a git commit message'),
      },
      annotations: { idempotentHint: true, destructiveHint: false },
    },
    ({ landscape: l, message }) =>
      guard(async () => {
        const target = await landscape(l);
        return text(await commit(target.id, target.name, message));
      }),
  );

  tool(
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

  tool(
    'create_object',
    {
      title: 'Create an object',
      description:
        'Create one actor, system, app, store or component (apps/stores inside a system, components inside an app). Prefer sync_model for several changes.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        type: z.enum(OBJECT_TYPES),
        name: z.string().min(1).max(200),
        parent: z.string().optional().describe('Parent path'),
        ...ObjectFields,
      },
    },
    ({ landscape: l, parent, ...input }) =>
      guard(async () => {
        const s = await (parent ? snapshotWith(l, (x) => findObject(x, parent)) : snapshotOf(l));
        const parentId = parent ? findObject(s, parent).id : null;
        const r = await backend.objects.create(s.landscape.id, { ...input, parentId });
        return text(
          `Created ${r.data.object.type} "${r.data.object.name}" in landscape "${s.landscape.name}".`,
        );
      }),
  );

  tool(
    'update_object',
    {
      title: 'Update an object',
      description: 'Rename an object, change its fields or move it to another parent.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        object: z.string().describe('Path, unique name or id'),
        name: z.string().min(1).max(200).optional(),
        parent: z.string().optional().describe('New parent path ("" for top level)'),
        ...ObjectFields,
      },
    },
    ({ landscape: l, object, parent, ...patch }) =>
      guard(async () => {
        const s = await snapshotWith(l, (x) => findObject(x, object));
        const o = findObject(s, object);
        const input: Record<string, unknown> = Object.fromEntries(
          Object.entries(patch).filter(([, v]) => v !== undefined),
        );
        if (parent !== undefined) input.parentId = parent ? findObject(s, parent).id : null;
        const r = await backend.objects.update(o.id, input);
        return text(`Updated "${r.data.name}" in landscape "${s.landscape.name}".`);
      }),
  );

  tool(
    'create_connection',
    {
      title: 'Connect two objects',
      description: '`from` uses/calls `to`. Describe the purpose; put the protocol in technology.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        from: z.string().describe('Path'),
        to: z.string().describe('Path'),
        description: z.string().max(500).optional(),
        technology: z.string().max(200).optional(),
        direction: ConnectionDirectionSchema.optional(),
      },
    },
    ({ landscape: l, from, to, ...rest }) =>
      guard(async () => {
        const s = await snapshotWith(l, (x) => [findObject(x, from), findObject(x, to)]);
        await backend.connections.create(s.landscape.id, {
          originId: findObject(s, from).id,
          targetId: findObject(s, to).id,
          ...rest,
        });
        return text(`Connected ${from} -> ${to} in landscape "${s.landscape.name}".`);
      }),
  );

  tool(
    'update_connection',
    {
      title: 'Update a connection',
      description: 'Change the description, technology or direction of a connection.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        connection: z.string().describe('"From -> To" (paths) or id'),
        description: z.string().max(500).optional(),
        technology: z.string().max(200).optional(),
        direction: ConnectionDirectionSchema.optional(),
      },
    },
    ({ landscape: l, connection, ...patch }) =>
      guard(async () => {
        const s = await snapshotWith(l, (x) => findConnection(x, connection));
        const c = findConnection(s, connection);
        const input = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        await backend.connections.update(c.id, input);
        return text(`Connection updated in landscape "${s.landscape.name}".`);
      }),
  );

  tool(
    'delete',
    {
      title: 'Delete something',
      description:
        'Delete an object (with its children, connections and diagrams), a connection (also from flows), an environment or a pipeline.',
      inputSchema: {
        landscape: LANDSCAPE_ARG,
        kind: z.enum(['object', 'connection', 'environment', 'pipeline']),
        ref: z
          .string()
          .describe('Object path; connection "From -> To"; environment or pipeline name; or an id'),
      },
      annotations: { destructiveHint: true },
    },
    ({ landscape: l, kind, ref }) =>
      guard(async () => {
        const s = await snapshotOf(l);
        if (kind === 'object') {
          const o = findObject(s, ref);
          const r = await backend.objects.delete(o.id);
          return text(
            `Deleted "${o.name}" (${r.data.objectIds.length} object(s), ${r.data.connectionIds.length} connection(s)).`,
          );
        }
        if (kind === 'connection') {
          await backend.connections.delete(findConnection(s, ref).id);
          return text('Connection deleted.');
        }
        const list = kind === 'environment' ? s.environments : s.pipelines;
        const item = list.find((x) => x.id === ref.trim() || norm(x.name) === norm(ref));
        if (!item)
          throw new Error(
            `No ${kind} "${ref}". There are: ${list.map((x) => x.name).join(', ') || 'none'}`,
          );
        await (kind === 'environment' ? backend.environments : backend.pipelines).delete(item.id);
        return text(`Deleted ${kind} ${item.name}.`);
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
    async () => SYNC_FORMAT_GUIDE,
  );

  server.registerResource(
    'landscapes',
    'archlens://landscapes',
    { title: 'Landscapes', description: 'All landscapes', mimeType: 'application/json' },
    async () => JSON.stringify(await backend.landscapes.list(), null, 2),
  );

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
    server.registerTemplate(
      `landscape-${suffix}`,
      `archlens://landscapes/{id}/${suffix}`,
      { title: `Landscape ${suffix}`, description, mimeType },
      {
        list: async () =>
          (await backend.landscapes.list()).map((l) => ({
            id: l.id,
            name: `${l.name} (${suffix})`,
          })),
        read,
      },
    );
  }

  // --- prompts -------------------------------------------------------------

  for (const [task, meta] of Object.entries(AGENT_TASKS) as [
    AgentTask,
    (typeof AGENT_TASKS)[AgentTask],
  ][]) {
    server.registerPrompt(task, {
      title: meta.title,
      description: meta.description,
      arguments: {
        landscape: 'Landscape id or name',
        focus: 'Optional focus, e.g. "only the payments service"',
      },
      text: async ({ landscape: l, focus }) => {
        // Without one that is found, the agent can still pick it.
        const found = await landscape(l).catch(() => null);
        return buildAgentPrompt({
          task,
          mode: 'mcp',
          landscapeName: found?.name ?? l ?? 'the landscape',
          landscapeId: found?.id ?? l,
          focus,
          productName: product,
        });
      },
    });
  }

  return server;
}
