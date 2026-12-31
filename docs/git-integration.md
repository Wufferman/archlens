# Code: GitHub and Gitea

Every system, app, store and component can say **where its code is**. People can then read that
code from the side panel, archlens can **propose the model from the code** (apps, stores,
components and the connections between them), and push webhooks show which boxes' code changed.

Supported: **GitHub.com**, **GitHub Enterprise Server** and **Gitea / Forgejo**. Links into
GitLab are stored and opened, but GitLab is not read yet.

## Linking a box to its code

Select a box. The **Code** section in the side panel offers:

- **Link to code…**: paste a link to the repository or to a folder in it, for example
  `https://github.com/acme/shop/tree/main/services/api` or
  `https://git.acme.dk/team/shop/src/branch/main/services/api`. archlens reads the host, owner,
  repository, branch and folder from it. `acme/shop` alone means GitHub.
- **Inherited**: a box without its own link uses its parent's. A component inside an app linked
  to `services/api` has its code somewhere in there. **Set own folder** narrows it with a folder
  path (`services/api/src/orders`).
- **Suggested by a pipeline**: a box shipped by a pipeline with a repository (Delivery view)
  shows that repository as a suggestion. **Link to this repository** keeps it.
- Boxes with code show a small `</>` mark on every diagram.

The link is part of the model: it is in exports (format 7), the history, the sync format
(`"source": {"repo": "…", "ref": "main", "path": "services/api"}`, which children inherit) and
`get_object` over MCP. An agent that documents a codebase can bind boxes as it goes.

## Reading the code

The code is the fourth C4 level, reached the same way as the other three: **zoom into a box**.
A box that has no diagram inside it (usually a component) but has code shows a `<>` zoom button
instead of the magnifier; that button, **Z** / **Enter** on the selected box, a double-click in
read-only mode, or **View code** in the side panel opens its Code page, with breadcrumbs
`Context › System › App › Component` and **Backspace** / **Up** back to the diagram. A box's own
folder is also printed on it, under its name.

The Code page shows:

- the box's description, its repository and folder (inherited from the app around it when the
  box has none of its own) and the branch;
