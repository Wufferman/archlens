import { describe, expect, it } from 'vitest';
import {
  anchorAssetUrls,
  ARCHLENS_SUPPORT_URL,
  DEFAULT_BRANDING,
  resolveBranding,
  sanitizeBranding,
} from '../src/lib/branding';

describe('branding', () => {
  it('falls back to defaults', () => {
    expect(resolveBranding(undefined, null, 'nope', {})).toEqual(DEFAULT_BRANDING);
  });

  it('later layers win and are validated', () => {
    const b = resolveBranding(
      { name: 'Build Name', primaryColor: '#0f766e' },
      { name: 'Acme Architecture', logoUrl: 'brand/logo.svg', poweredBy: false },
    );
    expect(b).toEqual({
      name: 'Acme Architecture',
      logoUrl: 'brand/logo.svg',
      faviconUrl: '',
      primaryColor: '#0f766e',
      poweredBy: false,
      supportUrl: '',
      supportQrUrl: '',
    });
  });

  it('drops unsafe or invalid values', () => {
    expect(
      sanitizeBranding({
        name: '   ',
        logoUrl: 'javascript:alert(1)',
        faviconUrl: 'https://cdn.example.com/f.png',
        primaryColor: 'red;} body{display:none',
        poweredBy: 'yes',
      }),
    ).toEqual({ faviconUrl: 'https://cdn.example.com/f.png' });
    expect(sanitizeBranding({ name: 'x'.repeat(61) })).toEqual({});
    expect(sanitizeBranding({ primaryColor: 'oklch(0.6 0.2 150)' })).toEqual({
      primaryColor: 'oklch(0.6 0.2 150)',
    });
  });

  it('shows the archlens coffee link by default, and only by default', () => {
    expect(resolveBranding().supportUrl).toBe(ARCHLENS_SUPPORT_URL);
    expect(resolveBranding().supportQrUrl).toBe(''); // generated from the link
    // Renamed: hidden unless the deployment opts in.
    expect(resolveBranding({ name: 'Acme' }).supportUrl).toBe('');
    const own = resolveBranding({ name: 'Acme', supportUrl: 'https://ko-fi.com/acme' });
    expect(own.supportUrl).toBe('https://ko-fi.com/acme');
    expect(resolveBranding({ name: 'Acme', supportUrl: ARCHLENS_SUPPORT_URL }).supportUrl).toBe(
      ARCHLENS_SUPPORT_URL,
    );
    expect(resolveBranding({ supportQrUrl: 'brand/qr.png' }).supportQrUrl).toBe('brand/qr.png');
    // Explicitly off, and unsafe links refused.
    expect(resolveBranding({ supportUrl: '' }).supportUrl).toBe('');
    expect(resolveBranding({ supportUrl: false }).supportQrUrl).toBe('');
    expect(sanitizeBranding({ supportUrl: 'http://insecure.test' }).supportUrl).toBeUndefined();
    expect(sanitizeBranding({ supportUrl: 'javascript:alert(1)' }).supportUrl).toBeUndefined();
  });

  it('anchors relative asset paths at the app base path', () => {
    const b = anchorAssetUrls(
      { ...DEFAULT_BRANDING, logoUrl: 'brand/logo.svg', faviconUrl: 'https://cdn.test/f.ico' },
      '/archlens/',
    );
    expect(b.logoUrl).toBe('/archlens/brand/logo.svg');
    expect(b.faviconUrl).toBe('https://cdn.test/f.ico');
    expect(anchorAssetUrls({ ...b, supportQrUrl: 'qr.png' }, '/a/').supportQrUrl).toBe('/a/qr.png');
    expect(anchorAssetUrls({ ...DEFAULT_BRANDING, logoUrl: '/x.svg' }, '/a/').logoUrl).toBe(
      '/x.svg',
    );
  });
});
