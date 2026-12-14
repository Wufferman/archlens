import { useMemo, useState } from 'react';
import type { DeploymentDiagram, DeploymentNode } from '@archlens/model';
import { layoutNested, useAsyncLayout, type GraphNode } from './elk';
import {
  accent,
  EdgeLabel,
  FONT,
  guillemets,
  labelBox,
  Lines,
  midpoint,
  pathOf,
  textWidth,
  wrap,
  type UmlPalette,
} from './svg';

const DEPTH = 10;
const HOST_COLOR = '#0f766e';

const pathLabel = (techs: string[]) =>
  techs.length ? wrap(`«${techs.join(', ')}»`, 150, 11, 2) : [];
const artifactW = (name: string) => Math.min(220, Math.max(150, textWidth(name, 12.5) + 52));

/** Hosts nest their sub-hosts and their artifacts; external services sit outside. */
export function deploymentGraph(d: DeploymentDiagram): {
  nodes: GraphNode[];
  edges: { id: string; from: string; to: string }[];
} {
  const build = (n: DeploymentNode): GraphNode => {
    const children: GraphNode[] = [
      ...d.artifacts
        .filter((a) => a.nodeId === n.id)
        .map((a) => ({ id: a.id, w: artifactW(a.name), h: a.version ? 54 : 46 })),
      ...d.nodes.filter((c) => c.parentId === n.id).map(build),
    ];
    return {
      id: n.id,
      w: Math.max(190, textWidth(n.name, 13) + 40),
      h: 76,
      padding: [58, 22, 22, 22 + DEPTH],
      children,
    };
  };
  return {
    nodes: [
      ...d.nodes.filter((n) => !n.parentId).map(build),
      ...d.externals.map((x) => ({
        id: x.id,
        w: Math.max(160, textWidth(x.name, 13) + 40),
        h: 64,
      })),
    ],
    edges: d.paths.map((p) => {
      const lines = pathLabel(p.technologies);
      return {
        id: p.id,
        from: p.from,
        to: p.to,
        ...(lines.length ? { label: labelBox(lines) } : {}),
      };
    }),
  };
}

