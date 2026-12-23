# Instructions for AI agents working on archlens

## Atrium integration

archlens integrates with Atrium (https://github.com/wufferman/atrium) through the contract in its docs/CONTRACT.md.
The integration lives in `apps/server/src/atrium.ts` and is described in `docs/atrium.md`.

- When you add or rename a page, capability, event or role, update the manifest (`archlensManifest`) in the same
  change.
- Calls to other systems go through a capability lookup (@atrium/sdk), never a hard-coded URL, and must work when
  the capability is absent.
- A breaking change to a capability's response or an event's data needs a new major version ("@2"); keep serving
  "@1" until its consumers have moved.
- Keep MCP tool names, input schemas and annotations (readOnlyHint, destructiveHint) accurate: Atrium shows them to
  every AI client as `archlens__<tool>`.
- Everything Atrium-related stays off unless ATRIUM_URL is set.
- Before finishing, run `npx @atrium/cli check <local URL>`.
