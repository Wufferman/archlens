import { useState, type ReactNode } from 'react';
import { diagramPath, diagramTitle, indexById, type Diagram } from '@archlens/model';
import { setTheme, useStore } from '../store';
import {
  deliveryPathFor,
  diagramPathFor,
  href,
  infrastructurePathFor,
  navigate,
} from '../lib/router';
import { branding } from '../lib/branding';
import { logout } from '../lib/auth';

export function BrandMark({ size = 22 }: { size?: number }) {
  const b = branding();
  if (b.logoUrl) {
    return (
      <img
        src={b.logoUrl}
        alt=""
        height={size}
        style={{ height: size, width: 'auto', maxWidth: size * 6 }}
        data-testid="brand-logo"
      />
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden data-testid="brand-logo">
      <rect x="2" y="2" width="28" height="28" rx="7" style={{ fill: 'var(--brand)' }} />
      <rect x="8" y="8" width="16" height="16" rx="4" fill="none" stroke="#fff" strokeWidth="2.5" />
      <circle cx="16" cy="16" r="3.5" fill="#fff" />
    </svg>
  );
}

export function Logo() {
  const b = branding();
  return (
    <a
      href={href('/landscapes')}
      onClick={(e) => {
        e.preventDefault();
        navigate('/landscapes');
      }}
      className="flex items-center gap-2 font-semibold tracking-tight text-slate-900 dark:text-white"
      aria-label={`${b.name} home`}
    >
      <BrandMark />
      <span data-testid="brand-name">{b.name}</span>
    </a>
  );
}

export function Breadcrumbs({
  diagram,
  onOpen,
}: {
  diagram: Diagram;
  onOpen: (id: string) => void;
}) {
  const snapshot = useStore((s) => s.snapshot);
  if (!snapshot) return null;
  const index = indexById(snapshot.objects);
  const trail = diagramPath(diagram, snapshot);
  return (
    <nav
      aria-label="Breadcrumb"
      className="flex min-w-0 items-center gap-1 text-sm"
      data-testid="breadcrumbs"
    >
      <span className="truncate text-slate-500">{snapshot.landscape.name}</span>
      {trail.map((d, i) => {
        const last = i === trail.length - 1;
        const label = d.level === 'context' ? 'Context' : diagramTitle(d, index);
        return (
          <span key={d.id} className="flex min-w-0 items-center gap-1">
            <span className="text-slate-300 dark:text-slate-600">›</span>
            {last ? (
              <span
                className="truncate font-semibold text-slate-900 dark:text-white"
                aria-current="page"
              >
                {label}
                <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-500 dark:bg-slate-800">
                  {d.level}
                </span>
              </span>
            ) : (
              <button
                type="button"
                className="truncate text-slate-600 hover:text-brand-600 hover:underline dark:text-slate-300"
                onClick={() => onOpen(d.id)}
              >
                {label}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

export function ThemeToggle() {
  const theme = useStore((s) => s.theme);
  return (
    <button
      type="button"
      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title="Toggle dark mode"
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
    >
      {theme === 'dark' ? '☀︎' : '☾'}
    </button>
  );
}

export function HeaderBar({ children }: { children: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
      {children}
      <UserMenu />
    </header>
  );
}

/** Avatar with the signed-in user's name and a sign-out action (only when sign-in is on). */
export function UserMenu() {
  const user = useStore((s) => s.user);
  const [open, setOpen] = useState(false);
  if (!user) return null;
  const initials =
    user.name
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('') || '?';
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={`Account: ${user.name}`}
        aria-expanded={open}
        data-testid="user-menu"
        className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-full bg-brand-600 text-[11px] font-semibold text-white ring-2 ring-white dark:ring-slate-900"
        onClick={() => setOpen((v) => !v)}
      >
        {user.picture ? (
          <img
            src={user.picture}
            alt=""
            className="h-full w-full object-cover"
            referrerPolicy="no-referrer"
          />
        ) : (
          initials
        )}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-9 z-50 w-60 rounded-xl border border-slate-200 bg-white p-1.5 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900">
            <div className="px-2.5 py-2">
              <div className="truncate font-medium text-slate-900 dark:text-white">{user.name}</div>
              {user.email && <div className="truncate text-xs text-slate-500">{user.email}</div>}
            </div>
            <button
              type="button"
              className="w-full rounded-lg px-2.5 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              onClick={async () => {
                await logout();
                window.location.reload();
              }}
            >
              Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Switch between the C4 diagrams, the delivery (CI/CD) and the infrastructure views. */
export function ViewTabs({ active }: { active: 'diagrams' | 'delivery' | 'infrastructure' }) {
  const snapshot = useStore((s) => s.snapshot);
  const lastDiagram = useStore((s) => s.lastDiagramId);
  if (!snapshot) return null;
  const L = snapshot.landscape.id;
  const root = snapshot.diagrams.find((d) => d.level === 'context');
  const diagramId =
    lastDiagram && snapshot.diagrams.some((d) => d.id === lastDiagram) ? lastDiagram : root?.id;
  const tabs = [
    { key: 'diagrams', label: 'Diagrams', path: diagramId ? diagramPathFor(L, diagramId) : null },
    { key: 'delivery', label: 'Delivery', path: deliveryPathFor(L) },
    { key: 'infrastructure', label: 'Infrastructure', path: infrastructurePathFor(L) },
  ] as const;
  return (
    <nav
      className="flex shrink-0 rounded-lg bg-slate-100 p-0.5 text-sm dark:bg-slate-800"
      aria-label="Views"
    >
      {tabs.map((t) => (
        <a
          key={t.key}
          href={t.path ? href(t.path) : undefined}
          aria-current={active === t.key ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            if (t.path) navigate(t.path);
          }}
          className={`rounded-md px-2.5 py-0.5 font-medium transition ${
            active === t.key
              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}
