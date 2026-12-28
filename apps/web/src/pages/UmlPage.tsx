import { useEffect, useMemo, useRef, useState } from 'react';
import {
  childDiagramOf,
  componentDiagram,
  componentToPlantUml,
  deploymentDiagram,
  deploymentToPlantUml,
  diagramTitle,
  indexById,
  inferSequence,
  SEQUENCE_DEPTH_LABELS,
  SEQUENCE_DEPTHS,
  sequenceFromFlow,
  sequenceToMermaid,
  sequenceToPlantUml,
  sortEnvironments,
  systemsByRelevance,
  UML_KIND_HINTS,
  UML_KIND_LABELS,
  UML_KINDS,
  computeUseCaseDiagram,
  umlUseCaseToPlantUml,
  type LandscapeSnapshot,
  type SequenceDepth,
  type UmlKind,
} from '@archlens/model';
import {
  HeaderActions,
  HeaderBar,
  HeaderDivider,
  HeaderTitle,
  Logo,
  ThemeToggle,
  ViewTabs,
} from '../components/Header';
import { Button, Field, inputClass } from '../components/ui';
import { errorMessage, toast, useStore } from '../store';
import { diagramPathFor, navigate, umlPathFor } from '../lib/router';
import { downloadBlob, safeFileName } from '../lib/download';
import { palette } from '../uml/svg';
import { SequenceSvg } from '../uml/SequenceSvg';
import { UseCaseSvg } from '../uml/UseCaseSvg';
import { ComponentSvg } from '../uml/ComponentSvg';
import { DeploymentSvg } from '../uml/DeploymentSvg';
import { exportUmlImage } from '../uml/export';
import { bestKind, c4DiagramFor, isUmlKind, subjectFor, type UmlContext } from '../uml/context';

/** "Shared hosts only" in the deployment picker, and "every system" in the component picker. */
const NONE = 'all';

const INFERRED_DEPTH_LABELS: Record<SequenceDepth, string> = {
  system: 'Systems (SSD)',
  diagram: 'Apps',
  detail: 'Components',
};

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const v = localStorage.getItem(key);
  return (allowed as readonly string[]).includes(v ?? '') ? (v as T) : fallback;
}

/** A UML subject (flow, object, environment) as a context for choosing another kind's subject. */
export function contextOf(s: LandscapeSnapshot, subject: string | null): UmlContext {
  const ctx: UmlContext = { diagramId: useStore.getState().lastDiagramId };
  if (!subject) return ctx;
  if (s.flows.some((f) => f.id === subject)) {
    const f = s.flows.find((x) => x.id === subject)!;
    return { ...ctx, flowId: subject, diagramId: f.diagramId };
  }
  if (s.environments.some((e) => e.id === subject)) return { ...ctx, environmentId: subject };
  if (s.objects.some((o) => o.id === subject)) return { ...ctx, objectId: subject };
  return ctx;
}

function SubjectPicker({
  kind,
  subject,
  onChange,
}: {
  kind: UmlKind;
  subject: string | null;
  onChange: (id: string | null) => void;
}) {
  const s = useStore((st) => st.snapshot)!;
  const index = indexById(s.objects);
  const value = subject ?? NONE;
  const set = (v: string) => onChange(v === NONE ? null : v);
  const select = (label: string, children: React.ReactNode) => (
    <Field label={label}>
      <select
        className={inputClass}
        value={value}
        onChange={(e) => set(e.target.value)}
        data-testid="uml-subject"
      >
        {children}
      </select>
    </Field>
  );
  switch (kind) {
    case 'sequence': {
      const flows = s.flows.filter((f) => f.steps.length);
      const starts = [
        ...s.objects.filter((o) => o.type === 'actor'),
        ...systemsByRelevance(s).filter((o) => !o.external),
        ...s.objects.filter((o) => o.type === 'app'),
      ];
      return select(
        'Story',
        <>
          {flows.length > 0 && (
            <optgroup label="Flows">
              {flows.map((f) => {
                const d = s.diagrams.find((x) => x.id === f.diagramId);
                return (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {d && d.level !== 'context' ? ` (${diagramTitle(d, index)})` : ''}
                  </option>
                );
              })}
            </optgroup>
          )}
          <optgroup label="Inferred from connections, starting at">
            {starts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </optgroup>
        </>,
      );
    }
    case 'usecase':
      return select(
        'System',
        systemsByRelevance(s).map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
            {o.external ? ' (external)' : ''}
          </option>
        )),
      );
    case 'component':
      return select(
        'Inside',
        <>
          <option value={NONE}>The whole landscape (systems)</option>
          {systemsByRelevance(s)
            .filter((o) => !o.external)
            .map((sys) => [
              <option key={sys.id} value={sys.id}>
                {sys.name}
              </option>,
              ...s.objects
                .filter((a) => a.parentId === sys.id && a.type === 'app')
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {'   '}
                    {a.name}
                  </option>
                )),
            ])}
        </>,
      );
    case 'deployment':
      return select(
        'Environment',
        <>
          {sortEnvironments(s.environments).map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
          <option value={NONE}>Shared hosts only</option>
        </>,
      );
  }
}

