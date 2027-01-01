# Decisions

Format: date — decision — why — alternative considered.

- **2026-12-02 — Branch.** Work is committed to `claude/fervent-gauss-rs1fml`, not `main`.
  Why: the hosting environment only allows pushing to that branch. Alternative: `main` as the brief
  says; merge the branch into `main` to trigger the Pages workflow.
- **2026-12-02 — Workspace packages ship TypeScript source** (`exports` → `src/*.ts`).
  Why: no build step between packages; Vite and tsx consume TS directly, and the server is bundled
  with esbuild for production. Alternative: `tsc -b` project references with `dist/` outputs.
- **2026-12-02 — One `server` compose service with `DB_DRIVER=auto`.** Compose profiles cannot
  switch the environment of an always-on service, so the server picks the database whose
  container is reachable on the compose network (`DB_AUTO_CANDIDATES`), falling back to SQLite.
  `depends_on … required: false` waits for whichever database profile is active. This keeps
  `docker compose --profile postgres up --build` a single command. Alternative: an override file per
  database (`-f compose.postgres.yml`), or a separate `server-<db>` service per profile (which
  would run alongside the default SQLite server).
- **2026-12-02 — Child diagrams.** Systems get an App (L2) diagram and Apps get a Component (L3)
  diagram. Components and Stores get none: there is no level below L3 in scope, and stores are not
  containers of anything. Alternative: an empty "code" diagram per component.
- **2026-12-02 — Placement rules.** Context diagrams hold actors and systems. App diagrams hold
  anything except components, the scope system itself and its ancestors. Component diagrams hold
  anything except the scope app and its ancestors. This allows showing external apps/systems as
  context around the scope, as IcePanel does.
- **2026-12-02 — Connections are shown automatically.** A model connection is drawn on every
  diagram where both ends are placed; `DiagramConnection.hidden` lets a diagram opt out
  (pressing Delete on a connection hides it on that diagram; deleting from the model is a separate
  action). Lifted edges are folded into a direct connection between the same pair (same direction)
  instead of drawing two lines.
- **2026-12-02 — Connections between an object and its own ancestor are rejected** (e.g. a
  component → its system). They cannot be drawn on any diagram consistently.
- **2026-12-02 — Import always remaps ids** (fresh UUIDv7 for every record). The same file can be
  imported repeatedly and into any database without id collisions.
- **2026-12-02 — MySQL 8 auth.** MySQL 8.4 defaults to `caching_sha2_password`; over a non-TLS
  connection mysql2 must be allowed to fetch the server key. The compose/CI URLs add
  `?allowPublicKeyRetrieval=true` (fine on a private compose network). For production use TLS
  (`?ssl=...`) instead. MariaDB does not need it.
- **2026-12-02 — Schema shape.** Real columns for every field (snake_case), arrays/links/flow
  steps as JSON text, booleans as integer, coordinates as double precision, ids as varchar(64),
  timestamps as ISO strings. Indexed: landscape_id, parent_id, origin_id, target_id, diagram_id,
  object_id, connection_id, scope_object_id. No foreign keys: cascades are computed in
  `packages/core` from a pure deletion plan and applied in one transaction, identically for SQL,
  MongoDB and IndexedDB.
- **2026-12-02 — Browser adapter.** `MemoryRepository` (overlay transactions, serialised by a mutex)
  is the engine; `IndexedDbRepository` loads all rows at open and writes each committed change
  set to IndexedDB in a single IDB transaction before resolving.
- **2026-12-02 — Seamless upgrades (requested).** Versioned, append-only migrations for SQL
  (Kysely migrator), MongoDB (`archlens_meta.version`) and IndexedDB (`IDB_UPGRADES`). Before
  pending migrations run on a non-empty database, the server writes a raw JSON dump of every table
  (plus a `VACUUM INTO` copy for SQLite). It refuses to start against a schema that a newer
  version wrote. Export files are versioned and upgraded on import. Golden fixtures (an old SQLite
  database, old export files) are opened by the tests. See `UPGRADING.md`. Alternative: a manual
  "run migrations" CLI step. Rejected, because the brief wants upgrades to be automatic.
