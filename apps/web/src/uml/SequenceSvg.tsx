import { useState } from 'react';
import type { SequenceDiagram, SequenceMessage, SequenceParticipant } from '@archlens/model';
import {
  accent,
  Cylinder,
  FONT,
  Lines,
  Markers,
  StickFigure,
  STICK_HEIGHT,
  textWidth,
  wrap,
  type UmlPalette,
} from './svg';

const PAD = 24;
const HEAD_H = 58;
const TOP = PAD + HEAD_H + 26;
const MIN_GAP = 150;
const MAX_LABEL = 320;
const SELF_W = 36;
const BAR_W = 10;

interface Row {
  m: SequenceMessage;
  y: number;
  label: string[];
  tech: string;
  number: number | null;
}

interface Bar {
  participant: string;
  from: number;
  to: number;
  level: number;
}

export interface SequenceLayout {
  width: number;
  height: number;
  x: Map<string, number>;
  boxW: Map<string, number>;
  rows: Row[];
  bars: Bar[];
  bottom: number;
}

/** Positions for every lifeline, message and activation bar. Pure: no DOM. */
export function layoutSequence(d: SequenceDiagram): SequenceLayout {
  const ps = d.participants;
  const col = new Map(ps.map((p, i) => [p.id, i]));
  const boxW = new Map(
    ps.map((p) => [p.id, Math.min(200, Math.max(112, textWidth(p.name, 13) + 30))]),
  );
  // Gaps between neighbouring lifelines, widened until every label fits over its arrow.
  const gaps = ps
    .slice(1)
    .map((p, i) => Math.max(MIN_GAP, (boxW.get(ps[i]!.id)! + boxW.get(p.id)!) / 2 + 30));
  const need = (m: SequenceMessage) =>
    Math.min(MAX_LABEL, Math.max(textWidth(m.label, 12), textWidth(m.technology, 11)) + 44);
  const sorted = [...d.messages].sort(
    (a, b) =>
      Math.abs(col.get(a.from)! - col.get(a.to)!) - Math.abs(col.get(b.from)! - col.get(b.to)!),
  );
  let selfRight = 0;
  for (const m of sorted) {
    const a = col.get(m.from)!;
    const b = col.get(m.to)!;
    if (a === b) {
      // Self-call: room to the right of the lifeline.
      if (a < gaps.length) gaps[a] = Math.max(gaps[a]!, SELF_W + need(m));
      else selfRight = Math.max(selfRight, SELF_W + need(m));
      continue;
    }
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const have = gaps.slice(lo, hi).reduce((n, g) => n + g, 0);
    const want = need(m);
    if (have < want) {
      const add = (want - have) / (hi - lo);
      for (let i = lo; i < hi; i++) gaps[i] = gaps[i]! + add;
    }
  }
  const x = new Map<string, number>();
  let cx = PAD + (ps[0] ? boxW.get(ps[0].id)! / 2 : 0);
  ps.forEach((p, i) => {
    if (i > 0) cx += gaps[i - 1]!;
    x.set(p.id, cx);
  });
  const lastHalf = ps.length ? boxW.get(ps[ps.length - 1]!.id)! / 2 : 0;
  const width = Math.ceil(cx + Math.max(lastHalf, selfRight) + PAD);

  // Rows, top to bottom.
  const rows: Row[] = [];
  let y = TOP;
  let n = 0;
  for (const m of d.messages) {
    const a = x.get(m.from)!;
    const b = x.get(m.to)!;
    const span = a === b ? MAX_LABEL : Math.max(80, Math.abs(b - a) - 24);
    const label = m.label ? wrap(m.label, Math.min(span, MAX_LABEL), 12, 2) : [];
    const number = m.reply ? null : m.step !== undefined ? m.step + 1 : ++n;
    if (number !== null && label.length) label[0] = `${number}. ${label[0]}`;
    else if (number !== null) label.push(`${number}.`);
    const textH = label.length * 15 + (m.technology ? 13 : 0);
    y += textH + 6;
    rows.push({ m, y, label, tech: m.technology, number });
    y += m.from === m.to ? 34 : 14;
  }
  // Activation bars: from a synchronous call to its reply (inferred sequences have replies).
  const bars: Bar[] = [];
  const open: { participant: string; caller: string; from: number }[] = [];
  rows.forEach((r, i) => {
    const m = r.m;
    if (m.reply) {
      for (let k = open.length - 1; k >= 0; k--) {
        const o = open[k]!;
        if (o.participant === m.from && o.caller === m.to) {
          const level = open.slice(0, k).filter((x) => x.participant === o.participant).length;
          bars.push({ participant: o.participant, from: o.from, to: i, level });
          open.splice(k, 1);
          break;
        }
      }
    } else if (!m.async && m.from !== m.to) {
      const hasReply = rows
        .slice(i + 1)
        .some((q) => q.m.reply && q.m.from === m.to && q.m.to === m.from);
      if (hasReply) open.push({ participant: m.to, caller: m.from, from: i });
    }
  });
  const bottom = y + 16;
  return { width, height: bottom + PAD, x, boxW, rows, bars, bottom };
}