export function DeploymentSvg({
  diagram,
  pal,
  onOpenObject,
}: {
  diagram: DeploymentDiagram;
  pal: UmlPalette;
  onOpenObject?: (id: string) => void;
}) {
  const graph = useMemo(() => deploymentGraph(diagram), [diagram]);
  const L = useAsyncLayout(JSON.stringify(graph), () => layoutNested(graph.nodes, graph.edges));
  const [hover, setHover] = useState<string | null>(null);
  if (!L) return <div className="p-6 text-sm text-slate-500">Laying out…</div>;
  const depthOf = (n: DeploymentNode): number =>
    n.parentId ? 1 + depthOf(diagram.nodes.find((x) => x.id === n.parentId)!) : 0;
  const hosts = [...diagram.nodes].sort((a, b) => depthOf(a) - depthOf(b));
  const lit = (id: string) => hover === id;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={L.width + DEPTH}
      height={L.height + DEPTH}
      viewBox={`0 ${-DEPTH} ${L.width + DEPTH} ${L.height + DEPTH}`}
      fontFamily={FONT}
      data-testid="uml-svg"
      data-kind="deployment"
    >
      <rect y={-DEPTH} width={L.width + DEPTH} height={L.height + DEPTH} fill={pal.bg} />
      {hosts.map((n) => {
        const b = L.nodes.get(n.id);
        if (!b) return null;
        const w = b.w - DEPTH;
        const stroke = lit(n.id) ? pal.highlight : HOST_COLOR;
        const fill = depthOf(n) % 2 ? pal.fillMuted : pal.fill;
        const details = [n.technology, n.provider, n.location].filter(Boolean).join(' · ');
        return (
          <g
            key={n.id}
            onMouseEnter={() => setHover(n.id)}
            onMouseLeave={() => setHover(null)}
            data-testid="uml-node"
          >
            <title>
              {[n.name, details, n.shared ? 'shared by every environment' : '']
                .filter(Boolean)
                .join('\n')}
            </title>
            {/* UML node: a box with depth */}
            <path
              d={`M${b.x},${b.y} l${DEPTH},${-DEPTH} h${w} v${b.h} l${-DEPTH},${DEPTH}`}
              fill={pal.fillMuted}
              stroke={stroke}
              strokeWidth={1.4}
            />
            <path d={`M${b.x + w},${b.y} l${DEPTH},${-DEPTH}`} stroke={stroke} strokeWidth={1.4} />
            <rect
              x={b.x}
              y={b.y}
              width={w}
              height={b.h}
              fill={fill}
              stroke={stroke}
              strokeWidth={1.6}
              strokeDasharray={n.shared ? '6 3' : undefined}
            />
            <text x={b.x + 12} y={b.y + 19} fontSize={10.5} fill={pal.textMuted} fontFamily={FONT}>
              {guillemets(n.stereotype)}
            </text>
            <text
              x={b.x + 12}
              y={b.y + 36}
              fontSize={13}
              fontWeight={600}
              fill={pal.text}
              fontFamily={FONT}
            >
              {wrap(n.name, w - 24, 13, 1)[0]}
            </text>
            {details && (
              <text
                x={b.x + 12}
                y={b.y + 50}
                fontSize={10.5}
                fill={pal.textMuted}
                fontFamily={FONT}
              >
                {wrap(details, w - 24, 10.5, 1)[0]}
              </text>
            )}
          </g>
        );
      })}
      {diagram.paths.map((p) => {
        const pts = L.edges.get(p.id);
        if (!pts) return null;
        const on = lit(p.from) || lit(p.to);
        const lb = L.labels.get(p.id);
        const mid = lb ? { x: lb.x + lb.w / 2, y: lb.y + lb.h / 2 } : midpoint(pts);
        return (
          <g key={p.id} opacity={hover && !on ? 0.3 : 1}>
            <title>{`Communication path: ${p.technologies.join(', ') || 'unspecified'} (${p.connectionIds.length} connection${p.connectionIds.length === 1 ? '' : 's'})`}</title>
            <path
              d={pathOf(pts)}
              fill="none"
              stroke={on ? pal.highlight : pal.stroke}
              strokeWidth={on ? 2 : 1.4}
            />
            {p.technologies.length > 0 && (
              <EdgeLabel
                x={mid.x}
                y={mid.y}
                lines={pathLabel(p.technologies)}
                p={pal}
              />
            )}
          </g>
        );
      })}
      {diagram.artifacts.map((a) => {
        const b = L.nodes.get(a.id);
        if (!b) return null;
        const color = accent(a.type, false);
        return (
          <g
            key={a.id}
            onClick={onOpenObject ? () => onOpenObject(a.objectId) : undefined}
            style={onOpenObject ? { cursor: 'pointer' } : undefined}
            data-testid="uml-artifact"
          >
            <title>{`${a.name}${a.version ? ` ${a.version}` : ''}`}</title>
            <rect
              x={b.x}
              y={b.y}
              width={b.w}
              height={b.h}
              rx={2}
              fill={pal.fill}
              stroke={color}
              strokeWidth={1.4}
            />
            {/* artifact icon: a page with a folded corner */}
            <path
              d={`M${b.x + b.w - 20},${b.y + 7} h7 l4,4 v10 h-11 z M${b.x + b.w - 13},${b.y + 7} v4 h4`}
              fill="none"
              stroke={color}
              strokeWidth={1.1}
            />
            <text x={b.x + 10} y={b.y + 17} fontSize={10} fill={pal.textMuted} fontFamily={FONT}>
              {guillemets(a.type === 'store' ? 'database' : 'artifact')}
            </text>
            <Lines
              x={b.x + 10}
              y={b.y + 33}
              lines={wrap(a.name, b.w - 36, 12.5, 1)}
              size={12.5}
              fill={pal.text}
              weight={600}
              anchor="start"
            />
            {a.version && (
              <text
                x={b.x + 10}
                y={b.y + 47}
                fontSize={10.5}
                fill={pal.textMuted}
                fontFamily={FONT}
              >
                {a.version}
              </text>
            )}
          </g>
        );
      })}
      {diagram.externals.map((x) => {
        const b = L.nodes.get(x.id);
        if (!b) return null;
        return (
          <g
            key={x.id}
            onMouseEnter={() => setHover(x.id)}
            onMouseLeave={() => setHover(null)}
            onClick={onOpenObject ? () => onOpenObject(x.id) : undefined}
            style={onOpenObject ? { cursor: 'pointer' } : undefined}
            data-testid="uml-external"
          >
            <title>{`${x.name} (not on a host in this environment)`}</title>
            <rect
              x={b.x}
              y={b.y}
              width={b.w}
              height={b.h}
              rx={4}
              fill={pal.fillMuted}
              stroke={lit(x.id) ? pal.highlight : accent(x.type, true)}
              strokeWidth={1.4}
              strokeDasharray="5 3"
            />
            <text
              x={b.x + b.w / 2}
              y={b.y + 22}
              fontSize={10.5}
              fill={pal.textMuted}
              textAnchor="middle"
              fontFamily={FONT}
            >
              {guillemets('external')}
            </text>
            <Lines
              x={b.x + b.w / 2}
              y={b.y + 40}
              lines={wrap(x.name, b.w - 16, 13, 1)}
              fill={pal.text}
              weight={600}
            />
          </g>
        );
      })}
      {!diagram.nodes.length && (
        <text x={40} y={50} fontSize={13} fill={pal.textMuted} fontFamily={FONT}>
          No hosts in this environment yet. Add them on the Infrastructure tab.
        </text>
      )}
    </svg>
  );
}
