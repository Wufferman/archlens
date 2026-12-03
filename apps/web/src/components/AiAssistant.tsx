import { useMemo, useState } from 'react';
import {
  AGENT_TASKS,
  buildAgentPrompt,
  extractJsonFromAnswer,
  toSyncSpec,
  type AgentTask,
  type SyncPlan,
} from '@archlens/model';
import { branding } from '../lib/branding';
import { client, errorMessage, mutate, toast, useStore } from '../store';
import { Button, Field, inputClass, Modal } from './ui';
import { noteValueMoment } from './Support';

type Tab = 'prompt' | 'apply' | 'connect';

async function copy(text: string, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(what);
  } catch {
    window.prompt('Copy this', text);
  }
}

function CopyBlock({ label, text, testId }: { label: string; text: string; testId?: string }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          {label}
        </span>
        <Button variant="ghost" className="!py-0 text-xs" onClick={() => copy(text)}>
          Copy
        </Button>
      </div>
      <pre
        className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-slate-950 dark:text-slate-300"
        data-testid={testId}
      >
        {text}
      </pre>
    </div>
  );
}

/** Prompt helper + MCP connection guide: lets an AI agent document a codebase into the model. */
export function AiAssistant({
  onClose,
  initialTask = 'document_codebase',
}: {
  onClose: () => void;
  initialTask?: AgentTask;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const mode = useStore((s) => s.client?.mode);
  const [tab, setTab] = useState<Tab>('prompt');
  const tabs: { key: Tab; label: string }[] = [
    { key: 'prompt', label: '1 · Prompt' },
    { key: 'apply', label: '2 · Apply answer' },
    { key: 'connect', label: 'Connect via MCP' },
  ];
  return (
    <Modal title="AI assistant" onClose={onClose} wide>
      <div className="mb-4 flex gap-1 rounded-lg bg-slate-100 p-0.5 text-sm dark:bg-slate-800">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`flex-1 rounded-md px-2 py-1 font-medium ${
              tab === t.key
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
                : 'text-slate-500'
            }`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'prompt' && (
        <PromptTab
          landscapeName={snapshot.landscape.name}
          initialTask={initialTask}
          onNext={() => setTab('apply')}
        />
      )}
      {tab === 'apply' && <ApplyTab landscapeId={snapshot.landscape.id} />}
      {tab === 'connect' && <ConnectTab local={mode === 'local'} />}
    </Modal>
  );
}

