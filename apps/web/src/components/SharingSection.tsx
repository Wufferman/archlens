import { useCallback, useEffect, useState } from 'react';
import { hiddenObjectSet, type CatalogLandscape, type SharingRule } from '@archlens/model';
import { Button, Modal, Spinner } from './ui';
import { errorMessage, toast } from '../store';
import type { AdminClient } from '../data/client';

type Peer = { id: string; name: string; status: string };
type Row = CatalogLandscape & { rule: SharingRule };

function summary(rule: SharingRule, peers: Peer[]): string {
  if (rule.peers === 'none') return 'Not shared';
  const who =
    rule.peers === 'all'
      ? 'all connected instances'
      : peers
          .filter((p) => (rule.peers as string[]).includes(p.id))
          .map((p) => p.name)
          .join(', ') || 'nobody yet';
  const hidden = rule.hiddenObjectIds.length;
  return `Shared with ${who}${hidden ? ` · ${hidden} hidden` : ''}`;
}

function SharingDialog({
  row,
  peers,
  onClose,
  onSave,
}: {
  row: Row;
  peers: Peer[];
  onClose: () => void;
  onSave: (rule: SharingRule) => Promise<void>;
}) {
  const [mode, setMode] = useState<'none' | 'all' | 'some'>(
    row.rule.peers === 'none' ? 'none' : row.rule.peers === 'all' ? 'all' : 'some',
  );
  const [chosen, setChosen] = useState<Set<string>>(
    new Set(Array.isArray(row.rule.peers) ? row.rule.peers : []),
  );
  const [hidden, setHidden] = useState<Set<string>>(new Set(row.rule.hiddenObjectIds));
  const [saving, setSaving] = useState(false);
  // Objects inside a hidden one are hidden with it.
  const implied = hiddenObjectSet(row.objects, [...hidden]);
  const depth = (id: string | null): number => {
    let d = 0;
    let p = id;
    while (p) {
      p = row.objects.find((o) => o.id === p)?.parentId ?? null;
      if (p) d++;
    }
    return d;
  };
  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  return (
    <Modal title={`Share “${row.name}”`} onClose={onClose} wide>
      <fieldset className="space-y-1 text-sm">
        <legend className="mb-1 font-semibold">Who can see it</legend>
        {(
          [
            ['none', 'Nobody (not shared)'],
            ['all', 'All connected instances, including ones connected later'],
            ['some', 'Only the instances I choose'],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="flex items-center gap-2">
            <input
              type="radio"
              name="share-mode"
              checked={mode === v}
              onChange={() => setMode(v)}
            />
            {label}
          </label>
        ))}
        {mode === 'some' && (
          <div className="ml-6 mt-1 space-y-1">
            {peers.length === 0 && <p className="text-slate-500">No connections yet.</p>}
            {peers.map((p) => (
              <label key={p.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={chosen.has(p.id)}
                  onChange={() => setChosen((s) => toggle(s, p.id))}
                />
                {p.name}
                <span className="text-xs text-slate-400">{p.status}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {mode !== 'none' && (
        <fieldset className="mt-4 text-sm">
          <legend className="mb-1 font-semibold">Keep hidden</legend>
          <p className="mb-2 text-xs text-slate-500">
            Hidden systems, apps and stores, with everything inside them, never reach other
            instances, and links from them are not shown there.
          </p>
          <ul className="max-h-72 space-y-0.5 overflow-y-auto" data-testid="hide-objects">
            {row.objects.length === 0 && <li className="text-slate-500">Nothing to hide.</li>}
            {row.objects.map((o) => {
              const viaParent = implied.has(o.id) && !hidden.has(o.id);
              return (
                <li key={o.id} style={{ paddingLeft: depth(o.id) * 16 }}>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Hide ${o.name}`}
                      checked={implied.has(o.id)}
                      disabled={viaParent}
                      onChange={() => setHidden((s) => toggle(s, o.id))}
                    />
                    <span className={implied.has(o.id) ? 'text-slate-400 line-through' : ''}>
                      {o.name}
                    </span>
                    <span className="text-xs text-slate-400">{o.type}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            await onSave({
              peers: mode === 'none' ? 'none' : mode === 'all' ? 'all' : [...chosen],
              hiddenObjectIds: [...hidden].filter((id) => row.objects.some((o) => o.id === id)),
            });
            setSaving(false);
          }}
        >
          Save
        </Button>
      </div>
    </Modal>
  );
}

/** Which landscapes connected instances can see, and what stays hidden. */
export function SharingSection({ admin, version }: { admin: AdminClient; version: number }) {
  const [data, setData] = useState<{ peers: Peer[]; landscapes: Row[] }>();
  const [editing, setEditing] = useState<Row | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await admin.sharing());
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [admin]);
  useEffect(() => {
    void load();
  }, [load, version]);

  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">What you share</h2>
      <p className="mt-1 text-sm text-slate-500">
        Nothing is shared until you choose. Connected instances only see the landscapes you share
        with them, without the parts you keep hidden.
      </p>
      <ul className="mt-4 space-y-2" data-testid="sharing">
        {!data && (
          <li>
            <Spinner />
          </li>
        )}
        {data?.landscapes.map((l) => (
          <li
            key={l.id}
            data-testid="sharing-row"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{l.name}</div>
              <div className="truncate text-xs text-slate-500" data-testid="sharing-summary">
                {summary(l.rule, data.peers)}
              </div>
            </div>
            <Button onClick={() => setEditing(l)}>Sharing…</Button>
          </li>
        ))}
      </ul>
      {editing && data && (
        <SharingDialog
          row={editing}
          peers={data.peers.filter((p) => p.status !== 'closed')}
          onClose={() => setEditing(null)}
          onSave={async (rule) => {
            try {
              await admin.setSharing(editing.id, rule);
              toast('Sharing saved');
              setEditing(null);
              await load();
            } catch (e) {
              toast(errorMessage(e), 'error');
            }
          }}
        />
      )}
    </section>
  );
}
