import { useState, type FormEvent, type ReactNode } from 'react';
import { BrandMark } from '../components/Header';
import { Button, inputClass } from '../components/ui';
import { branding } from '../lib/branding';
import {
  currentReturnTo,
  loginWithPassword,
  providerLoginUrl,
  type AuthInfo,
  type AuthUser,
} from '../lib/auth';

/** Recognisable marks for the common providers; anything else gets a neutral key. */
function ProviderIcon({ id }: { id: string }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', 'aria-hidden': true } as const;
  switch (id) {
    case 'github':
      return (
        <svg {...common} fill="currentColor">
          <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.4c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
        </svg>
      );
    case 'google':
      return (
        <svg {...common}>
          <path
            fill="#4285F4"
            d="M23.5 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.09 3.57-5.16 3.57-8.81Z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95h-4v3.1A12 12 0 0 0 12 24Z"
          />
          <path
            fill="#FBBC05"
            d="M5.29 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1Z"
          />
          <path
            fill="#EA4335"
            d="M12 4.75c1.76 0 3.34.6 4.58 1.8l3.43-3.43A11.97 11.97 0 0 0 1.29 6.6l4 3.1C6.23 6.86 8.88 4.75 12 4.75Z"
          />
        </svg>
      );
    case 'microsoft':
      return (
        <svg {...common}>
          <path fill="#F25022" d="M1 1h10.5v10.5H1z" />
          <path fill="#7FBA00" d="M12.5 1H23v10.5H12.5z" />
          <path fill="#00A4EF" d="M1 12.5h10.5V23H1z" />
          <path fill="#FFB900" d="M12.5 12.5H23V23H12.5z" />
        </svg>
      );
    case 'gitlab':
      return (
        <svg {...common}>
          <path fill="#E24329" d="m12 22.5 4.42-13.6H7.58L12 22.5Z" />
          <path fill="#FC6D26" d="M12 22.5 7.58 8.9H1.4L12 22.5Zm0 0 4.42-13.6h6.18L12 22.5Z" />
          <path
            fill="#FCA326"
            d="M1.4 8.9.06 13.03c-.12.37.01.78.33 1.01L12 22.5 1.4 8.9Zm21.2 0 1.34 4.13c.12.37-.01.78-.33 1.01L12 22.5l10.6-13.6Z"
          />
          <path
            fill="#E24329"
            d="M1.4 8.9h6.18L4.92.73a.46.46 0 0 0-.87 0L1.4 8.9Zm21.2 0h-6.18L19.08.73a.46.46 0 0 1 .87 0l2.65 8.17Z"
          />
        </svg>
      );
    default:
      return (
        <svg
          {...common}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="8" cy="15" r="4" />
          <path d="m10.85 12.15 8.65-8.65M18 5l2 2M15 8l2 2" />
        </svg>
      );
  }
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 p-6 dark:bg-slate-950">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-7 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {children}
      </div>
    </div>
  );
}

/**
 * Sign-in page: one button per OAuth2/OpenID Connect provider and, when configured, an
 * email + password form as the alternative.
 */
export function LoginPage({
  auth,
  error: initialError,
  notice,
  onSignedIn,
}: {
  auth: AuthInfo;
  error?: string | null;
  notice?: string | null;
  onSignedIn: (user: AuthUser) => void;
}) {
  const b = branding();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const { providers, password: passwordEnabled } = auth.methods;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await loginWithPassword(email, password));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="mb-6 flex flex-col items-center text-center">
        {b.logoUrl ? (
          <img src={b.logoUrl} alt="" className="h-10 w-auto" />
        ) : (
          <BrandMark size={40} />
        )}
        <h1 className="mt-3 text-lg font-semibold text-slate-900 dark:text-white">
          Sign in to {b.name}
        </h1>
      </div>
      {notice && !error && (
        <p className="mb-4 rounded-lg bg-slate-100 p-2.5 text-center text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="mb-4 rounded-lg bg-red-50 p-2.5 text-center text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
        >
          {error}
        </p>
      )}
      {providers.length > 0 && (
        <div className="space-y-2">
          {providers.map((p) => (
            <a
              key={p.id}
              href={providerLoginUrl(p.id, currentReturnTo())}
              className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-800 transition hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
              data-testid={`login-${p.id}`}
            >
              <ProviderIcon id={p.id} />
              Continue with {p.name}
            </a>
          ))}
        </div>
      )}
      {providers.length > 0 && passwordEnabled && (
        <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-wide text-slate-400">
          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
          or
          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
        </div>
      )}
      {passwordEnabled && (
        <form className="space-y-3" onSubmit={submit}>
          <input
            className={inputClass}
            type="email"
            autoComplete="username"
            placeholder="Email"
            aria-label="Email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            className={inputClass}
            type="password"
            autoComplete="current-password"
            placeholder="Password"
            aria-label="Password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" variant="primary" className="w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in with email'}
          </Button>
        </form>
      )}
    </Card>
  );
}
