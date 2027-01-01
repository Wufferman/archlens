/**
 * The server's side of the Model Context Protocol (https://modelcontextprotocol.io), as far as archlens needs it:
 * tools, resources and prompts, answered one message at a time. It keeps no sessions and starts no messages itself,
 * so a transport only has to pass JSON along: see `serveStdio` and the server's POST /mcp.
 */
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { leanSchema, type Json } from './lean-schema';

/** Newest first. A client that asks for one we do not know gets the newest, and decides. */
export const PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
];

const CODES = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
};

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

type Id = string | number;
export interface RpcAnswer {
  jsonrpc: '2.0';
  id: Id | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const failure = (id: Id | null, code: number, message: string): RpcAnswer => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

const MessageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

/** "Invalid input: expected string at spec.systems[0].name", one line for each problem. */
const problems = (e: z.ZodError) =>
  e.issues
    .map((i) => {
      const at = i.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('');
      return at ? `${i.message} at ${at.replace(/^\./, '')}` : i.message;
    })
    .join('\n');

function check<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new RpcError(CODES.invalidParams, `Invalid ${what}: ${problems(r.error)}`);
  return r.data;
}

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}
export interface ToolConfig<S extends z.ZodRawShape> {
  title: string;
  description: string;
  inputSchema?: S;
  /** Arguments whose advertised schema is this instead: when the description says it in far fewer words. */
  advertise?: Record<string, Json>;
  annotations?: { readOnlyHint?: boolean; idempotentHint?: boolean; destructiveHint?: boolean };
}
interface Tool extends ToolConfig<z.ZodRawShape> {
  schema: z.ZodObject;
  run: (args: never) => Promise<ToolResult>;
}

function advertised(t: Tool): Json {
  const schema = leanSchema(
    z.toJSONSchema(t.schema, { target: 'draft-7', io: 'input' }) as unknown as Json,
  ) as { properties?: Record<string, Json> };
  return (
    t.advertise ? { ...schema, properties: { ...schema.properties, ...t.advertise } } : schema
  ) as Json;
}

export interface ResourceConfig {
  title: string;
  description: string;
  mimeType: string;
}
interface Resource extends ResourceConfig {
  name: string;
  uri: string;
  read: () => Promise<string>;
}
interface Template extends ResourceConfig {
  name: string;
  /** With one `{id}` in it. */
  uriTemplate: string;
  list: () => Promise<{ id: string; name: string }[]>;
  read: (id: string) => Promise<string>;
}

interface Prompt {
  title: string;
  description: string;
  arguments: Record<string, string>;
  text: (args: Record<string, string | undefined>) => Promise<string>;
}

type Params = Record<string, unknown>;

export class McpServer {
  private readonly tools = new Map<string, Tool>();
  private readonly resources: Resource[] = [];
  private readonly templates: Template[] = [];
  private readonly prompts = new Map<string, Prompt>();

  constructor(
    private readonly info: { name: string; version: string },
    private readonly instructions: string,
  ) {}

  registerTool<S extends z.ZodRawShape>(
    name: string,
    config: ToolConfig<S>,
    run: (args: z.output<z.ZodObject<S>>) => Promise<ToolResult>,
  ) {
    this.tools.set(name, { ...config, schema: z.object(config.inputSchema ?? {}), run });
  }

  registerResource(name: string, uri: string, config: ResourceConfig, read: Resource['read']) {
    this.resources.push({ name, uri, ...config, read });
  }

  registerTemplate(
    name: string,
    uriTemplate: string,
    config: ResourceConfig,
    from: Pick<Template, 'list' | 'read'>,
  ) {
    this.templates.push({ name, uriTemplate, ...config, ...from });
  }

  /** `arguments` maps the names of the (optional, text) arguments to what they mean. */
  registerPrompt(name: string, prompt: Prompt) {
    this.prompts.set(name, prompt);
  }

  private readonly methods: Record<string, (params: Params) => unknown> = {
    initialize: (params) => {
      const { protocolVersion } = check(
        z.object({ protocolVersion: z.string() }),
        params,
        'parameters',
      );
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(protocolVersion)
          ? protocolVersion
          : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: this.info,
        instructions: this.instructions,
      };
    },
    ping: () => ({}),

