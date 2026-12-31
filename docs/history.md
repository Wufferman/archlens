# History

Every change to a landscape is recorded, git style, as a **commit**: who made it, when, a message
written from the change ("Rename app “API” to “Gateway”", "Add system “Payments”; Delete 2
connections"), and every record it changed, before and after. Open a landscape and pick the
**History** tab (next to Diagrams, Delivery and Infrastructure).

- **See what changed.** Pick a commit: added records are green, deleted ones red, and changed ones
  show each field from old to new. Changes to where things sit on diagrams are folded away.
- **Show on diagram** draws the commit's changes on the diagrams as they are now: added boxes and
  lines green, changed ones amber, removed ones red and dashed where they were. The bar at the top
  lists the other diagrams it touched.
- **Revert** undoes one commit, as a new commit (so reverting the revert redoes it). If a later
  commit changed the same records, archlens says so and changes nothing: revert the later ones
  first, or restore to a point.
- **Restore to here** makes the landscape look like it did right after that commit, undoing
  everything since in one new commit. That can be reverted too.

Viewers can read the history; developers and up can revert and restore.

## How it is recorded

- Commits are written in the same database transaction as the change, so the history never misses
  or invents one. They live in the `landscape_commits` table (`commits` collection in MongoDB,
  store in the browser demo), are deleted with their landscape, and are **not** part of exports.
- Dragging an element saves many small moves: consecutive moves by the same person within 5
  minutes are folded into one "Move N diagram elements" commit.
- An AI agent's calls for one request become one commit, see
  [AI agents and MCP](ai-and-mcp.md#watching-an-agent-work-and-one-commit-per-request).
- The author is the signed-in person, "AI agent" for MCP and the agent token, or, with sign-in
  off, the name the person picked in their browser (a label, not verified).
- Very large changes (more than 2000 records, typically an import) keep only their message: they
  cannot be shown, reverted or restored past.
- History starts when you upgrade to the version with migration `0007_landscape_history`; earlier
  changes are not known.
