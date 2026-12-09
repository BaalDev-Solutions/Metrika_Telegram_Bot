import { Session } from 'node:inspector/promises';

/**
 * Where the bot's processor time goes, measured on the running bot for a few seconds (the owners'
 * `pnpm bot profile`). Function names and source lines only: no member data.
 *   busyPct  share of the time the bot was working (the rest it was waiting)
 *   own      our own functions by the time spent inside them, everything they call included
 *   self     the functions (ours or not) where the time was actually spent
 */
export async function cpuProfile(seconds: number): Promise<{ seconds: number; busyPct: number; own: Array<{ fn: string; pct: number }>; self: Array<{ fn: string; pct: number }> }> {
  const session = new Session();
  session.connect();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 2000 });
    await session.post('Profiler.start');
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const { profile } = await session.post('Profiler.stop');
    const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
    const samples = new Map<number, number>();
    for (const id of profile.samples ?? []) samples.set(id, (samples.get(id) ?? 0) + 1);
    const total = profile.samples?.length || 1;
    const label = (n: (typeof profile.nodes)[number]) => {
      const f = n.callFrame;
      const file = f.url.replace(/^.*\/(src|node_modules)\//, '$1/');
      return `${f.functionName || '(anonymous)'}${file ? ` ${file}:${f.lineNumber + 1}:${f.columnNumber + 1}` : ''}`;
    };
    const self = new Map<string, number>();
    const own = new Map<string, number>();
    let idle = 0;
    // Each sample counts for the function it was in (self) and once for every one of our own functions above it.
    const parents = new Map<number, number>();
    for (const n of profile.nodes) for (const c of n.children ?? []) parents.set(c, n.id);
    for (const [id, count] of samples) {
      const node = nodes.get(id)!;
      if (node.callFrame.functionName === '(idle)') {
        idle += count;
        continue;
      }
      self.set(label(node), (self.get(label(node)) ?? 0) + count);
      const seen = new Set<string>();
      for (let at: number | undefined = id; at !== undefined; at = parents.get(at)) {
        const n = nodes.get(at)!;
        if (!/\/src\//.test(n.callFrame.url) || /node_modules/.test(n.callFrame.url)) continue;
        const key = label(n);
        if (seen.has(key)) continue;
        seen.add(key);
        own.set(key, (own.get(key) ?? 0) + count);
      }
    }
    const top = (m: Map<string, number>, n: number) =>
      [...m]
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([fn, c]) => ({ fn, pct: Math.round((c / total) * 1000) / 10 }));
    return { seconds, busyPct: Math.round(((total - idle) / total) * 1000) / 10, own: top(own, 30), self: top(self, 15) };
  } finally {
    session.disconnect();
  }
}