export function UmlPage({
  landscapeId,
  kind: rawKind,
  subject: rawSubject,
}: {
  landscapeId: string;
  kind: string | null;
  subject: string | null;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const theme = useStore((s) => s.theme);
  const pal = palette(theme === 'dark');
  const [depth, setDepth] = useState<SequenceDepth>(() =>
    stored('archlens.uml.depth', SEQUENCE_DEPTHS, 'system'),
  );
  const [internal, setInternal] = useState(
    () => localStorage.getItem('archlens.uml.internal') === '1',
  );
  const [replies, setReplies] = useState(
    () => localStorage.getItem('archlens.uml.replies') !== '0',
  );
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);

  // Fill in a missing kind or subject from what the person was looking at.
  useEffect(() => {
    if (!isUmlKind(rawKind)) {
      const st = useStore.getState();
      const ctx: UmlContext = {
        diagramId: st.lastDiagramId,
        flowId: st.flowPlay?.flowId,
        objectId: st.selection?.kind === 'object' ? st.selection.id : null,
      };
      const k = isUmlKind(st.lastUmlKind) ? st.lastUmlKind : bestKind(snapshot, ctx);
      navigate(umlPathFor(landscapeId, k, subjectFor(snapshot, k, ctx)), { replace: true });
      return;
    }
    const valid =
      rawSubject === null ||
      snapshot.flows.some((f) => f.id === rawSubject) ||
      snapshot.objects.some((o) => o.id === rawSubject) ||
      snapshot.environments.some((e) => e.id === rawSubject);
    const needsSubject = rawKind !== 'component';
    if ((!rawSubject && needsSubject) || !valid) {
      const next = subjectFor(snapshot, rawKind, contextOf(snapshot, valid ? rawSubject : null));
      if (next !== rawSubject) navigate(umlPathFor(landscapeId, rawKind, next), { replace: true });
    }
  }, [rawKind, rawSubject, landscapeId, snapshot]);

  const kind: UmlKind = isUmlKind(rawKind) ? rawKind : 'usecase';
  const subject = rawSubject;

  // Keep the other tabs pointing at the same part of the model.
  useEffect(() => {
    const d = c4DiagramFor(snapshot, kind, subject);
    useStore.setState({ lastUmlKind: kind, ...(d ? { lastDiagramId: d } : {}) });
  }, [kind, subject, snapshot]);

  const isFlow = !!subject && snapshot.flows.some((f) => f.id === subject);
  const result = useMemo(() => {
    try {
      switch (kind) {
        case 'sequence': {
          if (!subject) return null;
          const d = isFlow
            ? sequenceFromFlow(snapshot, subject, { depth, includeInternal: internal })
            : inferSequence(snapshot, subject, { depth, includeInternal: internal, replies });
          return d && { kind, d, text: sequenceToPlantUml(d), mermaid: sequenceToMermaid(d) };
        }
        case 'usecase': {
          const d = subject ? computeUseCaseDiagram(snapshot, subject) : null;
          return d && { kind, d, text: umlUseCaseToPlantUml(d) };
        }
        case 'component': {
          const d = componentDiagram(snapshot, subject);
          return d && { kind, d, text: componentToPlantUml(d) };
        }
        case 'deployment': {
          const d = deploymentDiagram(snapshot, subject);
          return { kind, d, text: deploymentToPlantUml(d) };
        }
      }
    } catch (e) {
      toast(errorMessage(e), 'error');
      return null;
    }
  }, [kind, subject, isFlow, snapshot, depth, internal, replies]);

  const switchKind = (k: UmlKind) =>
    navigate(umlPathFor(landscapeId, k, subjectFor(snapshot, k, contextOf(snapshot, subject))));
  const setSubject = (id: string | null) => navigate(umlPathFor(landscapeId, kind, id));

  /** Open an object on the C4 diagram of its parent (where it sits among its siblings). */
  const openObject = (id: string) => {
    const o = snapshot.objects.find((x) => x.id === id);
    if (!o) return;
    const d =
      (o.parentId && childDiagramOf(o.parentId, snapshot.diagrams)) ||
      snapshot.diagrams.find((x) => x.level === 'context');
    if (!d) return;
    useStore.setState({ selection: { kind: 'object', id } });
    navigate(diagramPathFor(landscapeId, d.id));
  };

  const title = result?.d.title ?? UML_KIND_LABELS[kind];
  const fileBase = safeFileName(`${snapshot.landscape.name}-${title}`);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      downloadBlob(
        new Blob([text], { type: 'text/plain' }),
        `${fileBase}.${what === 'Mermaid' ? 'mmd' : 'puml'}`,
      );
    }
  };

  const fit = () => {
    const el = scroller.current;
    const svg = el?.querySelector('svg');
    if (!el || !svg) return;
    const w = Number(svg.getAttribute('width')) || 1;
    const h = Number(svg.getAttribute('height')) || 1;
    setZoom(Math.max(0.2, Math.min(1.5, (el.clientWidth - 48) / w, (el.clientHeight - 48) / h)));
  };

  const c4 = c4DiagramFor(snapshot, kind, subject);
  const depthLabels = isFlow ? SEQUENCE_DEPTH_LABELS : INFERRED_DEPTH_LABELS;

  return (
    <>
      <HeaderBar>
        <Logo inLandscape />
        <HeaderDivider />
        <ViewTabs active="uml" />
        <HeaderTitle>{snapshot.landscape.name}</HeaderTitle>
        <HeaderActions>
          <Button
            variant="ghost"
            onClick={() =>
              void exportUmlImage('svg', fileBase).catch((e) => toast(errorMessage(e), 'error'))
            }
          >
            SVG
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              void exportUmlImage('png', fileBase).catch((e) => toast(errorMessage(e), 'error'))
            }
          >
            PNG
          </Button>
          {result && (
            <Button
              variant="ghost"
              title="Copy as PlantUML"
              onClick={() => copy(result.text, 'PlantUML')}
              data-testid="copy-plantuml"
            >
              PlantUML
            </Button>
          )}
          {result && 'mermaid' in result && result.mermaid && (
            <Button
              variant="ghost"
              title="Copy as Mermaid"
              onClick={() => copy(result.mermaid!, 'Mermaid')}
            >
              Mermaid
            </Button>
          )}
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside
          className="shrink-0 space-y-4 overflow-y-auto border-b border-slate-200 bg-white p-3 md:w-72 md:border-b-0 md:border-r dark:border-slate-800 dark:bg-slate-900"
          aria-label="UML view"
        >
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Diagram
            </div>
            <div className="grid grid-cols-2 gap-1" role="tablist" aria-label="UML diagram kind">
              {UML_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={k === kind}
                  data-testid={`uml-kind-${k}`}
                  title={UML_KIND_HINTS[k]}
                  onClick={() => switchKind(k)}
                  className={`rounded-lg border px-2 py-1.5 text-left text-sm font-medium transition ${
                    k === kind
                      ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200'
                      : 'border-slate-200 text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {UML_KIND_LABELS[k]}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">{UML_KIND_HINTS[kind]}.</p>
          </div>
          <SubjectPicker kind={kind} subject={subject} onChange={setSubject} />
          {kind === 'sequence' && (
            <div className="space-y-2">
              <Field label="Level of detail">
                <div
                  className="flex rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-800"
                  role="radiogroup"
                >
                  {SEQUENCE_DEPTHS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      role="radio"
                      aria-checked={depth === d}
                      data-testid={`uml-depth-${d}`}
                      onClick={() => {
                        setDepth(d);
                        localStorage.setItem('archlens.uml.depth', d);
                      }}
                      className={`flex-1 rounded-md px-1.5 py-1 font-medium ${
                        depth === d ? 'bg-white shadow-sm dark:bg-slate-950' : 'text-slate-500'
                      }`}
                    >
                      {depthLabels[d]}
                    </button>
                  ))}
                </div>
              </Field>
              <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={internal}
                  onChange={(e) => {
                    setInternal(e.target.checked);
                    localStorage.setItem('archlens.uml.internal', e.target.checked ? '1' : '0');
                  }}
                />
                Show internal steps as self-calls
              </label>
              {!isFlow && (
                <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={replies}
                    onChange={(e) => {
                      setReplies(e.target.checked);
                      localStorage.setItem('archlens.uml.replies', e.target.checked ? '1' : '0');
                    }}
                  />
                  Show replies
                </label>
              )}
              <p className="text-xs text-slate-500">
                {isFlow
                  ? 'The steps of the flow, in order. Change the flow on its diagram and this follows.'
                  : 'No flow chosen: the order is inferred by following the connections, the way a request travels. Messaging (queues, events, email) does not wait for a reply.'}
              </p>
            </div>
          )}
          {result?.kind === 'sequence' && result.d.missingSteps > 0 && (
            <p className="text-xs text-amber-600">
              {result.d.missingSteps} step(s) point at a connection that no longer exists.
            </p>
          )}
          {result?.kind === 'deployment' && result.d.unplaced.length > 0 && (
            <div className="text-xs text-amber-700 dark:text-amber-400">
              <div className="font-semibold">Runs here but on no host:</div>
              {result.d.unplaced.map((u) => u.name).join(', ')}
            </div>
          )}
          {c4 && (
            <Button className="w-full" onClick={() => navigate(diagramPathFor(landscapeId, c4))}>
              Open the C4 diagram
            </Button>
          )}
          <p className="text-xs text-slate-400">
            Derived from the model: nothing to draw or keep up to date. Click a box to find it on
            its C4 diagram.
          </p>
        </aside>
        <main className="relative min-h-0 min-w-0 flex-1 bg-[var(--canvas-bg)]">
          <div className="absolute right-3 top-3 z-10 flex gap-1 rounded-lg border border-slate-200 bg-white/90 p-0.5 shadow-sm dark:border-slate-700 dark:bg-slate-900/90">
            <Button
              variant="ghost"
              aria-label="Zoom out"
              onClick={() => setZoom((z) => Math.max(0.2, z / 1.2))}
            >
              −
            </Button>
            <Button variant="ghost" aria-label="Actual size" onClick={() => setZoom(1)}>
              {Math.round(zoom * 100)}%
            </Button>
            <Button
              variant="ghost"
              aria-label="Zoom in"
              onClick={() => setZoom((z) => Math.min(3, z * 1.2))}
            >
              +
            </Button>
            <Button variant="ghost" onClick={fit}>
              Fit
            </Button>
          </div>
          <div ref={scroller} className="h-full w-full overflow-auto p-6" data-testid="uml-canvas">
            <div style={{ zoom }} className="inline-block rounded-lg shadow-sm">
              {!result ? (
                <div className="p-6 text-sm text-slate-500">
                  Nothing to show yet: add objects and connections on the C4 diagrams.
                </div>
              ) : result.kind === 'sequence' ? (
                <SequenceSvg diagram={result.d} pal={pal} onOpenObject={openObject} />
              ) : result.kind === 'usecase' ? (
                <UseCaseSvg
                  diagram={result.d}
                  pal={pal}
                  onOpenObject={openObject}
                  onOpenUseCase={(u) =>
                    u.flowId && navigate(umlPathFor(landscapeId, 'sequence', u.flowId))
                  }
                />
              ) : result.kind === 'component' ? (
                <ComponentSvg diagram={result.d} pal={pal} onOpenObject={openObject} />
              ) : (
                <DeploymentSvg diagram={result.d} pal={pal} onOpenObject={openObject} />
              )}
            </div>
          </div>
        </main>
      </div>
    </>
  );
}
