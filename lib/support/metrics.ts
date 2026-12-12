/**
 * Support quality reporting: SLA compliance, response and resolution times,
 * reopen rate, CSAT and the live backlog. Computed only from recorded case
 * data; metrics with no data are null rather than zero.
 */

import type { CasePriority } from './sla';
import type { CaseStatus } from './lifecycle';
import { isOpenStatus } from './lifecycle';

export interface CaseMetricRecord {
  status: CaseStatus;
  priority: CasePriority;
  openedAt: Date;
  firstRespondedAt: Date | null;
  resolvedAt: Date | null;
  firstResponseDueAt: Date | null;
  resolutionDueAt: Date | null;
  firstResponseBreachedAt: Date | null;
  resolutionBreachedAt: Date | null;
  reopenCount: number;
  csatScore: number | null; // 1..5
}

export interface SupportMetrics {
  totalCases: number;
  openCases: number;
  backlogByPriority: Record<CasePriority, number>;
  breachedOpenCases: number;
  firstResponseSlaCompliancePct: number | null;
  resolutionSlaCompliancePct: number | null;
  medianFirstResponseMinutes: number | null;
  medianResolutionMinutes: number | null;
  reopenRatePct: number | null;
  csatAverage: number | null;
  csatSatisfiedPct: number | null; // share of 4 and 5 scores
  csatResponses: number;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pct(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((part / whole) * 1000) / 10;
}

const minutes = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 60_000);

export function computeSupportMetrics(cases: CaseMetricRecord[], now: Date): SupportMetrics {
  const open = cases.filter(c => isOpenStatus(c.status));
  const backlogByPriority: Record<CasePriority, number> = { URGENT: 0, HIGH: 0, NORMAL: 0, LOW: 0 };
  for (const c of open) backlogByPriority[c.priority] += 1;

  const responded = cases.filter(c => c.firstRespondedAt && c.firstResponseDueAt);
  const frMet = responded.filter(c => c.firstRespondedAt! <= c.firstResponseDueAt!).length;
  const resolved = cases.filter(c => c.resolvedAt && c.resolutionDueAt);
  const resMet = resolved.filter(
    c => c.resolvedAt! <= c.resolutionDueAt! && !c.resolutionBreachedAt
  ).length;

  const breachedOpen = open.filter(
    c =>
      c.firstResponseBreachedAt ||
      c.resolutionBreachedAt ||
      (!c.firstRespondedAt && c.firstResponseDueAt && c.firstResponseDueAt < now) ||
      (c.resolutionDueAt && c.resolutionDueAt < now)
  ).length;

  const everResolved = cases.filter(c => c.resolvedAt || c.reopenCount > 0);
  const reopened = everResolved.filter(c => c.reopenCount > 0).length;

  const scores = cases.map(c => c.csatScore).filter((s): s is number => s !== null);
  const csatAverage =
    scores.length === 0
      ? null
      : Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100;

  return {
    totalCases: cases.length,
    openCases: open.length,
    backlogByPriority,
    breachedOpenCases: breachedOpen,
    firstResponseSlaCompliancePct: pct(frMet, responded.length),
    resolutionSlaCompliancePct: pct(resMet, resolved.length),
    medianFirstResponseMinutes: median(
      cases.filter(c => c.firstRespondedAt).map(c => minutes(c.openedAt, c.firstRespondedAt!))
    ),
    medianResolutionMinutes: median(
      cases.filter(c => c.resolvedAt).map(c => minutes(c.openedAt, c.resolvedAt!))
    ),
    reopenRatePct: pct(reopened, everResolved.length),
    csatAverage,
    csatSatisfiedPct: pct(scores.filter(s => s >= 4).length, scores.length),
    csatResponses: scores.length,
  };
}
