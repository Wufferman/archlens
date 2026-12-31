import { useContext, useEffect, useState, type ReactNode } from 'react';
import { InMenu, MenuItem } from './ui';
import { UptimeChip } from './Uptime';
import { diagramPath, diagramTitle, indexById, ROLE_LABELS, type Diagram } from '@archlens/model';
import { setTheme, useStore } from '../store';
import {
  deliveryPathFor,
  diagramPathFor,
  href,
  historyPathFor,
  infrastructurePathFor,
  navigate,
  umlPathFor,
} from '../lib/router';
import { bestKind, isUmlKind, subjectFor } from '../uml/context';
import { branding } from '../lib/branding';
import { logout } from '../lib/auth';
import { PresenceBar } from './Presence';
import { promptInstall, useCanInstall } from '../lib/pwa';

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

/** In a landscape, phones reach "All landscapes" from the view menu, so the logo makes room there. */
export function Logo({ inLandscape = false }: { inLandscape?: boolean }) {
  const b = branding();
  return (
    <a
      href={href('/landscapes')}
      onClick={(e) => {
        e.preventDefault();
        navigate('/landscapes');
      }}
      className={`${inLandscape ? 'hidden sm:flex' : 'flex'} shrink-0 items-center gap-2 font-semibold tracking-tight text-slate-900 dark:text-white`}
      aria-label={`${b.name} home`}
    >
      <BrandMark />
      <span data-testid="brand-name" className="hidden sm:inline">
        {b.name}
      </span>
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
      className="flex min-w-0 flex-1 items-center gap-1 text-sm"
      data-testid="breadcrumbs"
    >
      <span className="hidden truncate text-slate-500 sm:inline">{snapshot.landscape.name}</span>
      {trail.map((d, i) => {
        const last = i === trail.length - 1;
        const label = d.level === 'context' ? 'Context' : diagramTitle(d, index);
        return (
          // Phones show only where you are; the model tree (☰) leads anywhere else.
          <span
            key={d.id}
            className={`min-w-0 items-center gap-1 ${last ? 'flex' : 'hidden sm:flex'}`}
          >
            <span className="hidden text-slate-300 sm:inline dark:text-slate-600">›</span>
            {last ? (
              <span
                className="truncate font-semibold text-slate-900 dark:text-white"
                aria-current="page"
              >
                {label}
                <span className="ml-1.5 hidden rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-500 sm:inline dark:bg-slate-800">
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
  const toggle = () => setTheme(theme === 'dark' ? 'light' : 'dark');
  if (useContext(InMenu))
    return (
      <MenuItem icon={theme === 'dark' ? '☀︎' : '☾'} onClick={toggle}>
        {theme === 'dark' ? 'Light mode' : 'Dark mode'}
      </MenuItem>
    );
  return (
    <button
      type="button"
      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title="Toggle dark mode"
      onClick={toggle}
    >
      {theme === 'dark' ? '☀︎' : '☾'}
    </button>
  );
}

/** "Install app": shown only when the browser offers to install archlens as an app. */
export function InstallButton() {
  const can = useCanInstall();
  if (!can) return null;
  return (
    <button
      type="button"
      data-testid="install-app"
      className="rounded-lg px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
      title={`Install ${branding().name} as an app`}
      onClick={() => void promptInstall()}
    >
      ⤓ Install app
    </button>
  );
}

export function HeaderBar({ children }: { children: ReactNode }) {
  return (
    <header className="flex h-12 min-w-0 shrink-0 items-center gap-1.5 border-b border-slate-200 bg-white px-3 sm:gap-3 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
      {children}
      <UptimeChip />
      <PresenceBar />
      <UserMenu />
    </header>
  );
}

/** The thin divider after the logo (hidden on phones, where every pixel counts). */
export function HeaderDivider() {
  return <span className="hidden h-5 w-px shrink-0 bg-slate-200 sm:block dark:bg-slate-700" />;
}

/** The landscape name next to the tabs (desktop only). */
export function HeaderTitle({ children }: { children: ReactNode }) {
  return (
    <span className="hidden min-w-0 truncate text-sm text-slate-500 md:block">{children}</span>
  );
}

/**
 * The page's actions on the right of the header. On wide screens they are shown inline; on
 * phones and narrow windows they fold into a "⋯" menu so the header never overflows the screen
 * (an overflowing header makes mobile browsers lay out and zoom the whole page wider).
 */
export function HeaderActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="ml-auto flex shrink-0 items-center">
      <div className="hidden items-center gap-1 lg:flex">{children}</div>
      <div className="relative lg:hidden">
        <button
          type="button"
          aria-label="More actions"
          aria-expanded={open}
          data-testid="more-actions"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-lg leading-none text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => setOpen((v) => !v)}
        >
          ⋯
        </button>
        {open && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
            <div
              role="menu"
              className="absolute right-0 top-10 z-50 flex w-60 flex-col items-stretch gap-0.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900 [&>*]:!justify-start [&>*]:text-left"
              onClick={() => setOpen(false)}
            >
              <InMenu value={true}>{children}</InMenu>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Avatar with the signed-in user's name and a sign-out action (only when sign-in is on). */
export function UserMenu() {
  const user = useStore((s) => s.user);
  const access = useStore((s) => s.access);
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
              {access && (
                <div className="mt-1 text-xs text-slate-500" data-testid="my-role">
                  Role: {ROLE_LABELS[access.role]}
                </div>
              )}
            </div>
            {access?.permissions.includes('admin') && (
              <button
                type="button"
                className="w-full rounded-lg px-2.5 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                onClick={() => {
                  setOpen(false);
                  navigate('/users');
                }}
              >
                Users and roles
              </button>
            )}
            {access?.permissions.includes('admin') && (
              <button
                type="button"
                className="w-full rounded-lg px-2.5 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                onClick={() => {
                  setOpen(false);
                  navigate('/branding');
                }}
              >
                Branding
              </button>
            )}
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

/** Switch between the C4 diagrams, UML views, delivery (CI/CD), infrastructure and history. */
export function ViewTabs({
  active,
}: {
  active: 'diagrams' | 'uml' | 'delivery' | 'infrastructure' | 'history';
}) {
  const snapshot = useStore((s) => s.snapshot);
  const lastDiagram = useStore((s) => s.lastDiagramId);
  const lastUmlKind = useStore((s) => s.lastUmlKind);
  const flowPlay = useStore((s) => s.flowPlay);
  const selection = useStore((s) => s.selection);
  if (!snapshot) return null;
  const L = snapshot.landscape.id;
  const root = snapshot.diagrams.find((d) => d.level === 'context');
  const diagramId =
    lastDiagram && snapshot.diagrams.some((d) => d.id === lastDiagram) ? lastDiagram : root?.id;
  // UML follows what is on screen: the flow being played, the selected box or the diagram's
  // scope; from Delivery or Infrastructure it opens the deployment diagram.
  const umlPath = (() => {
    if (active === 'uml') return null;
    const ctx = {
      diagramId,
      flowId: active === 'diagrams' ? flowPlay?.flowId : null,
      objectId: active === 'diagrams' && selection?.kind === 'object' ? selection.id : null,
    };
    const kind =
      active === 'delivery' || active === 'infrastructure'
        ? 'deployment'
        : ctx.flowId
          ? 'sequence'
          : isUmlKind(lastUmlKind)
            ? lastUmlKind
            : bestKind(snapshot, ctx);
    return umlPathFor(L, kind, subjectFor(snapshot, kind, ctx));
  })();
  const tabs = [
    {
      key: 'diagrams',
      label: 'Diagrams',
      short: 'Diagrams',
      path: diagramId ? diagramPathFor(L, diagramId) : null,
    },
    { key: 'uml', label: 'UML', short: 'UML', path: umlPath ?? umlPathFor(L) },
    { key: 'delivery', label: 'Delivery', short: 'Delivery', path: deliveryPathFor(L) },
    {
      key: 'infrastructure',
      label: 'Infrastructure',
      short: 'Infra',
      path: infrastructurePathFor(L),
    },
    { key: 'history', label: 'History', short: 'History', path: historyPathFor(L) },
  ] as const;
  const current = tabs.find((t) => t.key === active)!;
  return (
    <>
      {/* Phones: one button with the current view, opening the others (five tabs do not fit). */}
      <ViewMenu
        current={current.label}
        items={[
          { key: 'home', label: 'All landscapes', on: false, go: () => navigate('/landscapes') },
          ...tabs.map((t) => ({
            key: t.key,
            label: t.label,
            on: t.key === active,
            go: () => t.path && navigate(t.path),
          })),
        ]}
      />
      <nav
        className="hidden shrink-0 rounded-lg bg-slate-100 p-0.5 text-sm sm:flex dark:bg-slate-800"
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
            className={`rounded-md px-2 py-0.5 font-medium whitespace-nowrap transition sm:px-2.5 ${
              active === t.key
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {t.short === t.label ? (
              t.label
            ) : (
              <>
                <span className="hidden md:inline">{t.label}</span>
                <span className="md:hidden">{t.short}</span>
              </>
            )}
          </a>
        ))}
      </nav>
    </>
  );
}

/** The view switcher on phones: the current view, and a menu with all of them. */
function ViewMenu({
  current,
  items,
}: {
  current: string;
  items: { key: string; label: string; on: boolean; go: () => void }[];
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="relative shrink-0 sm:hidden">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`View: ${current}. Change view`}
        data-testid="view-menu"
        className="flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[13px] font-medium text-slate-900 dark:bg-slate-800 dark:text-white"
        onClick={() => setOpen((v) => !v)}
      >
        {current}
        <span
          aria-hidden
          className={`text-[10px] text-slate-500 transition ${open ? 'rotate-180' : ''}`}
        >
          ▼
        </span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="menu"
            aria-label="Views"
            className="absolute left-0 top-9 z-50 w-48 rounded-xl border border-slate-200 bg-white p-1.5 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
          >
            {items.map((t, i) => (
              <button
                key={t.key}
                // "All landscapes" stands apart from the views
                data-first={i === 0 || undefined}
                type="button"
                role="menuitemradio"
                aria-checked={t.on}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left data-[first]:mb-1 data-[first]:rounded-b-none data-[first]:border-b data-[first]:border-slate-100 data-[first]:text-slate-500 dark:data-[first]:border-slate-800 ${
                  t.on
                    ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-950 dark:text-brand-300'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
                onClick={() => {
                  setOpen(false);
                  t.go();
                }}
              >
                {t.label}
                {t.on && <span aria-hidden>✓</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
