# Progress

## Definition of done

- [x] pnpm monorepo: `apps/web`, `apps/server`, `packages/model`, `packages/core`,
      `packages/storage`, `packages/mcp`; ESLint + Prettier + strict TypeScript
- [x] C4 model is the source of truth; diagrams are views (rename once, every diagram updates)
- [x] Zoomable drill-down L1 → L2 → L3 with breadcrumbs and per-object child diagrams
- [x] Connection lifting and aggregation at every level
- [x] Editor: drag/drop, inline rename, side panel, model tree, add existing, auto-layout,
      undo/redo, keyboard shortcuts, dark mode, non-overlapping placement
- [x] Flows with step-by-step playback
- [x] Exports: SVG, PNG, versioned JSON (import into any database); read-only share links
- [x] Five databases behind one `Repository` interface (SQLite default, PostgreSQL, MySQL,
      MariaDB, MongoDB), the same contract tests passing against real servers
- [x] Seamless upgrades: append-only migrations, backup before migrating, newer-schema guard,
      export-format upgraders, golden fixtures from every released version
- [x] Docker Compose: default (SQLite) and `--profile postgres|mysql|mariadb|mongodb`, app on :8080
- [x] Demo mode (IndexedDB, same core) built for GitHub Pages under `/archlens/`
- [x] Delivery view: repositories, pipelines and stages, environments, what runs where and
      what each environment talks to (derived from the model)
- [x] AI: declarative idempotent sync format, in-app prompt helper with preview/apply,
      MCP server over Streamable HTTP (`/mcp`, optional token) and stdio
- [x] White labeling: name, logo, favicon, colour scheme at runtime (`branding.json` / env)
- [x] Optional sign-in: OAuth2/OpenID Connect (GitHub, Google, GitLab, Microsoft, any issuer)
      with PKCE + state and an email allowlist, plus email + password; API/MCP bearer token
- [x] Pipelines can name a separate CD system next to the CI system (UI, sync, MCP, export v4)
- [x] Infrastructure: nested hosts (server, VM, NAS, cluster, Docker, web hosting, cloud,
      serverless, managed DB) per environment with what runs on each; what-if simulator (down /
      slow, redundancy-aware, async links absorb slowness); resilience report (ranked single
      points of failure, no failover, unplaced, unused); REST, MCP tools and sync `hosts`
- [x] Quiet "Buy me a coffee" link with a generated PayPal-styled QR; off for rebranded products
- [x] E2E (Playwright) in both modes, screenshots in `docs/screenshots`
- [x] README, DECISIONS, UPGRADING, docs for AI/MCP and white labeling, MIT licence
- [x] Docker images for amd64 and arm64 published to GitHub Container Registry from `main`
      and release tags
- [x] Phone layout and stale-tab recovery; real-time collaboration with presence
- [x] Links between landscapes and a landscape map (UI, REST, MCP `get_landscape_map`, export v5)
- [x] Connected instances: key exchange, discovery of each other's landscapes, close from
      either side
- [x] Code from GitHub and Gitea: source links on objects (inherited, pipeline suggestions;
      migration 0009, export v7, sync and MCP), code viewer with the person's own account
      (encrypted cookie), scanner proposing apps, stores, components and connections with
      evidence, signed push webhooks marking changed boxes
- [x] Software inventory: `GET /api/landscapes/:id/sbom` (CycloneDX 1.6) from lockfiles, container
      images and versioned technology tags, with CPEs for well-known server products
- [x] Pushed to GitHub (`claude/fervent-gauss-rs1fml`)

## Status (2026-12-03)

- Unit tests: model 93, storage 69, core 60, mcp 5, web 20, server 32 (all passing; storage
  and core tests also verified against real PostgreSQL, MySQL, MariaDB and MongoDB containers:
  storage 110, core 137).
- E2E: smoke 35 passed in full-stack + demo (landscape map, links, instance connections, live
  collaboration and phone layout included); auth suite as before. Earlier: 33 passed, 2 skipped across full-stack, demo and auth (OAuth round trip against a mock
  OpenID Connect provider). MCP-through-proxy is full-stack only; demo reset is demo only.
