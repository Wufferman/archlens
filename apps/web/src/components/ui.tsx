import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useCan } from '../store';

type Variant = 'default' | 'primary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  default:
    'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
  primary: 'border border-brand-600 bg-brand-600 text-white hover:bg-brand-500',
  danger:
    'border border-red-200 bg-white text-red-600 hover:bg-red-50 dark:border-red-900 dark:bg-slate-900 dark:hover:bg-red-950',
  ghost:
    'border border-transparent text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
};

export function Button({
  variant = 'default',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

/** True inside an opened menu: a menu in a menu then lists its items directly. */
export const InMenu = createContext(false);

/** A button that opens a small menu. A click on one of its buttons closes it; other fields keep it open. */
export function Menu({
  label,
  title,
  testId,
  active,
  align = 'left',
  children,
}: {
  label: ReactNode;
  title: string;
  testId?: string;
  active?: boolean;
  align?: 'left' | 'center' | 'right';
  children: ReactNode;
}) {
  const nested = useContext(InMenu);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    // Not a backdrop: something dragged out of the menu must reach what is behind it.
    const onDown = (e: PointerEvent) =>
      !root.current?.contains(e.target as globalThis.Node) && setOpen(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [open]);
  if (nested) return <>{children}</>;
  const side = { left: 'left-0', center: 'left-1/2 -translate-x-1/2', right: 'right-0' }[align];
  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-expanded={open}
        data-testid={testId}
        className={`flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm font-medium whitespace-nowrap transition ${
          active || open
            ? 'bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200'
            : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
        }`}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={title}
          className={`absolute top-10 z-50 flex w-60 max-w-[calc(100vw-2rem)] flex-col gap-0.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900 ${side}`}
          onClick={(e) => (e.target as HTMLElement).closest('button') && setOpen(false)}
          onDragEnd={() => setOpen(false)}
        >
          <InMenu value={true}>{children}</InMenu>
        </div>
      )}
    </div>
  );
}

/** One choice in a menu, with its keyboard shortcut (or a tick) on the right. */
export function MenuItem({
  icon,
  hint,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: ReactNode; hint?: ReactNode }) {
  return (
    <Button variant="ghost" {...props} className="w-full !justify-start text-left">
      {icon && <span className="flex w-5 shrink-0 justify-center">{icon}</span>}
      <span className="min-w-0 flex-1">{children}</span>
      {hint && <span className="text-xs text-slate-400">{hint}</span>}
    </Button>
  );
}

/** A thin line between groups of choices. */
export const MenuLine = () => <div className="my-1 h-px bg-slate-100 dark:bg-slate-800" />;

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** true: a wider dialog; 'xl': as wide as the screen allows (code, previews). */
  wide?: boolean | 'xl';
}) {
  useEffect(() => {
    // Escape closes the dialog only, not also whatever is behind it (a selection, a panel).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  // On <body>: a dialog opened from a panel with a backdrop filter would otherwise be
  // positioned (and clipped) inside that panel.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/30 p-2 pt-[6vh] backdrop-blur-[2px] sm:p-4 sm:pt-[12vh]"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-label={title}
        className={`w-full ${wide === 'xl' ? 'max-w-5xl' : wide ? 'max-w-2xl' : 'max-w-md'} animate-[pop_160ms_ease-out] rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
          <button
            type="button"
            aria-label="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </span>
      {children}
    </label>
  );
}

export const inputClass =
  'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-slate-500" role="status">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-brand-600" />
      {label}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
      {children}
    </kbd>
  );
}

/** Shown only to people whose role can make changes (developers and up). */
export function EditOnly({ children }: { children: ReactNode }) {
  return useCan('edit') ? <>{children}</> : null;
}
