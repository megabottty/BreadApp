import { CalculatedRecipe } from './bakers-math';

/**
 * The jar of Bernie (the bakery's 32-year-old sourdough starter) sold on the
 * menu. The Starter Guide and About pages offer it directly, and the
 * storefront keeps it last in the Bread tab, so they all find it by name.
 * Rename the product in the dashboard only together with this constant.
 */
export const STARTER_PRODUCT_NAME = "Bernie's Sourdough Starter";

export function isStarterProduct(product: Pick<CalculatedRecipe, 'name'>): boolean {
  return product.name.trim() === STARTER_PRODUCT_NAME;
}

export function findStarterProduct(products: readonly CalculatedRecipe[]): CalculatedRecipe | null {
  return products.find((p) => isStarterProduct(p) && !p.isHidden) ?? null;
}
