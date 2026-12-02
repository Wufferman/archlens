import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { ModelObject } from '@archlens/model';
import { colorFor, TYPE_LABELS } from '../lib/c4';

export type BoundaryNodeData = { object: ModelObject };
export type BoundaryFlowNode = Node<BoundaryNodeData, 'boundary'>;

/** Dashed frame around the objects that live inside the diagram's scope (e.g. a system). */
function BoundaryNodeInner({ data, width, height }: NodeProps<BoundaryFlowNode>) {
  const color = colorFor(data.object.type, data.object.external);
  return (
    <div
      className="pointer-events-none h-full w-full rounded-xl border-2 border-dashed"
      style={{ width, height, borderColor: `${color}55`, background: `${color}08` }}
    >
      <div
        className="absolute -top-3 left-4 rounded-md bg-[var(--canvas-bg)] px-2 text-xs font-semibold"
        style={{ color }}
      >
        {data.object.name}
        <span className="ml-1.5 font-normal text-slate-400">[{TYPE_LABELS[data.object.type]}]</span>
      </div>
    </div>
  );
}

export const BoundaryNode = memo(BoundaryNodeInner);
