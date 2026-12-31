import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Services } from '@archlens/core';
import type { McpBackend } from '@archlens/mcp';
import type * as McpTools from '@archlens/mcp';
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

/** The MCP tools, loaded at the first MCP request: an archlens nobody's agent uses saves the memory. */
let mcpModule: Promise<typeof McpTools> | undefined;
const loadMcp = () => (mcpModule ??= import('@archlens/mcp'));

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
    // JSON only: a web page can send other types here without the browser asking this server first.
    if (!req.headers['content-type']?.startsWith('application/json'))
      return reply.status(415).send({
        error: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/json',
      });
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
    const { createArchlensMcpServer, PROTOCOL_VERSIONS } = await loadMcp();
    const version = req.headers['mcp-protocol-version'];
    if (version !== undefined && !PROTOCOL_VERSIONS.includes(String(version)))
      return reply.status(400).send({
        error: 'BAD_REQUEST',
        message: `Unsupported MCP-Protocol-Version. Supported: ${PROTOCOL_VERSIONS.join(', ')}`,
      });
    const server = createArchlensMcpServer(backend, {
      name: options.name,
      can: (permission) => can(role, permission),
      defaultLandscape: fallback ? safeDecode(fallback).slice(0, 200) : undefined,
    });
    const answer = await server.handle(req.body);
    // Only notifications: nothing to say.
    if (!answer) return reply.status(202).send();
    return reply.status('id' in answer && answer.id === null ? 400 : 200).send(answer);
  });

  // Stateless server: no SSE stream to resume and no session to delete.
  const notAllowed = { error: 'METHOD_NOT_ALLOWED', message: 'Use POST for MCP requests' };
  app.get('/mcp', (_req, reply) => reply.status(405).header('allow', 'POST').send(notAllowed));
  app.delete('/mcp', (_req, reply) => reply.status(405).header('allow', 'POST').send(notAllowed));
}
