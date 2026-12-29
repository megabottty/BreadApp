import { BookRecipe, batchIngredients, buildPrintPage, filterBookRecipes, formatGrams, stepsFromText, stepsToText } from './recipe-book';

const cookie: BookRecipe = {
  id: 'snick',
  name: 'Snickerdoodle',
  category: 'COOKIE',
  isHidden: false,
  images: [],
  ingredients: [
    { name: 'All-Purpose Flour', weight: 30, type: 'FLOUR' },
    { name: 'Butter', weight: 15, type: 'INCLUSION' },
    { name: 'Baking Soda', weight: 0.2, type: 'INCLUSION' }
  ],
  itemWeightGrams: 72,
  prepTimeMinutes: 20,
  bakeTimeMinutes: 10,
  batchYield: 13,
  steps: ['Cream butter and sugar.'],
  notes: '',
  updatedAt: null
};

const loaf: BookRecipe = {
  ...cookie,
  id: 'loaf',
  name: 'Country Loaf',
  category: 'BREAD',
  batchYield: 1,
  steps: [],
  ingredients: [
    { name: 'Bread Flour', weight: 400, type: 'FLOUR' },
    { name: 'Water', weight: 300, type: 'WATER' },
    { name: 'Levain', weight: 100, type: 'LEVAIN' },
    { name: 'Salt', weight: 9, type: 'SALT' }
  ]
};

describe('batchIngredients', () => {
  it('multiplies per-item grams by items per batch and number of batches', () => {
    expect(batchIngredients(cookie, 1).map(r => r.grams)).toEqual([390, 195, 2.6]);
    expect(batchIngredients(cookie, 2).map(r => Math.round(r.grams * 10) / 10)).toEqual([780, 390, 5.2]);
    expect(batchIngredients(cookie, 0.5)[0].grams).toBe(195);
  });

  it("gives baker's % of total flour (levain flour included), the same at any batch size", () => {
    const one = batchIngredients(loaf, 1);
    const three = batchIngredients(loaf, 3);
    // Levain 100 g at 75% hydration = 57.14 g flour, so total flour = 457.14 g.
    expect(Math.round(one[0].bakersPercent! * 10) / 10).toBe(87.5);
    expect(Math.round(one[3].bakersPercent! * 10) / 10).toBe(2);
    expect(three.map(r => r.bakersPercent)).toEqual(one.map(r => r.bakersPercent));
  });

  it("leaves baker's % empty when there is no flour", () => {
    const syrup: BookRecipe = { ...cookie, ingredients: [{ name: 'Sugar', weight: 100, type: 'INCLUSION' }] };
    expect(batchIngredients(syrup, 1)[0].bakersPercent).toBeNull();
  });
});

describe('recipe book text helpers', () => {
  it('formats grams: tenths under 10 g, whole grams above', () => {
    expect(formatGrams(2.64)).toBe('2.6 g');
    expect(formatGrams(1234.4)).toBe('1,234 g');
    expect(formatGrams(0)).toBe('0 g');
  });

  it('splits steps on blank lines and joins them back', () => {
    const text = 'Mix flour and water.\nRest 1 hour.\n\n\nAdd salt.\r\n\r\nBake at 475°F.';
    const steps = stepsFromText(text);
    expect(steps).toEqual(['Mix flour and water.\nRest 1 hour.', 'Add salt.', 'Bake at 475°F.']);
    expect(stepsFromText(stepsToText(steps))).toEqual(steps);
  });

  it('filters by category and every typed word', () => {
    expect(filterBookRecipes([cookie, loaf], 'country', 'ALL').map(r => r.id)).toEqual(['loaf']);
    expect(filterBookRecipes([cookie, loaf], '', 'COOKIE').map(r => r.id)).toEqual(['snick']);
  });
});

describe('buildPrintPage', () => {
  it('wraps the recipe in a standalone page with an escaped title', () => {
    const html = buildPrintPage('Bagels <Plain> & "Seeded"', '<article><h2>Bagels</h2></article>');
    expect(html).toContain('<title>Bagels &lt;Plain&gt; &amp; &quot;Seeded&quot;</title>');
    expect(html).toContain('<body><article><h2>Bagels</h2></article></body>');
    expect(html.startsWith('<!doctype html>')).toBe(true);
  });
});
