import { getNodesBounds, getViewportForBounds, type Node } from '@xyflow/react';
import { downloadBlob } from './download';

/** Export the current diagram (all nodes, not just the visible part) as SVG or PNG. */
export async function exportDiagramImage(
  nodes: Node[],
  format: 'svg' | 'png',
  fileBase: string,
  dark: boolean,
) {
  const { toPng, toSvg } = await import('html-to-image');
  const viewport = document.querySelector<HTMLElement>('.react-flow__viewport');
  if (!viewport || !nodes.length) throw new Error('Nothing to export');
  const bounds = getNodesBounds(nodes);
  const pad = 40;
  const width = Math.ceil(bounds.width + pad * 2);
  const height = Math.ceil(bounds.height + pad * 2);
  const vp = getViewportForBounds(bounds, width, height, 0.2, 2, 0);
  const options = {
    backgroundColor: dark ? '#0b1120' : '#f8fafc',
    width,
    height,
    pixelRatio: format === 'png' ? 2 : 1,
    style: {
      width: `${width}px`,
      height: `${height}px`,
      transform: `translate(${vp.x + 0}px, ${vp.y + 0}px) scale(${vp.zoom})`,
    },
    filter: (el: HTMLElement) => !el.classList?.contains('react-flow__handle'),
  };
  // The picture is full size, so it has all the detail, also when the screen is zoomed out.
  const far = viewport.closest('[data-far]');
  far?.removeAttribute('data-far');
  let dataUrl: string;
  try {
    dataUrl = format === 'png' ? await toPng(viewport, options) : await toSvg(viewport, options);
  } finally {
    far?.setAttribute('data-far', 'true');
  }
  const blob = await (await fetch(dataUrl)).blob();
  downloadBlob(blob, `${fileBase}.${format}`);
}
