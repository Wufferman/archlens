import { useEffect, useMemo, useState } from 'react';
import { edgeForConnection, indexById, type DiagramView, type Flow } from '@archlens/model';
import { useStore } from '../store';
import { navigate, umlPathFor } from '../lib/router';
import { createFlow, deleteFlow, saveFlow } from '../actions';
import { Button, inputClass, Kbd } from './ui';

/** Flows: ordered steps over connections, played back on the canvas. */
export function FlowPanel({
  view,
  readOnly,
  onClose,
}: {
  view: DiagramView;
  readOnly: boolean;
  onClose: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const flowPlay = useStore((s) => s.flowPlay);
  const flows = snapshot.flows.filter((f) => f.diagramId === view.diagram.id);
  const [editing, setEditing] = useState<string | null>(null);
  const index = indexById(snapshot.objects);
  const active = flows.find((f) => f.id === flowPlay?.flowId);

  const connectionLabel = (id: string) => {
    const c = snapshot.connections.find((x) => x.id === id);
    if (!c) return 'missing connection';
    return `${index.get(c.originId)?.name} → ${index.get(c.targetId)?.name}${c.description ? `: ${c.description}` : ''}`;
  };
  // Connections that can be shown on this diagram (directly or lifted)
  const usable = useMemo(() => view.edges.flatMap((e) => e.connectionIds), [view]);

  const play = (f: Flow) =>
    useStore.setState({ flowPlay: { flowId: f.id, step: 0 }, selection: null });
  const step = (d: number) => {
    if (!active || !flowPlay) return;
    const next = Math.max(0, Math.min(active.steps.length - 1, flowPlay.step + d));
    useStore.setState({ flowPlay: { ...flowPlay, step: next } });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!active || (e.target as HTMLElement).closest('input,textarea,select')) return;
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'Escape') useStore.setState({ flowPlay: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <aside
      className="absolute inset-x-2 top-[38%] bottom-2 z-20 flex sm:inset-x-auto sm:top-16 sm:left-3 sm:bottom-3 sm:w-80 animate-[slidein_180ms_ease-out] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white/95 shadow-lg backdrop-blur dark:border-slate-800 dark:bg-slate-900/95"
      aria-label="Flows"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">Flows</h2>
        <button
          type="button"
          aria-label="Close flows"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          onClick={() => {
            useStore.setState({ flowPlay: null });
            onClose();
          }}
        >
          ✕
        </button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {active && flowPlay && (
          <div
            className="rounded-lg border border-brand-200 bg-brand-50 p-3 dark:border-brand-900 dark:bg-brand-950"
            data-testid="flow-player"
          >
            <div className="text-xs font-semibold uppercase tracking-wide text-brand-600">
              Playing · step {flowPlay.step + 1} of {active.steps.length}
            </div>
            <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
              {active.name}
            </div>
            <p
              className="mt-2 min-h-10 text-sm text-slate-700 dark:text-slate-200"
              data-testid="flow-step-text"
            >
              {active.steps[flowPlay.step]?.description ||
                connectionLabel(active.steps[flowPlay.step]?.connectionId ?? '')}
            </p>
            {active.steps[flowPlay.step] &&
              !edgeForConnection(view, active.steps[flowPlay.step]!.connectionId) && (
                <p className="text-xs text-amber-600">
                  This step happens inside an object on this diagram.
                </p>
              )}
            <div className="mt-3 flex items-center gap-2">
              <Button
                onClick={() => step(-1)}
                disabled={flowPlay.step === 0}
                aria-label="Previous step"
              >
                ← Back
              </Button>
              <Button
                variant="primary"
                onClick={() => step(1)}
                disabled={flowPlay.step >= active.steps.length - 1}
                aria-label="Next step"
              >
                Next →
              </Button>
              <Button variant="ghost" onClick={() => useStore.setState({ flowPlay: null })}>
                Stop
              </Button>
            </div>
            <div className="mt-2 text-[11px] text-slate-500">
              <Kbd>←</Kbd> <Kbd>→</Kbd> to step, <Kbd>Esc</Kbd> to stop
            </div>
          </div>
        )}
        {flows.map((f) => (
          <div key={f.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            {editing === f.id ? (
              <FlowEditor
                flow={f}
                usable={usable}
                label={connectionLabel}
                onDone={() => setEditing(null)}
              />
            ) : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">{f.name}</div>
                    <div className="text-xs text-slate-500">{f.steps.length} steps</div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      variant="ghost"
                      title="Open as a UML sequence diagram"
                      disabled={!f.steps.length}
                      onClick={() => navigate(umlPathFor(snapshot.landscape.id, 'sequence', f.id))}
                      data-testid="flow-sequence"
                    >
                      Sequence
                    </Button>
                    <Button
                      variant="primary"
                      onClick={() => play(f)}
                      disabled={!f.steps.length}
                      aria-label={`Play ${f.name}`}
                    >
                      ▶ Play
                    </Button>
                  </div>
                </div>
                {f.description && <p className="mt-1 text-xs text-slate-500">{f.description}</p>}
                <ol className="mt-2 space-y-1 text-xs text-slate-600 dark:text-slate-300">
                  {f.steps.map((s, i) => (
                    <li
                      key={s.id}
                      className={`flex gap-1.5 rounded px-1 ${flowPlay?.flowId === f.id && flowPlay.step === i ? 'bg-brand-100 dark:bg-brand-900' : ''}`}
                    >
                      <span className="font-semibold text-slate-400">{i + 1}.</span>
                      <button
                        type="button"
                        className="text-left hover:underline"
                        onClick={() => useStore.setState({ flowPlay: { flowId: f.id, step: i } })}
                      >
                        {s.description || connectionLabel(s.connectionId)}
                      </button>
                    </li>
                  ))}
                </ol>
                {!readOnly && (
                  <div className="mt-2 flex gap-2">
                    <Button variant="ghost" onClick={() => setEditing(f.id)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      className="text-red-600"
                      onClick={() => window.confirm(`Delete flow "${f.name}"?`) && deleteFlow(f.id)}
                    >
                      Delete
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        ))}
        {!flows.length && (
          <p className="px-1 py-4 text-sm text-slate-400">
            No flows on this diagram yet. A flow walks through connections step by step, e.g.
            "Customer places an order".
          </p>
        )}
      </div>
      {!readOnly && (
        <div className="border-t border-slate-100 p-3 dark:border-slate-800">
          <Button
            className="w-full"
            onClick={async () => {
              const f = await createFlow(view.diagram.id, `Flow ${flows.length + 1}`);
              if (f) setEditing(f.id);
            }}
          >
            + New flow
          </Button>
        </div>
      )}
    </aside>
  );
}

function FlowEditor({
  flow,
  usable,
  label,
  onDone,
}: {
  flow: Flow;
  usable: string[];
  label: (id: string) => string;
  onDone: () => void;
}) {
  const [name, setName] = useState(flow.name);
  const [steps, setSteps] = useState(flow.steps.map((s) => ({ ...s })));
  const [pick, setPick] = useState('');
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setSteps(next);
  };
  return (
    <div className="space-y-2" data-testid="flow-editor">
      <input
        className={inputClass}
        aria-label="Flow name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.id} className="rounded-md border border-slate-200 p-2 dark:border-slate-700">
            <div className="flex items-center gap-1 text-[11px] text-slate-500">
              <span className="font-semibold">{i + 1}.</span>
              <span className="flex-1 truncate">{label(s.connectionId)}</span>
              <button type="button" aria-label="Move up" onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" aria-label="Move down" onClick={() => move(i, 1)}>
                ↓
              </button>
              <button
                type="button"
                aria-label="Remove step"
                className="text-red-500"
                onClick={() => setSteps(steps.filter((_, k) => k !== i))}
              >
                ✕
              </button>
            </div>
            <input
              className={`${inputClass} mt-1 !py-1 text-xs`}
              aria-label={`Step ${i + 1} description`}
              placeholder="What happens in this step?"
              value={s.description}
              onChange={(e) =>
                setSteps(steps.map((x, k) => (k === i ? { ...x, description: e.target.value } : x)))
              }
            />
          </li>
        ))}
      </ol>
      <select
        className={inputClass}
        aria-label="Add step"
        value={pick}
        onChange={(e) => {
          const id = e.target.value;
          if (id)
            setSteps([...steps, { id: crypto.randomUUID(), connectionId: id, description: '' }]);
          setPick('');
        }}
      >
        <option value="">+ Add step (choose a connection)…</option>
        {usable.map((id) => (
          <option key={id} value={id}>
            {label(id)}
          </option>
        ))}
      </select>
      <div className="flex gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            await saveFlow(flow.id, {
              name: name.trim() || flow.name,
              steps: steps.map((s) => ({
                connectionId: s.connectionId,
                description: s.description,
              })),
            });
            onDone();
          }}
        >
          Save
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
