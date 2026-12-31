import type { ReactNode } from 'react';
import { creatableTypes, type DiagramLevel, type ObjectType } from '@archlens/model';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { DRAG_TYPE } from '../canvas/Canvas';
import type { ColorBy } from '../lib/overlay';

function ToolButton({
  children,
  title,
  onClick,
  active,
  testId,
}: {
  children: ReactNode;
  title: string;
  onClick: () => void;
  active?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      data-testid={testId}
      onClick={onClick}
      className={`flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium whitespace-nowrap transition ${active ? 'bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
    >
      {children}
    </button>
  );
}

const Sep = () => <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />;

export interface ToolbarProps {
  level: DiagramLevel;
  onAdd: (type: ObjectType) => void;
  onAddExisting: () => void;
  /** Add systems or apps from a Git host's repositories (absent: no host, or not on this diagram). */
  onAddFromGit?: () => void;
  onLayout: () => void;
  onExport: (format: 'svg' | 'png') => void;
  onToggleFlows: () => void;
  flowsOpen: boolean;
  /** The zones panel (system landscape only). */
  onToggleZones?: () => void;
  zonesOpen?: boolean;
  /** The checks panel: out-of-date boxes and architecture rules. */
  onToggleChecks: () => void;
  checksOpen: boolean;
  /** How many things the checks found. */
  checksFound: number;
  colorBy: ColorBy;
  onColorBy: (by: ColorBy) => void;
  /** Leave out what there is nothing to show for (uptime without a monitor). */
  colorOptions: { id: ColorBy; label: string }[];
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** View only (the person's role cannot edit): no add, layout, undo or redo. */
  readOnly?: boolean;
}

/** Floating toolbar: drag a type onto the canvas (or click to add it in the middle). */
export function Toolbar(p: ToolbarProps) {
  return (
    <div
      className="absolute inset-x-2 top-3 z-10 mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center overflow-x-auto gap-0.5 rounded-xl border border-slate-200 bg-white/95 p-1 shadow-md backdrop-blur dark:border-slate-700 dark:bg-slate-900/95"
      role="toolbar"
      aria-label="Diagram tools"
    >
      {p.readOnly && (
        <span className="px-2 text-xs font-medium text-slate-500" data-testid="view-only">
          View only
        </span>
      )}
      {!p.readOnly &&
        creatableTypes(p.level).map((t) => (
          <div
            key={t}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, t);
              e.dataTransfer.effectAllowed = 'copy';
            }}
          >
            <ToolButton
              title={`Add ${TYPE_LABELS[t]} (drag or click)`}
              onClick={() => p.onAdd(t)}
              testId={`add-${t}`}
            >
              <TypeIcon type={t} color={colorFor(t)} />
              <span className="hidden lg:inline">{TYPE_LABELS[t]}</span>
            </ToolButton>
          </div>
        ))}
      <Sep />
      {!p.readOnly && (
        <>
          <ToolButton
            title="Add existing object (A)"
            onClick={p.onAddExisting}
            testId="add-existing"
          >
            ＋ <span className="hidden xl:inline">Existing</span>
          </ToolButton>
          {p.onAddFromGit && (
            <ToolButton
              title="Add from Git: pick repositories (G)"
              onClick={p.onAddFromGit}
              testId="add-from-git"
            >
              ⎇ <span className="hidden xl:inline">From Git</span>
            </ToolButton>
          )}
          <ToolButton title="Auto-layout (L)" onClick={p.onLayout} testId="auto-layout">
            ⌗ <span className="hidden xl:inline">Layout</span>
          </ToolButton>
        </>
      )}
      <ToolButton
        title="Flows (F)"
        onClick={p.onToggleFlows}
        active={p.flowsOpen}
        testId="flows-toggle"
      >
        ▶ <span className="hidden xl:inline">Flows</span>
      </ToolButton>
      {p.onToggleZones && (
        <ToolButton
          title="Zones"
          onClick={p.onToggleZones}
          active={p.zonesOpen}
          testId="zones-toggle"
        >
          ▢ <span className="hidden xl:inline">Zones</span>
        </ToolButton>
      )}
      <ToolButton
        title={
          p.checksFound
            ? `Checks: ${p.checksFound} to look at (C)`
            : 'Checks: architecture rules, and boxes out of date with their code (C)'
        }
        onClick={p.onToggleChecks}
        active={p.checksOpen}
        testId="checks-toggle"
      >
        ✓ <span className="hidden xl:inline">Checks</span>
        {p.checksFound > 0 && (
          <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
            {p.checksFound}
          </span>
        )}
      </ToolButton>
      <label
        className={`relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm font-medium whitespace-nowrap focus-within:ring-2 focus-within:ring-brand-300 ${p.colorBy !== 'type' ? 'bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
        title="Colour the boxes by…"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" />
        </svg>
        <span className="hidden xl:inline">
          {p.colorBy === 'type' ? 'Colour' : p.colorOptions.find((c) => c.id === p.colorBy)?.label}
        </span>
        <select
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 dark:bg-slate-900"
          aria-label="Colour the boxes by"
          data-testid="color-by"
          value={p.colorBy}
          onChange={(e) => p.onColorBy(e.target.value as ColorBy)}
        >
          {p.colorOptions.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {!p.readOnly && (
        <>
          <Sep />
          <ToolButton title="Undo (Ctrl+Z)" onClick={p.onUndo} testId="undo">
            <span className={p.canUndo ? '' : 'opacity-30'}>↶</span>
          </ToolButton>
          <ToolButton title="Redo (Ctrl+Shift+Z)" onClick={p.onRedo} testId="redo">
            <span className={p.canRedo ? '' : 'opacity-30'}>↷</span>
          </ToolButton>
        </>
      )}
      <Sep />
      <ToolButton title="Export SVG" onClick={() => p.onExport('svg')} testId="export-svg">
        SVG
      </ToolButton>
      <ToolButton title="Export PNG" onClick={() => p.onExport('png')} testId="export-png">
        PNG
      </ToolButton>
    </div>
  );
}
