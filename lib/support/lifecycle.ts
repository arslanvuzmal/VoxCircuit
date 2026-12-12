/**
 * Support case lifecycle: which status changes are allowed and what each one
 * does to the SLA clocks. Pure, so the API and the sweep worker share one rule
 * set and it can be tested exhaustively.
 */

import type { BusinessCalendar } from './business-hours';
import { extendDueForPause } from './sla';

export const CASE_STATUSES = [
  'NEW',
  'OPEN',
  'PENDING_CUSTOMER',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

const ALLOWED: Record<CaseStatus, CaseStatus[]> = {
  NEW: ['OPEN', 'PENDING_CUSTOMER', 'ON_HOLD', 'RESOLVED', 'CLOSED'],
  OPEN: ['PENDING_CUSTOMER', 'ON_HOLD', 'RESOLVED', 'CLOSED'],
  PENDING_CUSTOMER: ['OPEN', 'ON_HOLD', 'RESOLVED', 'CLOSED'],
  ON_HOLD: ['OPEN', 'PENDING_CUSTOMER', 'RESOLVED', 'CLOSED'],
  RESOLVED: ['OPEN', 'CLOSED'],
  CLOSED: ['OPEN'],
};

export function canTransition(from: CaseStatus, to: CaseStatus): boolean {
  return ALLOWED[from].includes(to);
}

export function isOpenStatus(status: CaseStatus): boolean {
  return status !== 'RESOLVED' && status !== 'CLOSED';
}

export interface LifecycleSnapshot {
  status: CaseStatus;
  resolutionDueAt: Date | null;
  pausedAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  reopenCount: number;
}

export interface LifecyclePatch {
  status: CaseStatus;
  resolutionDueAt?: Date | null;
  pausedAt?: Date | null;
  resolvedAt?: Date | null;
  closedAt?: Date | null;
  reopenCount?: number;
  resolutionBreachedAt?: Date | null;
}

export type TransitionResult =
  | { ok: true; patch: LifecyclePatch; event: string }
  | { ok: false; code: 'INVALID_TRANSITION'; message: string };

/**
 * Compute the field changes for moving a case to `to` at `now`.
 *
 * - Waiting on the customer pauses the resolution clock; leaving that state
 *   extends the due date by the business time spent waiting.
 * - Reopening a resolved or closed case clears resolution times, counts the
 *   reopen and restarts the resolution clock from `reopenResolutionDueAt`.
 */
export function planTransition(
  current: LifecycleSnapshot,
  to: CaseStatus,
  now: Date,
  calendar: BusinessCalendar,
  reopenResolutionDueAt?: Date
): TransitionResult {
  if (!canTransition(current.status, to)) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      message: `A ${current.status} case cannot move to ${to}.`,
    };
  }
  const patch: LifecyclePatch = { status: to };

  if (current.pausedAt && to !== 'PENDING_CUSTOMER') {
    patch.pausedAt = null;
    if (current.resolutionDueAt) {
      patch.resolutionDueAt = extendDueForPause(
        current.resolutionDueAt,
        current.pausedAt,
        now,
        calendar
      );
    }
  }
  if (to === 'PENDING_CUSTOMER' && !current.pausedAt) patch.pausedAt = now;

  if (to === 'RESOLVED') patch.resolvedAt = now;
  if (to === 'CLOSED') {
    patch.closedAt = now;
    if (!current.resolvedAt) patch.resolvedAt = now;
  }

  let event = `CASE_${to}`;
  if (to === 'OPEN' && !isOpenStatus(current.status)) {
    event = 'CASE_REOPENED';
    patch.reopenCount = current.reopenCount + 1;
    patch.resolvedAt = null;
    patch.closedAt = null;
    patch.resolutionBreachedAt = null;
    patch.resolutionDueAt = reopenResolutionDueAt ?? current.resolutionDueAt;
  }
  return { ok: true, patch, event };
}
