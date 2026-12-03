import type { LandscapeLink, LandscapeSnapshot, ObjectType } from './schemas';

/**
 * The landscape map: every landscape as one box, and the links between them (systems in one
 * landscape that depend on systems in another), including landscapes on connected archlens
 * instances. Pure functions; the server adds what connected instances share.
 */

/** What a landscape shares with others: its systems, apps and stores (no internals). */
export interface CatalogObject {
  id: string;
  name: string;
  type: ObjectType;
  description: string;
  external: boolean;
  parentId: string | null;
}

export interface CatalogLandscape {
  id: string;
  name: string;
  description: string;
  objects: CatalogObject[];
}

/** A link on another instance that points at one of our landscapes (they told us about it). */
export interface IncomingLink {
  id: string;
  fromLandscapeId: string;
  fromLandscapeName: string;
  fromObjectName: string;
  targetLandscapeId: string;
  targetObjectId: string | null;
  description: string;
  technology: string;
}

const SHARED_TYPES: ObjectType[] = ['system', 'app', 'store'];

export function catalogOf(s: LandscapeSnapshot): CatalogLandscape {
  return {
    id: s.landscape.id,
    name: s.landscape.name,
    description: s.landscape.description,
    objects: s.objects
      .filter((o) => SHARED_TYPES.includes(o.type))
      .map((o) => ({
        id: o.id,
        name: o.name,
        type: o.type,
        description: o.description,
        external: o.external,
        parentId: o.parentId,
      })),
  };
}

export interface RemoteInstance {
  peerId: string;
  name: string;
  status: 'pending' | 'connected' | 'closed';
  /** Their landscapes, when they could be reached just now. */
  landscapes?: CatalogLandscape[];
  /** Their links that point at our landscapes. */
  incoming?: IncomingLink[];
  error?: string;
}

export interface MapNode {
  key: string;
  landscapeId: string;
  /** null for a landscape on this instance. */
  peerId: string | null;
  instanceName: string | null;
  name: string;
  description: string;
  objectCount: number;
  /** Objects that take part in links (shown on the box). */
  linked: { id: string | null; name: string }[];
  /** The landscape no longer exists, or its instance cannot be reached. */
  missing: boolean;
}

export interface MapLinkView {
  id: string;
  /** The link record on this instance; null for a link another instance told us about. */
  link: LandscapeLink | null;
  fromKey: string;
  toKey: string;
  fromName: string;
  toName: string;
  description: string;
  technology: string;
  targetMissing: boolean;
}

export interface MapEdge {
  key: string;
  fromKey: string;
  toKey: string;
  links: MapLinkView[];
}

export interface LandscapeMap {
  nodes: MapNode[];
  edges: MapEdge[];
}

export const localKey = (landscapeId: string) => `local:${landscapeId}`;
export const remoteKey = (peerId: string, landscapeId: string) => `peer:${peerId}:${landscapeId}`;

