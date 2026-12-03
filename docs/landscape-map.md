# Landscape map, links between landscapes and connected instances

A landscape models one part of your software. Real systems depend on systems that other teams
model in other landscapes, or even in another archlens installation. archlens records those
dependencies as **links** and draws them on the **landscape map**.

![Landscape map](screenshots/full-stack-landscape-map.png)

## Links between landscapes

A link goes from a system, app or store in one landscape (or from the landscape as a whole) to a
system, app or store in another landscape (or to that landscape as a whole). It has a description
("Sends paid orders") and a technology ("REST"), just like a connection on a diagram.

- **Create one** from the properties panel of a system, app or store: **Other landscapes →
  \+ Link to another landscape**. Or open the map and use **\+ Link landscapes**.
- The panel lists the object's links in both directions. Click one to open the other landscape.
- The landscape the link starts from owns it: the link is exported and imported with that
  landscape, and is deleted when its object is deleted.
- If the target is deleted later, the link stays and is marked with ⚠ on the map, showing the name
  it last had.

Links are not drawn on the C4 diagrams themselves. Diagrams show one landscape; the map shows how
landscapes fit together.

## The landscape map

Open **Map** in the editor's header, or **Landscape map** on the landscapes page.

- Every landscape is a box. The systems, apps and stores that take part in links are listed on it.
- A line joins two landscapes that are linked. Both directions are drawn as one line with arrows
  at both ends. The label shows the technology, or "3 links" when there are several.
- Click a line to see each link, then edit or delete it. Click a box for its details, and
  double-click it to open the landscape.
- Landscapes on connected instances have a violet border and say which instance they live on.
  Landscapes that are gone, or on an instance that cannot be reached, have a dashed border.
- Boxes can be dragged to tidy the picture; their positions are not saved (the layout is
  automatic).

AI agents get the same map as Markdown from the MCP tool `get_landscape_map`, and programs get it
from `GET /api/map`.

## Connecting archlens instances

Two self-hosted archlens servers can be connected, for example one per department, or yours and
a partner's. Connected instances can **discover** each other's landscapes and the systems, apps
and stores in them, link to them, and see them on the landscape map. Either side can **close**
the connection at any time.

### Connecting

It takes one invitation, pasted once. Only admins can manage connections.

1. On instance A, open **Connections → + New connection → Invite an instance**, say who it is
   for, and create the invitation. Copy it (it is shown only once) and give it to an admin of
   instance B through a private channel.
2. On instance B, open **Connections → + New connection → Use an invitation** and paste it.

That's all: B's server contacts A's, the two exchange public keys, and both sides show
**Connected**. To be sure you connected to the right instance, compare the **key fingerprint**
each side shows for the other with the one the other side shows for itself.

**Browse landscapes** lists what the other instance shares (nothing until its admin shares
something, see below); **+ Link to another landscape** offers their landscapes under "On
<instance name>".

### Closing

**Close connection** forgets the other instance's public key and tells it, so it closes its side
too. If it cannot be reached at that moment, it is refused the next time it calls. Links to its
landscapes stay, shown as disconnected on the map, until you delete them. A closed connection
can be removed from the list; to connect again, send a new invitation. Removing an invitation
that was not used yet makes it worthless.

### What is shared

Nothing, until an admin chooses. Under **What you share** on the Connections page, pick per
landscape who can see it: nobody (the default), all connected instances (including ones connected
later), or chosen instances. You can also keep systems, apps and stores hidden: a hidden one, with
everything inside it, never reaches other instances, and links from it are not shown there.
Links you make from a landscape you do not share are not shown to the other side either.

For a shared landscape, only the catalogue is sent: for each landscape its name and description, and the name, type, description
and "external" flag of its systems, apps and stores. Components, connections, diagrams, flows,
delivery and infrastructure data are never shared. A connected instance also learns which of its
landscapes your links point at (so it can show them as incoming), with their description and
technology.

### Settings

| Variable        | Default                       | Purpose                                                                         |
| --------------- | ----------------------------- | ------------------------------------------------------------------------------- |
| `INSTANCE_NAME` | `BRAND_NAME`, then `archlens` | The name other instances show for this one                                      |
| `PUBLIC_URL`    | derived from the request      | The address other instances use to reach this one (it is written into your key) |

The other instance's server must be able to reach yours at that address over HTTPS (or HTTP on a
private network). Behind a reverse proxy, set `PUBLIC_URL` to the public address. With Docker
Compose, put `PUBLIC_URL` in `auth.env` (copy `auth.env.example`; sign-in stays off unless you
configure it) and `INSTANCE_NAME` in `.env`. nginx on port 8080 already forwards the connection
endpoints.

### Security

- Every instance has an **Ed25519 key pair**, created on first use and kept in its database
  (instance settings). The private key never leaves the server: it is not in the UI, the API,
  exports or logs. A copy of the database is therefore sensitive; protect backups accordingly.
- An **invitation** holds A's address, name and public key, and a random 256-bit one-time token.
  A stores only a SHA-256 hash of the token. It works once and expires after 7 days.
- **The handshake.** B calls A's `/api/federation/peer/handshake` with the token, signed with B's
  private key. A checks the signature and the token, then stores B's public key. A answers with
  a signature over the token and B's key, which B checks against the public key in the
  invitation: so B knows it reached the instance that made the invitation, even if the address
  in it was redirected.
- **Every later call** between the two (`/api/federation/peer/*`) is signed: the method, the
  path, the time, a random nonce and a hash of the body. A receiver refuses unknown keys, bad
  signatures, requests more than 5 minutes off its clock (keep server clocks in sync, NTP), and
  nonces it has already seen. No shared secret is stored or sent, so a database leak on one side
  does not let anyone call the other side as you, except with your own private key.
- Use HTTPS between instances: signatures prove who is calling, but answers are not encrypted
  by archlens itself.
- Connections made before key pairs (version 1 keys, a shared secret each way) keep working
  until closed. New connections always use invitations.
- When sign-in is on, only admins can see and change connections and sharing.
