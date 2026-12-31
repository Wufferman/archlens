import type { AuthUser } from './lib/auth';
import { createStore } from './lib/create-store';
import { applyChanges, removedRecords, type ChangeSet, type MutationResult } from '@archlens/core';
import {
  can,
  isModelError,
  type CommitEntry,
  type LandscapeSnapshot,
  type Permission,
} from '@archlens/model';
import type { AccessInfo, DataClient } from './data/client';
import type { ColorBy } from './lib/overlay';
import type { CodeActivity, LandscapeUptime, PresencePeer } from '@archlens/core';

export type Selection =
  | { kind: 'object'; id: string }
  | { kind: 'connection'; id: string }
  | { kind: 'lifted'; edgeId: string; connectionIds: string[] }
  | null;

interface UndoEntry {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

export interface Toast {
  id: number;
  kind: 'error' | 'info';
  text: string;
  /** A button on the toast, such as Review. */
  action?: { label: string; run: () => void };
}

interface State {
  client: DataClient | null;
  snapshot: LandscapeSnapshot | null;
  loading: boolean;
  loadError: string | null;
  selection: Selection;
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  busy: boolean;
  toasts: Toast[];
  flowPlay: { flowId: string; step: number } | null;
  /** The zones panel is open (on the system landscape), optionally editing one zone. */
  zonePanel: { zoneId: string | null } | null;
  /** The checks panel is open: out-of-date boxes and architecture rules. */
  checksOpen: boolean;
  /** What the boxes are coloured by. */
  colorBy: ColorBy;
  /** The legend entry whose boxes stand out, if one is picked. */
  colorFocus: string | null;
  /** A commit whose changes are drawn on the diagrams. */
  shownChanges: { commitId: string; message: string; changes: CommitEntry[] } | null;
  editingObjectId: string | null;
  /** A connection just drawn: its side panel focuses the description field once. */
  focusConnectionId: string | null;
  /** Last diagram opened, so the Diagrams tab returns to it from the delivery view. */
  lastDiagramId: string | null;
  /** The UML diagram kind last looked at, so the UML tab reopens the same kind. */
  lastUmlKind: string | null;
  theme: 'light' | 'dark';
  /**
   * On a diagram zoomed into a system or app, also draw the lines between the boxes around it
   * (off by default: they are about other systems, and clutter the one being looked at).
   */
  showOutsideLines: boolean;
  /** The one-time "buy me a coffee" card (see components/Support). */
  supportNudge: boolean;
  /** Signed-in user when the server requires sign-in (null otherwise, and in the demo). */
  user: AuthUser | null;
  /** What this person may do (from their role). */
  access: AccessInfo | null;
  /** The server has a newer build than this page (see lib/version). */
  updateAvailable: boolean;
  /** Other people (tabs) looking at the same landscape right now, this tab excluded. */
  peers: PresencePeer[];
  /** This tab as the others see it (name and colour), once connected. */
  me: PresencePeer | null;
  /** An AI agent's change is being played back here, step by step. */
  agentEditing: { step: number; total: number } | null;
  /** Objects and connections that just changed live (id → when), briefly highlighted. */
  flash: Record<string, number>;
  /** Pushes to the code of objects in this landscape (from Git webhooks), per object. */
  codeActivity: CodeActivity;
  /** What an uptime monitor (Watchkeeper, through Atrium) says about this landscape's services. */
  uptime: (LandscapeUptime & { landscapeId: string }) | null;
}

export const useStore = createStore<State>({
  client: null,
  snapshot: null,
  loading: false,
  loadError: null,
  selection: null,
  undoStack: [],
  redoStack: [],
  busy: false,
  toasts: [],
  flowPlay: null,
  zonePanel: null,
  checksOpen: false,
  colorBy: 'type',
  colorFocus: null,
  shownChanges: null,
  editingObjectId: null,
  focusConnectionId: null,
  lastDiagramId: null,
  lastUmlKind: null,
  theme: initialTheme(),
  showOutsideLines: initialShowOutsideLines(),
  supportNudge: false,
  user: null,
  access: null,
  updateAvailable: false,
  peers: [],
  me: null,
  codeActivity: {},
  uptime: null,
  agentEditing: null,
  flash: {},
});

function initialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem('archlens-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* storage unavailable */
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function initialShowOutsideLines(): boolean {
  try {
    return localStorage.getItem('archlens-outside-lines') === 'shown';
  } catch {
    return false;
  }
}

export function setShowOutsideLines(show: boolean) {
  useStore.setState({ showOutsideLines: show });
  try {
    localStorage.setItem('archlens-outside-lines', show ? 'shown' : 'hidden');
  } catch {
    /* ignore */
  }
}

export function setTheme(theme: 'light' | 'dark') {
  useStore.setState({ theme });
  try {
    localStorage.setItem('archlens-theme', theme);
  } catch {
    /* ignore */
  }
}

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
  const t = { id: ++toastId, kind, text, action };
  useStore.setState((s) => ({ toasts: [...s.toasts, t] }));
  // One with a button stays longer, to give time to use it.
  setTimeout(
    () => useStore.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) })),
    action ? 9000 : 4500,
  );
}

export function errorMessage(e: unknown): string {
  if (isModelError(e)) return e.message;
  return (e as Error)?.message ?? String(e);
}

export const client = (): DataClient => {
  const c = useStore.getState().client;
  if (!c) throw new Error('Data client not initialised');
  return c;
};

