import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Repository } from '@archlens/storage';
import { createServices } from '../src';
import { contractTargets } from '../../storage/test/targets';

/**
 * Data portability: a landscape exported from any driver imports cleanly into every other driver
 * (including the browser/IndexedDB adapter used by demo mode).
 */
const targets = contractTargets().filter((t) => !t.reopen);

describe('cross-driver export/import', () => {
  const repos = new Map<string, Repository>();
  beforeAll(async () => {
    for (const t of targets) {
      const r = await t.create();
      await r.migrate();
      repos.set(t.name, r);
    }
  });
  afterAll(async () => {
    for (const r of repos.values()) await r.close();
  });

  for (const from of targets) {
    for (const to of targets) {
      it(`${from.name} → ${to.name}`, async () => {
        const src = createServices(repos.get(from.name)!);
        const dst = createServices(repos.get(to.name)!);
        const seeded = (await src.landscapes.seedDemo()).data;
        // edit something so the export is not just the seed
        const snap = await src.landscapes.snapshot(seeded.id);
        await src.objects.update(snap.objects[0]!.id, { name: 'Edited ✓', tags: ['x'] });
        const doc = JSON.parse(JSON.stringify(await src.landscapes.export(seeded.id)));
        const imported = (await dst.landscapes.import(doc)).data;
        const again = await dst.landscapes.export(imported.id);
        const strip = (d: typeof again) => ({
          objects: d.objects
            .map((o) => [o.name, o.type, o.technologies, o.external, o.tags])
            .sort(),
          connections: d.connections.map((c) => [c.description, c.technology, c.direction]).sort(),
          diagrams: d.diagrams.map((x) => [x.level, x.name]).sort(),
          placements: d.diagramObjects.map((p) => [p.x, p.y, p.w, p.h]).sort(),
          flows: d.flows.map((f) => [f.name, f.steps.map((s) => s.description)]).sort(),
        });
        expect(strip(again)).toEqual(strip(doc));
      });
    }
  }
});
