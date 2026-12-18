import { STARTER_PRODUCT_NAME } from './starter-product';

/**
 * Daily loaf cap. Only sourdough loaves count: BREAD-category items that
 * aren't focaccia, rolls, or the jar of starter. Mirrors isLoaf() in
 * server/utils/loaf-capacity.cjs, which is what checkout actually enforces.
 */
export const DAILY_LOAF_CAP = 13;

export interface LoafProduct {
  name: string;
  category: string;
}

export interface LoafLine {
  product: LoafProduct;
  quantity: number;
  /** Items per pack (1 when sold singly). */
  packSize: number;
}

/** Loaves already booked per pickup day, from GET /api/orders/pickup-capacity. */
export interface PickupCapacity {
  cap: number;
  counts: Record<string, number>;
}

export function isLoafProduct(product: LoafProduct): boolean {
  const name = product.name.toLowerCase().trim();
  if (String(product.category).toUpperCase() !== 'BREAD') return false;
  if (name === STARTER_PRODUCT_NAME.toLowerCase()) return false;
  if (name.includes('focaccia')) return false;
  if (/\brolls?\b/.test(name)) return false;
  return true;
}

export function countLoaves(lines: readonly LoafLine[]): number {
  return lines.reduce((sum: number, line: LoafLine): number =>
    sum + (isLoafProduct(line.product) ? Math.max(0, line.quantity * (line.packSize || 1)) : 0), 0);
}

/** Loaves still open on a day (never below 0). */
export function loavesLeft(capacity: PickupCapacity, date: string): number {
  return Math.max(0, capacity.cap - (capacity.counts[date] ?? 0));
}

/**
 * Why `adding` loaves can't be picked up on `date`, or null when they fit.
 * Same wording as the server's capacityProblem().
 */
export function capacityMessage(capacity: PickupCapacity, date: string, adding: number): string | null {
  if (adding <= 0) return null;
  const left = loavesLeft(capacity, date);
  if (adding <= left) return null;
  if (left === 0) {
    return `Our baker's capacity is maxed out that day: Megan can bake ${capacity.cap} loaves a day and it's fully booked. Please choose a later pickup day.`;
  }
  return `Only ${left} loa${left === 1 ? 'f is' : 'ves are'} left that day (Megan can bake ${capacity.cap} a day), and your bag has ${adding}. Please choose a later pickup day.`;
}
