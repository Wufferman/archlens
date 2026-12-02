import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Services } from '@archlens/core';
import { createArchlensMcpServer } from '@archlens/mcp';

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
  options: { token?: string; name?: string },
) {
  const deny = (reply: FastifyReply) =>
    reply
      .status(401)
      .header('www-authenticate', 'Bearer')
      .send({ error: 'UNAUTHORIZED', message: 'MCP endpoint requires a bearer token' });

  app.post('/mcp', async (req, reply) => {
    if (options.token && !tokenMatches(req.headers.authorization, options.token))
      return deny(reply);
    const server = createArchlensMcpServer(services, { name: options.name });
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
