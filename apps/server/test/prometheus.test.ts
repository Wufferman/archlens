import { expect, it } from 'vitest';
import { processMetrics, Registry } from '../src/observability/prometheus';

it('writes counters, gauges and histograms in the text format', async () => {
  const r = new Registry();
  const hits = r.counter('hits_total', 'Hits');
  r.gauge('open', 'Open', (m) => m.set(3));
  const time = r.histogram('time_seconds', 'Time', [0.1, 1]);
  expect(await r.text()).toContain('hits_total 0\n');
  hits.add(2, { path: 'a"b\\c\nd' });
  time.observe(0.1, { m: 'GET' });
  time.observe(0.5, { m: 'GET' });
  time.observe(9, { m: 'GET' });
  expect(await r.text()).toBe(`# HELP hits_total Hits
# TYPE hits_total counter
hits_total{path="a\\"b\\\\c\\nd"} 2

# HELP open Open
# TYPE open gauge
open 3

# HELP time_seconds Time
# TYPE time_seconds histogram
time_seconds_bucket{le="0.1",m="GET"} 1
time_seconds_bucket{le="1",m="GET"} 2
time_seconds_bucket{le="+Inf",m="GET"} 3
time_seconds_sum{m="GET"} 9.6
time_seconds_count{m="GET"} 3
`);
});

it('measures the process', async () => {
  const r = new Registry();
  const stop = processMetrics(r);
  const text = await r.text();
  stop();
  const value = (name: string) => Number(new RegExp(`^${name} (.*)$`, 'm').exec(text)?.[1]);
  expect(value('process_resident_memory_bytes')).toBeGreaterThan(1e6);
  expect(value('nodejs_heap_size_used_bytes')).toBeGreaterThan(1e6);
  expect(value('process_cpu_seconds_total')).toBeGreaterThan(0);
  expect(value('nodejs_eventloop_lag_p99_seconds')).toBeGreaterThanOrEqual(0);
  expect(text).not.toMatch(/NaN|undefined|Infinity/);
});
