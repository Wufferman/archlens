import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  planSync,
  SYNC_SPEC_EXAMPLE,
  SyncSpecSchema,
  toSyncSpec,
  withoutOperations,
} from '../src';

describe('sync spec', () => {
  it('the example is a valid spec', () => {
    expect(SyncSpecSchema.safeParse(SYNC_SPEC_EXAMPLE).success).toBe(true);
  });

  it('a landscape exported as a spec syncs onto itself with no changes', () => {
    const s = buildDemoLandscape();
    const spec = toSyncSpec(s);
    expect(SyncSpecSchema.safeParse(spec).success).toBe(true);
    const plan = planSync(s, JSON.parse(JSON.stringify(spec)), { prune: true });
    expect(plan.warnings).toEqual([]);
    expect(plan.summary).toEqual([]);
  });

  it('pairs every operation with one summary line', () => {
    const s = buildDemoLandscape();
    const empty = {
      ...s,
      objects: [],
      connections: [],
      flows: [],
      environments: [],
      pipelines: [],
      deployments: [],
      hosts: [],
      zones: [],
    };
    const plan = planSync(empty, toSyncSpec(s));
    expect(plan.summary.length).toBe(plan.operations.length);
  });

  it('leaves out skipped changes and what needs them', () => {
    const s = buildDemoLandscape();
    const empty = {
      ...s,
      objects: [],
      connections: [],
      flows: [],
      environments: [],
      pipelines: [],
      deployments: [],
      hosts: [],
      zones: [],
    };
    const plan = planSync(empty, {
      systems: [
        {
          name: 'Shop',
          apps: [
            { name: 'API', components: [{ name: 'Orders' }] },
            { name: 'DB', type: 'store' },
            { name: 'Web' },
          ],
        },
      ],
      connections: [
        { from: 'Shop/API', to: 'Shop/DB' },
        { from: 'Shop/Web', to: 'Shop/API' },
      ],
      environments: [{ name: 'Production' }],
      deployments: [{ environment: 'Production', object: 'Shop/API' }],
      flows: [{ name: 'Order', diagram: 'Shop', steps: [{ from: 'Shop/Web', to: 'Shop/API' }] }],
    });
    expect(withoutOperations(plan, new Set()).plan).toBe(plan);
    const { plan: kept, dropped } = withoutOperations(plan, new Set(['+ app Shop/API']));
    // The API goes, and with it its component, both connections, its deployment and the flow along one of them.
    expect(kept.summary.join('\n')).not.toMatch(/API|Orders|deployment|flow/);
    expect(kept.summary).toEqual(
      expect.arrayContaining([
        '+ system Shop',
        '+ store Shop/DB',
        '+ app Shop/Web',
        '+ environment Production',
      ]),
    );
    expect(kept.operations).toHaveLength(kept.summary.length);
    expect(dropped.size).toBe(plan.operations.length - kept.operations.length);
  });

  it('plans everything for an empty landscape', () => {
    const s = buildDemoLandscape();
    const empty = {
      ...s,
      objects: [],
      connections: [],
      diagrams: [],
      diagramObjects: [],
      diagramConnections: [],
      flows: [],
      environments: [],
      pipelines: [],
      deployments: [],
    };
    const plan = planSync(empty, toSyncSpec(s));
    expect(plan.warnings).toEqual([]);
    expect(plan.summary.filter((l) => l.startsWith('+ ')).length).toBe(
      s.objects.length +
        s.connections.length +
        s.environments.length +
        s.pipelines.length +
        s.deployments.length,
    );
  });
});
