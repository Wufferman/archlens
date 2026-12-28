import { useEffect, useRef, useState, type ReactNode } from 'react';
import { UptimeSection } from './Uptime';
import { saveZone } from '../actions';
import {
  childDiagramOf,
  computeDiagramView,
  diagramsContaining,
  diagramTitle,
  indexById,
  CONNECTION_DIRECTIONS,
  type Connection,
  type Diagram,
  type ModelObject,
} from '@archlens/model';
import { useStore } from '../store';
import {
  deleteConnectionFromModel,
  deleteObjectFromModel,
  removeFromDiagram,
  setConnectionBend,
  setConnectionHidden,
  updateConnection,
  updateObject,
} from '../actions';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { Button, Field, inputClass } from './ui';
import { LandscapeLinks } from './LandscapeLinks';
import { CodeSection } from './CodePanel';
import { connectObjects, connectProblem } from '../lib/connect';

interface Props {
  diagram: Diagram;
  readOnly: boolean;
  onOpenDiagram: (diagramId: string) => void;
}

/** Text field that saves on blur/Enter (one undo step per edit, not per keystroke). */
function CommitInput({
  value,
  onCommit,
  multiline,
  placeholder,
  label,
  autoFocus,
}: {
  value: string;
  onCommit: (v: string) => void;
  multiline?: boolean;
  placeholder?: string;
  label: string;
  autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  // Follow changes made elsewhere (another person, undo), but never while this field is being
  // typed in: a collaborator's edit must not wipe what you are typing.
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);
  const commit = () => {
    setFocused(false);
    if (draft !== value) onCommit(draft);
  };
  const props = {
    ref,
    'aria-label': label,
    className: inputClass,
    value: draft,
    placeholder,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onFocus: () => setFocused(true),
    onBlur: commit,
  };
  return multiline ? (
    <textarea {...props} rows={4} className={`${inputClass} resize-y`} />
  ) : (
    <input
      {...props}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setDraft(value);
      }}
    />
  );
}

const splitList = (v: string) => [
  ...new Set(
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        {title}
      </div>
      {children}
    </div>
  );
}

