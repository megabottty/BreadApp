import { describe, it, expect } from 'vitest';
import { calculateBakersMath, CalculatedRecipe, Order, Recipe } from './bakers-math';
import { collectLedgerCostWarnings } from './ledger-cost-warnings';

function recipe(id: string, name: string, chipsPrice: number, chipsWeight: number): CalculatedRecipe {
  const r: Recipe = {
    id,
    name,
    category: 'BREAD',
    price: 15,
    ingredients: [
      { name: 'Bread Flour', type: 'FLOUR', weight: 400, bulkPrice: 17, bulkWeight: 9072 },
      { name: 'Water', type: 'WATER', weight: 300 },
      { name: 'Chocolate Chips', type: 'INCLUSION', weight: 150, bulkPrice: chipsPrice, bulkWeight: chipsWeight }
    ]
  };
  return calculateBakersMath(r);
}

function order(status: Order['status'], recipeId: string, name: string): Order {
  return {
    id: `o-${recipeId}-${status}`,
    customerId: 'c1',
    customerName: 'Test',
    customerPhone: '',
    type: 'PICKUP',
    status,
    totalPrice: 15,
    items: [{ recipeId, name, quantity: 1, weightGrams: 800 }]
  };
}

describe('collectLedgerCostWarnings', () => {
  // Price and pack weight swapped: $2040 for 17 g.
  const swapped = recipe('r-bad', 'Double Chocolate Chip', 2040, 17);
  const fine = recipe('r-good', 'Plain Chocolate Chip', 17, 2040);

  it('flags a swapped price/weight on a recipe in a completed order', () => {
    const warnings = collectLedgerCostWarnings([order('COMPLETED', 'r-bad', 'Double Chocolate Chip')], [swapped, fine]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ recipeName: 'Double Chocolate Chip', ingredientName: 'Chocolate Chips' });
    expect(warnings[0].costPerGram).toBeCloseTo(120);
  });

  it('ignores recipes only in pending/cancelled orders, and correctly priced ones', () => {
    const orders = [order('PENDING', 'r-bad', 'Double Chocolate Chip'), order('COMPLETED', 'r-good', 'Plain Chocolate Chip')];
    expect(collectLedgerCostWarnings(orders, [swapped, fine])).toEqual([]);
  });

  it('falls back to matching by name and reports each recipe once', () => {
    const byName = order('COMPLETED', 'missing-id', 'Double Chocolate Chip');
    const warnings = collectLedgerCostWarnings([byName, { ...byName, id: 'o2' }], [swapped]);
    expect(warnings).toHaveLength(1);
  });
});
