/** Colouring the boxes by something other than their type, with a legend. */
import { worstUptime, type CodeActivity, type LandscapeUptime } from '@archlens/core';
import { resolveSource, type LandscapeSnapshot, type ModelObject } from '@archlens/model';

export type ColorBy = 'type' | 'technology' | 'tag' | 'uptime' | 'code';

export const COLOR_BY: { id: ColorBy; label: string }[] = [
  { id: 'type', label: 'Type' },
  { id: 'technology', label: 'Technology' },
  { id: 'tag', label: 'Tag' },
  { id: 'uptime', label: 'Uptime' },
  { id: 'code', label: 'Code' },
];

export interface LegendEntry {
  label: string;
  color: string;
  objectIds: string[];
}

/** Told apart by most people with colour blindness too, on light and dark. */
const PALETTE = [
  '#2563eb',
  '#ea580c',
  '#059669',
  '#c026d3',
  '#ca8a04',
  '#0891b2',
  '#dc2626',
  '#7c3aed',
  '#65a30d',
  '#be185d',
];
const NONE = '#94a3b8';
const FIXED: Record<string, string> = {
  Up: '#059669',
  Degraded: '#d97706',
  Down: '#e11d48',
  Maintenance: '#0284c7',
  'Up to date': '#059669',
  'Code changed': '#0284c7',
  'Out of date': '#e11d48',
};
const UPTIME = { up: 'Up', degraded: 'Degraded', down: 'Down', maintenance: 'Maintenance' };

/** "Java 21" and "Java 17" are both Java. */
const family = (t: string) => t.replace(/[\s:@]+v?\d[\w.+-]*$/i, '').trim() || t;

/** The most common value, the first one when there is a tie. */
function mostCommon(values: string[]): string | null {
  const n = new Map<string, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * The legend for the boxes on a diagram: a group per value, the largest first; past ten groups the rest is "Other".
 * A box without a value of its own takes the most common one of what is inside it. Null: coloured by type as usual.
 */
export function legendFor(
  by: ColorBy,
  boxes: readonly ModelObject[],
  s: LandscapeSnapshot,
  code: CodeActivity,
  uptime: LandscapeUptime | null,
): LegendEntry[] | null {
  if (by === 'type') return null;
  const children = new Map<string, ModelObject[]>();
  for (const o of s.objects)
    if (o.parentId) children.set(o.parentId, [...(children.get(o.parentId) ?? []), o]);
  const within = (o: ModelObject): ModelObject[] => [
    o,
    ...(children.get(o.id) ?? []).flatMap(within),
  ];
  const spelling = new Map<string, string>();
  /** One spelling per value, whatever the capitals. */
  const same = (v: string) => {
    const key = v.toLowerCase();
    if (!spelling.has(key)) spelling.set(key, v);
    return spelling.get(key)!;
  };
  const valueOf = (o: ModelObject): string | null => {
    const inside = within(o);
    switch (by) {
      case 'technology':
        return o.technologies[0]
          ? same(family(o.technologies[0]))
          : mostCommon(
              inside.flatMap((x) => (x.technologies[0] ? [same(family(x.technologies[0]))] : [])),
            );
      case 'tag':
        return o.tags[0]
          ? same(o.tags[0])
          : mostCommon(inside.flatMap((x) => x.tags.map((t) => same(t))));
      case 'uptime': {
        const ids = new Set(inside.map((x) => x.id));
        const services = uptime?.available
          ? uptime.services.filter((x) => ids.has(x.objectId))
          : [];
        if (!services.length) return null;
        return (
          (UPTIME as Record<string, string>)[worstUptime(services.map((x) => x.status))!] ?? null
        );
      }
      case 'code': {
        if (inside.some((x) => code[x.id]?.drift)) return 'Out of date';
        if (inside.some((x) => code[x.id])) return 'Code changed';
        return inside.some((x) => resolveSource(s, x.id)) ? 'Up to date' : null;
      }
    }
  };
  const groups = new Map<string, string[]>();
  const none: string[] = [];
  for (const o of boxes) {
    const v = valueOf(o);
    if (v === null) none.push(o.id);
    else groups.set(v, [...(groups.get(v) ?? []), o.id]);
  }
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const shown = sorted.slice(0, PALETTE.length);
  const rest = sorted.slice(PALETTE.length).flatMap(([, ids]) => ids);
  const entries = shown.map(([label, objectIds], i) => ({
    label,
    color: FIXED[label] ?? PALETTE[i]!,
    objectIds,
  }));
  if (rest.length) entries.push({ label: 'Other', color: '#64748b', objectIds: rest });
  if (none.length)
    entries.push({
      label: { technology: 'None given', tag: 'No tag', uptime: 'Not watched', code: 'Not linked' }[
        by
      ],
      color: NONE,
      objectIds: none,
    });
  return entries;
}
