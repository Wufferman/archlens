import { useRef, useSyncExternalStore } from 'react';

type Change<T> = Partial<T> | ((state: T) => Partial<T>);

/**
 * State shared by components: a hook that gives what `select` takes from it, and draws the component again when
 * that is another value. Outside components: `getState`, `setState` (merges) and `subscribe`.
 */
export function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<(state: T, before: T) => void>();
  const getState = () => state;
  const subscribe = (listener: (state: T, before: T) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const setState = (change: Change<T>) => {
    const next = typeof change === 'function' ? change(state) : change;
    if (next === state) return;
    const before = state;
    state = { ...state, ...next };
    for (const listener of listeners) listener(state, before);
  };
  const useStore = <V = T>(select: (state: T) => V = (s) => s as unknown as V): V =>
    useSyncExternalStore(subscribe, () => select(state));
  return Object.assign(useStore, { getState, setState, subscribe });
}

/** For a `select` that makes a new array: keeps giving the old one while its items are the same. */
export function useSameItems<T, V>(select: (state: T) => V[]): (state: T) => V[] {
  const last = useRef<V[]>([]);
  return (state) => {
    const next = select(state);
    const same = next.length === last.current.length && next.every((v, i) => v === last.current[i]);
    return same ? last.current : (last.current = next);
  };
}
