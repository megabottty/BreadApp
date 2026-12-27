/**
 * When an order is due, phrased for the baker's production list:
 * "Sun, Dec 28" plus "Tomorrow" / "Today" / "In 3 days" / "2 days late".
 * Days are calendar days at the bakery (Denver), not UTC, so an evening
 * order doesn't flip to the next day.
 */
export type DueTone = 'late' | 'today' | 'tomorrow' | 'later' | 'unknown';

export interface DueInfo {
  /** YYYY-MM-DD, or null when the order has no date at all. */
  date: string | null;
  /** e.g. "Sun, Dec 28". */
  dateLabel: string;
  /** e.g. "Tomorrow", "In 3 days", "2 days late". */
  relative: string;
  tone: DueTone;
}

interface DatedOrder {
  pickupDate?: string;
  createdAt?: string;
}

/** Calendar day at the bakery, as YYYY-MM-DD. */
export function bakeryToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(now);
}

/** The order's due day (pickup date, else the day it was placed). */
export function orderDueDate(order: DatedOrder): string | null {
  const raw = order.pickupDate || order.createdAt;
  if (!raw) return null;
  const day = raw.split('T')[0].split(' ')[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export function describeDue(order: DatedOrder, today: string = bakeryToday()): DueInfo {
  const date = orderDueDate(order);
  if (!date) return { date: null, dateLabel: 'No date set', relative: '', tone: 'unknown' };

  const dateLabel = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric'
  });
  const diff = daysBetween(today, date);
  if (diff < 0) {
    const late = -diff;
    return { date, dateLabel, relative: `${late} day${late === 1 ? '' : 's'} late`, tone: 'late' };
  }
  if (diff === 0) return { date, dateLabel, relative: 'Today', tone: 'today' };
  if (diff === 1) return { date, dateLabel, relative: 'Tomorrow', tone: 'tomorrow' };
  return { date, dateLabel, relative: `In ${diff} days`, tone: 'later' };
}

/** Soonest due first; orders without a date go last. */
export function compareByDue(a: DatedOrder, b: DatedOrder): number {
  const da = orderDueDate(a);
  const db = orderDueDate(b);
  if (da === db) return 0;
  if (!da) return 1;
  if (!db) return -1;
  return da < db ? -1 : 1;
}
