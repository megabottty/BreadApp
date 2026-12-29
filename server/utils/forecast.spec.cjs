// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { buildForecast, bakeDayOf, cumulativeRound, itemRevenues, subscriptionPackSize } = require('./forecast.cjs');
const { addDays, weekdayOf } = require('./subscriptions.cjs');

// Monday 2026-12-28. History window (56 days) = 2026-11-02 .. 2026-12-27.
const TODAY = '2026-12-28';
const recipes = [
  { id: 'loaf', name: 'Country Loaf', price: 12, pack_options: [] },
  { id: 'rolls', name: 'Dinner Rolls', price: 3, pack_options: [{ id: 'p6', label: '6 Pack', size: 6, price: 12 }] },
  { id: 'cookie', name: 'Cookie', price: 4, pack_options: [] }
];

const order = (day, items, extra = {}) => ({ pickup_date: day, created_at: `${day}T16:00:00Z`, status: 'COMPLETED', items, ...extra });
const loaves = (day, n) => order(day, [{ recipeId: 'loaf', name: 'Country Loaf', quantity: n, lineTotal: 12 * n }]);

/** Every date in the 56-day history with the given weekday. */
const historyWeekdays = (wd) => {
  const out = [];
  for (let d = addDays(TODAY, -56); d < TODAY; d = addDays(d, 1)) if (weekdayOf(d) === wd) out.push(d);
  return out;
};

const total = (items, recipeId) => items.filter(i => i.recipe_id === recipeId).reduce((s, i) => s + i.forecast_units, 0);
const onDay = (items, recipeId, day) => items.filter(i => i.recipe_id === recipeId && i.forecast_date === day).reduce((s, i) => s + i.forecast_units, 0);

