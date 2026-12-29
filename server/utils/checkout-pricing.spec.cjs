// describe/it/expect come from vitest's globals (see vitest.config.ts).
const {
  priceLines,
  computeDiscount,
  checkPickupDate,
  cleanCustomer,
  newOrderId,
  resolveAddons,
  CheckoutError,
  computeTax,
  computeCardFee,
  cardFeeFor,
  quoteCheckout,
  roundMoney
} = require('./checkout-pricing.cjs');
const { normalizePhone } = require('./phone.cjs');

const recipes = new Map([
  ['r-loaf', { id: 'r-loaf', name: 'Country Loaf', category: 'BREAD', price: 12, pack_options: [], item_weight_grams: 900 }],
  ['r-cookie', {
    id: 'r-cookie', name: 'Chocolate Chip Cookies', category: 'COOKIE', price: 4,
    pack_options: [{ id: 'single', label: 'Single', size: 1, price: 4 }, { id: '6-pack', label: '6 Pack', size: 6, price: 20 }],
    item_weight_grams: 80
  }],
  ['r-hidden', { id: 'r-hidden', name: 'Secret Loaf', category: 'BREAD', price: 1, is_hidden: true }],
  ['r-monkey', { id: 'r-monkey', name: 'Monkey Bread', category: 'BREAD', price: 15, pack_options: [] }]
]);

describe('priceLines', () => {
  it('prices from the recipe, not from anything the browser sends', () => {
    const result = priceLines([{ recipeId: 'r-loaf', quantity: 2, price: 0.01 }], recipes);
    expect(result.lines[0].unitPrice).toBe(12);
    expect(result.subtotal).toBe(24);
  });

  it('uses the chosen pack, and counts items baked as packs x size', () => {
    const { lines, subtotal } = priceLines([{ recipeId: 'r-cookie', packOptionId: '6-pack', quantity: 2 }], recipes);
    expect(lines[0]).toMatchObject({ packCount: 2, packSize: 6, quantity: 12, unitPrice: 20, lineTotal: 40, weightGrams: 960 });
    expect(lines[0].name).toBe('Chocolate Chip Cookies (6 Pack)');
    expect(subtotal).toBe(40);
  });

  it('falls back to the first pack when the chosen one no longer exists', () => {
    const { lines } = priceLines([{ recipeId: 'r-cookie', packOptionId: 'gone', quantity: 1 }], recipes);
    expect(lines[0].unitPrice).toBe(4);
  });

  it('adds only add-ons the recipe allows, at the bakery price', () => {
    const { lines } = priceLines([{ recipeId: 'r-loaf', quantity: 1, addons: ['Sliced', 'Free gold'] }], recipes);
    expect(lines[0].unitPrice).toBe(14);
    expect(lines[0].addons).toEqual([{ name: 'Sliced', price: 2 }]);
  });

  it('only offers frosting on cinnamon rolls, and nothing on dinner rolls or the starter', () => {
    expect(resolveAddons({ name: 'Cinnamon Roll', category: 'OTHER' }).map(a => a.name)).toContain('Extra Frosting');
    expect(resolveAddons({ name: 'Dinner Rolls', category: 'BREAD' })).toEqual([]);
    expect(resolveAddons({ name: "Bernie's Sourdough Starter", category: 'BREAD' })).toEqual([]);
  });

  it('never offers slicing on star bread', () => {
    expect(resolveAddons({ name: 'Cinnamon Sugar Star Bread', category: 'SPECIAL' })).toEqual([]);
  });

  it('never offers slicing on monkey bread', () => {
    expect(resolveAddons(recipes.get('r-monkey'))).toEqual([]);
  });

  it.each([0, -1, 1.5, 51, 'abc'])('rejects quantity %s', (quantity) => {
    expect(() => priceLines([{ recipeId: 'r-loaf', quantity }], recipes)).toThrow(CheckoutError);
  });

  it('rejects hidden or unknown recipes and empty bags', () => {
    expect(() => priceLines([{ recipeId: 'r-hidden', quantity: 1 }], recipes)).toThrow(/no longer available/);
    expect(() => priceLines([{ recipeId: 'nope', quantity: 1 }], recipes)).toThrow(/no longer available/);
    expect(() => priceLines([], recipes)).toThrow(/empty/);
  });

  it('flags subscriptions', () => {
    expect(priceLines([{ recipeId: 'r-loaf', quantity: 1, isSubscription: true }], recipes).hasSubscription).toBe(true);
  });
});

