import { SupportLink } from './Support';
import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { Button } from './ui';

export const REPO_URL = 'https://github.com/Wufferman/archlens';

export function DemoBanner({
  onReset,
  onExport,
  onImport,
}: {
  onReset: () => void;
  onExport: () => void;
  onImport: () => void;
}) {
  const client = useStore((s) => s.client);
  const [persistent, setPersistent] = useState(true);
  useEffect(() => {
    if (client?.mode === 'local') void client.info().then((i) => setPersistent(i.persistent));
  }, [client]);
  if (client?.mode !== 'local') return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs sm:gap-x-3 sm:px-4 sm:py-1.5 sm:text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200"
      data-testid="demo-banner"
    >
      <span className="font-medium">
        <span className="sm:hidden" title="Everything is saved in this browser only">
          Browser-only demo
        </span>
        <span className="hidden sm:inline">
          Demo mode: everything is saved in your browser only
        </span>
        {persistent ? '' : ' (this browser blocks storage, so changes vanish on reload)'}.
      </span>
      <span className="flex gap-0.5 sm:gap-1.5">
        <Button
          variant="ghost"
          className="!px-1.5 !py-0.5 text-xs text-amber-900 sm:!px-2.5 sm:text-sm dark:text-amber-200"
          onClick={onReset}
        >
          Reset<span className="hidden sm:inline"> demo</span>
        </Button>
        <Button
          variant="ghost"
          className="!px-1.5 !py-0.5 text-xs text-amber-900 sm:!px-2.5 sm:text-sm dark:text-amber-200"
          onClick={onExport}
        >
          Export<span className="hidden sm:inline"> JSON</span>
        </Button>
        <Button
          variant="ghost"
          className="!px-1.5 !py-0.5 text-xs text-amber-900 sm:!px-2.5 sm:text-sm dark:text-amber-200"
          onClick={onImport}
        >
          Import<span className="hidden sm:inline"> JSON</span>
        </Button>
      </span>
      <span className="ml-auto hidden gap-3 text-xs sm:flex">
        <a className="underline" href={REPO_URL} target="_blank" rel="noreferrer">
          GitHub
        </a>
        <a className="underline" href={`${REPO_URL}#quick-start`} target="_blank" rel="noreferrer">
          Self-host it
        </a>
        <SupportLink />
      </span>
    </div>
  );
}
