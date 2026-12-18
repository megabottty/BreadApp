import { addDaysToDate, denverOrderDay } from './order-cutoff';

describe('denverOrderDay (9 PM cutoff)', () => {
  it('switches to the next day at 9 PM Denver time', () => {
    expect(denverOrderDay(new Date('2026-12-19T03:59:00Z'))).toBe('2026-12-18'); // 8:59 PM MST
    expect(denverOrderDay(new Date('2026-12-19T04:00:00Z'))).toBe('2026-12-19'); // 9:00 PM MST
    expect(denverOrderDay(new Date('2026-07-04T02:59:00Z'))).toBe('2026-07-03'); // 8:59 PM MDT
    expect(denverOrderDay(new Date('2026-07-04T03:00:00Z'))).toBe('2026-07-04'); // 9:00 PM MDT
  });

  it('adds days across month ends', () => {
    expect(addDaysToDate('2026-12-30', 2)).toBe('2027-01-01');
  });
});
