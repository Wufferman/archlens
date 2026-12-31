import { SupportLink, supportEnabled } from './Support';
import { branding } from '../lib/branding';
import { Kbd, Modal } from './ui';

const SHORTCUTS: [string[], string][] = [
  [['?'], 'Show this help'],
  [['Double-click'], 'Rename an object'],
  [['Z'], 'Zoom into the selected box (its diagram, or a component’s code)'],
  [['Backspace'], 'Go up one level (zoom out)'],
  [['Delete'], 'Remove selection from this diagram (stays in the model)'],
  [['Shift', 'Delete'], 'Delete selection from the model (everywhere)'],
  [['Ctrl/⌘', 'Z'], 'Undo'],
  [['Ctrl/⌘', 'Shift', 'Z'], 'Redo'],
  [['A'], 'Add an existing object'],
  [['G'], 'Add systems or apps from Git repositories'],
  [['L'], 'Auto-layout the diagram'],
  [['F'], 'Toggle the flows panel'],
  [['C'], 'Toggle the checks panel (rules, and boxes out of date with their code)'],
  [['←', '→'], 'Step through a playing flow'],
  [['Esc'], 'Clear selection / stop flow'],
  [['Shift', 'drag'], 'Select several objects'],
];

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <ul className="space-y-2">
        {SHORTCUTS.map(([keys, label]) => (
          <li key={label} className="flex items-center justify-between gap-4 text-sm">
            <span className="text-slate-600 dark:text-slate-300">{label}</span>
            <span className="flex shrink-0 gap-1">
              {keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-slate-400">
        Tip: drag from a dot on the edge of a box to another box to connect them (on a touch screen,
        tap the box first). Drop on empty space to connect to a new box, or use “Connect to” in the
        side panel. Drag a line by its label to move it; double-click the label to straighten it.
      </p>
      {supportEnabled() && (
        <p className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-400 dark:border-slate-800">
          Finding {branding().name} useful? <SupportLink />
        </p>
      )}
    </Modal>
  );
}
