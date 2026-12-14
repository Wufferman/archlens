# Proposal: GitHub and Gitea integration

Status: **built** (2026-12-14), with these differences from the draft below: the binding is a
`source` field on objects rather than its own record, the scanner reads selected files through
the REST APIs instead of a tarball, webhooks flag changes rather than rescanning, and the items
in step 5 plus GitLab and PR comments are still open (see IDEAS.md). The user-facing guide is
[docs/git-integration.md](../git-integration.md).

Goal: every system, app and component in a landscape knows **where its code is**. People can
**read that code from the side panel** with their own GitHub or Gitea access, and archlens
**proposes the model from the code**: apps, stores, components and the connections between them.
It also notices when the code and the model drift apart.

## What archlens already has to build on

- **Pipelines carry a repository** (`repository`, `branch`, CI/CD provider) and the objects they
  ship. That is already a repo → app mapping for every pipeline in the model.
- **Objects carry links** (`links: {label, url}[]`). Today a repo URL can be added by hand there.
- **Sign-in with GitHub** (OAuth) and any OpenID Connect issuer. Gitea is an OIDC provider, so it
  works through `OAUTH_<ID>_ISSUER` today, but archlens only asks for the identity scopes.
- **A declarative, idempotent `sync` format** with a preview/apply UI and an MCP tool. Any
  automatic mapping should produce a sync document. Then the existing preview, apply, history
  (one commit) and live playback all keep working, and nothing new can change the model
  silently.
- **Instance key pair (Ed25519)** and secret handling. These can encrypt provider tokens at rest.

## 1. Linking objects to code (source bindings)

A new record, kept small:

```ts
SourceBinding {
  id, landscapeId,
  objectId,             // system, app, store or component
  gitConnectionId,      // which GitHub/Gitea instance (see 2.)
  repo: 'acme/webshop', // owner/name on that instance
  ref: 'main',          // branch or tag; empty → the repo's default branch
  path: 'services/api', // folder inside the repo ('' = whole repo)
  source: 'manual' | 'pipeline' | 'scanner',
  lastScannedCommit: '' // for drift (see 4.)
}
```

- **Inheritance:** a component without its own binding uses its app's repo, narrowed by a
  `path` (`services/api/src/orders`). An app inherits its system's repo in a monorepo. The
  side panel shows the nearest binding and says where it comes from.
- **Automatic bindings from pipelines:** each pipeline's `repository` + `branch` becomes a
  suggested binding for every object it ships (`source: 'pipeline'`). The user confirms it with
  one click. In a monorepo the scanner (3.) narrows the path.
- **Paste a URL:** dropping `https://gitea.example.com/acme/shop/src/branch/main/api` onto a box
  parses provider, repo, ref and path.
- Migration 0009 and export format v7. The sync format and MCP get `source: {repo, ref, path}`
  per object, so agents that already document the codebase can bind as they go.

## 2. Git connections and showing the code

**Connections (admin, per instance):** GitHub.com, GitHub Enterprise and Gitea/Forgejo instances,
each with a base URL and app credentials. One provider interface, two adapters:

```ts
interface GitProvider {
  listRepos(token, query): Repo[];
  tree(token, repo, ref, path): Entry[];
  file(token, repo, ref, path): { text; size; sha };
  archive(token, repo, ref): ReadableStream; // tarball for the scanner
  commits(token, repo, ref, path, n): Commit[];
  pulls?(token, repo, state): Pull[];
  webhook: { verify(req): boolean; parse(req): PushEvent };
}
```

Gitea's API is close to GitHub's (`/api/v1/repos/{o}/{r}/contents/{path}`, `/git/trees`,
`/archive/{ref}.tar.gz`), so the adapters are thin. GitLab could follow the same pattern.

**Whose access reads the code:** the viewer's own. When sign-in is GitHub or Gitea, archlens
asks for read access to repositories _incrementally_: a "Connect GitHub to see code" button the
first time someone opens the Code tab. Sign-in itself keeps the minimal scopes. archlens then
reads with that person's token, so **nobody sees code they could not see on GitHub/Gitea
anyway**. That matters, because archlens roles (Viewer, …) are not repository permissions.

- GitHub: a **GitHub App** with user-to-server tokens (fine-grained `contents:read`,
  `metadata:read`) is better than an OAuth app's broad `repo` scope.
- Gitea: OAuth2 application with `read:repository` scope (Gitea 1.20+ scoped tokens).
- People signed in another way (password, Google, Microsoft) can connect a Git account
  separately, or see links only.
- An optional **instance token** (GitHub App installation, Gitea bot user) is used only for the
  scanner and webhooks, never to show file contents to people.

**In the UI:** a **Code** tab in the side panel for a bound object:

- README of the bound folder (rendered Markdown), the file tree, and a read-only file viewer.
  Syntax highlighting is loaded on demand (Shiki or highlight.js in a lazy chunk). "Open on
  GitHub/Gitea" sits on every file.
- Last commits touching the path, open pull requests, CODEOWNERS for the path (shown as
  owners), and latest CI status (ties into the delivery view).
- A small badge on boxes that have code, and "Go to code" from UML component and deployment
  views.
- Nothing is copied into the archlens database: file contents are fetched live and cached
  briefly in memory (per user, keyed by commit SHA, so caching is safe).

The static demo has no server and no tokens. It could show public GitHub repos read-only through
the public API, or leave the feature out.

## 3. Mapping the model from the code automatically

A **scanner** that reads a repository snapshot (the tarball at a commit, not a clone) and
produces **facts with evidence**. A matcher turns the facts into a **sync proposal** against the
current model. The person reviews it in the existing preview UI, where every proposed box and
line says _why_ ("`docker-compose.yml:14`: service `orders-api` image `node:22`").

