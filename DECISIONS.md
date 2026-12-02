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
