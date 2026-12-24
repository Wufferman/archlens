# Authentication

Sign-in is **off by default**, so `docker compose up` works with no setup. Then anyone who can
reach the app can read and edit. Turn it on before you expose archlens beyond your machine.

archlens supports two ways to sign in, alone or together on one sign-in page:

- **OAuth2 / OpenID Connect**: "Continue with GitHub / Google / GitLab / Microsoft", or any
  OpenID Connect provider (Keycloak, Okta, Auth0, Authentik, Zitadel, …).
- **Email and password**: a short list of accounts from configuration, for small teams or as a
  fallback when the identity provider is down.

![Sign-in page](screenshots/auth-login.png)

Everything is configured with environment variables. Nothing is stored in the database, so it
works the same with all five drivers and survives upgrades untouched.

## Quick setup with Docker Compose

```bash
cp auth.env.example auth.env      # git-ignored
openssl rand -hex 32              # paste as AUTH_SESSION_SECRET
# fill in a provider and/or AUTH_USERS, then:
docker compose up -d
```

The server logs which methods are active: `Sign-in required: password (1 user(s)), GitHub`.

## OAuth2 / OpenID Connect

1. Register an OAuth app with the provider. The **callback (redirect) URL** is
   `<PUBLIC_URL>/api/auth/callback/<id>`, for example
   `https://arch.example.com/api/auth/callback/github`.
2. Set the client id and secret, plus who may sign in:

```bash
PUBLIC_URL=https://arch.example.com
OAUTH_GITHUB_CLIENT_ID=Iv1.0123456789abcdef
OAUTH_GITHUB_CLIENT_SECRET=...
AUTH_ALLOWED_DOMAINS=example.com          # everyone with a verified @example.com address
AUTH_ALLOWED_EMAILS=contractor@gmail.com  # plus individual people
```

The allowlist is **required** when a provider is configured. Without it, anyone with a Google or
GitHub account could sign in. If you really want that (for example, an internal Keycloak where
every account is trusted), set `AUTH_ALLOW_ANY_ACCOUNT=true`.

| Provider id | Preset                                                 | Extra settings                         |
| ----------- | ------------------------------------------------------ | -------------------------------------- |
| `github`    | GitHub OAuth app; uses your primary **verified** email |                                        |
| `google`    | OpenID Connect, `https://accounts.google.com`          |                                        |
| `gitlab`    | OpenID Connect, `https://gitlab.com`                   | `OAUTH_GITLAB_ISSUER` for self-managed |
| `microsoft` | OpenID Connect, Microsoft Entra ID                     | `OAUTH_MICROSOFT_TENANT` (your tenant) |
| anything    | Any OpenID Connect provider, endpoints from discovery  | `OAUTH_<ID>_ISSUER` (required)         |

All variables for a provider `<ID>` (upper case in the variable, lower case in URLs):

| Variable                                                  | Purpose                                                                          |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `OAUTH_<ID>_CLIENT_ID`                                    | Client id. Its presence enables the provider                                     |
| `OAUTH_<ID>_CLIENT_SECRET` (`_FILE`)                      | Client secret (`_FILE` reads it from a Docker secret)                            |
| `OAUTH_<ID>_NAME`                                         | Button label ("Continue with …")                                                 |
| `OAUTH_<ID>_ISSUER`                                       | OpenID Connect issuer URL (endpoints come from discovery)                        |
| `OAUTH_<ID>_AUTHORIZE_URL`, `_TOKEN_URL`, `_USERINFO_URL` | Plain OAuth 2.0 providers without discovery                                      |
| `OAUTH_<ID>_SCOPES`                                       | Override scopes (default `openid email profile`)                                 |
| `OAUTH_<ID>_TRUST_EMAIL`                                  | Accept the email even without `email_verified` (see below)                       |
| `OAUTH_<ID>_TOKEN_AUTH`                                   | `basic` to send the client secret with HTTP Basic auth (default: in the form)    |
| `OAUTH_<ID>_PROMPT`                                       | OIDC `prompt` (default `select_account`; `none` sends none)                      |
| `OAUTH_<ID>_ROLE_CLAIM`                                   | A userinfo claim with archlens role names; the highest becomes the person's role |

**Microsoft:** Entra ID does not send `email_verified`, and in multi-tenant apps the email
claim can be set by any tenant's admin. archlens therefore refuses those emails by default. Use a
single-tenant app registration (`OAUTH_MICROSOFT_TENANT=<your tenant id>`) and only then set
`OAUTH_MICROSOFT_TRUST_EMAIL=true`.

### How the flow works

