import { useMemo, useState } from 'react';
import type { ComponentDiagram, UmlComponent } from '@archlens/model';
import { layoutNested, useAsyncLayout, type GraphEdge, type GraphNode } from './elk';
import {
  accent,
  ComponentGlyph,
  Cylinder,
  EdgeLabel,
  FONT,
  Frame,
  guillemets,
  labelBox,
  Lines,
  Markers,
  midpoint,
  pathOf,
  StickFigure,
  textWidth,
  wrap,
  type UmlPalette,
} from './svg';

const SCOPE = '__scope';
const IFACE = 16;
/** An interface node: the lollipop circle at the bottom, its name above it. */
const ifaceSize = (name: string) => ({
  w: Math.max(IFACE, textWidth(name, 10.5) + 6),
  h: IFACE + 16,
});
const depLabel = (label: string) => (label ? wrap(label, 150, 11, 2) : []);

const sizeOf = (c: UmlComponent) =>
  c.type === 'actor'
    ? { w: 120, h: 92 }
    : { w: Math.min(240, Math.max(170, textWidth(c.name, 13) + 56)), h: 78 };

/** The graph handed to ELK: parts (in the scope's frame), interfaces, and the lines between them. */
export function componentGraph(d: ComponentDiagram): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const inside = new Set(d.components.filter((c) => c.inside).map((c) => c.id));
  const node = (id: string, w: number, h: number): GraphNode => ({ id, w, h });
  const comps = d.components.map((c) => ({ c, n: node(c.id, sizeOf(c).w, sizeOf(c).h) }));
  const ifaces = d.interfaces.map((i) => ({
    i,
    n: node(i.id, ifaceSize(i.name).w, ifaceSize(i.name).h),
  }));
  const inScope = (id: string) => inside.has(id);
  const edges: GraphEdge[] = [
    // interface → owner, so consumer → interface → owner reads left to right
    ...d.interfaces.map((i) => ({ id: `provide:${i.id}`, from: i.id, to: i.ownerId })),
    ...d.dependencies.map((x) => {
      const lines = depLabel(x.label);
      return {
        id: `use:${x.id}`,
        from: x.from,
        to: x.to,
        ...(lines.length ? { label: labelBox(lines) } : {}),
      };
    }),
  ];
  if (!d.scope) return { nodes: [...comps.map((x) => x.n), ...ifaces.map((x) => x.n)], edges };
  const scoped: GraphNode = {
    id: SCOPE,
    w: 200,
    h: 120,
    padding: [52, 34, 30, 34],
    children: [
      ...comps.filter((x) => inScope(x.c.id)).map((x) => x.n),
      ...ifaces.filter((x) => inScope(x.i.ownerId)).map((x) => x.n),
    ],
  };
  return {
    nodes: [
      scoped,
      ...comps.filter((x) => !inScope(x.c.id)).map((x) => x.n),
      ...ifaces.filter((x) => !inScope(x.i.ownerId)).map((x) => x.n),
    ],
    edges,
  };
}

