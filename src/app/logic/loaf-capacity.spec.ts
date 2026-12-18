import { capacityMessage, countLoaves, isLoafProduct, loavesLeft, PickupCapacity } from './loaf-capacity';

describe('loaf capacity', () => {
  it('counts sourdough loaves only', () => {
    expect(isLoafProduct({ name: 'Plain Sourdough Bread', category: 'BREAD' })).toBe(true);
    expect(isLoafProduct({ name: 'Garlic Rosemary Focaccia', category: 'BREAD' })).toBe(false);
    expect(isLoafProduct({ name: 'Dinner Rolls', category: 'BREAD' })).toBe(false);
    expect(isLoafProduct({ name: "Bernie's Sourdough Starter", category: 'BREAD' })).toBe(false);
    expect(isLoafProduct({ name: 'Monkey Bread', category: 'SPECIAL' })).toBe(false);
    expect(isLoafProduct({ name: 'Snickerdoodle', category: 'COOKIE' })).toBe(false);
  });

  it('sums loaves in the bag', () => {
    expect(countLoaves([
      { product: { name: 'Rosemary Garlic Loaf', category: 'BREAD' }, quantity: 2, packSize: 1 },
      { product: { name: 'Chocolate Chip', category: 'COOKIE' }, quantity: 1, packSize: 6 }
    ])).toBe(2);
  });

  it('explains full and nearly full days', () => {
    const capacity: PickupCapacity = { cap: 13, counts: { '2026-12-21': 13, '2026-12-22': 11 } };
    expect(loavesLeft(capacity, '2026-12-21')).toBe(0);
    expect(capacityMessage(capacity, '2026-12-21', 1)).toMatch(/capacity is maxed out/);
    expect(capacityMessage(capacity, '2026-12-22', 2)).toBeNull();
    expect(capacityMessage(capacity, '2026-12-22', 3)).toMatch(/Only 2 loaves are left/);
    expect(capacityMessage(capacity, '2026-12-21', 0)).toBeNull();
    expect(capacityMessage(capacity, '2026-12-23', 13)).toBeNull();
  });
});
