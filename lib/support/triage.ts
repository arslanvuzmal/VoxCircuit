/**
 * Case triage: priority from conversation signals, queue routing by skill, and
 * least-loaded assignment. Every decision carries its reasons so a supervisor
 * can see why a case landed where it did.
 */

import type { CasePriority } from './sla';

export interface TriageSignals {
  urgency?: string | null; // e.g. "high", "urgent", "low" from conversation analysis
  sentiment?: string | null; // e.g. "negative", "angry", "neutral"
  intent?: string | null;
  topic?: string | null;
  text?: string | null; // subject + description or summary
  customerTier?: string | null; // e.g. "vip", "enterprise"
}

export interface PriorityDecision {
  priority: CasePriority;
  reasons: string[];
}

const URGENT_TERMS = [
  'outage',
  'down',
  'not working at all',
  'cannot access',
  "can't access",
  'security',
  'breach',
  'fraud',
  'data loss',
  'emergency',
  'legal action',
];
const HIGH_TERMS = ['cancel', 'refund', 'complaint', 'charged twice', 'double charged', 'urgent'];

function has(text: string, terms: string[]): string | undefined {
  return terms.find(term => text.includes(term));
}

export function derivePriority(signals: TriageSignals): PriorityDecision {
  const reasons: string[] = [];
  const text = [signals.text, signals.intent, signals.topic]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const urgency = (signals.urgency ?? '').toLowerCase();
  const sentiment = (signals.sentiment ?? '').toLowerCase();
  const vip = ['vip', 'enterprise', 'premium'].includes((signals.customerTier ?? '').toLowerCase());

  let score = 1; // 0 LOW, 1 NORMAL, 2 HIGH, 3 URGENT
  const urgentTerm = has(text, URGENT_TERMS);
  if (urgency === 'urgent' || urgency === 'critical' || urgentTerm) {
    score = 3;
    reasons.push(urgentTerm ? `mentions "${urgentTerm}"` : `urgency marked ${urgency}`);
  } else {
    const highTerm = has(text, HIGH_TERMS);
    if (urgency === 'high' || highTerm) {
      score = 2;
      reasons.push(highTerm ? `mentions "${highTerm}"` : 'urgency marked high');
    } else if (urgency === 'low') {
      score = 0;
      reasons.push('urgency marked low');
    }
  }
  if (['negative', 'angry', 'frustrated'].includes(sentiment) && score < 3) {
    score += 1;
    reasons.push(`${sentiment} sentiment`);
  }
  if (vip && score < 3) {
    score += 1;
    reasons.push(`${signals.customerTier} customer`);
  }
  const priority = (['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const)[Math.min(score, 3)];
  if (reasons.length === 0) reasons.push('no urgency signals');
  return { priority, reasons };
}

export interface QueueOption {
  id: string;
  name: string;
  skills: string[];
  isDefault: boolean;
}

export interface RoutingDecision {
  queueId: string | null;
  reason: string;
}

/** The queue whose skills best overlap the case's tags, intent and topic. */
export function routeToQueue(
  queues: QueueOption[],
  tags: string[],
  signals: Pick<TriageSignals, 'intent' | 'topic'>
): RoutingDecision {
  const wanted = new Set(
    [...tags, signals.intent, signals.topic]
      .filter((x): x is string => Boolean(x))
      .map(x => x.toLowerCase().trim())
  );
  let best: { queue: QueueOption; matched: string[] } | null = null;
  for (const queue of queues) {
    const matched = queue.skills.filter(skill => wanted.has(skill.toLowerCase()));
    if (matched.length > 0 && (!best || matched.length > best.matched.length)) {
      best = { queue, matched };
    }
  }
  if (best) {
    return { queueId: best.queue.id, reason: `skills matched: ${best.matched.join(', ')}` };
  }
  const fallback = queues.find(q => q.isDefault);
  return fallback
    ? { queueId: fallback.id, reason: 'default queue' }
    : { queueId: null, reason: 'no matching or default queue' };
}

export interface AgentLoad {
  userId: string;
  openCases: number;
  available: boolean;
}

/** Least-loaded available agent; ties go to the lowest id for determinism. */
export function pickAssignee(agents: AgentLoad[], maxOpenCases = Infinity): string | null {
  const candidates = agents
    .filter(a => a.available && a.openCases < maxOpenCases)
    .sort((a, b) => a.openCases - b.openCases || a.userId.localeCompare(b.userId));
  return candidates[0]?.userId ?? null;
}