function Head({
  p,
  x,
  w,
  pal,
  onOpen,
}: {
  p: SequenceParticipant;
  x: number;
  w: number;
  pal: UmlPalette;
  onOpen?: (id: string) => void;
}) {
  const color = accent(p.type, p.external);
  const name = wrap(p.name, w - 16, 13, 2);
  const common = {
    style: onOpen ? { cursor: 'pointer' } : undefined,
    onClick: onOpen ? () => onOpen(p.id) : undefined,
    'data-testid': 'uml-lifeline',
  };
  if (p.type === 'actor') {
    return (
      <g {...common}>
        <title>{`${p.name} (actor)`}</title>
        <StickFigure x={x} y={PAD - 4} color={color} scale={0.82} />
        <Lines
          x={x}
          y={PAD + STICK_HEIGHT * 0.82 + 8}
          lines={name}
          fill={pal.text}
          weight={600}
          size={12}
        />
      </g>
    );
  }
  const y = PAD;
  const h = HEAD_H - 10;
  const textY = y + h / 2 + (name.length === 1 ? 5 : -2);
  return (
    <g {...common}>
      <title>{p.name}</title>
      {p.type === 'store' ? (
        <Cylinder x={x - w / 2} y={y} w={w} h={h} fill={pal.fill} stroke={color} />
      ) : (
        <rect
          x={x - w / 2}
          y={y}
          width={w}
          height={h}
          rx={4}
          fill={p.external ? pal.fillMuted : pal.fill}
          stroke={color}
          strokeWidth={1.6}
          strokeDasharray={p.external ? '5 3' : undefined}
        />
      )}
      <Lines
        x={x}
        y={textY + (p.type === 'store' ? 4 : 0)}
        lines={name}
        fill={pal.text}
        weight={600}
      />
    </g>
  );
}

