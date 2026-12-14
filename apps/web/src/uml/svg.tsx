import type { ReactNode } from 'react';
import type { ObjectType } from '@archlens/model';
import { colorFor } from '../lib/c4';

/**
 * Colours as plain attribute values (not CSS classes), so an exported SVG looks the same
 * outside the app.
 */
export interface UmlPalette {
  dark: boolean;
  bg: string;
  fill: string;
  fillMuted: string;
  stroke: string;
  strokeMuted: string;
  text: string;
  textMuted: string;
  frame: string;
  highlight: string;
}

export function palette(dark: boolean): UmlPalette {
  return dark
    ? {
        dark,
        bg: '#0b1120',
        fill: '#0f172a',
        fillMuted: '#1e293b',
        stroke: '#94a3b8',
        strokeMuted: '#475569',
        text: '#f1f5f9',
        textMuted: '#94a3b8',
        frame: '#334155',
        highlight: '#818cf8',
      }
    : {
        dark,
        bg: '#f8fafc',
        fill: '#ffffff',
        fillMuted: '#f1f5f9',
        stroke: '#475569',
        strokeMuted: '#cbd5e1',
        text: '#0f172a',
        textMuted: '#64748b',
        frame: '#cbd5e1',
        highlight: '#4f46e5',
      };
}

export const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** Rough width of text in px (no DOM needed, so layout is synchronous and testable). */
export function textWidth(text: string, size = 13): number {
  let w = 0;
  for (const ch of text) {
    if ('il.,:;|!\'"'.includes(ch)) w += 0.3;
    else if ('mwMW@'.includes(ch)) w += 0.85;
    else if (ch === ' ') w += 0.3;
    else if (ch >= 'A' && ch <= 'Z') w += 0.66;
    else w += 0.55;
  }
  return Math.ceil(w * size);
}

/** Split text into at most `maxLines` lines of at most `width` px; the last line gets "…". */
export function wrap(text: string, width: number, size = 13, maxLines = 2): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (textWidth(next, size) <= width || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1]!;
  while (last.length > 1 && textWidth(`${last}…`, size) > width) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

export function Lines({
  x,
  y,
  lines,
  size = 13,
  fill,
  weight,
  anchor = 'middle',
  lineHeight = 1.25,
  italic,
}: {
  x: number;
  y: number;
  lines: string[];
  size?: number;
  fill: string;
  weight?: number;
  anchor?: 'start' | 'middle' | 'end';
  lineHeight?: number;
  italic?: boolean;
}) {
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fill={fill}
      fontWeight={weight}
      textAnchor={anchor}
      fontFamily={FONT}
      fontStyle={italic ? 'italic' : undefined}
    >
      {lines.map((l, i) => (
        <tspan key={i} x={x} dy={i === 0 ? 0 : size * lineHeight}>
          {l}
        </tspan>
      ))}
    </text>
  );
}

/** Arrowheads used by every UML view. Ids are scoped per diagram to keep exports independent. */
export function Markers({ id, p }: { id: string; p: UmlPalette }) {
  return (
    <defs>
      {/* filled: synchronous call */}
      <marker
        id={`${id}-filled`}
        viewBox="0 0 10 10"
        refX="10"
        refY="5"
        markerWidth="9"
        markerHeight="9"
        orient="auto-start-reverse"
      >
        <path d="M0,0 L10,5 L0,10 z" fill={p.stroke} />
      </marker>
      {/* open: asynchronous message, reply, dependency */}
      <marker
        id={`${id}-open`}
        viewBox="0 0 10 10"
        refX="10"
        refY="5"
        markerWidth="9"
        markerHeight="9"
        orient="auto-start-reverse"
      >
        <path d="M0,0 L10,5 L0,10" fill="none" stroke={p.stroke} strokeWidth="1.4" />
      </marker>
      <marker
        id={`${id}-filled-hl`}
        viewBox="0 0 10 10"
        refX="10"
        refY="5"
        markerWidth="9"
        markerHeight="9"
        orient="auto-start-reverse"
      >
        <path d="M0,0 L10,5 L0,10 z" fill={p.highlight} />
      </marker>
      <marker
        id={`${id}-open-hl`}
        viewBox="0 0 10 10"
        refX="10"
        refY="5"
        markerWidth="9"
        markerHeight="9"
        orient="auto-start-reverse"
      >
        <path d="M0,0 L10,5 L0,10" fill="none" stroke={p.highlight} strokeWidth="1.4" />
      </marker>
    </defs>
  );
}

