import { OrderItem, Recipe } from './bakers-math';
import { resolvePackOptions } from './pack-options';

/** One pickable row in the baker's manual-order form: a product, or one of its packs. */
export interface ManualOrderOption {
  /** Unique per row: `recipeId` or `recipeId::packId`. */
  key: string;
  recipeId: string;
  productName: string;
  packId: string | null;
  packLabel: string | null;
  /** Items in one pack (1 when sold singly). */
  packSize: number;
  /** Price of one pack (or one item when sold singly). */
  price: number;
  /** Finished weight of one item, grams. */
  unitWeightGrams: number;
  isHidden: boolean;
  /** What the picker shows, e.g. "Cinnamon Roll — 4 Pack". */
  label: string;
}

/**
 * Finished weight of one item: `itemWeightGrams`, else the ingredient sum.
 * Same rule as `unitWeightOf` in server/utils/checkout-pricing.cjs.
 */
export function unitWeightOf(recipe: Recipe): number {
  if (recipe.itemWeightGrams && recipe.itemWeightGrams > 0) return recipe.itemWeightGrams;
  return (recipe.ingredients || []).reduce((sum, ing) => sum + (Number(ing.weight) || 0), 0);
}

/**
 * Every product the baker can take a phone/walk-in order for, one row per
 * pack size, A→Z by product then smallest pack first. Hidden products are
 * included (the baker may still sell them by hand) and flagged.
 */
export function buildManualOrderOptions(recipes: Recipe[]): ManualOrderOption[] {
  const rows: ManualOrderOption[] = [];
  for (const recipe of recipes) {
    if (!recipe.id) continue;
    const base = {
      recipeId: recipe.id,
      productName: recipe.name,
      unitWeightGrams: unitWeightOf(recipe),
      isHidden: !!recipe.isHidden
    };
    const packs = resolvePackOptions(recipe);
    if (packs.length === 0) {
      rows.push({
        ...base,
        key: recipe.id,
        packId: null,
        packLabel: null,
        packSize: 1,
        price: Number(recipe.price) || 0,
        label: recipe.name
      });
      continue;
    }
    for (const pack of packs) {
      rows.push({
        ...base,
        key: `${recipe.id}::${pack.id}`,
        packId: pack.id,
        packLabel: pack.label,
        packSize: Number(pack.size) || 1,
        price: Number(pack.price) || 0,
        label: `${recipe.name} — ${pack.label}`
      });
    }
  }
  return rows.sort((a, b) =>
    a.productName.localeCompare(b.productName, undefined, { sensitivity: 'base' }) || a.packSize - b.packSize
  );
}

/** Rows whose label contains every word typed (case-insensitive). */
export function filterManualOrderOptions(options: ManualOrderOption[], query: string): ManualOrderOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return options;
  return options.filter(o => {
    const label = o.label.toLowerCase();
    return words.every(w => label.includes(w));
  });
}

/**
 * The order item for `packCount` of an option, shaped like the items the
 * server writes for online orders (`priceLines` in checkout-pricing.cjs), so
 * prep, the ledger and loaf capacity count it the same way.
 */
export function toManualOrderItem(option: ManualOrderOption, packCount: number): OrderItem & { packLabel: string | null } {
  const count = Math.max(1, Math.floor(packCount) || 1);
  const quantity = count * option.packSize;
  return {
    recipeId: option.recipeId,
    name: option.packLabel ? `${option.productName} (${option.packLabel})` : option.productName,
    packLabel: option.packLabel,
    packSize: option.packSize,
    packCount: count,
    unitPrice: option.price,
    lineTotal: Math.round(option.price * count * 100) / 100,
    isSubscription: false,
    quantity,
    weightGrams: Math.round(option.unitWeightGrams * quantity)
  };
}
