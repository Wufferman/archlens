import { useMemo, useState } from 'react';
import { ZONE_COLORS, type Zone } from '@archlens/model';
import { useStore } from '../store';
import { createZone, deleteZone, saveZone } from '../actions';
import { Button, inputClass } from './ui';

/**
 * Zones: coloured groups of systems (and people) on the system landscape: a network, a business area, a trust
 * boundary. A system can be in several zones; their frames then cross on the diagram.
 */
export function ZonePanel({ readOnly, onClose }: { readOnly: boolean; onClose: () => void }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const editing = useStore((s) => s.zonePanel?.zoneId ?? null);
  const setEditing = (zoneId: string | null) => useStore.setState({ zonePanel: { zoneId } });
  const selection = useStore((s) => s.selection);
  const names = useMemo(() => new Map(snapshot.objects.map((o) => [o.id, o.name])), [snapshot]);
  const zones = [...snapshot.zones].sort((a, b) => a.name.localeCompare(b.name));

  const add = async () => {
    // Start from the selected systems, when there are some.
    const selected = selection?.kind === 'object' ? [selection.id] : [];
    const members = selected.filter((id) =>
      snapshot.objects.some((o) => o.id === id && (o.type === 'system' || o.type === 'actor')),
    );
    const used = new Set(snapshot.zones.map((z) => z.color));
    const color =
      ZONE_COLORS.find((c) => !used.has(c)) ??
      ZONE_COLORS[snapshot.zones.length % ZONE_COLORS.length]!;
    let n = snapshot.zones.length + 1;
    while (snapshot.zones.some((z) => z.name === `Zone ${n}`)) n++;
    const z = await createZone({ name: `Zone ${n}`, color, objectIds: members });
    if (z) setEditing(z.id);
  };

  return (
    <aside
      className="absolute inset-x-2 top-[38%] bottom-2 z-20 flex sm:inset-x-auto sm:top-16 sm:left-3 sm:bottom-3 sm:w-80 animate-[slidein_180ms_ease-out] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white/95 shadow-lg backdrop-blur dark:border-slate-800 dark:bg-slate-900/95"
      aria-label="Zones"
      data-testid="zone-panel"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">Zones</h2>
        <button
          type="button"
          aria-label="Close zones"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        <p className="text-xs text-slate-500">
          Group systems by network, business area or trust boundary. A system can be in several
          zones: their frames cross.
        </p>
        {zones.map((z) =>
          editing === z.id && !readOnly ? (
            <ZoneEditor key={z.id} zone={z} onDone={() => setEditing(null)} />
          ) : (
            <button
              key={z.id}
              type="button"
              className="flex w-full items-center gap-3 rounded-lg border border-slate-200 p-2.5 text-left hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              onClick={() => !readOnly && setEditing(z.id)}
              data-testid={`zone-row-${z.name}`}
            >
              <span className="h-4 w-4 shrink-0 rounded" style={{ background: z.color }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{z.name}</span>
                <span className="block truncate text-xs text-slate-500">
                  {z.objectIds.length
                    ? z.objectIds.map((id) => names.get(id) ?? '?').join(', ')
                    : 'No systems yet'}
                </span>
              </span>
            </button>
          ),
        )}
        {!zones.length && <p className="py-4 text-center text-sm text-slate-400">No zones yet.</p>}
      </div>
      {!readOnly && (
        <div className="border-t border-slate-100 p-3 dark:border-slate-800">
          <Button
            variant="primary"
            className="w-full"
            onClick={() => void add()}
            data-testid="add-zone"
          >
            + New zone{selection?.kind === 'object' ? ' with the selected system' : ''}
          </Button>
        </div>
      )}
    </aside>
  );
}

function ZoneEditor({ zone, onDone }: { zone: Zone; onDone: () => void }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const [name, setName] = useState(zone.name);
  const [description, setDescription] = useState(zone.description);
  const [color, setColor] = useState(zone.color);
  const [members, setMembers] = useState(new Set(zone.objectIds));
  const candidates = snapshot.objects
    .filter((o) => o.type === 'system' || o.type === 'actor')
    .sort(
      (a, b) =>
        Number(b.type === 'system') - Number(a.type === 'system') || a.name.localeCompare(b.name),
    );
  const toggle = (id: string) =>
    setMembers((m) => {
      const next = new Set(m);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const save = async () => {
    if (!name.trim()) return;
    const ok = await saveZone(zone.id, {
      name: name.trim(),
      description,
      color,
      objectIds: [...members],
    });
    if (ok) onDone();
  };

  return (
    <div
      className="space-y-3 rounded-lg border-2 p-3"
      style={{ borderColor: `${color}88` }}
      data-testid="zone-editor"
    >
      <input
        className={inputClass}
        value={name}
        maxLength={200}
        onChange={(e) => setName(e.target.value)}
        aria-label="Zone name"
        data-testid="zone-name"
        autoFocus
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {ZONE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`h-6 w-6 rounded-full ring-offset-2 dark:ring-offset-slate-900 ${color === c ? 'ring-2 ring-slate-400' : ''}`}
            style={{ background: c }}
            aria-label={`Colour ${c}`}
            onClick={() => setColor(c)}
          />
        ))}
        <input
          type="color"
          className="h-7 w-9 cursor-pointer rounded border border-slate-200 bg-transparent dark:border-slate-700"
          value={color}
          onChange={(e) => setColor(e.target.value)}
          aria-label="Another colour"
        />
      </div>
      <textarea
        className={`${inputClass} min-h-14`}
        placeholder="What the zone is (optional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        aria-label="Zone description"
      />
      <div>
        <div className="mb-1 text-xs font-medium text-slate-500">
          Systems in it ({members.size})
        </div>
        <div className="max-h-52 space-y-0.5 overflow-y-auto rounded-md border border-slate-200 p-1 dark:border-slate-700">
          {candidates.map((o) => {
            const others = snapshot.zones.filter(
              (z) => z.id !== zone.id && z.objectIds.includes(o.id),
            );
            return (
              <label
                key={o.id}
                className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <input type="checkbox" checked={members.has(o.id)} onChange={() => toggle(o.id)} />
                <span className="min-w-0 flex-1 truncate">
                  {o.name}
                  {o.type === 'actor' && (
                    <span className="ml-1 text-xs text-slate-400">person</span>
                  )}
                </span>
                {others.map((z) => (
                  <span
                    key={z.id}
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ background: z.color }}
                    title={`Also in ${z.name}`}
                  />
                ))}
              </label>
            );
          })}
          {!candidates.length && <p className="p-2 text-xs text-slate-400">Add systems first.</p>}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          onClick={() => void save()}
          disabled={!name.trim()}
          data-testid="zone-save"
        >
          Save
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          variant="danger"
          className="ml-auto"
          onClick={() => {
            if (confirm(`Delete the zone “${zone.name}”? Its systems stay.`))
              void deleteZone(zone.id).then(onDone);
          }}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}
