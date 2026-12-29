/**
 * Code scans as jobs: a scan runs to the end whether or not anyone is watching, and its proposal is kept for a
 * while. Closing the scan dialog, moving to another page or reloading does not lose the work, and several systems
 * can be scanned in one go (a few at a time, the rest wait their turn).
 *
 * Used by the server (one set of jobs per person) and by the browser-only demo.
 */
import { GitError } from './git';
import type { ScanProgress } from './git-service';
import type { ScanProposal } from './scan-propose';

export type ScanState = 'queued' | 'running' | 'done' | 'error';

/** Why a scan failed, as the API reports errors. */
export interface ScanFailure {
  error: string;
  message: string;
  details?: unknown;
  /** The HTTP status the API answers it with (Git errors). */
  status?: number;
}

/** What a list of scans shows (without the proposal). */
export interface ScanJobInfo {
  landscapeId: string;
  objectId: string;
  state: ScanState;
  /** Files read so far, of `total` (0 while the repository is being listed). */
  read: number;
  total: number;
  startedAt: string;
  finishedAt?: string;
  /** How many findings the proposal has (when done). */
  findings?: number;
  failure?: ScanFailure;
}

/** What someone watching a scan hears: progress, then the proposal or the failure. */
export type ScanEvent =
  | ({ type: 'progress' } & ScanProgress)
  | { type: 'done'; proposal: ScanProposal }
  | ({ type: 'error' } & ScanFailure);

export interface ScanJob {
  readonly key: string;
  info: ScanJobInfo;
  proposal?: ScanProposal;
  /** Settles when the scan ends. Never rejects: a failure is in `info.failure`. */
  readonly finished: Promise<void>;
}

interface Job extends ScanJob {
  run: (onProgress: (p: ScanProgress) => void) => Promise<ScanProposal>;
  listeners: Set<(e: ScanEvent) => void>;
  end: () => void;
}

export function scanFailure(e: unknown): ScanFailure {
  if (e instanceof GitError)
    return {
      error: 'GIT',
      message: e.message,
      details: { needsAuth: e.needsAuth },
      status: e.status === 0 || e.status >= 500 ? 502 : e.status === 401 ? 403 : e.status,
    };
  const code = (e as { code?: unknown })?.code;
  // A model error (the object or landscape is gone) says what is wrong; anything else stays generic.
  if (typeof code === 'string' && /^[A-Z_]+$/.test(code))
    return { error: code, message: (e as Error).message };
  return { error: 'INTERNAL', message: 'The scan failed' };
}

export class ScanJobs {
  private jobs = new Map<string, Job>();
  private waiting: Job[] = [];
  private running = 0;
  private readonly concurrency: number;
  private readonly keepMs: number;

  constructor(
    opts: {
      /** Scans that read at once; more wait (each reads 8 files at once). Default 3. */
      concurrency?: number;
      /** How long a finished scan's proposal is kept. Default 30 minutes. */
      keepMs?: number;
      onError?: (e: unknown) => void;
    } = {},
  ) {
    this.concurrency = opts.concurrency ?? 3;
    this.keepMs = opts.keepMs ?? 30 * 60_000;
    this.onError = opts.onError;
  }
  private readonly onError?: (e: unknown) => void;

  private keyOf = (owner: string, landscapeId: string, objectId: string) =>
    `${owner}\u0000${landscapeId}\u0000${objectId}`;

  /**
   * The scan of an object: the one running or waiting, the finished one (unless `fresh`), else a new one that
   * `run` performs.
   */
  start(
    owner: string,
    landscapeId: string,
    objectId: string,
    run: Job['run'],
    opts: { fresh?: boolean } = {},
  ): ScanJob {
    const key = this.keyOf(owner, landscapeId, objectId);
    const cur = this.jobs.get(key);
    if (cur && (cur.info.state === 'queued' || cur.info.state === 'running')) return cur;
    if (cur && cur.info.state === 'done' && !opts.fresh) return cur;
    let end!: () => void;
    const finished = new Promise<void>((r) => (end = r));
    const job: Job = {
      key,
      info: {
        landscapeId,
        objectId,
        state: 'queued',
        read: 0,
        total: 0,
        startedAt: new Date().toISOString(),
      },
      finished,
      run,
      listeners: new Set(),
      end,
    };
    this.jobs.set(key, job);
    this.waiting.push(job);
    this.next();
    return job;
  }

  /** The scan of an object, if there is one. */
  get(owner: string, landscapeId: string, objectId: string): ScanJob | undefined {
    return this.jobs.get(this.keyOf(owner, landscapeId, objectId));
  }

  /** Someone's scans in a landscape, oldest first. */
  list(owner: string, landscapeId: string): ScanJobInfo[] {
    const prefix = `${owner}\u0000${landscapeId}\u0000`;
    return [...this.jobs.values()]
      .filter((j) => j.key.startsWith(prefix))
      .map((j) => ({ ...j.info }));
  }

  /**
   * Hear a scan's progress and end. Called at once with where it is now (and its end, if it has ended). Returns a
   * function that stops listening; the scan itself goes on.
   */
  watch(job: ScanJob, listener: (e: ScanEvent) => void): () => void {
    const j = job as Job;
    const { state, read, total, failure } = j.info;
    if (state === 'done') listener({ type: 'done', proposal: j.proposal! });
    else if (state === 'error') listener({ type: 'error', ...failure! });
    else {
      listener({ type: 'progress', read, total });
      j.listeners.add(listener);
    }
    return () => j.listeners.delete(listener);
  }

  /** Forget a finished scan (it was applied or dismissed). A running one goes on; its result is then dropped. */
  dismiss(owner: string, landscapeId: string, objectId: string) {
    const key = this.keyOf(owner, landscapeId, objectId);
    const j = this.jobs.get(key);
    if (!j) return;
    this.jobs.delete(key);
    j.listeners.clear();
  }

  private next() {
    while (this.running < this.concurrency && this.waiting.length) {
      const job = this.waiting.shift()!;
      if (this.jobs.get(job.key) !== job) continue; // dismissed while waiting
      this.running++;
      void this.perform(job).finally(() => {
        this.running--;
        this.next();
      });
    }
  }

  private emit(job: Job, e: ScanEvent) {
    for (const l of job.listeners)
      try {
        l(e);
      } catch (err) {
        this.onError?.(err);
      }
  }

  private async perform(job: Job) {
    job.info.state = 'running';
    job.info.startedAt = new Date().toISOString();
    this.emit(job, { type: 'progress', read: 0, total: 0 });
    try {
      const proposal = await job.run((p) => {
        job.info.read = p.read;
        job.info.total = p.total;
        this.emit(job, { type: 'progress', ...p });
      });
      job.proposal = proposal;
      job.info.state = 'done';
      job.info.findings = proposal.findings.length;
      job.info.finishedAt = new Date().toISOString();
      this.emit(job, { type: 'done', proposal });
    } catch (e) {
      job.info.failure = scanFailure(e);
      if (job.info.failure.error === 'INTERNAL') this.onError?.(e);
      job.info.state = 'error';
      job.info.finishedAt = new Date().toISOString();
      this.emit(job, { type: 'error', ...job.info.failure });
    }
    job.listeners.clear();
    job.end();
    const t = setTimeout(() => {
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    }, this.keepMs) as unknown as { unref?: () => void };
    t.unref?.();
  }
}
