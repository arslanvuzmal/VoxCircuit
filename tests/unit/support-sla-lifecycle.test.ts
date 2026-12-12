import { describe, expect, it } from 'vitest';
import { standardCalendar } from '@/lib/support/business-hours';
import { canTransition, planTransition, type LifecycleSnapshot } from '@/lib/support/lifecycle';
import {
  computeSlaTargets,
  escalatedPriority,
  evaluateCaseSla,
  extendDueForPause,
} from '@/lib/support/sla';

const calendar = standardCalendar('Europe/Budapest');
const policy = { firstResponseMinutes: 60, resolutionMinutes: 480, atRiskPercent: 80, calendar };
const at = (iso: string) => new Date(iso);
const opened = at('2026-12-11T09:00:00Z'); // Friday 10:00 local

describe('SLA targets and clocks', () => {
  it('computes due dates in business time', () => {
    const t = computeSlaTargets(opened, policy);
    expect(t.firstResponseDueAt.toISOString()).toBe('2026-12-11T10:00:00.000Z');
    // 480 business minutes: 7h left on Friday, 1h on Monday -> Monday 10:00 local
    expect(t.resolutionDueAt.toISOString()).toBe('2026-12-14T09:00:00.000Z');
  });

  it('reports on-track, at-risk, breached, met and paused clocks', () => {
    const t = computeSlaTargets(opened, policy);
    const snap = {
      openedAt: opened,
      ...t,
      firstRespondedAt: null,
      resolvedAt: null,
      pausedAt: null,
    };
    expect(evaluateCaseSla(snap, at('2026-12-11T09:20:00Z'), policy).firstResponse.state).toBe(
      'ON_TRACK'
    );
    const risky = evaluateCaseSla(snap, at('2026-12-11T09:50:00Z'), policy).firstResponse;
    expect(risky.state).toBe('AT_RISK');
    expect(risky.businessMinutesRemaining).toBe(10);
    const late = evaluateCaseSla(snap, at('2026-12-11T10:30:00Z'), policy).firstResponse;
    expect(late).toMatchObject({ state: 'BREACHED', businessMinutesRemaining: -30 });

    const answered = { ...snap, firstRespondedAt: at('2026-12-11T09:45:00Z') };
    expect(evaluateCaseSla(answered, at('2026-12-15T00:00:00Z'), policy).firstResponse.state).toBe(
      'MET'
    );
    const paused = { ...snap, pausedAt: at('2026-12-11T12:00:00Z') };
    expect(evaluateCaseSla(paused, at('2026-12-20T00:00:00Z'), policy).resolution.state).toBe(
      'PAUSED'
    );
  });

  it('extends the due date by business time spent waiting on the customer', () => {
    const due = at('2026-12-14T09:00:00Z');
    // paused Friday 15:00Z (16:00 local) to Monday 09:00Z: 1h on Friday + 1h on Monday
    expect(
      extendDueForPause(
        due,
        at('2026-12-11T15:00:00Z'),
        at('2026-12-14T09:00:00Z'),
        calendar
      ).toISOString()
    ).toBe('2026-12-14T11:00:00.000Z');
  });

  it('escalates one priority level, capped at URGENT', () => {
    expect(escalatedPriority('LOW')).toBe('NORMAL');
    expect(escalatedPriority('HIGH')).toBe('URGENT');
    expect(escalatedPriority('URGENT')).toBe('URGENT');
  });
});

describe('case lifecycle', () => {
  const base: LifecycleSnapshot = {
    status: 'OPEN',
    resolutionDueAt: at('2026-12-14T09:00:00Z'),
    pausedAt: null,
    resolvedAt: null,
    closedAt: null,
    reopenCount: 0,
  };

  it('allows only defined transitions', () => {
    expect(canTransition('NEW', 'OPEN')).toBe(true);
    expect(canTransition('RESOLVED', 'PENDING_CUSTOMER')).toBe(false);
    const bad = planTransition({ ...base, status: 'CLOSED' }, 'RESOLVED', opened, calendar);
    expect(bad).toMatchObject({ ok: false, code: 'INVALID_TRANSITION' });
  });

  it('pauses and resumes the resolution clock', () => {
    const pause = planTransition(base, 'PENDING_CUSTOMER', at('2026-12-11T15:00:00Z'), calendar);
    expect(pause).toMatchObject({ ok: true, patch: { pausedAt: at('2026-12-11T15:00:00Z') } });

    const resume = planTransition(
      { ...base, status: 'PENDING_CUSTOMER', pausedAt: at('2026-12-11T15:00:00Z') },
      'OPEN',
      at('2026-12-14T09:00:00Z'),
      calendar
    );
    expect(resume.ok && resume.patch).toMatchObject({
      pausedAt: null,
      resolutionDueAt: at('2026-12-14T11:00:00Z'),
    });
  });

  it('records resolution and closure times', () => {
    const now = at('2026-12-11T12:00:00Z');
    expect(planTransition(base, 'RESOLVED', now, calendar)).toMatchObject({
      ok: true,
      patch: { resolvedAt: now },
      event: 'CASE_RESOLVED',
    });
    expect(planTransition(base, 'CLOSED', now, calendar)).toMatchObject({
      ok: true,
      patch: { closedAt: now, resolvedAt: now },
    });
  });

  it('reopens with a fresh resolution target and counts the reopen', () => {
    const newDue = at('2026-12-16T09:00:00Z');
    const result = planTransition(
      { ...base, status: 'RESOLVED', resolvedAt: opened, reopenCount: 1 },
      'OPEN',
      at('2026-12-15T09:00:00Z'),
      calendar,
      newDue
    );
    expect(result).toMatchObject({
      ok: true,
      event: 'CASE_REOPENED',
      patch: { reopenCount: 2, resolvedAt: null, closedAt: null, resolutionDueAt: newDue },
    });
  });
});
