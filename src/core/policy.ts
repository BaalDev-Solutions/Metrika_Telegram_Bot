/**
 * Learning policy for the sales agent: Thompson sampling (a multi-armed bandit).
 *
 * Each playbook is an "arm". For every arm we keep purchases (successes) and offers
 * that ended without a purchase (failures). To choose, we draw a plausible conversion
 * rate for each arm from Beta(1 + successes, 1 + failures) and take the highest draw.
 * Arms that sell more get chosen more often; uncertain arms still get tried, so the
 * agent keeps learning as behaviour changes.
 */

export interface ArmStats {
  arm: string;
  successes: number;
  failures: number;
}

/**
 * `values` (optional) multiplies each draw, e.g. the price, so arms are compared on
 * expected revenue instead of conversion.
 */
export function chooseArm(stats: ArmStats[], random = Math.random, values?: Record<string, number>): string {
  if (stats.length === 0) throw new Error('No arms to choose from');
  let best = stats[0]!.arm;
  let bestDraw = -1;
  for (const s of stats) {
    const draw = sampleBeta(1 + s.successes, 1 + s.failures, random) * (values?.[s.arm] ?? 1);
    if (draw > bestDraw) {
      bestDraw = draw;
      best = s.arm;
    }
  }
  return best;
}

/** Share of draws in which each arm is the best: "how sure are we it is the winner". */
export function probabilityBest(
  stats: ArmStats[],
  values?: Record<string, number>,
  draws = 4000,
  random = Math.random,
): Record<string, number> {
  const wins: Record<string, number> = Object.fromEntries(stats.map((s) => [s.arm, 0]));
  for (let i = 0; i < draws; i++) wins[chooseArm(stats, random, values)]!++;
  return Object.fromEntries(Object.entries(wins).map(([k, v]) => [k, v / draws]));
}

function sampleBeta(a: number, b: number, random: () => number): number {
  const x = sampleGamma(a, random);
  const y = sampleGamma(b, random);
  return x / (x + y);
}

/** Marsaglia–Tsang gamma sampler (shape >= 1 here, since a, b >= 1). */
function sampleGamma(shape: number, random: () => number): number {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = normal(random);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = random();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function normal(random: () => number): number {
  const u = 1 - random();
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
