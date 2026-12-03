import type { ChangeSet } from './changes';

/**
 * Live collaboration protocol, shared by the server (SSE) and the browser demo (BroadcastChannel).
 * Data changes travel as the same ChangeSets every mutation already returns; presence says who
 * else is looking at the landscape, where, and what they have selected.
 */

/** Where someone is in the app. */
export interface PresenceLocation {
  view?: 'diagrams' | 'delivery' | 'infrastructure' | 'map' | 'other';
  diagramId?: string | null;
  /** Selected object or connection id. */
  selectedId?: string | null;
  /** Pointer position on the current diagram, in diagram coordinates. */
  cursor?: { x: number; y: number } | null;
}

export interface PresencePeer extends PresenceLocation {
  clientId: string;
  name: string;
  color: string;
  picture?: string;
}

export type LiveEvent =
  | { type: 'hello'; clientId: string }
  | {
      type: 'changes';
      landscapeIds: string[];
      changes: ChangeSet;
      origin?: string;
      by?: string;
      /** An AI agent's change, played back step by step: which step of how many. */
      step?: { index: number; total: number; agent: boolean };
    }
  | { type: 'presence'; landscapeId: string; peers: PresencePeer[] };

const PALETTE = [
  '#e11d48',
  '#d97706',
  '#059669',
  '#0284c7',
  '#7c3aed',
  '#db2777',
  '#0d9488',
  '#4f46e5',
  '#ea580c',
  '#65a30d',
];

/** A stable colour for a person (same name or id, same colour on every screen). */
export function presenceColor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

/** Initials for an avatar. */
export function initialsOf(name: string): string {
  return (
    name
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('') || '?'
  );
}

const ADJECTIVES = ['Brave', 'Calm', 'Clever', 'Swift', 'Bright', 'Kind', 'Bold', 'Keen'];
const ANIMALS = ['Otter', 'Falcon', 'Badger', 'Lynx', 'Heron', 'Fox', 'Panda', 'Koala', 'Orca'];

/** A friendly name for someone who did not sign in. */
export function randomGuestName(): string {
  const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;
  return `${pick(ADJECTIVES)} ${pick(ANIMALS)}`;
}

/** Keep client-supplied presence small and well-formed. */
export function sanitizeLocation(input: unknown): PresenceLocation {
  const i = (input ?? {}) as Record<string, unknown>;
  const id = (v: unknown) => (typeof v === 'string' && v.length <= 64 ? v : null);
  const views = ['diagrams', 'delivery', 'infrastructure', 'map', 'other'] as const;
  const c = i.cursor as { x?: unknown; y?: unknown } | null | undefined;
  return {
    view: views.includes(i.view as (typeof views)[number])
      ? (i.view as PresenceLocation['view'])
      : 'other',
    diagramId: id(i.diagramId),
    selectedId: id(i.selectedId),
    cursor:
      c && Number.isFinite(c.x) && Number.isFinite(c.y)
        ? { x: Math.round(c.x as number), y: Math.round(c.y as number) }
        : null,
  };
}

export function sanitizeName(name: unknown): string {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  return n || 'Guest';
}
