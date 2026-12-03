import { useEffect, useMemo, useState } from 'react';
import type { CatalogLandscape, LandscapeLink } from '@archlens/model';
import { Button, Field, inputClass, Modal, Spinner } from './ui';
import { client, errorMessage, mutate, toast } from '../store';
import type { PeerView } from '../data/client';

/** Where a link can point: a landscape on this instance, or on a connected instance. */
interface Target {
  key: string;
  peer: PeerView | null;
  landscape: CatalogLandscape;
}

const NONE = '';

function objectOptions(l: CatalogLandscape | undefined) {
  return (l?.objects ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Create a link from a system/app/store (or a whole landscape) to one in another landscape,
 * which may live on a connected archlens instance. With `link`, edits its description and
 * technology instead.
 */
export function LinkDialog({
  fromLandscapeId,
  fromObjectId,
  link,
  onClose,
  onSaved,
}: {
  fromLandscapeId?: string;
  fromObjectId?: string | null;
  link?: LandscapeLink;
  onClose: () => void;
  onSaved?: (link: LandscapeLink) => void;
}) {
  const [locals, setLocals] = useState<CatalogLandscape[] | null>(null);
  const [remotes, setRemotes] = useState<Target[]>([]);
  const [remoteNote, setRemoteNote] = useState('');
  const [from, setFrom] = useState(link?.landscapeId ?? fromLandscapeId ?? '');
  const [fromObject, setFromObject] = useState(link?.fromObjectId ?? fromObjectId ?? NONE);
  const [target, setTarget] = useState('');
  const [targetObject, setTargetObject] = useState(NONE);
  const [description, setDescription] = useState(link?.description ?? '');
  const [technology, setTechnology] = useState(link?.technology ?? '');
  const [busy, setBusy] = useState(false);
  const editing = !!link;

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const map = await client().map();
        if (!live) return;
        setLocals(map.local.landscapes);
        if (!from && map.local.landscapes[0]) setFrom(map.local.landscapes[0].id);
      } catch (e) {
        toast(errorMessage(e), 'error');
        setLocals([]);
      }
      // Landscapes on connected instances (self-hosted servers only).
      const fed = client().federation;
      if (!fed || editing) return;
      try {
        const { peers } = await fed.overview();
        const connected = peers.filter((p) => p.status === 'connected');
        const found: Target[] = [];
        const failed: string[] = [];
        await Promise.all(
          connected.map(async (p) => {
            try {
              const c = await fed.catalog(p.id);
              for (const l of c.landscapes)
                found.push({ key: `peer:${p.id}:${l.id}`, peer: p, landscape: l });
            } catch {
              failed.push(p.name);
            }
          }),
        );
        if (!live) return;
        setRemotes(found);
        if (failed.length) setRemoteNote(`Could not reach ${failed.join(', ')} just now.`);
      } catch {
        /* no access to connections: only local landscapes are offered */
      }
    })();
    return () => {
      live = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const targets: Target[] = useMemo(
    () => [
      ...(locals ?? [])
        .filter((l) => l.id !== from)
        .map((l) => ({ key: `local:${l.id}`, peer: null, landscape: l })),
      ...remotes,
    ],
    [locals, remotes, from],
  );
  const chosen = targets.find((t) => t.key === target);
  const source = locals?.find((l) => l.id === from);

  useEffect(() => {
    if (!editing && !chosen && targets[0]) setTarget(targets[0].key);
  }, [targets, chosen, editing]);

  const save = async () => {
    setBusy(true);
    try {
      if (editing) {
        const r = await mutate(() =>
          client().links.update(link.id, {
            description,
            technology,
            fromObjectId: fromObject || null,
          }),
        );
        if (r) {
          onSaved?.(r.data);
          onClose();
        }
        return;
      }
      if (!chosen) return toast('Pick a landscape to link to', 'error');
      const obj = chosen.landscape.objects.find((o) => o.id === targetObject);
      const r = await mutate(() =>
        client().links.create(from, {
          fromObjectId: fromObject || null,
          peerId: chosen.peer?.id ?? null,
          targetLandscapeId: chosen.landscape.id,
          targetObjectId: targetObject || null,
          ...(chosen.peer
            ? { targetLandscapeName: chosen.landscape.name, targetObjectName: obj?.name ?? '' }
            : {}),
          description,
          technology,
        }),
      );
      if (r) {
        toast(`Linked to ${obj?.name ?? chosen.landscape.name}`);
        onSaved?.(r.data);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={editing ? 'Edit link' : 'Link to another landscape'} onClose={onClose}>
      {locals === null ? (
        <Spinner />
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!fromLandscapeId && !editing && (
            <Field label="From landscape">
              <select
                className={inputClass}
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setFromObject(NONE);
                }}
              >
                {locals.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="From">
            <select
              className={inputClass}
              value={fromObject}
              onChange={(e) => setFromObject(e.target.value)}
              aria-label="From"
            >
              <option value={NONE}>The whole landscape ({source?.name ?? '…'})</option>
              {objectOptions(source).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.type})
                </option>
              ))}
            </select>
          </Field>
          {editing ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              To{' '}
              <b>
                {link.targetObjectName ? `${link.targetObjectName} in ` : ''}
                {link.targetLandscapeName}
              </b>
            </p>
          ) : (
            <>
              <Field label="To landscape">
                <select
                  className={inputClass}
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setTargetObject(NONE);
                  }}
                  aria-label="To landscape"
                >
                  {!targets.length && <option value="">No other landscape yet</option>}
                  {targets.some((t) => !t.peer) && (
                    <optgroup label="On this instance">
                      {targets
                        .filter((t) => !t.peer)
                        .map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.landscape.name}
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {[...new Set(remotes.map((t) => t.peer!.id))].map((pid) => {
                    const group = remotes.filter((t) => t.peer!.id === pid);
                    return (
                      <optgroup key={pid} label={`On ${group[0]!.peer!.name}`}>
                        {group.map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.landscape.name}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              </Field>
              {remoteNote && <p className="text-xs text-amber-600">{remoteNote}</p>}
              <Field label="To">
                <select
                  className={inputClass}
                  value={targetObject}
                  onChange={(e) => setTargetObject(e.target.value)}
                  aria-label="To"
                  disabled={!chosen}
                >
                  <option value={NONE}>The whole landscape</option>
                  {objectOptions(chosen?.landscape).map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.type})
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Field label="Description">
            <input
              className={inputClass}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Sends paid orders"
              aria-label="Description"
            />
          </Field>
          <Field label="Technology">
            <input
              className={inputClass}
              value={technology}
              onChange={(e) => setTechnology(e.target.value)}
              placeholder="e.g. REST, Kafka"
              aria-label="Technology"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={busy || (!editing && !chosen)}>
              {editing ? 'Save' : 'Create link'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
