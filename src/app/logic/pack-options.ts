import { CalculatedRecipe, PackOption, RecipeCategory } from './bakers-math';

export interface PackOptionsProduct {
  id?: string;
  name: string;
  category: RecipeCategory;
  price?: number;
  packOptions?: PackOption[];
  isHidden?: boolean;
}

/** The other half of a two-flavor pack, as the cart keeps it. */
export interface SecondFlavor {
  recipeId: string;
  name: string;
}

/** How a single pack option performs against the recipe's actual cost. */
export interface PackEconomics {
  id: string;
  label: string;
  size: number;
  /** Total price for the whole pack. */
  price: number;
  /** Total cost for the whole pack (recipe cost-per-item × size). */
  cost: number;
  profit: number;
  /** Percent, same formula as `CalculatedRecipe.profitMargin`. */
  margin: number;
  pricePerItem: number;
  costPerItem: number;
}

/**
 * Pack options a customer can choose for a product: exactly the ones the
 * baker saved on it in the calculator. An empty list means "sold singly at
 * `price`".
 *
 * This used to fall back to a hard-coded price table by category (bagels,
 * cookies) and by name ("cinnamon roll"), which silently overrode the
 * baker's own price -- a $6 Cinnamon Roll and a $20 Cinnamon Rolls 4 Pack
 * both showed and charged "from $5". Per-product pack options are editable
 * in the recipe calculator now, so there is no reason to guess.
 */
export function resolvePackOptions(product: PackOptionsProduct): PackOption[] {
  return product.packOptions && product.packOptions.length > 0 ? product.packOptions : [];
}

/** Lowest price a customer can pay for this product (cheapest pack, or base price). */
export function getStartingPrice(product: PackOptionsProduct): { price: number; isFrom: boolean } {
  const packs = resolvePackOptions(product);
  if (packs.length === 0) {
    return { price: product.price ?? 0, isFrom: false };
  }
  return { price: Math.min(...packs.map(p => p.price)), isFrom: packs.length > 1 };
}

/**
 * Cost and margin for every pack option this recipe is actually sold under —
 * including the storefront's category-default packs when the recipe has no
 * explicit `packOptions` of its own (via `resolvePackOptions`), so margin
 * reflects what the customer is really charged, not just the batch price.
 */
export function calculatePackEconomics(recipe: CalculatedRecipe): PackEconomics[] {
  const packs = resolvePackOptions(recipe);
  return packs.map(pack => {
    const cost = recipe.costPerItem * pack.size;
    const profit = pack.price - cost;
    const margin = pack.price > 0 ? (profit / pack.price) * 100 : 0;
    return {
      id: pack.id,
      label: pack.label,
      size: pack.size,
      price: pack.price,
      cost,
      profit,
      margin,
      pricePerItem: pack.size > 0 ? pack.price / pack.size : 0,
      costPerItem: recipe.costPerItem
    };
  });
}

/** True when this pack can be split evenly between two flavors. */
export function packAllowsTwoFlavors(pack: PackOption | undefined | null): boolean {
  return !!pack && pack.allowTwoFlavors === true && pack.size >= 2 && pack.size % 2 === 0;
}

/**
 * Products a customer may pick as the second flavor of `product`'s `pack`:
 * other visible products in the same category that are also sold in that
 * pack size. Empty when the pack can't be split. The server applies the same
 * rules (checkout-pricing.cjs resolveSecondFlavor), so this is only what the
 * storefront offers, never what it trusts.
 */
export function twoFlavorPartners<T extends PackOptionsProduct>(product: PackOptionsProduct, pack: PackOption | undefined | null, products: T[]): T[] {
  if (!packAllowsTwoFlavors(pack) || !pack) return [];
  return products.filter(other =>
    !!other.id &&
    other.id !== product.id &&
    !other.isHidden &&
    other.category === product.category &&
    resolvePackOptions(other).some(p => p.size === pack.size)
  );
}

/**
 * Short names for the two flavors of a split pack: drops the words both names
 * end with, so "Plain Bagels" + "Poppy Seed Bagels" -> ["Plain", "Poppy Seed"].
 * Mirrors flavorLabels() in server/utils/checkout-pricing.cjs.
 */
export function flavorLabels(nameA: string, nameB: string): [string, string] {
  const a = nameA.trim().split(/\s+/);
  const b = nameB.trim().split(/\s+/);
  let shared = 0;
  while (shared < a.length - 1 && shared < b.length - 1
    && a[a.length - 1 - shared].toLowerCase() === b[b.length - 1 - shared].toLowerCase()) shared++;
  return [a.slice(0, a.length - shared).join(' '), b.slice(0, b.length - shared).join(' ')];
}

/** "Plain Bagels (8 Pack: 4 Plain + 4 Poppy Seed)", matching the server's line name. */
export function splitPackName(firstName: string, pack: PackOption, secondName: string): string {
  const [labelA, labelB] = flavorLabels(firstName, secondName);
  const half = pack.size / 2;
  return `${firstName} (${pack.label}: ${half} ${labelA} + ${half} ${labelB})`;
}
