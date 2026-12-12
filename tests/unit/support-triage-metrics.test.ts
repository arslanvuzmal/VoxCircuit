import { describe, expect, it } from 'vitest';
import { computeSupportMetrics, type CaseMetricRecord } from '@/lib/support/metrics';
import { derivePriority, pickAssignee, routeToQueue } from '@/lib/support/triage';

describe('priority triage', () => {
  it('escalates outages and security issues to URGENT with a reason', () => {
    expect(derivePriority({ text: 'Our checkout is down since 9am' })).toEqual({
      priority: 'URGENT',
      reasons: ['mentions "down"'],
    });
    expect(derivePriority({ urgency: 'critical' }).priority).toBe('URGENT');
  });

  it('combines urgency, sentiment and customer tier', () => {
    expect(derivePriority({ text: 'I want a refund' }).priority).toBe('HIGH');
    expect(derivePriority({ text: 'question about invoices', sentiment: 'angry' })).toEqual({
      priority: 'HIGH',
      reasons: ['angry sentiment'],
    });
    expect(derivePriority({ urgency: 'low', customerTier: 'VIP' }).priority).toBe('NORMAL');
    expect(
      derivePriority({ text: 'refund', sentiment: 'negative', customerTier: 'vip' }).priority
    ).toBe('URGENT');
  });

  it('defaults to NORMAL', () => {
    expect(derivePriority({})).toEqual({ priority: 'NORMAL', reasons: ['no urgency signals'] });
  });
});

describe('queue routing and assignment', () => {
  const queues = [
    { id: 'q-billing', name: 'Billing', skills: ['billing', 'refund'], isDefault: false },
    { id: 'q-tech', name: 'Technical', skills: ['outage', 'integration', 'api'], isDefault: false },
    { id: 'q-general', name: 'General', skills: [], isDefault: true },
  ];

  it('routes by the best skill overlap', () => {
    expect(routeToQueue(queues, ['API', 'outage'], {})).toEqual({
      queueId: 'q-tech',
      reason: 'skills matched: outage, api',
    });
    expect(routeToQueue(queues, [], { intent: 'refund' }).queueId).toBe('q-billing');
  });

  it('falls back to the default queue, or none', () => {
    expect(routeToQueue(queues, ['shipping'], {})).toEqual({
      queueId: 'q-general',
      reason: 'default queue',
    });
    expect(routeToQueue(queues.slice(0, 2), ['shipping'], {}).queueId).toBeNull();
  });

  it('assigns the least-loaded available agent deterministically', () => {
    const agents = [
      { userId: 'u-b', openCases: 2, available: true },
      { userId: 'u-a', openCases: 2, available: true },
      { userId: 'u-c', openCases: 0, available: false },
    ];
    expect(pickAssignee(agents)).toBe('u-a');
    expect(pickAssignee(agents, 2)).toBeNull();
  });
});

describe('support metrics', () => {
  const t = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
  const record = (over: Partial<CaseMetricRecord>): CaseMetricRecord => ({
    status: 'RESOLVED',
    priority: 'NORMAL',
    openedAt: t(8),
    firstRespondedAt: t(9),
    resolvedAt: t(12),
    firstResponseDueAt: t(10),
    resolutionDueAt: t(16),
    firstResponseBreachedAt: null,
    resolutionBreachedAt: null,
    reopenCount: 0,
    csatScore: null,
    ...over,
  });

  it('computes compliance, medians, reopen rate, CSAT and backlog', () => {
    const cases = [
      record({ csatScore: 5 }),
      record({ firstRespondedAt: t(11), resolvedAt: t(18), csatScore: 2, reopenCount: 1 }),
      record({ status: 'OPEN', priority: 'URGENT', resolvedAt: null, resolutionDueAt: t(13) }),
      record({ status: 'NEW', priority: 'HIGH', firstRespondedAt: null, resolvedAt: null }),
    ];
    const m = computeSupportMetrics(cases, t(14));
    expect(m).toMatchObject({
      totalCases: 4,
      openCases: 2,
      backlogByPriority: { URGENT: 1, HIGH: 1, NORMAL: 0, LOW: 0 },
      breachedOpenCases: 2, // one past resolution due, one past first-response due
      firstResponseSlaCompliancePct: 66.7,
      resolutionSlaCompliancePct: 50,
      medianFirstResponseMinutes: 60,
      medianResolutionMinutes: 420,
      reopenRatePct: 50,
      csatAverage: 3.5,
      csatSatisfiedPct: 50,
      csatResponses: 2,
    });
  });

  it('returns null rather than zero when there is no data', () => {
    const m = computeSupportMetrics([], new Date());
    expect(m.firstResponseSlaCompliancePct).toBeNull();
    expect(m.csatAverage).toBeNull();
    expect(m.medianResolutionMinutes).toBeNull();
  });
});