    'tools/list': () => ({
      tools: [...this.tools].map(([name, t]) => ({
        name,
        title: t.title,
        description: t.description,
        inputSchema: advertised(t),
        annotations: t.annotations,
      })),
    }),
    // What is wrong with a call is an answer for the agent, which can then do it right; not a protocol error.
    'tools/call': async (params) => {
      const call = check(
        z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) }),
        params,
        'parameters',
      );
      try {
        const tool = this.tools.get(call.name);
        if (!tool) throw new Error(`Tool ${call.name} not found`);
        return await tool.run(
          check(tool.schema, call.arguments, `arguments for tool ${call.name}`) as never,
        );
      } catch (e) {
        return { content: [{ type: 'text', text: (e as Error).message }], isError: true };
      }
    },

    'resources/list': async () => ({
      resources: [
        ...this.resources.map(({ read: _, ...r }) => r),
        ...(
          await Promise.all(
            this.templates.map(async ({ list, read: _, uriTemplate, name: _name, ...t }) =>
              (await list()).map((x) => ({
                ...t,
                uri: uriTemplate.replace('{id}', x.id),
                name: x.name,
              })),
            ),
          )
        ).flat(),
      ],
    }),
    'resources/templates/list': () => ({
      resourceTemplates: this.templates.map(({ list: _, read: _read, ...t }) => t),
    }),
    'resources/read': async (params) => {
      const { uri } = check(z.object({ uri: z.string() }), params, 'parameters');
      const answer = (mimeType: string, text: string) => ({ contents: [{ uri, mimeType, text }] });
      const resource = this.resources.find((r) => r.uri === uri);
      if (resource) return answer(resource.mimeType, await resource.read());
      for (const t of this.templates) {
        const [before, after] = t.uriTemplate.split('{id}') as [string, string];
        const id = uri.slice(before.length, uri.length - after.length);
        if (uri === before + id + after && /^[^/]+$/.test(id))
          return answer(t.mimeType, await t.read(id));
      }
      throw new RpcError(CODES.invalidParams, `Resource ${uri} not found`);
    },

    'prompts/list': () => ({
      prompts: [...this.prompts].map(([name, p]) => ({
        name,
        title: p.title,
        description: p.description,
        arguments: Object.entries(p.arguments).map(([arg, description]) => ({
          name: arg,
          description,
          required: false,
        })),
      })),
    }),
    'prompts/get': async (params) => {
      const get = check(
        z.object({ name: z.string(), arguments: z.record(z.string(), z.string()).default({}) }),
        params,
        'parameters',
      );
      const prompt = this.prompts.get(get.name);
      if (!prompt) throw new RpcError(CODES.invalidParams, `Prompt ${get.name} not found`);
      const text = await prompt.text(get.arguments);
      return { messages: [{ role: 'user', content: { type: 'text', text } }] };
    },
  };

  /** Answers one message, or several in one array; null when there is nothing to answer (a notification). */
  async handle(body: unknown): Promise<RpcAnswer | RpcAnswer[] | null> {
    if (!Array.isArray(body)) return this.answer(body);
    const answers = (await Promise.all(body.map((m) => this.answer(m)))).filter((a) => a !== null);
    return answers.length ? answers : null;
  }

  private async answer(body: unknown): Promise<RpcAnswer | null> {
    const parsed = MessageSchema.safeParse(body);
    const message = parsed.data;
    if (!message || (!message.method && message.result === undefined && !message.error))
      return failure(null, CODES.invalidRequest, 'This is not a JSON-RPC 2.0 message');
    const { id, method, params = {} } = message;
    // A notification, or an answer to a question we never ask.
    if (id === undefined || !method) return null;
    const run = Object.hasOwn(this.methods, method) ? this.methods[method] : undefined;
    if (!run) return failure(id, CODES.methodNotFound, 'Method not found');
    try {
      return { jsonrpc: '2.0', id, result: await run(params) };
    } catch (e) {
      return failure(id, e instanceof RpcError ? e.code : CODES.internal, (e as Error).message);
    }
  }
}

/** Talks to the program that started this one: a message on each line of standard input and output. */
export function serveStdio(
  server: McpServer,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
) {
  const send = (answer: unknown) => output.write(`${JSON.stringify(answer)}\n`);
  createInterface({ input }).on('line', (line) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return send(failure(null, CODES.parse, 'This is not JSON'));
    }
    void server.handle(message).then((answer) => answer && send(answer));
  });
}
