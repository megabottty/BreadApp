// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { cleanBookEntry, toBookRecipe, RecipeBookError } = require('./recipe-book.cjs');

describe('cleanBookEntry', () => {
  it('keeps a valid entry, trimming steps and dropping blank ones', () => {
    expect(cleanBookEntry({ batchYield: 13, steps: ['  Cream butter and sugar. ', '', 'Roll in cinnamon sugar.'], notes: ' 70-75 g balls ' }))
      .toEqual({ batch_yield: 13, steps: ['Cream butter and sugar.', 'Roll in cinnamon sugar.'], notes: '70-75 g balls' });
  });

  it('keeps line breaks inside a step but strips other control characters', () => {
    expect(cleanBookEntry({ batchYield: 1, steps: ['Fold:\n- once\u0007'] }).steps).toEqual(['Fold:\n- once']);
  });

  it('rejects a bad batch size', () => {
    for (const batchYield of [0, -2, 2.5, 501, 'abc', undefined]) {
      expect(() => cleanBookEntry({ batchYield })).toThrow(RecipeBookError);
    }
  });

  it('rejects too many or too long steps, and steps that are not a list', () => {
    expect(() => cleanBookEntry({ batchYield: 1, steps: Array(61).fill('x') })).toThrow(/60 steps/);
    expect(() => cleanBookEntry({ batchYield: 1, steps: ['x'.repeat(2001)] })).toThrow(/2000 characters/);
    expect(() => cleanBookEntry({ batchYield: 1, steps: 'Mix it all' })).toThrow(/list/);
  });

  it('rejects notes that are too long', () => {
    expect(() => cleanBookEntry({ batchYield: 1, notes: 'n'.repeat(5001) })).toThrow(/Notes/);
  });
});

describe('toBookRecipe', () => {
  const recipe = { id: 'r1', name: 'Snickerdoodle', category: 'COOKIE', is_hidden: false, images: ['a.webp'], ingredients: [{ name: 'Flour', weight: 30 }], item_weight_grams: 72 };

  it('uses defaults when the recipe has no book entry yet', () => {
    expect(toBookRecipe(recipe, undefined)).toMatchObject({ id: 'r1', batchYield: 1, steps: [], notes: '', updatedAt: null, itemWeightGrams: 72 });
  });

  it('merges the book entry', () => {
    expect(toBookRecipe(recipe, { batch_yield: 13, steps: ['Mix.'], notes: 'Tip', updated_at: '2026-12-28T00:00:00Z' }))
      .toMatchObject({ batchYield: 13, steps: ['Mix.'], notes: 'Tip', updatedAt: '2026-12-28T00:00:00Z' });
  });
});
