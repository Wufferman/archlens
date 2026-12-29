import { useEffect, useState } from 'react';
import type { ScanJobInfo } from '@archlens/core';
import { client, errorMessage, mutate, toast, useCan, useStore } from '../store';
import { closeReview, dismissScan, refreshScans, reviewScan, useScans } from '../lib/scans';
import { ScanDialog } from './CodePanel';
import { Button } from './ui';

/**
 * The current person's code scans in this landscape, in a corner: how far each one is, which are ready to review,
 * and Apply all for the ready ones. Also where a scan is opened for review, so the dialog does not depend on a
 * panel staying open.
 */
export function ScanTray() {
  const snapshot = useStore((s) => s.snapshot);
  const canEdit = useCan('edit');
  const { jobs, review, landscapeId } = useScans();
  const id = snapshot?.landscape.id;
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);

  // Scans started earlier (before a reload, or in another tab) show up again.
  useEffect(() => {
    if (id) void refreshScans(id);
  }, [id]);

  if (!snapshot || !id) return null;
  const reviewed = review ? snapshot.objects.find((o) => o.id === review) : undefined;
  const mine = landscapeId === id ? jobs : [];
  const ready = mine.filter((j) => j.state === 'done');
  const reading = mine.filter((j) => j.state === 'running');
  const waiting = mine.filter((j) => j.state === 'queued');
  const running = [...reading, ...waiting];
  const nameOf = (j: ScanJobInfo) =>
    snapshot.objects.find((o) => o.id === j.objectId)?.name ?? 'Removed object';

  const applyAll = async () => {
    setBusy(true);
    let changes = 0;
    let applied = 0;
    for (const j of ready) {
      try {
        // Kept on the server: answered at once, nothing is read again.
        const p = await client().git.scan(id, j.objectId);
        const r = await mutate(() => client().landscapes.sync(id, p.spec));
        if (!r) continue;
        changes += r.data.plan.summary.length;
        applied++;
        await dismissScan(id, j.objectId);
        await client()
          .git.dismissActivity(id, j.objectId)
          .catch(() => {});
      } catch (e) {
        toast(`${nameOf(j)}: ${errorMessage(e)}`, 'error');
      }
    }
    setBusy(false);
    if (applied) toast(`Applied ${changes} change(s) from ${applied} scan(s)`);
  };

  return (
    <>
      {reviewed && <ScanDialog object={reviewed} onClose={closeReview} />}
      {mine.length > 0 && (
        <section
          className="fixed bottom-4 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white text-sm shadow-xl dark:border-slate-700 dark:bg-slate-900"
          aria-label="Code scans"
          data-testid="scan-tray"
        >
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-t-xl px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {running.length > 0 && (
              <span
                className="size-2 shrink-0 animate-pulse rounded-full bg-indigo-500"
                aria-hidden
              />
            )}
            <span className="flex-1 truncate font-medium">
              Scans
              <span className="ml-1 font-normal text-slate-500">
                ·{' '}
                {[
                  reading.length && `${reading.length} running`,
                  waiting.length && `${waiting.length} waiting`,
                  `${ready.length} ready`,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </span>
            </span>
            <span aria-hidden className="text-slate-400">
              {open ? '▾' : '▴'}
            </span>
          </button>
          {open && (
            <>
              <ul className="max-h-72 space-y-0.5 overflow-y-auto border-t border-slate-100 p-1 dark:border-slate-800">
                {mine.map((j) => (
                  <li
                    key={j.objectId}
                    className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    data-testid="scan-row"
                  >
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        className="block max-w-full truncate text-left font-medium hover:underline"
                        onClick={() => reviewScan(j.objectId)}
                        title="Open this scan"
                      >
                        {nameOf(j)}
                      </button>
                      <ScanStatus job={j} />
                    </div>
                    {j.state === 'done' && (
                      <Button
                        className="shrink-0 !px-2 !py-0.5 text-xs"
                        onClick={() => reviewScan(j.objectId)}
                      >
                        Review
                      </Button>
                    )}
                    {j.state === 'error' && (
                      <Button
                        variant="ghost"
                        className="shrink-0 !px-2 !py-0.5 text-xs"
                        onClick={() => reviewScan(j.objectId)}
                        title="Scan again"
                      >
                        Retry
                      </Button>
                    )}
                    {(j.state === 'done' || j.state === 'error') && (
                      <button
                        type="button"
                        className="shrink-0 rounded px-1 text-slate-400 opacity-60 hover:bg-slate-200 hover:text-slate-700 group-hover:opacity-100 dark:hover:bg-slate-700"
                        onClick={() => void dismissScan(id, j.objectId)}
                        aria-label={`Dismiss the scan of ${nameOf(j)}`}
                        title="Dismiss"
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {canEdit && ready.length > 1 && (
                <div className="flex items-center gap-2 border-t border-slate-100 px-3 py-2 dark:border-slate-800">
                  <span className="flex-1 text-xs text-slate-500">
                    Applying only adds and fills in; it never deletes.
                  </span>
                  <Button
                    variant="primary"
                    className="shrink-0 !px-2 !py-1 text-xs"
                    disabled={busy}
                    onClick={() => void applyAll()}
                    data-testid="scan-apply-all"
                  >
                    {busy ? 'Applying…' : `Apply all ${ready.length}`}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}

function ScanStatus({ job: j }: { job: ScanJobInfo }) {
  if (j.state === 'queued') return <div className="text-xs text-slate-500">Waiting its turn…</div>;
  if (j.state === 'error')
    return (
      <div className="truncate text-xs text-red-600 dark:text-red-400" title={j.failure?.message}>
        {j.failure?.message ?? 'Failed'}
      </div>
    );
  if (j.state === 'done')
    return (
      <div className="text-xs text-emerald-700 dark:text-emerald-400">
        Ready · {j.findings ?? 0} finding{j.findings === 1 ? '' : 's'}
      </div>
    );
  return (
    <div className="mt-1 space-y-0.5">
      <div
        className="h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
        role="progressbar"
        aria-label={`Files read`}
        aria-valuemin={0}
        aria-valuemax={j.total || undefined}
        aria-valuenow={j.total ? j.read : undefined}
      >
        <div
          className={`h-full rounded-full bg-indigo-500 transition-[width] duration-500 ${j.total ? '' : 'w-1/4 animate-pulse'}`}
          style={j.total ? { width: `${Math.round((j.read / j.total) * 100)}%` } : undefined}
        />
      </div>
      <div className="text-[11px] text-slate-500">
        {j.total ? `${j.read} of ${j.total} files` : 'Listing the repository…'}
      </div>
    </div>
  );
}
