import { expect, it } from 'vitest';
import { createStore } from '../src/lib/create-store';

it('merges changes and tells listeners, until they stop listening', () => {
  const store = createStore({ a: 1, b: 'x' });
  const seen: [number, number][] = [];
  const stop = store.subscribe((now, before) => seen.push([before.a, now.a]));
  store.setState({ a: 2 });
  store.setState((s) => ({ a: s.a + 1 }));
  store.setState((s) => s);
  expect(store.getState()).toEqual({ a: 3, b: 'x' });
  stop();
  store.setState({ a: 9 });
  expect(seen).toEqual([
    [1, 2],
    [2, 3],
  ]);
});
