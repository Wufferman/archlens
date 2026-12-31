# Architecture rules

Rules keep the architecture as you agreed it. Open a diagram, choose **View → Checks** (or press `C`) and **Add a
rule**. Every box and line that breaks one is marked in red, on the diagrams above it too, and
**Checks** lists each place with a click to go there.

| Rule                                  | What it finds                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| No app uses another system's database | A connection from an app to a store that belongs to another system. Message brokers may be shared.          |
| No circular dependencies              | Systems, or apps within a system, that depend on each other in a circle                                     |
| One thing must not use another        | A connection from anything with a tag, in a zone, of a type, or a box you pick, to anything chosen likewise |
| Every box has something               | Systems, apps or other types without a description, a technology or linked code                             |

- **Allow** next to a finding accepts that one connection: the rule leaves it alone from then on.
- Rules belong to the landscape and are part of its exports and its history. Viewers see them;
  developers and up change them.
- Pull requests can be checked against the rules before they are merged, see
  [Pull requests](git-integration.md#pull-requests).
- Connected to [Atrium](atrium.md), broken rules show under **Needs your attention** on its home page.

## Colours

**View → Colour by** in the toolbar colours the boxes by technology, tag, uptime or code instead of by type.
The legend says what each colour means; press an entry to see only its boxes. A box without a value of
its own takes the most common one of what is inside it.
