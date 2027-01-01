# archlens

**[▶ Try the live demo](https://wufferman.github.io/archlens/)**. It runs entirely in your
browser; nothing to install, and nothing leaves your machine. Besides a small webshop, the demo
has **Retail Group**, a large landscape (25 systems, 116 objects, 160+ connections, 72 diagrams,
six environments, 26 pipelines and 25 hosts) to see how archlens handles a complex one.

archlens is an open-source, self-hosted tool for interactive [C4](https://c4model.com)
architecture models, an alternative to IcePanel. The **model is the source of truth**: diagrams
are views of it. Rename a service once and every diagram updates. Zoom from the system context into
apps and into components. Connections drawn deep inside a system are lifted to the right level
automatically. Add the delivery side (repositories, CI/CD pipelines, environments and what each
environment talks to), where every app actually runs (servers, NAS, clusters, Docker, IIS web
hotels), and what breaks when one of them goes down. Let AI agents keep it all in sync with your
code over MCP.

![Context diagram](docs/screenshots/full-stack-context.png)

| Drill down into a system                                          | Delivery: what runs where and what it talks to                |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| ![App diagram](docs/screenshots/full-stack-app-diagram.png)       | ![Delivery](docs/screenshots/full-stack-delivery.png)         |
| **Infrastructure: what runs where, and what if it fails**         | **AI assistant: paste an agent's answer, preview, apply**     |
| ![Infrastructure](docs/screenshots/full-stack-infrastructure.png) | ![AI assistant](docs/screenshots/full-stack-ai-assistant.png) |

A complex landscape: one system of the demo's Retail Group, with what calls it and what it calls.

![A large landscape: the E-commerce Platform of the Retail Group demo](docs/screenshots/retail-group-app-diagram.png)

## Features

- **C4 model with zoomable diagrams.** Context (L1) → App/container (L2) → Component (L3). Each
  system and app gets its own diagram; open it with the zoom button or by double-clicking.
- **One model, many views.** Objects and connections live in the model and appear on any
  diagram. Connections between nested objects are **lifted** to the level you are looking at, and
  parallel ones are aggregated ("3 connections").
- **Drawing connections.** Drag from a box's dot to another box (on a phone: tap the box first,
  then drag a dot). Only allowed targets light up; a drop on empty space creates a new box of a
  type that fits the diagram, already connected. The editor asks before a duplicate, or a link
  the diagram already shows through the parts inside, and "Connect to" in the side panel does
  the same without dragging.
- **Shaping lines.** Lines between the same two boxes sit side by side instead of on top of
  each other. Drag a line by its label (or the dot in the middle of a selected line) to move it;
  the shape is kept per diagram and follows the boxes. Double-click or "Straighten line" resets it.
- **Editor.** Drag-and-drop, inline rename, side panel, model tree with search, add existing
  objects, auto-layout (ELK), undo/redo, keyboard shortcuts, dark mode.
- **Flows.** Step-by-step stories over the connections of a diagram, with a play mode.
- **Zones.** Coloured groups of systems on the system landscape (a network, a business area, a trust
  boundary). A system can be in several zones; their frames cross on the diagram.
- **UML views, derived from the model.** Open **UML** next to **Diagrams** for sequence
  diagrams (System Sequence Diagrams, or the apps or components inside), use case, component
  (with provided interfaces) and deployment diagrams. Nothing to draw: they come from your
  connections, flows and hosts, and the tab opens the view that fits what you are looking at (a
  playing flow → its sequence, a system → its components, Infrastructure → deployment). Without
  a flow, the order is inferred by following the connections. Export as SVG, PNG, PlantUML or
  Mermaid.
- **Code from GitHub and Gitea.** Link any box to its repository folder (or let a pipeline
  suggest it) and zoom into a component to reach **C4 level 4, Code**: its README, files (with
  an outline of the classes and functions in each), commits and pull requests, read in the app
  with your own GitHub/Gitea access, and **scan the code** into a preview of the apps, stores, components and
  connections it finds, each with the file and line that says so. Push webhooks mark boxes whose
  code changed. The same code gives a **software inventory**: a CycloneDX SBOM per landscape
  (packages from lockfiles, container images, versioned technologies) that a vulnerability
  watcher such as [Fathom](https://github.com/Wufferman/fathom) checks every day. See
  [docs/git-integration.md](docs/git-integration.md).
- **Delivery view.** Where the code is stored, the pipelines and their stages, the environments
  they deploy to, what runs in each environment and which services it talks to (derived from the
  model, so it stays correct as the model changes).
- **Infrastructure and failure analysis.** Record where each app and store runs: servers, VMs,
  NAS boxes, clusters, Docker hosts, hosting providers and managed services, nested (Docker on a
  NAS) and per environment. Simulate a host or service going down or slowing down and see
  the affected services, broken flows and people. A resilience report ranks single points of
  failure and lists apps without failover. See [docs/infrastructure.md](docs/infrastructure.md).
- **Landscape map and links.** Link a system in one landscape to a system in another, and see
  every landscape and how they depend on each other on one map. See
  [docs/landscape-map.md](docs/landscape-map.md).
- **Connected instances.** Connect two archlens servers with one invitation: the servers
  exchange Ed25519 public keys and sign every call. They can then discover and link to the
  landscapes each side shares (with chosen systems kept hidden), and either side can close the
  connection again.
- **Real-time collaboration.** Several people edit the same landscape at once: changes appear
  live, with who is here, what they have selected and where their pointer is. AI agents too:
  their edits over MCP appear step by step as they work.
- **History.** Every change is a commit with author, message and a field-by-field diff; revert
  any commit or restore the landscape to any point. An agent's whole request is one commit. See
  [docs/history.md](docs/history.md).
- **AI agents.** A declarative, idempotent `sync` format, an **MCP server** (HTTP at `/mcp` and
  stdio), and an in-app **AI assistant** that writes prompts for your coding agent and applies its
  answer with a preview.
- **Export.** SVG and PNG per diagram; JSON for whole landscapes (versioned format, importable into
  any archlens, any database); read-only share links.
- **Four databases.** SQLite (default), PostgreSQL, MySQL and MariaDB behind one
  repository interface, all running the same contract tests.
- **Safe upgrades.** Versioned, append-only migrations, an automatic backup before every schema
  upgrade, and a refusal to start against a newer schema. See [UPGRADING.md](UPGRADING.md).
- **Sign-in (optional).** OAuth2 / OpenID Connect (GitHub, Google, GitLab, Microsoft, Keycloak,
  Okta, …) and email + password as an alternative. See
  [docs/authentication.md](docs/authentication.md).
- **Roles.** Admin, Architect, Developer and Viewer, assigned in the app; the UI hides what a
  role cannot use and the server refuses it. See [docs/authentication.md](docs/authentication.md#roles).
- **Monitoring.** Prometheus metrics at `/metrics` behind their own token or password, and logs
  shipped to Grafana Loki or any OpenTelemetry endpoint, with secrets redacted. A `monitoring`
  compose profile adds Prometheus, Loki and Grafana with a ready dashboard. See
  [docs/monitoring.md](docs/monitoring.md).
- **Part of a bigger whole, if you like.** Optionally joins [Atrium](https://github.com/Wufferman/atrium): one
  sign-in, navigation and search with your other systems, archlens's tools for AI clients, and its software
  inventory for vulnerability watchers such as Fathom. See [docs/atrium.md](docs/atrium.md).
- **White labeling.** Name, logo, favicon and colour scheme at runtime. See
  [docs/white-labeling.md](docs/white-labeling.md).
- **Installable app.** Install archlens from the browser (desktop, Android, iOS "Add to Home
  Screen") to run it in its own window with its own icon. The demo even starts offline.
- **Demo mode.** The same app and business logic, running in the browser on IndexedDB (this is
  what GitHub Pages serves).

## Quick start

No clone needed: one container with the server and the web UI.

```bash
docker run -d --name archlens -p 8080:8080 -v archlens-data:/data ghcr.io/wufferman/archlens:latest
```

Open <http://localhost:8080>. With no configuration, archlens stores everything in SQLite on the
`archlens-data` volume and seeds the demo landscapes on first start (`-e SEED_DEMO=false` to start
empty). Every setting below works as an `-e` variable, for example
`-e DATABASE_URL=postgres://…` for your own database. Pin a release (such as `:0.1.0`, see
[Releases](https://github.com/Wufferman/archlens/releases)) instead of `latest` in production.

Or build and run it from the repository:

```bash
git clone https://github.com/Wufferman/archlens.git
cd archlens
docker compose up --build
```

To run against another database, start its profile. The server finds it automatically:

```bash
docker compose --profile postgres up --build
docker compose --profile mysql up --build
docker compose --profile mariadb up --build
```

`GET /api/health` reports which driver is in use. The credentials in `docker-compose.yml` are
**local development defaults only**.

### Published images

Every push to `main` and every release builds the images for **linux/amd64** and
**linux/arm64** (ARM NAS boxes, Raspberry Pi, Apple silicon) and publishes them to the GitHub
Container Registry:

| Image                               | What                                                       |
| ----------------------------------- | ---------------------------------------------------------- |
| `ghcr.io/wufferman/archlens`        | All-in-one: server and web UI in one container, port 8080  |
| `ghcr.io/wufferman/archlens-server` | API server only (port 3000)                                |
| `ghcr.io/wufferman/archlens-web`    | Web UI only (nginx, port 80, proxies `/api` to the server) |

Tags: `latest` and `main` are the newest `main`, `sha-<commit>` is one exact build, `stable` is
the newest release, and a release tagged `v1.2.3` also gets `1.2.3` and `1.2` (and `1` from
1.0 on). Each [GitHub Release](https://github.com/Wufferman/archlens/releases) lists its pull
commands and has `docker-compose.yml` and `env.example` attached.

The all-in-one image is the simplest (see [Quick start](#quick-start)). To run the server and the
web UI as separate containers instead, or with a database container, download
`docker-compose.yml` and create a `.env` next to it:

```bash
ARCHLENS_SERVER_IMAGE=ghcr.io/wufferman/archlens-server
ARCHLENS_WEB_IMAGE=ghcr.io/wufferman/archlens-web
ARCHLENS_IMAGE_TAG=latest
```

```bash
docker compose pull && docker compose up -d
```

The database profiles work the same way (`docker compose --profile postgres up -d`). To upgrade,
pull again and restart: the server backs up the database and migrates it at startup (see
[UPGRADING.md](UPGRADING.md)). Pin a release tag instead of `latest` in production.

### Releasing

Push a version tag, or create a release with a new `v…` tag on GitHub:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

The [Publish Docker images](.github/workflows/docker-publish.yml) workflow builds and pushes all
three images with that version, then creates the GitHub Release with the pull commands, the
changes since the previous release and the compose files. A tag with a suffix (`v0.1.0-rc.1`)
becomes a pre-release and does not move `stable`. `/api/health` reports the version.

### Development

Requires Node 24.7 or newer (or 26) and pnpm 10.

```bash
pnpm install
pnpm dev            # server on :3000 (SQLite in .data/) + Vite on :5173
pnpm lint && pnpm typecheck && pnpm test
pnpm test:e2e       # Playwright: full stack, and the static demo under /archlens/
```

## Database configuration

All settings are environment variables (or a `.env` file). See [.env.example](.env.example).
Set either `DATABASE_URL` (the driver is inferred from the scheme) or `DB_DRIVER` plus
`DB_HOST`/`DB_PORT`/`DB_NAME`/`DB_USER`/`DB_PASSWORD`. `DB_PASSWORD_FILE` reads Docker secrets.
Passwords are never logged; the server logs only the driver and host.

**SQLite** (default)

```bash
DB_DRIVER=sqlite
DB_SQLITE_PATH=/data/archlens.db
```

**PostgreSQL**

```bash
DATABASE_URL=postgres://archlens:secret@db.internal:5432/archlens
```

**MySQL** (8.x; `allowPublicKeyRetrieval` is needed for the default `caching_sha2_password`)

```bash
DATABASE_URL=mysql://archlens:secret@db.internal:3306/archlens?allowPublicKeyRetrieval=true
```

**MariaDB**

```bash
DB_DRIVER=mariadb
DB_HOST=db.internal
DB_PORT=3306
DB_NAME=archlens
DB_USER=archlens
DB_PASSWORD_FILE=/run/secrets/db_password
```

Other settings:

| Variable                                                               | Default          | Purpose                                                                                                                |
| ---------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `DB_AUTO_MIGRATE`                                                      | `true`           | Apply migrations at startup (after a backup)                                                                           |
| `DB_BACKUP_DIR`                                                        | next to data     | Where [backups](docs/backups.md) go: one every night, and one before a migration                                       |
| `DB_BACKUP_HOUR`, `DB_BACKUP_KEEP`                                     | `2`, `7`         | Hour (0-23, server time) of the nightly backup, or `off`, and how many to keep                                         |
| `DB_CONNECT_TIMEOUT_MS`                                                | `60000`          | Keep retrying the database this long at startup                                                                        |
| `SEED_DEMO`                                                            | `true`           | Seed the demo landscape into an empty database                                                                         |
| `MCP_ENABLED` / `MCP_TOKEN`                                            | `true` / unset   | MCP endpoint at `/mcp`; a token requires `Bearer` auth                                                                 |
| `TRUST_PROXY`                                                          | private networks | Proxies believed about a caller's address: their addresses, `false`, or `true` if the proxy replaces `X-Forwarded-For` |
| `METRICS_TOKEN` (or `METRICS_USERNAME`/`_PASSWORD`)                    | unset            | Prometheus `/metrics`, only with these credentials ([docs](docs/monitoring.md))                                        |
| `LOKI_URL`, `OTEL_EXPORTER_OTLP_ENDPOINT`                              | unset            | Ship logs to Grafana Loki / OpenTelemetry ([docs](docs/monitoring.md))                                                 |
| `AUTH_*`, `OAUTH_*`, `PUBLIC_URL`                                      | sign-in off      | Sign-in, see [Authentication](#authentication)                                                                         |
| `ATRIUM_URL`, `ATRIUM_CONNECT_TOKEN` (`ATRIUM_CLIENT_SECRET` optional) | unset            | Join an Atrium ([docs](docs/atrium.md))                                                                                |
| `BRAND_NAME`, `BRAND_PRIMARY_COLOR`, …                                 | archlens         | White labeling (web container), see the docs                                                                           |
| `INSTANCE_NAME`                                                        | archlens         | Name shown to connected instances, see the map docs                                                                    |

## Delivery view

Open **Delivery** next to **Diagrams**. You maintain three things:

1. **Environments**, in promotion order (Development → Staging → Production).
2. **Pipelines**, one per CI/CD workflow: the **repository** where the code is stored, the **CI
   system** that builds and tests, and optionally a separate **CD system** that deploys (GitHub
   Actions builds, Argo CD or Octopus Deploy rolls out), what it **ships** (apps and stores from
   the model), and ordered **stages**. A stage can deploy to an environment (with the CD system,
   when there is one) and can require manual approval.
3. Optionally, **deployment details**: an app's URL or version in an environment, or which instance
   of an external service an environment uses (sandbox in staging, live in production).

Everything else is derived. An app appears in every environment its pipeline deploys to.
"Talks to" follows the model's connections, so adding a connection on a diagram updates the
delivery view. Apps that no pipeline deploys are listed, so gaps are easy to spot.

## Infrastructure and what-if analysis

Open **Infrastructure** next to **Delivery**. Add hosts (a Kubernetes cluster on Azure, an IIS site at a
hosting provider, a NAS with Docker Compose nested inside it) and tick the apps and
stores that run on each. Then:

- **⚡ What if…**: pick a host or a service, choose "goes down" or "slows down", and see every
  affected service with its dependency path, the flows that break, and the people affected.
  Asynchronous links (queues, events, email) absorb slowness, and an app that also runs on a second
  host in the same environment only loses capacity.
- **Resilience**: single points of failure ranked worst first (production first), apps that run on
  a single host, apps not placed anywhere, and services nothing uses.

Details and the exact rules: [docs/infrastructure.md](docs/infrastructure.md).

## AI agents and MCP

archlens never calls an AI service itself. It gives your agent what it needs:

- **✦ AI** in the app generates a prompt (document this codebase / map CI/CD / review the
  architecture). The prompt includes the format guide and the current model. Paste the agent's
  JSON answer back, **preview** the exact changes, and apply them. This works in the demo too.
- **MCP**: a self-hosted archlens serves MCP at `/mcp`:

  ```bash
  claude mcp add --transport http archlens http://localhost:8080/mcp
  ```

  Tools include `get_landscape_spec`, `sync_model` (declarative and idempotent, commits in the
  same call), `describe_landscape` (overview, delivery, infrastructure and resilience views, with
  depth and scope for big landscapes), `search_model`, `analyze_impact` and single-object edits,
  all kept small to save agents' tokens. There are also resources and prompts. A stdio server ships in the image (`node dist/mcp.js`).

Details: [docs/ai-and-mcp.md](docs/ai-and-mcp.md).

## Code (GitHub and Gitea)

Public GitHub repositories work out of the box. For private ones, set `GITHUB_TOKEN` (or
`GITEA_URL` + `GITEA_TOKEN`), or let people connect their own accounts with an OAuth/GitHub App
(`GITHUB_CLIENT_ID`/`_SECRET`, `GITEA_CLIENT_ID`/`_SECRET`). `GIT_WEBHOOK_SECRET` turns on push
webhooks. Details: [docs/git-integration.md](docs/git-integration.md).

## Authentication

Sign-in is off by default. To turn it on, copy `auth.env.example` to `auth.env` and add an OAuth2
/ OpenID Connect provider, password users, or both:

```bash
PUBLIC_URL=https://arch.example.com
AUTH_SESSION_SECRET=<openssl rand -hex 32>
OAUTH_GITHUB_CLIENT_ID=...
OAUTH_GITHUB_CLIENT_SECRET=...
AUTH_ALLOWED_DOMAINS=example.com
```

Any OpenID Connect issuer works (`OAUTH_SSO_ISSUER=https://sso.example.com/realms/main`). The flow
uses PKCE and state, only verified emails on your allowlist get in, and sessions are signed
HttpOnly cookies. Agents keep working through `MCP_TOKEN`. Details:
[docs/authentication.md](docs/authentication.md).

With sign-in on, everyone has a role:

| Role      | Can                                                                                 |
| --------- | ----------------------------------------------------------------------------------- |
| Viewer    | See every landscape, diagram, map and analysis; export them                         |
| Developer | Also edit what is inside landscapes (objects, diagrams, flows, delivery, hosts, AI) |
| Architect | Also create, rename, import, delete and link landscapes                             |
| Admin     | Also manage people and roles, connections to other instances, and sharing           |

Set `AUTH_ADMINS=you@example.com` and give everyone else a role on the **Users** page (account
menu). People without one get `AUTH_DEFAULT_ROLE` (viewer).

## Monitoring

```bash
METRICS_TOKEN=a-long-random-string LOKI_URL=http://loki:3100 \
  docker compose --profile monitoring up --build -d
```

Grafana (http://localhost:3001) opens on an archlens dashboard: requests, errors, latency, people
editing live, model changes and the logs. Or point your own Prometheus at `/metrics` (bearer token
or basic auth) and your own Loki, Grafana Cloud or OpenTelemetry collector at the logs. See
[docs/monitoring.md](docs/monitoring.md).

## White labeling

```bash
BRAND_NAME="Acme Architecture" BRAND_PRIMARY_COLOR="#0f766e" BRAND_LOGO_URL=brand/logo.svg \
  docker compose up --build
```

One colour re-themes every accent in light and dark mode. Logos can be any URL or a file mounted
into the web container. See [docs/white-labeling.md](docs/white-labeling.md).

![White labeled](docs/screenshots/full-stack-white-label.png)

## Architecture

```
apps/web        React + Vite + @xyflow/react + Tailwind. Talks to a DataClient:
                  HttpClient (REST) when self-hosted, LocalClient (core + IndexedDB) in the demo.
apps/server     Fastify REST API, MCP endpoint (/mcp), config, startup migrations and backups.
packages/mcp    MCP server (tools, resources, prompts) over core services or the REST API.
packages/core   Application services: every mutation, cascade, import/export and sync.
                  Returns change sets the UI applies (and undoes). Runs on the server AND in the browser.
packages/storage Repository interface + adapters: SQL via Kysely (SQLite, PostgreSQL, MySQL,
                  MariaDB), IndexedDB and memory. Shared contract tests.
packages/model  Pure domain: Zod schemas, C4 rules, cascade plans, connection lifting, delivery
                  view, impact and resilience analysis, sync planner, export format and
                  upgraders, demo data.
```

```
 browser ── DataClient ──┬── HttpClient ── REST /api ──┐
                         │                             ├── core ── Repository ── SQLite | Postgres | MySQL | MariaDB
 AI agent ── MCP /mcp ───┼─────────────────────────────┘
                         └── LocalClient ── core ── IndexedDB   (static demo, GitHub Pages)
```

Design decisions and their reasons are logged in [DECISIONS.md](DECISIONS.md), and progress in
[PROGRESS.md](PROGRESS.md).

## Roadmap

- Roles and per-landscape permissions (sign-in exists; everyone signed in can edit)
- Real-time collaboration (presence, live updates between browsers)
- Versions and drafts of a landscape, with diffs
- Import from Structurizr DSL / export to Structurizr and Mermaid
- Tags and filters as diagram overlays; custom edge routing and label positions
- More AI tooling: CI job that runs the sync on every merge, drift reports in pull requests

Ideas that are out of scope for now are collected in [IDEAS.md](IDEAS.md).

## Support

archlens is free, open source and built in spare time. If it saves you or your team time, you can
[buy me a coffee](https://www.paypal.me/jeffstampe). Scan the code with your phone, or click the link.

<a href="https://www.paypal.me/jeffstampe"><img src="docs/support-qr.svg" alt="PayPal QR code: buy me a coffee" width="200"></a>

## Author

Made by [Jeff B. Stampe](https://jeffstampe.dk).

## License

[MIT](LICENSE)
