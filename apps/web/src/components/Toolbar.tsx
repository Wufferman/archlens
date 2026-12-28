import type { ReactNode } from 'react';
import { creatableTypes, type DiagramLevel, type ObjectType } from '@archlens/model';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { DRAG_TYPE } from '../canvas/Canvas';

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
      className={`flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm font-medium transition ${active ? 'bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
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
      className="absolute top-3 left-1/2 z-10 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center overflow-x-auto gap-0.5 rounded-xl border border-slate-200 bg-white/95 p-1 shadow-md backdrop-blur dark:border-slate-700 dark:bg-slate-900/95"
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
