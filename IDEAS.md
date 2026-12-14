# Ideas (out of scope for now)

- Per-diagram connection label positions and custom edge routing.
- Per-landscape permissions and custom roles; groups from the identity provider (OIDC claims) mapped to roles; audit log of model changes.
- Structurizr DSL import; Mermaid/Structurizr export.
- A GitHub Action that runs `sync` from the repository on every merge and comments drift on PRs.
- Code integration, next steps (see docs/git-integration.md): GitLab and Bitbucket adapters;
  pull request comments with what a PR changes in the model; a cross-repository alias index
  (service, topic and package names) so connections are found across repositories; messaging
  topics as async connections; AsyncAPI and `.proto` contracts as interfaces; Terraform/Bicep
  for hosts and managed stores; opt-in auto-apply of high-confidence scan results on push;
  syntax highlighting in the code viewer.
- Health/status overlays on the delivery view from a monitoring endpoint (opt-in, self-hosted).
- Explicit per-connection settings for the failure analysis (sync/async, criticality, timeouts,
  retries, circuit breakers) instead of the technology-name heuristic.
- Infrastructure overlay on diagrams (badge each app with its hosts; colour by what-if status).
- Import hosts from Docker/Kubernetes/Terraform state, or live health from a monitoring endpoint.
- Capacity numbers per host (replicas, CPU) so "reduced capacity" can say by how much.
- A system per pipeline stage (more than CI + CD), and a separate GitOps config repository for
  the CD side.
- Live updates across several server replicas (PostgreSQL LISTEN/NOTIFY, MongoDB change
  streams or Redis pub/sub) so archlens can run behind a load balancer.
- Field-level merge or "someone else changed this while you were editing" warnings.
- Draw links to other landscapes on the context diagram (as external systems with a link badge).
- Save hand-arranged positions on the landscape map.
- Notify the other instance about link changes as they happen, instead of when the map is opened.
- Keep the instance's private key outside the database (a key file, or a KMS), and key rotation
  that tells connected instances the new public key, signed with the old one.
- Optional approval step: an invitation that, when used, waits for the inviter's admin to accept.
- History: retention limits, branches/drafts merged back like pull requests, comparing any two
  commits, and blame (who last changed each element) in the side panel.
- Show an agent's step-by-step changes on the delivery and infrastructure views too (today the
  highlight is on diagrams; the data updates live everywhere).
- **Offline editing for a self-hosted server**: queue changes in the installed app while offline
  and replay them (with conflict handling) when the server is back; today only the demo works
  offline.
- **Push notifications** from the installed app (a landscape you watch changed, an AI agent
  finished).

## More views derived from the model (like the UML views)

- **Dependency matrix (DSM)**: systems/apps as rows and columns, a cell per connection; scales to
  hundreds of boxes where a diagram can't, and shows cycles and layering at a glance.
- **Data access (CRUD) matrix**: which apps read and write which stores, from connections to
  stores and their verbs ("Reads", "Writes"); flags stores shared between systems.
- **Activity diagram per pipeline**: stages as actions, CI and CD systems as swimlanes, manual
  approvals as decisions (from the delivery data).
- **Architecture rules ("lint")**: declarative checks (no app talks to another system's store,
  no cycles between systems, every app deployed and hosted) shown as a badge per box and a list.
- **Overlays**: colour boxes by technology, tag, owner team, lifecycle or what-if status on any
  diagram, with a legend.
- **Save an inferred sequence as a flow**, then edit it; and an "explain this flow" text from it.
- **Visual diff between two commits**: added, removed and changed boxes and lines on the diagram.
- **UML in MCP**: `describe_landscape` returning PlantUML for a flow, a system or an environment.
