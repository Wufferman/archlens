# Atrium

[Atrium](https://github.com/wufferman/atrium) is a parent application that brings several self-hosted systems
together: one sign-in, one navigation, one search, one notification centre and one MCP endpoint for AI clients.
archlens can be one of them. Everything below stays off unless `ATRIUM_URL` is set; without it archlens behaves as
before.

## Trying it with Docker Compose

[`examples/atrium-stack`](../examples/atrium-stack/README.md) runs Atrium, archlens and Fathom together:
`./setup.sh`, then `docker compose up -d`, and open http://atrium.localhost:8080. archlens and Fathom join by
themselves; approve them in Atrium and give yourself roles. It also shows sign-in through your own identity provider.

## Connecting

1. In Atrium, an administrator creates a connect token for the system id `archlens` (Connect tokens).
2. Start archlens with:

   ```sh
   PUBLIC_URL=https://archlens.example.com     # the URL people reach archlens at
   ATRIUM_URL=https://atrium.example.com
   ATRIUM_CONNECT_TOKEN=atr_con_…               # proves archlens consents to this Atrium; never sent anywhere
   ```

   In the separate images, set `ATRIUM_URL` on both `archlens-server` and `archlens-web`. archlens registers itself
   when it starts; the administrator approves it in Atrium and gives people archlens roles.

   That is all: archlens's client secret, for sign-in and events, follows from the connect token. (If the
   administrator creates a separate client secret on archlens's page in Atrium, set it as `ATRIUM_CLIENT_SECRET`.)

Atrium signs the tokens and events it sends archlens with ML-DSA-65, which is quantum safe, and archlens accepts
nothing else. That needs Node 24.7 or later (the images have it); on an older Node, archlens stops at start-up when
`ATRIUM_URL` is set. See Atrium's
[QUANTUM-SAFETY.md](https://github.com/wufferman/atrium/blob/main/docs/QUANTUM-SAFETY.md).

Run archlens and Atrium on subdomains of the same domain (`atrium.example.com`, `archlens.example.com`), so the
session cookie works inside Atrium's frame.

## What it does

|                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pages            | Landscapes and the Map appear in Atrium's navigation. The web container lets only Atrium's origin frame archlens (`frame-ancestors`).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Sign-in          | With `ATRIUM_CONNECT_TOKEN`, "Sign in with Atrium" turns sign-in on. Atrium lets in only people with an archlens role and sends that role; it is the person's role in archlens (shown as "from the sign-in provider"). `AUTH_ALLOWED_EMAILS` and `AUTH_ALLOWED_DOMAINS` do not apply to Atrium; other sign-in methods keep working.                                                                                                                                                                                                                                       |
| Inventory        | Provides `inventory.sbom@1` at `/api/atrium/sbom`: one CycloneDX document for every landscape (or one, with `scope`), the same software inventory as each landscape's SBOM. Fathom's CVE watch uses it.                                                                                                                                                                                                                                                                                                                                                                   |
| Running services | Provides `inventory.services@1` at `/api/atrium/services`: every app, store and system once per environment it is deployed to, with the deployment's URL, a link labelled "Health" or "Status" as its health URL, and its outgoing connections as `dependsOn`. `scope` picks a landscape, `environment` an environment. Watchkeeper proposes monitors from it.                                                                                                                                                                                                            |
| Search           | Provides `search@1` at `/api/atrium/search`: landscapes and the systems, apps and stores in them, for Atrium's global search.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Needs attention  | Provides `attention@1` at `/api/atrium/attention`: boxes out of date with their code, broken [architecture rules](rules.md) and, to administrators, a failed nightly backup, for Atrium's home page.                                                                                                                                                                                                                                                                                                                                                                      |
| Notifications    | Uses `notify@1`: one notification when the nightly check finds boxes that the code has moved on from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Uptime           | Uses `uptime.status@1` when a system provides it (Watchkeeper): which services are up, degraded or down, matched by the service ids `inventory.services@1` gave the monitors. A pill on each box (a system shows the worst of what is inside it), a dot on the infrastructure view per environment, the side panel with each deployment and its 30-day uptime, and a summary in the header with open incidents. archlens asks with its own client secret, at most every 30 seconds for everyone; `GET /api/landscapes/:id/uptime` says why when there is nothing to show. |
| Events           | A changed landscape is reported as `archlens.landscape.changed@1`, at most once a minute per landscape.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| MCP              | `/mcp` also accepts Atrium's tokens: people reach archlens's tools through Atrium's MCP gateway, with the tools their archlens role allows. `MCP_TOKEN` keeps working.                                                                                                                                                                                                                                                                                                                                                                                                    |

## Settings

| Variable               | Meaning                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `ATRIUM_URL`           | Atrium's URL. Turns the integration on. https, or http for `localhost` and `*.localhost`. Needs `PUBLIC_URL`.      |
| `ATRIUM_CONNECT_TOKEN` | The connect token from Atrium. Without it, archlens does not register itself or answer Atrium's connect challenge. |
| `ATRIUM_CLIENT_SECRET` | Optional: a client secret created in Atrium. Without it, archlens uses the one from its connect token.             |
| `ATRIUM_SIGN_IN_NAME`  | The sign-in button's label (default "Atrium").                                                                     |

## Checking it

```sh
docker run --rm ghcr.io/wufferman/atrium atrium check https://archlens.example.com --atrium-origin https://atrium.example.com
```

## The SDK

`@atrium/sdk` and `@atrium/contract` are not on npm yet. They are committed packed in `vendor/atrium/`, and
`pnpm-workspace.yaml` points `@atrium/contract` there. To update them, pack both in the Atrium repository
(`pnpm build`, then `pnpm pack` in `packages/contract` and `packages/sdk`), replace the files and run `pnpm install`.
