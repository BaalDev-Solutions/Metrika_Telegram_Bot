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
