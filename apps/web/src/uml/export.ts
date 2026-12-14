import { downloadBlob } from '../lib/download';

/** The rendered UML diagram as a standalone SVG document. */
export function currentUmlSvg(): string {
  const el = document.querySelector<SVGSVGElement>('[data-testid=uml-svg]');
  if (!el) throw new Error('Nothing to export');
  const clone = el.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute('style');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

export async function exportUmlImage(format: 'svg' | 'png', fileBase: string) {
  const svg = currentUmlSvg();
  if (format === 'svg') {
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${fileBase}.svg`);
    return;
  }
  const el = document.querySelector<SVGSVGElement>('[data-testid=uml-svg]')!;
  const w = Number(el.getAttribute('width'));
  const h = Number(el.getAttribute('height'));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not render the image'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = w * 2;
    canvas.height = h * 2;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(2, 2);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Error('Could not render the image');
    downloadBlob(blob, `${fileBase}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