describe('computeDiscount', () => {
  const { lines, subtotal } = priceLines([
    { recipeId: 'r-loaf', quantity: 1 },
    { recipeId: 'r-cookie', packOptionId: '6-pack', quantity: 1 }
  ], recipes);

  it('fixed and percent promos', () => {
    expect(computeDiscount({ promo: { type: 'FIXED', value: 5 }, lines, subtotal }).discount).toBe(5);
    expect(computeDiscount({ promo: { type: 'PERCENT', value: 10 }, lines, subtotal }).discount).toBe(3.2);
  });

  it('free loaf takes off the cheapest single item', () => {
    // cookies: $20 / 6 = $3.33 each, cheaper than the $12 loaf
    expect(computeDiscount({ promo: { type: 'FREE_LOAF', value: 0 }, lines, subtotal }).discount).toBe(3.33);
  });

  it('ignores inactive promos, and never discounts below zero', () => {
    expect(computeDiscount({ promo: { type: 'FIXED', value: 5, is_active: false }, lines, subtotal }).discount).toBe(0);
    expect(computeDiscount({ promo: { type: 'FIXED', value: 500 }, lines, subtotal }).discount).toBe(32);
  });

  it('loyalty adds $8', () => {
    expect(computeDiscount({ promo: null, lines, subtotal, loyaltyEligible: true })).toMatchObject({ loyaltyDiscount: 8, discount: 8 });
  });
});

describe('checkPickupDate', () => {
  const today = '2026-11-16'; // a Monday

  it('needs at least two days', () => {
    expect(checkPickupDate('2026-11-17', { today })).toMatch(/at least two days out/);
    expect(checkPickupDate('2026-11-18', { today })).toBeNull();
  });

  it('subscriptions only on Monday or Tuesday', () => {
    expect(checkPickupDate('2026-11-19', { today, hasSubscription: true })).toMatch(/Monday or Tuesday/);
    expect(checkPickupDate('2026-11-23', { today, hasSubscription: true })).toBeNull();
    expect(checkPickupDate('2026-11-24', { today, hasSubscription: true })).toBeNull();
  });

  it('refuses days the bakery is closed', () => {
    const closedDates = ['2026-11-26'];
    expect(checkPickupDate('2026-11-26', { today, closedDates })).toMatch(/closed/);
    expect(checkPickupDate('2026-11-27', { today, closedDates })).toBeNull();
  });

  it('rejects junk and far-off dates', () => {
    expect(checkPickupDate('tomorrow', { today })).toBeTruthy();
    expect(checkPickupDate('2027-06-01', { today })).toMatch(/next few months/);
  });
});

describe('cleanCustomer', () => {
  const ok = { name: ' Ada ', email: 'ADA@example.com', phone: '801-555-0123', notificationPreference: 'BOTH', notes: 'x'.repeat(600) };

  it('trims, lower-cases email, and caps notes', () => {
    const c = cleanCustomer(ok, { normalizePhone });
    expect(c.name).toBe('Ada');
    expect(c.email).toBe('ada@example.com');
    expect(c.notes.length).toBe(450);
  });

  it('requires the contact method they chose', () => {
    expect(() => cleanCustomer({ ...ok, email: '' }, { normalizePhone })).toThrow(/email/);
    expect(() => cleanCustomer({ ...ok, phone: '', notificationPreference: 'SMS' }, { normalizePhone })).toThrow(/phone/);
    expect(() => cleanCustomer({ ...ok, phone: '555' }, { normalizePhone })).toThrow(/phone/);
    expect(() => cleanCustomer({ ...ok, name: '  ' }, { normalizePhone })).toThrow(/name/);
  });
});

describe('newOrderId', () => {
  it('is stable for the same checkout attempt and different otherwise', () => {
    const key = '3f1c2b7e-9a1d-4e2b-8c3f-5d6e7f8a9b0c';
    expect(newOrderId(key)).toBe(newOrderId(key));
    expect(newOrderId(key)).not.toBe(newOrderId('11111111-2222-3333-4444-555555555555'));
    expect(newOrderId()).toMatch(/^DD-[A-Z2-9]{10}$/);
    expect(newOrderId()).not.toBe(newOrderId());
  });
});