- **2026-12-02 — White labeling (requested).** Branding is a runtime file, `branding.json` next to
  `index.html`, with fields name, logoUrl, faviconUrl, primaryColor and poweredBy. The web Docker
  image writes it from `BRAND_*` env vars at start; static builds can also set `VITE_BRAND_*`.
  Everything is validated in the browser (CSS colour check, no `javascript:` URLs), and invalid
  values fall back to the defaults. Accent shades 50–950 come from one CSS variable `--brand` via
  `color-mix`, mapped into Tailwind as `brand-*`. A single colour is enough to re-theme, and no
  rebuild is needed. The C4 type colours (actor, system, app, store, component) stay fixed, because
  they encode meaning rather than brand. Alternative: build-time theming only. Rejected, because
  Docker users would need to rebuild images to rebrand.
- **2026-12-02 — Delivery view (requested: CI/CD, repositories, environments, what each
  environment talks to).** Three small entities instead of a pipeline DSL: `environments`
  (ordered), `pipelines` (repository, branch, CI/CD system, the objects they ship, and ordered
  stages that may target an environment) and optional `deployments` (per object and environment:
  URL, version, notes; on an external system this records which instance the environment uses).
  Everything else is derived by `computeDeliveryView`. "Runs" means a pipeline stage targets the
  environment or a deployment record exists. "Talks to" follows model connections from what runs
  there (and from its parts and containing system), and connections to actors become "Used by".
  So you maintain one fact once: add an app to a pipeline and it shows up in every environment
  the pipeline deploys to, and the dependencies follow the C4 model. Delivery data is stored in
  new tables/collections (migration `0002_delivery`, Mongo v2, IndexedDB v2). Export format v2 is
  imported from v1 by adding empty lists. Delivery edits are not on the undo stack (it is scoped to
  diagram editing), but deleting objects with undo restores their pipeline membership.
- **2026-12-02 — AI agents and MCP (requested).** One declarative, idempotent `sync` (in
  `packages/model` as a pure planner, applied by core in one transaction) is the single write
  path for agents. Its properties: name matching within the parent; omitted fields are untouched;
  deletes only with `prune` and only inside listed scopes; dry runs; new objects are auto-placed on
  their parent's diagram. The model can be exported in the same format (`toSyncSpec`), so an agent
  reads and writes one shape, and spec → sync round-trips with no changes (tested). The MCP server
  (`packages/mcp`) is transport-agnostic over a `McpBackend` (core services in-process, or the
  REST API). It is served statelessly over Streamable HTTP at `/mcp` (no session store, scales
  like REST; optional `MCP_TOKEN`) and over stdio (`dist/mcp.js`). The in-app "AI assistant" uses
  the same prompts and the same sync (paste → preview → apply), so it also works in the static
  demo. No external AI calls are made by archlens (no keys, no telemetry). Alternative: an
  in-app LLM call. Rejected, because the brief forbids external services, and agents already
  have the codebase context.
- **2026-12-02 — New objects never overlap.** Toolbar-created objects take the free spot nearest
  the viewport centre, preferring the area not covered by panels (`freeSpotNear`). Sync places
  objects below the existing ones.
- **2026-12-03: "Buy me a coffee" stays quiet.** There is a small link in the landscapes footer,
  the demo banner and the shortcuts dialog. One dismissible card appears after the second "value
  moment" (an export or an applied AI sync), never on first use and never in read-only views.
  "Not now" snoozes it for 60 days, and "Don't ask again" or opening the QR ends it for good
  (stored in localStorage). The QR is generated at runtime from the configured link
  (`qrcode-generator`, error correction H, so the coffee cup in the middle is safe), so it can
  never disagree with the link. A renamed (white-labelled) product hides the author's link unless
  it sets its own, because rebranded deployments should not advertise someone else.
- **2026-12-03: Sign-in is configured, not stored.** OAuth2/OpenID Connect providers and
  password users come from environment variables (`auth.env`). Sessions are stateless HMAC-signed
  cookies, so there are no user or session tables, nothing to migrate across the five drivers,
  and nothing changes for existing installs (sign-in stays off until configured). The cost is
  that logout is per browser, and ending all sessions means rotating `AUTH_SESSION_SECRET`.
  Identity comes from the userinfo endpoint over the back channel, with no ID-token parsing or
  JWKS. OAuth requires an email/domain allowlist unless `AUTH_ALLOW_ANY_ACCOUNT=true`, and only
  verified emails count (Microsoft needs explicit `TRUST_EMAIL`, because of the multi-tenant email
  claim issue). With sign-in on, `/mcp` and `/api` take `MCP_TOKEN` as a bearer token, so agents
  keep working. Roles are left for later.