export function ComponentSvg({
  diagram,
  pal,
  onOpenObject,
  svgId = 'uml-comp',
}: {
  diagram: ComponentDiagram;
  pal: UmlPalette;
  onOpenObject?: (id: string) => void;
  svgId?: string;
}) {
  const graph = useMemo(() => componentGraph(diagram), [diagram]);
  const key = JSON.stringify(graph);
  const L = useAsyncLayout(key, () => layoutNested(graph.nodes, graph.edges));
  const [hover, setHover] = useState<string | null>(null);
  if (!L) return <div className="p-6 text-sm text-slate-500">Laying out…</div>;
  const ownerOf = (id: string) => diagram.interfaces.find((i) => i.id === id)?.ownerId;
  const near = (id: string) =>
    !hover ||
    id === hover ||
    diagram.dependencies.some(
      (x) =>
        (x.from === hover && (x.to === id || ownerOf(x.to) === id)) ||
        (x.from === id && (x.to === hover || ownerOf(x.to) === hover)),
    ) ||
    diagram.interfaces.some((i) => i.ownerId === hover && i.id === id);
  const scopeBox = L.nodes.get(SCOPE);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={L.width}
      height={L.height}
      viewBox={`0 0 ${L.width} ${L.height}`}
      fontFamily={FONT}
      data-testid="uml-svg"
      data-kind="component"
    >
      <Markers id={svgId} p={pal} />
      <rect width={L.width} height={L.height} fill={pal.bg} />
      {scopeBox && diagram.scope && (
        <Frame
          x={scopeBox.x}
          y={scopeBox.y}
          w={scopeBox.w}
          h={scopeBox.h}
          label={`${diagram.scope.type === 'system' ? 'subsystem' : 'component'} ${diagram.scope.name}`}
          p={pal}
        />
      )}
      {diagram.interfaces.map((i) => {
        const pts = L.edges.get(`provide:${i.id}`);
        if (!pts) return null;
        return (
          <path key={i.id} d={pathOf(pts)} fill="none" stroke={pal.stroke} strokeWidth={1.3} />
        );
      })}
      {diagram.dependencies.map((x) => {
        const pts = L.edges.get(`use:${x.id}`);
        if (!pts) return null;
        const lit = hover && (x.from === hover || x.to === hover || ownerOf(x.to) === hover);
        const lb = L.labels.get(`use:${x.id}`);
        const mid = lb ? { x: lb.x + lb.w / 2, y: lb.y + lb.h / 2 } : midpoint(pts);
        return (
          <g key={x.id} opacity={hover && !lit ? 0.25 : 1}>
            <title>{`${x.label || 'uses'}${x.async ? ' (asynchronous)' : ''}`}</title>
            <path
              d={pathOf(pts)}
              fill="none"
              stroke={lit ? pal.highlight : pal.stroke}
              strokeWidth={lit ? 1.8 : 1.2}
              strokeDasharray="6 4"
              markerEnd={`url(#${svgId}-open${lit ? '-hl' : ''})`}
            />
            {x.label && <EdgeLabel x={mid.x} y={mid.y} lines={depLabel(x.label)} p={pal} />}
          </g>
        );
      })}
      {diagram.interfaces.map((i) => {
        const b = L.nodes.get(i.id);
        if (!b) return null;
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h - IFACE / 2;
        return (
          <g
            key={i.id}
            opacity={near(i.id) || near(i.ownerId) ? 1 : 0.3}
            data-testid="uml-interface"
          >
            <title>{`Interface ${i.name}`}</title>
            <circle
              cx={cx}
              cy={cy}
              r={IFACE / 2}
              fill={pal.fill}
              stroke={pal.stroke}
              strokeWidth={1.5}
            />
            <text
              x={cx}
              y={cy - IFACE / 2 - 5}
              fontSize={10.5}
              fill={pal.textMuted}
              textAnchor="middle"
              fontFamily={FONT}
            >
              {i.name}
            </text>
          </g>
        );
      })}
      {diagram.components.map((c) => {
        const b = L.nodes.get(c.id);
        if (!b) return null;
        const color = hover === c.id ? pal.highlight : accent(c.type, c.external);
        const props = {
          onMouseEnter: () => setHover(c.id),
          onMouseLeave: () => setHover(null),
          onClick: onOpenObject ? () => onOpenObject(c.id) : undefined,
          style: onOpenObject ? { cursor: 'pointer' } : undefined,
          opacity: near(c.id) ? 1 : 0.35,
          'data-testid': 'uml-component',
        };
        const name = wrap(c.name, b.w - 30, 13, 2);
        if (c.type === 'actor') {
          return (
            <g key={c.id} {...props}>
              <title>{c.name}</title>
              <StickFigure x={b.x + b.w / 2} y={b.y + 4} color={color} />
              <Lines
                x={b.x + b.w / 2}
                y={b.y + 68}
                lines={name}
                size={12}
                fill={pal.text}
                weight={600}
              />
            </g>
          );
        }
        const tech = c.technologies.join(', ');
        return (
          <g key={c.id} {...props}>
            <title>{[c.name, tech].filter(Boolean).join(' · ')}</title>
            {c.type === 'store' ? (
              <Cylinder x={b.x} y={b.y} w={b.w} h={b.h} fill={pal.fill} stroke={color} />
            ) : (
              <rect
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                rx={3}
                fill={c.external ? pal.fillMuted : pal.fill}
                stroke={color}
                strokeWidth={1.6}
                strokeDasharray={c.external ? '5 3' : undefined}
              />
            )}
            {c.type !== 'store' && <ComponentGlyph x={b.x + b.w - 22} y={b.y + 8} color={color} />}
            <text
              x={b.x + b.w / 2}
              y={b.y + (c.type === 'store' ? 26 : 20)}
              fontSize={10.5}
              fill={pal.textMuted}
              textAnchor="middle"
              fontFamily={FONT}
            >
              {guillemets(c.stereotype)}
            </text>
            <Lines
              x={b.x + b.w / 2}
              y={b.y + (c.type === 'store' ? 42 : 37)}
              lines={name.slice(0, tech ? 1 : 2)}
              fill={pal.text}
              weight={600}
            />
            {tech && (
              <text
                x={b.x + b.w / 2}
                y={b.y + b.h - (c.type === 'store' ? 10 : 13)}
                fontSize={10.5}
                fill={pal.textMuted}
                textAnchor="middle"
                fontFamily={FONT}
              >
                [{wrap(tech, b.w - 24, 10.5, 1)[0]}]
              </text>
            )}
          </g>
        );
      })}
      {!diagram.components.length && (
        <text x={40} y={60} fontSize={13} fill={pal.textMuted} fontFamily={FONT}>
          Nothing inside yet.
        </text>
      )}
    </svg>
  );
}