- Docker: every compose profile (default SQLite, postgres, mysql, mariadb, mongodb) starts and
  reports its driver on `/api/health` through nginx on :8080, `/mcp` answers, BRAND_* env vars
  produce `branding.json`, and sign-in works through the proxy (password login, MCP token,
  stdio MCP, OAuth redirect URI derived with the right host, port and scheme).
- Connected instances verified in Docker: two server + nginx pairs on one network
  (`INSTANCE_NAME`, `PUBLIC_URL`), keys exchanged both ways → connected; each sees the other's
  landscapes; a cross-instance link shows as incoming on the other side and in MCP
  `get_landscape_map`; closing on one side closes the other; no secret in the logs. SSE
  (`/api/live`) streams through nginx. This check found and fixed `PUBLIC_URL` being ignored
  when sign-in is off, and the server image's deploy step not using the optional CA bundle.
- Upgrade to infrastructure (0003) verified in Docker: the previous image on PostgreSQL, then
  the new image on the same volume: backup written, migration applied, all data kept. Fresh
  MongoDB and MySQL installs seed the demo infrastructure.

## Log

- **2026-12-02:** M0 skeleton, M1 model core, storage adapters and contract tests, core
  services, server, web editor (M3–M7), demo mode, upgrade safety.
- **2026-12-02:** Delivery view; sync format, AI assistant and MCP server; white labeling.
- **2026-12-03:** Fixed the server image missing `kysely` at runtime (found by the Docker check).
  Optional sign-in: OAuth2/OpenID Connect and password.
- **2026-12-03:** "Buy me a coffee" (footer, demo banner, shortcuts dialog, one-time card),
  runtime QR generation, README, PROGRESS checklist.
- **2026-12-03:** Infrastructure view (hosts, nesting, environments), what-if impact analysis
  and resilience report; migration 0003, export format v3, MCP tools, docs.
- **2026-12-03:** Separate CI and CD systems per pipeline (migration 0004, verified upgrading
  MySQL in Docker).
- **2026-12-03:** Publish multi-arch Docker images to GHCR from CI.
- **2026-12-03:** Phone layout (no page wider than the screen, "⋯" action menu, bottom-sheet
  panels) and stale-tab fixes (blocked browser-database upgrade, new-version banner, request
  timeouts).
- **2026-12-03:** Real-time collaboration: live changes over SSE (server) and BroadcastChannel
  (demo tabs), presence avatars, shared selections and pointers.
- **2026-12-03:** Links between landscapes, the landscape map, and connections between archlens
  instances (keys exchanged both ways, discovery, close from either side); migration 0005,
  export v5.
- **2026-12-03:** Roles (Admin, Architect, Developer, Viewer) enforced by the server, MCP and the
  UI; Users page; per-landscape sharing with connected instances and hidden objects (migration
  0006, nothing shared by default).
- **2026-12-03:** Instance connections with Ed25519 key pairs: one invitation pasted on the
  other side, an automatic signed handshake, every call signed (replay-protected); key
  fingerprints in the UI; v1 connections keep working. Verified in Docker: two server + nginx
  pairs connect with one invitation, matching fingerprints, sharing, links, close; no token or
  private key in logs or API answers.
- **2026-12-03:** Git-style history: every change is a commit (author, message, before/after),
  with diffs, revert and restore to any point, on all databases and in the demo (migration 0007).
  AI agents over MCP: their edits are played back live step by step to everyone watching (badge,
  highlights, zoom to fit) and one request becomes one commit (`finish_change`).
- **2026-12-05:** Installable app: web app manifest (works under `/` and `/archlens/`, follows
  the branding, rewritten from `BRAND_*` in Docker), app and maskable icons, an "Install app"
  button, and a service worker (pages network-first, hashed bundle cached, `/api` untouched) so
  the demo starts offline.
