import { useMemo, useState } from 'react';
import { HeaderActions, HeaderBar, HeaderDivider, Logo, ThemeToggle } from '../components/Header';
import { Button, inputClass } from '../components/ui';
import { client, errorMessage, toast, useCan } from '../store';
import { navigate } from '../lib/router';
import {
  applyStoredBranding,
  branding,
  defaultMarkSvg,
  deploymentBranding,
  DEMO_BRANDING_KEY,
  type Branding,
} from '../lib/branding';

type Draft = Pick<
  Branding,
  'name' | 'logoUrl' | 'faviconUrl' | 'primaryColor' | 'poweredBy' | 'supportUrl'
>;
const FIELDS = [
  'name',
  'logoUrl',
  'faviconUrl',
  'primaryColor',
  'poweredBy',
  'supportUrl',
] as const;
const MAX_IMAGE = 400 * 1024;
const DEMO = import.meta.env.VITE_DEMO_MODE === 'true';

/** Only what differs from the deployment's branding is stored, so changing BRAND_* later still shows. */
function overrides(draft: Draft, base: Branding): Partial<Draft> {
  const out: Partial<Draft> = {};
  for (const k of FIELDS) if (draft[k] !== base[k]) (out as Record<string, unknown>)[k] = draft[k];
  return out;
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(file.type))
      return reject(new Error('Use a PNG, JPEG, GIF, WebP, SVG or ICO image'));
    if (file.size > MAX_IMAGE) return reject(new Error('The image is larger than 400 kB'));
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Could not read the image'));
    r.readAsDataURL(file);
  });
}

function ImageField({
  label,
  value,
  onChange,
  hint,
  testId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint: string;
  testId: string;
}) {
  const upload = async (f: File | undefined) => {
    if (!f) return;
    try {
      onChange(await readImage(f));
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void upload(e.dataTransfer.files[0]);
      }}
    >
      <span className="text-sm font-medium">{label}</span>
      <div className="mt-1 flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
          {value ? (
            <img src={value} alt="" className="max-h-10 max-w-10 object-contain" />
          ) : (
            <span className="text-[10px] text-slate-400">none</span>
          )}
        </div>
        <label className="cursor-pointer rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
          Upload…
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon"
            className="hidden"
            data-testid={`${testId}-file`}
            onChange={(e) => void upload(e.target.files?.[0])}
          />
        </label>
        {value && (
          <Button variant="ghost" onClick={() => onChange('')}>
            Remove
          </Button>
        )}
      </div>
      <input
        className={`${inputClass} mt-2`}
        placeholder="…or an https:// address"
        aria-label={`${label} address`}
        value={value.startsWith('data:') ? '' : value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      />
      <p className="mt-1 text-xs text-slate-500">{hint}</p>
    </div>
  );
}