describe('buildForecast', () => {
  it('averages over every open day, not just days that had orders', () => {
    // 10 loaves every Saturday for 8 weeks, nothing on other days.
    const orders = historyWeekdays(6).map(d => loaves(d, 10));
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 28 });
    // 28 days = 4 Saturdays x 10. The old math gave 10 a day = 280.
    expect(total(items, 'loaf')).toBe(40);
    expect(onDay(items, 'loaf', '2027-01-02')).toBe(10); // a Saturday
    expect(onDay(items, 'loaf', '2026-12-29')).toBe(0); // a Tuesday
  });

  it('ignores cancelled orders', () => {
    const orders = [
      ...historyWeekdays(6).map(d => loaves(d, 2)),
      ...historyWeekdays(6).map(d => ({ ...loaves(d, 50), status: 'CANCELLED' }))
    ];
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 7 });
    expect(total(items, 'loaf')).toBe(2);
  });

  it('counts an order on its pickup day, or the Denver day it was placed', () => {
    expect(bakeDayOf({ pickup_date: '2026-12-20', created_at: '2026-12-17T20:00:00Z' })).toBe('2026-12-20');
    // 8:30 PM Friday in Denver is already Saturday in UTC.
    expect(bakeDayOf({ pickup_date: null, created_at: '2026-12-19T03:30:00Z' })).toBe('2026-12-18');
  });

  it('forecasts nothing new on closed days', () => {
    const orders = historyWeekdays(6).map(d => loaves(d, 10));
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 7, closedDates: ['2027-01-02'] });
    expect(onDay(items, 'loaf', '2027-01-02')).toBe(0);
  });

  it('does not count closed history days against the average', () => {
    // Open only on the last 4 Saturdays (closed the 4 before), 10 each.
    const sats = historyWeekdays(6);
    const orders = sats.slice(4).map(d => loaves(d, 10));
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 7, closedDates: sats.slice(0, 4) });
    expect(onDay(items, 'loaf', '2027-01-02')).toBe(10);
  });

  it('keeps slow sellers instead of rounding them to zero', () => {
    // 1 cookie on 3 of the 8 Wednesdays = 0.375 per Wednesday. Rounding each
    // day gives 0 forever; over 4 Wednesdays it should come to 1.5 -> 2.
    const orders = historyWeekdays(3).slice(0, 3).map(d => order(d, [{ recipeId: 'cookie', name: 'Cookie', quantity: 1, lineTotal: 4 }]));
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 28 });
    expect(total(items, 'cookie')).toBe(2);
  });

  it('values each item at what it actually sold for (packs, discounts), not the menu single price', () => {
    // Two 6-packs of rolls at $12 each = 12 rolls for $24 = $2/roll, every Saturday.
    const orders = historyWeekdays(6).map(d => order(d, [{ recipeId: 'rolls', name: 'Dinner Rolls (6 Pack)', quantity: 12, packCount: 2, packSize: 6, lineTotal: 24 }]));
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 7 });
    const sat = items.find(i => i.recipe_id === 'rolls');
    expect(sat.forecast_units).toBe(12);
    expect(sat.forecast_revenue).toBe(24); // the old math: 12 x $3 = $36
  });

  it('never forecasts less than is already booked, and adds weekly subscriptions', () => {
    const orders = [
      ...historyWeekdays(6).map(d => loaves(d, 2)),
      { pickup_date: '2027-01-02', created_at: '2026-12-27T18:00:00Z', status: 'PENDING', items: [{ recipeId: 'loaf', name: 'Country Loaf', quantity: 7, lineTotal: 84 }] }
    ];
    const subscriptions = [{ recipe_id: 'rolls', recipe_name: 'Dinner Rolls (6 Pack)', quantity: 2, next_bake_date: '2026-12-29', skipped_dates: ['2027-01-05'], status: 'ACTIVE' }];
    const { items } = buildForecast({ orders, recipes, subscriptions, today: TODAY, horizonDays: 14 });
    expect(onDay(items, 'loaf', '2027-01-02')).toBe(7);
    expect(onDay(items, 'loaf', '2027-01-09')).toBe(2);
    expect(onDay(items, 'rolls', '2026-12-29')).toBe(12);
    expect(onDay(items, 'rolls', '2027-01-05')).toBe(0); // skipped week
  });

  it('includes every product, not just the top 10', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `Bread ${i}`, price: 5, pack_options: [] }));
    const orders = historyWeekdays(6).map(d => order(d, many.map(r => ({ recipeId: r.id, name: r.name, quantity: 1, lineTotal: 5 }))));
    const { items } = buildForecast({ orders, recipes: many, today: TODAY, horizonDays: 7 });
    expect(new Set(items.map(i => i.recipe_id)).size).toBe(12);
  });

  it('applies a clamped trend from the last two weeks vs. the two before', () => {
    // 10/Saturday, then the last two Saturdays jump to 40: trend caps at 1.25.
    const sats = historyWeekdays(6);
    const orders = sats.map((d, i) => loaves(d, i >= sats.length - 2 ? 40 : 10));
    const { trendFactor } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 7 });
    expect(trendFactor).toBe(1.25);
  });

  it('does not dilute a new bakery with days before its first order', () => {
    const sats = historyWeekdays(6).slice(-2);
    const orders = sats.map(d => loaves(d, 10));
    const { items } = buildForecast({ orders, recipes, today: TODAY, horizonDays: 7, firstOrderDay: sats[0] });
    expect(onDay(items, 'loaf', '2027-01-02')).toBe(10);
  });

  it('caps the horizon at 90 days', () => {
    expect(buildForecast({ orders: [], recipes, today: TODAY, horizonDays: 5000 }).horizonDays).toBe(90);
  });
});

describe('forecast helpers', () => {
  it('cumulativeRound keeps the running total right', () => {
    expect(cumulativeRound([0.4, 0.4, 0.4, 0.4, 0.4])).toEqual([0, 1, 0, 1, 0]);
    expect(cumulativeRound([2.5, 0, 0])).toEqual([3, 0, 0]);
  });

  it('itemRevenues takes the discount off line totals, or splits the pre-tax total for older orders', () => {
    expect(itemRevenues({ discount_applied: 6, items: [{ lineTotal: 24 }, { lineTotal: 12 }] })).toEqual([20, 10]);
    expect(itemRevenues({ total_price: 33, tax_amount: 1, processing_fee: 2, items: [{ quantity: 3 }, { quantity: 1 }] })).toEqual([22.5, 7.5]);
  });

  it('subscriptionPackSize reads the pack from the subscription name', () => {
    expect(subscriptionPackSize({ recipe_name: 'Dinner Rolls (6 Pack)' }, recipes[1])).toBe(6);
    expect(subscriptionPackSize({ recipe_name: 'Country Loaf' }, recipes[0])).toBe(1);
  });
});
