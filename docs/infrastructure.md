# Infrastructure and failure analysis

The **Infrastructure** tab (next to Diagrams and Delivery) records **where each app and store
runs**, and uses it to answer "what breaks if this goes down?".

![Infrastructure view with the what-if panel open](screenshots/full-stack-infrastructure.png)

## Hosts

A host is anything software runs on:

| Kind              | Examples                                                  |
| ----------------- | --------------------------------------------------------- |
| Server, VM        | A physical box in the office rack, a Hetzner VM, Hyper-V  |
| NAS               | A NAS in the office running apps or containers            |
| Cluster           | Kubernetes (AKS, EKS, k3s), Docker Swarm, Nomad           |
| Container runtime | Docker / Docker Compose, Podman, Docker on a NAS          |
| Web hosting       | A hosting provider (IIS), shared hosting, Netlify, Vercel |
| Cloud service     | Azure App Service, AWS ECS, Google Cloud Run              |
| Serverless        | AWS Lambda, Azure Functions, Cloudflare Workers           |
| Managed database  | Azure Database for PostgreSQL, Amazon RDS, Atlas          |
| Network / CDN     | Load balancer, reverse proxy, Cloudflare                  |

For each host you record its **technology** (how things run there: Docker Compose, Kubernetes,
IIS, systemd…), **provider**, **location**, a URL (console or endpoint), the **environment** it
serves, and what it **runs** (apps and stores from the model).

Hosts nest: Docker Compose runs **inside** the NAS, a namespace runs inside a cluster. A
nested host inherits its parent's environment unless it sets its own. When the parent goes down,
everything nested in it goes down too.

The view groups top-level hosts by environment, production first. Hosts with no environment
(shared infrastructure, such as a reverse proxy used by every environment) get their own lane.

## What if… (impact analysis)

Click **⚡** on a host, or click an app or store on a host, to simulate a failure. You can also
open **⚡ What if…** in the toolbar and pick anything. Two modes:

- **goes down**: the service is unavailable.
- **slows down**: the service answers, but slowly.

The panel shows:

- **Running there / Failing**: what goes down with the target.
- **Depends on it**: every service that is affected, with its status and the dependency path
  (`Web App → API → Order DB`).
- **Flows**: which flows break (a step touches something down) or degrade, and at which steps.
- **People affected**: actors who use something affected.

The rules are kept simple and are spelled out in the panel:

- A connection from A to B means **A depends on B**. Bidirectional connections count both
  ways. Impact never travels through people (an email to a customer does not make the shop
  depend on the email provider through the customer).
- A **component** counts as its app (if the Order Service component is down, the API is down).
  A **system** with nothing modelled inside it counts as one service; a system with apps goes
  down with all of them.
- **Asynchronous links absorb slowness.** A connection whose description or technology mentions
  a queue, events, AMQP, Kafka, SNS/SQS, email, SMTP, webhooks or batch is asynchronous. If a
  queue slows down, its producers and consumers get a **backlog**, and the slowness stops there.
  If it goes **down**, the outage still travels.
- **Redundancy counts.** When a host goes down, a service that also runs on another host for the
  same environment only loses capacity (**reduced capacity**), and nothing depends on it failing.
  Hosts in other environments never count as failover (staging does not back up production).

| Status              | Meaning                                                 |
| ------------------- | ------------------------------------------------------- |
| down / slow         | The target itself, or what runs only on the failed host |
| reduced capacity    | Runs on the failed host, but also on another one        |
| loses a dependency  | Calls something that is down                            |
| affected indirectly | Depends on it through other services                    |
| slowed down         | In a synchronous call chain to something slow           |
| work queues up      | Uses it asynchronously: a backlog builds up             |

## Resilience report

Below the hosts, archlens runs the "goes down" analysis for every service and every host and
ranks them, worst first:

- **Single points of failure**: services or hosts that on their own break a flow, or take down
  or affect at least two services. Production environments weigh most: an environment named
  Production, Prod or Live counts fully, the one before it in promotion order half, and so on.
  A host nested in another one that takes down exactly the same services is reported once (the
  Docker runtime on a NAS is the NAS).
- **No failover**: apps and stores that run on a single host in an environment.
- **Not placed anywhere**: apps and stores with no host. Where do they run?
- **Nothing depends on these**: services that nothing uses and that are in no flow. They are
  unused, or connections are missing from the model.

Click a risk to open it in the what-if panel.

## AI agents and MCP

The sync format has a `hosts` section, so an agent can map your infrastructure from
docker-compose files, Kubernetes manifests, Terraform, IIS publish profiles or deployment notes:

```json
{
  "hosts": [
    { "name": "Office NAS", "kind": "nas", "provider": "On-premises", "environment": "Staging" },
    {
      "name": "NAS Docker",
      "kind": "container-runtime",
      "technology": "Docker Compose",
      "parent": "Office NAS",
      "runs": ["Webshop/API", "Webshop/Order DB"]
    }
  ]
}
```

The in-app **✦ AI** assistant has a **Map infrastructure** task. MCP tools:

| Tool                                               | What it does                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| `describe_landscape` with `view: "infrastructure"` | The host tree with environments and what runs where                  |
| `analyze_impact`                                   | What if a service or host goes down or slows down (by path or name)  |
| `describe_landscape` with `view: "resilience"`     | Single points of failure, no-failover apps, unplaced and unused ones |

The REST API has `GET/POST /api/landscapes/:id/hosts`, `PATCH/DELETE /api/hosts/:id`,
`POST /api/landscapes/:id/impact` (`{ "target": { "kind": "host", "id": "…" }, "mode": "slow" }`)
and `GET /api/landscapes/:id/resilience`.

## Upgrading

Infrastructure arrives with schema migration `0003_infrastructure` (a new `hosts` table or
collection) and export format version 3. Existing databases are backed up and upgraded at
startup like every other migration, and version 1 and 2 export files still import. See
[UPGRADING.md](../UPGRADING.md).
