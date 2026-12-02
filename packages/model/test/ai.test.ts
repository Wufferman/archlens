import { describe, expect, it } from 'vitest';
import {
  AGENT_TASKS,
  buildAgentPrompt,
  buildDemoLandscape,
  extractJsonFromAnswer,
  landscapeOverviewMarkdown,
  toSyncSpec,
  type AgentTask,
} from '../src';

describe('AI helpers', () => {
  it('describes a landscape as Markdown including delivery', () => {
    const s = buildDemoLandscape();
    const md = landscapeOverviewMarkdown(s, { withIds: true });
    expect(md).toContain('# Webshop');
    expect(md).toContain('**Order Service** (component)');
    expect(md).toContain('Webshop/Payment Worker → Payment Provider: Charges the card [HTTPS]');
    expect(md).toContain('**Production**');
    expect(md).toContain('github.com/example/webshop-api');
    expect(md).toContain(s.landscape.id);
  });

  it('builds prompts for every task in both modes', () => {
    const s = buildDemoLandscape();
    for (const task of Object.keys(AGENT_TASKS) as AgentTask[]) {
      const mcp = buildAgentPrompt({
        task,
        mode: 'mcp',
        landscapeName: 'Webshop',
        landscapeId: 'x',
      });
      expect(mcp).toContain('sync_model');
      const paste = buildAgentPrompt({
        task,
        mode: 'paste',
        landscapeName: 'Webshop',
        currentSpec: toSyncSpec(s),
        productName: 'Acme Arch',
      });
      expect(paste).toContain('Acme Arch');
      expect(paste).toContain('"Payment Worker"');
      expect(paste).not.toContain('sync_model');
    }
  });

  it('extracts JSON from an AI answer', () => {
    expect(extractJsonFromAnswer('Here:\n```json\n{"a": 1}\n```\nDone')).toEqual({ a: 1 });
    expect(extractJsonFromAnswer('sure {"systems": []} ok')).toEqual({ systems: [] });
    expect(() => extractJsonFromAnswer('nothing here')).toThrow(/No JSON/);
  });
});
