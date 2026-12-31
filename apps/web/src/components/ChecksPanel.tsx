import { useState } from 'react';
import {
  describeRule,
  OBJECT_TYPES,
  uuidv7,
  type ArchitectureRule,
  type LandscapeSnapshot,
  type ObjectType,
  type RuleSelector,
  type RuleViolation,
} from '@archlens/model';
import { saveRules } from '../actions';
import { useOutOfDate, useViolations } from '../lib/checks';
import { TYPE_LABELS } from '../lib/c4';
import { reviewScan, startScans } from '../lib/scans';
import { useStore } from '../store';
import { Button, inputClass } from './ui';

/**
 * Checks on the model: boxes the code has moved on from, and the landscape's architecture rules with every place
 * that breaks one.
 */
export function ChecksPanel({
  readOnly,
  onClose,
  onShow,
}: {
  readOnly: boolean;
  onClose: () => void;
  /** Show a box: select it, on a diagram it is on. */
  onShow: (objectIds: string[], connectionIds?: string[]) => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const violations = useViolations();
  const outOfDate = useOutOfDate();
  const [adding, setAdding] = useState(false);
  const rules = snapshot.landscape.rules;
  const save = (next: ArchitectureRule[]) => saveRules(next);

  return (
    <aside
      className="absolute inset-x-2 top-[38%] bottom-2 z-20 flex sm:inset-x-auto sm:top-16 sm:left-3 sm:bottom-3 sm:w-88 animate-[slidein_180ms_ease-out] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white/95 shadow-lg backdrop-blur dark:border-slate-800 dark:bg-slate-900/95"
      aria-label="Checks"
      data-testid="checks-panel"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">Checks</h2>
        <button
          type="button"
          aria-label="Close checks"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto p-3">
        {outOfDate.length > 0 && (
          <section data-testid="out-of-date">
            <div className="mb-1.5 flex items-center gap-2">
              <h3 className="flex-1 text-xs font-semibold text-slate-500">
                Out of date with the code ({outOfDate.length})
              </h3>
              {!readOnly && outOfDate.length > 1 && (
                <Button
                  className="!px-2 !py-0.5 text-xs"
                  title="Read them all again; the scans tray then offers Apply all"
                  onClick={() =>
                    void startScans(
                      snapshot.landscape.id,
                      outOfDate.map((x) => x.object.id),
                    )
                  }
                >
                  Scan all
                </Button>
              )}
            </div>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
              {outOfDate.map(({ object: o, drift }) => (
                <li key={o.id} className="flex items-center gap-2 px-2.5 py-1.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left hover:underline"
                    onClick={() => onShow([o.id])}
                    title="Show on the diagram"
                  >
                    <span className="block truncate text-sm font-medium">{o.name}</span>
                    <span className="block text-xs text-slate-500">
                      {drift} change{drift === 1 ? '' : 's'} suggested
                    </span>
                  </button>
                  <Button
                    className="shrink-0 !px-2 !py-0.5 text-xs"
                    onClick={() => reviewScan(o.id)}
                    data-testid={`review-${o.name}`}
                  >
                    Review
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h3 className="mb-1.5 text-xs font-semibold text-slate-500">Rules</h3>
          {!rules.length && !adding && (
            <p className="text-sm text-slate-500">
              Rules keep the architecture as you agreed it. Add one, and every box and line that
              breaks it is marked.
            </p>
          )}
          <ul className="space-y-2">
            {rules.map((r) => (
              <RuleRow
                key={r.id}
                rule={r}
                snapshot={snapshot}
                violations={violations.filter((v) => v.ruleId === r.id)}
                readOnly={readOnly}
                onShow={onShow}
                onChange={(next) => void save(rules.map((x) => (x.id === r.id ? next : x)))}
                onDelete={() => void save(rules.filter((x) => x.id !== r.id))}
              />
            ))}
          </ul>
          {adding && (
            <RuleForm
              snapshot={snapshot}
              onCancel={() => setAdding(false)}
              onAdd={async (r) => {
                if (await save([...rules, r])) setAdding(false);
              }}
            />
          )}
        </section>
      </div>
      {!readOnly && !adding && (
        <div className="border-t border-slate-100 p-3 dark:border-slate-800">
          <Button
            variant="primary"
            className="w-full"
            onClick={() => setAdding(true)}
            data-testid="add-rule"
          >
            + Add a rule
          </Button>
        </div>
      )}
    </aside>
  );
}

function RuleRow({
  rule,
  snapshot,
  violations,
  readOnly,
  onShow,
  onChange,
  onDelete,
}: {
  rule: ArchitectureRule;
  snapshot: LandscapeSnapshot;
  violations: RuleViolation[];
  readOnly: boolean;
  onShow: (objectIds: string[], connectionIds?: string[]) => void;
  onChange: (r: ArchitectureRule) => void;
  onDelete: () => void;
}) {
  const [all, setAll] = useState(false);
  const allowed = 'allowed' in rule ? rule.allowed : null;
  const shown = all ? violations : violations.slice(0, 5);
  const ok = !violations.length;
  return (
    <li
      className="group rounded-lg border border-slate-200 dark:border-slate-700"
      data-testid="rule"
    >
      <div className="flex items-start gap-2 px-2.5 py-2">
        <span
          className={`mt-0.5 flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white ${ok ? 'bg-emerald-600' : 'bg-rose-600'}`}
          title={ok ? 'Nothing breaks this rule' : `Broken in ${violations.length} place(s)`}
        >
          {ok ? '✓' : violations.length}
        </span>
        <span className="min-w-0 flex-1 text-sm font-medium break-words">
          {describeRule(rule, snapshot)}
        </span>
        {!readOnly && (
          <button
            type="button"
            className="rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600 dark:hover:bg-slate-800"
            aria-label="Delete this rule"
            title="Delete this rule"
            onClick={() => {
              if (confirm(`Delete the rule “${describeRule(rule, snapshot)}”?`)) onDelete();
            }}
          >
            ×
          </button>
        )}
      </div>
      {!ok && (
        <ul className="border-t border-slate-100 py-1 dark:border-slate-800">
          {shown.map((v, i) => (
            <li key={i} className="flex items-start gap-1 px-1.5">
              <button
                type="button"
                className="min-w-0 flex-1 rounded px-1 py-1 text-left text-xs text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                onClick={() => onShow(v.objectIds, v.connectionIds)}
                title="Show on the diagram"
                data-testid="violation"
              >
                {v.message}
              </button>
              {!readOnly && allowed && v.connectionIds.length === 1 && (
                <button
                  type="button"
                  className="shrink-0 rounded px-1.5 py-1 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  title="Accept this connection: the rule leaves it alone from now on"
                  onClick={() =>
                    onChange({
                      ...rule,
                      allowed: [...allowed, ...v.connectionIds],
                    } as ArchitectureRule)
                  }
                >
                  Allow
                </button>
              )}
            </li>
          ))}
          {violations.length > 5 && (
            <li className="px-2.5 py-1">
              <button
                type="button"
                className="text-xs text-brand-700 hover:underline dark:text-brand-300"
                onClick={() => setAll((v) => !v)}
              >
                {all ? 'Show fewer' : `Show all ${violations.length}`}
              </button>
            </li>
          )}
        </ul>
      )}
      {!readOnly && !!allowed?.length && (
        <div className="flex items-center gap-2 border-t border-slate-100 px-2.5 py-1 text-xs text-slate-400 dark:border-slate-800">
          <span className="flex-1">
            {allowed.length} connection{allowed.length === 1 ? '' : 's'} allowed
          </span>
          <button
            type="button"
            className="hover:underline"
            onClick={() => onChange({ ...rule, allowed: [] } as ArchitectureRule)}
          >
            Check them again
          </button>
        </div>
      )}
    </li>
  );
}

const KINDS: { kind: ArchitectureRule['kind']; label: string; hint: string }[] = [
  {
    kind: 'foreign-store',
    label: 'No app uses another system’s database',
    hint: 'Systems talk through apps. Message brokers may be shared.',
  },
  {
    kind: 'cycles',
    label: 'No circular dependencies',
    hint: 'Between systems, and between the apps of one system.',
  },
  {
    kind: 'forbid',
    label: 'One thing must not use another',
    hint: 'By tag, zone, type, or a box you pick.',
  },
  { kind: 'require', label: 'Every box has something', hint: 'A description, technology or code.' },
];

function RuleForm({
  snapshot,
  onAdd,
  onCancel,
}: {
  snapshot: LandscapeSnapshot;
  onAdd: (r: ArchitectureRule) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<'forbid' | 'require' | null>(null);
  const [from, setFrom] = useState<RuleSelector>({ by: 'tag', value: '' });
  const [to, setTo] = useState<RuleSelector>({ by: 'type', value: 'store' });
  const [field, setField] = useState<'description' | 'technology' | 'code'>('description');
  const [types, setTypes] = useState<ObjectType[]>(['system', 'app']);
  const has = (k: string) => snapshot.landscape.rules.some((r) => r.kind === k);
  const done = (s: RuleSelector) => s.by === 'any' || s.by === 'external' || !!s.value;

  return (
    <div
      className="mt-2 space-y-3 rounded-lg border-2 border-brand-200 p-3 dark:border-brand-900"
      data-testid="rule-form"
    >
      {!kind && (
        <div className="space-y-1">
          {KINDS.filter((k) => k.kind === 'forbid' || k.kind === 'require' || !has(k.kind)).map(
            (k) => (
              <button
                key={k.kind}
                type="button"
                className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                data-testid={`rule-kind-${k.kind}`}
                onClick={() => {
                  if (k.kind === 'foreign-store' || k.kind === 'cycles')
                    onAdd({ id: uuidv7(), kind: k.kind, allowed: [] });
                  else setKind(k.kind);
                }}
              >
                <span className="block text-sm font-medium">{k.label}</span>
                <span className="block text-xs text-slate-500">{k.hint}</span>
              </button>
            ),
          )}
        </div>
      )}
      {kind === 'forbid' && (
        <>
          <SelectorInput label="This" value={from} onChange={setFrom} snapshot={snapshot} />
          <SelectorInput label="must not use" value={to} onChange={setTo} snapshot={snapshot} />
        </>
      )}
      {kind === 'require' && (
        <>
          <div>
            <div className="mb-1 text-xs font-medium text-slate-500">Every</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {OBJECT_TYPES.filter((t) => field !== 'code' || t !== 'actor').map((t) => (
                <label key={t} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={types.includes(t)}
                    onChange={() =>
                      setTypes((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]))
                    }
                  />
                  {TYPE_LABELS[t]}
                </label>
              ))}
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-500">has</span>
            <select
              className={inputClass}
              value={field}
              onChange={(e) => setField(e.target.value as typeof field)}
            >
              <option value="description">a description</option>
              <option value="technology">a technology</option>
              <option value="code">its code linked</option>
            </select>
          </label>
        </>
      )}
      <div className="flex gap-2">
        {kind && (
          <Button
            variant="primary"
            data-testid="rule-save"
            disabled={kind === 'forbid' ? !done(from) || !done(to) : !types.length}
            onClick={() =>
              onAdd(
                kind === 'forbid'
                  ? { id: uuidv7(), kind, from, to, allowed: [] }
                  : { id: uuidv7(), kind, field, types },
              )
            }
          >
            Add rule
          </Button>
        )}
        <Button variant="ghost" onClick={() => (kind ? setKind(null) : onCancel())}>
          {kind ? 'Back' : 'Cancel'}
        </Button>
      </div>
    </div>
  );
}

function SelectorInput({
  label,
  value,
  onChange,
  snapshot,
}: {
  label: string;
  value: RuleSelector;
  onChange: (s: RuleSelector) => void;
  snapshot: LandscapeSnapshot;
}) {
  const tags = [...new Set(snapshot.objects.flatMap((o) => o.tags))].sort();
  const options: { value: string; label: string }[] =
    value.by === 'type'
      ? OBJECT_TYPES.map((t) => ({ value: t, label: `${TYPE_LABELS[t]}s` }))
      : value.by === 'tag'
        ? tags.map((t) => ({ value: t, label: t }))
        : value.by === 'zone'
          ? snapshot.zones.map((z) => ({ value: z.id, label: z.name }))
          : value.by === 'object'
            ? snapshot.objects
                .filter((o) => o.type !== 'component')
                .map((o) => ({ value: o.id, label: o.name }))
                .sort((a, b) => a.label.localeCompare(b.label))
            : [];
  const choice = value.by !== 'any' && value.by !== 'external';
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-slate-500">{label}</div>
      <div className="flex gap-2">
        <select
          className={inputClass}
          aria-label={`${label}: by`}
          value={value.by}
          onChange={(e) => onChange({ by: e.target.value as RuleSelector['by'], value: '' })}
        >
          <option value="tag">Tag</option>
          <option value="zone">Zone</option>
          <option value="type">Type</option>
          <option value="object">Box</option>
          <option value="external">External</option>
          <option value="any">Anything</option>
        </select>
        {choice && (
          <select
            className={inputClass}
            aria-label={`${label}: which`}
            value={value.value}
            onChange={(e) => onChange({ ...value, value: e.target.value })}
          >
            <option value="">{options.length ? 'Pick one…' : `No ${value.by}s yet`}</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
