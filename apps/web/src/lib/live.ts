import { useEffect } from 'react';
import {
  randomGuestName,
  sanitizeName,
  type ChangeSet,
  type LiveEvent,
  type PresenceLocation,
} from '@archlens/core';
import type { LiveTransport } from '../data/client';
import { applyChangeSet, loadLandscape, toast, useStore } from '../store';
import { CLIENT_ID, DISPLAY_NAME_KEY } from './client-id';
import { navigate } from './router';

const NAME_KEY = DISPLAY_NAME_KEY;
const SEND_EVERY_MS = 120;

/** The name others see for this browser when nobody is signed in. */
export function displayName(): string {
  const user = useStore.getState().user;
  if (user) return user.name;
  try {
    const saved = localStorage.getItem(NAME_KEY);
    if (saved) return saved;
    const fresh = randomGuestName();
    localStorage.setItem(NAME_KEY, fresh);
    return fresh;
  } catch {
    return randomGuestName();
  }
}

let transport: LiveTransport | null = null;
let landscapeId = '';
let connectedBefore = false;
let location: PresenceLocation = {};
let pending: ReturnType<typeof setTimeout> | null = null;

function handle(e: LiveEvent) {
  switch (e.type) {
    case 'hello':
      // A reconnect (network blip, laptop lid): fetch what we missed while away. The first
      // connection too, when the landscape was loaded before it: a change made in between (an
      // AI agent's first step, say) was never sent to us.
      if (connectedBefore || useStore.getState().snapshot?.landscape.id === landscapeId)
        void loadLandscape(landscapeId, { quiet: true });
      connectedBefore = true;
      sendNow();
      return;
    case 'changes': {
      if (e.origin === CLIENT_ID) return; // our own change, already applied
      const snapshot = useStore.getState().snapshot;
      if (!snapshot) return;
      const id = snapshot.landscape.id;
      if (e.landscapeIds.length && !e.landscapeIds.includes(id)) return;
      if (e.changes.remove.landscapes?.includes(id)) {
        toast(`${e.by ?? 'Someone'} deleted this landscape`, 'error');
        useStore.setState({ snapshot: null });
        navigate('/landscapes', { replace: true });
        return;
      }
      applyChangeSet(e.changes);
      if (e.step) showAgentStep(e.step, e.changes);
      // Drop a selection whose object or connection someone else just deleted.
      const sel = useStore.getState().selection;
      const gone = new Set([
        ...(e.changes.remove.objects ?? []),
        ...(e.changes.remove.connections ?? []),
      ]);
      if (sel && 'id' in sel && gone.has(sel.id)) useStore.setState({ selection: null });
      return;
    }
    case 'presence':
      if (e.landscapeId !== landscapeId) return;
      useStore.setState({
        peers: e.peers.filter((p) => p.clientId !== CLIENT_ID),
        me: e.peers.find((p) => p.clientId === CLIENT_ID) ?? null,
      });
      return;
  }
}

function sendNow() {
  if (pending) clearTimeout(pending);
  pending = null;
  transport?.presence(location);
}

/** Share where this tab is (view, diagram, selection, pointer). Throttled. */
export function reportPresence(update: PresenceLocation) {
  const next = { ...location, ...update };
  if (JSON.stringify(next) === JSON.stringify(location)) return;
  location = next;
  pending ??= setTimeout(sendNow, SEND_EVERY_MS);
}

function stop() {
  transport?.disconnect();
  transport = null;
  landscapeId = '';
  connectedBefore = false;
  useStore.setState({ peers: [], me: null });
}

/** Keeps a live connection open for the landscape being viewed. Mount once (in App). */
export function useLiveCollaboration() {
  const client = useStore((s) => s.client);
  const id = useStore((s) => s.snapshot?.landscape.id);
  const user = useStore((s) => s.user);
  useEffect(() => {
    if (!client || !id) return;
    transport = client.live();
    landscapeId = id;
    transport.connect(id, displayName(), handle);
    return stop;
  }, [client, id, user]);

  // Selection is shared so others can see what you are working on.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.selection === prev.selection) return;
        const sel = s.selection;
        reportPresence({ selectedId: sel && 'id' in sel ? sel.id : null });
      }),
    [],
  );
}

/** Change the name others see (guests only), and reconnect with it. */
export function renameMe(name: string) {
  const clean = sanitizeName(name);
  try {
    localStorage.setItem(NAME_KEY, clean);
  } catch {
    /* ignore */
  }
  const id = landscapeId;
  const client = useStore.getState().client;
  if (!id || !client) return;
  transport?.disconnect();
  transport = client.live();
  transport.connect(id, clean, handle);
}

let agentDone: ReturnType<typeof setTimeout> | undefined;
const FLASH_MS = 1600;

/** An AI agent's change arrives step by step: say so, and highlight what each step touched. */
function showAgentStep(step: { index: number; total: number }, changes: ChangeSet) {
  const ids = [...(changes.upsert.objects ?? []), ...(changes.upsert.connections ?? [])].map(
    (r) => r.id,
  );
  const now = Date.now();
  useStore.setState((s) => ({
    agentEditing: { step: step.index, total: step.total },
    flash: { ...s.flash, ...Object.fromEntries(ids.map((id) => [id, now])) },
  }));
  setTimeout(() => {
    useStore.setState((s) => ({
      flash: Object.fromEntries(
        Object.entries(s.flash).filter(([, t]) => Date.now() - t < FLASH_MS),
      ),
    }));
  }, FLASH_MS + 50);
  clearTimeout(agentDone);
  agentDone = setTimeout(() => useStore.setState({ agentEditing: null }), 2500);
}