function ObjectPanel({
  object,
  diagram,
  readOnly,
  onOpenDiagram,
}: Props & { object: ModelObject }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const index = indexById(snapshot.objects);
  const parent = object.parentId ? index.get(object.parentId) : null;
  const child = childDiagramOf(object.id, snapshot.diagrams);
  const onDiagrams = diagramsContaining(object.id, snapshot);
  const placement = snapshot.diagramObjects.find(
    (p) => p.diagramId === diagram.id && p.objectId === object.id,
  );
  const connections = snapshot.connections.filter(
    (c) => c.originId === object.id || c.targetId === object.id,
  );
  const color = colorFor(object.type, object.external);
  const ro = readOnly;

  return (
    <div className="space-y-3" data-testid="object-panel">
      <div className="flex items-center gap-2">
        <span
          className="flex h-7 w-7 items-center justify-center rounded-lg"
          style={{ background: `${color}1a` }}
        >
          <TypeIcon type={object.type} color={color} />
        </span>
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color }}>
            {TYPE_LABELS[object.type]}
            {parent && (
              <span className="font-normal normal-case text-slate-400"> in {parent.name}</span>
            )}
          </div>
          {ro && <div className="truncate font-semibold">{object.name}</div>}
        </div>
      </div>
      {!ro ? (
        <>
          <Field label="Name">
            <CommitInput
              label="Name"
              value={object.name}
              onCommit={(name) => name.trim() && updateObject(object.id, { name: name.trim() })}
            />
          </Field>
          <Field label="Description">
            <CommitInput
              label="Description"
              multiline
              value={object.description}
              onCommit={(description) => updateObject(object.id, { description })}
              placeholder="What does it do?"
            />
          </Field>
          <Field label="Technologies (comma separated)">
            <CommitInput
              label="Technologies"
              value={object.technologies.join(', ')}
              onCommit={(v) => updateObject(object.id, { technologies: splitList(v) })}
              placeholder="e.g. React, PostgreSQL"
            />
          </Field>
          <Field label="Tags (comma separated)">
            <CommitInput
              label="Tags"
              value={object.tags.join(', ')}
              onCommit={(v) => updateObject(object.id, { tags: splitList(v) })}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={object.external}
              onChange={(e) => updateObject(object.id, { external: e.target.checked })}
            />
            External (owned by someone else)
          </label>
        </>
      ) : (
        <>
          {object.description && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{object.description}</p>
          )}
          {object.technologies.length > 0 && (
            <p className="text-xs text-slate-500">{object.technologies.join(' · ')}</p>
          )}
        </>
      )}
      <UptimeSection objectId={object.id} />
      {(object.type === 'system' || object.type === 'actor') && (
        <ZoneChips objectId={object.id} readOnly={ro} />
      )}
      {object.links.length > 0 && (
        <Section title="Links">
          {object.links.map((l) => (
            <a
              key={l.url}
              href={l.url}
              target="_blank"
              rel="noreferrer"
              className="block truncate text-sm text-brand-600 hover:underline"
            >
              {l.label || l.url}
            </a>
          ))}
        </Section>
      )}
      {object.type !== 'actor' && <CodeSection object={object} readOnly={ro} />}
      {child && (
        <Button className="w-full" onClick={() => onOpenDiagram(child.id)}>
          Zoom into {object.name} →
        </Button>
      )}
      <Section
        title={`Appears on ${onDiagrams.length} diagram${onDiagrams.length === 1 ? '' : 's'}`}
      >
        <ul className="space-y-1" data-testid="appears-on">
          {onDiagrams.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                className={`text-left text-sm hover:underline ${d.id === diagram.id ? 'font-semibold text-slate-900 dark:text-white' : 'text-brand-600'}`}
                onClick={() => onOpenDiagram(d.id)}
              >
                {diagramTitle(d, index)}{' '}
                <span className="text-xs font-normal text-slate-400">({d.level})</span>
              </button>
            </li>
          ))}
          {!onDiagrams.length && (
            <li className="text-sm text-slate-400">Not on any diagram yet.</li>
          )}
        </ul>
      </Section>
      <LandscapeLinks object={object} readOnly={ro} />
      {!ro && <ConnectTo object={object} diagram={diagram} />}
      {connections.length > 0 && (
        <Section title={`Connections (${connections.length})`}>
          <ul className="space-y-1 text-sm">
            {connections.map((c) => {
              const out = c.originId === object.id;
              const other = index.get(out ? c.targetId : c.originId);
              return (
                <li key={c.id} className="truncate text-slate-600 dark:text-slate-300">
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() =>
                      useStore.setState({ selection: { kind: 'connection', id: c.id } })
                    }
                  >
                    {out ? '→' : '←'} {other?.name}{' '}
                    <span className="text-slate-400">{c.description}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {!ro && (
        <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
          {placement && (
            <Button onClick={() => removeFromDiagram([placement])} title="Delete key">
              Remove from this diagram
            </Button>
          )}
          <Button
            variant="danger"
            onClick={() => {
              if (
                window.confirm(
                  `Delete "${object.name}" from the model? It disappears from every diagram, together with its children and connections.`,
                )
              ) {
                void deleteObjectFromModel(object.id);
              }
            }}
            title="Shift+Delete"
          >
            Delete from model…
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Connect without dragging (keyboards, small screens): pick another box on this diagram. Boxes
 * the model does not allow (this box's own parent or children) are left out.
 */
function ConnectTo({ object, diagram }: { object: ModelObject; diagram: Diagram }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const view = computeDiagramView(snapshot, diagram.id);
  const others = (view?.nodes ?? [])
    .map((n) => n.object)
    .filter((o) => !connectProblem(snapshot, object.id, o.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!others.length) return null;
  return (
    <Field label="Connect to">
      <select
        className={inputClass}
        aria-label={`Connect ${object.name} to`}
        value=""
        onChange={(e) => {
          if (e.target.value) void connectObjects(object.id, e.target.value, diagram.id);
        }}
      >
        <option value="">{object.name} uses…</option>
        {others.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name} ({TYPE_LABELS[o.type]})
          </option>
        ))}
      </select>
    </Field>
  );
}

function ConnectionPanel({ connection, diagram, readOnly }: Props & { connection: Connection }) {
  const snapshot = useStore((s) => s.snapshot)!;
  // Just drawn: put the cursor in the description, once.
  const focus = useStore((s) => s.focusConnectionId === connection.id);
  useEffect(() => {
    if (focus) useStore.setState({ focusConnectionId: null });
  }, [focus]);
  const index = indexById(snapshot.objects);
  const origin = index.get(connection.originId);
  const target = index.get(connection.targetId);
  const layout = snapshot.diagramConnections.find(
    (d) => d.diagramId === diagram.id && d.connectionId === connection.id,
  );
  const bent = !!(layout?.bendX || layout?.bendY);
  return (
    <div className="space-y-3" data-testid="connection-panel">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Connection
      </div>
      <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
        {origin?.name} → {target?.name}
      </div>
      {readOnly ? (
        <p className="text-sm text-slate-600">
          {connection.description} {connection.technology && `[${connection.technology}]`}
        </p>
      ) : (
        <>
          <Field label="Description">
            <CommitInput
              label="Connection description"
              autoFocus={focus}
              value={connection.description}
              onCommit={(description) => updateConnection(connection.id, { description })}
              placeholder="What for? e.g. Reads orders"
            />
          </Field>
          <Field label="Technology">
            <CommitInput
              label="Connection technology"
              value={connection.technology}
              onCommit={(technology) => updateConnection(connection.id, { technology })}
              placeholder="e.g. SQL/TCP"
            />
          </Field>
          <Field label="Direction">
            <select
              className={inputClass}
              value={connection.direction}
              onChange={(e) =>
                updateConnection(connection.id, {
                  direction: e.target.value as Connection['direction'],
                })
              }
            >
              {CONNECTION_DIRECTIONS.map((d) => (
                <option key={d} value={d}>
                  {d === 'outgoing'
                    ? 'One way →'
                    : d === 'bidirectional'
                      ? 'Both ways ↔'
                      : 'No arrow —'}
                </option>
              ))}
            </select>
          </Field>
          <Button
            className="w-full"
            onClick={() =>
              updateConnection(connection.id, {
                originId: connection.targetId,
                targetId: connection.originId,
              })
            }
          >
            ⇄ Reverse direction
          </Button>
          {bent && (
            <Button
              className="w-full"
              onClick={() => setConnectionBend(diagram.id, connection.id, 0, 0)}
              title="Undo the line's shape on this diagram (double-click its label does the same)"
            >
              Straighten line
            </Button>
          )}
          <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <Button
              onClick={() => setConnectionHidden(diagram.id, connection.id, true)}
              title="Delete key"
            >
              Hide on this diagram
            </Button>
            <Button
              variant="danger"
              onClick={() =>
                window.confirm('Delete this connection from the model (all diagrams)?') &&
                deleteConnectionFromModel(connection.id)
              }
            >
              Delete from model…
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function LiftedPanel({ connectionIds }: { connectionIds: string[] }) {
  const snapshot = useStore((s) => s.snapshot)!;
  const index = indexById(snapshot.objects);
  const conns = snapshot.connections.filter((c) => connectionIds.includes(c.id));
  return (
    <div className="space-y-3" data-testid="lifted-panel">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Implied connection
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Drawn automatically (dashed) because objects inside these boxes are connected. Edit the
        underlying connections on the diagrams where they appear.
      </p>
      <ul className="space-y-2">
        {conns.map((c) => (
          <li
            key={c.id}
            className="rounded-lg border border-slate-200 p-2 text-sm dark:border-slate-700"
          >
            <div className="font-medium">
              {index.get(c.originId)?.name} → {index.get(c.targetId)?.name}
            </div>
            <div className="text-slate-500">
              {c.description}{' '}
              {c.technology && <span className="text-slate-400">[{c.technology}]</span>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SidePanel(props: Props) {
  const selection = useStore((s) => s.selection);
  const snapshot = useStore((s) => s.snapshot);
  if (!selection || !snapshot) return null;
  let content: ReactNode = null;
  if (selection.kind === 'object') {
    const o = snapshot.objects.find((x) => x.id === selection.id);
    if (o) content = <ObjectPanel {...props} object={o} />;
  } else if (selection.kind === 'connection') {
    const c = snapshot.connections.find((x) => x.id === selection.id);
    if (c) content = <ConnectionPanel {...props} connection={c} />;
  } else {
    content = <LiftedPanel connectionIds={selection.connectionIds} />;
  }
  if (!content) return null;
  return (
    <aside
      className="absolute inset-x-2 bottom-2 z-20 max-h-[60%] animate-[slidein_180ms_ease-out] sm:inset-x-auto sm:top-16 sm:right-3 sm:bottom-3 sm:max-h-none sm:w-80 overflow-y-auto rounded-xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur dark:border-slate-800 dark:bg-slate-900/95"
      aria-label="Properties"
    >
      <button
        type="button"
        aria-label="Close panel"
        className="absolute top-2 right-2 rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        onClick={() => useStore.setState({ selection: null })}
      >
        ✕
      </button>
      {content}
    </aside>
  );
}

/** The zones a system is in: click one to take it in or out (zones are made in the Zones panel). */
function ZoneChips({ objectId, readOnly }: { objectId: string; readOnly: boolean }) {
  const zones = useStore((s) => s.snapshot?.zones ?? []);
  if (!zones.length) return null;
  const sorted = [...zones].sort((a, b) => a.name.localeCompare(b.name));
  const shown = readOnly ? sorted.filter((z) => z.objectIds.includes(objectId)) : sorted;
  if (!shown.length) return null;
  return (
    <div className="space-y-1.5" data-testid="object-zones">
      <div className="text-xs font-medium text-slate-500">Zones</div>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((z) => {
          const inZone = z.objectIds.includes(objectId);
          return (
            <button
              key={z.id}
              type="button"
              disabled={readOnly}
              aria-pressed={inZone}
              title={
                readOnly ? z.name : inZone ? `Take it out of ${z.name}` : `Put it in ${z.name}`
              }
              className="rounded-full border px-2 py-0.5 text-xs font-medium transition disabled:cursor-default"
              style={
                inZone
                  ? { borderColor: z.color, background: `${z.color}22`, color: z.color }
                  : { borderColor: `${z.color}55`, color: 'var(--muted, #94a3b8)' }
              }
              onClick={() =>
                void saveZone(z.id, {
                  objectIds: inZone
                    ? z.objectIds.filter((id) => id !== objectId)
                    : [...z.objectIds, objectId],
                })
              }
            >
              {inZone ? '✓ ' : '+ '}
              {z.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
