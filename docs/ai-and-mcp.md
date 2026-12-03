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

| Tool                                                          | What it does                                                               |
| ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `list_landscapes`, `create_landscape`                         | Find or create a model                                                     |
| `describe_landscape`                                          | Markdown overview: object tree with ids, connections, delivery             |
| `get_landscape_spec`                                          | The model in sync format (read, edit, sync back)                           |
| `sync_model`                                                  | Declarative, idempotent sync with `dry_run` and opt-in `prune`             |
| `search_model`, `get_object`                                  | Find objects; one object with children and in/out connections              |
| `get_delivery`                                                | Repositories, pipelines, environments, what runs where, what talks to what |
| `get_infrastructure`                                          | Hosts (servers, NAS, clusters, Docker, hosting) and what runs on each      |
| `analyze_impact`                                              | What if a service or host goes down or slows down                          |
| `resilience_report`                                           | Single points of failure, apps without failover, unplaced apps             |
| `create_object`, `update_object`, `delete_object`             | Single-object edits (by id, path such as `Webshop/API`, or name)           |
| `create_connection`, `update_connection`, `delete_connection` | Single-connection edits                                                    |
| `delete_environment`, `delete_pipeline`                       | Delivery clean-up                                                          |
| `export_landscape`                                            | Full JSON backup                                                           |
| `finish_change`                                               | Name and close the agent's commit in the history (call once per request)   |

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
**one commit**, by "AI agent": its calls keep adding to that commit until it calls
`finish_change` with a one-line message (the server's MCP instructions ask agents to), a person
changes the landscape in between, or it has been quiet for 10 minutes. Reverting that commit
undoes the whole request.

Agents are recognised as such when they use `/mcp`, the API with `MCP_TOKEN`, or the stand-alone
stdio server (which sends `x-archlens-agent: 1`; only believed while nobody is signed in).

### Security

The MCP endpoint has the same access as the REST API: anyone who can reach the server can edit the
model. Set `MCP_TOKEN` (16+ characters) to require `Authorization: Bearer <token>` on `/mcp`, or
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
