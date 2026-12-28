/**
 * White labeling. Branding is resolved once at boot from, in order of precedence:
 *   1. `branding.json` next to index.html (runtime: editable without rebuilding, generated
 *      from BRAND_* env vars by the web Docker image),
 *   2. VITE_BRAND_* variables at build time (useful for static hosting such as GitHub Pages),
 *   3. the built-in archlens defaults.
 * Every value is validated; anything invalid is ignored and the default is kept.
 */
export interface Branding {
  /** Product name shown in the header, page title and messages. */
  name: string;
  /** Logo image URL (relative to the app or absolute). Empty: built-in mark in brand colour. */
  logoUrl: string;
  /** Favicon URL. Empty: derived from the logo, else the built-in mark. */
  faviconUrl: string;
  /** Primary colour; every accent shade (50–950) is derived from it. */
  primaryColor: string;
  /** Optional: show "Powered by archlens" in the landscapes footer. */
  poweredBy: boolean;
  /**
   * "Buy me a coffee" link (https only). Empty: every support prompt is hidden. Hidden by default
   * when the product is renamed, unless a white-labeled deployment sets its own.
   */
  supportUrl: string;
  /** Optional QR image to use instead of the one generated from `supportUrl`. */
  supportQrUrl: string;
}

/** The archlens author's PayPal "buy me a coffee" link. */
export const ARCHLENS_SUPPORT_URL = 'https://www.paypal.me/jeffstampe';

export const DEFAULT_BRANDING: Branding = {
  name: 'archlens',
  logoUrl: '',
  faviconUrl: '',
  primaryColor: '#4f46e5',
  poweredBy: true,
  supportUrl: ARCHLENS_SUPPORT_URL,
  supportQrUrl: '',
};

let current: Branding = { ...DEFAULT_BRANDING };

export function branding(): Branding {
  return current;
}

const URL_RE = /^(https?:\/\/|\/|\.{0,2}\/|data:image\/)|^[\w.-]+(\/[\w.-]+)*$/i;
const COLOR_RE =
  /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\([0-9a-z%.,\s/+-]+\)|[a-z]+)$/i;

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && t.length <= max ? t : undefined;
}

function validColor(v: string): boolean {
  if (!COLOR_RE.test(v)) return false;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    return CSS.supports('color', v);
  }
  return true;
}

/** Validate an untrusted partial branding object, dropping invalid fields. */
export function sanitizeBranding(input: unknown): Partial<Branding> {
  if (!input || typeof input !== 'object') return {};
  const raw = input as Record<string, unknown>;
  const out: Partial<Branding> = {};
  const name = str(raw.name, 60);
  if (name) out.name = name;
  for (const key of ['logoUrl', 'faviconUrl'] as const) {
    const u = str(raw[key], 2048);
    if (u && URL_RE.test(u) && !/^javascript:/i.test(u)) out[key] = u;
  }
  const color = str(raw.primaryColor, 64);
  if (color && validColor(color)) out.primaryColor = color;
  if (typeof raw.poweredBy === 'boolean') out.poweredBy = raw.poweredBy;
  // An explicit "" (or false) turns the support prompts off.
  if (raw.supportUrl === '' || raw.supportUrl === false) {
    out.supportUrl = '';
    out.supportQrUrl = '';
  } else {
    const u = str(raw.supportUrl, 2048);
    if (u && /^https:\/\//i.test(u)) out.supportUrl = u;
  }
  if (raw.supportQrUrl === '') out.supportQrUrl = '';
  else {
    const q = str(raw.supportQrUrl, 2048);
    if (q && URL_RE.test(q) && !/^javascript:/i.test(q)) out.supportQrUrl = q;
  }
  return out;
}

export function resolveBranding(...layers: unknown[]): Branding {
  const parts = layers.map(sanitizeBranding);
  const b = Object.assign({ ...DEFAULT_BRANDING }, ...parts) as Branding;
  // A renamed product does not show the archlens author's coffee link unless it opts in
  // (by setting its own supportUrl, or explicitly re-setting the archlens one).
  const configured = parts.some((p) => p.supportUrl !== undefined);
  if (b.name !== DEFAULT_BRANDING.name && !configured) {
    b.supportUrl = '';
    b.supportQrUrl = '';
  }
  return b;
}

function buildTimeBranding(): Record<string, unknown> {
  const env = import.meta.env;
  return {
    name: env.VITE_BRAND_NAME,
    logoUrl: env.VITE_BRAND_LOGO_URL,
    faviconUrl: env.VITE_BRAND_FAVICON_URL,
    primaryColor: env.VITE_BRAND_PRIMARY_COLOR,
    poweredBy:
      env.VITE_BRAND_POWERED_BY === undefined ? undefined : env.VITE_BRAND_POWERED_BY !== 'false',
    supportUrl: env.VITE_BRAND_SUPPORT_URL,
    supportQrUrl: env.VITE_BRAND_SUPPORT_QR_URL,
  };
}

async function runtimeBranding(): Promise<unknown> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}branding.json`, { cache: 'no-cache' });
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

/** The built-in mark, coloured with the brand colour. */
export function defaultMarkSvg(color: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="7" fill="${color}"/><rect x="8" y="8" width="16" height="16" rx="4" fill="none" stroke="#fff" stroke-width="2.5"/><circle cx="16" cy="16" r="3.5" fill="#fff"/></svg>`;
}