- **2026-12-05:** Fix: a change made between opening a landscape and its live stream connecting
  (e.g. an AI agent's first step) was never shown; the first connection now resyncs, and a
  background reload can no longer undo an edit applied while it was on its way.
- **2026-12-05:** Leaner MCP: tool list 24,900 → 12,900 characters (22 → 15 tools, lean schemas),
  paths instead of ids, compact JSON, `depth`/`scope` for big landscapes (a 650-object overview:
  65,000 → 1,600 characters at depth 1), answer cap, `commit_message` on `sync_model`, and a
  default landscape per connection: a typical agent edit goes from five calls to two.
- **2026-12-05:** Drag to connect: guided targets, drop on empty space for a new connected box,
  duplicate and lifted-connection checks, dots on touch screens, "Connect to" picker.
- **2026-12-05:** Lines between the same two boxes sit side by side; drag a line by its label to
  shape it (saved per diagram, migration 0008, export format v6), "Straighten line" resets it.
- **2026-12-05:** Monitoring: Prometheus `/metrics` behind its own bearer token or basic auth,
  logs shipped to Grafana Loki and/or OpenTelemetry with secrets redacted, `monitoring` compose
  profile with Prometheus, Loki and a provisioned Grafana dashboard.
- **2026-12-12:** Large demo landscape "Retail Group" (25 systems, 116 objects, 164 connections,
  72 diagrams laid out automatically, flows, 6 environments, 26 pipelines, 381 deployments, 25
  hosts with real single points of failure), seeded next to the webshop and added once to demos
  saved in a browser before it existed.
- **2026-12-12:** All-in-one image `ghcr.io/<owner>/archlens` (server + nginx, one `docker run`,
  non-root, port 8080), and releases: a `v*` tag publishes all three images with its version
  (`stable`, `1.2.3`, `1.2`) and creates a GitHub Release with pull commands and compose files.
- **2026-12-12:** Retail Group demo made readable: connections tidied into tiers (channels go
  through the API gateway, events through the event bus), every flow a continuous path, and a
  stored layout from a crossing-minimising optimiser (`pnpm layout:demo`), with a test that keeps
  it in step. The canvas highlights the lines of the box under the pointer or selected, and hides
  labels when zoomed out too far to read them. The Layout button keeps a scope's frame free of
  outside boxes. Untouched Retail Group demos in browsers are renewed.
- **2026-12-12:** Edge bundling on the canvas: lines going the same way from or to a box share a
  trunk next to it, so busy hubs show a few trunks instead of a fan of lines.
- **2026-12-12:** Zoomed into a system or app, lines between the systems around it are hidden by
  default, with a pill to show them (remembered per browser).
- **2026-12-14:** UML views derived from the model: sequence diagrams from flows at three depths
  (System Sequence Diagram, the flow's own diagram, full detail) or inferred from the
  connections, use case, component (provided interfaces per technology) and deployment
  (environment's hosts, artifacts, communication paths) diagrams; a UML tab that opens the view
  matching what is on screen and maps back to the C4 diagram; SVG, PNG, PlantUML and Mermaid
  export.
- **2026-12-14:** GitHub/Gitea integration: link boxes to repository folders, read READMEs,
  files, commits and pull requests in the app, connect accounts (OAuth + PKCE), scan code into
  a sync proposal with file:line evidence, and push webhooks that mark boxes whose code changed
  (migration 0009, export v7). See docs/git-integration.md.
- **2026-12-15:** C4 level 4, Code: zooming into a component without a diagram opens its code
  (`/l/:id/code/:objectId`), with breadcrumbs, a file tree, files with a jump-to outline of
  classes and functions, README, commits and pull requests. Boxes print their folder. Docker
  image builds accept `yaml`'s bare `process`/`buffer` imports.
- **2026-12-31:** Fewer packages: own MCP server, metrics, QR codes, store and IndexedDB wrapper; Node's own
  SQLite; one bundled server without `node_modules`; MongoDB support removed. See SECURITY.md.