export function SequenceSvg({
  diagram,
  pal,
  onOpenObject,
  svgId = 'uml-seq',
}: {
  diagram: SequenceDiagram;
  pal: UmlPalette;
  onOpenObject?: (id: string) => void;
  svgId?: string;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const L = layoutSequence(diagram);
  const offsetAt = (participant: string, row: number, towards: number) => {
    const covering = L.bars.filter(
      (b) => b.participant === participant && b.from <= row && row <= b.to,
    );
    if (!covering.length) return 0;
    const level = Math.max(...covering.map((b) => b.level));
    return (BAR_W / 2 + level * 5) * Math.sign(towards || 1);
  };
  const hovered = hover ? L.rows.find((r) => r.m.id === hover)?.m : undefined;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={L.width}
      height={L.height}
      viewBox={`0 0 ${L.width} ${L.height}`}
      fontFamily={FONT}
      data-testid="uml-svg"
      data-kind="sequence"
    >
      <Markers id={svgId} p={pal} />
      <rect width={L.width} height={L.height} fill={pal.bg} />
      {diagram.participants.map((p) => {
        const x = L.x.get(p.id)!;
        const lit = hovered && (hovered.from === p.id || hovered.to === p.id);
        return (
          <g key={p.id}>
            <line
              x1={x}
              x2={x}
              y1={PAD + HEAD_H - 6}
              y2={L.bottom}
              stroke={lit ? pal.highlight : pal.strokeMuted}
              strokeDasharray="5 4"
              strokeWidth={lit ? 1.6 : 1.2}
            />
            <Head p={p} x={x} w={L.boxW.get(p.id)!} pal={pal} onOpen={onOpenObject} />
          </g>
        );
      })}
      {L.bars.map((b, i) => {
        const x = L.x.get(b.participant)! - BAR_W / 2 + b.level * 5;
        const y1 = L.rows[b.from]!.y;
        const y2 = L.rows[b.to]!.y;
        return (
          <rect
            key={i}
            x={x}
            y={y1}
            width={BAR_W}
            height={Math.max(8, y2 - y1)}
            fill={pal.fillMuted}
            stroke={pal.stroke}
            strokeWidth={1}
          />
        );
      })}
      {L.rows.map((r, i) => {
        const m = r.m;
        const ax = L.x.get(m.from)!;
        const bx = L.x.get(m.to)!;
        const lit = hover === m.id;
        const stroke = lit ? pal.highlight : pal.stroke;
        const marker = `url(#${svgId}-${m.async || m.reply ? 'open' : 'filled'}${lit ? '-hl' : ''})`;
        const dash = m.reply ? '6 4' : undefined;
        const textFill = m.internal ? pal.textMuted : pal.text;
        if (m.from === m.to) {
          const x0 = ax + offsetAt(m.from, i, 1);
          const d = `M${x0},${r.y} h${SELF_W} v22 H${x0 + 2}`;
          return (
            <g
              key={m.id}
              onMouseEnter={() => setHover(m.id)}
              onMouseLeave={() => setHover(null)}
              data-testid="uml-message"
            >
              <title>{[m.label, m.technology].filter(Boolean).join(' · ')}</title>
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={1.4}
                strokeDasharray={dash}
                markerEnd={marker}
              />
              <Lines
                x={ax + 8}
                y={r.y - 6 - (r.label.length - 1) * 15 - (r.tech ? 13 : 0)}
                lines={r.label}
                size={12}
                fill={textFill}
                anchor="start"
              />
              {r.tech && (
                <text x={ax + 8} y={r.y - 6} fontSize={11} fill={pal.textMuted} fontFamily={FONT}>
                  [{r.tech}]
                </text>
              )}
              <rect x={ax} y={r.y - 30} width={SELF_W + 120} height={56} fill="transparent" />
            </g>
          );
        }
        const dir = Math.sign(bx - ax);
        const x1 = ax + offsetAt(m.from, i, dir);
        const x2 = bx + offsetAt(m.to, i, -dir);
        const mid = (ax + bx) / 2;
        const labelTop = r.y - 6 - (r.label.length - 1) * 15 - (r.tech ? 13 : 0);
        return (
          <g
            key={m.id}
            onMouseEnter={() => setHover(m.id)}
            onMouseLeave={() => setHover(null)}
            data-testid="uml-message"
          >
            <title>
              {[
                r.number !== null ? `${r.number}.` : 'reply',
                m.label,
                m.technology && `[${m.technology}]`,
                m.async ? '(asynchronous)' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            </title>
            <rect
              x={Math.min(ax, bx)}
              y={labelTop - 14}
              width={Math.abs(bx - ax)}
              height={r.y - labelTop + 22}
              fill="transparent"
            />
            <line
              x1={x1}
              x2={x2}
              y1={r.y}
              y2={r.y}
              stroke={stroke}
              strokeWidth={lit ? 2 : 1.4}
              strokeDasharray={dash}
              markerEnd={marker}
            />
            {r.label.length > 0 && (
              <Lines x={mid} y={labelTop} lines={r.label} size={12} fill={textFill} />
            )}
            {r.tech && (
              <text
                x={mid}
                y={r.y - 6}
                fontSize={11}
                fill={pal.textMuted}
                textAnchor="middle"
                fontFamily={FONT}
              >
                [{r.tech}]
              </text>
            )}
          </g>
        );
      })}
      {!diagram.messages.length && (
        <text x={PAD} y={TOP + 20} fontSize={13} fill={pal.textMuted} fontFamily={FONT}>
          No messages at this level of detail.
        </text>
      )}
    </svg>
  );
}