function setFavicon(href: string, type?: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  if (type) link.type = type;
  else link.removeAttribute('type');
  link.href = href;
}

function setMeta(name: string, content: string) {
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (meta && typeof meta.setAttribute === 'function') meta.setAttribute('content', content);
}

export function applyBranding(b: Branding) {
  current = b;
  document.documentElement.style.setProperty('--brand', b.primaryColor);
  document.title = b.name;
  setMeta('apple-mobile-web-app-title', b.name);
  setMeta('theme-color', b.primaryColor);
  const icon = b.faviconUrl || b.logoUrl;
  if (icon) setFavicon(icon);
  else
    setFavicon(
      `data:image/svg+xml,${encodeURIComponent(defaultMarkSvg(b.primaryColor))}`,
      'image/svg+xml',
    );
}

/**
 * Relative asset paths ("brand/logo.svg") are relative to the app root, not to the current route
 * (which can be /l/…/d/…): anchor them at the base path.
 */
export function anchorAssetUrls(b: Branding, base: string): Branding {
  const fix = (u: string) => (!u || /^([a-z][a-z0-9+.-]*:|\/)/i.test(u) ? u : `${base}${u}`);
  return {
    ...b,
    logoUrl: fix(b.logoUrl),
    faviconUrl: fix(b.faviconUrl),
    supportQrUrl: fix(b.supportQrUrl),
  };
}

/** Where the demo keeps the branding an admin set (it has no server). */
export const DEMO_BRANDING_KEY = 'archlens.branding';

/** What admins set in Settings → Branding: the server's copy, or the demo's in this browser. */
async function storedBranding(): Promise<unknown> {
  if (import.meta.env.VITE_DEMO_MODE === 'true') {
    try {
      return JSON.parse(localStorage.getItem(DEMO_BRANDING_KEY) ?? '{}');
    } catch {
      return {};
    }
  }
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/branding`, { cache: 'no-cache' });
    return res.ok ? await res.json() : {};
  } catch {
    return {};
  }
}

/** The deployment's branding (build time and branding.json), without what admins set in the app. */
let deployment: unknown[] = [];
export function deploymentBranding(): Branding {
  return anchorAssetUrls(resolveBranding(...deployment), import.meta.env.BASE_URL);
}

/** Applies branding with `stored` (what an admin set) over the deployment's. */
export function applyStoredBranding(stored: unknown): Branding {
  const b = anchorAssetUrls(resolveBranding(...deployment, stored), import.meta.env.BASE_URL);
  applyBranding(b);
  return b;
}

export async function loadBranding(): Promise<Branding> {
  const [runtime, stored] = await Promise.all([runtimeBranding(), storedBranding()]);
  deployment = [buildTimeBranding(), runtime];
  return applyStoredBranding(stored);
}