describe('computeTax', () => {
  const on = { collect_sales_tax: true, sales_tax_rate: 7.75, tax_exempt_categories: [] };
  const loaf = { category: 'BREAD', lineTotal: 12 };
  const cookies = { category: 'COOKIE', lineTotal: 22 };

  it('adds the rate on top of the subtotal, rounded to the cent', () => {
    expect(computeTax({ lines: [loaf], subtotal: 12, discount: 0, settings: on })).toEqual({ taxRate: 7.75, tax: 0.93 });
  });

  it('rounds each line like Stripe does', () => {
    // $18 -> 1.395 -> 1.40 and $22 -> 1.705 -> 1.71: $3.11 (Stripe charged this), not 40 x 7.75% = $3.10.
    const focaccia = { category: 'BREAD', lineTotal: 18 };
    expect(computeTax({ lines: [focaccia, cookies], subtotal: 40, discount: 0, settings: on }).tax).toBe(3.11);
  });

  it('taxes the discounted amount, each line carrying its share', () => {
    // $34 bag, $4 off: loaf 12 x 30/34 = 10.588 -> 0.82; cookies 22 x 30/34 = 19.412 -> 1.50
    expect(computeTax({ lines: [loaf, cookies], subtotal: 34, discount: 4, settings: on }).tax).toBe(2.32);
  });

  it('skips exempt categories', () => {
    const settings = { ...on, tax_exempt_categories: ['cookie'] };
    expect(computeTax({ lines: [loaf, cookies], subtotal: 34, discount: 0, settings }).tax).toBe(0.93);
  });

  it('charges nothing when tax collection is off or not set up', () => {
    expect(computeTax({ lines: [loaf], subtotal: 12, settings: { ...on, collect_sales_tax: false } })).toEqual({ taxRate: 0, tax: 0 });
    expect(computeTax({ lines: [loaf], subtotal: 12, settings: null })).toEqual({ taxRate: 0, tax: 0 });
  });
});

describe('card processing fee', () => {
  const tax3 = { collect_sales_tax: true, sales_tax_rate: 3, tax_exempt_categories: [] };

  it('is 3% + $1 of what the customer would otherwise pay', () => {
    expect(computeCardFee(15.45)).toBe(1.46);
    expect(computeCardFee(41.2)).toBe(2.24);
    expect(computeCardFee(0)).toBe(1);
  });

  it('is one fee for a one-time bag, after discount and tax', () => {
    const lines = [{ category: 'BREAD', lineTotal: 40, isSubscription: false }];
    expect(cardFeeFor({ lines, subtotal: 40, discount: 4, tax: 1.08, taxRate: 3, settings: tax3 }))
      .toEqual({ cardFee: computeCardFee(37.08), recurringFee: 0, oneTimeFee: computeCardFee(37.08) });
  });

  it('puts the $1 on the weekly part of a subscription bag', () => {
    const lines = [
      { category: 'BREAD', lineTotal: 12, isSubscription: true },
      { category: 'COOKIE', lineTotal: 22, isSubscription: false }
    ];
    const fee = cardFeeFor({ lines, subtotal: 34, discount: 0, tax: 1.02, taxRate: 3, settings: tax3 });
    expect(fee.recurringFee).toBe(computeCardFee(12.36));
    expect(fee.oneTimeFee).toBe(Math.round(0.03 * 22.66 * 100) / 100);
    expect(fee.cardFee).toBe(Math.round((fee.recurringFee + fee.oneTimeFee) * 100) / 100);
  });

  it('lets the fee line share the promo discount when figuring card tax, like Stripe', () => {
    const lines = [{ category: 'BREAD', lineTotal: 40 }];
    // $40 + $2 fee, $4 off spread over $42: the bread keeps 40 - 4 x 40/42.
    const tax = computeTax({ lines, subtotal: 40, discount: 4, settings: tax3, untaxedExtra: 2 }).tax;
    expect(tax).toBe(Math.round((40 - 4 * 40 / 42) * 3) / 100);
  });
});

describe('quoteCheckout for a POS sale (priceOnly)', () => {
  /** Every query returns the table's rows. */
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
  const supabase = fakeSupabase({
    bakery_recipes: [{
      id: 'rolls', name: 'Dinner Rolls', category: 'BREAD', price: 3,
      pack_options: [{ id: 'p6', label: '6 Pack', size: 6, price: 12 }]
    }],
    bakery_tax_settings: [{ collect_sales_tax: true, sales_tax_rate: 3, tax_exempt_categories: [] }]
  });

  it('prices the pack with no pickup day or contact details, and adds the 3% + $1 card fee', async () => {
    const quote = await quoteCheckout(supabase, 't1', { lines: [{ recipeId: 'rolls', packOptionId: 'p6', quantity: 2 }] }, { priceOnly: true });
    expect(quote.subtotal).toBe(24);
    expect(quote.tax).toBe(0.72);
    expect(quote.total).toBe(24.72);
    expect(quote.cardFee).toBe(roundMoney(1 + 0.03 * 24.72));
    expect(quote.cardTotal).toBeGreaterThan(quote.total);
    expect(quote.customer).toBeNull();
  });

  it('still rejects an empty bag', async () => {
    await expect(quoteCheckout(supabase, 't1', { lines: [] }, { priceOnly: true })).rejects.toThrow(/bag is empty/);
  });
});
