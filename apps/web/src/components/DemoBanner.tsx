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
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200"
      data-testid="demo-banner"
    >
      <span className="font-medium">
        <span className="sm:hidden">Demo: saved in this browser only</span>
        <span className="hidden sm:inline">
          Demo mode: everything is saved in your browser only
        </span>
        {persistent ? '' : ' (this browser blocks storage, so changes vanish on reload)'}.
      </span>
      <span className="flex gap-1.5">
        <Button
          variant="ghost"
          className="!py-0.5 text-amber-900 dark:text-amber-200"
          onClick={onReset}
        >
          Reset demo
        </Button>
        <Button
          variant="ghost"
          className="!py-0.5 text-amber-900 dark:text-amber-200"
          onClick={onExport}
        >
          Export JSON
        </Button>
        <Button
          variant="ghost"
          className="!py-0.5 text-amber-900 dark:text-amber-200"
          onClick={onImport}
        >
          Import JSON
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