/** UML stick figure; (x, y) is the top of the head. Returns its height. */
export function StickFigure({
  x,
  y,
  color,
  scale = 1,
}: {
  x: number;
  y: number;
  color: string;
  scale?: number;
}) {
  const s = scale;
  return (
    <g stroke={color} strokeWidth={1.8} fill="none" strokeLinecap="round">
      <circle cx={x} cy={y + 7 * s} r={7 * s} />
      <path d={`M${x},${y + 14 * s} v${18 * s}`} />
      <path d={`M${x - 13 * s},${y + 21 * s} h${26 * s}`} />
      <path
        d={`M${x},${y + 32 * s} l${-11 * s},${15 * s} M${x},${y + 32 * s} l${11 * s},${15 * s}`}
      />
    </g>
  );
}
export const STICK_HEIGHT = 48;

/** A cylinder (database / store) occupying the given box. */
export function Cylinder({
  x,
  y,
  w,
  h,
  fill,
  stroke,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  stroke: string;
}) {
  const ry = Math.min(8, h / 6);
  return (
    <g>
      <path
        d={`M${x},${y + ry} v${h - 2 * ry} a${w / 2},${ry} 0 0 0 ${w},0 v${-(h - 2 * ry)}`}
        fill={fill}
        stroke={stroke}
        strokeWidth={1.4}
      />
      <ellipse
        cx={x + w / 2}
        cy={y + ry}
        rx={w / 2}
        ry={ry}
        fill={fill}
        stroke={stroke}
        strokeWidth={1.4}
      />
    </g>
  );
}

/** The UML component glyph (a box with two tabs), drawn at (x, y). */
export function ComponentGlyph({ x, y, color }: { x: number; y: number; color: string }) {
  return (
    <g stroke={color} strokeWidth={1.2} fill="none">
      <rect x={x + 3} y={y} width={11} height={13} rx={1} />
      <rect x={x} y={y + 2.5} width={6} height={3} fill={color} />
      <rect x={x} y={y + 7.5} width={6} height={3} fill={color} />
    </g>
  );
}

/** A coloured left accent stripe, matching the C4 type colours used on the canvas. */
export function accent(type: ObjectType, external: boolean) {
  return colorFor(type, external);
}

/** «keyword» */
export const guillemets = (s: string) => `«${s}»`;

export function Frame({
  x,
  y,
  w,
  h,
  label,
  p,
  children,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  p: UmlPalette;
  children?: ReactNode;
}) {
  // UML frame: a rectangle with its name in a pentagon at the top-left corner.
  const tw = textWidth(label, 12) + 18;
  return (
    <g>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke={p.frame}
        strokeWidth={1.2}
        rx={2}
      />
      <path
        d={`M${x},${y} h${tw} v12 l-8,8 H${x} z`}
        fill={p.fillMuted}
        stroke={p.frame}
        strokeWidth={1.2}
      />
      <text x={x + 7} y={y + 14} fontSize={12} fontWeight={600} fill={p.text} fontFamily={FONT}>
        {label}
      </text>
      {children}
    </g>
  );
}

/** Polyline path through points. */
export const pathOf = (pts: { x: number; y: number }[]) =>
  pts
    .map((pt, i) => `${i ? 'L' : 'M'}${Math.round(pt.x * 10) / 10},${Math.round(pt.y * 10) / 10}`)
    .join(' ');

/** The point halfway along a polyline (for labels). */
export function midpoint(pts: { x: number; y: number }[]): { x: number; y: number } {
  if (pts.length < 2) return pts[0] ?? { x: 0, y: 0 };
  const segs = pts.slice(1).map((b, i) => {
    const a = pts[i]!;
    return { a, b, len: Math.hypot(b.x - a.x, b.y - a.y) };
  });
  let half = segs.reduce((n, s) => n + s.len, 0) / 2;
  for (const s of segs) {
    if (half <= s.len) {
      const t = s.len ? half / s.len : 0;
      return { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t };
    }
    half -= s.len;
  }
  return pts[pts.length - 1]!;
}

/** Size of an edge label's box, as EdgeLabel draws it (for ELK to make room). */
export function labelBox(lines: string[], size = 11) {
  return {
    w: Math.max(0, ...lines.map((l) => textWidth(l, size))) + 8,
    h: lines.length * size * 1.25 + 4,
  };
}

/** A label with a background so it stays readable over lines. */
export function EdgeLabel({
  x,
  y,
  lines,
  p,
  size = 11,
}: {
  x: number;
  y: number;
  lines: string[];
  p: UmlPalette;
  size?: number;
}) {
  if (!lines.length) return null;
  const w = Math.max(...lines.map((l) => textWidth(l, size))) + 8;
  const h = lines.length * size * 1.25 + 4;
  return (
    <g>
      <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={3} fill={p.bg} opacity={0.92} />
      <Lines x={x} y={y - h / 2 + size + 0.5} lines={lines} size={size} fill={p.textMuted} />
    </g>
  );
}
