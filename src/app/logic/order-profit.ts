import { CalculatedRecipe, Order } from './bakers-math';
import { findRecipeForItem } from './ledger-cost-warnings';

/**
 * What an order actually earns the bakery, for Business Insights.
 *
 * - Sales: what the customer paid minus sales tax (tax is owed to the state).
 *   The card fee the customer pays stays in, since it offsets the card cost.
 * - Ingredient cost: each item's recipe cost (a recipe makes one item, so
 *   `totalCost` is per item) times the items baked.
 * - Card cost: online card payments cost the bakery $2 + 3% of the charge.
 *   Must match the comment by CARD_FEE_RATE in server/utils/checkout-pricing.cjs.
 */
export const CARD_COST_FLAT = 2;
export const CARD_COST_RATE = 0.03;

export interface OrderProfit {
  sales: number;
  salesTax: number;
  ingredientCost: number;
  cardCost: number;
  profit: number;
}

const money = (value: unknown): number => Number(value) || 0;

export function isCardOrder(order: Order): boolean {
  const method = order.paymentMethod;
  return !!method && (!!method.brand || !!method.last4);
}

export function orderIngredientCost(order: Order, recipes: CalculatedRecipe[]): number {
  return (order.items || []).reduce((sum: number, item): number => {
    const recipe = findRecipeForItem(item, recipes);
    return sum + (recipe ? money(recipe.totalCost) * (money(item.quantity) || 1) : 0);
  }, 0);
}

export function orderProfit(order: Order, recipes: CalculatedRecipe[]): OrderProfit {
  const salesTax = money(order.taxAmount);
  const sales = money(order.totalPrice) - salesTax;
  const ingredientCost = orderIngredientCost(order, recipes);
  const cardCost = isCardOrder(order) ? CARD_COST_FLAT + CARD_COST_RATE * money(order.totalPrice) : 0;
  return { sales, salesTax, ingredientCost, cardCost, profit: sales - ingredientCost - cardCost };
}
