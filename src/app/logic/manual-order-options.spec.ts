import { describe, it, expect } from 'vitest';
import { buildManualOrderOptions, filterManualOrderOptions, toManualOrderItem } from './manual-order-options';
import { Recipe } from './bakers-math';

const recipe = (over: Partial<Recipe>): Recipe => ({
  name: 'X', category: 'BREAD', price: 10, ingredients: [{ name: 'Flour', weight: 500, type: 'FLOUR' } as Recipe['ingredients'][number]], ...over
});

const recipes: Recipe[] = [
  recipe({ id: 'sour', name: 'Sourdough Loaf', price: 14 }),
  recipe({
    id: 'cin', name: 'Cinnamon Roll', category: 'OTHER', price: 7, itemWeightGrams: 150,
    packOptions: [
      { id: 'p4', label: '4 Pack', size: 4, price: 22 },
      { id: 'p1', label: 'Single', size: 1, price: 7 },
      { id: 'p2', label: '2 Pack', size: 2, price: 12 }
    ]
  }),
  recipe({ id: 'old', name: 'Cinnamon Rolls 4 Pack', price: 20, isHidden: true }),
  recipe({ id: 'apple', name: 'apple Fritter Loaf', price: 16 }),
  recipe({ name: 'Unsaved draft', price: 1 })
];

describe('buildManualOrderOptions', () => {
  const options = buildManualOrderOptions(recipes);

  it('lists every product and every pack, A to Z then smallest pack first', () => {
    expect(options.map(o => o.label)).toEqual([
      'apple Fritter Loaf',
      'Cinnamon Roll — Single',
      'Cinnamon Roll — 2 Pack',
      'Cinnamon Roll — 4 Pack',
      'Cinnamon Rolls 4 Pack',
      'Sourdough Loaf'
    ]);
  });

  it('includes hidden products, flagged', () => {
    expect(options.find(o => o.recipeId === 'old')?.isHidden).toBe(true);
  });

  it('uses the pack price, not the base price', () => {
    expect(options.find(o => o.key === 'cin::p4')?.price).toBe(22);
  });
});

describe('filterManualOrderOptions', () => {
  it('matches every typed word, ignoring case', () => {
    const options = buildManualOrderOptions(recipes);
    expect(filterManualOrderOptions(options, 'cinn 4').map(o => o.key)).toEqual(['cin::p4', 'old']);
    expect(filterManualOrderOptions(options, '  ')).toHaveLength(options.length);
  });
});

describe('toManualOrderItem', () => {
  it('shapes a pack like an online order item', () => {
    const option = buildManualOrderOptions(recipes).find(o => o.key === 'cin::p4')!;
    expect(toManualOrderItem(option, 2)).toEqual({
      recipeId: 'cin', name: 'Cinnamon Roll (4 Pack)', packLabel: '4 Pack', packSize: 4, packCount: 2,
      unitPrice: 22, lineTotal: 44, isSubscription: false, quantity: 8, weightGrams: 1200
    });
  });

  it('uses the plain name and ingredient weight for single items', () => {
    const option = buildManualOrderOptions(recipes).find(o => o.key === 'sour')!;
    const item = toManualOrderItem(option, 3);
    expect(item.name).toBe('Sourdough Loaf');
    expect(item.quantity).toBe(3);
    expect(item.weightGrams).toBe(1500);
    expect(item.lineTotal).toBe(42);
  });
});
