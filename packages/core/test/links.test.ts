import { describe, expect, it } from 'vitest';
import { MemoryRepository } from '@archlens/storage/browser';
import { buildLandscapeMap, EXPORT_VERSION, isModelError, localKey } from '@archlens/model';
import { applyChanges, createServices, removedRecords } from '../src';

async function seeded() {
  const repo = new MemoryRepository({ driver: 'memory' });
  await repo.migrate();
  const svc = createServices(repo);
  await svc.landscapes.seedDemo();
  const [shop, office] = await svc.landscapes.list();
  return {
    svc,
    shop: await svc.landscapes.snapshot(shop!.id),
    office: await svc.landscapes.snapshot(office!.id),
  };
}

async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return isModelError(e) ? e.code : 'OTHER';
  }
  return 'OK';
}

describe('links between landscapes', () => {
  it('the demo links the webshop and the back office both ways', async () => {
    const { svc, shop, office } = await seeded();
    expect(shop.links).toHaveLength(1);
    expect(shop.links[0]).toMatchObject({
      targetLandscapeId: office.landscape.id,
      targetObjectName: 'ERP',
      technology: 'REST',
    });
    expect(office.links[0]!.targetLandscapeName).toBe('Webshop');
    const map = buildLandscapeMap(await svc.workspace());
    expect(map.nodes.map((n) => n.name).sort()).toEqual(['Back office', 'Retail Group', 'Webshop']);
    // Webshop -> Back office, Back office -> Webshop, Retail Group -> Back office.
    expect(map.edges).toHaveLength(3);
    const toOffice = map.edges.find(
      (e) => e.toKey === localKey(office.landscape.id) && e.fromKey === localKey(shop.landscape.id),
    )!;
    expect(toOffice.links[0]).toMatchObject({
      fromName: 'API',
      toName: 'ERP',
      targetMissing: false,
    });
  });

  it('creates a link, takes the names from the target, and validates both ends', async () => {
    const { svc, shop, office } = await seeded();
    const web = shop.objects.find((o) => o.name === 'Web App')!;
    const wms = office.objects.find((o) => o.name === 'Warehouse System')!;
    const r = await svc.links.create(shop.landscape.id, {
      fromObjectId: web.id,
      targetLandscapeId: office.landscape.id,
      targetObjectId: wms.id,
      description: 'Shows delivery status',
    });
    expect(r.data).toMatchObject({
      targetLandscapeName: 'Back office',
      targetObjectName: 'Warehouse System',
    });
    expect(r.changes.upsert.landscapeLinks).toHaveLength(1);

    const customer = shop.objects.find((o) => o.name === 'Customer')!;
    // From a person: not allowed. To itself: not allowed. To a missing object: not allowed.
    expect(
      await code(
        svc.links.create(shop.landscape.id, {
          fromObjectId: customer.id,
          targetLandscapeId: office.landscape.id,
        }),
      ),
    ).toBe('VALIDATION');
    expect(
      await code(svc.links.create(shop.landscape.id, { targetLandscapeId: shop.landscape.id })),
    ).toBe('VALIDATION');
    expect(
      await code(
        svc.links.create(shop.landscape.id, {
          targetLandscapeId: office.landscape.id,
          targetObjectId: web.id, // belongs to the webshop, not the back office
        }),
      ),
    ).toBe('VALIDATION');
    // A connected instance must exist before linking to it.
    expect(
      await code(
        svc.links.create(shop.landscape.id, {
          peerId: '01a23c7d-4bf1-75fb-be33-6cab8657c53a',
          targetLandscapeId: '01a23c7d-4bf1-75fb-be33-6cab8657c53b',
          targetLandscapeName: 'Partner',
        }),
      ),
    ).toBe('NOT_FOUND');

    const updated = await svc.links.update(r.data.id, { technology: 'GraphQL' });
    expect(updated.data.technology).toBe('GraphQL');
    await svc.links.delete(r.data.id);
    expect((await svc.links.list(shop.landscape.id)).some((l) => l.id === r.data.id)).toBe(false);
  });

  it('deleting the object a link starts from removes the link, and undo brings it back', async () => {
    const { svc, shop } = await seeded();
    const api = shop.objects.find((o) => o.name === 'API')!;
    const r = await svc.objects.delete(api.id);
    expect(r.changes.remove.landscapeLinks).toEqual([shop.links[0]!.id]);
    const after = applyChanges(shop, r.changes);
    expect(after.links).toEqual([]);
    await svc.landscapes.restore(shop.landscape.id, removedRecords(shop, r.changes));
    expect((await svc.landscapes.snapshot(shop.landscape.id)).links).toHaveLength(1);
  });

  it('a link to a deleted landscape stays, marked missing, with the names it remembered', async () => {
    const { svc, shop, office } = await seeded();
    await svc.landscapes.delete(office.landscape.id);
    const map = buildLandscapeMap(await svc.workspace());
    const gone = map.nodes.find((n) => n.landscapeId === office.landscape.id)!;
    expect(gone).toMatchObject({ name: 'Back office', missing: true });
    expect(map.edges[0]!.links[0]).toMatchObject({ toName: 'ERP', targetMissing: true });
    expect((await svc.landscapes.snapshot(shop.landscape.id)).links).toHaveLength(1);
  });

  it('exports links and imports them with the source remapped and the target kept', async () => {
    const { svc, shop, office } = await seeded();
    const doc = await svc.landscapes.export(shop.landscape.id);
    expect(doc.version).toBe(EXPORT_VERSION);
    expect(doc.links).toHaveLength(1);
    const copy = await svc.landscapes.import(doc, { name: 'Webshop copy' });
    const s = await svc.landscapes.snapshot(copy.data.id);
    expect(s.links).toHaveLength(1);
    expect(s.links[0]!.targetLandscapeId).toBe(office.landscape.id);
    expect(s.objects.some((o) => o.id === s.links[0]!.fromObjectId)).toBe(true);
  });
});
