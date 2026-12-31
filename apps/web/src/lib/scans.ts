/**
 * Code scans run as jobs on the server (or in the demo's browser): they go on when their dialog is closed, and
 * many can run in one go. This mirrors the current person's scans in the open landscape, asking how far they are
 * every two seconds while any is running, and says when one is ready.
 */
import { createStore } from './create-store';
import type { ScanJobInfo } from '@archlens/core';
import { client, errorMessage, toast, useStore } from '../store';

interface ScansState {
  landscapeId: string | null;
  jobs: ScanJobInfo[];
  /** The object whose scan is open for review, if any. */
  review: string | null;
}

export const useScans = createStore<ScansState>({ landscapeId: null, jobs: [], review: null });

const active = (j: ScanJobInfo) => j.state === 'queued' || j.state === 'running';
let timer: ReturnType<typeof setTimeout> | undefined;

const nameOf = (id: string) =>
  useStore.getState().snapshot?.objects.find((o) => o.id === id)?.name ?? 'an object';

/** Ask how the scans in a landscape are doing (and keep asking while any runs). */
export async function refreshScans(landscapeId: string) {
  clearTimeout(timer);
  let jobs: ScanJobInfo[];
  try {
    jobs = await client().git.scans(landscapeId);
  } catch {
    return; // an older server, or no permission: no tray
  }
  if (useStore.getState().snapshot?.landscape.id !== landscapeId) return;
  const before = useScans.getState();
  if (before.landscapeId === landscapeId) {
    const was = new Map(before.jobs.map((j) => [j.objectId, j]));
    // Scans that ended since the last look, apart from the one open in front of the person.
    const ended = jobs.filter(
      (j) => !active(j) && was.get(j.objectId) && active(was.get(j.objectId)!),
    );
    const unseen = ended.filter((j) => j.objectId !== before.review);
    const ready = unseen.filter((j) => j.state === 'done');
    const failed = unseen.filter((j) => j.state === 'error');
    if (ready.length === 1)
      toast(`The scan of ${nameOf(ready[0]!.objectId)} is ready`, 'info', {
        label: 'Review',
        run: () => reviewScan(ready[0]!.objectId),
      });
    else if (ready.length > 1) toast(`${ready.length} scans are ready to review`);
    for (const j of failed)
      toast(`The scan of ${nameOf(j.objectId)} failed: ${j.failure?.message ?? ''}`, 'error');
  }
  useScans.setState({ landscapeId, jobs });
  if (jobs.some(active)) timer = setTimeout(() => void refreshScans(landscapeId), 2000);
}

/** Scan several objects in the background; the tray shows how far they are. */
export async function startScans(landscapeId: string, objectIds: string[]) {
  if (!objectIds.length) return;
  try {
    const jobs = await client().git.startScans(landscapeId, objectIds);
    useScans.setState({ landscapeId, jobs });
  } catch (e) {
    toast(`Could not start the scans: ${(e as Error).message}`, 'error');
  }
  void refreshScans(landscapeId);
}

/** Open an object's scan: the finished one, the one running, or a new one. */
export function reviewScan(objectId: string) {
  useScans.setState({ review: objectId });
  const id = useStore.getState().snapshot?.landscape.id;
  // The scan starts (or is joined) by the dialog; the tray picks it up a moment later.
  if (id) setTimeout(() => void refreshScans(id), 600);
}

export function closeReview() {
  useScans.setState({ review: null });
}

/** Forget a scan (applied, or not wanted). */
export async function dismissScan(landscapeId: string, objectId: string) {
  useScans.setState((s) => ({ jobs: s.jobs.filter((j) => j.objectId !== objectId) }));
  await client()
    .git.dismissScan(landscapeId, objectId)
    .catch(() => {});
}

/**
 * Have the repositories of these objects (or of the whole landscape) tell archlens about pushes, so changed code is
 * flagged and read ahead. Says in a toast what happened.
 */
export async function watchPushes(landscapeId: string, objectIds?: string[]): Promise<boolean> {
  try {
    const { results } = await client().git.addWebhooks(landscapeId, objectIds);
    const failed = results.filter((r) => r.status === 'failed');
    const ok = results.length - failed.length;
    if (!results.length) toast('No repositories to watch', 'error');
    else if (!failed.length)
      toast(
        ok === 1
          ? 'Pushes to this repository now reach archlens'
          : `Pushes to ${ok} repositories now reach archlens`,
      );
    else
      toast(
        `${ok ? `${ok} watched; ` : ''}${failed.length} could not be: ${failed[0]!.message ?? 'refused'}`,
        'error',
      );
    return !failed.length && !!results.length;
  } catch (e) {
    toast(errorMessage(e), 'error');
    return false;
  }
}
