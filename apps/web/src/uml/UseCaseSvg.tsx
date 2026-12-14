import { useState } from 'react';
import type { UseCase, UseCaseActor, UseCaseDiagram } from '@archlens/model';
import {
  accent,
  FONT,
  Frame,
  guillemets,
  Lines,
  StickFigure,
  STICK_HEIGHT,
  wrap,
  type UmlPalette,
} from './svg';

const PAD = 28;
const UC_W = 220;
const UC_H = 62;
const UC_GAP = 22;
const COL_GAP = 36;
const ACTOR_COL = 150;
const ACTOR_MIN_GAP = 96;
const BOX_W = 150;
const BOX_H = 56;

export interface UseCaseLayout {
  width: number;
  height: number;
  boundary: { x: number; y: number; w: number; h: number };
  useCases: Map<string, { x: number; y: number }>;
  actors: Map<string, { x: number; y: number; side: 'left' | 'right' }>;
}

/** Spread values so neighbours are at least `gap` apart, keeping their order and mean. */
function spread(ys: number[], gap: number, min: number): number[] {
  const out = [...ys];
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! + gap);
  const shift = out.length ? Math.max(min - out[0]!, 0) : 0;
  return out.map((y) => y + shift);
}

/** Positions: primary actors on the left, the system in the middle, secondary ones on the right. */
export function layoutUseCases(d: UseCaseDiagram): UseCaseLayout {
  const cols = d.useCases.length > 7 ? 2 : 1;
  const perCol = Math.ceil(d.useCases.length / cols) || 1;
  const left = d.actors.filter((a) => a.role === 'primary');
  const right = d.actors.filter((a) => a.role === 'secondary');
  const bx = PAD + (left.length ? ACTOR_COL : 0);
  const by = PAD;
  const innerTop = by + 44;
  const bw = cols * UC_W + (cols - 1) * COL_GAP + 2 * 36;
  const bh = Math.max(perCol * (UC_H + UC_GAP) - UC_GAP + 44 + 36, 180);
  const useCases = new Map<string, { x: number; y: number }>();
  d.useCases.forEach((u, i) => {
    const c = Math.floor(i / perCol);
    const r = i % perCol;
    useCases.set(u.id, {
      x: bx + 36 + c * (UC_W + COL_GAP) + UC_W / 2,
      y: innerTop + r * (UC_H + UC_GAP) + UC_H / 2,
    });
  });
  const place = (list: UseCaseActor[], x: number, side: 'left' | 'right') => {
    const wanted = list
      .map((a) => {
        const ys = d.links
          .filter((l) => l.actorId === a.id)
          .map((l) => useCases.get(l.useCaseId)?.y)
          .filter((y): y is number => y !== undefined);
        return { a, y: ys.length ? ys.reduce((n, y) => n + y, 0) / ys.length : by + bh / 2 };
      })
      .sort((p, q) => p.y - q.y);
    const ys = spread(
      wanted.map((w) => w.y),
      ACTOR_MIN_GAP,
      by + 40,
    );
    return wanted.map((w, i) => [w.a.id, { x, y: ys[i]!, side }] as const);
  };
  const actors = new Map([
    ...place(left, PAD + ACTOR_COL / 2 - 10, 'left'),
    ...place(right, bx + bw + ACTOR_COL / 2 + 10, 'right'),
  ]);
  const lowest = Math.max(by + bh, ...[...actors.values()].map((a) => a.y + 60));
  const width = bx + bw + (right.length ? ACTOR_COL + 10 : 0) + PAD;
  return {
    width: Math.ceil(width),
    height: Math.ceil(lowest + PAD),
    boundary: { x: bx, y: by, w: bw, h: Math.max(bh, lowest - by) },
    useCases,
    actors,
  };
}

