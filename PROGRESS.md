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
- [x] Quiet "Buy me a coffee" link with a generated PayPal-styled QR; off for rebranded products
- [x] E2E (Playwright) in both modes, screenshots in `docs/screenshots`
- [x] README, DECISIONS, UPGRADING, docs for AI/MCP and white labeling, MIT licence
- [x] Pushed to GitHub (`claude/fervent-gauss-rs1fml`)

## Status (2026-12-03)

- Unit tests: model 77, storage 59, core 48, mcp 4, web 19, server 27 (all passing; storage
  contract tests also verified against real PostgreSQL, MySQL, MariaDB and MongoDB containers).
- E2E: 31 passed, 2 skipped across full-stack, demo and auth (OAuth round trip against a mock
  OpenID Connect provider). MCP-through-proxy is full-stack only; demo reset is demo only.
- Docker: every compose profile (default SQLite, postgres, mysql, mariadb, mongodb) starts and
  reports its driver on `/api/health` through nginx on :8080, `/mcp` answers, BRAND_* env vars
  produce `branding.json`, and sign-in works through the proxy (password login, MCP token,
  stdio MCP, OAuth redirect URI derived with the right host, port and scheme).

## Log

- **2026-12-02:** M0 skeleton, M1 model core, storage adapters and contract tests, core
  services, server, web editor (M3–M7), demo mode, upgrade safety.
- **2026-12-02:** Delivery view; sync format, AI assistant and MCP server; white labeling.
- **2026-12-03:** Fixed the server image missing `kysely` at runtime (found by the Docker check).
  Optional sign-in: OAuth2/OpenID Connect and password.
- **2026-12-03:** "Buy me a coffee" (footer, demo banner, shortcuts dialog, one-time card),
  runtime QR generation, README, PROGRESS checklist.
