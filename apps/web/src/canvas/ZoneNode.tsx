import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { Zone } from '@archlens/model';

export type ZoneNodeData = { zone: Zone; onOpen?: () => void };
export type ZoneFlowNode = Node<ZoneNodeData, 'zone'>;

/**
 * A zone on the system landscape: a coloured frame around its systems. A system in several zones sits where their
 * frames cross. Each zone keeps its own margin (see Canvas), so frames around the same boxes stay apart.
 */
function ZoneNodeInner({ data, width, height }: NodeProps<ZoneFlowNode>) {
  const { zone } = data;
  return (
    <div
      className="pointer-events-none relative h-full w-full rounded-2xl border-2"
      style={{ width, height, borderColor: `${zone.color}99`, background: `${zone.color}0f` }}
      data-testid={`zone-${zone.name}`}
    >
      <button
        type="button"
        className="nodrag nopan pointer-events-auto absolute left-3 top-1.5 max-w-[80%] truncate rounded-md px-1.5 text-xs font-semibold hover:underline"
        style={{ color: zone.color }}
        title={zone.description || `Zone ${zone.name}: click to edit`}
        onClick={(e) => {
          e.stopPropagation();
          data.onOpen?.();
        }}
      >
        {zone.name}
      </button>
    </div>
  );
}

export const ZoneNode = memo(ZoneNodeInner);
