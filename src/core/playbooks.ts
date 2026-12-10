import type { Followup } from '../db/repo.js';

/**
 * Push playbooks: the follow-up sequences the sales agent can choose after an offer.
 * The agent does not invent sequences; it learns which of these sells best (policy.ts).
 * Add, edit or retire playbooks here. Times are in "units": minutes in production,
 * seconds in fast test mode.
 * Every playbook reinforces the offer 15 to 25 units after it is posted (REINFORCE_WINDOW): the
 * sale is never left alone, and never pushed in its first minutes.
 */
export const REINFORCE_WINDOW = { from: 15, to: 25 };
export interface PlaybookStep {
  kind: Followup['kind'];
  /** Units after the offer was sent, or before its deadline. */
  at: number;
  from: 'offer' | 'deadline';
}

export interface Playbook {
  id: string;
  description: string;
  steps: PlaybookStep[];
}

export const PLAYBOOKS: Playbook[] = [
  {
    id: 'ask-proof-urgency',
    description: 'Interested? (15) → record (40) → expiring (30 before close)',
    steps: [
      { kind: 'interest', at: 15, from: 'offer' },
      { kind: 'record', at: 40, from: 'offer' },
      { kind: 'expiring', at: 30, from: 'deadline' },
    ],
  },
  {
    id: 'proof-urgency',
    description: 'Record (20) → expiring (30 before close)',
    steps: [
      { kind: 'record', at: 20, from: 'offer' },
      { kind: 'expiring', at: 30, from: 'deadline' },
    ],
  },
  {
    id: 'ask-early',
    description: 'Interested? (15) → expiring (15 before close)',
    steps: [
      { kind: 'interest', at: 15, from: 'offer' },
      { kind: 'expiring', at: 15, from: 'deadline' },
    ],
  },
  {
    id: 'double-urgency',
    description: 'Expiring (20) → expiring (15 before close)',
    steps: [
      { kind: 'expiring', at: 20, from: 'offer' },
      { kind: 'expiring', at: 15, from: 'deadline' },
    ],
  },
];

/** Absolute send times for a playbook, dropping steps outside the offer window. */
export function scheduleTimes(pb: Playbook, sentAt: number, deadline: number, unitMs: number): Array<{ kind: Followup['kind']; at: number }> {
  return pb.steps
    .map((s) => ({ kind: s.kind, at: s.from === 'offer' ? sentAt + s.at * unitMs : deadline - s.at * unitMs }))
    .filter((s) => s.at > sentAt && s.at < deadline)
    .sort((a, b) => a.at - b.at);
}
