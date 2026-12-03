import { useStore } from '../store';
import { OUTDATED_EVENT } from './events';

/** The build this page was loaded from. */
export const BUILD_ID = typeof __BUILD_ID__ === 'undefined' ? 'dev' : __BUILD_ID__;

const CHECK_EVERY_MS = 10 * 60 * 1000;

/** Ask the web server which build it serves now; flag an update when it differs from ours. */
export async function checkForUpdate(): Promise<boolean> {
  if (BUILD_ID === 'dev') return false;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return false;
    const { build } = (await res.json()) as { build?: string };
    if (build && build !== BUILD_ID) {
      useStore.setState({ updateAvailable: true });
      return true;
    }
  } catch {
    /* offline, or the server is restarting: try again later */
  }
  return false;
}

/**
 * Keep long-lived tabs honest. Phones keep a tab for weeks and resume it without reloading, so
 * check when the tab becomes visible again, periodically, and when a lazily loaded chunk of the
 * old build no longer exists on the server (it then reloads once).
 */
export function watchForUpdates() {
  void checkForUpdate();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
  setInterval(() => void checkForUpdate(), CHECK_EVERY_MS);
  window.addEventListener(OUTDATED_EVENT, () => useStore.setState({ updateAvailable: true }));
  window.addEventListener('vite:preloadError', (e) => {
    const key = `archlens-reloaded-for-${BUILD_ID}`;
    try {
      if (sessionStorage.getItem(key)) return; // reloaded once already: show the error instead
      sessionStorage.setItem(key, '1');
    } catch {
      return;
    }
    e.preventDefault();
    location.reload();
  });
}
