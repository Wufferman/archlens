import { describe, expect, it } from 'vitest';
import { paymentQrSvg, prettyLink } from '../src/lib/qr';

describe('payment QR', () => {
  it('renders a self-contained, captioned SVG for the link', () => {
    const svg = paymentQrSvg('https://www.paypal.me/someone');
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('Buy me a coffee');
    expect(svg).toContain('paypal.me/someone');
    expect(svg).not.toMatch(/<script|href=/);
    expect(paymentQrSvg('https://www.paypal.me/someone')).toBe(svg); // deterministic
  });

  it('escapes caption text and can drop the caption', () => {
    const svg = paymentQrSvg('https://ko-fi.com/a', { title: '<b>"Hi"</b>' });
    expect(svg).toContain('&lt;b&gt;&quot;Hi&quot;&lt;/b&gt;');
    expect(paymentQrSvg('https://ko-fi.com/a', { bare: true })).not.toContain('<text');
    expect(prettyLink('https://www.paypal.me/x/')).toBe('paypal.me/x');
  });
});
