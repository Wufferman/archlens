/** What needs attention in the open model: broken architecture rules, and boxes the code has moved on from. */
import { useMemo } from 'react';
import { checkRules, type LandscapeSnapshot, type RuleViolation } from '@archlens/model';
import { useStore } from '../store';

let last: { key: unknown[]; found: RuleViolation[] } | null = null;

/** The model's rule violations, worked out once per change however many places show them. */
export function violationsOf(s: LandscapeSnapshot): RuleViolation[] {
  const key = [s.landscape, s.objects, s.connections, s.zones];
  if (last && key.every((k, i) => k === last!.key[i])) return last.found;
  last = { key, found: checkRules(s) };
  return last.found;
}

export function useViolations(): RuleViolation[] {
  const snapshot = useStore((s) => s.snapshot);
  return useMemo(() => (snapshot ? violationsOf(snapshot) : []), [snapshot]);
}

/** The boxes the drift check found out of date with their code, most changes first. */
export function useOutOfDate() {
  const activity = useStore((s) => s.codeActivity);
  const objects = useStore((s) => s.snapshot?.objects);
  return useMemo(
    () =>
      (objects ?? [])
        .flatMap((o) => {
          const drift = activity[o.id]?.drift;
          return drift ? [{ object: o, drift }] : [];
        })
        .sort((a, b) => b.drift - a.drift || a.object.name.localeCompare(b.object.name)),
    [activity, objects],
  );
}
