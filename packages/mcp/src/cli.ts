#!/usr/bin/env node
/**
 * Stand-alone archlens MCP server over stdio, for MCP clients that launch a local command
 * (Claude Desktop, Cursor, Claude Code, …). It talks to a running archlens server over its REST API:
 *
 *   ARCHLENS_URL=http://localhost:8080 archlens-mcp
 *
 * Environment: ARCHLENS_URL (default http://localhost:8080), ARCHLENS_TOKEN or MCP_TOKEN (bearer
 * token; required when sign-in is enabled, also works for a proxy in front of archlens),
 * ARCHLENS_NAME (server name shown to the client), ARCHLENS_LANDSCAPE (landscape id or name used
 * when a tool call names none).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createArchlensMcpServer, createHttpBackend } from './index';

const baseUrl = process.env.ARCHLENS_URL || 'http://localhost:8080';
const backend = createHttpBackend({
  baseUrl,
  token: process.env.ARCHLENS_TOKEN || process.env.MCP_TOKEN || undefined,
});
const server = createArchlensMcpServer(backend, {
  name: process.env.ARCHLENS_NAME || undefined,
  defaultLandscape: process.env.ARCHLENS_LANDSCAPE || undefined,
});
await server.connect(new StdioServerTransport());
// stdout is the protocol channel: log to stderr only.
console.error(`archlens MCP server (stdio) using ${baseUrl}`);
