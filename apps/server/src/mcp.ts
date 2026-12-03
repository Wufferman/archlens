import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Services } from '@archlens/core';
import { createArchlensMcpServer, type McpBackend } from '@archlens/mcp';
import { can } from '@archlens/model';

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '');
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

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
  },
) {
  const deny = (reply: FastifyReply) =>
    reply
      .status(401)
      .header('www-authenticate', 'Bearer')
      .send({ error: 'UNAUTHORIZED', message: 'MCP endpoint requires a bearer token' });

  app.post('/mcp', async (req, reply) => {
    // With sign-in enabled the endpoint is never open: it needs MCP_TOKEN.
    if (options.requireToken && !options.token)
      return reply.status(401).send({
        error: 'UNAUTHORIZED',
        message: 'Sign-in is enabled: set MCP_TOKEN on the server to use the MCP endpoint',
      });
    if (options.token && !tokenMatches(req.headers.authorization, options.token))
      return deny(reply);
    const backend: McpBackend = {
      ...services,
      map: options.map ?? (async () => ({ local: await services.workspace() })),
    };
    // Only the tools the caller's role allows (the API token has MCP_TOKEN_ROLE).
    const role = req.role ?? 'admin';
    const server = createArchlensMcpServer(backend, {
      name: options.name,
      can: (permission) => can(role, permission),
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
