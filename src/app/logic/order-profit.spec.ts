import { CalculatedRecipe, Order } from './bakers-math';
import { isCardOrder, orderProfit } from './order-profit';

const recipes = [
  { id: 'loaf', name: 'Plain Sourdough Bread', totalCost: 2.5 },
  { id: 'cookie', name: 'Snickerdoodle', totalCost: 0.4 }
] as unknown as CalculatedRecipe[];

const order = (overrides: Partial<Order>): Order => ({
  items: [{ recipeId: 'loaf', name: 'Plain Sourdough Bread', quantity: 2 }, { recipeId: 'cookie', name: 'Snickerdoodle', quantity: 6 }],
  totalPrice: 41.2,
  taxAmount: 1.2,
  status: 'COMPLETED',
  ...overrides
} as unknown as Order);

describe('orderProfit', () => {
  it('takes out sales tax and ingredient cost', () => {
    const result = orderProfit(order({ paymentMethod: { type: 'VENMO' } }), recipes);
    expect(result.sales).toBeCloseTo(40);
    expect(result.salesTax).toBeCloseTo(1.2);
    expect(result.ingredientCost).toBeCloseTo(2 * 2.5 + 6 * 0.4);
    expect(result.cardCost).toBe(0);
    expect(result.profit).toBeCloseTo(40 - 7.4);
  });

  it('charges the card cost ($2 + 3%) on card orders', () => {
    const card = order({ paymentMethod: { brand: 'visa', last4: '4242' } });
    expect(isCardOrder(card)).toBe(true);
    expect(orderProfit(card, recipes).cardCost).toBeCloseTo(2 + 0.03 * 41.2);
  });

  it('finds older items by name and skips unknown ones', () => {
    const old = order({ items: [{ name: 'Plain Sourdough Bread', quantity: 1 }, { name: 'Gone Loaf', quantity: 3 }] as Order['items'] });
    expect(orderProfit(old, recipes).ingredientCost).toBeCloseTo(2.5);
  });
});
