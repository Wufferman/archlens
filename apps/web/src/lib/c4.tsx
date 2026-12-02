import type { ObjectType } from '@archlens/model';

/** One accent colour per C4 type, used in nodes, the model tree and the legend. */
export const TYPE_COLORS: Record<ObjectType, string> = {
  actor: '#7c3aed',
  system: '#2563eb',
  app: '#0891b2',
  store: '#059669',
  component: '#d97706',
};
export const EXTERNAL_COLOR = '#94a3b8';

export const TYPE_LABELS: Record<ObjectType, string> = {
  actor: 'Actor',
  system: 'System',
  app: 'App',
  store: 'Store',
  component: 'Component',
};

export function colorFor(type: ObjectType, external = false) {
  return external ? EXTERNAL_COLOR : TYPE_COLORS[type];
}

export function TypeIcon({
  type,
  size = 14,
  color,
}: {
  type: ObjectType;
  size?: number;
  color?: string;
}) {
  const c = color ?? 'currentColor';
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: c,
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (type) {
    case 'actor':
      return (
        <svg {...common}>
          <circle cx="12" cy="7" r="4" />
          <path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8" />
        </svg>
      );
    case 'system':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M3 9h18" />
        </svg>
      );
    case 'app':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m8 10 2 2-2 2M13 14h3" />
        </svg>
      );
    case 'store':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="6" rx="8" ry="3" />
          <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </svg>
      );
    case 'component':
      return (
        <svg {...common}>
          <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" />
          <path d="M12 12 4 7.5M12 12l8-4.5M12 12v9" />
        </svg>
      );
  }
}
