/**
 * Metrics in Prometheus' text format: https://prometheus.io/docs/instrumenting/exposition_formats/
 * Counters, gauges and histograms with labels, and the usual ones about the process, under the names that
 * dashboards for Node.js expect.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { monitorEventLoopDelay, PerformanceObserver, performance } from 'node:perf_hooks';
import { getHeapSpaceStatistics } from 'node:v8';

type Labels = Record<string, string>;
type Kind = 'counter' | 'gauge' | 'histogram';

const escape = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const labelText = (labels: Labels) => {
  const parts = Object.entries(labels).map(([k, v]) => `${k}="${escape(v)}"`);
  return parts.length ? `{${parts.join(',')}}` : '';
};

/** A number for every combination of labels it was used with. */
export class Metric {
  private readonly values = new Map<string, number>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly kind: Kind,
    /** Runs before each scrape, to set what is only known then. */
    readonly collect?: (metric: Metric) => void | Promise<void>,
  ) {
    // One without labels is there from the start, so a graph begins at 0.
    if (kind === 'counter') this.values.set('', 0);
  }

  set(value: number, labels: Labels = {}) {
    this.values.set(labelText(labels), value);
  }
  add(by = 1, labels: Labels = {}) {
    const key = labelText(labels);
    if (key) this.values.delete('');
    this.values.set(key, (this.values.get(key) ?? 0) + by);
  }
  clear() {
    this.values.clear();
  }
  lines(): string[] {
    return [...this.values].map(([labels, v]) => `${this.name}${labels} ${v}`);
  }
}

/** How often a value was at most each of `buckets`, with the sum and number of all values. */
export class Histogram {
  readonly kind: Kind = 'histogram';
  readonly collect = undefined;
  private readonly series = new Map<string, { labels: Labels; counts: number[]; sum: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    private readonly buckets: number[],
  ) {}

  observe(value: number, labels: Labels = {}) {
    const key = labelText(labels);
    let s = this.series.get(key);
    if (!s) {
      s = { labels, counts: Array<number>(this.buckets.length + 1).fill(0), sum: 0 };
      this.series.set(key, s);
    }
    const i = this.buckets.findIndex((b) => value <= b);
    s.counts[i < 0 ? this.buckets.length : i]!++;
    s.sum += value;
  }
  lines(): string[] {
    return [...this.series].flatMap(([key, s]) => {
      let total = 0;
      const buckets = s.counts.map((n, i) => {
        total += n;
        const le = i < this.buckets.length ? String(this.buckets[i]) : '+Inf';
        return `${this.name}_bucket${labelText({ le, ...s.labels })} ${total}`;
      });
      return [...buckets, `${this.name}_sum${key} ${s.sum}`, `${this.name}_count${key} ${total}`];
    });
  }
}

export class Registry {
  readonly contentType = 'text/plain; version=0.0.4; charset=utf-8';
  private readonly metrics: (Metric | Histogram)[] = [];

  counter(name: string, help: string, collect?: Metric['collect']) {
    return this.keep(new Metric(name, help, 'counter', collect));
  }
  gauge(name: string, help: string, collect?: Metric['collect']) {
    return this.keep(new Metric(name, help, 'gauge', collect));
  }
  histogram(name: string, help: string, buckets: number[]) {
    return this.keep(new Histogram(name, help, buckets));
  }
  private keep<M extends Metric | Histogram>(metric: M): M {
    this.metrics.push(metric);
    return metric;
  }

  async text(): Promise<string> {
    await Promise.all(this.metrics.map((m) => m.collect?.(m as Metric)));
    return this.metrics
      .map((m) =>
        [`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} ${m.kind}`, ...m.lines(), ''].join('\n'),
      )
      .join('\n');
  }
}

const GC_KINDS: Record<number, string> = { 1: 'minor', 4: 'major', 8: 'incremental', 16: 'weakcb' };

/** Reads a file of Linux' /proc about this process; '' elsewhere. */
function proc(file: string): string {
  try {
    return readFileSync(`/proc/self/${file}`, 'utf8');
  } catch {
    return '';
  }
}