Authorization-code flow with **PKCE (S256)** and a random `state`, both kept in a short-lived
signed, HttpOnly cookie. After the redirect back, the server exchanges the code at the token
endpoint and reads the profile from the userinfo endpoint with the new access token. Only a
**verified** email on the allowlist gets a session. Errors bring you back to the sign-in page with
a readable message ("… is not allowed to sign in here", "Sign-in was cancelled").

## Email and password

```bash
docker compose exec -T server node dist/hash-password.js <<< 'a long passphrase'
# → scrypt$32768$8$1$…
```

```bash
# In auth.env. Keep the single quotes, because Compose expands $ signs in env files.
AUTH_USERS='alice@example.com:scrypt$32768$8$1$…;bob@example.com:scrypt$32768$8$1$…'
```

Passwords are hashed with scrypt. Unknown accounts take as long to reject as wrong passwords and
give the same message. Attempts are limited to 10 per 15 minutes per address and per account.
`AUTH_USERS_FILE` reads the list from a file or Docker secret (one entry per line).

## Sessions

| Variable                        | Default | Purpose                                                    |
| ------------------------------- | ------- | ---------------------------------------------------------- |
| `AUTH_SESSION_SECRET` (`_FILE`) | random  | Signs session cookies; at least 32 characters              |
| `AUTH_SESSION_HOURS`            | `168`   | How long a sign-in lasts                                   |
| `PUBLIC_URL`                    | derived | External URL, for redirect URIs and `Secure` cookies       |
| `AUTH_ENABLED`                  | auto    | `true`/`false` to force; auto = on when a method is set up |

Sessions are signed (HMAC-SHA256), `HttpOnly`, `SameSite=Lax` cookies, and `Secure` when
`PUBLIC_URL` (or the proxy's `X-Forwarded-Proto`) is https. They are stateless, so **signing out
clears the cookie in that browser**. To end every session at once, change `AUTH_SESSION_SECRET`.
Without a secret, a random one is generated, and everyone is signed out at each restart.

Writes from the browser must come from the app's own origin (`Origin` header check), on top of
`SameSite=Lax`.

## AI agents, MCP and scripts

While sign-in is on, `/mcp` and `/api` accept `Authorization: Bearer <MCP_TOKEN>`. Set
`MCP_TOKEN` (16+ characters) in `.env`. Without a token, the MCP endpoint refuses every request
while sign-in is on. The stdio MCP server inside the container picks the token up automatically:

```bash
claude mcp add --transport http archlens https://arch.example.com/mcp \
  --header "Authorization: Bearer $MCP_TOKEN"
```

The token has its own role, `MCP_TOKEN_ROLE` (default `architect`). MCP only offers the tools that
role may use: with `viewer`, an agent can describe and analyse landscapes but not change them.

## Roles

With sign-in on, every person has one role. Each role can do everything the roles above it can.

| Role      | Can                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| Viewer    | See every landscape, diagram, map and what-if analysis; export SVG, PNG and JSON                               |
| Developer | Also edit inside landscapes: systems, apps, components, connections, diagrams, flows, delivery, hosts, AI sync |
| Architect | Also create, rename, import and delete landscapes, and link landscapes to each other                           |
| Admin     | Also manage people and their roles, connections to other archlens instances, and what is shared with them      |

The web app hides what your role cannot use (a "View only" badge replaces the editing toolbar),
and the server refuses it with `403` whatever the client sends.

| Variable            | Default     | Purpose                                                                       |
| ------------------- | ----------- | ----------------------------------------------------------------------------- |
| `AUTH_ADMINS`       | (none)      | Emails (comma separated) that are always admins; cannot be changed in the app |
| `AUTH_DEFAULT_ROLE` | `viewer`    | The role of people who sign in without an assigned role                       |
| `MCP_TOKEN_ROLE`    | `architect` | The role of agents and scripts using `MCP_TOKEN`                              |

Admins give people roles on the **Users** page (account menu → Users and roles). Everyone who has
signed in is listed; you can also add an email before that person's first sign-in.

**Upgrading, and the first admin.** Until there is an admin (`AUTH_ADMINS` unset and nobody made
admin in the app), everyone who signs in is an admin, so upgrading never locks anyone out. The
Users page shows a banner with **Make me an admin**; from then on, people without a role get the
default role. The server logs a warning while `AUTH_ADMINS` is unset. archlens refuses to remove
the last admin or your own admin role.

With sign-in off, everyone is an admin (as before).

## What is not covered (yet)

Roles apply to the whole instance, not per landscape. Read-only share links also require sign-in
while it is on. See the roadmap in the README.

To sign in through [Atrium](atrium.md), set `ATRIUM_URL` and `ATRIUM_CONNECT_TOKEN` instead of an `OAUTH_*` provider.
