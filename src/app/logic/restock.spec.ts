import { describe, it, expect } from 'vitest';
import { formatGrams, restockToGrams, sortNames } from './restock';

describe('restockToGrams', () => {
  it('converts mass units exactly', () => {
    expect(restockToGrams(25, 'lb', 'Bread Flour')).toEqual({ grams: 11339.8, assumed: false, missing: false });
    expect(restockToGrams(500, 'g', 'Salt').grams).toBe(500);
  });

  it('uses the pantry item weight for "each" and flags unknown ones', () => {
    expect(restockToGrams(12, 'each', 'Egg', { gramsPerItem: 50 })).toEqual({ grams: 600, assumed: false, missing: false });
    expect(restockToGrams(3, 'each', 'Mystery thing').missing).toBe(true);
  });

  it('rejects zero or negative amounts', () => {
    expect(restockToGrams(0, 'lb', 'Flour').missing).toBe(true);
    expect(restockToGrams(-2, 'lb', 'Flour').missing).toBe(true);
  });
});

describe('formatGrams', () => {
  it('switches to kg past a kilo', () => {
    expect(formatGrams(450)).toBe('450 g');
    expect(formatGrams(2500)).toBe('2.5 kg');
    expect(formatGrams(22680)).toBe('22.7 kg');
    expect(formatGrams(150000)).toBe('150 kg');
  });
});

describe('sortNames', () => {
  it('sorts A to Z ignoring case and removes exact duplicates', () => {
    const sorted = sortNames(['butter', 'Apple', 'Butter', 'apple', 'Apple']);
    expect(sorted).toHaveLength(4);
    expect(sorted.map(n => n.toLowerCase())).toEqual(['apple', 'apple', 'butter', 'butter']);
  });
});
