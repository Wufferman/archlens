import { useEffect, useState } from 'react';
import type { ModelObject } from '@archlens/model';
import { client, mutate, useCan, useStore } from '../store';
import { navigate } from '../lib/router';
import { Button } from './ui';
import { LinkDialog } from './LinkDialog';

const LINKABLE = new Set(['system', 'app', 'store']);

interface Incoming {
  id: string;
  from: string;
  description: string;
  technology: string;
  landscapeId: string | null;
}

/** "Links to other landscapes" on the properties panel of a system, app or store. */
export function LandscapeLinks({
  object,
  readOnly: viewOnly,
}: {
  object: ModelObject;
  readOnly: boolean;
}) {
  // Linking landscapes is for architects and admins.
  const canLink = useCan('manageLandscapes');
  const readOnly = viewOnly || !canLink;
  const snapshot = useStore((s) => s.snapshot)!;
  const [adding, setAdding] = useState(false);
  const [incoming, setIncoming] = useState<Incoming[]>([]);
  const outgoing = snapshot.links.filter((l) => l.fromObjectId === object.id);
  const landscapeId = snapshot.landscape.id;

  useEffect(() => {
    if (!LINKABLE.has(object.type)) return;
    let live = true;
    client()
      .map()
      .then((m) => {
        if (!live) return;
        const names = new Map(m.local.landscapes.map((l) => [l.id, l]));
        const local = m.local.links
          .filter(
            (l) =>
              !l.peerId && l.targetLandscapeId === landscapeId && l.targetObjectId === object.id,
          )
          .map((l) => {
            const from = names.get(l.landscapeId);
            const obj = from?.objects.find((o) => o.id === l.fromObjectId);
            return {
              id: l.id,
              from: `${obj ? `${obj.name} in ` : ''}${from?.name ?? 'another landscape'}`,
              description: l.description,
              technology: l.technology,
              landscapeId: l.landscapeId,
            };
          });
        const remote = m.remotes.flatMap((r) =>
          (r.incoming ?? [])
            .filter((i) => i.targetLandscapeId === landscapeId && i.targetObjectId === object.id)
            .map((i) => ({
              id: `${r.peerId}:${i.id}`,
              from: `${i.fromObjectName ? `${i.fromObjectName} in ` : ''}${i.fromLandscapeName} (on ${r.name})`,
              description: i.description,
              technology: i.technology,
              landscapeId: null,
            })),
        );
        setIncoming([...local, ...remote]);
      })
      .catch(() => setIncoming([])); // e.g. a shared read-only view without access to the map
    return () => {
      live = false;
    };
  }, [object.id, object.type, landscapeId]);

  if (!LINKABLE.has(object.type)) return null;
  if (readOnly && !outgoing.length && !incoming.length) return null;

  return (
    <div
      className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800"
      data-testid="landscape-links"
    >
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Other landscapes
      </div>
      <ul className="space-y-1.5 text-sm">
        {outgoing.map((l) => (
          <li key={l.id} className="flex items-start gap-1.5" data-testid="outgoing-link">
            <span className="text-slate-400">→</span>
            <span className="min-w-0 flex-1">
              <button
                type="button"
                className="text-left font-medium text-brand-600 hover:underline disabled:text-slate-700 disabled:no-underline dark:disabled:text-slate-200"
                disabled={!!l.peerId}
                onClick={() => navigate(`/l/${l.targetLandscapeId}`)}
              >
                {l.targetObjectName ? `${l.targetObjectName} in ` : ''}
                {l.targetLandscapeName}
              </button>
              {l.peerId && <span className="text-xs text-violet-500"> (connected instance)</span>}
              {(l.description || l.technology) && (
                <span className="block text-xs text-slate-500">
                  {l.description}
                  {l.technology && ` [${l.technology}]`}
                </span>
              )}
            </span>
            {!readOnly && (
              <button
                type="button"
                aria-label="Delete link"
                className="rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-800"
                onClick={() => {
                  if (window.confirm('Delete this link?'))
                    void mutate(() => client().links.delete(l.id));
                }}
              >
                ✕
              </button>
            )}
          </li>
        ))}
        {incoming.map((l) => (
          <li key={l.id} className="flex items-start gap-1.5" data-testid="incoming-link">
            <span className="text-slate-400">←</span>
            <span className="min-w-0 flex-1">
              {l.landscapeId ? (
                <button
                  type="button"
                  className="text-left font-medium text-brand-600 hover:underline"
                  onClick={() => navigate(`/l/${l.landscapeId}`)}
                >
                  {l.from}
                </button>
              ) : (
                <span className="font-medium">{l.from}</span>
              )}
              {(l.description || l.technology) && (
                <span className="block text-xs text-slate-500">
                  {l.description}
                  {l.technology && ` [${l.technology}]`}
                </span>
              )}
            </span>
          </li>
        ))}
        {!outgoing.length && !incoming.length && (
          <li className="text-sm text-slate-400">Not linked to other landscapes.</li>
        )}
      </ul>
      {!readOnly && (
        <Button className="w-full" onClick={() => setAdding(true)} data-testid="add-landscape-link">
          + Link to another landscape
        </Button>
      )}
      {adding && (
        <LinkDialog
          fromLandscapeId={landscapeId}
          fromObjectId={object.id}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}
