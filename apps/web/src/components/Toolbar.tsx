import type { ReactNode } from 'react';
import { creatableTypes, type DiagramLevel, type ObjectType } from '@archlens/model';
import { colorFor, TYPE_LABELS, TypeIcon } from '../lib/c4';
import { DRAG_TYPE } from '../canvas/Canvas';
import type { ColorBy } from '../lib/overlay';
import { Menu, MenuItem, MenuLine } from './ui';

function ToolButton({
  children,
  title,
  onClick,
  disabled,
  testId,
}: {
  children: ReactNode;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium whitespace-nowrap text-slate-600 transition hover:bg-slate-100 disabled:opacity-30 dark:text-slate-300 dark:hover:bg-slate-800"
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

const tick = (on?: boolean) => (on ? '✓' : undefined);

/** Floating toolbar: what changes the diagram, and one menu for how you look at it. */
export function Toolbar(p: ToolbarProps) {
  const coloured = p.colorBy !== 'type';
  return (
    <div
      className="absolute inset-x-2 top-3 z-20 mx-auto flex w-fit items-center gap-0.5 rounded-xl border border-slate-200 bg-white/95 p-1 shadow-md dark:border-slate-700 dark:bg-slate-900/95"
      role="toolbar"
      aria-label="Diagram tools"
    >
      {p.readOnly ? (
        <span className="px-2 text-xs font-medium text-slate-500" data-testid="view-only">
          View only
        </span>
      ) : (
        <>
          <Menu label="＋ Add" title="Add to this diagram" testId="add-menu">
            {creatableTypes(p.level).map((t) => (
              <div
                key={t}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_TYPE, t);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
              >
                <MenuItem
                  icon={<TypeIcon type={t} color={colorFor(t)} />}
                  hint="or drag"
                  title={`Add ${TYPE_LABELS[t]} (drag or click)`}
                  onClick={() => p.onAdd(t)}
                  data-testid={`add-${t}`}
                >
                  {TYPE_LABELS[t]}
                </MenuItem>
              </div>
            ))}
            <MenuLine />
            <MenuItem icon="▣" hint="A" onClick={p.onAddExisting} data-testid="add-existing">
              From the model
            </MenuItem>
            {p.onAddFromGit && (
              <MenuItem icon="⎇" hint="G" onClick={p.onAddFromGit} data-testid="add-from-git">
                From Git repositories
              </MenuItem>
            )}
          </Menu>
          <ToolButton title="Auto-layout (L)" onClick={p.onLayout} testId="auto-layout">
            ⌗ Layout
          </ToolButton>
        </>
      )}
      <Menu
        align="center"
        testId="view-options"
        title={
          p.checksFound ? `What to show (checks found ${p.checksFound} to look at)` : 'What to show'
        }
        active={p.flowsOpen || p.zonesOpen || p.checksOpen || coloured}
        label={
          <>
            ◉ View
            {p.checksFound > 0 && <Count n={p.checksFound} />}
          </>
        }
      >
        <MenuItem
          icon="▶"
          hint={tick(p.flowsOpen) ?? 'F'}
          onClick={p.onToggleFlows}
          data-testid="flows-toggle"
        >
          Flows
        </MenuItem>
        {p.onToggleZones && (
          <MenuItem
            icon="▢"
            hint={tick(p.zonesOpen)}
            onClick={p.onToggleZones}
            data-testid="zones-toggle"
          >
            Zones
          </MenuItem>
        )}
        <MenuItem
          icon="✓"
          hint={p.checksFound ? <Count n={p.checksFound} /> : (tick(p.checksOpen) ?? 'C')}
          title="Architecture rules, and boxes out of date with their code"
          onClick={p.onToggleChecks}
          data-testid="checks-toggle"
        >
          Checks
        </MenuItem>
        <MenuLine />
        <label className="flex items-center gap-2 px-2.5 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300">
          <span className="flex w-5 shrink-0 justify-center">◑</span>
          <span className="flex-1">Colour by</span>
          <select
            className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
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
      </Menu>
      {!p.readOnly && (
        <>
          <Sep />
          <ToolButton title="Undo (Ctrl+Z)" onClick={p.onUndo} disabled={!p.canUndo} testId="undo">
            ↶
          </ToolButton>
          <ToolButton
            title="Redo (Ctrl+Shift+Z)"
            onClick={p.onRedo}
            disabled={!p.canRedo}
            testId="redo"
          >
            ↷
          </ToolButton>
        </>
      )}
    </div>
  );
}

const Count = ({ n }: { n: number }) => (
  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
    {n}
  </span>
);
