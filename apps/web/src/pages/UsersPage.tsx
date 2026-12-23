import { useCallback, useEffect, useState } from 'react';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES, type Role } from '@archlens/model';
import { HeaderActions, HeaderBar, HeaderDivider, Logo, ThemeToggle } from '../components/Header';
import { Button, inputClass, Spinner } from '../components/ui';
import { client, errorMessage, refreshAccess, toast, useStore } from '../store';
import { navigate } from '../lib/router';
import type { AdminClient, UserView } from '../data/client';

const SOURCE: Record<string, string> = {
  env: 'admin through AUTH_ADMINS',
  assigned: '',
  default: 'default role',
  'no-admin-yet': 'everyone is an admin until one is chosen',
  provider: 'from the sign-in provider (Atrium)',
};

function UsersInner({ admin }: { admin: AdminClient }) {
  const [data, setData] = useState<{
    users: UserView[];
    defaultRole: Role;
    noAdminYet: boolean;
  }>();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('developer');
  const me = useStore((s) => s.user);
  const myKey = (me?.email ?? me?.id ?? '').toLowerCase();

  const load = useCallback(async () => {
    try {
      setData(await admin.users());
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [admin]);
  useEffect(() => {
    void load();
  }, [load]);

  const assign = async (key: string, next: Role | null) => {
    try {
      await admin.setRole(key, next);
      toast(next ? `${key} is now ${ROLE_LABELS[next]}` : `${key} uses the default role`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    await load();
    await refreshAccess();
  };

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 overflow-y-auto p-4 sm:p-6">
      <h1 className="text-xl font-semibold">Users and roles</h1>
      <p className="mt-1 text-sm text-slate-500">
        Everyone who can sign in appears here after their first sign-in. You can also give someone a
        role before they sign in.
      </p>
      {data?.noAdminYet && (
        <div
          className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
          data-testid="no-admin-yet"
        >
          <b>Nobody is an admin yet</b>, so everyone who signs in can do everything. Make yourself
          an admin: from then on, people without a role get the default role (
          {ROLE_LABELS[data.defaultRole]}).
          {myKey && (
            <div className="mt-2">
              <Button variant="primary" onClick={() => void assign(myKey, 'admin')}>
                Make me an admin
              </Button>
            </div>
          )}
        </div>
      )}

      <dl className="mt-5 grid gap-2 sm:grid-cols-2">
        {ROLES.map((r) => (
          <div
            key={r}
            className="rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <dt className="font-semibold">{ROLE_LABELS[r]}</dt>
            <dd className="mt-0.5 text-slate-600 dark:text-slate-300">{ROLE_DESCRIPTIONS[r]}</dd>
          </div>
        ))}
      </dl>

      <form
        className="mt-6 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!email.trim()) return;
          void assign(email.trim().toLowerCase(), role).then(() => setEmail(''));
        }}
      >
        <input
          className={`${inputClass} min-w-0 flex-1`}
          placeholder="name@example.com"
          aria-label="Email of a person to add"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <select
          className={`${inputClass} !w-auto`}
          aria-label="Role for the new person"
          value={role}
          onChange={(e) => setRole(e.target.value as Role)}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
        <Button variant="primary" type="submit">
          Add person
        </Button>
      </form>

      <ul className="mt-6 space-y-2" data-testid="users">
        {!data && (
          <li>
            <Spinner />
          </li>
        )}
        {data?.users.map((u) => (
          <li
            key={u.key}
            data-testid="user"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">
                {u.name || u.key}
                {u.key === myKey && <span className="ml-1 text-xs text-slate-400">(you)</span>}
              </div>
              <div className="truncate text-xs text-slate-500">
                {u.name ? `${u.key} · ` : ''}
                {u.lastSeenAt
                  ? `last seen ${new Date(u.lastSeenAt).toLocaleDateString()}`
                  : 'not signed in yet'}
                {SOURCE[u.source] ? ` · ${SOURCE[u.source]}` : ''}
              </div>
            </div>
            <select
              className={`${inputClass} !w-auto`}
              aria-label={`Role of ${u.key}`}
              value={u.role ?? ''}
              disabled={u.fixed}
              onChange={(e) => void assign(u.key, e.target.value ? (e.target.value as Role) : null)}
            >
              <option value="">
                Default ({ROLE_LABELS[data.noAdminYet ? 'admin' : data.defaultRole]})
              </option>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            {!u.fixed && u.key !== myKey && u.role !== null && !u.passwordAccount && (
              <Button
                variant="ghost"
                onClick={async () => {
                  if (!window.confirm(`Forget ${u.key}? They get the default role.`)) return;
                  try {
                    await admin.removeUser(u.key);
                  } catch (e) {
                    toast(errorMessage(e), 'error');
                  }
                  await load();
                }}
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}

export function UsersPage() {
  const admin = client().admin;
  return (
    <>
      <HeaderBar>
        <Logo />
        <HeaderDivider />
        <span className="truncate text-sm font-semibold">Users</span>
        <HeaderActions>
          <Button variant="ghost" onClick={() => navigate('/landscapes')}>
            All landscapes
          </Button>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      {admin ? (
        <UsersInner admin={admin} />
      ) : (
        <main className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">
          Roles need a self-hosted archlens server with sign-in; the browser demo has none.
        </main>
      )}
    </>
  );
}