function PromptTab({
  landscapeName,
  initialTask,
  onNext,
}: {
  landscapeName: string;
  initialTask: AgentTask;
  onNext: () => void;
}) {
  const snapshot = useStore((s) => s.snapshot)!;
  const [task, setTask] = useState<AgentTask>(initialTask);
  const [withMcp, setWithMcp] = useState(false);
  const [focus, setFocus] = useState('');
  const prompt = useMemo(
    () =>
      buildAgentPrompt({
        task,
        mode: withMcp ? 'mcp' : 'paste',
        landscapeName,
        landscapeId: snapshot.landscape.id,
        currentSpec: withMcp ? undefined : toSyncSpec(snapshot),
        focus,
        productName: branding().name,
      }),
    [task, withMcp, focus, landscapeName, snapshot],
  );
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        Give this prompt to an AI coding agent that can see your repository (Claude Code, Cursor,
        Copilot…). It explains the model format and what to look for. Nothing is sent anywhere from
        here.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        {(Object.keys(AGENT_TASKS) as AgentTask[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setTask(k)}
            className={`rounded-lg border p-2.5 text-left text-sm transition ${
              task === k
                ? 'border-brand-400 bg-brand-50 dark:border-brand-700 dark:bg-brand-950/50'
                : 'border-slate-200 hover:border-slate-300 dark:border-slate-700'
            }`}
          >
            <div className="font-medium text-slate-900 dark:text-white">{AGENT_TASKS[k].title}</div>
            <div className="mt-0.5 text-xs text-slate-500">{AGENT_TASKS[k].description}</div>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="accent-[var(--brand)]"
            checked={withMcp}
            onChange={(e) => setWithMcp(e.target.checked)}
          />
          The agent is connected via MCP
        </label>
        <input
          className={`${inputClass} !w-auto flex-1`}
          placeholder="Optional focus, e.g. only the payments service"
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
          aria-label="Focus"
        />
      </div>
      <CopyBlock label="Prompt" text={prompt} testId="ai-prompt" />
      <div className="flex justify-end gap-2">
        <Button variant="primary" onClick={() => copy(prompt, 'Prompt copied')}>
          Copy prompt
        </Button>
        {!withMcp && <Button onClick={onNext}>Next: paste the answer →</Button>}
      </div>
    </div>
  );
}

function ApplyTab({ landscapeId }: { landscapeId: string }) {
  const [answer, setAnswer] = useState('');
  const [prune, setPrune] = useState(false);
  const [preview, setPreview] = useState<{ spec: unknown; plan: SyncPlan } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runPreview = async () => {
    setError(null);
    setPreview(null);
    try {
      const spec = extractJsonFromAnswer(answer);
      const r = await client().landscapes.sync(landscapeId, spec, { dryRun: true, prune });
      setPreview({ spec, plan: r.data.plan });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    const r = await mutate(() => client().landscapes.sync(landscapeId, preview.spec, { prune }));
    setBusy(false);
    if (r) {
      toast(`Applied ${r.data.plan.summary.length} change(s)`);
      noteValueMoment();
      setPreview(null);
      setAnswer('');
    }
  };

  return (
    <div className="space-y-3">
      <Field label="AI answer (JSON sync spec, Markdown fences are fine)">
        <textarea
          aria-label="AI answer"
          className={`${inputClass} min-h-40 font-mono text-xs`}
          value={answer}
          placeholder={'```json\n{ "systems": [ … ] }\n```'}
          onChange={(e) => {
            setAnswer(e.target.value);
            setPreview(null);
          }}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <input
          type="checkbox"
          className="accent-[var(--brand)]"
          checked={prune}
          onChange={(e) => {
            setPrune(e.target.checked);
            setPreview(null);
          }}
        />
        Also remove things the answer leaves out (only inside the systems and apps it lists)
      </label>
      {error && (
        <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
          {error}
        </p>
      )}
      {preview && (
        <div
          className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700"
          data-testid="sync-preview"
        >
          <div className="mb-1 font-medium">
            {preview.plan.summary.length
              ? `${preview.plan.summary.length} change(s)`
              : 'Nothing to change: the model already matches.'}
          </div>
          <ul className="max-h-48 space-y-0.5 overflow-auto font-mono text-xs">
            {preview.plan.summary.map((l, i) => (
              <li
                key={i}
                className={
                  l.startsWith('+')
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : l.startsWith('-')
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-amber-700 dark:text-amber-400'
                }
              >
                {l}
              </li>
            ))}
          </ul>
          {preview.plan.warnings.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
              {preview.plan.warnings.map((w, i) => (
                <li key={i}>⚠ {w}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button disabled={!answer.trim()} onClick={runPreview}>
          Preview changes
        </Button>
        <Button
          variant="primary"
          disabled={!preview || !preview.plan.summary.length || busy}
          onClick={apply}
        >
          Apply
        </Button>
      </div>
    </div>
  );
}

function ConnectTab({ local }: { local: boolean }) {
  const url = new URL(`${import.meta.env.BASE_URL}mcp`, window.location.href).toString();
  const name =
    branding()
      .name.toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-') || 'archlens';
  if (local) {
    return (
      <div className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
        <p>
          This is the in-browser demo, so there is no server for an agent to connect to. Use the
          prompt and “Apply answer” tabs instead. They work the same way, with you pasting the
          answer.
        </p>
        <p>
          Self-host {branding().name} (one <code>docker compose up</code>) to get an MCP endpoint at{' '}
          <code>/mcp</code> that agents can use directly.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        MCP lets an AI agent read and update this model while it works in your codebase. Tools
        include <code>get_landscape_spec</code>, <code>sync_model</code> (declarative and
        idempotent), <code>search_model</code>, <code>get_delivery</code>,{' '}
        <code>get_infrastructure</code>, <code>analyze_impact</code>, <code>resilience_report</code>{' '}
        and single-object edits. Prompts include <code>document_codebase</code>,{' '}
        <code>update_delivery</code>, <code>map_infrastructure</code> and{' '}
        <code>review_architecture</code>.
      </p>
      <CopyBlock label="MCP endpoint (Streamable HTTP)" text={url} testId="mcp-url" />
      <CopyBlock label="Claude Code" text={`claude mcp add --transport http ${name} ${url}`} />
      <CopyBlock
        label="Cursor, VS Code and other clients (mcp.json)"
        text={JSON.stringify({ mcpServers: { [name]: { url } } }, null, 2)}
      />
      <CopyBlock
        label="Clients that only start local commands (stdio, via Docker)"
        text={JSON.stringify(
          {
            mcpServers: {
              [name]: {
                command: 'docker',
                args: [
                  'compose',
                  '-f',
                  '/path/to/archlens/docker-compose.yml',
                  'exec',
                  '-T',
                  'server',
                  'node',
                  'dist/mcp.js',
                ],
              },
            },
          },
          null,
          2,
        )}
      />
      <p className="text-xs text-slate-400">
        If the server sets <code>MCP_TOKEN</code>, add the header{' '}
        <code>Authorization: Bearer &lt;token&gt;</code> in your client.
      </p>
    </div>
  );
}