- **2026-12-03: Infrastructure is a separate entity, and the failure analysis is pure.** Hosts
  (server, VM, NAS, cluster, container runtime, web hosting, cloud service, …) are their own
  entity, not C4 deployment nodes on diagrams: they nest (`parentId`, Docker on a NAS), belong to
  an environment (inherited by nested hosts) and list the apps and stores running on them. That
  keeps the C4 diagrams clean and makes "what runs where" one list to maintain, like the delivery
  view. It needed migration `0003_infrastructure` (a new table or collection only, append-only)
  and export format v3 (v2 files upgrade with an empty host list). The what-if and resilience
  analysis (`computeImpact`, `computeResilience` in `packages/model`) is a pure function of the
  snapshot, so the browser computes it instantly in both modes, and the server and MCP reuse it.
  The rules are deliberately simple and explained in the UI: a connection A→B means A depends on
  B; components count as their app; impact never passes through actors; connections that look
  asynchronous (queue, events, AMQP, Kafka, email, webhook…) stop slowness but not outages; a
  service on another host of the same environment only loses capacity. Risks are weighted by
  environment, with production recognised by name first (an environment added after production
  in promotion order must not outrank it). Alternative: per-connection "criticality" and
  "sync/async" fields. Rejected for now, because the heuristic works on existing models without
  extra data entry (see IDEAS.md).
- **2026-12-03: CI and CD can be different systems, within one pipeline.** A pipeline has its CI
  system (`provider`) and an optional CD system (`deployProvider`, e.g. GitHub Actions builds the
  image and Argo CD or Octopus Deploy rolls it out). Stages that deploy to an environment are
  attributed to the CD system, the others to CI; empty means the CI system deploys too, so every
  existing pipeline keeps its meaning. Alternative: separate CI and CD pipelines linked to each
  other, or a system per stage. Rejected for now: one shippable flow stays one row from commit
  to production, and the delivery view does not need to join pipelines. Needed migration
  `0004_pipeline_deploy_provider` (a column with a default; idempotent because MySQL cannot roll
  back DDL), a Mongo/IndexedDB backfill, and export format v4.
- **2026-12-03: Images are published to GitHub Container Registry.** A workflow
  (`docker-publish.yml`) builds the server and web images for linux/amd64 and linux/arm64 with
  Buildx and publishes `latest`, `main` and `sha-…` from `main`, plus `X.Y.Z` and `X.Y` from `v*`
  tags (no bare major tag while on 0.x). It uses the built-in `GITHUB_TOKEN`, so there are no
  secrets to manage. Pull requests build the images without publishing. The web build stage
  runs on the builder's platform (the output is static files), so only the server, which has a
  native SQLite module, is built under emulation. Compose takes `ARCHLENS_SERVER_IMAGE`,
  `ARCHLENS_WEB_IMAGE` and `ARCHLENS_IMAGE_TAG`, so the same file builds locally or runs the
  published images. Alternative: Docker Hub. Rejected, because it needs an account and a token,
  while GHCR sits next to the code.
- **2026-12-03: Stale tabs never spin forever.** Phones keep tabs for weeks and resume them
  without reloading. Four guards: (1) opening the browser database gives up with a clear
  `DatabaseBlockedError` when an old tab blocks the upgrade (4 s after "blocked", 20 s overall),
  and the app then offers Reload or "continue without saving"; (2) a tab whose database is
  upgraded by another tab is told it is out of date; (3) every build writes `version.json`
  (served `no-store`), and the app compares it with its own build id at start, when the tab
  becomes visible again and every 10 minutes, showing "A new version is available — Reload";
  (4) API calls time out after 30 s, and a lazily loaded chunk that vanished reloads once.
  Alternative: a service worker. Rejected: it adds its own caching layer, which is the usual
  cause of stale apps.
- **2026-12-03: Phone layout.** Nothing may make the document wider than the screen, because
  mobile browsers then lay the whole page out wider and zoom it out (that is what broke
  zooming). The header folds its actions into a "⋯" menu below 1024 px, the tabs shorten, the
  side and flow panels become bottom sheets, the model tree and what-if panel overlay the page,
  and infrastructure lanes stack. Inputs use 16 px text on phones, since iOS zooms in on smaller
  inputs and does not zoom back out. Page zoom stays enabled (accessibility).
