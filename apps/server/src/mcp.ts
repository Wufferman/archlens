import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Services } from '@archlens/core';
import type { McpBackend } from '@archlens/mcp';
import type * as McpTools from '@archlens/mcp';
import type * as McpHttp from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { can, type Role } from '@archlens/model';

/** Header values are ASCII: names with other characters arrive URI-encoded. */
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '');
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** The MCP SDK and tools, loaded at the first MCP request: an archlens nobody's agent uses saves the memory. */
let mcpModules: Promise<[typeof McpTools, typeof McpHttp]> | undefined;
const loadMcp = () =>
  (mcpModules ??= Promise.all([
    import('@archlens/mcp'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
  ]));

/**
 * MCP over Streamable HTTP at POST /mcp, stateless: every request gets a fresh MCP server bound to
 * the same core services, so it scales like the REST API and needs no session store.
 */
export function registerMcpRoute(
  app: FastifyInstance,
  services: Services,
  options: {
    token?: string;
    name?: string;
    requireToken?: boolean;
    /** The landscape map, with connected instances. */
    map?: McpBackend['map'];
    /** Atrium's MCP gateway: the role a valid Atrium token gives, or null (then MCP_TOKEN applies). */
    atriumRole?: (authorization: string | undefined) => Promise<Role | null>;
  },
) {
  const deny = (reply: FastifyReply) =>
    reply
      .status(401)
      .header('www-authenticate', 'Bearer')
      .send({ error: 'UNAUTHORIZED', message: 'MCP endpoint requires a bearer token' });

  app.post('/mcp', async (req, reply) => {
    // A person, through Atrium's MCP gateway, with their archlens role.
    const viaAtrium = options.atriumRole
      ? await options.atriumRole(req.headers.authorization)
      : null;
    // Otherwise, with sign-in enabled the endpoint is never open: it needs MCP_TOKEN.
    if (!viaAtrium && options.requireToken && !options.token)
      return reply.status(401).send({
        error: 'UNAUTHORIZED',
        message: 'Sign-in is enabled: set MCP_TOKEN on the server to use the MCP endpoint',
      });
    if (!viaAtrium && options.token && !tokenMatches(req.headers.authorization, options.token))
      return deny(reply);
    const backend: McpBackend = {
      ...services,
      map: options.map ?? (async () => ({ local: await services.workspace() })),
    };
    // Only the tools the caller's role allows (the API token has MCP_TOKEN_ROLE).
    const role = viaAtrium ?? req.role ?? 'admin';
    // The landscape to use when a call names none: `X-Archlens-Landscape` or `/mcp?landscape=`.
    const query = req.query as { landscape?: unknown };
    const header = req.headers['x-archlens-landscape'];
    const fallback =
      (typeof header === 'string' ? header : undefined) ??
      (typeof query.landscape === 'string' ? query.landscape : undefined);
    const [{ createArchlensMcpServer }, { StreamableHTTPServerTransport }] = await loadMcp();
    const server = createArchlensMcpServer(backend, {
      name: options.name,
      can: (permission) => can(role, permission),
      defaultLandscape: fallback ? safeDecode(fallback).slice(0, 200) : undefined,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });

  // Stateless server: no SSE stream to resume and no session to delete.
  const notAllowed = { error: 'METHOD_NOT_ALLOWED', message: 'Use POST for MCP requests' };
  app.get('/mcp', (_req, reply) => reply.status(405).header('allow', 'POST').send(notAllowed));
  app.delete('/mcp', (_req, reply) => reply.status(405).header('allow', 'POST').send(notAllowed));
}
