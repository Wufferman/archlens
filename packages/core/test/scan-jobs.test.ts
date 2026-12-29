import { describe, expect, it } from 'vitest';
import { GitError, ScanJobs, TtlCache, type ScanEvent, type ScanProposal } from '../src';

const proposal = (n: number) => ({ findings: Array(n).fill({}) }) as unknown as ScanProposal;
const deferred = () => {
  let resolve!: (v: ScanProposal) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<ScanProposal>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};

describe('ScanJobs', () => {
  it('runs a few at a time, reports progress, keeps the result and lets it be dismissed', async () => {
    const jobs = new ScanJobs({ concurrency: 1 });
    const a = deferred();
    const b = deferred();
    let progress!: (p: { read: number; total: number }) => void;
    const ja = jobs.start('ada', 'L', 'a', (on) => ((progress = on), a.promise));
    const jb = jobs.start('ada', 'L', 'b', () => b.promise);
    expect(jobs.list('ada', 'L').map((j) => j.state)).toEqual(['running', 'queued']);
    expect(jobs.list('bob', 'L')).toEqual([]); // each person sees their own
    const heard: ScanEvent[] = [];
    jobs.watch(ja, (e) => heard.push(e));
    progress({ read: 3, total: 10 });
    // Asking again joins the running scan rather than starting another.
    expect(jobs.start('ada', 'L', 'a', () => Promise.reject(new Error('no')))).toBe(ja);
    a.resolve(proposal(2));
    await ja.finished;
    await new Promise((r) => setTimeout(r, 0)); // the next one starts a moment later
    expect(heard.map((e) => e.type)).toEqual(['progress', 'progress', 'done']);
    expect(heard[1]).toEqual({ type: 'progress', read: 3, total: 10 });
    expect(jobs.list('ada', 'L')[0]).toMatchObject({ state: 'done', findings: 2, read: 3 });
    expect(jobs.list('ada', 'L')[1]!.state).toBe('running'); // the next one's turn
    // A finished scan is kept: watching it hears the end at once; `fresh` starts over.
    const late: ScanEvent[] = [];
    jobs.watch(ja, (e) => late.push(e));
    expect(late).toEqual([{ type: 'done', proposal: proposal(2) }]);
    expect(jobs.start('ada', 'L', 'a', () => a.promise)).toBe(ja);
    b.reject(new GitError('Gitea did not answer within 60 seconds', 0));
    await jb.finished;
    expect(jobs.list('ada', 'L')[1]).toMatchObject({
      state: 'error',
      failure: { error: 'GIT', message: 'Gitea did not answer within 60 seconds', status: 502 },
    });
    const again = jobs.start('ada', 'L', 'a', () => Promise.resolve(proposal(0)), { fresh: true });
    expect(again).not.toBe(ja);
    await again.finished;
    jobs.dismiss('ada', 'L', 'a');
    expect(jobs.list('ada', 'L').map((j) => j.objectId)).toEqual(['b']);
  });

  it('keeps internal errors to itself', async () => {
    const seen: unknown[] = [];
    const jobs = new ScanJobs({ onError: (e) => seen.push(e) });
    const j = jobs.start('*', 'L', 'x', () => Promise.reject(new Error('secret path /srv/x')));
    await j.finished;
    expect(j.info.failure).toEqual({ error: 'INTERNAL', message: 'The scan failed' });
    expect(seen).toHaveLength(1);
  });
});

describe('TtlCache with a size cap', () => {
  it('drops the oldest entries once over the cap', async () => {
    const c = new TtlCache(60_000, 100, 10, (v) => String(v).length);
    await c.get('a', async () => 'aaaa');
    await c.get('b', async () => 'bbbb');
    await c.get('c', async () => 'cccc'); // 12 > 10: 'a' goes
    let loads = 0;
    await c.get('a', async () => (loads++, 'aaaa'));
    await c.get('c', async () => (loads++, 'cccc'));
    expect(loads).toBe(1);
  });
});