/** Counts change sets applied to the snapshot, so a slow background reload can tell it is stale. */
let applied = 0;

export async function loadLandscape(landscapeId: string, opts: { quiet?: boolean } = {}) {
  const current = useStore.getState().snapshot;
  const switching = current?.landscape.id !== landscapeId;
  if (!opts.quiet) useStore.setState({ loading: true, loadError: null });
  try {
    let snapshot;
    // A background reload must not undo a change applied while it was on its way (our own edit,
    // or a live one): read again until nothing changed in between.
    for (let attempt = 0; ; attempt++) {
      const before = applied;
      snapshot = await client().landscapes.snapshot(landscapeId);
      if (!opts.quiet || applied === before || attempt >= 3) break;
    }
    useStore.setState({
      snapshot,
      loading: false,
      ...(switching
        ? {
            undoStack: [],
            redoStack: [],
            selection: null,
            flowPlay: null,
            codeActivity: {},
            shownChanges: null,
            colorFocus: null,
          }
        : {}),
    });
    void loadCodeActivity(landscapeId);
  } catch (e) {
    // A background refresh that fails keeps what is on screen (a signed-out session is
    // handled by the client, which shows the sign-in page).
    if (opts.quiet) return;
    useStore.setState({ loading: false, loadError: errorMessage(e) });
  }
}

/** Which objects' code changed (webhooks); quietly nothing when the server cannot say. */
export async function loadCodeActivity(landscapeId: string) {
  try {
    const codeActivity = await client().git.activity(landscapeId);
    if (useStore.getState().snapshot?.landscape.id === landscapeId)
      useStore.setState({ codeActivity });
  } catch {
    /* older server, or no permission: no badges */
  }
}

export function applyChangeSet(changes: ChangeSet) {
  const s = useStore.getState().snapshot;
  if (!s) return;
  applied++;
  useStore.setState({ snapshot: applyChanges(s, changes) });
}

/** Run a mutation, apply its change set and report errors as toasts. */
export async function mutate<T>(
  fn: () => Promise<MutationResult<T>>,
): Promise<MutationResult<T> | null> {
  try {
    const r = await fn();
    applyChangeSet(r.changes);
    return r;
  } catch (e) {
    toast(errorMessage(e), 'error');
    const id = useStore.getState().snapshot?.landscape.id;
    if (id) await loadLandscape(id, { quiet: true }); // resync after a failed write
    return null;
  }
}

/**
 * Perform an undoable action. `run` does the change and returns how to undo/redo it, or null if it
 * failed (nothing is pushed then).
 */
export async function perform(
  label: string,
  run: () => Promise<{ undo: () => Promise<unknown>; redo: () => Promise<unknown> } | null>,
) {
  const entry = await run();
  if (!entry) return;
  useStore.setState((s) => ({
    undoStack: [
      ...s.undoStack.slice(-99),
      {
        label,
        undo: async () => void (await entry.undo()),
        redo: async () => void (await entry.redo()),
      },
    ],
    redoStack: [],
  }));
}

export async function undo() {
  const { undoStack, busy } = useStore.getState();
  const entry = undoStack[undoStack.length - 1];
  if (!entry || busy) return;
  useStore.setState({ busy: true, undoStack: undoStack.slice(0, -1) });
  try {
    await entry.undo();
    useStore.setState((s) => ({ redoStack: [...s.redoStack, entry] }));
    toast(`Undid: ${entry.label}`);
  } finally {
    useStore.setState({ busy: false });
  }
}

export async function redo() {
  const { redoStack, busy } = useStore.getState();
  const entry = redoStack[redoStack.length - 1];
  if (!entry || busy) return;
  useStore.setState({ busy: true, redoStack: redoStack.slice(0, -1) });
  try {
    await entry.redo();
    useStore.setState((s) => ({ undoStack: [...s.undoStack, entry] }));
    toast(`Redid: ${entry.label}`);
  } finally {
    useStore.setState({ busy: false });
  }
}

/** Records (as they were before `changes`) needed to undo a model deletion via `restore`. */
export function restorePayload(before: LandscapeSnapshot, changes: ChangeSet) {
  const removed = removedRecords(before, changes);
  const updatedFlowIds = new Set((changes.upsert.flows ?? []).map((f) => f.id));
  const flowsBefore = before.flows.filter((f) => updatedFlowIds.has(f.id));
  const updatedPipelineIds = new Set((changes.upsert.pipelines ?? []).map((p) => p.id));
  const pipelinesBefore = before.pipelines.filter((p) => updatedPipelineIds.has(p.id));
  const updatedZoneIds = new Set((changes.upsert.zones ?? []).map((z) => z.id));
  const zonesBefore = before.zones.filter((z) => updatedZoneIds.has(z.id));
  return {
    ...removed,
    zones: [...(removed.zones ?? []), ...zonesBefore],
    flows: [...(removed.flows ?? []), ...flowsBefore],
    pipelines: [...(removed.pipelines ?? []), ...pipelinesBefore],
  };
}

/** May the current person do this? (Everything until the role is known: the server decides.) */
export function useCan(permission: Permission): boolean {
  return useStore((s) => (s.access ? can(s.access.role, permission) : true));
}

/** Read the current person's role (at start, and when an admin may have changed it). */
export async function refreshAccess() {
  const c = useStore.getState().client;
  if (!c) return;
  try {
    useStore.setState({ access: await c.access() });
  } catch {
    /* keep what we had; the server still enforces roles */
  }
}
