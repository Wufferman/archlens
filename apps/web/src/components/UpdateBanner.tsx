import { useStore } from '../store';
import { branding } from '../lib/branding';
import { Button } from './ui';

/** "A new version is available": the page was loaded from an older build than the server has. */
export function UpdateBanner() {
  const updateAvailable = useStore((s) => s.updateAvailable);
  if (!updateAvailable) return null;
  return (
    <div
      role="status"
      data-testid="update-banner"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-brand-200 bg-brand-50 px-4 py-1.5 text-sm text-brand-900 dark:border-brand-900 dark:bg-brand-950 dark:text-brand-100"
    >
      <span>A new version of {branding().name} is available.</span>
      <Button variant="primary" className="!py-0.5" onClick={() => location.reload()}>
        Reload
      </Button>
    </div>
  );
}