/** Admins brand archlens in the app: name, logo, favicon, colour, support link; with a live preview. */
export function BrandingPage() {
  const isAdmin = useCan('admin');
  const base = useMemo(() => deploymentBranding(), []);
  const [draft, setDraft] = useState<Draft>(() => {
    const b = branding();
    return {
      name: b.name,
      logoUrl: b.logoUrl,
      faviconUrl: b.faviconUrl,
      primaryColor: b.primaryColor,
      poweredBy: b.poweredBy,
      supportUrl: b.supportUrl,
    };
  });
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const hex = /^#[0-9a-f]{6}$/i.test(draft.primaryColor) ? draft.primaryColor : '#4f46e5';
  const mark = `data:image/svg+xml,${encodeURIComponent(defaultMarkSvg(hex))}`;

  const save = async (next: Partial<Draft>) => {
    setSaving(true);
    try {
      if (DEMO) localStorage.setItem(DEMO_BRANDING_KEY, JSON.stringify(next));
      else await client().admin!.setBranding(next);
      const applied = applyStoredBranding(next);
      setDraft({
        name: applied.name,
        logoUrl: applied.logoUrl,
        faviconUrl: applied.faviconUrl,
        primaryColor: applied.primaryColor,
        poweredBy: applied.poweredBy,
        supportUrl: applied.supportUrl,
      });
      toast(Object.keys(next).length ? 'Branding saved' : 'Branding reset to the deployment’s');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <HeaderBar>
        <Logo />
        <HeaderDivider />
        <span className="truncate text-sm font-semibold">Branding</span>
        <HeaderActions>
          <Button variant="ghost" onClick={() => navigate('/landscapes')}>
            All landscapes
          </Button>
          <ThemeToggle />
        </HeaderActions>
      </HeaderBar>
      {!isAdmin || (!DEMO && !client().admin) ? (
        <main className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">
          Only administrators can change the branding.
        </main>
      ) : (
        <main className="mx-auto grid w-full max-w-5xl flex-1 gap-6 overflow-y-auto p-4 sm:p-6 lg:grid-cols-[1fr_22rem]">
          <section className="space-y-5">
            <div>
              <h1 className="text-xl font-semibold">Branding</h1>
              <p className="mt-1 text-sm text-slate-500">
                How this archlens looks to everyone, the sign-in page included.{' '}
                {DEMO
                  ? 'In the demo it is kept in this browser.'
                  : 'Empty fields use the deployment’s branding (branding.json or BRAND_* variables).'}
              </p>
            </div>
            <label className="block">
              <span className="text-sm font-medium">Name</span>
              <input
                className={`${inputClass} mt-1`}
                maxLength={60}
                value={draft.name}
                onChange={(e) => set('name', e.target.value)}
                data-testid="brand-name-input"
              />
            </label>
            <div>
              <span className="text-sm font-medium">Accent colour</span>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="color"
                  className="h-9 w-12 cursor-pointer rounded border border-slate-200 bg-transparent dark:border-slate-700"
                  value={hex}
                  onChange={(e) => set('primaryColor', e.target.value)}
                  aria-label="Accent colour picker"
                />
                <input
                  className={`${inputClass} w-32 font-mono`}
                  value={draft.primaryColor}
                  onChange={(e) => set('primaryColor', e.target.value.trim())}
                  aria-label="Accent colour"
                  data-testid="brand-color"
                />
                {['#4f46e5', '#0f766e', '#0369a1', '#b91c1c', '#c2410c', '#7c3aed', '#334155'].map(
                  (c) => (
                    <button
                      key={c}
                      type="button"
                      className={`h-6 w-6 rounded-full ring-offset-2 dark:ring-offset-slate-900 ${hex.toLowerCase() === c ? 'ring-2 ring-slate-400' : ''}`}
                      style={{ background: c }}
                      title={c}
                      aria-label={`Use ${c}`}
                      onClick={() => set('primaryColor', c)}
                    />
                  ),
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500">Every accent shade is derived from it.</p>
            </div>
            <ImageField
              label="Logo"
              value={draft.logoUrl}
              onChange={(v) => set('logoUrl', v)}
              hint="Shown in the header and on the sign-in page. Without one, the mark in your colour. Up to 400 kB; SVG or PNG work best."
              testId="brand-logo"
            />
            <ImageField
              label="Favicon"
              value={draft.faviconUrl}
              onChange={(v) => set('faviconUrl', v)}
              hint="The browser tab's icon. Without one, the logo."
              testId="brand-favicon"
            />
            <label className="block">
              <span className="text-sm font-medium">Support link</span>
              <input
                className={`${inputClass} mt-1`}
                placeholder="https://… (empty: no support prompts)"
                value={draft.supportUrl}
                onChange={(e) => set('supportUrl', e.target.value.trim())}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.poweredBy}
                onChange={(e) => set('poweredBy', e.target.checked)}
              />
              Show “Powered by archlens” on the landscapes page
            </label>
            <div className="flex gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
              <Button
                variant="primary"
                disabled={saving || !draft.name.trim()}
                onClick={() => void save(overrides({ ...draft, name: draft.name.trim() }, base))}
                data-testid="brand-save"
              >
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Button variant="ghost" disabled={saving} onClick={() => void save({})}>
                Reset to the deployment’s
              </Button>
            </div>
          </section>
          <aside className="space-y-3" aria-label="Preview" data-testid="brand-preview">
            <h2 className="text-xs font-medium uppercase tracking-wide text-slate-400">Preview</h2>
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
                <img src={draft.logoUrl || mark} alt="" className="h-6 w-6 object-contain" />
                <span className="truncate text-sm font-semibold">{draft.name || base.name}</span>
                <span
                  className="ml-auto rounded-md px-2 py-0.5 text-xs text-white"
                  style={{ background: hex }}
                >
                  Share
                </span>
              </div>
              <div className="space-y-2 p-3">
                <div className="rounded-lg border-2 p-2 text-xs" style={{ borderColor: hex }}>
                  <div className="font-semibold" style={{ color: hex }}>
                    SYSTEM
                  </div>
                  Webshop
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <img src={draft.faviconUrl || draft.logoUrl || mark} alt="" className="h-4 w-4" />
                  Browser tab: {draft.name || base.name}
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <img
                src={draft.logoUrl || mark}
                alt=""
                className="mx-auto h-10 w-10 object-contain"
              />
              <div className="mt-2 text-sm font-semibold">Sign in to {draft.name || base.name}</div>
              <div
                className="mx-auto mt-3 w-40 rounded-lg py-1.5 text-xs text-white"
                style={{ background: hex }}
              >
                Continue
              </div>
            </div>
          </aside>
        </main>
      )}
    </>
  );
}
