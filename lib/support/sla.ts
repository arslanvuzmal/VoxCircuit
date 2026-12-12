/**
 * SLA targets and live SLA state for support cases.
 *
 * Two clocks run per case: first response and resolution. Both count business
 * minutes in the policy's calendar. The resolution clock pauses while the case
 * waits on the customer, and the paused time is added back to its due date.
 */

import {
  addBusinessMinutes,
  businessMinutesBetween,
  type BusinessCalendar,
} from './business-hours';

export const CASE_PRIORITIES = ['URGENT', 'HIGH', 'NORMAL', 'LOW'] as const;
export type CasePriority = (typeof CASE_PRIORITIES)[number];

export interface SlaPolicyInput {
  firstResponseMinutes: number;
  resolutionMinutes: number;
  /** Share of the allowance after which a running clock counts as at risk. */
  atRiskPercent: number;
  calendar: BusinessCalendar;
}

export interface SlaTargets {
  firstResponseDueAt: Date;
  resolutionDueAt: Date;
}

export function computeSlaTargets(openedAt: Date, policy: SlaPolicyInput): SlaTargets {
  return {
    firstResponseDueAt: addBusinessMinutes(openedAt, policy.firstResponseMinutes, policy.calendar),
    resolutionDueAt: addBusinessMinutes(openedAt, policy.resolutionMinutes, policy.calendar),
  };
}

/** New resolution due date after a pause from `pausedAt` to `resumedAt`. */
export function extendDueForPause(
  dueAt: Date,
  pausedAt: Date,
  resumedAt: Date,
  calendar: BusinessCalendar
): Date {
  const paused = businessMinutesBetween(pausedAt, resumedAt, calendar);
  return paused === 0 ? dueAt : addBusinessMinutes(dueAt, paused, calendar);
}

export type ClockState = 'MET' | 'BREACHED' | 'AT_RISK' | 'ON_TRACK' | 'PAUSED' | 'NOT_SET';

export interface ClockStatus {
  state: ClockState;
  dueAt: Date | null;
  /** Business minutes left (negative once overdue). Null when the clock is stopped. */
  businessMinutesRemaining: number | null;
}

export interface CaseSlaSnapshot {
  openedAt: Date;
  firstResponseDueAt: Date | null;
  resolutionDueAt: Date | null;
  firstRespondedAt: Date | null;
  resolvedAt: Date | null;
  pausedAt: Date | null;
}

function clock(
  startedAt: Date,
  dueAt: Date | null,
  stoppedAt: Date | null,
  pausedAt: Date | null,
  now: Date,
  atRiskPercent: number,
  calendar: BusinessCalendar
): ClockStatus {
  if (!dueAt) return { state: 'NOT_SET', dueAt: null, businessMinutesRemaining: null };
  if (stoppedAt) {
    return {
      state: stoppedAt.getTime() <= dueAt.getTime() ? 'MET' : 'BREACHED',
      dueAt,
      businessMinutesRemaining: null,
    };
  }
  const reference = pausedAt ?? now;
  const overdue = reference.getTime() > dueAt.getTime();
  const remaining = overdue
    ? -businessMinutesBetween(dueAt, reference, calendar)
    : businessMinutesBetween(reference, dueAt, calendar);
  if (overdue) return { state: 'BREACHED', dueAt, businessMinutesRemaining: remaining };
  if (pausedAt) return { state: 'PAUSED', dueAt, businessMinutesRemaining: remaining };
  const allowance = businessMinutesBetween(startedAt, dueAt, calendar);
  const used = allowance - remaining;
  const atRisk = allowance > 0 && (used / allowance) * 100 >= atRiskPercent;
  return { state: atRisk ? 'AT_RISK' : 'ON_TRACK', dueAt, businessMinutesRemaining: remaining };
}

export interface CaseSlaStatus {
  firstResponse: ClockStatus;
  resolution: ClockStatus;
}

export function evaluateCaseSla(
  snapshot: CaseSlaSnapshot,
  now: Date,
  policy: Pick<SlaPolicyInput, 'atRiskPercent' | 'calendar'>
): CaseSlaStatus {
  return {
    firstResponse: clock(
      snapshot.openedAt,
      snapshot.firstResponseDueAt,
      snapshot.firstRespondedAt,
      null, // the first-response clock never pauses
      now,
      policy.atRiskPercent,
      policy.calendar
    ),
    resolution: clock(
      snapshot.openedAt,
      snapshot.resolutionDueAt,
      snapshot.resolvedAt,
      snapshot.pausedAt,
      now,
      policy.atRiskPercent,
      policy.calendar
    ),
  };
}

/** One priority level up, used when a resolution SLA is breached. */
export function escalatedPriority(priority: CasePriority): CasePriority {
  const index = CASE_PRIORITIES.indexOf(priority);
  return CASE_PRIORITIES[Math.max(0, index - 1)];
}
