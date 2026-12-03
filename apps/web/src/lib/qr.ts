import qrcode from 'qrcode-generator';

/**
 * A PayPal-styled QR code for the "buy me a coffee" link, rendered as a self-contained SVG string
 * from whatever link is configured (so white-labeled deployments get a matching code too).
 *
 * Rounded modules and finder patterns in PayPal's blues, a coffee cup in the middle (error
 * correction level H leaves plenty of room for it) and an optional caption under the code.
 * The card is always light: QR scanners need dark-on-light.
 */

export const PAYPAL_NAVY = '#003087';
export const PAYPAL_BLUE = '#0070e0';
const PAYPAL_SKY = '#009cde';

export interface PaymentQrOptions {
  /** First caption line (bold), e.g. "Buy me a coffee". */
  title?: string;
  /** Second caption line, e.g. "paypal.me/someone". Defaults to the link without the scheme. */
  subtitle?: string;
  /** Hide the caption entirely. */
  bare?: boolean;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "https://www.paypal.me/name" → "paypal.me/name" */
export function prettyLink(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
}

export function paymentQrSvg(url: string, opts: PaymentQrOptions = {}): string {
  const qr = qrcode(0, 'H');
  qr.addData(url, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const margin = 3;
  const size = n + margin * 2;
  const caption = !opts.bare;
  const captionH = caption ? 7.5 : 0;
  const height = size + captionH;

  const inFinder = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  // Room for the cup in the middle: a square of ~22% of the width, rounded to odd modules.
  const hole = Math.max(5, Math.round(n * 0.22) | 1);
  const h0 = (n - hole) / 2;
  const inHole = (r: number, c: number) => r >= h0 && r < h0 + hole && c >= h0 && c < h0 + hole;

  const cells: string[] = [];
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c) || inFinder(r, c) || inHole(r, c)) continue;
      cells.push(`M${c + margin + 0.06} ${r + margin + 0.06}h0.88v0.88h-0.88z`);
    }

  const finder = (x: number, y: number) =>
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.9" fill="none" stroke="${PAYPAL_BLUE}" stroke-width="1"/>` +
    `<rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.9" fill="${PAYPAL_NAVY}"/>`;

  const cx = size / 2;
  const cy = size / 2;
  const k = hole / 7; // scale the cup to the hole
  const cup =
    `<circle cx="${cx}" cy="${cy}" r="${(hole / 2) * 0.98}" fill="#fff"/>` +
    `<g transform="translate(${cx} ${cy}) scale(${k})" stroke-linecap="round" stroke-linejoin="round">` +
    // steam
    `<path d="M-1.3 -2.9c-.5 -.5 .5 -.9 0 -1.5M0.3 -2.9c-.5 -.5 .5 -.9 0 -1.5" fill="none" stroke="${PAYPAL_SKY}" stroke-width=".42"/>` +
    // cup body
    `<path d="M-2.6 -2h4.6v1.9a2.3 2.3 0 0 1 -2.3 2.3h0a2.3 2.3 0 0 1 -2.3 -2.3z" fill="${PAYPAL_BLUE}"/>` +
    // handle
    `<path d="M2 -1.4h.45a1 1 0 0 1 0 2h-.6" fill="none" stroke="${PAYPAL_BLUE}" stroke-width=".5"/>` +
    // saucer
    `<path d="M-3 2.75h5.6" stroke="${PAYPAL_NAVY}" stroke-width=".5"/>` +
    `</g>`;

  const title = esc(opts.title ?? 'Buy me a coffee');
  const subtitle = esc(opts.subtitle ?? prettyLink(url));
  const font = `font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"`;
  const captionSvg = caption
    ? `<text x="${cx}" y="${size + 2.1}" text-anchor="middle" ${font} font-size="2.3" font-weight="700" fill="${PAYPAL_NAVY}">${title}</text>` +
      `<text x="${cx}" y="${size + 5}" text-anchor="middle" ${font} font-size="1.7" fill="${PAYPAL_BLUE}">${subtitle}</text>`
    : '';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${height}" width="${size * 8}" height="${height * 8}" role="img" aria-label="${esc(`QR code for ${prettyLink(url)}`)}">` +
    `<rect width="${size}" height="${height}" rx="2.4" fill="#fff"/>` +
    `<rect x=".25" y=".25" width="${size - 0.5}" height="${height - 0.5}" rx="2.2" fill="none" stroke="${PAYPAL_BLUE}" stroke-opacity=".18" stroke-width=".5"/>` +
    `<path d="${cells.join('')}" fill="${PAYPAL_NAVY}"/>` +
    finder(margin, margin) +
    finder(margin + n - 7, margin) +
    finder(margin, margin + n - 7) +
    cup +
    captionSvg +
    `</svg>`
  );
}

export function paymentQrDataUrl(url: string, opts?: PaymentQrOptions): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(paymentQrSvg(url, opts))}`;
}