- **2026-12-03: Real-time collaboration over Server-Sent Events.** Every mutation already
  returns a ChangeSet; core now also hands it to an `onChange` listener after commit (never for
  a rolled-back transaction), with the landscapes it touched. The server pushes it to everyone
  with that landscape open over `GET /api/live` (SSE), marked with the tab that caused it so it
  is not echoed back; AI agents writing over MCP or REST show up live too. Presence (name,
  colour, view, diagram, selection, pointer) is sent with `POST /api/live/presence`, throttled to
  ~8/s. Conflicts are last-write-wins per record, which is what the per-record PATCH API already
  does; a field you are typing in is never overwritten by someone else's edit until you leave
  it. A reconnect reloads the landscape to catch up. Signed-in people appear under their
  account name; guests pick a name (random by default). In demo mode, tabs of one browser share
  the database: a BroadcastChannel keeps each tab's in-memory copy and screen in step.
  Alternatives: WebSockets (two-way, but needs upgrade handling in every proxy, and SSE
  reconnects by itself), CRDTs (Yjs) for character-level merging, rejected as heavy for
  structured records edited field by field. Limitation: live updates reach the clients of one
  server process (see IDEAS.md for multi-replica fan-out).
- **2026-12-03: Links between landscapes are their own records, owned by the "from" side.**
  A `LandscapeLink` points from a system/app/store (or the whole landscape) to a landscape and
  optionally an object in it, on this instance or on a connected one, with a description and
  technology. It belongs to the source landscape, so it is exported, imported and deleted with
  it (export format v5, migration `0005_landscape_links`). It remembers the target's names so a
  deleted target, or an instance that can no longer be reached, still shows something useful (⚠).
  Alternatives: cross-landscape `Connection`s, rejected because every diagram, lifting,
  delivery and failure-analysis rule assumes both ends are in one snapshot; a shared "global"
  object registry, rejected as a much bigger model change. Only systems, apps and stores can be
  linked, which is what other teams see of a landscape anyway.
- **2026-12-03: The landscape map is derived, not stored.** `buildLandscapeMap` (pure, in
  `@archlens/model`) builds it from every landscape's catalogue, the links, and what connected
  instances answer at that moment; the web draws it with ELK. Both directions between two
  landscapes are drawn as one line with two arrowheads (two lines overlapped and could not be
  clicked apart). Every landscape a connected instance shares is on the map, linked or not, so
  people can discover them. Hand-dragged positions are not saved (IDEAS.md).
- **2026-12-03: Instance connections with exchanged keys.** Each side generates a key
  (`archlens-key-1.` + base64url JSON of its URL, name and a random 256-bit secret) and hands it
  over out of band. The connection is open only when each side holds the other's key: callers
  authenticate with `Bearer <secret>`; we keep a SHA-256 of the secret we issued (compared in
  constant time) and the other side's secret in plain text, because we must present it. Either
  side closes: both secrets are wiped and the other side is told (`/peer/bye`); if it is
  offline, its next call is refused (401) and it marks itself closed. Only a catalogue is shared
  (landscape names; systems, apps and stores with name, type, description), plus the links that
  point at the other side so it can show them as incoming. Alternatives: OAuth client
  credentials between instances (needs an authorization server), mutual TLS (needs a CA and
  proxy configuration), one shared secret (cannot tell who closed it, and one side could not
  rotate alone). The peer endpoints are exempt from session sign-in (they have their own bearer
  check); the admin endpoints are not. Instances are reached at `PUBLIC_URL`, falling back to
  the request's host; the name is `INSTANCE_NAME`, then `BRAND_NAME`.
- **2026-12-03: Four fixed, ordered roles, instance-wide.** Viewer < Developer < Architect <
  Admin; each permission (read, edit, manageLandscapes, admin) needs a minimum role. The server
  decides the permission from the method and route pattern in one place (`permissionFor`), so new
  routes are protected by default (writes need `edit`). Alternatives: per-landscape ACLs or custom
  roles, kept for later (IDEAS.md) because they need a much bigger UI and most teams start with
  four roles. Roles are stored in a new generic `settings` table (key/value JSON, migration 0006) rather than a users table, because archlens has no user accounts of its own: people come
  from OAuth or `AUTH_USERS`.
- **2026-12-03: Until someone is an admin, everyone is.** Upgrading an instance with sign-in
  must not lock people out of what they could do before. `AUTH_ADMINS` (fixed, cannot be changed
  in the app) is recommended and the server warns without it. The last admin and your own admin
  role cannot be removed.