Deterministic detectors come first: they are cheap, explainable and need no AI.

| Detector              | Reads                                                                                       | Proposes                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Build manifests       | `package.json`, `go.mod`, `pom.xml`, `*.csproj`, `Cargo.toml`, `pyproject.toml`             | An **app** per deployable unit; **technologies** from frameworks (React, Fastify, Spring, ASP.NET)                        |
| Workspaces            | pnpm/npm/yarn workspaces, Go modules, Maven modules, .sln                                   | Apps vs libraries; libraries become **components** of the apps that use them                                              |
| Containers            | `Dockerfile`, `docker-compose*.yml`                                                         | Apps per service; **stores** from images (postgres, mysql, redis, rabbitmq, kafka); connections from `depends_on` and env |
| Kubernetes / Helm     | Deployments, Services, Ingress, ConfigMaps                                                  | Apps, their **hosts** (cluster, namespace), connections via Service names in env                                          |
| Terraform / Bicep     | Managed databases, queues, buckets, app services                                            | Stores, **hosts** per environment (infrastructure view)                                                                   |
| CI workflows          | `.github/workflows`, `.gitea/workflows`, `.gitlab-ci.yml`                                   | **Pipelines**, stages, environments (delivery view)                                                                       |
| API contracts         | OpenAPI, AsyncAPI, `.proto`, GraphQL schemas                                                | **Provided interfaces** (feed straight into the UML component view)                                                       |
| Configuration and env | `.env.example`, `appsettings*.json`, Helm values, `*_URL` / `*_HOST` vars                   | **Connections** with technology (`DATABASE_URL=postgres://…` → app → store, SQL/TCP)                                      |
| Messaging             | Topic/queue names in publish and subscribe calls and config                                 | Async **connections through the queue**, matched across repos by topic name                                               |
| Code structure        | Top-level folders under `src/`, packages and namespaces, plus an import graph (tree-sitter) | **Components** inside an app, and connections between them from imports, aggregated                                       |
| Ownership             | `CODEOWNERS`                                                                                | Owner tags per object                                                                                                     |

**Matching to the existing model** (so a rescan updates instead of duplicating):

1. Existing source bindings (a folder already bound to an object is that object).
2. Normalised names: `orders-api`, `OrdersApi`, `orders_api` and "Orders API" are the same.
   Also known aliases: service names, image names, k8s Service names and hostnames.
3. Technologies and parent (a component under the right app).
4. Otherwise a new object, marked "proposed".

**Across repositories:** connections are where code-level mapping usually fails. One repo calls
`http://orders-api/…` and another repo _is_ `orders-api`. The scanner keeps an **alias index**
per landscape: hostnames, service names, topic names and package names, mapped to bound objects.
A call to an alias becomes a connection to its owner even when the two live in different repos
(or, through landscape links, in different landscapes).

**Confidence and review:** each proposed change carries a confidence (an exact binding beats a
name match beats a heuristic). The default is "propose, a person applies". A landscape can opt
into auto-applying high-confidence changes on push, as one history commit authored by
"Git scanner". Manual edits always win: once someone has renamed or deleted something the
scanner proposed, it stays as they left it.

**AI as an optional second pass, not a requirement:** the scanner's facts (a few KB, not the
code) can go into the existing ✦ AI prompt or an MCP agent session. There an agent names and
describes components and fills gaps, and archlens itself still never calls an AI service.

## 4. Keeping it current: webhooks and drift

- A push webhook (GitHub App / Gitea webhook, signature verified) rescans only the bound paths
  that changed and stores `lastScannedCommit`.
- **Drift** = the scan's proposal is not empty. Boxes get a small badge ("code has 2 changes
  not in the model"). One click opens the proposal.
- **Pull request comments** (opt-in): "This PR adds a connection from Orders API to Redis, and a
  new app `notifications`", with a link to the preview. This is the item in IDEAS.md about drift
  reports in PRs, now with a concrete source of truth.

## 5. Security and privacy

- Least privilege: read-only contents and metadata. PR comments are a separate, optional
  permission.
- Tokens encrypted at rest with a key outside the database (or the instance key until the
  separate-key item in IDEAS.md lands), never logged and never sent to the browser.
- The scanner never executes repository code. It parses files only, with limits on archive
  size, file count and per-file size, and runs in a worker with a timeout. Generated and
  vendored folders are skipped (`node_modules`, `vendor`, `dist`, files marked
  `linguist-generated`).
- What is stored: bindings, facts (paths, names, line numbers) and the last scanned commit. Not
  file contents.
- Code view permissions come from the Git provider (the viewer's token), and edits from archlens
  roles.

## 6. Suggested order of work

1. **Bindings and links**: the `SourceBinding` record, suggestions from pipelines, paste-a-URL,
   sync/MCP/export support. Useful on its own and needs no tokens.
2. **Code tab**: GitHub and Gitea adapters, incremental "connect your account", README, tree,
   file view and commits.
3. **Scanner v1**: manifests, containers, compose, CI and env-var connections. Output is a sync
   proposal in the existing preview UI with evidence.
4. **Webhooks and drift** badges, then opt-in PR comments.
5. **Scanner v2**: import-graph components, OpenAPI/AsyncAPI interfaces, the cross-repo alias
   index and messaging. Optional AI enrichment through the existing prompt and MCP.

## Open questions

- One Git connection per instance or several (GitHub.com plus an internal Gitea)? The design
  allows several. The UI should start simple.
- Should components ever be proposed from folder structure alone, or only when there is an
  import graph behind them (fewer, better components)?
- Where should the scanner run for very large monorepos: in the server process, a separate
  worker container, or as a CI step that posts facts (a GitHub/Gitea Action calling the MCP
  `sync_model` with `dry_run`)? The last keeps code inside CI entirely.
