# AI agents and MCP

archlens is built so that an AI coding agent working in your repository can keep the architecture
model up to date. Everything goes through one declarative, idempotent operation, **sync**. The
agent describes what it sees as JSON, archlens matches it by name, and it creates or updates only
what differs. Running it twice changes nothing.

There are two ways to use it.

## 1. The AI assistant in the app (no setup)

Click **✦ AI** in the editor or the delivery view.

1. **Prompt**: pick a task (_Document this codebase_, _Map CI/CD and environments_, _Review the
   architecture_), optionally add a focus, and copy the prompt. It contains the format guide and the
   current model, so the agent reuses existing names. Paste it into any agent that can see your
   code (Claude Code, Cursor, Copilot Chat…).
2. **Apply answer**: paste the agent's reply (a JSON block). **Preview changes** shows exactly what
   will be added (`+`), changed (`~`) or removed (`-`), plus warnings. Then **Apply** it.

This works in the static demo too. Nothing is sent anywhere by archlens itself.

## 2. MCP (the agent updates the model directly)

A self-hosted archlens serves MCP over Streamable HTTP at **`/mcp`** (for example
`http://localhost:8080/mcp`).

```bash
claude mcp add --transport http archlens http://localhost:8080/mcp
```

Cursor, VS Code and other clients (`mcp.json`):

```json
{ "mcpServers": { "archlens": { "url": "http://localhost:8080/mcp" } } }
```

For clients that only start local commands (stdio), use the bundled stdio server inside the
container:

```json
{
  "mcpServers": {
    "archlens": {
      "command": "docker",
      "args": [
        "compose",
        "-f",
        "/path/to/archlens/docker-compose.yml",
        "exec",
        "-T",
        "server",
        "node",
        "dist/mcp.js"
      ]
    }
  }
}
```

Or from a checkout: `ARCHLENS_URL=http://localhost:8080 pnpm --filter @archlens/mcp start`.

### Tools

| Tool                                     | What it does                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_landscapes`, `create_landscape`    | Find or create a model                                                                                                                       |
| `describe_landscape`                     | Markdown views: `overview` (object tree and connections; `depth` and `scope` for big landscapes), `delivery`, `infrastructure`, `resilience` |
| `get_landscape_spec`                     | The model in sync format, compact (read, edit, sync back); `scope` for one system                                                            |
| `sync_model`                             | Declarative, idempotent sync; `commit_message` commits in the same call; `dry_run` and opt-in `prune`                                        |
| `search_model`, `get_object`             | Find objects; one object with children and in/out connections                                                                                |
| `analyze_impact`                         | What if a service or host goes down or slows down                                                                                            |
| `create_object`, `update_object`         | Single-object edits (by path such as `Webshop/API`, unique name, or id)                                                                      |
| `create_connection`, `update_connection` | Single-connection edits (a connection is named `"From -> To"`, or by id)                                                                     |
| `delete`                                 | Delete an object, connection, environment or pipeline                                                                                        |
| `get_landscape_map`                      | All landscapes and the links between them                                                                                                    |
| `finish_change`                          | Name and close the agent's commit (when the last `sync_model` had no `commit_message`)                                                       |

**Choosing the landscape.** Most tools take a `landscape`, needed only when it is unclear:
`search_model` looks in all of them, and a tool that names an object finds the landscape that has it
(it asks when several do; `delete` and new top-level objects always need it with several landscapes).
To work in one, set it for the connection: `X-Archlens-Landscape: Webshop` (or `/mcp?landscape=Webshop`)
over HTTP, or `ARCHLENS_LANDSCAPE=Webshop` for the stdio server.

**Kept small on purpose.** Agents pay for the tool list on every turn and for every answer, so
answers use paths instead of ids (pass `ids: true` when you want them), JSON is compact, the
schemas the agent sees leave out validation-only keywords (the server still validates),
`sync_model` lists its fields in words instead of a nested schema, and an
answer over 50,000 characters is cut with a hint to narrow it (`depth: 1`, then `scope`). Measure
with `pnpm --filter @archlens/server bench:mcp`. Full JSON backups are in the app and the REST API
(`GET /api/landscapes/:id/export`), not in MCP.

**Resources:** `archlens://docs/sync-format`, `archlens://landscapes`, and per landscape
`archlens://landscapes/{id}/overview`, `…/spec`, `…/delivery` and `…/infrastructure`.

**Prompts:** `document_codebase`, `update_delivery`, `map_infrastructure`, `review_architecture`. These are the same
texts the in-app assistant generates.

### Watching an agent work, and one commit per request

People who have the landscape open see an agent's changes **live, step by step**: each system,
app, store and connection appears in turn (parents first, with its place on the diagrams) and is
briefly highlighted, an "✦ AI agent editing 3/12" badge shows progress next to the avatars, and
the view zooms out to show everything when the agent pauses. A change is still saved at once, in
one transaction: only the playback to the screens is spread out (150 ms per step, at most 40
steps), so a failed or interrupted change never leaves half a model behind.

In the [history](history.md), everything an agent changes while working on one request becomes
**one commit**, by "AI agent": its calls keep adding to that commit until it passes a
`commit_message` to `sync_model` or calls `finish_change` (the server's MCP instructions ask
agents to), a person
changes the landscape in between, or it has been quiet for 10 minutes. Reverting that commit
undoes the whole request.

Agents are recognised as such when they use `/mcp`, the API with `MCP_TOKEN`, or the stand-alone
stdio server (which sends `x-archlens-agent: 1`; only believed while nobody is signed in).

### Security

Through Atrium an agent acts as the person who connected it, with their archlens role: a viewer gets
only the tools that read, a developer may also edit, and only an architect or administrator can create
landscapes. Calling a tool the role does not have is refused, and a changed role counts at once.

Directly, with sign-in on, `/mcp` needs `MCP_TOKEN`, whose role is `MCP_TOKEN_ROLE`. With sign-in off it
has the same access as the REST API: anyone who can reach the server can edit the model. Set `MCP_TOKEN` (16+ characters) to require `Authorization: Bearer <token>` on `/mcp`, or
`MCP_ENABLED=false` to turn it off. Put archlens behind your usual authenticating proxy when it is
exposed beyond your network.

## The sync format

See `archlens://docs/sync-format` or `SYNC_FORMAT_GUIDE` in `packages/model/src/ai.ts`. In short:

```json
{
  "actors": [{ "name": "Customer" }],
  "systems": [
    {
      "name": "Webshop",
      "apps": [
        { "name": "API", "technologies": ["Node.js"], "components": [{ "name": "Orders" }] },
        { "name": "Order DB", "type": "store", "technologies": ["PostgreSQL"] }
      ]
    },
    { "name": "Stripe", "external": true }
  ],
  "connections": [
    { "from": "Webshop/API", "to": "Stripe", "description": "Charges cards", "technology": "HTTPS" }
  ],
  "environments": [{ "name": "Staging" }, { "name": "Production" }],
  "pipelines": [
    {
      "name": "API CI/CD",
      "repository": "https://github.com/acme/webshop",
      "provider": "GitHub Actions",
      "ships": ["Webshop/API"],
      "stages": [
        { "name": "Build" },
        { "name": "Deploy", "environment": "Staging" },
        { "name": "Release", "environment": "Production", "manual": true }
      ]
    }
  ],
  "deployments": [
    { "environment": "Staging", "object": "Stripe", "url": "https://sandbox.stripe.example" }
  ]
}
```

The REST equivalents are `GET /api/landscapes/:id/spec` and
`POST /api/landscapes/:id/sync` with body `{ "spec": …, "dryRun": true, "prune": false }`.
