// describe/it/expect come from vitest's globals (see vitest.config.ts).
const {
  DAILY_LOAF_CAP,
  isLoaf,
  loafCount,
  isSubscriptionDue,
  countLoavesByDate,
  capacityProblem
} = require('./loaf-capacity.cjs');
const { quoteCheckout, CheckoutError } = require('./checkout-pricing.cjs');
const { normalizePhone } = require('./phone.cjs');

const recipeRows = [
  { id: 'loaf', name: 'Plain Sourdough Bread', category: 'BREAD', price: 12, pack_options: [] },
  { id: 'focaccia', name: 'Garlic Rosemary Focaccia', category: 'BREAD', price: 14, pack_options: [] },
  { id: 'rolls', name: 'Dinner Rolls', category: 'BREAD', price: 10, pack_options: [] },
  { id: 'starter', name: "Bernie's Sourdough Starter", category: 'BREAD', price: 10, pack_options: [] },
  { id: 'monkey', name: 'Monkey Bread', category: 'SPECIAL', price: 15, pack_options: [] },
  { id: 'cookie', name: 'Snickerdoodle', category: 'COOKIE', price: 4, pack_options: [] }
];
const recipesById = new Map(recipeRows.map(r => [r.id, r]));

describe('isLoaf', () => {
  it('counts sourdough loaves only', () => {
    expect(isLoaf(recipesById.get('loaf'))).toBe(true);
    for (const id of ['focaccia', 'rolls', 'starter', 'monkey', 'cookie']) {
      expect(isLoaf(recipesById.get(id))).toBe(false);
    }
  });
});

describe('loafCount', () => {
  it('sums quantity of loaf lines, resolving items without a category by recipeId', () => {
    const lines = [
      { recipeId: 'loaf', quantity: 3 },
      { recipeId: 'focaccia', quantity: 2 },
      { recipeId: 'cookie', quantity: 12 }
    ];
    expect(loafCount(lines, recipesById)).toBe(3);
  });
});

describe('isSubscriptionDue', () => {
  const sub = { next_bake_date: '2026-12-21', pickup_weekday: 1, skipped_dates: ['2026-12-28'] }; // Mondays
  it('is due on its weekday from next_bake_date on, except skipped weeks', () => {
    expect(isSubscriptionDue(sub, '2026-12-14')).toBe(false); // before it starts
    expect(isSubscriptionDue(sub, '2026-12-21')).toBe(true);
    expect(isSubscriptionDue(sub, '2026-12-22')).toBe(false); // Tuesday
    expect(isSubscriptionDue(sub, '2026-12-28')).toBe(false); // skipped
    expect(isSubscriptionDue(sub, '2027-01-04')).toBe(true);
  });
});

describe('countLoavesByDate', () => {
  it('adds order loaves and due subscriptions, ignoring cancelled/failed orders and first-week subscription items', () => {
    const counts = countLoavesByDate({
      orders: [
        { pickup_date: '2026-12-21', status: 'PENDING', items: [{ recipeId: 'loaf', quantity: 4 }, { recipeId: 'cookie', quantity: 6 }] },
        { pickup_date: '2026-12-21', status: 'CANCELLED', items: [{ recipeId: 'loaf', quantity: 5 }] },
        { pickup_date: '2026-12-21', status: 'PENDING', payment_status: 'FAILED', items: [{ recipeId: 'loaf', quantity: 5 }] },
        { pickup_date: '2026-12-21', status: 'PENDING', items: [{ recipeId: 'loaf', quantity: 2, isSubscription: true }] },
        { pickup_date: '2026-12-22', status: 'COMPLETED', items: [{ name: 'Rye Loaf', category: 'BREAD', quantity: 1 }] }
      ],
      subscriptions: [
        { status: 'ACTIVE', recipe_id: 'loaf', quantity: 2, next_bake_date: '2026-12-21', pickup_weekday: 1 },
        { status: 'ACTIVE', recipe_id: 'focaccia', quantity: 9, next_bake_date: '2026-12-21', pickup_weekday: 1 },
        { status: 'CANCELLED', recipe_id: 'loaf', quantity: 9, next_bake_date: '2026-12-21', pickup_weekday: 1 }
      ],
      recipesById,
      from: '2026-12-20',
      to: '2026-12-28'
    });
    expect(counts).toEqual({ '2026-12-21': 6, '2026-12-22': 1, '2026-12-28': 2 });
  });
});

describe('capacityProblem', () => {
  it('allows up to the cap', () => {
    expect(capacityProblem({ dateStr: '2026-12-21', booked: 11, adding: 2 })).toBeNull();
    expect(capacityProblem({ dateStr: '2026-12-21', booked: 13, adding: 0 })).toBeNull();
  });
  it('explains a full day', () => {
    expect(capacityProblem({ dateStr: '2026-12-21', booked: DAILY_LOAF_CAP, adding: 1 }))
      .toMatch(/capacity is maxed out for Monday, December 21.*later pickup day/);
  });
  it('says how many are left on a nearly full day', () => {
    expect(capacityProblem({ dateStr: '2026-12-21', booked: 11, adding: 3 })).toMatch(/Only 2 loaves are left/);
    expect(capacityProblem({ dateStr: '2026-12-21', booked: 12, adding: 3 })).toMatch(/Only 1 loaf is left/);
  });
});

/** Just enough of the Supabase client for quoteCheckout: every query returns the table's rows. */
const fakeSupabase = (tables) => ({
  from(table) {
    const rows = tables[table] || [];
    const query = {
      select: () => query, eq: () => query, neq: () => query, in: () => query,
      gte: () => query, lte: () => query, or: () => query,
      maybeSingle: () => Promise.resolve({ data: rows[0] || null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject)
    };
    return query;
  }
});

describe('quoteCheckout daily loaf cap', () => {
  const body = (lines) => ({
    lines,
    pickupDate: '2026-12-21',
    customer: { name: 'Pat', email: 'pat@example.com', notificationPreference: 'EMAIL' }
  });
  const quote = (orders, lines) => quoteCheckout(
    fakeSupabase({ bakery_recipes: recipeRows, bakery_orders: orders, bakery_subscriptions: [] }),
    'tenant-1', body(lines), { normalizePhone, today: '2026-12-17' });
  const ordersWith = (n) => [{ pickup_date: '2026-12-21', status: 'PENDING', items: [{ recipeId: 'loaf', quantity: n }] }];

  it('lets loaves through up to 13', async () => {
    await expect(quote(ordersWith(11), [{ recipeId: 'loaf', quantity: 2 }])).resolves.toBeTruthy();
  });

  it('rejects a bag that would go over 13', async () => {
    const attempt = quote(ordersWith(11), [{ recipeId: 'loaf', quantity: 3 }]);
    await expect(attempt).rejects.toBeInstanceOf(CheckoutError);
    await expect(attempt).rejects.toThrow(/Only 2 loaves are left/);
  });

  it('still takes non-loaf items on a full day', async () => {
    await expect(quote(ordersWith(13), [{ recipeId: 'cookie', quantity: 6 }, { recipeId: 'focaccia', quantity: 1 }]))
      .resolves.toBeTruthy();
  });
});
