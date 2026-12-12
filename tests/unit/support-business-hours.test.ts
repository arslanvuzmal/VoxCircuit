import { describe, expect, it } from 'vitest';
import {
  addBusinessMinutes,
  alwaysOpenCalendar,
  businessMinutesBetween,
  isOpenAt,
  standardCalendar,
  zonedTimeToUtc,
} from '@/lib/support/business-hours';

const budapest = standardCalendar('Europe/Budapest');
const at = (iso: string) => new Date(iso);

describe('business-hours arithmetic', () => {
  it('converts local wall-clock time to UTC across DST', () => {
    // CET (+01:00) in winter, CEST (+02:00) in summer
    expect(new Date(zonedTimeToUtc(2026, 12, 11, 9, 0, 'Europe/Budapest')).toISOString()).toBe(
      '2026-12-11T08:00:00.000Z'
    );
    expect(new Date(zonedTimeToUtc(2026, 7, 1, 9, 0, 'Europe/Budapest')).toISOString()).toBe(
      '2026-07-01T07:00:00.000Z'
    );
    expect(new Date(zonedTimeToUtc(2026, 7, 1, 9, 0, 'America/New_York')).toISOString()).toBe(
      '2026-07-01T13:00:00.000Z'
    );
  });

  it('adds minutes inside the same business day', () => {
    // Friday 2026-12-11 10:00 local = 09:00Z
    expect(addBusinessMinutes(at('2026-12-11T09:00:00Z'), 240, budapest).toISOString()).toBe(
      '2026-12-11T13:00:00.000Z'
    );
  });

  it('rolls over evenings and weekends', () => {
    // Friday 16:00 local + 2h -> Monday 10:00 local (09:00Z)
    expect(addBusinessMinutes(at('2026-12-11T15:00:00Z'), 120, budapest).toISOString()).toBe(
      '2026-12-14T09:00:00.000Z'
    );
  });

  it('starts the clock at opening time when created out of hours', () => {
    // Saturday -> Monday 09:00 local + 30 min
    expect(addBusinessMinutes(at('2026-12-12T12:00:00Z'), 30, budapest).toISOString()).toBe(
      '2026-12-14T08:30:00.000Z'
    );
  });

  it('skips holidays', () => {
    const cal = standardCalendar('Europe/Budapest', ['2026-12-24', '2026-12-25']);
    // Wednesday 23 Dec 16:00 local + 2h -> Monday 28 Dec 10:00 local
    expect(addBusinessMinutes(at('2026-12-23T15:00:00Z'), 120, cal).toISOString()).toBe(
      '2026-12-28T09:00:00.000Z'
    );
  });

  it('measures business minutes between instants', () => {
    expect(
      businessMinutesBetween(at('2026-12-11T15:00:00Z'), at('2026-12-14T09:00:00Z'), budapest)
    ).toBe(120);
    expect(
      businessMinutesBetween(at('2026-12-14T09:00:00Z'), at('2026-12-11T15:00:00Z'), budapest)
    ).toBe(0);
  });

  it('handles 24/7 calendars and split days', () => {
    expect(
      addBusinessMinutes(at('2026-12-12T23:00:00Z'), 120, alwaysOpenCalendar()).toISOString()
    ).toBe('2026-12-13T01:00:00.000Z');
    const split = {
      timeZone: 'UTC',
      weekly: {
        1: [
          { start: '13:00', end: '17:00' },
          { start: '08:00', end: '12:00' },
        ],
      },
    };
    // Monday 11:00 + 120 min: 1h before lunch, 1h after -> 14:00
    expect(addBusinessMinutes(at('2026-12-14T11:00:00Z'), 120, split).toISOString()).toBe(
      '2026-12-14T14:00:00.000Z'
    );
  });

  it('reports whether the business is open', () => {
    expect(isOpenAt(at('2026-12-11T09:00:00Z'), budapest)).toBe(true);
    expect(isOpenAt(at('2026-12-12T09:00:00Z'), budapest)).toBe(false);
  });

  it('rejects invalid input', () => {
    expect(() => addBusinessMinutes(at('2026-12-11T09:00:00Z'), -1, budapest)).toThrow(RangeError);
    expect(() =>
      addBusinessMinutes(at('2026-12-11T09:00:00Z'), 1, { timeZone: 'UTC', weekly: {} })
    ).toThrow(/no open hours/);
    expect(
      () => standardCalendar('Not/AZone') && zonedTimeToUtc(2026, 1, 1, 0, 0, 'Not/AZone')
    ).toThrow();
  });
});
