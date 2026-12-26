// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { orderUsageGrams, cleanChanges, computeTrends, weekStart } = require('./inventory-log.cjs');

const recipes = [
  { id: 'r1', name: 'Cinnamon Roll', ingredients: [{ name: 'Bread Flour', weight: 60 }, { name: 'Butter', weight: 20 }] },
  { id: 'r2', name: 'Sourdough Loaf', ingredients: [{ name: 'Bread Flour', weight: 500 }, { name: 'Water', weight: 350 }] }
];

describe('orderUsageGrams', () => {
  it('multiplies each per-item recipe by the item count, by id or pack name', () => {
    const usage = orderUsageGrams([
      { recipeId: 'r1', name: 'Cinnamon Roll (4 Pack)', quantity: 8 },
      { name: 'Sourdough Loaf + Sliced', quantity: 2 },
      { name: 'Mystery Bread', quantity: 1 }
    ], recipes);
    expect(Object.fromEntries(usage)).toEqual({ 'Bread Flour': 1480, Butter: 160, Water: 700 });
  });
});

describe('cleanChanges', () => {
  it('accepts restocks and rejects bad amounts', () => {
    expect(cleanChanges([{ ingredient_name: ' Butter ', grams: 453.592, cost: '4.99' }], 'restock'))
      .toEqual([{ ingredientName: 'Butter', grams: 453.6, cost: 4.99 }]);
    expect(() => cleanChanges([{ ingredient_name: 'Butter', grams: 0 }], 'restock')).toThrow();
    expect(cleanChanges([{ ingredient_name: 'Butter', grams: 0 }], 'count')[0].grams).toBe(0);
    expect(() => cleanChanges([], 'restock')).toThrow();
    expect(() => cleanChanges([{ ingredient_name: 'Butter', grams: 5 }], 'usage')).toThrow();
  });
});

describe('computeTrends', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();

  it('estimates days left from the last 30 days of usage', () => {
    const logs = [
      { ingredient_name: 'Bread Flour', change_grams: 5000, kind: 'restock', created_at: daysAgo(40) },
      { ingredient_name: 'Bread Flour', change_grams: -1500, kind: 'usage', created_at: daysAgo(20) },
      { ingredient_name: 'Bread Flour', change_grams: -1500, kind: 'usage', created_at: daysAgo(5) },
      { ingredient_name: 'Bread Flour', change_grams: -9999, kind: 'usage', created_at: daysAgo(35) }
    ];
    const result = computeTrends(logs, [{ ingredient_name: 'Bread Flour', current_stock: 2000 }, { ingredient_name: 'Salt', current_stock: 900 }], { now });
    expect(result.windowDays).toBe(30);
    const flour = result.items[0];
    expect(flour.ingredientName).toBe('Bread Flour');
    expect(flour.avgDailyUsage).toBe(100);
    expect(flour.daysLeft).toBe(20);
    expect(flour.runOutDate).toBe('2027-01-15');
    expect(flour.weekly.find(w => w.week === weekStart(daysAgo(5))).used).toBe(1500);
    expect(result.items[1]).toMatchObject({ ingredientName: 'Salt', daysLeft: null });
  });

  it('uses at least a 7-day window for a brand-new history', () => {
    const logs = [{ ingredient_name: 'Butter', change_grams: -70, kind: 'usage', created_at: daysAgo(1) }];
    const result = computeTrends(logs, [{ ingredient_name: 'Butter', current_stock: 100 }], { now });
    expect(result.windowDays).toBe(7);
    expect(result.items[0].avgDailyUsage).toBe(10);
    expect(result.items[0].daysLeft).toBe(10);
  });
});
