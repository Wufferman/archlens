import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  planSync,
  SYNC_SPEC_EXAMPLE,
  SyncSpecSchema,
  toSyncSpec,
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