- **2026-12-03: Sharing is opt-in per landscape.** Connected instances previously saw every
  landscape; now they see nothing until an admin shares it, with everyone or chosen instances,
  and may hide systems, apps and stores (with everything inside them). Safer default for an
  architecture model, which often reveals sensitive systems.
- **2026-12-03: Instance connections use Ed25519 key pairs and a one-paste invitation.** Each
  instance has a signing key pair (Node's built-in crypto, no new dependency). An invitation
  carries the inviter's public key and a one-time token; the invited server completes a signed
  handshake on its own and pins the inviter's key from the invitation, so admins paste once
  instead of exchanging two keys. Every later call is signed over method, path (from
  `/api/federation/peer/` on, so path prefixes on reverse proxies don't break it), time, nonce
  and body hash; replays are refused with an in-memory nonce cache over the 5-minute window.
  Alternatives: mutual TLS (needs certificate management on both sides and proxy configuration),
  HTTP Message Signatures (RFC 9421, more general than needed here), keeping shared secrets
  (a leaked database could be used to impersonate us). The peer's public key and the invitation
  hash reuse the existing `instance_peers` columns (prefixed `ed25519:` / `invite:`), so no
  schema migration was needed and v1 connections keep working. The private key is stored in the
  instance settings table; a key file or KMS is noted in IDEAS.md.
- **2026-12-03: History as commits of before/after records, written in the change's own
  transaction.** Each mutation already knows the records it writes; `Ctx` now also remembers how
  each looked before, and `recordHistory` writes one commit per landscape touched before the
  transaction commits. Revert and restore compute target records and go through the same
  integrity check as every other change, producing new commits (history is append-only, like
  git). Alternatives: full snapshots per commit (simple, but big for large landscapes and every
  drag), event sourcing as the primary store (a rewrite of all five adapters), or a separate
  git repository on disk (no MongoDB/browser support, and diffing JSON files is coarser than
  diffing records). Drags fold into one commit per person per 5 minutes.
- **2026-12-03: AI agent edits: committed at once, played back step by step.** The user wants to
  watch an agent build the model. Applying a `sync_model` op by op with pauses would hold a
  transaction open or leave half a model on failure, so the change is committed atomically and
  only the live broadcast is staged (`stageChanges`: parents first, each object with its
  placements, at most 40 steps, 150 ms apart, events kept in order by a queue). One request =
  one commit: an agent's commit stays open (`sealed: false`) and absorbs its following calls
  until `finish_change`, someone else's commit, or 10 idle minutes; the stateless MCP endpoint
  has no notion of a "prompt", so the agent is asked to mark the end itself.
- **2026-12-05: Installable app with a small hand-written service worker, network first.**
  Browsers only offer installation with a manifest and (Chrome) a service worker. The worker is
  generated at build time from `apps/web/sw-template.js` with the build id and the hashed bundle
  files; page loads always try the network first (so the new-version banner and server-side
  branding keep working, and nobody runs a stale build while online), hashed files are cache
  first, and `/api`, `/mcp` and `version.json` are never touched (no stale data, live updates
  and sign-in redirects unaffected). Old caches are dropped when a new build activates.
  Alternative: `vite-plugin-pwa`/Workbox (a large dependency tree for a 90-line worker, and
  precache-first defaults that fight the update banner). The manifest uses relative URLs so one
  file works under any base path; branding is applied at build time and by the Docker
  entrypoint rather than by a manifest generated in the page (blob/data manifests can't use a
  relative `start_url` and are ignored by some browsers). Playwright blocks service workers by
  default (they hide requests from `page.route`); one test opts in.
- **2026-12-05: MCP surface designed for token cost and round trips.** Measured with
  `bench:mcp`: the tool list cost about 8,000 tokens on every agent turn (`sync_model` alone
  12,300 characters: the format guide inlined next to a schema saying the same) and answers
  carried ids, pretty-printed JSON and timestamps. Calls took milliseconds; the time an agent
  takes is its model turns. So: 22 tools became 15 (one `delete`, `describe_landscape` views,
  no `export_landscape`, which could exceed a context window on its own); a short `sync_model`
  description pointing to the guide resource; advertised schemas without validation-only
  keywords, by wrapping the SDK's tools/list handler (the server still validates with the full
  zod schema; if a future SDK moves the handler the full schema is served, nothing breaks);
  paths instead of ids by default (every tool resolves paths; connections as "From -> To");
  compact JSON without empty fields; `depth` and `scope` for big landscapes and a 50,000-char
  answer cap with a hint. Fewer turns: `commit_message` on `sync_model` replaces the separate
  `finish_change`, dry runs only with `prune`, and a per-connection default landscape (header,
  query or env var). Alternatives: a separate lean zod schema per tool (two schemas to keep in
  sync), dynamic tool loading (clients differ in support), MCP sessions to remember the landscape
  (the endpoint is deliberately stateless).
- **2026-12-05: Drawing connections by dragging follows the model's rules.** A drag only lights
  up boxes it may connect to (not itself, its parent or a child: the server refuses those, and
  the right connection is between the parts). It asks before a second connection between the
  same pair (usually a mistake, sometimes a second purpose) and before a direct link the diagram
  already shows lifted from inner parts (it would say the same, less precisely). A drop on empty
  space offers only the types allowed on that diagram's level and creates box and connection as
  one undo step. Flows are untouched: they reference connections, and a new connection is just
  a candidate step. Touch screens have no hover, so the dots show on the selected box, at a
  constant on-screen size whatever the zoom, and a phone pans the selected box above the bottom
  sheet. "Connect to" in the side panel is the keyboard and accessibility path. Alternatives:
  connection mode toggled by a toolbar button (one more mode to understand), dropping anywhere
  on the box as a target with no handles (conflicts with moving boxes).
- **2026-12-05: Lines between the same boxes get lanes; users can drag a line's shape.** Two
  connections between the same boxes (one each way, or two purposes) were drawn on the same
  path, so one hid the other. Every line between a pair now gets its own lane automatically, so
  nothing is hidden without anyone doing anything. On top of that a direct line can be dragged
  by its label (or a grip in its middle when it has none): the curve passes through that point,
  stored per diagram on the diagram's connection row (`bendX`/`bendY`, an offset from the point
  halfway between the boxes, so the shape follows when boxes move). Layout, not model: it
  doesn't touch the connection, flows or other diagrams. Implied (lifted) lines get lanes but
  can't be dragged: they aren't stored anywhere and change with the model. Alternatives:
  waypoints/orthogonal routing (more to store and edit, and more to get wrong on phones),
  dragging the line itself (the line is the click target for selecting it).