/** Where the line from `from` towards the ellipse centre meets the ellipse. */
function onEllipse(c: { x: number; y: number }, from: { x: number; y: number }) {
  const dx = from.x - c.x;
  const dy = from.y - c.y;
  const a = UC_W / 2;
  const b = UC_H / 2;
  const t = 1 / Math.sqrt((dx / a) ** 2 + (dy / b) ** 2 || 1);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

function ActorShape({
  a,
  at,
  pal,
  lit,
  onOpen,
}: {
  a: UseCaseActor;
  at: { x: number; y: number };
  pal: UmlPalette;
  lit: boolean;
  onOpen?: (id: string) => void;
}) {
  const color = lit ? pal.highlight : accent(a.type, a.external);
  const name = wrap(a.name, ACTOR_COL - 16, 12, 2);
  const props = {
    style: onOpen ? { cursor: 'pointer' } : undefined,
    onClick: onOpen ? () => onOpen(a.id) : undefined,
    'data-testid': 'uml-actor',
  };
  if (a.type === 'actor') {
    return (
      <g {...props}>
        <title>{`${a.name} (${a.role} actor)`}</title>
        <StickFigure x={at.x} y={at.y - STICK_HEIGHT / 2 - 6} color={color} />
        <Lines
          x={at.x}
          y={at.y + STICK_HEIGHT / 2 + 10}
          lines={name}
          size={12}
          fill={pal.text}
          weight={600}
        />
      </g>
    );
  }
  return (
    <g {...props}>
      <title>{`${a.name} (${a.role} actor, system)`}</title>
      <rect
        x={at.x - BOX_W / 2}
        y={at.y - BOX_H / 2}
        width={BOX_W}
        height={BOX_H}
        rx={4}
        fill={a.external ? pal.fillMuted : pal.fill}
        stroke={color}
        strokeWidth={1.5}
      />
      <text
        x={at.x}
        y={at.y - BOX_H / 2 + 15}
        fontSize={10}
        fill={pal.textMuted}
        textAnchor="middle"
        fontFamily={FONT}
      >
        {guillemets(a.external ? 'external system' : 'system')}
      </text>
      <Lines
        x={at.x}
        y={at.y + 3}
        lines={wrap(a.name, BOX_W - 14, 12, 2)}
        size={12}
        fill={pal.text}
        weight={600}
      />
    </g>
  );
}

export function UseCaseSvg({
  diagram,
  pal,
  onOpenObject,
  onOpenUseCase,
}: {
  diagram: UseCaseDiagram;
  pal: UmlPalette;
  onOpenObject?: (id: string) => void;
  onOpenUseCase?: (u: UseCase) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const L = layoutUseCases(diagram);
  const litLink = (actorId: string, ucId: string) => hover === actorId || hover === ucId;
  const litActor = (id: string) =>
    hover === id || diagram.links.some((l) => l.actorId === id && l.useCaseId === hover);
  const litUc = (id: string) =>
    hover === id || diagram.links.some((l) => l.useCaseId === id && l.actorId === hover);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={L.width}
      height={L.height}
      viewBox={`0 0 ${L.width} ${L.height}`}
      fontFamily={FONT}
      data-testid="uml-svg"
      data-kind="usecase"
    >
      <rect width={L.width} height={L.height} fill={pal.bg} />
      <Frame
        x={L.boundary.x}
        y={L.boundary.y}
        w={L.boundary.w}
        h={L.boundary.h}
        label={diagram.subject?.name ?? 'System'}
        p={pal}
      />
      {diagram.links.map((l) => {
        const a = L.actors.get(l.actorId);
        const u = L.useCases.get(l.useCaseId);
        if (!a || !u) return null;
        const anchor = { x: a.x + (a.side === 'left' ? 18 : -18), y: a.y };
        const end = onEllipse(u, anchor);
        const lit = litLink(l.actorId, l.useCaseId);
        return (
          <line
            key={`${l.actorId}-${l.useCaseId}`}
            x1={anchor.x}
            y1={anchor.y}
            x2={end.x}
            y2={end.y}
            stroke={lit ? pal.highlight : pal.stroke}
            strokeWidth={lit ? 2 : 1.2}
          />
        );
      })}
      {diagram.useCases.map((u) => {
        const c = L.useCases.get(u.id)!;
        const lit = litUc(u.id);
        const lines = wrap(u.name, UC_W - 44, 12.5, 2);
        const clickable = onOpenUseCase && u.flowId;
        return (
          <g
            key={u.id}
            onMouseEnter={() => setHover(u.id)}
            onMouseLeave={() => setHover(null)}
            onClick={clickable ? () => onOpenUseCase(u) : undefined}
            style={clickable ? { cursor: 'pointer' } : undefined}
            data-testid="uml-usecase"
          >
            <title>
              {u.name}
              {u.description ? `\n${u.description}` : ''}
              {u.flowId ? '\nClick to open its sequence diagram' : ''}
            </title>
            <ellipse
              cx={c.x}
              cy={c.y}
              rx={UC_W / 2}
              ry={UC_H / 2}
              fill={pal.fill}
              stroke={lit ? pal.highlight : pal.stroke}
              strokeWidth={lit ? 2 : 1.4}
            />
            <Lines
              x={c.x}
              y={c.y + (lines.length === 1 ? 4.5 : -3)}
              lines={lines}
              size={12.5}
              fill={pal.text}
              weight={u.source === 'flow' ? 600 : 500}
            />
          </g>
        );
      })}
      {diagram.actors.map((a) => (
        <g key={a.id} onMouseEnter={() => setHover(a.id)} onMouseLeave={() => setHover(null)}>
          <ActorShape
            a={a}
            at={L.actors.get(a.id)!}
            pal={pal}
            lit={litActor(a.id)}
            onOpen={onOpenObject}
          />
        </g>
      ))}
      {!diagram.useCases.length && (
        <text
          x={L.boundary.x + L.boundary.w / 2}
          y={L.boundary.y + L.boundary.h / 2}
          fontSize={13}
          fill={pal.textMuted}
          textAnchor="middle"
          fontFamily={FONT}
        >
          No one uses this system yet
        </text>
      )}
    </svg>
  );
}
