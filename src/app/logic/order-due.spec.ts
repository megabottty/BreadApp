import { describe, it, expect } from 'vitest';
import { bakeryToday, compareByDue, describeDue, orderDueDate } from './order-due';

describe('order-due', () => {
  it('reads the day from date-only and ISO strings', () => {
    expect(orderDueDate({ pickupDate: '2026-12-28' })).toBe('2026-12-28');
    expect(orderDueDate({ pickupDate: '2026-12-28T00:00:00+00:00' })).toBe('2026-12-28');
    expect(orderDueDate({ createdAt: '2026-12-20 10:00:00' })).toBe('2026-12-20');
    expect(orderDueDate({})).toBeNull();
  });

  it('labels today, tomorrow, later and late', () => {
    const today = '2026-12-27';
    expect(describeDue({ pickupDate: '2026-12-27' }, today)).toMatchObject({ relative: 'Today', tone: 'today', dateLabel: 'Sun, Dec 27' });
    expect(describeDue({ pickupDate: '2026-12-28' }, today)).toMatchObject({ relative: 'Tomorrow', tone: 'tomorrow', dateLabel: 'Mon, Dec 28' });
    expect(describeDue({ pickupDate: '2026-12-31' }, today)).toMatchObject({ relative: 'In 4 days', tone: 'later' });
    expect(describeDue({ pickupDate: '2026-12-26' }, today)).toMatchObject({ relative: '1 day late', tone: 'late' });
    expect(describeDue({ pickupDate: '2026-12-24' }, today).relative).toBe('3 days late');
    expect(describeDue({}, today).tone).toBe('unknown');
  });

  it('uses the Denver calendar day, not UTC', () => {
    // 9 PM in Denver on Dec 27 is already Dec 28 in UTC.
    expect(bakeryToday(new Date('2026-12-28T04:00:00Z'))).toBe('2026-12-27');
  });

  it('sorts soonest first with undated orders last', () => {
    const sorted = [{ pickupDate: '2026-12-30' }, {}, { pickupDate: '2026-12-28' }].sort(compareByDue);
    expect(sorted.map(o => orderDueDate(o))).toEqual(['2026-12-28', '2026-12-30', null]);
  });
});
