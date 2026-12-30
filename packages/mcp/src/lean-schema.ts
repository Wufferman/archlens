import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/** Keywords that only validate; the server checks them, the agent does not need to read them. */
const VALIDATION_ONLY = new Set([
  '$schema',
  'additionalProperties',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'format',
]);

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function pointer(root: Json, ref: string): Json | undefined {
  let node: Json | undefined = root;
  for (const raw of ref.replace(/^#\/?/, '').split('/')) {
    if (!raw) continue;
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!node || typeof node !== 'object' || Array.isArray(node)) return undefined;
    node = (node as Record<string, Json>)[key];
  }
  return node;
}

/**
 * A JSON Schema without validation-only keywords, with `$ref`s inlined when the target is
 * smaller than the reference itself (zod-to-json-schema writes long refs for repeated strings).
 */
export function leanSchema(schema: Json, root: Json = schema, depth = 0): Json {
  if (Array.isArray(schema)) return schema.map((x) => leanSchema(x, root, depth));
  if (!schema || typeof schema !== 'object') return schema;
  const ref = schema.$ref;
  if (typeof ref === 'string' && depth < 8) {
    const target = pointer(root, ref);
    if (target !== undefined) {
      const inlined = leanSchema(target, root, depth + 1);
      if (JSON.stringify(inlined).length <= JSON.stringify(schema).length) return inlined;
    }
  }
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (VALIDATION_ONLY.has(k)) continue;
    // A list of property names is data, not keywords: keep every one.
    out[k] =
      k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).map(([p, s]) => [p, leanSchema(s, root, depth)]))
        : leanSchema(v, root, depth);
  }
  return out;
}

type Handler = (
  request: unknown,
  extra: unknown,
) => Promise<{ tools: { inputSchema: Json; execution?: { taskSupport?: string } }[] }>;

/** Make the server's tools/list answer use lean input schemas. */
export function leanToolSchema(server: McpServer) {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, Handler> })
    ._requestHandlers;
  const list = handlers?.get('tools/list');
  if (!handlers || !list) return; // no tools (or an SDK that changed): leave it as is
  handlers.set('tools/list', async (request, extra) => {
    const r = await list(request, extra);
    return {
      ...r,
      tools: r.tools.map(({ execution, ...t }) => ({
        ...t,
        // "forbidden" is what no `execution` means: 40 characters a tool that every agent reads for nothing.
        ...(execution && execution.taskSupport !== 'forbidden' ? { execution } : {}),
        inputSchema: leanSchema(t.inputSchema),
      })),
    };
  });
}
