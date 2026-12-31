# Upgrading archlens

Every new version of archlens upgrades an existing installation automatically, without data loss.
You don't need to run anything by hand.

## What happens when a new version starts

1. **Version check.** If the database was already upgraded by a _newer_ archlens, the server
   refuses to start and says so. It never "downgrades" or rewrites data it doesn't understand.
   Run the newer version again, or restore a backup.
2. **Automatic backup.** If schema migrations are pending and the database contains data, the
   server first backs it up to `DB_BACKUP_DIR` (default: `backups/` next to the SQLite file, or
   `/data/backups` in Docker): the database file for SQLite, every archlens row as JSON for other
   databases. It shares its unchanged parts with the nightly backups, so it takes little space.
   [docs/backups.md](docs/backups.md) says how to restore one.
3. **Migrations.** Pending migrations are applied in order. Each one runs exactly once, and the
   applied list is recorded in `archlens_migrations` (SQL) or `archlens_meta` (MongoDB).

With `DB_AUTO_MIGRATE=false`, a version that needs migrations stops with a message instead of
running against a schema it doesn't match. Back up the database, then start it once with
`DB_AUTO_MIGRATE=true`.

### Docker

```bash
git pull
```

```bash
docker compose up --build -d
```

Data lives in named volumes (`archlens-data`, `postgres-data`, …), which survive rebuilds. Use
the same `--profile` you used before. Avoid `docker compose down -v`, because `-v` deletes the
volumes.

### Demo mode (browser)

Demo data in IndexedDB is upgraded in place by versioned upgrade steps when the new page loads.
If the browser holds data from a newer build, the page shows an error and does not wipe it.

### Backups and moving between databases

**Export JSON** (UI or `GET /api/landscapes/:id/export`) is the portable backup format. Exports
from every past version stay importable: older format versions are upgraded on import, and a
golden file for each version is kept in `packages/model/test/fixtures/` and imported by the test
suite.

## Schema history

| Migration                       | Export format | Adds                                                      |
| ------------------------------- | ------------- | --------------------------------------------------------- |
| `0001_initial_schema`           | 1             | Landscapes, objects, connections, diagrams, flows         |
| `0002_delivery`                 | 2             | Environments, pipelines, deployment details               |
| `0003_infrastructure`           | 3             | Hosts: where apps run (see `docs/infrastructure.md`)      |
| `0004_pipeline_deploy_provider` | 4             | A pipeline's separate CD system (empty for existing ones) |
| `0005_landscape_links`          | 5             | Links between landscapes, connected instances             |
| `0006_instance_settings`        | 5             | Instance settings: people's roles, what is shared         |
| `0007_landscape_history`        | 5             | Git-style history of every landscape (commits)            |
| `0008_connection_bends`         | 6             | Where a line was dragged on a diagram (0, 0 for existing) |
| `0009_object_sources`           | 7             | Where an object's code is: repository, branch, folder     |

Each one only adds tables or columns with a default (or collections, indexes and default values in
MongoDB and the browser), so existing data is never lost. `0009` adds a column without a default
(MySQL cannot give a text column one); an empty value reads as "not linked to code". Migrations are also safe to re-run, for
databases such as MySQL that cannot roll back a schema change that was interrupted.

## MCP tools (server version 0.3)

No data changes, but agents see a smaller set of tools. Agents discover tools when they connect,
so nothing needs reconfiguring; scripts or saved prompts that name old tools need these names:

| Before                                                                        | Now                                                                              |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `get_delivery`, `get_infrastructure`, `resilience_report`                     | `describe_landscape` with `view: "delivery"`, `"infrastructure"`, `"resilience"` |
| `delete_object`, `delete_connection`, `delete_environment`, `delete_pipeline` | `delete` with `kind` and `ref`                                                   |
| `update_connection` with `connection_id`                                      | `update_connection` with `connection` (`"From -> To"` or id)                     |
| `export_landscape`                                                            | The app's export, or `GET /api/landscapes/:id/export`                            |

Answers leave out ids unless a tool is called with `ids: true`; every tool accepts paths.

## Rules for contributors (enforced by tests)

- Migrations are **append-only**: `packages/storage/src/sql-migrations.ts`,
  `MONGO_MIGRATIONS` in `mongo.ts`, `IDB_UPGRADES` in `indexeddb.ts`. Never edit, reorder or
  remove a released migration. Add a new one.
- Migrations must never lose data: add columns with defaults, and copy before you drop anything.
  Keep SQL portable across SQLite, PostgreSQL, MySQL and MariaDB.
- When you add a SQL migration, generate a golden database for the new schema and commit it:
  `pnpm --filter @archlens/storage exec tsx scripts/make-golden-sqlite.ts`. Never regenerate an
  old one. `test/upgrade.test.ts` opens every golden database with the latest code.
- When the export format changes, bump `EXPORT_VERSION`, add an upgrader to `EXPORT_UPGRADERS`,
  and commit a new `export-vN.json` golden file. Keep the old ones.
- The shared adapter contract checks that every database reports an up-to-date schema after
  migrating and can dump all of its data for backups.