- **Files**: the folder's tree; open a file to read it (text up to 512 KB; binary files are not
  shown) with line numbers, and an **outline** of its classes, interfaces, functions, methods and
  HTTP routes (TypeScript/JavaScript, Python, Go, Java/Kotlin/C#, Rust, Ruby, PHP) that jumps to
  the line. **Open on GitHub/Gitea** opens the same file there;
- the folder's **README** (Markdown, rendered safely, no HTML) when no file is open;
- **commits** touching the folder, and open **pull requests**.

Shared read-only views (`/view/…`) never link to code: they are meant for people outside the
landscape.

Nothing is copied into the archlens database. Files are read live and kept in memory for a
minute (per token, so one person's access is never served to another).

### Whose access reads the code

archlens roles are not repository permissions, so by default code is read with **the person's
own access**:

| Situation                                                   | Reads with                                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| The person connected their GitHub/Gitea account (see below) | Their token: they see what they could see on the host                              |
| Sign-in is off, and an instance token is set                | The instance token (everyone who reaches archlens is trusted)                      |
| Sign-in is on, an instance token is set                     | Public repositories only, unless `GIT_SHARE_INSTANCE_TOKEN=true`                   |
| No token at all                                             | Public repositories only (anonymous: GitHub allows 60 requests an hour per server) |

**Scanning** always may use the instance token: it shows names and file paths, not code.

The in-browser demo reads public GitHub repositories straight from the browser (anonymously).

## Proposing the model from the code (scan)

On a system, app or store, **Scan code…** reads the repository at the bound folder and shows a
**preview**: what would be added (`+`) or filled in (`~`), with **why** for every item
(`docker-compose.yml:14 Compose service orders-api`, linked to the line on the host). Applying
it is one commit in the history. A scan **never deletes or renames** anything, and keeps
existing names and technologies: it only adds and fills in.

What is read (parsed, never run):

| Source                                                                                                              | Finds                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`, `go.mod`, `pom.xml`, `build.gradle`, `*.csproj`, `Cargo.toml`, `pyproject.toml`, `requirements.txt` | Apps (runnable) and libraries; technologies from frameworks (React, Fastify, Spring Boot, ASP.NET Core, Gin, FastAPI…)                                                        |
| `Dockerfile`                                                                                                        | An app; the runtime (Node.js, Python, Go, Java, .NET, nginx…)                                                                                                                 |
| `docker-compose.yml` / `compose.yaml`                                                                               | Apps (built here) and **stores** (postgres, mysql, redis, rabbitmq, kafka, mongo… images); connections from `depends_on` and environment URLs                                 |
| Kubernetes manifests (`k8s/`, `deploy/`, `manifests/`…)                                                             | Workloads, their Services (host names), env connections                                                                                                                       |
| `.env.example`, `appsettings*.json`, `application*.properties/yml`                                                  | Connections from URLs, JDBC URLs and connection strings (`DATABASE_URL=postgres://orders-db/…` → a PostgreSQL connection to Orders DB). Real `.env` files are never read.     |
| OpenAPI / Swagger files                                                                                             | `REST` and a description for the app that serves them                                                                                                                         |
| `.github/workflows`, `.gitea/workflows`, `.gitlab-ci.yml`, `Jenkinsfile`                                            | **Pipelines** (system scans), with their branch, environments and the apps they ship (`on.push.paths`)                                                                        |
| `CODEOWNERS`                                                                                                        | Owner tags (`@acme/payments`)                                                                                                                                                 |
| Code folders and imports (app scans)                                                                                | **Components** (`src/orders`, `internal/billing`, Java packages…) and connections between them from imports (TypeScript, JavaScript, Python, Go, Java, Kotlin, C#, Rust, PHP) |

**Scanning a system** proposes its apps and stores. In-repo libraries become components of the
apps that use them. **Scanning an app** proposes its components and what it talks to.

**Matching** keeps your model: a box linked to the same folder is that box; otherwise names match
however they are written (`orders-api`, `OrdersApi` and "Orders API" are the same). New boxes get
readable names ("Orders API"). A host name in configuration is matched against the whole
landscape: `https://api.stripe.com` becomes a connection to your "Stripe" system. Hosts that match
nothing are listed, so you can add them.

Limits: up to 250 configuration files and 250 code files (12 per component, the smallest first),
256 KB each. Generated and vendored folders (`node_modules`, `vendor`, `dist`, `bin`, `obj`…) and
tests are skipped.

## Software inventory (SBOM)

`GET /api/landscapes/:id/sbom` answers with a [CycloneDX 1.6](https://cyclonedx.org) SBOM of what
the landscape's apps, stores and systems run, for vulnerability watchers such as an ISMS
([Fathom](https://github.com/Wufferman/fathom)'s CVE watch reads it daily) or Dependency-Track:

- **Packages** from lockfiles and pinned manifests: npm (`package-lock.json`, pnpm, yarn),
  Python (`requirements*.txt` with `==`, Poetry, uv, Pipfile), Go (`go.mod`), .NET (`*.csproj`,
  `packages.lock.json`), Maven (`pom.xml` with literal versions), Cargo, Composer and Bundler.
  npm development dependencies and test scopes are left out.
- **Container images** from Dockerfiles (`FROM`, including `ARG` defaults), compose files and
  Kubernetes manifests, as `pkg:docker` package URLs. Well-known server products (PostgreSQL,
  MySQL, MariaDB, MongoDB, Redis, nginx, Apache httpd, Tomcat, Node.js, PHP, Python, Keycloak,
  Grafana, Gitea and others) also get a **CPE** when the tag is a precise version (`postgres:16.4`,
  not `postgres:16` or `latest`), so they can be checked against the NVD.
- **Technology tags with a version** on any app, store or system (`PostgreSQL 16.4`, `nginx 1.27`),
  for things not linked to code.

Each component names the object it belongs to (`archlens:object-id`, `archlens:object-name`,
`archlens:object-type`) and where it was found (`archlens:evidence`, repository, file and line).
Each linked folder is read once; an app that only inherits its system's link is covered by the
system. A repository that cannot be read is named in `metadata.properties` (`archlens:note`) and
the rest is still returned.

The SBOM is read with the **instance token** (`GITHUB_TOKEN`, `GITEA_TOKEN`), like the scanner, so
every caller gets the same answer; it is cached for ten minutes and whenever the landscape changes.
It lists names and versions, never code. For a machine reader, set `MCP_TOKEN` and preferably
`MCP_TOKEN_ROLE=viewer`, and give it that token as a bearer token.

## Code changes (push webhooks)

With `GIT_WEBHOOK_SECRET` set and an instance token (`GITEA_TOKEN` or `GITHUB_TOKEN`) that has
admin rights on the repositories, archlens adds the webhooks itself: **Watch pushes** is ticked when
you add repositories from a list, and the code panel of a box shows **Watch pushes** for one that is
already in the model. Running it again updates the webhook (a changed secret takes effect). The
webhook points at `PUBLIC_URL`, or the address archlens was reached at when it is not set.

Without such a token, add the webhook on GitHub or Gitea by hand:

- **URL**: `https://archlens.example.com/api/git/webhook`
- **Content type**: `application/json`
- **Secret**: the value of `GIT_WEBHOOK_SECRET`
- **Events**: just the push event (and pull requests, for [comments on them](#pull-requests))

Every push to a box's branch that touches files in its folder puts a dot on the box (blue: code
changed; amber: build or deployment files changed, so a scan may find something). The side panel
shows the commit, links to the changes and has **Mark as seen**. Only boxes with their own link
are flagged. Signatures are checked (`X-Hub-Signature-256` / `X-Gitea-Signature`); unsigned or
wrongly signed requests are refused.

## Model out of date (nightly drift check)

Every night (at `GIT_DRIFT_CHECK_HOUR`, server time, 3 by default) archlens reads the code of every
system, app and store with its own code link, with the instance token, and works out what a scan would
change. A box whose model no longer matches gets a red dot, and its code panel says how many changes
the code suggests, with **Review the changes**. Once the model matches again (after applying, or
because the code changed back), the next check takes the dot away. Files read before come from the
shared cache, so a repository that did not change costs one listing. Admins can run it at once with
`POST /api/admin/drift-check`.

**View → Checks** in the diagram toolbar lists every box that is out of date, with **Review** for each and
**Scan all**. Connected to [Atrium](atrium.md), people get one notification when a check finds
boxes that were not out of date before.

## Pull requests

With `GIT_PR_COMMENTS=true` (next to `GIT_WEBHOOK_SECRET`), archlens comments on pull requests that
change the architecture: what the model would get once merged, what is no longer in the code, and
the [architecture rules](rules.md) it would break. There is one comment per pull request, updated
with every push, and none when nothing changes. It covers boxes with their own code link to the
branch the pull request goes into.

- The instance token needs to be allowed to comment: _Pull requests: write_ on a fine-grained GitHub
  token, `write:issue` on a Gitea token.
- The webhook has to send pull requests too. Webhooks archlens adds do; run **Watch pushes** again
  for the ones it added before. By hand, tick **Pull requests** (in Gitea also **Pull request
  synchronized**).
- Everyone who can read the pull request can read the comment, with the names of your landscape,
  systems and apps in it. Leave it off for public repositories when those names are not public.

## Configuration

GitHub.com works without configuration (public repositories). Everything else is optional:

| Variable                                   | Meaning                                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`                             | Instance token (fine-grained, read-only Contents and Metadata), for private repositories and higher rate limits               |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Let people **connect their GitHub account** (a GitHub App's or an OAuth app's credentials)                                    |
| `GITHUB_SCOPES`                            | OAuth scopes (default `repo`; ignored by GitHub Apps, whose permissions apply)                                                |
| `GITHUB_URL`, `GITHUB_API_URL`             | GitHub Enterprise Server (`https://github.acme.dk`; the API defaults to `<url>/api/v3`)                                       |
| `GITHUB_ENABLED=false`                     | Do not read from GitHub at all                                                                                                |
| `GITEA_URL`                                | Your Gitea or Forgejo, e.g. `https://git.acme.dk`                                                                             |
| `GITEA_NAME`                               | Shown in the UI (default `Gitea`)                                                                                             |
| `GITEA_TOKEN`                              | Instance token (a bot user's token with `read:repository`)                                                                    |
| `GITEA_CLIENT_ID`, `GITEA_CLIENT_SECRET`   | Let people connect their Gitea account (an OAuth2 application in Gitea)                                                       |
| `GITEA_SCOPES`                             | Default `read:repository read:user`                                                                                           |
| `GIT_SHARE_INSTANCE_TOKEN`                 | Read code with the instance token for people without a connected account (default: on when sign-in is off, off when it is on) |
| `GIT_WEBHOOK_SECRET`                       | Turns on push webhooks at `/api/git/webhook` (at least 16 characters)                                                         |
| `GIT_PR_COMMENTS`                          | `true`: comment on pull requests with what they change in the model. Default off                                              |
| `GIT_DRIFT_CHECK_HOUR`                     | Hour (0-23, server time) of the nightly drift check; `off` turns it off. Default 3                                            |

archlens only ever calls the hosts configured here, so a link to another host is refused rather
than fetched.

### Connecting accounts

1. Create a **GitHub App** (recommended: read-only _Contents_ and _Metadata_, user-to-server
   tokens) or an OAuth app, or an **OAuth2 application** in Gitea (Settings → Applications).
2. Set its callback URL to `<PUBLIC_URL>/api/git/callback/github` (or `/gitea`).
3. Set the client id and secret above, and `AUTH_SESSION_SECRET` so connected accounts survive
   a restart.

People then see **Connect your GitHub account** when a repository needs it. The token is kept in
an encrypted, HttpOnly cookie in their browser (AES-256-GCM, with a key derived from
`AUTH_SESSION_SECRET`): it is never stored in the database, never logged and never readable by
the page. Expiring tokens (GitHub Apps) are refreshed automatically. **Disconnect** in the code
viewer removes it.

## API

| Request                                                | What                                                   |
| ------------------------------------------------------ | ------------------------------------------------------ |
| `GET /api/git/hosts`                                   | Configured hosts, and whether this person is connected |
| `GET /api/git/repo?repo=`                              | Default branch, description, private                   |
| `GET /api/git/list?repo=&ref=&path=`                   | One folder                                             |
| `GET /api/git/file?repo=&ref=&path=`                   | One file (`text` is null when binary or too large)     |
| `GET /api/git/readme?repo=&ref=&path=`                 | The folder's README                                    |
| `GET /api/git/commits?repo=&ref=&path=`                | Recent commits touching a folder                       |
| `GET /api/git/pulls?repo=`                             | Open pull requests                                     |
| `POST /api/landscapes/:id/scan` `{ "objectId": "…" }`  | A proposal: `spec` (for `/sync`), `findings`, `notes`  |
| `GET /api/landscapes/:id/code-activity`                | Pushes per object since they were marked as seen       |
| `DELETE /api/landscapes/:id/code-activity/:objectId`   | Mark as seen                                           |
| `GET /api/landscapes/:id/sbom`                         | Software inventory as a CycloneDX SBOM                 |
| `POST /api/git/webhook`                                | GitHub/Gitea push webhook (signed)                     |
| `POST /api/landscapes/:id/webhooks` `{ "objectIds"? }` | Add the push webhook to their repositories (each once) |

Reading needs the Viewer role; scanning and marking as seen need Developer.
