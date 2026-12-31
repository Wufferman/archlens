import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { McpServer, serveStdio } from '../src';

function server() {
  const s = new McpServer({ name: 'test', version: '1' }, 'Be nice');
  s.registerTool(
    'twice',
    { title: 'Twice', description: 'Doubles', inputSchema: { n: z.number() } },
    async ({ n }) => ({ content: [{ type: 'text', text: String(n * 2) }] }),
  );
  return s;
}
const ask = (method: string, params?: object, id: unknown = 1) =>
  server().handle({ jsonrpc: '2.0', id, method, params });

describe('MCP messages', () => {
  it('agrees on a version it knows, and offers its newest otherwise', async () => {
    expect(await ask('initialize', { protocolVersion: '2025-06-18' })).toMatchObject({
      result: { protocolVersion: '2025-06-18', instructions: 'Be nice' },
    });
    expect(await ask('initialize', { protocolVersion: '1999-01-01' })).toMatchObject({
      result: { protocolVersion: '2025-11-25' },
    });
  });

  it('tells the agent what is wrong with a call', async () => {
    expect(await ask('tools/call', { name: 'twice', arguments: { n: 'x' } })).toMatchObject({
      result: { isError: true, content: [{ text: expect.stringContaining('at n') }] },
    });
    expect(await ask('tools/call', { name: 'nope' })).toMatchObject({ result: { isError: true } });
  });

  it('answers errors with their code, and never a notification', async () => {
    expect(await ask('nope')).toMatchObject({ id: 1, error: { code: -32601 } });
    expect(await ask('constructor')).toMatchObject({ error: { code: -32601 } });
    expect(await ask('resources/read', {})).toMatchObject({ error: { code: -32602 } });
    expect(await ask('ping', undefined, null)).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await server().handle('hello')).toMatchObject({ error: { code: -32600 } });
    expect(
      await server().handle({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toBeNull();
  });

  it('answers several messages at once', async () => {
    const ping = { jsonrpc: '2.0', id: 'a', method: 'ping' };
    const note = { jsonrpc: '2.0', method: 'notifications/cancelled' };
    expect(await server().handle([ping, note, { ...ping, id: 'b' }])).toEqual([
      { jsonrpc: '2.0', id: 'a', result: {} },
      { jsonrpc: '2.0', id: 'b', result: {} },
    ]);
    expect(await server().handle([note])).toBeNull();
  });

  it('talks over standard input and output, a message on each line', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    serveStdio(server(), input, output);
    const next = () =>
      new Promise<string>((resolve) => output.once('data', (d) => resolve(`${d}`)));
    const answer = next();
    input.write('{"jsonrpc":"2.0","id":7,"meth');
    input.write('od":"ping"}\n');
    expect(await answer).toBe('{"jsonrpc":"2.0","id":7,"result":{}}\n');
    const wrong = next();
    input.write('not json\n');
    expect(JSON.parse(await wrong)).toMatchObject({ error: { code: -32700 } });
  });
});
