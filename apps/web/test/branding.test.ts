import { describe, expect, it } from 'vitest';
import { DEFAULT_BRANDING, resolveBranding, sanitizeBranding } from '../src/lib/branding';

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
});
