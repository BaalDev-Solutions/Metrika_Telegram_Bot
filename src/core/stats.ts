import type { Publication } from '../db/repo.js';

export interface Stats {
  wins: number;
  losses: number;
  draws: number;
  /** wins + losses (draws are excluded from the record). */
  total: number;
  /** Whole-number hit rate, rounded down. 0 when total is 0. */
  rate: number;
  /** Consecutive wins from the newest result; draws do not break it, a loss resets it. */
  run: number;
  /** Longest run of consecutive wins in these results. */
  best: number;
}

/** `resolved` must be newest first. */
export function computeStats(resolved: Pick<Publication, 'status'>[]): Stats {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const p of resolved) {
    if (p.status === 'won') wins++;
    else if (p.status === 'lost') losses++;
    else if (p.status === 'void') draws++;
  }
  let run = 0;
  for (const p of resolved) {
    if (p.status === 'won') run++;
    else if (p.status === 'lost') break;
  }
  let best = 0;
  let current = 0;
  for (const p of [...resolved].reverse()) {
    if (p.status === 'won') best = Math.max(best, ++current);
    else if (p.status === 'lost') current = 0;
  }
  const total = wins + losses;
  return { wins, losses, draws, total, rate: total ? Math.floor((wins / total) * 100) : 0, run, best };
}

/** Most results a streak ever shows. */
export const STREAK_MAX = 20;
/** Below this hit rate, a streak that ends in STREAK_RESTART_LOSSES losses starts again from zero. */
export const STREAK_RESTART_LOSSES = 3;
export const STREAK_MIN_RATE = 66;

/**
 * The streak we show: the best run of recent results, newest first (like the input).
 * - It always ends at the newest result and never has more than STREAK_MAX results.
 * - "Best" = the start that leaves us furthest above 2 wins per loss (66%); ties take the longer one.
 * - When even the best one is under STREAK_MIN_RATE and its last three results are losses,
 *   the streak restarts: nothing before that point is counted again.
 */
export function streakWindow<T extends Pick<Publication, 'status'>>(resolved: T[], max = STREAK_MAX): T[] {
  const c = [...resolved].reverse(); // oldest first
  const best = (start: number, end: number): { from: number; wins: number; losses: number } => {
    let out = { from: end + 1, wins: 0, losses: 0 };
    let score = -Infinity;
    let wins = 0;
    let losses = 0;
    for (let i = end; i >= start && end - i < max; i--) {
      if (c[i]!.status === 'won') wins++;
      else if (c[i]!.status === 'lost') losses++;
      if (wins - 2 * losses >= score) {
        score = wins - 2 * losses;
        out = { from: i, wins, losses };
      }
    }
    return out;
  };
  let start = 0;
  let lostInARow = 0; // losses at the end of the current streak (draws do not count)
  for (let i = 0; i < c.length; i++) {
    const st = c[i]!.status;
    if (st === 'won') lostInARow = 0;
    else if (st === 'lost') {
      lostInARow++;
      const b = best(start, i);
      if (lostInARow >= STREAK_RESTART_LOSSES && b.wins * 100 < STREAK_MIN_RATE * (b.wins + b.losses)) {
        start = i + 1;
        lostInARow = 0;
      }
    }
  }
  if (start >= c.length) return [];
  return c.slice(best(start, c.length - 1).from).reverse();
}
