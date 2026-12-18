/**
 * The two-day turnaround counts from the "order day": today at the bakery
 * (Denver), or tomorrow once it's 9 PM or later there. Mirrors
 * orderDayInDenver() in server/utils/subscriptions.cjs, which checkout enforces.
 */
export const ORDER_CUTOFF_HOUR = 21;

export function addDaysToDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function denverOrderDay(now: Date = new Date()): string {
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(now)) {
    parts[part.type] = part.value;
  }
  const day = `${parts['year']}-${parts['month']}-${parts['day']}`;
  return Number(parts['hour']) >= ORDER_CUTOFF_HOUR ? addDaysToDate(day, 1) : day;
}
