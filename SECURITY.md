# Security

Found a vulnerability? Please report it privately, through **Security → Report a vulnerability** on GitHub, rather than in
a public issue.

Sign-in is described in [docs/authentication.md](docs/authentication.md), and the connection to Atrium, with its
post-quantum signatures, in [docs/atrium.md](docs/atrium.md).

## Dependencies

Every package in the image is code somebody else can change, so there are as few as possible. What Node has built in
(SQLite, `.env` files) or takes little code (the MCP server, metrics, QR codes, the interface's state, IndexedDB) is not taken from a
package. Kept are the parts where a mistake of our own would be worse than the dependency: sign-in and its signatures, the PostgreSQL and
MySQL drivers, the web server, checking input, and drawing the diagrams.

For those that remain:

- `pnpm-lock.yaml` fixes the exact version and hash of every package, in development, CI and the Docker image, and
  `packageManager` in `package.json` the hash of pnpm itself.
- A release is not installed until it is a week old (`minimumReleaseAge`): hijacked ones are mostly found within days.
  For an urgent security fix, list the package under `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`.
- pnpm refuses a release with weaker proof of who published it than earlier ones (`trustPolicy`), dependencies from git
  or a web address (`blockExoticSubdeps`), and install scripts of packages not listed in `onlyBuiltDependencies`.
- GitHub Actions are fixed to a commit and Docker base images to a digest. Dependabot proposes the updates.