/** The metrics about this process itself. Returns what stops the measuring. */
export function processMetrics(registry: Registry): () => void {
  const cpu = (name: string, help: string, seconds: () => number) =>
    registry.counter(name, help, (m) => m.set(seconds()));
  const used = () => process.cpuUsage();
  cpu(
    'process_cpu_user_seconds_total',
    'Processor time in the program itself',
    () => used().user / 1e6,
  );
  cpu(
    'process_cpu_system_seconds_total',
    'Processor time in the operating system for the program',
    () => used().system / 1e6,
  );
  cpu('process_cpu_seconds_total', 'Processor time in all', () => {
    const u = used();
    return (u.user + u.system) / 1e6;
  });
  registry
    .gauge('process_start_time_seconds', 'When the process started, in seconds since 1970')
    .set(Math.round(performance.timeOrigin / 1000));
  registry.gauge('process_resident_memory_bytes', 'Memory in use', (m) =>
    m.set(process.memoryUsage.rss()),
  );
  if (process.platform === 'linux') {
    registry.gauge('process_virtual_memory_bytes', 'Virtual memory', (m) =>
      m.set(Number(/^VmSize:\s+(\d+)/m.exec(proc('status'))?.[1] ?? 0) * 1024),
    );
    registry.gauge('process_open_fds', 'Open files and connections', (m) =>
      m.set(readdirSync('/proc/self/fd').length - 1),
    );
    registry
      .gauge('process_max_fds', 'Files and connections that may be open')
      .set(Number(/^Max open files\s+(\d+)/m.exec(proc('limits'))?.[1] ?? 0));
  }

  // How long the program is kept from its next task: the first sign of a server that is too busy.
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const lag = (suffix: string, help: string, ns: () => number) =>
    registry.gauge(`nodejs_eventloop_lag_${suffix}`, help, (m) => {
      const v = ns() / 1e9;
      m.set(Number.isFinite(v) ? v : 0);
    });
  registry.gauge('nodejs_eventloop_lag_seconds', 'Event loop lag right now', async (m) => {
    const from = performance.now();
    await new Promise((resolve) => setImmediate(resolve));
    m.set((performance.now() - from) / 1000);
  });
  // An untouched measurement has the largest number there is as its lowest.
  lag('min_seconds', 'Lowest event loop lag', () => (delay.count ? delay.min : 0));
  lag('max_seconds', 'Highest event loop lag', () => delay.max);
  lag('mean_seconds', 'Average event loop lag', () => delay.mean);
  lag('stddev_seconds', 'Standard deviation of the event loop lag', () => delay.stddev);
  for (const p of [50, 90, 99])
    lag(`p${p}_seconds`, `Event loop lag, ${p}th percentile`, () => delay.percentile(p));

  const active = () => process.getActiveResourcesInfo();
  registry.gauge('nodejs_active_resources', 'What keeps the event loop going, by type', (m) => {
    m.clear();
    for (const type of active()) m.add(1, { type });
  });
  registry.gauge('nodejs_active_resources_total', 'What keeps the event loop going', (m) =>
    m.set(active().length),
  );

  const memory = (name: string, help: string, key: 'heapTotal' | 'heapUsed' | 'external') =>
    registry.gauge(name, help, (m) => m.set(process.memoryUsage()[key]));
  memory('nodejs_heap_size_total_bytes', 'Heap taken from the operating system', 'heapTotal');
  memory('nodejs_heap_size_used_bytes', 'Heap in use', 'heapUsed');
  memory('nodejs_external_memory_bytes', 'Memory outside the heap that objects hold', 'external');
  const space = (
    name: string,
    help: string,
    key: 'space_size' | 'space_used_size' | 'space_available_size',
  ) =>
    registry.gauge(`nodejs_heap_space_size_${name}_bytes`, help, (m) => {
      for (const s of getHeapSpaceStatistics())
        m.set(s[key], { space: s.space_name.replace('_space', '') });
    });
  space('total', 'Size of each part of the heap', 'space_size');
  space('used', 'Used in each part of the heap', 'space_used_size');
  space('available', 'Free in each part of the heap', 'space_available_size');

  const [major, minor, patch] = process.versions.node.split('.') as [string, string, string];
  registry
    .gauge('nodejs_version_info', 'Version of Node.js (always 1)')
    .set(1, { version: process.version, major, minor, patch });

  const gc = registry.histogram(
    'nodejs_gc_duration_seconds',
    'Time taken to free memory, by kind',
    [0.001, 0.01, 0.1, 1, 2, 5],
  );
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const kind = (e as unknown as { detail: { kind: number } }).detail.kind;
      gc.observe(e.duration / 1000, { kind: GC_KINDS[kind] ?? 'other' });
    }
  });
  observer.observe({ entryTypes: ['gc'] });
  return () => {
    observer.disconnect();
    delay.disable();
  };
}
