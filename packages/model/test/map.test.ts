import { describe, expect, it } from 'vitest';
import {
  buildDemoWorkspace,
  buildLandscapeMap,
  catalogOf,
  localKey,
  remoteKey,
  SnapshotBuilder,
} from '../src';

describe('landscape map', () => {
  it('shows links to landscapes on connected instances, and links they made to ours', () => {
    const [shop] = buildDemoWorkspace();
    const partner = new SnapshotBuilder('Partner CRM');
    const crm = partner.object('system', 'CRM');
    const remote = partner.build();
    const b = new SnapshotBuilder('Shop');
    const api = b.object('app', 'API');
    b.link(
      { landscape: remote.landscape, object: crm },
      { from: api, peerId: 'peer-1', description: 'Syncs customers' },
    );
    b.link({ landscape: { id: 'gone', name: 'Old partner' } }, { peerId: 'peer-2' });
    const local = b.build();

    const map = buildLandscapeMap(
      { landscapes: [catalogOf(local), catalogOf(shop!)], links: local.links },
      [
        {
          peerId: 'peer-1',
          name: 'Partner archlens',
          status: 'connected',
          landscapes: [catalogOf(remote), catalogOf(new SnapshotBuilder('Partner HR').build())],
          incoming: [
            {
              id: 'x',
              fromLandscapeId: remote.landscape.id,
              fromLandscapeName: 'Partner CRM',
              fromObjectName: 'CRM',
              targetLandscapeId: local.landscape.id,
              targetObjectId: api.id,
              description: 'Pushes leads',
              technology: 'REST',
            },
          ],
        },
        { peerId: 'peer-2', name: 'Old partner archlens', status: 'closed' },
      ],
    );
    const partnerNode = map.nodes.find((n) => n.key === remoteKey('peer-1', remote.landscape.id))!;
    expect(partnerNode).toMatchObject({ instanceName: 'Partner archlens', missing: false });
    expect(partnerNode.linked.map((x) => x.name)).toEqual(['CRM']);
    const out = map.edges.find((e) => e.toKey === partnerNode.key)!;
    expect(out.links[0]).toMatchObject({ fromName: 'API', toName: 'CRM', targetMissing: false });
    const back = map.edges.find((e) => e.fromKey === partnerNode.key)!;
    expect(back.toKey).toBe(localKey(local.landscape.id));
    expect(back.links[0]).toMatchObject({ link: null, fromName: 'CRM', toName: 'API' });
    // Their unlinked landscapes are on the map too, so they can be discovered.
    expect(map.nodes.find((n) => n.name === 'Partner HR')).toMatchObject({
      peerId: 'peer-1',
      linked: [],
    });
    // The closed connection: the box stays, from what the link remembered.
    const old = map.nodes.find((n) => n.peerId === 'peer-2')!;
    expect(old).toMatchObject({
      name: 'Old partner',
      missing: true,
      instanceName: 'Old partner archlens',
    });
  });
});