- **2026-12-05: Monitoring: Prometheus with its own credentials, logs to Loki or OTLP.**
  `/metrics` only exists when `METRICS_TOKEN` or a metrics user is configured, and only those
  credentials open it: not sign-in sessions, not `MCP_TOKEN` (a scraper shouldn't be able to
  edit, and an editor shouldn't need metrics). Bearer and Basic are what Prometheus supports
  natively; comparisons hash both sides first, so neither content nor length leaks. Request
  metrics use the route template, never the URL (no ids or names in Prometheus, bounded series).
  Logs keep going to stdout (Docker, Kubernetes and Promtail/Alloy setups keep working) and can
  also be pushed to Loki's HTTP API (self-hosted or Grafana Cloud) and/or OTLP/HTTP JSON, which
  covers Grafana Alloy, Datadog, New Relic, Honeycomb, Elastic and others through the standard
  `OTEL_*` variables. Both are small in-process batchers (prom-client and pino were already the
  ecosystem's defaults; pino is Fastify's logger): no OpenTelemetry SDK (a large dependency
  tree for one signal) and no pino transport workers (they don't survive bundling). Shipping
  never blocks a request: bounded buffer, retries, then drop with a rate-limited warning on
  stderr. Redaction happens before any destination. The `monitoring` compose profile is a
  starting point bound to localhost; Prometheus gets the token through a file written by its
  entrypoint because its config can't read environment variables.
- **2026-12-12: The large demo landscape is data plus an automatic layout.** Seventy diagrams
  placed by hand would be thousands of coordinates nobody maintains. A small layered layout in
  the seed (longest path from left to right, barycentre ordering, tall columns dealt over
  narrower ones; on a system or app diagram the parts in the middle with callers on the left and
  dependencies on the right, so the scope's frame holds only its own parts) keeps the definition
  to the model itself. Alternative: running ELK at seed time (it lives in the web app, not in the
  model package that the server and the browser share).
- **2026-12-12: All-in-one image runs the server and nginx side by side under a bash
  supervisor.** It reuses the web image's nginx configuration and branding script unchanged, so
  the three images cannot drift; whichever process exits takes the container down for Docker to
  restart, and SIGTERM reaches both. Alternative: serving the static UI from Fastify, which
  would duplicate the caching, SPA fallback, manifest and branding rules nginx already has.
- **2026-12-12: The Retail Group layout is optimised offline for straight lines, and stored.**
  The canvas draws connections as near-straight lines between box borders, so what makes a big
  diagram readable is few crossings and no line running through a box. ELK's layered layout
  optimises for its own routed edges, which archlens doesn't draw: on the context diagram it
  spread the boxes wide and still left 170+ straight-line crossings. `pnpm layout:demo` places
  boxes on a grid and runs simulated annealing on length, lines through boxes and crossings (a
  scope's own parts stay inside its frame, outside boxes around it), then writes the positions to
  `demo-enterprise-layout.ts`. Seeding stays instant and deterministic, and a test fails if the
  model and the stored layout drift apart. The seed's layered layout remains the fallback for any
  diagram the file doesn't cover.
- **2026-12-12: Focus instead of fewer lines.** Hovering a box draws its lines stronger and fades
  the others; selecting one also fades boxes it doesn't talk to. Labels are hidden below 45 %
  zoom (unreadable there, and they cover other lines) except on focused lines and flow steps.
  Hover only touches the lines, never the boxes, so it can't rebuild them mid-gesture.
  Alternative: hiding lifted lines on scope diagrams, which would change what lifting means.
- **2026-12-12: Lines going the same way share a trunk.** At a busy box, lines of the same kind
  that leave the same side within 60° of each other run together for the last stretch (at most
  130 px, and never into another box) and fan out beyond it. Lines in both directions can share
  a trunk; each keeps its own arrowhead, and the two lines of a pair part only in the middle,
  where their labels are. Every line is still drawn whole, so hover, selection and flow
  playback still pick out one line from end to end. Worked out on the canvas from where the
  boxes are, so it follows dragging and needs nothing stored. Lines bent by hand are left alone.
  Alternatives: orthogonal routing (a router in the browser and many more corners) or merging
  lines into one (loses the labels and which connection is which).
- **2026-12-12: Zoomed into a system, lines that don't touch it are hidden by default.** On a
  system or app diagram, a line between two boxes outside the scope says how the neighbours talk
  to each other, which is the parent diagram's subject. They are left out unless the person asks
  for them with the pill next to the zoom buttons, which also says how many are hidden; the
  choice is remembered in the browser. A hidden line still shows while it is selected (from the
  side panel) or a playing flow reaches it. A display preference, not part of the model: nothing
  is stored per diagram and exports show what is on screen. Alternative: per-diagram hiding as
  stored data, which only works for direct connections and would need setting on every diagram.
- **2026-12-14: UML views are derived, never stored.** Sequence, use case, component and
  deployment diagrams are computed from the objects, connections, flows and hosts that already
  exist (`packages/model/src/uml.ts`), so they cannot drift from the C4 diagrams and need no
  migration or export format change. A flow becomes a sequence diagram at three depths
  (System Sequence Diagram with every system a black box, the depth of the flow's own diagram,
  or full detail) by choosing which boxes are "opened" and lifting each step's ends to the
  nearest visible box, the same idea as connection lifting. Without a flow the order is
  inferred: a depth-first walk along outgoing connections from an actor or system, replies after
  synchronous calls, none after messaging, and on through a queue to its consumers. Use cases
  are a system's flows plus what actors do with it directly; component interfaces are one per
  technology a part is called with; deployment nodes are an environment's hosts plus shared
  ones. The UML tab opens the view that fits what is on screen (a playing flow → its sequence,
  a system or app diagram → its components, Delivery/Infrastructure → deployment), and going
  back to Diagrams lands on the matching C4 diagram. Rendered as plain SVG with attribute
  colours (exports look the same outside the app); graph-shaped views use the same elkjs as the
  canvas, with nested layout and room reserved for labels. PlantUML (all kinds) and Mermaid
  (sequences) text for wikis and docs. Alternatives: storing UML diagrams as their own
  editable records (a second source of truth) or rendering with PlantUML/Mermaid libraries
  (large bundles, and no click-through to the model).
- **2026-12-14: Code links live on the objects; code is read live and never stored.** Each
  object has a `source` (`repo`, `ref`, `path`), inherited by its children, with a pipeline's
  repository as a one-click suggestion (`resolveSource`). It is model data, so it travels with
  exports (format 7), history, sync and MCP; a separate binding table (as first proposed) would
  have needed its own sync, export and history paths for one string triple. File contents,
  commits and pull requests are fetched from GitHub/Gitea on demand through one small adapter
  (`packages/core/src/git.ts`, plain `fetch`, so the browser demo reuses it for public GitHub)
  and cached in memory for a minute, keyed by token. Requests go only to configured hosts.
- **2026-12-14: Code is read with the person's own access.** archlens roles are not repository
  permissions. People connect their GitHub/Gitea account (OAuth with PKCE; GitHub Apps
  recommended), and the token lives in an AES-256-GCM-encrypted HttpOnly cookie, never in the
  database. An instance token is lent for reading only when sign-in is off or an admin opts in
  (`GIT_SHARE_INSTANCE_TOKEN`); scans may always use it, since they return names and paths, not
  code. Alternative: storing tokens server-side per user, which needs a user table and key
  management that archlens otherwise avoids.
- **2026-12-14: The scanner proposes a sync spec; people apply it.** Deterministic detectors
  (manifests, Dockerfiles, compose, Kubernetes, configuration URLs, OpenAPI, CI workflows,
  CODEOWNERS, code folders and imports) produce facts with file:line evidence
  (`packages/core/src/scan.ts`), and `proposeFromScan` turns them into the existing sync format,
  matched to the model by bound folder, then by normalised name, then by host name across the
  landscape. The existing preview/apply flow, one-commit history and live playback do the rest,
  so a scan can never change the model silently. A proposal only adds and fills in (no prune),
  keeps existing names and merges technologies, so manual edits always win. Only the files that
  matter are read (by name from the tree listing, plus up to 12 small code files per component
  folder), not a clone or tarball, so it works the same against GitHub's and Gitea's REST APIs
  and from the browser. Components come from code folders (only with at least two code files)
  and their connections from imports; AI is not needed, and the existing ✦ AI prompt and MCP
  remain the way to name and describe things further.
- **2026-12-14: Webhooks flag code changes; they don't rescan.** A signed push marks the objects
  whose own folder it touched (setting `git:activity:<landscape>`), with "structural" set when
  manifests, Dockerfiles, compose files or workflows changed. People decide whether to scan.
  Rescanning on every push would spend API quota on every commit and could only propose, not
  apply, anyway.
- **2026-12-15: Code is a C4 level, not a dialog.** C4's fourth level is code, so a component's
  code opens like any other zoom (same button, keys and breadcrumbs) on a page of its own
  (`/l/:id/code/:objectId`), rather than a modal from the side panel. The outline of a file is
  line-based patterns per language (`apps/web/src/lib/outline.ts`), not a parser: it only helps
  people find their way and never feeds the model, so a small miss costs nothing, and it keeps
  parsers for a dozen languages out of the bundle. Shared views do not offer it.
- **2026-12-31: As few packages as possible.** Every package is code somebody else can change, so what
  Node has built in or takes little code is ours: SQLite (`node:sqlite`), `.env` files, the MCP server
  (`packages/mcp/src/protocol.ts`), metrics (`observability/prometheus.ts`), QR codes, IndexedDB and the
  interface's store. The server is one bundle, so its image has no `node_modules`. What stays, and how it
  is guarded, is in [SECURITY.md](SECURITY.md).
- **2026-12-31: MongoDB support is gone.** It was the only database without SQL, with its own adapter,
  migrations, driver and test container, and the only one where a cascade could stop halfway. Entries above
  that mention it are history. Finding MongoDB in scanned code stays.
- **2027-01-01: MCP measured with a small model; `sync_model`'s schema in words, landscapes found.**
  A small model answered questions and made changes over Atrium's gateway, with the results checked
  against the database. A third of its archlens searches failed first on "several landscapes exist", so
  `search_model` now looks in all of them and a tool that names an object uses the one landscape that
  has it; it asks when several do, and `delete` always wants the name. The nested spec schema (5,000
  characters, on every turn) became one line per list in the description: 18 of 18 change tasks were
  right either way, with 25% fewer tokens. A test checks that the description names every field. Alternative:
  a shorter schema with fewer levels (still twice as long, and a second schema to keep in step).
