# Ideas (out of scope for now)

- Per-diagram connection label positions and custom edge routing.
- Per-landscape permissions and custom roles; groups from the identity provider (OIDC claims) mapped to roles; audit log of model changes.
- Structurizr DSL import; Mermaid/Structurizr export.
- A GitHub Action that runs `sync` from the repository on every merge and comments drift on PRs.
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
