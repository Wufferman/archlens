import type { McpServer } from '../src';

/** An MCP client that calls the server directly, sending and getting only what survives as JSON. */
export function clientOf(server: McpServer) {
  let id = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests look into the answers as they are
  return async function request(method: string, params?: object): Promise<any> {
    const message = JSON.parse(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }));
    const answer = JSON.parse(JSON.stringify(await server.handle(message)));
    if (answer.id !== id) throw new Error('The answer has another id');
    if (answer.error) throw new Error(answer.error.message);
    return answer.result;
  };
}