export function buildLandscapeMap(
  local: { landscapes: CatalogLandscape[]; links: LandscapeLink[] },
  remotes: RemoteInstance[] = [],
): LandscapeMap {
  const nodes = new Map<string, MapNode>();
  const objectNames = new Map<string, Map<string, string>>(); // node key → object id → name
  const addNode = (
    key: string,
    l: CatalogLandscape,
    peerId: string | null,
    instanceName: string | null,
  ) => {
    nodes.set(key, {
      key,
      landscapeId: l.id,
      peerId,
      instanceName,
      name: l.name,
      description: l.description,
      objectCount: l.objects.length,
      linked: [],
      missing: false,
    });
    objectNames.set(key, new Map(l.objects.map((o) => [o.id, o.name])));
  };
  for (const l of local.landscapes) addNode(localKey(l.id), l, null, null);
  const peers = new Map(remotes.map((r) => [r.peerId, r]));
  // Everything a connected instance shares is on the map, linked or not (so it can be discovered).
  for (const r of remotes)
    if (r.status === 'connected')
      for (const l of r.landscapes ?? []) addNode(remoteKey(r.peerId, l.id), l, r.peerId, r.name);

  const mark = (key: string, id: string | null, name: string) => {
    const n = nodes.get(key);
    if (n && name && !n.linked.some((x) => x.name === name)) n.linked.push({ id, name });
  };

  const views: MapLinkView[] = [];
  for (const link of local.links) {
    const fromKey = localKey(link.landscapeId);
    const from = nodes.get(fromKey);
    if (!from) continue;
    const toKey = link.peerId
      ? remoteKey(link.peerId, link.targetLandscapeId)
      : localKey(link.targetLandscapeId);
    let targetMissing = false;
    if (!nodes.has(toKey)) {
      const peer = link.peerId ? peers.get(link.peerId) : undefined;
      const remote = peer?.landscapes?.find((l) => l.id === link.targetLandscapeId);
      if (remote && peer) addNode(toKey, remote, peer.peerId, peer.name);
      else {
        // Gone, or on an instance we cannot reach: keep the box, from the remembered names.
        nodes.set(toKey, {
          key: toKey,
          landscapeId: link.targetLandscapeId,
          peerId: link.peerId,
          instanceName: link.peerId ? (peer?.name ?? 'Disconnected instance') : null,
          name: link.targetLandscapeName || 'Unknown landscape',
          description: '',
          objectCount: 0,
          linked: [],
          missing: true,
        });
        objectNames.set(toKey, new Map());
      }
    }
    const target = nodes.get(toKey)!;
    targetMissing = target.missing;
    const fromName = link.fromObjectId
      ? (objectNames.get(fromKey)?.get(link.fromObjectId) ?? 'Removed object')
      : from.name;
    let toName = target.name;
    if (link.targetObjectId) {
      const current = objectNames.get(toKey)?.get(link.targetObjectId);
      if (!current && !target.missing) targetMissing = true;
      toName = current ?? (link.targetObjectName || 'Removed object');
    }
    if (link.fromObjectId) mark(fromKey, link.fromObjectId, fromName);
    if (link.targetObjectId) mark(toKey, link.targetObjectId, toName);
    views.push({
      id: link.id,
      link,
      fromKey,
      toKey,
      fromName,
      toName,
      description: link.description,
      technology: link.technology,
      targetMissing,
    });
  }

  // Links other instances made to our landscapes.
  for (const r of remotes) {
    for (const inc of r.incoming ?? []) {
      const toKey = localKey(inc.targetLandscapeId);
      if (!nodes.has(toKey)) continue;
      const fromKey = remoteKey(r.peerId, inc.fromLandscapeId);
      if (!nodes.has(fromKey)) {
        const remote = r.landscapes?.find((l) => l.id === inc.fromLandscapeId);
        if (remote) addNode(fromKey, remote, r.peerId, r.name);
        else
          addNode(
            fromKey,
            { id: inc.fromLandscapeId, name: inc.fromLandscapeName, description: '', objects: [] },
            r.peerId,
            r.name,
          );
      }
      const toName = inc.targetObjectId
        ? (objectNames.get(toKey)?.get(inc.targetObjectId) ?? 'Removed object')
        : nodes.get(toKey)!.name;
      const fromName = inc.fromObjectName || inc.fromLandscapeName;
      if (inc.fromObjectName) mark(fromKey, null, inc.fromObjectName);
      if (inc.targetObjectId) mark(toKey, inc.targetObjectId, toName);
      views.push({
        id: `${r.peerId}:${inc.id}`,
        link: null,
        fromKey,
        toKey,
        fromName,
        toName,
        description: inc.description,
        technology: inc.technology,
        targetMissing: false,
      });
    }
  }

  const edges = new Map<string, MapEdge>();
  for (const v of views) {
    const key = `${v.fromKey}->${v.toKey}`;
    const e = edges.get(key) ?? { key, fromKey: v.fromKey, toKey: v.toKey, links: [] };
    e.links.push(v);
    edges.set(key, e);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** The map as Markdown (for AI agents and MCP). */
export function landscapeMapMarkdown(map: LandscapeMap): string {
  const byKey = new Map(map.nodes.map((n) => [n.key, n]));
  const label = (key: string) => {
    const n = byKey.get(key);
    if (!n) return key;
    return n.instanceName ? `${n.name} (on ${n.instanceName})` : n.name;
  };
  const lines = ['# Landscape map', '', '## Landscapes', ''];
  for (const n of map.nodes) {
    const where = n.instanceName ? ` — on connected instance "${n.instanceName}"` : '';
    const flag = n.missing ? ' — ⚠ not reachable or deleted' : '';
    lines.push(`- **${n.name}**${where}${flag}${n.description ? `: ${n.description}` : ''}`);
  }
  lines.push('', '## Links between landscapes', '');
  if (!map.edges.length) lines.push('_No links yet._');
  for (const e of map.edges) {
    for (const l of e.links) {
      const tech = l.technology ? ` [${l.technology}]` : '';
      const desc = l.description ? `: ${l.description}` : '';
      const warn = l.targetMissing ? ' ⚠ target missing' : '';
      lines.push(
        `- ${label(e.fromKey)} / ${l.fromName} → ${label(e.toKey)} / ${l.toName}${desc}${tech}${warn}`,
      );
    }
  }
  return lines.join('\n') + '\n';
}
