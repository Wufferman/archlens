import { describe, expect, it } from 'vitest';
import {
  buildDemoLandscape,
  integrityProblems,
  isModelError,
  parseExportDocument,
  remapSnapshot,
  toExportDocument,
  EXPORT_UPGRADERS,
  EXPORT_VERSION,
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

describe('backwards compatibility of the export format', () => {
  it('imports every golden export file ever produced (one per format version)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const dir = new URL('./fixtures/', import.meta.url);
    const files = readdirSync(dir).filter((f) => /^export-v\d+\.json$/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(1);
    for (const f of files) {
      const doc = parseExportDocument(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
      expect(doc.version).toBe(EXPORT_VERSION);
      expect(doc.objects.length).toBeGreaterThan(0);
      expect(integrityProblems(doc)).toEqual([]);
    }
  });

  it('upgrades v1 files (before delivery data) to empty environments/pipelines/deployments', async () => {
    const { readFileSync } = await import('node:fs');
    const v1 = JSON.parse(
      readFileSync(new URL('./fixtures/export-v1.json', import.meta.url), 'utf8'),
    );
    expect(v1.environments).toBeUndefined();
    const doc = parseExportDocument(v1);
    expect([doc.environments, doc.pipelines, doc.deployments]).toEqual([[], [], []]);
    expect(doc.objects).toHaveLength(v1.objects.length);
  });

  it('has a golden file for the current export version', async () => {
    const { existsSync } = await import('node:fs');
    expect(existsSync(new URL(`./fixtures/export-v${EXPORT_VERSION}.json`, import.meta.url))).toBe(
      true,
    );
  });

  it('has an upgrader for every older version', () => {
    for (let v = 1; v < EXPORT_VERSION; v++) expect(EXPORT_UPGRADERS[v]).toBeTypeOf('function');
  });

  it('refuses files from a newer archlens with a clear message', () => {
    const doc = { ...toExportDocument(buildDemoLandscape()), version: EXPORT_VERSION + 1 };
    expect(() => parseExportDocument(doc)).toThrow(/newer archlens/);
  });

  it('ignores unknown extra fields (forward-compatible within a version)', () => {
    const doc = toExportDocument(buildDemoLandscape()) as unknown as Record<string, unknown>;
    (doc.objects as Record<string, unknown>[])[0]!.futureField = 'x';
    expect(() => parseExportDocument(doc)).not.toThrow();
  });
});
