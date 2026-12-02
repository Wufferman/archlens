# Progress log

## 2026-12-02 15:30 — M0 skeleton + M1 model core

- Monorepo (pnpm workspaces), ESLint + Prettier, CI and Pages workflows.
- Server/web Docker images build; default `docker compose up` serves the hello page on :8080
  and `/api/health` answers through nginx (verified locally).
- `packages/model`: schemas, parent/placement/connection rules, cascade deletion plans,
  connection lifting, export/import (remap) and the shared demo landscape; 58 unit tests.
