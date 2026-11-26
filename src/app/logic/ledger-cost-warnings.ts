import { CalculatedRecipe, CostWarning, Order, OrderItem } from './bakers-math';

/** One suspicious ingredient cost, tied to the recipe the ledger charged it to. */
export interface LedgerCostWarning extends CostWarning {
  recipeName: string;
}

/** The ledger's recipe lookup for an order line: by id first, then by name
 * for older orders saved before items carried a `recipeId`. */
export function findRecipeForItem(item: OrderItem, recipes: CalculatedRecipe[]): CalculatedRecipe | undefined {
  return recipes.find(r => r.id === item.recipeId) || recipes.find(r => r.name === item.name);
}

/**
 * Cost warnings for every recipe that a completed order was costed against —
 * i.e. the ones actually feeding the ledger's COGS/profit. One entry per
 * recipe+ingredient, however many orders used it.
 */
export function collectLedgerCostWarnings(orders: Order[], recipes: CalculatedRecipe[]): LedgerCostWarning[] {
  const usedRecipes = new Map<string, CalculatedRecipe>();
  orders
    .filter(o => o.status === 'COMPLETED')
    .forEach(o => o.items.forEach(item => {
      const recipe = findRecipeForItem(item, recipes);
      if (recipe) usedRecipes.set(recipe.id ?? recipe.name, recipe);
    }));

  const warnings: LedgerCostWarning[] = [];
  usedRecipes.forEach(recipe => {
    (recipe.costBreakdown?.warnings ?? []).forEach(w => warnings.push({ ...w, recipeName: recipe.name }));
  });
  return warnings;
}
