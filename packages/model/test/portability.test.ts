import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  integrityProblems,
  isModelError,
  parseExportDocument,
  remapSnapshot,
  toExportDocument,
} from '../src';

describe('export documents', () => {
  it('round-trips through JSON', () => {
    const doc = toExportDocument(buildDemoLandscape());
    const parsed = parseExportDocument(JSON.parse(JSON.stringify(doc)));
    expect(parsed.objects).toHaveLength(doc.objects.length);
    expect(parsed.format).toBe('archlens.landscape');
  });

  it('rejects documents with the wrong format', () => {
    expect(() => parseExportDocument({ format: 'other' })).toThrow(/Not a valid archlens export/);
  });

  it('rejects documents with dangling references', () => {
    const doc = toExportDocument(buildDemoLandscape());
    doc.connections[0]!.targetId = '00000000-0000-7000-8000-000000000000';
    try {
      parseExportDocument(doc);
      expect.unreachable();
    } catch (e) {
      expect(isModelError(e)).toBe(true);
      expect((e as Error).message).toMatch(/missing endpoint/);
    }
  });

  it('detects invalid parents and duplicate ids', () => {
    const s = buildDemoLandscape();
    const app = s.objects.find((o) => o.type === 'app')!;
    app.parentId = null;
    s.objects.push({ ...s.objects[0]! });
    const problems = integrityProblems(s);
    expect(problems.some((p) => p.includes('invalid parent'))).toBe(true);
    expect(problems.some((p) => p.includes('duplicate id'))).toBe(true);
  });
});

describe('remapSnapshot', () => {
  it('assigns fresh ids everywhere and keeps references consistent', () => {
    const s = buildDemoLandscape();
    const r = remapSnapshot(s, { name: 'Copy' });
    const oldIds = new Set([s.landscape.id, ...s.objects.map((o) => o.id)]);
    expect(oldIds.has(r.landscape.id)).toBe(false);
    for (const o of r.objects) expect(oldIds.has(o.id)).toBe(false);
    expect(r.landscape.name).toBe('Copy');
    expect(integrityProblems(r)).toEqual([]);
    expect(r.objects.every((o) => o.landscapeId === r.landscape.id)).toBe(true);
    expect(r.flows[0]!.steps).toHaveLength(s.flows[0]!.steps.length);
  });
});
