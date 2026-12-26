import { MeasureUnit, toGrams } from './units';

/** What the restock form needs to know about a pantry item to convert units. */
export interface RestockPantryInfo {
  gramsPerCup?: number | null;
  gramsPerItem?: number | null;
}

export interface RestockConversion {
  grams: number;
  /** A generic density or item weight was used (show a ⚠). */
  assumed: boolean;
  /** Can't convert (e.g. "each" with no known item weight). */
  missing: boolean;
}

/**
 * An amount bought, in the unit typed, to grams. The only unit conversion in
 * the inventory flow; it goes through units.ts like everywhere else.
 */
export function restockToGrams(amount: number, unit: MeasureUnit, ingredientName: string, pantry?: RestockPantryInfo | null): RestockConversion {
  const result = toGrams(amount, unit, {
    ingredientName,
    gramsPerCup: pantry?.gramsPerCup ?? undefined,
    gramsPerItem: pantry?.gramsPerItem ?? undefined
  });
  const missing = result.status === 'INVALID_AMOUNT' || result.status === 'MISSING_ITEM_WEIGHT' || result.grams <= 0;
  return { grams: Math.round(result.grams * 10) / 10, assumed: result.assumed, missing };
}

/** Grams shown in the unit people think in: kg/g for big/small amounts. */
export function formatGrams(grams: number): string {
  const abs = Math.abs(grams);
  if (abs >= 1000) return `${(grams / 1000).toFixed(abs >= 100000 ? 0 : 1)} kg`;
  return `${Math.round(grams)} g`;
}

/** Case-insensitive A→Z with a stable result for names that differ only in case. */
export function sortNames(names: Iterable<string>): string[] {
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b));
}
