import type { Followup } from '../db/repo.js';

/**
 * Push playbooks: the follow-up sequences the sales agent can choose after an offer.
 * The agent does not invent sequences; it learns which of these sells best (policy.ts).
 * Add, edit or retire playbooks here. Times are in "units": minutes in production,
 * seconds in fast test mode.
 */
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
    description: 'Interested? (10) → record (30) → expiring (30 before close)',
    steps: [
      { kind: 'interest', at: 10, from: 'offer' },
      { kind: 'record', at: 30, from: 'offer' },
      { kind: 'expiring', at: 30, from: 'deadline' },
    ],
  },
  {
    id: 'proof-urgency',
    description: 'Record (5) → expiring (30 before close)',
    steps: [
      { kind: 'record', at: 5, from: 'offer' },
      { kind: 'expiring', at: 30, from: 'deadline' },
    ],
  },
  {
    id: 'ask-early',
    description: 'Interested? (5) → expiring (15 before close)',
    steps: [
      { kind: 'interest', at: 5, from: 'offer' },
      { kind: 'expiring', at: 15, from: 'deadline' },
    ],
  },
  {
    id: 'double-urgency',
    description: 'Expiring (60 before close) → expiring (15 before close)',
    steps: [
      { kind: 'expiring', at: 60, from: 'deadline' },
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
