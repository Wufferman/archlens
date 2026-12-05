// Renders the app icons in public/icons from the built-in mark. Run from the repo root: node scripts/make-icons.mjs
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = (f) => fileURLToPath(new URL(`../apps/web/public/icons/${f}`, import.meta.url));
const COLOR = '#4f46e5';
// Standard icon: the mark with its rounded square. Maskable: full-bleed colour, mark inside the
// safe zone (the inner 80%), so launchers can crop it to any shape.
const mark = (pad) =>
  `<rect x="${8 + pad}" y="${8 + pad}" width="${16 - 2 * pad}" height="${16 - 2 * pad}" rx="${4 - pad / 3}" fill="none" stroke="#fff" stroke-width="${2.5 - pad / 6}"/><circle cx="16" cy="16" r="${3.5 - pad / 4}" fill="#fff"/>`;
const svg = {
  any: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="7" fill="${COLOR}"/>${mark(0)}</svg>`,
  full: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${COLOR}"/>${mark(1.5)}</svg>`,
};
const icons = [
  ['icon-192.png', 192, svg.any],
  ['icon-512.png', 512, svg.any],
  ['icon-maskable-512.png', 512, svg.full],
  ['apple-touch-icon.png', 180, svg.full],
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, s] of icons) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${s}`,
  );
  writeFileSync(out(file), await page.screenshot({ omitBackground: true }));
}
writeFileSync(out('icon-maskable.svg'), svg.full);
await browser.close();
